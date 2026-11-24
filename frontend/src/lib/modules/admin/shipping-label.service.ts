import type { Order, ShippingCarrier } from '$lib/modules/dashboard/data'

const API_BASE = import.meta.env.VITE_API_BASE_URL || (typeof window !== 'undefined'
  ? `${window.location.protocol}//${window.location.hostname}:3001`
  : 'http://localhost:3001')

export interface PackingLine {
  name: string
  options: string
}

export interface PickupSelection {
  date: string
  time: string
}

export interface LabelDraft {
  lines: PackingLine[]
  text: string
  textMode?: 'automatic' | 'manual'
  pickup?: PickupSelection
}

export interface LabelRecord extends LabelDraft {
  confirmationPending?: boolean
  imageVersion?: string
  widthMm?: number
  heightMm?: number
  lineDelivery?: 'accepted' | 'failed'
  lineDelivered?: true
}

export interface LabelDocument {
  carrier: ShippingCarrier
  arranged: boolean
  blockReason?: string
  rememberedNames: Record<string, string>
  record?: LabelRecord
  hasPdf: boolean
}

export interface PickupOption {
  date: string
  times: string[]
}

const root = `${API_BASE}/api/shipping-labels`

function orderUrl(order: Order) {
  return `${root}/${encodeURIComponent(order.accountId ?? '')}/${encodeURIComponent(order.orderId)}`
}

async function json<T>(url: string, method = 'GET', payload?: object): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(payload && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  })
  const body = await response.json().catch(() => undefined)
  if (!response.ok) throw new Error(body?.error ?? 'เชื่อมต่อบริการใบปะหน้าไม่สำเร็จ')
  return body as T
}

export const shippingLabelService = {
  list: () => json<Order[]>(root),
  lineDeliveries: () => json<{ accountId: string; orderId: string }[]>(`${root}/line-deliveries`),
  get: (order: Order) => json<LabelDocument>(orderUrl(order)),
  pickupOptions: (order: Order) => json<{ arranged: boolean; options: PickupOption[] }>(`${orderUrl(order)}/pickup-options`),
  generate: (order: Order, draft: LabelDraft, intent: 'arrange' | 'read-label') =>
    json<LabelRecord>(`${orderUrl(order)}/generate`, 'POST', { ...draft, intent }),
  remember: (order: Order, index: number, name: string) => json(`${orderUrl(order)}/names/${index}`, 'PUT', { name }),
  imageUrl: (order: Order, version: string) => `${orderUrl(order)}/image?v=${encodeURIComponent(version)}`,
}
