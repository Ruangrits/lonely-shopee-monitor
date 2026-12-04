import { API_BASE } from '$lib/core/api-base'
import { Blizzard } from 'th-lonely-universe-web-lib/blizzard'
import { Either } from 'th-lonely-universe-web-lib/fp'
import type { Future } from 'th-lonely-universe-web-lib/async'
import type { LocalOrderState } from '$lib/orders/order-state'
import { orderRequestPath, type OrderReference } from '$lib/orders/order'

const client = Blizzard(API_BASE, { 'Content-Type': 'application/json' })
const statePath = (order: OrderReference, suffix?: string) => orderRequestPath('/api/order-states', order, suffix)

type StatePayload = {
  state: LocalOrderState['state']
  reason?: LocalOrderState['reason']
  imageUrls: string[]
  note?: string
}

export const adminService = {
  async updateProductUnits(accountId: string, changes: Array<{ productName: string; unit: string }>): Promise<void> {
    const response = await fetch(`${API_BASE}/api/orders/product-units/${encodeURIComponent(accountId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ changes }),
    })
    if (!response.ok) throw new Error('Product unit update failed')
  },

  async updateImages(order: OrderReference, add: string[], remove: string[]): Promise<void> {
    const response = await fetch(API_BASE + statePath(order, '/images'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ add, remove }),
    })
    if (!response.ok) throw new Error('Image update failed')
  },

  async updateVariants(order: OrderReference, variantChanges: NonNullable<LocalOrderState['variantChanges']>): Promise<void> {
    const response = await fetch(API_BASE + statePath(order, '/variants'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variantChanges }),
    })
    if (!response.ok) throw new Error('Variant update failed')
  },

  /** Create a new state entry (POST) — used when order has no localState yet */
  createOrderState(order: OrderReference, payload: StatePayload): Future<unknown, LocalOrderState> {
    return client.post(statePath(order))
      .withBody(JSON.stringify(payload)).fetch().readToJson()
      .deserialize<unknown, LocalOrderState>((j) => Either.Right(j as LocalOrderState)).toFuture()
  },

  /** Overwrite an existing state entry (PUT) — used when order already has localState */
  updateOrderState(order: OrderReference, payload: StatePayload): Future<unknown, LocalOrderState> {
    return client.put(statePath(order))
      .withBody(JSON.stringify(payload)).fetch().readToJson()
      .deserialize<unknown, LocalOrderState>((j) => Either.Right(j as LocalOrderState)).toFuture()
  },

  /** Delete state entry → order returns to pending (DELETE returns 200 { ok: true }) */
  deleteOrderState(order: OrderReference): Future<unknown, void> {
    return client.delete(statePath(order))
      .fetch().readToJson()
      .deserialize<unknown, void>(() => Either.Right(undefined)).toFuture()
  },
}
