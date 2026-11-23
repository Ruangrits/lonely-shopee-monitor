import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ShippingLabelStore } from '../dist/infrastructure/shipping-label/shipping-label.store.js'
import { ManageShippingLabelsUseCase } from '../dist/usecases/manage-shipping-labels.usecase.js'

const accountId = 'shop-one'
const orderId = '261100TEST01'
const input = { lines: [{ name: 'ชุดเด็ก', options: 'สีฟ้า 1 ชิ้น' }], text: 'ชุดเด็ก\nสีฟ้า 1 ชิ้น' }
const originalPdf = Buffer.from('%PDF-test')
const image = Buffer.from('PNG-test')

function setup(t, { arranged = false, carrier = 'spx', multiplePackages = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'label-workflow-test-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const store = new ShippingLabelStore(temp)
  const order = {
    orderId, buyerName: '', orderTime: '', status: '',
    items: [{ productId: '123', productName: 'สินค้า', variant: 'สีฟ้า', quantity: 1, imageUrl: '' }],
    shipping: { arranged, carrier, multiplePackages, pickupOnly: false, packageNumber: 'package-1' },
  }
  const result = { accountId, toShipOrders: [order] }
  const calls = { arrange: 0, download: 0, pickup: undefined }
  const labels = {
    async arrange(_orderId, _shipping, pickup, beforeConfirm) {
      calls.arrange++
      calls.pickup = pickup
      beforeConfirm()
      order.shipping.arranged = true
      return [originalPdf]
    },
    async download() { calls.download++; return [originalPdf] },
    async pickupOptions() { return [{ date: '23-11-2026 จันทร์', times: ['12:30 - 15:30'] }] },
  }
  const renderer = {
    preflight() {},
    async checkDocument() {},
    async render() { return { image, widthMm: 210, heightMm: 297 } },
  }
  function service() {
    return new ManageShippingLabelsUseCase(new Map([[accountId, {
      name: 'Shop One', latest: { getLatest: () => result },
      orders: { async fetchAll() { return result } }, labels,
    }]]), store, renderer)
  }
  return { store, order, result, calls, labels, renderer, service }
}

test('an order outside the current feed can re-render its original PDF', async t => {
  const { store, result, calls, service } = setup(t)
  const label = await service().generate(accountId, orderId, input, 'arrange')
  result.toShipOrders = []
  assert.deepEqual(service().list().map(order => order.orderId), [orderId])
  const edited = { ...input, text: 'แก้ชื่อ\nสีฟ้า 1 ชิ้น' }
  const updated = await service().generate(accountId, orderId, edited, 'read-label')
  assert.equal(calls.arrange, 1)
  assert.equal(calls.download, 0)
  assert.equal(updated.firstCreatedAt, label.firstCreatedAt)
  assert.notEqual(updated.imageVersion, label.imageVersion)
  assert.deepEqual(store.readPdf(accountId, orderId), originalPdf)
})

test('an existing Shopee shipment opens the print flow without confirming again', async t => {
  const { calls, service } = setup(t, { arranged: true })
  await service().generate(accountId, orderId, input, 'read-label')
  assert.equal(calls.arrange, 0)
  assert.equal(calls.download, 1)
})

test('read-label intent cannot accidentally confirm a fresh unprocessed order', async t => {
  const { calls, service } = setup(t)
  await assert.rejects(service().generate(accountId, orderId, input, 'read-label'), /ยังไม่ดำเนินการ/)
  assert.equal(calls.arrange, 0)
})

test('uncertain Shopee confirmation remains guarded across backend restarts', async t => {
  const { store, order, calls, labels, service } = setup(t)
  labels.arrange = async (_orderId, _shipping, _pickup, beforeConfirm) => {
    calls.arrange++
    beforeConfirm()
    throw new Error('lost connection')
  }
  await assert.rejects(service().generate(accountId, orderId, input, 'arrange'), /lost connection/)
  assert.equal(store.get(accountId, orderId).confirmationPending, true)
  await assert.rejects(service().generate(accountId, orderId, input, 'arrange'), /ครั้งก่อน/)
  order.shipping.arranged = true
  await service().generate(accountId, orderId, input, 'arrange')
  assert.equal(calls.arrange, 1)
  assert.equal(calls.download, 1)
})

test('PDF stays available when the packing text overflows the real label', async t => {
  const { store, renderer, calls, service } = setup(t)
  const render = renderer.render
  renderer.render = async () => { throw new Error('overflow') }
  await assert.rejects(service().generate(accountId, orderId, input, 'arrange'), /overflow/)
  assert.equal(store.hasPdf(accountId, orderId), true)
  assert.equal(store.get(accountId, orderId).imageVersion, undefined)
  renderer.render = render
  await service().generate(accountId, orderId, input, 'read-label')
  assert.equal(calls.arrange, 1)
  assert.equal(calls.download, 0)
})

test('multiple packages are routed to Seller Centre', async t => {
  const { calls, service } = setup(t, { multiplePackages: true })
  await assert.rejects(service().generate(accountId, orderId, input, 'arrange'), /หลายพัสดุ/)
  assert.equal(calls.arrange, 0)
})

test('an Express pickup passes the selected date and time, and remembers only the name', async t => {
  const { calls, service } = setup(t, { carrier: 'express' })
  const label = service()
  const { options } = await label.pickupOptions(accountId, orderId)
  const pickup = { date: options[0].date, time: options[0].times[0] }
  label.rememberName(accountId, orderId, 0, 'ชื่อที่จำ')
  assert.deepEqual(label.get(accountId, orderId).rememberedNames, { 123: 'ชื่อที่จำ' })
  await label.generate(accountId, orderId, { ...input, pickup }, 'arrange')
  assert.deepEqual(calls.pickup, pickup)
})
