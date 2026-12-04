import type { ShopeeAuthGateway } from './shopee-auth.gateway.js'

export class CheckShopeeAuth {
  private checking?: Promise<{ loggedIn: boolean }>
  private verifying = false

  constructor(
    private auth: Pick<ShopeeAuthGateway, 'runInSession' | 'launch' | 'login' | 'waitForVerification' | 'isActive'>,
    private username: string,
    private password: string,
  ) {}

  execute(): Promise<{ loggedIn: boolean }> {
    if (this.checking) return this.checking
    if (this.auth.isActive()) return Promise.resolve({ loggedIn: true })
    if (this.verifying) return Promise.resolve({ loggedIn: false })

    this.checking = this.auth.runInSession(() => this.check()).finally(() => {
      this.checking = undefined
    })
    return this.checking
  }

  private async check(): Promise<{ loggedIn: boolean }> {
    if (!this.auth.isActive()) {
      await this.auth.launch()
    }

    if (!this.auth.isActive() && this.username && this.password) {
      console.log('Auto-login with credentials from .env...')
      const result = await this.auth.login(this.username, this.password)

      if (result.needsVerification) {
        console.log('Verification required — waiting in background...')
        this.verifying = true
        void this.auth.waitForVerification().then((vResult) => {
          if (vResult.success) console.log('Verification successful')
        }).catch(() => {
          console.warn('Shopee verification was interrupted')
        }).finally(() => {
          this.verifying = false
        })
      }
    }

    return { loggedIn: this.auth.isActive() }
  }
}
