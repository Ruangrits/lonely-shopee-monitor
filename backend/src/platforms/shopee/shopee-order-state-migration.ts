import { Platform, type ScrapeResult } from '../../domain/entities.js'

export function legacyShopeeOrderOwners(accountIds: ReadonlySet<string>, results: ScrapeResult[]): Map<string, string> {
  const shopee = results.filter(result => result.platform === Platform.Shopee &&
    result.legacyOwnershipComplete && accountIds.has(result.accountId))
  if (new Set(shopee.map(result => result.accountId)).size !== accountIds.size) return new Map()

  const owners = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const { accountId, toShipOrders } of shopee) {
    for (const { orderId } of toShipOrders) {
      if (ambiguous.has(orderId)) continue
      const previous = owners.get(orderId)
      if (previous && previous !== accountId) {
        owners.delete(orderId)
        ambiguous.add(orderId)
      } else {
        owners.set(orderId, accountId)
      }
    }
  }
  return owners
}
