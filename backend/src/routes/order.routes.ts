import { Router, type Request, type Response } from 'express'
import type { FetchOrdersUseCase } from '../usecases/fetch-orders.usecase.js'
import type { ProductUnitStore } from '../infrastructure/product-unit.store.js'
import type { OrderStateStore } from '../infrastructure/order-state.store.js'
import type { ManagePollingUseCase } from '../usecases/manage-polling.usecase.js'

export function createOrderRoutes(
  fetchOrdersList: FetchOrdersUseCase[],
  productUnits: ProductUnitStore,
  polling: Pick<ManagePollingUseCase, 'refresh' | 'getAccounts'>,
  orderStates: Pick<OrderStateStore, 'getAll'>,
) {
  const router = Router()

  function orders() {
    return fetchOrdersList.map(account => account.getLatest()).filter(result => result.accountId)
      .map(({ legacyOwnershipComplete: _complete, ...account }) => ({
        ...account,
        toShipOrders: account.toShipOrders.map(order => ({
          ...order,
          items: order.items.map(item => ({
            ...item,
            unit: productUnits.get(account.accountId, item.productName),
          })),
        })),
      }))
  }

  function replySnapshot(res: Response, status = 200) {
    res.set('Cache-Control', 'private, no-store').status(status).json({
      accounts: orders(), accountSync: polling.getAccounts(), states: orderStates.getAll(),
    })
  }

  async function respondWithOrders(_req: Request, res: Response) {
    try {
      await polling.refresh()
      res.set('Cache-Control', 'private, no-store').json({ accounts: orders() })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  }

  router.get('/summary', respondWithOrders)
  router.post('/refresh', respondWithOrders)
  router.get('/snapshot', (_req, res) => replySnapshot(res))
  router.post('/sync', (_req, res) => {
    void polling.refresh()
    replySnapshot(res, 202)
  })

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
