import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import express from 'express'
import { OrderStateStore } from '../dist/infrastructure/order-state.store.js'
import { legacyShopeeOrderOwners } from '../dist/platforms/shopee/shopee-order-state-migration.js'

const orderId = 'SAMEORDER123'
const initialImage = '01-11-2026/SAMEORDER123/legacy.png'
const shopee = { accountId: 'shopee-one', platform: 'shopee', legacyOwnershipComplete: true, toShipOrders: [{ orderId }] }
const secondShopee = { accountId: 'shopee-two', platform: 'shopee', legacyOwnershipComplete: true, toShipOrders: [] }
const tiktok = { accountId: 'tiktok-one', platform: 'tiktok', toShipOrders: [{ orderId }] }
const shopeeIds = new Set([shopee.accountId, secondShopee.accountId])

test('legacy ownership is assigned only for unique Shopee orders after all Shopee stores load', () => {
  assert.equal(legacyShopeeOrderOwners(shopeeIds, [shopee, tiktok]).size, 0)
  assert.equal(legacyShopeeOrderOwners(shopeeIds, [shopee, { ...secondShopee, legacyOwnershipComplete: false }]).size, 0)
  assert.equal(legacyShopeeOrderOwners(shopeeIds, [shopee, { ...secondShopee, toShipOrders: [{ orderId }] }]).size, 0)
  assert.deepEqual(legacyShopeeOrderOwners(shopeeIds, [shopee, secondShopee, tiktok]), new Map([[orderId, shopee.accountId]]))
})

test('processing, variants, photo uploads, and legacy migration isolate accounts with the same order number', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'order-state-accounts-'))
  process.env.IMAGE_DIR = path.join(tmp, 'uploads')
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const { createOrderStateRoutes, createUploadRoutes } = await import('../dist/routes/order-state.routes.js')
  const stateFile = path.join(tmp, 'order-states.json')
  fs.writeFileSync(stateFile, JSON.stringify([{
    orderId, state: 'pending', imageUrls: [initialImage], note: 'old Shopee note', processedAt: new Date().toISOString(),
  }]))
  const store = new OrderStateStore(stateFile)
  const owners = legacyShopeeOrderOwners(shopeeIds, [shopee, secondShopee, tiktok])
  const accounts = {
    hasAccount: id => [shopee.accountId, tiktok.accountId].includes(id),
    legacyOwner: id => owners.get(id),
    hasUnresolvedLegacyState: order => shopeeIds.has(order.accountId) &&
      !!store.get({ orderId: order.orderId }) && !store.get(order),
  }

  const app = express()
  app.use(express.json())
  app.use('/states', createOrderStateRoutes(store, accounts))
  app.use('/uploads', createUploadRoutes(accounts))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const origin = 'http://127.0.0.1:' + server.address().port
  const scope = account => '?accountId=' + account.accountId
  const scopedOrder = account => ({ accountId: account.accountId, orderId })
  const write = (route, method, body) => fetch(origin + route, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const unresolved = await write('/states/' + orderId + '/images' + scope(shopee), 'PUT', { add: [], remove: [] })
  assert.equal(unresolved.status, 409)
  store.scopeLegacyOrders(owners)
  store.scopeLegacyOrders(owners)
  async function uploadPhoto(account) {
    const data = new FormData()
    data.append('images', new Blob([account.accountId], { type: 'image/png' }), 'fixture.png')
    const response = await fetch(origin + '/uploads/' + orderId + scope(account), { method: 'POST', body: data })
    assert.equal(response.status, 201)
    const [image] = (await response.json()).imageUrls
    assert.equal(image.split('/')[1], account.accountId)
    assert.equal(fs.readFileSync(path.join(tmp, 'uploads', image), 'utf8'), account.accountId)
    return image
  }
  const [shopeeImage, tiktokImage] = await Promise.all([uploadPhoto(shopee), uploadPhoto(tiktok)])
  const [first, second] = await Promise.all([
    write('/states/' + orderId + '/processing' + scope(shopee), 'POST', { state: 'with_stock', imageUrls: [shopeeImage] }),
    write('/states/' + orderId + '/processing' + scope(tiktok), 'POST', { state: 'no_stock', reason: 'different_variant', imageUrls: [tiktokImage] }),
  ])
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.deepEqual((await first.json()).imageUrls, [initialImage, shopeeImage])
  assert.deepEqual((await second.json()).imageUrls, [tiktokImage])
  const variantChanges = [{ occurrence: 0, productName: 'Fixture', originalVariant: 'blue', replacementVariant: 'green' }]
  const legacyWrite = await write('/states/' + orderId + '/variants', 'PUT', { variantChanges })
  assert.equal(legacyWrite.status, 200)
  assert.equal((await legacyWrite.json()).accountId, shopee.accountId)
  const reopened = new OrderStateStore(stateFile)
  assert.equal(reopened.getAll().length, 2)
  assert.equal(reopened.get(scopedOrder(shopee)).note, 'old Shopee note')
  assert.deepEqual(reopened.get(scopedOrder(shopee)).variantChanges, variantChanges)
  assert.equal(reopened.get(scopedOrder(tiktok)).state, 'no_stock')
  assert.equal(reopened.get(scopedOrder(tiktok)).variantChanges, undefined)
  assert.equal((await write('/states/' + orderId + '?accountId=unknown', 'DELETE')).status, 404)
  assert.equal((await write('/states/' + orderId + scope(tiktok), 'DELETE')).status, 200)
  assert.equal(store.get(scopedOrder(tiktok)), undefined)
  assert.equal(store.get(scopedOrder(shopee)).state, 'with_stock')
})
