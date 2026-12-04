import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { FileOrderSnapshotStore } from '../dist/infrastructure/order-snapshot.store.js'
import { createOrderRoutes } from '../dist/routes/order.routes.js'
import { createOrderStateRoutes } from '../dist/routes/order-state.routes.js'
import { FetchOrdersUseCase } from '../dist/usecases/fetch-orders.usecase.js'
import { ManagePollingUseCase } from '../dist/usecases/manage-polling.usecase.js'

const scheduler = { getIntervalMs: () => 300_000 }
const order = orderId => ({ orderId, status: 'ยังไม่ดำเนินการ', items: [{ productName: 'ชุดไทย', variant: 'แดง', quantity: 1, imageUrl: '' }] })
const result = (accountId, ids, complete = true) => ({ accountId, accountName: accountId, platform: 'shopee',
  summary: { toShip: ids.length, toShipUnprocessed: ids.length, toShipProcessed: 0 },
  toShipOrders: ids.map(order), legacyOwnershipComplete: complete })

test('snapshot reads immediately, exposes a fast shop and joins concurrent syncs while another shop waits', async t => {
  let release
  const slow = new Promise(resolve => { release = resolve })
  let calls = 0
  const account = (id, load) => {
    const config = { id, name: id, platform: 'shopee', checkAuth: async () => ({ loggedIn: true }), orders: { fetchAll: load } }
    return { ...config, latest: new FetchOrdersUseCase(config) }
  }
  const fast = account('fast', async () => result('fast', ['FAST-1']))
  const delayed = account('slow', async () => { calls++; await slow; return result('slow', ['SLOW-1']) })
  const rounds = []
  const polling = new ManagePollingUseCase([fast, delayed], scheduler, data => rounds.push(data))
  const app = express()
  app.use('/orders', createOrderRoutes([fast.latest, delayed.latest], { get: () => 'ชิ้น' }, polling, { getAll: () => [] }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { release(); return new Promise(resolve => server.close(resolve)) })
  const url = 'http://127.0.0.1:' + server.address().port + '/orders'
  const read = () => fetch(url + '/snapshot', { signal: AbortSignal.timeout(1000) }).then(r => r.json())
  assert.deepEqual((await read()).accounts, [])
  assert.equal(calls, 0)
  const replies = await Promise.all([1, 2].map(() => fetch(url + '/sync', { method: 'POST', signal: AbortSignal.timeout(1000) })))
  assert.ok(replies.every(response => response.status === 202))
  const snapshot = await read()
  assert.deepEqual(snapshot.accounts.map(entry => entry.accountId), ['fast'])
  assert.deepEqual(snapshot.accountSync.map(entry => entry.status), ['ready', 'syncing'])
  assert.equal(snapshot.accounts[0].toShipOrders[0].items[0].unit, 'ชิ้น')
  assert.equal(calls, 1)
  assert.deepEqual(rounds, [])
  const joined = polling.refresh()
  release()
  await joined
  assert.equal(rounds.length, 1)
  assert.deepEqual((await read()).accounts.map(entry => entry.accountId), ['fast', 'slow'])
})

test('recovering a saved feed retains it on an incomplete read and refuses packing once a complete read drops the order', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orders-snapshot-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = new FileOrderSnapshotStore(path.join(root, 'shop.json'))
  let response = result('shop', ['PACK-1'])
  const config = { id: 'shop', name: 'Shop', platform: 'shopee', checkAuth: async () => ({ loggedIn: true }), orders: { fetchAll: async () => response } }
  await new FetchOrdersUseCase(config, store).execute()
  const latest = new FetchOrdersUseCase(config, store)
  const polling = new ManagePollingUseCase([{ ...config, latest }], scheduler, () => {})
  const app = express()
  app.use(express.json())
  let writes = 0
  app.use('/states', createOrderStateRoutes({ get: () => undefined, set: () => { writes++ } }, {
    hasAccount: id => id === config.id, legacyOwner: () => undefined,
    verifyPackingOrder: order => polling.verifyPackingOrder(order),
  }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const pack = () => fetch('http://127.0.0.1:' + server.address().port + '/states/PACK-1/processing?accountId=shop', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: 'no_stock', reason: 'out_of_stock', imageUrls: [] }),
  })
  assert.equal(latest.getLatest().toShipOrders[0].orderId, 'PACK-1')
  response = result('shop', [], false)
  assert.equal((await pack()).status, 503)
  assert.equal(polling.getAccounts()[0].status, 'failed')
  assert.equal(latest.getLatest().toShipOrders.length, 1)
  assert.equal(store.read().toShipOrders.length, 1)
  response = result('shop', [])
  assert.equal((await pack()).status, 409)
  assert.deepEqual(latest.getLatest().toShipOrders, [])
  assert.equal(polling.getAccounts()[0].status, 'ready')
  assert.equal(writes, 0)
})
