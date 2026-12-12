import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import path from 'path'
import { createShopeeAccounts } from './platforms/shopee/shopee-accounts.js'
import { createLazadaAccount } from './platforms/lazada/lazada-accounts.js'
import { legacyShopeeOrderOwners } from './platforms/shopee/shopee-order-state-migration.js'
import { Platform } from './domain/entities.js'
import { accountIdPattern, type OrderReference } from './domain/order-reference.js'
import { lineImageLifetimeSeconds, ShippingLabelError, type ShippingLabelRecord } from './domain/shipping-label.js'
import { IntervalScheduler } from './infrastructure/interval-scheduler.js'
import { LineMessaging } from './infrastructure/line-messaging.js'
import { ShippingLabelStore } from './infrastructure/shipping-label/shipping-label.store.js'
import { ShippingLabelQueue, type ShippingLabelJob } from './infrastructure/shipping-label/shipping-label-queue.js'

import { FetchOrdersUseCase, type OrderRefreshResult } from './usecases/fetch-orders.usecase.js'
import { ManagePollingUseCase } from './usecases/manage-polling.usecase.js'
import { ManageShippingLabelsUseCase } from './usecases/manage-shipping-labels.usecase.js'

import { createAuthRoutes } from './routes/auth.routes.js'
import { createOrderRoutes } from './routes/order.routes.js'
import { createSettingsRoutes } from './routes/settings.routes.js'
import { createShippingLabelJobRoutes, createShippingLabelRoutes } from './routes/shipping-label.routes.js'
import { createLineWebhookRoutes } from './routes/line-webhook.routes.js'
import { OrderStateStore } from './infrastructure/order-state.store.js'
import { ProductUnitStore } from './infrastructure/product-unit.store.js'
import { FileOrderSnapshotStore } from './infrastructure/order-snapshot.store.js'
import type { OrderMonitoringAccount } from './domain/platform-account.js'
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

function monitor<T extends OrderMonitoringAccount>(account: T) {
  const store = accountIdPattern.test(account.id) && account.orderCacheKey && /^[a-f0-9]{64}$/.test(account.orderCacheKey)
    ? new FileOrderSnapshotStore(path.join(dataDir, 'order-snapshots', account.platform, account.id, `${account.orderCacheKey}.json`))
    : undefined
  return { ...account, latest: new FetchOrdersUseCase(account, store) }
}
const shopeeAccounts = createShopeeAccounts(process.env, dataDir).map(monitor)
const lazadaAccount = createLazadaAccount(process.env, dataDir)
const accounts = lazadaAccount
  ? [...shopeeAccounts, monitor(lazadaAccount)]
  : shopeeAccounts
const shippingAccounts = new Map(shopeeAccounts.map(account => [account.id, account]))
const accountIds = new Set(accounts.map(account => account.id))
if (accountIds.size !== accounts.length) throw new Error('Platform account IDs must be unique')
if (accounts.some(account => !accountIdPattern.test(account.id))) throw new Error('Invalid platform account ID')
const shopeeAccountIds = new Set(accounts.filter(account => account.platform === Platform.Shopee).map(account => account.id))
let legacyOrderOwners = new Map<string, string>()
const orderAccounts = {
  hasAccount: (accountId: string) => accountIds.has(accountId),
  verifyPackingOrder: (order: OrderReference) => managePolling.verifyPackingOrder(order),
  legacyOwner(orderId: string) {
    const current = legacyOrderOwners.get(orderId)
    if (current) return current
    const saved = orderStateStore.getAll().filter(state => state.orderId === orderId && state.accountId && shopeeAccountIds.has(state.accountId))
    return saved.length === 1 ? saved[0].accountId : undefined
  },
  hasUnresolvedLegacyState(order: OrderReference) {
    return !!order.accountId && shopeeAccountIds.has(order.accountId) &&
      !!orderStateStore.get({ orderId: order.orderId }) && !orderStateStore.get(order)
  },
}
function scopeLegacyOrderStates(results: OrderRefreshResult[]) {
  legacyOrderOwners = legacyShopeeOrderOwners(shopeeAccountIds, results.filter(result => result.fresh))
  try {
    orderStateStore.scopeLegacyOrders(legacyOrderOwners)
  } catch (error) {
    console.error('Could not migrate legacy order states:', error)
  }
}

// --- Shared ---
const scheduler = new IntervalScheduler(
  parseInt(process.env.POLLING_INTERVAL || '300') * 1000
)
const managePolling = new ManagePollingUseCase(accounts, scheduler, scopeLegacyOrderStates)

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

