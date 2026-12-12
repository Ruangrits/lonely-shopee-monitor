import { API_BASE } from '$lib/core/api-base'
import type { Order } from '$lib/orders/order'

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
  photoKeys?: string[]
}

export interface PackingPhoto {
  key: string
  index: number
  url: string
  productName: string
  variant: string
}

export interface LabelRecord extends LabelDraft {
  confirmationPending?: boolean
  livePickupVerified?: true
  firstCreatedAt?: string
  imageVersion?: string
  widthMm?: number
  heightMm?: number
  lineDelivery?: 'accepted' | 'failed'
  lineDelivered?: true
}

export interface LabelJob {
  id: string
  accountId: string
  accountName: string
  orderId: string
  kind: 'generate' | 'retry-line'
  state: 'queued' | 'running' | 'completed' | 'failed'
  imageVersion?: string
  hasPdf?: boolean
  lineAccepted?: boolean
  lineRetryUntil?: number
  error?: string
  issue?: 'packing-fit' | 'packing-photo'
  photoKey?: string
}

export function labelJobStatus(job: LabelJob) {
  switch (job.state) {
    case 'queued': return 'รอทำใบปะหน้า'
    case 'running': return job.kind === 'retry-line' ? 'กำลังส่ง LINE' : 'กำลังทำใบปะหน้า'
    case 'failed': return job.issue === 'packing-photo' ? 'ต้องตรวจรูปสินค้า'
      : job.issue === 'packing-fit' ? 'ต้องปรับใบปะหน้า'
      : job.imageVersion ? 'มีรูปแล้ว · ส่ง LINE ไม่สำเร็จ' : 'ทำใบปะหน้าไม่สำเร็จ'
    case 'completed': return job.lineAccepted ? 'LINE รับรูปแล้ว' : 'ใบปะหน้าพร้อมพิมพ์'
  }
}

export interface LabelDocument {
  carrier: string
  arranged: boolean
  blockReason?: string
  rememberedNames: Record<string, string>
  record?: LabelRecord
  hasPdf: boolean
  liveDocument?: boolean
  photos?: PackingPhoto[]
  presentation?: {
    carrierName: string
    requiresPickupSlot: boolean
    packingTextPrefix: string[]
    arrangeActionLabel: string
  }
}

// Retain the original Shopee contract while the two deployments are upgraded.
export function labelPresentation(document: LabelDocument, platform?: Order['platform']) {
  if (document.presentation) return document.presentation
  const shopee = !platform || platform === 'shopee'
  const express = shopee && document.carrier === 'express'
  const carrierNames = new Map([['spx', 'SPX Express'], ['flash', 'Flash Express'], ['express', 'Express Delivery']])
  return {
    carrierName: (shopee ? carrierNames.get(document.carrier) : undefined) ?? document.carrier,
    requiresPickupSlot: express,
    packingTextPrefix: express ? ['นัดรับ', 'ไรเดอร์มารับ'] : [],
    arrangeActionLabel: express ? 'ยืนยันนัดรับและทำใบปะหน้า'
      : shopee ? 'ยืนยัน Drop Off และทำใบปะหน้า' : 'ยืนยันจัดส่งและทำใบปะหน้า',
  }
}

export interface PickupOption {
  date: string
  times: string[]
}

const root = `${API_BASE}/api/shipping-labels`
const jobUrl = (order: Pick<Order, 'accountId' | 'orderId'>) =>
  `${root}/jobs/${encodeURIComponent(order.accountId ?? '')}/${encodeURIComponent(order.orderId)}`

function orderUrl(order: Pick<Order, 'accountId' | 'orderId'>) {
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
  activity: () => json<{ accountId: string; orderId: string; lineDelivered: boolean }[]>(`${root}/activity`),
  get: (order: Order) => json<LabelDocument>(orderUrl(order)),
  pickupOptions: (order: Order) => json<{ arranged: boolean; options: PickupOption[] }>(`${orderUrl(order)}/pickup-options`),
  async preview(order: Order, draft: LabelDraft, signal: AbortSignal) {
    const response = await fetch(`${orderUrl(order)}/preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft), signal,
    })
    if (!response.ok) {
      const body = await response.json().catch(() => undefined)
      throw Object.assign(new Error(body?.error ?? 'ตรวจตัวอย่างใบปะหน้าไม่สำเร็จ'), { issue: body?.issue })
    }
    return response.blob()
  },
  jobs: () => json<LabelJob[]>(`${root}/jobs`),
  resolveJob: (job: LabelJob) => json<{ ok: true }>(jobUrl(job), 'POST', { kind: 'resolve', requestId: job.id }),
  job: (order: Pick<Order, 'accountId' | 'orderId'>) => json<LabelJob & { draft?: LabelDraft }>(jobUrl(order)),
  enqueue: (order: Order, draft: LabelDraft, intent: 'arrange' | 'read-label', requestId: string) =>
    json<LabelJob>(jobUrl(order), 'POST', { ...draft, intent, requestId, kind: 'generate' }),
  retryLine: (job: LabelJob) => json<LabelJob>(jobUrl(job), 'POST', {
    requestId: crypto.randomUUID(), kind: 'retry-line', imageVersion: job.imageVersion,
  }),
  remember: (order: Order, index: number, name: string) => json(`${orderUrl(order)}/names/${index}`, 'PUT', { name }),
  imageUrl: (order: Pick<Order, 'accountId' | 'orderId'>, version: string) => `${orderUrl(order)}/image?v=${encodeURIComponent(version)}`,
}
