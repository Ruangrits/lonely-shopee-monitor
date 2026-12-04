import assert from 'node:assert/strict'
import fs from 'node:fs'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { orderDirectoryName, orderIdFromDirectory } from '../dist/domain/order-reference.js'
import { ShippingLabelStore } from '../dist/infrastructure/shipping-label/shipping-label.store.js'
import { createAuthRoutes } from '../dist/routes/auth.routes.js'
import { FetchOrdersUseCase } from '../dist/usecases/fetch-orders.usecase.js'

test('one failed marketplace login leaves the other account available and starts polling', async t => {
  let starts = 0
  const app = express()
  app.use('/auth', createAuthRoutes([
    { id: 'store-one', name: 'Shopee shop', platform: 'shopee', async checkAuth() { return { loggedIn: true } } },
    { id: 'store-two', name: 'Lazada shop', platform: 'lazada', async checkAuth() { throw new Error('fixture unavailable') } },
  ], { start() { starts++ } }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/auth/status')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    loggedIn: true,
    accounts: [
      { accountId: 'store-one', accountName: 'Shopee shop', platform: 'shopee', loggedIn: true },
      { accountId: 'store-two', accountName: 'Lazada shop', platform: 'lazada', loggedIn: false },
    ],
  })
  assert.equal(starts, 1)
})

test('rejected account feeds cannot overwrite the latest correct orders or count as fresh', async () => {
  const order = { orderId: 'LZD-01', status: 'ยังไม่ดำเนินการ' }
  const initial = { accountId: 'lazada-one', accountName: 'wrong name', platform: 'lazada', toShipOrders: [order] }
  let response = initial
  const orders = new FetchOrdersUseCase({
    id: 'lazada-one', name: 'Registered shop', platform: 'lazada', orders: { async fetchAll() { return response } },
  })
  assert.equal((await orders.execute()).fresh, true)
  for (const invalid of [
    { ...initial, accountId: 'different-shop' },
    { ...initial, platform: 'shopee' },
    { ...initial, toShipOrders: [{ ...order, orderId: 143 }] },
    { ...initial, toShipOrders: [{ ...order, status: 'pending' }] },
  ]) {
    response = invalid
    const cached = await orders.execute()
    assert.equal(cached.fresh, false)
    assert.equal(cached.accountName, 'Registered shop')
    assert.deepEqual(cached.toShipOrders, [order])
  }
})

test('NAS directory names stay distinct even when the filesystem ignores letter case', () => {
  const orders = ['ABC-123', 'abc-123', 'aBc-123', '01234567890123456789']
  const folders = orders.map(orderDirectoryName)
  assert.equal(new Set(folders.map(folder => folder.toLowerCase())).size, orders.length)
  assert.deepEqual(folders.map(orderIdFromDirectory), orders)
  assert.equal(orderDirectoryName('ABC-123'), 'ABC-123')
})

test('a legacy lowercase directory cannot capture the PDF or metadata of a new uppercase order', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'label-case-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const accountId = 'fixture-store'
  const legacy = { accountId, order: { orderId: 'abc-123' }, text: 'legacy' }
  const current = { accountId, order: { orderId: 'ABC-123' }, text: 'current' }
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok', dateStyle: 'short' }).format(new Date())
  const directory = path.join(root, day, accountId, legacy.order.orderId)
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, 'label.json'), JSON.stringify(legacy))
  fs.writeFileSync(path.join(directory, 'abc-123.pdf'), 'legacy')
  const store = new ShippingLabelStore(root)
  assert.equal(store.hasPdf(accountId, 'ABC-123'), false)
  store.savePdf(accountId, 'ABC-123', Buffer.from('current'))
  store.save(current)
  const restarted = new ShippingLabelStore(root)
  assert.deepEqual(restarted.get(accountId, 'abc-123'), legacy)
  assert.deepEqual(restarted.get(accountId, 'ABC-123'), current)
  assert.equal(restarted.readPdf(accountId, 'abc-123').toString(), 'legacy')
  assert.equal(restarted.readPdf(accountId, 'ABC-123').toString(), 'current')
})
