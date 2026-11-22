import { Router, type Request, type Response } from 'express'
import type { FetchOrdersUseCase } from '../usecases/fetch-orders.usecase.js'
import type { ProductUnitStore } from '../infrastructure/product-unit.store.js'

export function createOrderRoutes(fetchOrdersList: FetchOrdersUseCase[], productUnits: ProductUnitStore) {
  const router = Router()

  async function respondWithOrders(_req: Request, res: Response) {
    try {
      const results = await Promise.all(fetchOrdersList.map((f) => f.execute()))
      const accounts = results.map(account => ({
        ...account,
        toShipOrders: account.toShipOrders.map(order => ({
          ...order,
          items: order.items.map(item => ({
            ...item,
            unit: productUnits.get(account.accountId, item.productName),
          })),
        })),
      }))
      res.json({ accounts })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  }

  router.get('/summary', respondWithOrders)
  router.post('/refresh', respondWithOrders)

  router.put('/product-units/:accountId', (req, res) => {
    const { accountId } = req.params
    const changes: unknown = req.body?.changes
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(accountId) || !Array.isArray(changes) || !changes.length ||
        changes.some(change => !change ||
          typeof change.productName !== 'string' || !change.productName.trim() || change.productName.length > 512 ||
          typeof change.unit !== 'string' || change.unit.length > 24 ||
          /[\r\n\t]/.test(change.unit))) {
      res.status(400).json({ error: 'Invalid product units' })
      return
    }
    try {
      productUnits.update(accountId, changes.map(({ productName, unit }) => ({ productName, unit: unit.trim() })))
      res.json({ ok: true })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  return router
}
