import type { VariantChange } from '$lib/modules/dashboard/data'

export type { Order, OrderItem } from '$lib/modules/dashboard/data'

export type LocalOrderStateValue = 'pending' | 'with_stock' | 'no_stock' | 'admin_completed'
export type NoStockReason = 'out_of_stock' | 'different_variant'

export const noStockReasonLabels: Record<NoStockReason, string> = {
  out_of_stock: 'สินค้าหมด',
  different_variant: 'มีสินค้ารุ่นเดียวกัน แต่คนละสีหรือไซซ์',
}

export interface LocalOrderState {
  orderId: string
  state: LocalOrderStateValue
  reason?: NoStockReason
  imageUrls: string[]
  note?: string
  processedAt: string
  variantChanges?: VariantChange[]
}