app.use('/api/auth', createAuthRoutes(accounts, managePolling))
app.get('/api/auth/lazada/status', async (_req, res) => {
  res.json(lazadaAccount ? await lazadaAccount.checkAuth() : { loggedIn: false, state: 'not_configured' })
})
app.use('/api/orders', createOrderRoutes(accounts.map(account => account.latest), productUnits, managePolling, orderStateStore))
app.use('/api/settings', createSettingsRoutes(managePolling))
app.use('/api/order-states', createOrderStateRoutes(orderStateStore, orderAccounts))
app.use('/api/uploads', createUploadRoutes(orderAccounts))
interface ShippingLabels {
  store: ShippingLabelStore
  labels: ManageShippingLabelsUseCase
  routes: ReturnType<typeof createShippingLabelRoutes>
}
let shippingLabels: ShippingLabels | undefined

function getShippingLabels(): ShippingLabels {
  if (!shippingLabels) {
    const store = new ShippingLabelStore(shippingLabelDir, packingProductNamesDir)
    const transferred = store.copyFrom(legacyShippingLabelDir, [...shippingAccounts.keys()])
    if (transferred) console.log(`Imported ${transferred} shipping labels into the configured storage`)
    const labels = new ManageShippingLabelsUseCase(shippingAccounts, store, line, orderStateStore)
    shippingLabels = { store, labels, routes: createShippingLabelRoutes(labels, line, labelQueue) }
  }
  shippingLabels.store.assertAvailable()
  return shippingLabels
}

function labelJobResult(record: ShippingLabelRecord) {
  return {
    hasPdf: true,
    imageVersion: record.imageVersion,
    lineAccepted: record.lineDelivery === 'accepted',
    lineRetryUntil: record.lineStartedAt && record.lineStartedAt + lineImageLifetimeSeconds * 1000,
    error: record.lineDelivery === 'failed' ? 'สร้างใบปะหน้าแล้ว แต่ส่งเข้า LINE ไม่สำเร็จ' : undefined,
  }
}

const labelQueue: ShippingLabelQueue = new ShippingLabelQueue(path.join(dataDir, 'shipping-label-jobs.json'), async job => {
  const { accountId, orderId, command } = job
  let ready: ReturnType<typeof getShippingLabels>
  try { ready = getShippingLabels() } catch {
    throw new ShippingLabelError('เข้าโฟลเดอร์ใบปะหน้าไม่ได้ กรุณาตรวจการเชื่อมต่อ NAS แล้วลองอีกครั้ง', 503)
  }
  const { labels, store } = ready
  if (command.kind === 'retry-line') return labelJobResult(await labels.retryLine(accountId, orderId, command.imageVersion))
  const account = shippingAccounts.get(accountId)
  if (!account) throw new ShippingLabelError('ไม่พบบัญชีร้านค้านี้', 404)
  const currentOrder = account.latest.getLatest().toShipOrders.find(order => order.orderId === orderId)
  const express = account.platform === Platform.Shopee &&
    (currentOrder?.shipping?.carrier === 'express' || store.get(accountId, orderId)?.order.shipping?.carrier === 'express')
  if ((!store.hasPdf(accountId, orderId) || express) && !(await account.checkAuth()).loggedIn) {
    throw new ShippingLabelError('กรุณาเชื่อมบัญชี Shopee ก่อนลองทำใบปะหน้าอีกครั้ง', 503)
  }
  const record = await labels.generate(accountId, orderId, command.draft, command.intent, job.id)
  if (express) void managePolling.refresh()
  return labelJobResult(record)
}, (job: ShippingLabelJob) => {
  const { store } = getShippingLabels()
  const record = store.get(job.accountId, job.orderId)
  if (!record || (job.command.kind === 'generate' ? record.jobId !== job.id : record.imageVersion !== job.command.imageVersion)) return
  if (!record.imageVersion) return { hasPdf: store.hasPdf(job.accountId, job.orderId), error: 'งานหยุดระหว่างทำใบปะหน้า กรุณาตรวจสถานะก่อนลองอีกครั้ง' }
  const result = labelJobResult(record)
  if (line.sendingEnabled && !record.lineDelivery) result.error = 'สร้างใบปะหน้าแล้ว แต่ยังยืนยันผลส่ง LINE ไม่ได้ กรุณาตรวจแชต'
  return result
})
app.use('/api/shipping-labels/jobs', createShippingLabelJobRoutes(labelQueue, accountId => shippingAccounts.get(accountId)?.name))
app.use('/api/shipping-labels', (req, res, next) => {
  let ready: ReturnType<typeof getShippingLabels>
  try {
    ready = getShippingLabels()
  } catch (error) {
    console.warn('Shipping label storage unavailable:', error instanceof Error ? error.message : error)
    res.status(503).json({ error: 'ยังเข้าโฟลเดอร์ใบปะหน้าไม่ได้ กรุณาตรวจการเชื่อมต่อ NAS และสิทธิ์เข้าถึงแล้วลองใหม่' })
    return
  }
  ready.routes(req, res, next)
})

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' })
})

app.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`)
  labelQueue.start()
  managePolling.start()
})

// Graceful shutdown — close ALL browsers
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, async () => {
    console.log(`${signal} received, closing browsers...`)
    labelQueue.stop()
    managePolling.stop()
    await Promise.all(accounts.map(account => account.close()))
    process.exit(0)
  })
}
