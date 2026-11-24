import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import path from 'path'


import { ShopeeAuthGateway } from './infrastructure/shopee/shopee-auth.gateway.js'
import { ShopeeApiGateway } from './infrastructure/shopee/shopee-api.gateway.js'
import { ShopeeShippingLabelGateway } from './infrastructure/shopee/shopee-shipping-label.gateway.js'
import { IntervalScheduler } from './infrastructure/interval-scheduler.js'
import { LineMessaging } from './infrastructure/line-messaging.js'
import { ShippingLabelRenderer } from './infrastructure/shipping-label/shipping-label-renderer.js'
import { ShippingLabelStore } from './infrastructure/shipping-label/shipping-label.store.js'

import { CheckAuthUseCase } from './usecases/check-auth.usecase.js'
import { FetchOrdersUseCase } from './usecases/fetch-orders.usecase.js'
import { ManagePollingUseCase } from './usecases/manage-polling.usecase.js'
import { ManageShippingLabelsUseCase } from './usecases/manage-shipping-labels.usecase.js'

import { createAuthRoutes } from './routes/auth.routes.js'
import { createOrderRoutes } from './routes/order.routes.js'
import { createSettingsRoutes } from './routes/settings.routes.js'
import { createShippingLabelRoutes } from './routes/shipping-label.routes.js'
import { createLineWebhookRoutes } from './routes/line-webhook.routes.js'
import { OrderStateStore } from './infrastructure/order-state.store.js'
import { ProductUnitStore } from './infrastructure/product-unit.store.js'
import { createOrderStateRoutes, createUploadRoutes, IMAGE_BASE } from './routes/order-state.routes.js'

// --- Data directory (configurable via .env) ---
const dataDir = path.resolve(process.env.DATA_DIR || './data')
const legacyShippingLabelDir = path.join(dataDir, 'shipping-labels')
const shippingLabelDir = path.resolve(process.env.SHIPPING_LABEL_DIR || legacyShippingLabelDir)
const packingProductNamesDir = path.resolve(process.env.PACKING_PRODUCT_NAMES_DIR || path.join(dataDir, 'packing-product-names'))

const orderStateStore = new OrderStateStore(path.join(dataDir, 'order-states.json'))
const productUnits = new ProductUnitStore(path.join(dataDir, 'product-units.json'))

// Auto-cleanup admin_completed entries older than 30 days on startup
const autoCleanedCount = orderStateStore.cleanup(30)
if (autoCleanedCount > 0) {
  console.log(`Auto-cleanup: removed ${autoCleanedCount} admin_completed entries older than 30 days`)
}

// --- Accounts config ---
const accounts = [
  {
    id: 'lonely-universe',
    name: 'lonely universe',
    username: process.env.SHOPEE_USERNAME || '',
    password: process.env.SHOPEE_PASSWORD || '',
    profileDir: path.join(dataDir, 'browser-profile-1'),
  },
  {
    id: 'alone-in-universe',
    name: 'alone in universe',
    username: process.env.SHOPEE_USERNAME_2 || '',
    password: process.env.SHOPEE_PASSWORD_2 || '',
    profileDir: path.join(dataDir, 'browser-profile-2'),
  },
].filter((a) => a.username) // only create accounts with credentials

// --- Per-account infrastructure + use cases ---
const checkAuthList: CheckAuthUseCase[] = []
const fetchOrdersList: FetchOrdersUseCase[] = []
const authGateways: ShopeeAuthGateway[] = []
const shippingAccounts: ConstructorParameters<typeof ManageShippingLabelsUseCase>[0] = new Map()

for (const account of accounts) {
  const auth = new ShopeeAuthGateway(account.profileDir)
  const api = new ShopeeApiGateway(auth, account.id, account.name)

  checkAuthList.push(new CheckAuthUseCase(auth, account.username, account.password))
  const orders = new FetchOrdersUseCase(api)
  fetchOrdersList.push(orders)
  authGateways.push(auth)
  shippingAccounts.set(account.id, { name: account.name, orders: api, latest: orders, labels: new ShopeeShippingLabelGateway(auth) })
}

// --- Shared ---
const scheduler = new IntervalScheduler(
  parseInt(process.env.POLLING_INTERVAL || '300') * 1000
)
const managePolling = new ManagePollingUseCase(fetchOrdersList, checkAuthList, scheduler)

// --- App ---
const app = express()
const port = process.env.PORT || 3001

const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:5173')
  .split(',')
  .map(o => o.trim())
  .concat(['http://localhost:6889', 'http://127.0.0.1:6889'])
app.use(cors({ origin: allowedOrigins }))
const line = new LineMessaging(process.env)
app.use('/api/line/webhook', createLineWebhookRoutes(line))
app.use(express.json())

app.use('/api/images', express.static(IMAGE_BASE))

app.use('/api/auth', createAuthRoutes(checkAuthList, managePolling))
app.use('/api/orders', createOrderRoutes(fetchOrdersList, productUnits))
app.use('/api/settings', createSettingsRoutes(managePolling))
app.use('/api/order-states', createOrderStateRoutes(orderStateStore))
app.use('/api/uploads', createUploadRoutes())
let shippingLabels: { store: ShippingLabelStore; routes: ReturnType<typeof createShippingLabelRoutes> } | undefined
app.use('/api/shipping-labels', (req, res, next) => {
  try {
    if (!shippingLabels) {
      const store = new ShippingLabelStore(shippingLabelDir, packingProductNamesDir)
      const transferred = store.copyFrom(legacyShippingLabelDir, [...shippingAccounts.keys()])
      if (transferred) console.log(`Imported ${transferred} shipping labels into the configured storage`)
      const labels = new ManageShippingLabelsUseCase(shippingAccounts, store, new ShippingLabelRenderer(), line)
      shippingLabels = { store, routes: createShippingLabelRoutes(labels, line) }
    }
    shippingLabels.store.assertAvailable()
  } catch (error) {
    console.warn('Shipping label storage unavailable:', error instanceof Error ? error.message : error)
    res.status(503).json({ error: 'ยังเข้าโฟลเดอร์ใบปะหน้าไม่ได้ กรุณาตรวจการเชื่อมต่อ NAS และสิทธิ์เข้าถึงแล้วลองใหม่' })
    return
  }
  shippingLabels.routes(req, res, next)
})

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' })
})

app.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`)
})

// Graceful shutdown — close ALL browsers
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, async () => {
    console.log(`${signal} received, closing browsers...`)
    await Promise.all(authGateways.map((a) => a.close()))
    process.exit(0)
  })
}
