import fs from 'fs'
import path from 'path'
import { randomUUID } from 'node:crypto'
import { orderKey, type OrderReference } from '../domain/order-reference.js'

export interface LocalOrderState extends OrderReference {
  state: 'pending' | 'with_stock' | 'no_stock' | 'admin_completed'
  reason?: 'out_of_stock' | 'different_variant'
  imageUrls: string[]
  note?: string
  processedAt: string
  variantChanges?: VariantChange[]
}

export interface VariantChange {
  occurrence: number
  productName: string
  originalVariant: string
  replacementVariant: string
}

export class OrderStateStore {
  private states: Map<string, LocalOrderState> = new Map()

  constructor(private filePath: string) {
    this.load()
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const data = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as LocalOrderState[]
        for (const state of data) this.states.set(orderKey(state), state)
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      console.warn(`Failed to load order states from ${this.filePath}: ${errorMsg}. Starting with empty state.`)
    }
  }

  private persist(states: Map<string, LocalOrderState>): void {
    const temporary = `${this.filePath}.${randomUUID()}.tmp`
    try {
      const dir = path.dirname(this.filePath)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(temporary, JSON.stringify([...states.values()], null, 2), { mode: 0o600, flag: 'wx' })
      fs.renameSync(temporary, this.filePath)
      this.states = states
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      console.error(`Failed to persist order states to ${this.filePath}: ${errorMsg}`)
      throw new Error(`Failed to persist order state: ${errorMsg}`)
    } finally {
      fs.rmSync(temporary, { force: true })
    }
  }

  getAll(): LocalOrderState[] {
    return [...this.states.values()]
  }

  get(order: OrderReference): LocalOrderState | undefined {
    return this.states.get(orderKey(order))
  }

  set(state: LocalOrderState): void {
    if (!state.orderId || !state.orderId.trim()) {
      throw new Error('orderId is required and cannot be empty')
    }
    if (!state.processedAt) {
      throw new Error('processedAt is required')
    }
    const updated = new Map(this.states)
    updated.set(orderKey(state), state)
    this.persist(updated)
  }

  delete(order: OrderReference): boolean {
    const updated = new Map(this.states)
    if (!updated.delete(orderKey(order))) return false
    this.persist(updated)
    return true
  }

  scopeLegacyOrders(owners: ReadonlyMap<string, string>) {
    const updated = new Map(this.states)
    let changed = false
    for (const [orderId, accountId] of owners) {
      const legacy = orderKey({ orderId })
      const state = updated.get(legacy)
      const scoped = orderKey({ accountId, orderId })
      if (!state || updated.has(scoped)) continue
      updated.set(scoped, { ...state, accountId })
      updated.delete(legacy)
      changed = true
    }
    if (changed) this.persist(updated)
  }

  cleanup(olderThanDays: number): number {
    const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000
    const updated = new Map(this.states)
    let deleted = 0
    for (const [id, state] of this.states) {
      if (state.state === 'admin_completed' && new Date(state.processedAt).getTime() < cutoff) {
        updated.delete(id)
        deleted++
      }
    }
    if (deleted > 0) this.persist(updated)
    return deleted
  }
}
