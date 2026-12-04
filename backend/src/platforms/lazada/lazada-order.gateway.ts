import type { Page } from 'playwright'
import { Platform, type Order, type ScrapeResult } from '../../domain/entities.js'
import { orderIdPattern } from '../../domain/order-reference.js'
import type { OrderGateway } from '../../domain/ports.js'
import type { LazadaAuthGateway } from './lazada-auth.gateway.js'

const sellerCenter = 'https://sellercenter.lazada.co.th/'
const toShipTabLabel = /^(?:ที่ต้องจัดส่ง|ต้องจัดส่ง|To Ship)$/i
const orderNumber = '.order-field-order-number'
const pageIndicator = '.list-page-indicator'
const packageTabLabel = /^(?:ที่ต้องบรรจุ|ต้องบรรจุ|To Pack)(?:\s*(?:\(\d+\)|\d+))?$/i
const moreItemsLabel = /^(?:ดู|แสดง)(?:สินค้า|รายการ)?(?:เพิ่ม(?:เติม)?|ทั้งหมด).*|^(?:Show|View) (?:all|more)\b/i

export class LazadaOrderGateway implements OrderGateway {
  private pending?: Promise<ScrapeResult>

  constructor(
    private auth: Pick<LazadaAuthGateway, 'withOrderPage'>,
    private accountId: string,
    private accountName: string,
    private directOrderUrl?: string,
  ) {}

  fetchAll(): Promise<ScrapeResult> {
    this.pending ??= this.auth.withOrderPage(page => this.readPackingQueue(page)).finally(() => { this.pending = undefined })
    return this.pending
  }

  private async waitForOrderList(page: Page) {
    const matchesOrderList = (url: URL) => url.origin === new URL(sellerCenter).origin && url.pathname === '/apps/order/list'
    await page.waitForURL(matchesOrderList, { waitUntil: 'domcontentloaded', timeout: 10_000 })
    await page.locator('[role="tab"] .tab-text').filter({ hasText: toShipTabLabel }).waitFor({ state: 'visible', timeout: 10_000 })
    if (!matchesOrderList(new URL(page.url()))) throw new Error('Lazada redirected away from the order list')
    return page
  }

  private async openOrderListFromSidebar(page: Page) {
    await page.goto(sellerCenter, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    const menuLabel = page.locator('.parent-label').filter({ hasText: /^(?:คำสั่งซื้อ(?:และรีวิว)?|Orders(?: & Reviews)?)$/i })
    const ordersEntry = page.locator('a[href*="/apps/order/list"]').filter({ hasText: /^(?:คำสั่งซื้อ|Orders)$/i }).filter({ visible: true }).first()
    await menuLabel.or(ordersEntry).first().waitFor({ state: 'visible' })
    if (await menuLabel.count()) await menuLabel.locator('xpath=ancestor::span[contains(concat(" ",normalize-space(@class)," ")," a-l-menu-item-text ")]').hover()
    await ordersEntry.waitFor({ state: 'visible' })
    // Lazada can open the order list in a popup and leave the opener at Home.
    const [orderPage] = await Promise.all([
      Promise.any([
        page.waitForEvent('popup', { timeout: 10_000 }).then(popup => this.waitForOrderList(popup)),
        this.waitForOrderList(page),
      ]),
      ordersEntry.click(),
    ])
    return orderPage
  }

  private async readPackingQueue(opener: Page) {
    let orderPage: Page
    try {
      orderPage = await this.openOrderListFromSidebar(opener)
    } catch (error) {
      if (!this.directOrderUrl) throw error
      const fallbackPage = await opener.context().newPage()
      try {
        fallbackPage.setDefaultTimeout(10_000)
        await fallbackPage.goto(this.directOrderUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 })
        return await this.readQueue(await this.waitForOrderList(fallbackPage))
      } finally {
        await fallbackPage.close().catch(() => undefined)
      }
    }
    return this.readQueue(orderPage)
  }

  private async readQueue(page: Page): Promise<ScrapeResult> {
    const toShip = page.locator('[role="tab"] .tab-text').filter({ hasText: toShipTabLabel })
    if (!await toShip.evaluate(label => label.closest('[role="tab"]')?.matches('.active,[aria-selected="true"]'))) {
      await toShip.click()
    }
    await page.getByText(packageTabLabel).filter({ visible: true }).first().click()
    await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => undefined)

