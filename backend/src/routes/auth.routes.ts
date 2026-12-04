import { Router } from 'express'
import type { OrderMonitoringAccount } from '../domain/platform-account.js'
import type { ManagePollingUseCase } from '../usecases/manage-polling.usecase.js'

export function createAuthRoutes(accounts: Pick<OrderMonitoringAccount, 'id' | 'name' | 'platform' | 'checkAuth'>[], polling: ManagePollingUseCase) {
  const router = Router()

  router.get('/status', async (_req, res) => {
    const results = await Promise.all(accounts.map(async ({ id, name, platform, checkAuth }) => {
      const status = { accountId: id, accountName: name, platform, loggedIn: false }
      try {
        status.loggedIn = (await checkAuth()).loggedIn
      } catch (error) {
        console.error(`Auth status failed for account ${id}:`, error)
      }
      return status
    }))
    const loggedIn = results.some(account => account.loggedIn)
    if (loggedIn) polling.start()
    res.json({ loggedIn, accounts: results })
  })

  return router
}
