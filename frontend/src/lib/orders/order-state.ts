import { orderKey, type Order, type OrderReference, type VariantChange } from './order'

export type LocalOrderStateValue = 'pending' | 'with_stock' | 'no_stock' | 'admin_completed'
export type NoStockReason = 'out_of_stock' | 'different_variant'

export const noStockReasonLabels: Record<NoStockReason, string> = {
  out_of_stock: 'สินค้าหมด',
  different_variant: 'มีสินค้ารุ่นเดียวกัน แต่คนละสีหรือไซซ์',
}

export interface LocalOrderState extends OrderReference {
  state: LocalOrderStateValue
  reason?: NoStockReason
  imageUrls: string[]
  note?: string
  processedAt: string
  variantChanges?: VariantChange[]
}

export function hasUnresolvedShopeeStates(orders: Order[], states: ReadonlyMap<string, LocalOrderState>): boolean {
  return orders.some(order => order.platform === 'shopee' && !states.has(orderKey(order)) &&
    states.has(orderKey({ orderId: order.orderId })))
}
