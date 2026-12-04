import { emptyResult, isOrderFeedFor, type ScrapeResult } from '../domain/entities.js'
import type { OrderMonitoringAccount } from '../domain/platform-account.js'

export type OrderSnapshot = ScrapeResult & { scrapedAt: string }
export type OrderRefreshResult = OrderSnapshot & { fresh: boolean }
export interface OrderSnapshotStore {
  read(): OrderSnapshot | undefined
  save(snapshot: OrderSnapshot): void
}

export class FetchOrdersUseCase {
  private latest: OrderSnapshot
  private inFlight?: Promise<OrderRefreshResult>

  constructor(private account: Pick<OrderMonitoringAccount, 'id' | 'name' | 'platform' | 'orders'>,
    private store?: OrderSnapshotStore) {
    this.latest = { ...emptyResult(account.platform), scrapedAt: '' }
    const saved = store?.read()
    if (saved && Array.isArray(saved.toShipOrders) && saved.toShipOrders.every(order => order &&
      Array.isArray(order.items) && order.items.every(item => item && typeof item.productName === 'string')) && saved.summary &&
      Number.isFinite(Date.parse(saved.scrapedAt)) && isOrderFeedFor(saved, account.id, account.platform) &&
      saved.legacyOwnershipComplete !== false) this.latest = { ...saved, accountName: account.name }
  }

  execute(): Promise<OrderRefreshResult> {
    return this.inFlight ??= this.fetch().finally(() => { this.inFlight = undefined })
  }

  private async fetch(): Promise<OrderRefreshResult> {
    try {
      const result = await this.account.orders.fetchAll()

      if (result.accountId && result.legacyOwnershipComplete !== false) {
        if (!isOrderFeedFor(result, this.account.id, this.account.platform)) {
          throw new Error(`Invalid order feed from account ${this.account.id}`)
        }
        this.latest = { ...result, accountName: this.account.name, scrapedAt: new Date().toISOString() }
        try { this.store?.save(this.latest) } catch { console.warn('Could not persist cached orders for', this.account.id) }
        return { ...this.latest, fresh: true }
      }

      return { ...this.latest, fresh: false }
    } catch (err) {
      console.error('Fetch error:', err)
      return { ...this.getLatest(), fresh: false }
    }
  }

  getLatest(): OrderSnapshot {
    return this.latest
  }
}
