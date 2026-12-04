import { chromium, type BrowserContext, type Page } from 'playwright'

const sellerCenter = 'https://sellercenter.lazada.co.th/'
const loginUrl = new URL('/apps/seller/login', sellerCenter)
loginUrl.search = new URLSearchParams({ login: '1', redirect_url: sellerCenter }).toString()

function isSellerPage(url: URL) {
  return url.origin === loginUrl.origin && !/^\/apps\/(?:register|seller\/login)(?:\/|$)/.test(url.pathname)
}

export class LazadaAuthGateway {
  private context?: BrowserContext
  private page?: Page
  private pending?: Promise<{ loggedIn: boolean; state: 'connected' | 'action_required' | 'unavailable' }>
  private stopping = false

  constructor(private options: { username: string; password: string; profileDir: string; headless: boolean }) {}

  checkAuth() {
    this.pending ??= this.connect().finally(() => { this.pending = undefined })
    return this.pending
  }

  async withOrderPage<T>(read: (page: Page) => Promise<T>): Promise<T> {
    const { loggedIn } = await this.checkAuth()
    if (!loggedIn || !this.context || this.stopping) throw new Error('Lazada Seller Center session is not ready')
    const page = await this.context.newPage()
    const popups = new Set<Page>()
    page.on('popup', popup => popups.add(popup))
    try {
      page.setDefaultTimeout(10_000)
      return await read(page)
    } finally {
      await page.close().catch(() => undefined)
      await Promise.all([...popups].map(popup => popup.close().catch(() => undefined)))
    }
  }

  private async connect() {
    try {
      if (this.stopping) return { loggedIn: false, state: 'unavailable' } as const
      if (!this.page || this.page.isClosed()) await this.open()
      const page = this.page!
      const loggedIn = await this.isLoggedIn(page)
      return { loggedIn, state: loggedIn ? 'connected' : 'action_required' } as const
    } catch {
      return { loggedIn: false, state: 'unavailable' } as const
    }
  }

  private async open() {
    await this.context?.close()
    const context = await chromium.launchPersistentContext(this.options.profileDir, {
      headless: this.options.headless,
      locale: 'th-TH',
      timeout: 15_000,
    })
    this.context = context
    try {
      if (this.stopping) throw new Error('Lazada browser is shutting down')
      const page = context.pages()[0] ?? await context.newPage()
      page.setDefaultTimeout(8_000)
      await page.goto(sellerCenter, { waitUntil: 'domcontentloaded', timeout: 15_000 })
      if (!await this.isLoggedIn(page)) {
        await page.goto(loginUrl.href, { waitUntil: 'domcontentloaded', timeout: 15_000 })
        await this.submitLogin(page)
      }
      this.page = page
    } catch (error) {
      await context.close().catch(() => undefined)
      throw error
    }
  }

  private async submitLogin(page: Page) {
    const account = page.locator('input[name="account"]')
    // A saved session can redirect straight to Seller Center before the form appears.
    await Promise.race([account.waitFor({ state: 'visible' }), page.waitForURL(isSellerPage, { timeout: 8_000 })])
      .catch(() => undefined)
    if (!await account.isVisible()) return
    const url = new URL(page.url())
    if (url.origin !== loginUrl.origin || url.pathname !== loginUrl.pathname) return
    await account.fill(this.options.username)
    await page.locator('input[name="password"][type="password"]').fill(this.options.password)
    await page.getByRole('button', { name: /^(?:เข้าสู่ระบบ|Log\s*in|Sign\s*in)$/i }).click()
    await page.waitForURL(isSellerPage, { timeout: 12_000 }).catch(() => undefined)
  }

  private async isLoggedIn(page: Page) {
    if (!isSellerPage(new URL(page.url()))) return false
    const orders = page.getByText(/^(?:คำสั่งซื้อ(?:และรีวิว)?|จัดการคำสั่งซื้อ|Orders(?: & Reviews)?|Manage Orders)$/i).first()
    return orders.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)
  }

  async close() {
    this.stopping = true
    await this.context?.close().catch(() => undefined)
    await this.pending
  }
}
