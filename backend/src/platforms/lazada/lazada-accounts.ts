import path from 'node:path'
import { createHash } from 'node:crypto'
import { Platform } from '../../domain/entities.js'
import type { OrderMonitoringAccount } from '../../domain/platform-account.js'
import { LazadaAuthGateway } from './lazada-auth.gateway.js'
import { LazadaOrderGateway } from './lazada-order.gateway.js'

function orderListUrl(value: string | undefined) {
  if (!value?.trim()) return
  try {
    const url = new URL(value.trim())
    if (url.origin === 'https://sellercenter.lazada.co.th' && url.pathname === '/apps/order/list' &&
      !url.username && !url.password && url.searchParams.get('spm')) return url.href
  } catch {
    // Do not expose the configured value in logs.
  }
  console.warn('Ignoring LAZADA_ORDER_LIST_URL: expected a Lazada Seller Center order-list URL with spm')
}

export function createLazadaAccount(env: NodeJS.ProcessEnv, dataDir: string): OrderMonitoringAccount | undefined {
  const username = env.LAZADA_USERNAME?.trim()
  const password = env.LAZADA_PASSWORD
  if (!username || !password) return

  const id = 'lazada-store'
  const name = 'Lazada'
  const auth = new LazadaAuthGateway({
    username,
    password,
    profileDir: path.join(dataDir, 'browser-profile-lazada'),
    headless: (env.LAZADA_HEADLESS || env.HEADLESS) !== 'false',
  })
  return {
    id, name, platform: Platform.Lazada,
    orderCacheKey: createHash('sha256').update(username).digest('hex'),
    checkAuth: () => auth.checkAuth(),
    orders: new LazadaOrderGateway(auth, id, name, orderListUrl(env.LAZADA_ORDER_LIST_URL)),
    close: () => auth.close(),
  }
}
