import type { Scheduler } from '../domain/ports.js'
import type { OrderMonitoringAccount } from '../domain/platform-account.js'
import type { FetchOrdersUseCase, OrderRefreshResult } from './fetch-orders.usecase.js'
import type { OrderReference } from '../domain/order-reference.js'

type PollingAccount = Pick<OrderMonitoringAccount, 'id' | 'name' | 'platform' | 'checkAuth'> & { latest: FetchOrdersUseCase }
type SyncStatus = 'idle' | 'syncing' | 'ready' | 'disconnected' | 'failed'

export class ManagePollingUseCase {
  private statuses = new Map<string, SyncStatus>()
  private active = new Map<string, Promise<OrderRefreshResult | undefined>>()
  private round?: Promise<void>

  constructor(
    private accounts: PollingAccount[],
    private scheduler: Scheduler,
    private onOrdersLoaded: (results: OrderRefreshResult[]) => void,
  ) {}

  start(): void {
    if (this.scheduler.isRunning()) return
    this.scheduler.start(() => this.refresh(), this.scheduler.getIntervalMs())
    void this.refresh()
  }

  refresh(): Promise<void> {
    return this.round ??= Promise.all(this.accounts.map(account => this.refreshAccount(account)))
      .then(results => this.onOrdersLoaded(results.filter((result, index): result is OrderRefreshResult => !!result?.fresh &&
        result.scrapedAt === this.accounts[index].latest.getLatest().scrapedAt && this.statuses.get(result.accountId) === 'ready')))
      .catch(error => { console.error('Could not finish order sync:', error) })
      .finally(() => { this.round = undefined })
  }

  getAccounts() {
    return this.accounts.map(({ id, name, platform, latest }) => ({
      accountId: id, accountName: name, platform,
      status: this.statuses.get(id) ?? 'idle', lastSuccessAt: latest.getLatest().scrapedAt || null,
    }))
  }

  async verifyPackingOrder({ accountId, orderId }: OrderReference) {
    const account = this.accounts.find(entry => entry.id === accountId)
    if (!account) return
    const cached = account.latest.getLatest()
    const current = this.statuses.get(account.id) === 'ready' &&
      Date.now() - Date.parse(cached.scrapedAt) < this.scheduler.getIntervalMs()
    const refreshed = current ? undefined : await this.refreshAccount(account)
    if (!current && (!refreshed?.fresh || this.statuses.get(account.id) !== 'ready')) {
      return { status: 503, error: 'ยังตรวจสอบออเดอร์กับร้านค้าไม่ได้ กรุณาลองอีกครั้ง' }
    }
    if (!account.latest.getLatest().toShipOrders.some(order => order.orderId === orderId)) {
      return { status: 409, error: 'ออเดอร์นี้ไม่อยู่ในคิวจัดส่งแล้ว กรุณากลับไปที่รายการออเดอร์' }
    }
  }

  private refreshAccount(account: PollingAccount) {
    const active = this.active.get(account.id)
    if (active) return active
    this.statuses.set(account.id, 'syncing')
    const work = this.fetchAccount(account).finally(() => { this.active.delete(account.id) })
    this.active.set(account.id, work)
    return work
  }

  private async fetchAccount(account: PollingAccount) {
    try {
      const { loggedIn } = await account.checkAuth()
      if (!loggedIn) {
        this.statuses.set(account.id, 'disconnected')
        return
      }
      const result = await account.latest.execute()
      this.statuses.set(account.id, result.fresh ? 'ready' : 'failed')
      return result
    } catch (error) {
      this.statuses.set(account.id, 'failed')
      console.error(`Polling failed for account ${account.id}:`, error)
    }
  }

  stop(): void {
    this.scheduler.stop()
  }

  setInterval(seconds: number): void {
    this.scheduler.setInterval(seconds * 1000)
  }

  getStatus(): { active: boolean; interval: number } {
    return {
      active: this.scheduler.isRunning(),
      interval: this.scheduler.getIntervalMs() / 1000,
    }
  }
}
