import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import express from 'express'
import { LineMessaging } from '../dist/infrastructure/line-messaging.js'
import { ShippingLabelStore } from '../dist/infrastructure/shipping-label/shipping-label.store.js'
import { createLineWebhookRoutes } from '../dist/routes/line-webhook.routes.js'
import { createShippingLabelRoutes } from '../dist/routes/shipping-label.routes.js'
import { ManageShippingLabelsUseCase } from '../dist/usecases/manage-shipping-labels.usecase.js'

test('a saved PNG is automatically sent to LINE and stays available when LINE rejects the message', async t => {
  const secret = 'fixture-secret'
  const target = 'C' + '1'.repeat(32)
  const accountId = 'fixture'
  const orderId = 'ORDER123456'
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'line-label-test-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const image = createCanvas(1200, 1800).toBuffer('image/png')
  const updatedCanvas = createCanvas(1200, 1800)
  updatedCanvas.getContext('2d').fillRect(5, 5, 20, 20)
  const updatedImage = updatedCanvas.toBuffer('image/png')
  const store = new ShippingLabelStore(tmp)
  const calls = []
  let rejectMessage = false
  let rejectRender = false
  let pdfRequests = 0
  const line = new LineMessaging({
    LINE_CHANNEL_SECRET: secret,
    LINE_CHANNEL_ACCESS_TOKEN: 'fixture-token',
    LINE_TARGET_ID: target,
    LINE_PUBLIC_BASE_URL: 'https://labels.example.test',
  }, async (url, init) => {
    assert.equal(url, 'https://api.line.me/v2/bot/message/push')
    const saved = store.get(accountId, orderId)
    assert.equal(init.headers['X-Line-Retry-Key'], saved.imageVersion)
    assert.deepEqual(fs.readFileSync(store.artifactPath(accountId, orderId, 'png')), saved.text.includes('ปรับข้อความ') ? updatedImage : image)
    calls.push(JSON.parse(init.body))
    return new Response('{}', { status: rejectMessage ? 429 : 200 })
  })
  const order = {
    orderId, status: 'ดำเนินการแล้ว', items: [{ productId: '123' }],
    shipping: { carrier: 'spx', arranged: true, pickupOnly: false, multiplePackages: false },
  }
  const result = { accountId, platform: 'shopee', toShipOrders: [order] }
  const renderer = {
    preflight() {},
    async checkDocument() {},
    async render() {
      if (rejectRender) throw new Error('render failed')
      return { image: rejectMessage ? updatedImage : image, widthMm: 210, heightMm: 297 }
    },
  }
  const useCase = new ManageShippingLabelsUseCase(new Map([[accountId, {
    name: 'Fixture', platform: 'shopee', orders: { fetchAll: async () => result }, latest: { getLatest: () => result },
    labels: {
      blockReason: () => undefined,
      presentation: () => ({ carrierName: 'SPX Express', requiresPickupSlot: false, packingTextPrefix: [], arrangeActionLabel: 'ทำใบปะหน้า' }),
      getDocument: async () => { pdfRequests++; return [Buffer.from('%PDF-test')] },
    },
    labelRenderer: renderer,
  }]]), store, line)
  const app = express()
  app.use('/api/line/webhook', createLineWebhookRoutes(line))
  app.use(express.json())
  app.use('/api/shipping-labels', createShippingLabelRoutes(useCase, line))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const origin = 'http://127.0.0.1:' + server.address().port
  const post = (url, body, headers) => fetch(origin + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  })

  const webhook = '/api/line/webhook'
  const raw = '{ "events": [] }'
  const signature = createHmac('sha256', secret).update(raw).digest('base64')
  assert.equal((await post(webhook, raw, { 'x-line-signature': signature })).status, 200)
  assert.equal((await post(webhook, '{"events":[]}', { 'x-line-signature': signature })).status, 401)

  const label = '/api/shipping-labels/fixture/ORDER123456'
  const deliveries = async () => (await fetch(origin + '/api/shipping-labels/line-deliveries')).json()
  const activity = async () => (await fetch(origin + '/api/shipping-labels/activity')).json()
  const generate = text => post(label + '/generate', JSON.stringify({
    intent: 'read-label', text, lines: [{ name: text, options: '' }],
  }))
  rejectRender = true
  assert.equal((await generate('ชุด')).status, 502)
  assert.equal(calls.length, 0)
  assert.deepEqual(await deliveries(), [])
  assert.deepEqual(await activity(), [])
  rejectRender = false
  const first = await generate('ชุด')
  assert.equal(first.status, 200)
  const firstRecord = await first.json()
  assert.equal(firstRecord.lineDelivery, 'accepted')
  assert.equal(firstRecord.lineDelivered, true)
  const deliveredOrder = [{ accountId, orderId }]
  store.save({ ...firstRecord, lineDelivery: 'failed', lineDelivered: undefined })
  assert.deepEqual(await activity(), [{ accountId, orderId, lineDelivered: false }])
  store.save({ ...firstRecord, lineDelivered: undefined })
  assert.deepEqual(await deliveries(), deliveredOrder)
  assert.deepEqual(await activity(), [{ accountId, orderId, lineDelivered: true }])
  assert.equal(calls.length, 1)

  const { to, messages: [message] } = calls[0]
  assert.equal(to, target)
  assert.equal(message.type, 'image')
  const original = new URL(message.originalContentUrl)
  const preview = new URL(message.previewImageUrl)
  assert.equal(original.origin, 'https://labels.example.test')
  const png = await fetch(origin + original.pathname + original.search)
  assert.equal(png.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await png.arrayBuffer()), image)
  const jpeg = await fetch(origin + preview.pathname + preview.search)
  assert.equal(jpeg.headers.get('content-type'), 'image/jpeg')
  const previewBytes = Buffer.from(await jpeg.arrayBuffer())
  assert.ok(previewBytes.byteLength < 1_000_000)
  const tampered = new URL(original)
  tampered.searchParams.set('kind', 'preview')
  assert.equal((await fetch(origin + tampered.pathname + tampered.search)).status, 403)
  assert.equal((await fetch(origin + label + '/image')).status, 200)
  assert.equal(calls.length, 1)

  rejectMessage = true
  const second = await generate('ชุดปรับข้อความใหม่')
  assert.equal(second.status, 200)
  const secondRecord = await second.json()
  assert.equal(secondRecord.lineDelivery, 'failed')
  assert.equal(secondRecord.lineDelivered, true)
  assert.deepEqual(await deliveries(), deliveredOrder)
  assert.equal((await (await fetch(origin + label)).json()).record.lineDelivery, 'failed')
  const latest = await fetch(origin + label + '/image')
  assert.equal(latest.status, 200)
  assert.deepEqual(Buffer.from(await latest.arrayBuffer()), updatedImage)
  const oldPng = await fetch(origin + original.pathname + original.search)
  assert.equal(oldPng.status, 200)
  assert.deepEqual(Buffer.from(await oldPng.arrayBuffer()), image)
  const oldPreview = await fetch(origin + preview.pathname + preview.search)
  assert.equal(oldPreview.status, 200)
  assert.deepEqual(Buffer.from(await oldPreview.arrayBuffer()), previewBytes)
  const reopened = new ShippingLabelStore(tmp)
  assert.deepEqual(fs.readFileSync(reopened.archivedImagePath(accountId, orderId, firstRecord.imageVersion)), image)
  const expired = new URL(original)
  const expiry = String(Math.floor(Date.now() / 1000) - 1)
  expired.searchParams.set('expires', expiry)
  expired.searchParams.set('signature', createHmac('sha256', secret)
    .update(JSON.stringify(['shipping-label-line-image', accountId, orderId, firstRecord.imageVersion, 'original', expiry])).digest('hex'))
  assert.equal((await fetch(origin + expired.pathname + expired.search)).status, 403)
  assert.equal(calls.length, 2)
  rejectMessage = false
  await assert.rejects(useCase.retryLine(accountId, orderId, firstRecord.imageVersion), /ไม่พบรูปฉบับนี้/)
  const retried = await useCase.retryLine(accountId, orderId, secondRecord.imageVersion)
  assert.equal(retried.lineDelivery, 'accepted')
  assert.deepEqual(calls[2], calls[1])
  await useCase.retryLine(accountId, orderId, secondRecord.imageVersion)
  assert.equal(calls.length, 3)
  assert.equal(pdfRequests, 1)
})
