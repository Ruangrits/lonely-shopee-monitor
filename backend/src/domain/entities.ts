import { orderIdPattern } from './order-reference.js'

export interface OrderItem {
  productId?: string
  productName: string
  variant: string
  variantOptions?: Array<{ label: string; value: string }>
  quantity: number
  unit?: string
  imageUrl: string
}

export interface Order {
  orderId: string
  buyerName: string
  orderTime: string
  items: OrderItem[]
  status: 'ยังไม่ดำเนินการ' | 'ดำเนินการแล้ว'
  shipping?: OrderShipping
}

export interface OrderShipping {
  carrier: string
  arranged: boolean
  packageNumber?: string
  multiplePackages: boolean
  pickupOnly: boolean
}

export interface OrderSummary {
  toShip: number
  toShipUnprocessed: number
  toShipProcessed: number
}

export interface ScrapeResult {
  accountId: string
  accountName: string
  platform: Platform
  summary: OrderSummary
  toShipOrders: Order[]
  legacyOwnershipComplete?: boolean
}

export enum Platform {
  Shopee = 'shopee',
  Lazada = 'lazada',
  TikTok = 'tiktok',
}

export const platformNames: Record<Platform, string> = {
  [Platform.Shopee]: 'Shopee',
  [Platform.Lazada]: 'Lazada',
  [Platform.TikTok]: 'TikTok',
}

export function isOrderFeedFor(result: ScrapeResult, accountId: string, platform: Platform): boolean {
  return result.accountId === accountId && result.platform === platform &&
    result.toShipOrders.every(order => typeof order.orderId === 'string' && orderIdPattern.test(order.orderId) &&
      (order.status === 'ยังไม่ดำเนินการ' || order.status === 'ดำเนินการแล้ว'))
}

export function summaryChanged(a: ScrapeResult, b: ScrapeResult): boolean {
  if (a.accountId !== b.accountId) return true
  const sa = a.summary
  const sb = b.summary
  return sa.toShip !== sb.toShip
    || sa.toShipUnprocessed !== sb.toShipUnprocessed
    || sa.toShipProcessed !== sb.toShipProcessed
    || a.toShipOrders.length !== b.toShipOrders.length
}

export const emptyResult = (platform: Platform): ScrapeResult => ({
  accountId: '',
  accountName: '',
  platform,
  summary: { toShip: 0, toShipUnprocessed: 0, toShipProcessed: 0 },
  toShipOrders: [],
})
