import { API_BASE } from '$lib/core/api-base'
import { Blizzard } from 'th-lonely-universe-web-lib/blizzard'
import { Either } from 'th-lonely-universe-web-lib/fp'
import type { Future } from 'th-lonely-universe-web-lib/async'
import type { LocalOrderState } from './order-state'
import { orderRequestPath, type OrderReference } from './order'

const client = Blizzard(API_BASE, { 'Content-Type': 'application/json' })

export const orderProcessingService = {
  getOrderStates(): Future<unknown, LocalOrderState[]> {
    return client.get('/api/order-states').fetch().readToJson()
      .deserialize<unknown, LocalOrderState[]>((j) => Either.Right(j as LocalOrderState[]))
      .toFuture()
  },

  async saveProcessing(
    order: OrderReference,
    payload: { state: LocalOrderState['state']; reason?: LocalOrderState['reason']; imageUrls: string[] }
  ): Promise<LocalOrderState> {
    const res = await fetch(API_BASE + orderRequestPath('/api/order-states', order, '/processing'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) throw new Error(`Save failed: ${res.status}`)
    return res.json() as Promise<LocalOrderState>
  },

  imageUrl(path: string): string {
    return `${API_BASE}/api/images/${path}`
  },

  async uploadImages(order: OrderReference, files: File[]): Promise<{ imageUrls: string[] }> {
    const formData = new FormData()
    for (const file of files) formData.append('images', file)
    const res = await fetch(API_BASE + orderRequestPath('/api/uploads', order), {
      method: 'POST',
      body: formData,
    })
    if (!res.ok) throw new Error(`Upload failed: ${res.status} ${res.statusText}`)
    return res.json() as Promise<{ imageUrls: string[] }>
  },
}