    const orders = new Map<string, Order>()
    let pageNumber = 1
    let total: number | undefined
    for (;;) {
      const range = await this.waitForPage(page, pageNumber)
      if (total !== undefined && range.total !== total) throw new Error('Lazada packing queue changed during refresh')
      total = range.total
      if (total === 0) break

      const expand = await page.locator('.order-item-list > .expand-container > .expand-footer .expand-trigger')
        .or(page.locator('.order-item-list').getByText(moreItemsLabel)).filter({ visible: true }).all()
      for (const control of expand.reverse()) await control.click()

      const rows = await this.readOrders(page)
      if (rows.length !== range.count) throw new Error('Lazada page did not contain the expected order rows')
      for (const order of rows) {
        if (!orderIdPattern.test(order.orderId) || !order.items.length || orders.has(order.orderId) ||
          order.items.some(item => !item.productName || !Number.isSafeInteger(item.quantity) || item.quantity < 1)) {
          throw new Error('Lazada returned an incomplete or repeated packing order')
        }
        orders.set(order.orderId, order)
      }
      if (range.end === total) break
      await page.locator('.next-pagination button.next-next').click()
      pageNumber++
    }
    if (orders.size !== total) throw new Error('Lazada packing queue was not fully loaded')
    return {
      accountId: this.accountId, accountName: this.accountName, platform: Platform.Lazada,
      summary: { toShip: total, toShipUnprocessed: total, toShipProcessed: 0 },
      toShipOrders: [...orders.values()],
    }
  }

  private async waitForPage(page: Page, pageNumber: number) {
    const ready = await page.waitForFunction(({ pageNumber, pageIndicator, orderNumber }) => {
      if (document.querySelector('.next-loading.next-loading-open')) return false
      const indicator = document.querySelector(pageIndicator)?.textContent ?? ''
      const numbers = indicator.match(/\d[\d,]*/g)?.map(value => Number(value.replaceAll(',', '')))
      if (numbers?.length !== 4) return false
      const [current, start, end, total] = numbers
      const count = total === 0 ? 0 : end - start + 1
      return current === pageNumber && count === document.querySelectorAll(orderNumber).length &&
        (total > 0 || !!document.querySelector('.list-empty')) ? { count, end, total } : false
    }, { pageNumber, pageIndicator, orderNumber }, { timeout: 15_000 })
    return await ready.jsonValue() as { count: number; end: number; total: number }
  }

  private readOrders(page: Page) {
    return page.locator(orderNumber).evaluateAll(fields => fields.map(field => {
      const { text, value } = {
        text(element: Element | null | undefined) { return element?.textContent?.trim() ?? '' },
        value(details: Element | null, selector: string, label: RegExp) {
          const detail = details?.querySelector(selector) ?? Array.from(details?.querySelectorAll('.order-field') ?? [])
            .find(entry => label.test(entry.querySelector('.order-field-label')?.textContent?.trim() ?? ''))
          return detail?.querySelector('.order-field-value')?.textContent?.trim() ?? ''
        },
      }
      let card = field.parentElement
      while (card && card.querySelectorAll('.order-field-order-number').length === 1 && !card.querySelector('.order-item-list')) {
        card = card.parentElement
      }
      const details = card && card.querySelectorAll('.order-field-order-number').length === 1 ? card : null
      const items = Array.from(details?.querySelectorAll('.order-item') ?? [], row => {
        const product = row.querySelector('.dada-product-cell')
        const name = product?.querySelector('[class*="product-name"],[class*="product-title"],a[title],a')
        const variant = product?.querySelector('.order-field-sku-info .order-field-value,[class*="variation"],[class*="variant"],[class*="product-attr"],[class*="product-spec"]')
        const image = product?.querySelector('img') ?? row.querySelector('img')
        const imageUrl = image?.getAttribute('src') ? image.src : ''
        const quantity = text(row.querySelector('.order-item-count, .order-item-times')).match(/\d[\d,]*/)?.[0].replaceAll(',', '')
        return {
          productName: name?.getAttribute('title')?.trim() || text(name),
          variant: text(variant).replace(/^(?:Variation|ตัวเลือกสินค้า)\s*[:：]\s*/i, ''),
          quantity: Number(quantity),
          imageUrl: imageUrl.startsWith('https://') ? imageUrl : '',
        }
      })
      return {
        orderId: text(field.querySelector('.order-field-value')),
        buyerName: value(details, '.order-field-buyer, .order-field-buyer-name, .order-field-customer-name', /ผู้ซื้อ|ลูกค้า|Buyer|Customer/i),
        orderTime: value(details, '.order-field-order-time, .order-field-created-at, .order-field-create-time', /วันที่สั่งซื้อ|เวลาสั่งซื้อ|เวลาสร้าง|Order (?:Time|Date)|Created/i),
        items,
        status: 'ยังไม่ดำเนินการ' as const,
      }
    }))
  }
}
