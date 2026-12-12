import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ShippingLabelError } from '../dist/domain/shipping-label.js'
import { ShippingLabelStore } from '../dist/infrastructure/shipping-label/shipping-label.store.js'
import { ManageShippingLabelsUseCase } from '../dist/usecases/manage-shipping-labels.usecase.js'
import { ShopeeShippingLabelGateway } from '../dist/platforms/shopee/shopee-shipping-label.gateway.js'

const accountId = 'shop-one'
const orderId = '261100TEST01'
const input = { lines: [{ name: 'ชุดเด็ก', options: 'สีฟ้า 1 ชิ้น' }], text: 'ชุดเด็ก\nสีฟ้า 1 ชิ้น' }
const originalPdf = Buffer.from('%PDF-test')
const image = Buffer.from('PNG-test')

test('date folders use Bangkok time and keep the original location for reprints', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dated-label-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = new ShippingLabelStore(root)
  const record = { ...input, accountId, order: { orderId }, firstCreatedAt: '2026-11-23T18:00:00Z' }
  store.save(record)
  store.savePdf(accountId, orderId, originalPdf)
  store.rememberName(accountId, '123', 'ชื่อสินค้า')
  const reopened = new ShippingLabelStore(root)
  reopened.save({ ...record, text: 'พิมพ์ใหม่' })
  assert.equal(reopened.artifactPath(accountId, orderId, 'pdf'), path.join(root, '2026-11-24', accountId, orderId, `${orderId}.pdf`))
  assert.deepEqual(reopened.readPdf(accountId, orderId), originalPdf)
  assert.equal(reopened.list([accountId]).length, 1)
  assert.equal(fs.existsSync(path.join(root, 'names', `${accountId}.json`)), true)
})

test('legacy labels and names are copied once and can be removed by date', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'label-migration-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, 'source')
  const target = path.join(root, 'target')
  const oldOrder = path.join(source, accountId, 'orders', orderId)
  fs.mkdirSync(oldOrder, { recursive: true })
  fs.mkdirSync(target)
  const record = { ...input, accountId, order: { orderId }, firstCreatedAt: '2026-11-23T18:00:00Z' }
  fs.writeFileSync(path.join(oldOrder, 'label.json'), JSON.stringify(record))
  fs.writeFileSync(path.join(oldOrder, `${orderId}.pdf`), originalPdf)
  fs.writeFileSync(path.join(oldOrder, `${orderId}.png`), image)
  fs.writeFileSync(path.join(source, accountId, 'names.json'), JSON.stringify({ 123: 'ชื่อเดิม', 124: 'ชื่อที่นำเข้า' }))
  const store = new ShippingLabelStore(target)
  store.rememberName(accountId, '123', 'ชื่อที่แก้แล้ว')
  assert.equal(store.copyFrom(source, [accountId]), 1)
  assert.deepEqual(store.getNames(accountId), { 123: 'ชื่อที่แก้แล้ว', 124: 'ชื่อที่นำเข้า' })
  assert.deepEqual(store.readPdf(accountId, orderId), originalPdf)
  assert.deepEqual(fs.readFileSync(store.artifactPath(accountId, orderId, 'png')), image)
  assert.equal(fs.existsSync(path.join(oldOrder, `${orderId}.pdf`)), true)
  fs.rmSync(path.join(target, '2026-11-24'), { recursive: true })
  const reopened = new ShippingLabelStore(target)
  assert.equal(reopened.copyFrom(source, [accountId]), 0)
  assert.deepEqual(reopened.list([accountId]), [])
  assert.equal(reopened.getNames(accountId)[124], 'ชื่อที่นำเข้า')
})

test('initialization creates both folders and moves saved names out of the label folder', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'packing-name-store-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const labels = path.join(root, 'nas', 'shipping-labels')
  const names = path.join(root, 'nas', 'packing-product-names')
  const store = new ShippingLabelStore(labels, names)
  assert.ok(fs.statSync(labels).isDirectory())
  assert.ok(fs.statSync(names).isDirectory())
  store.rememberName(accountId, '123', 'ชื่อในโฟลเดอร์ใหม่')

  const previous = new ShippingLabelStore(labels)
  previous.rememberName(accountId, '124', 'ชื่อเดิม')
  const oldAccountFolder = path.join(labels, accountId)
  fs.mkdirSync(oldAccountFolder)
  fs.writeFileSync(path.join(oldAccountFolder, 'names.json'), JSON.stringify({ 125: 'ชื่อจากโครงสร้างรุ่นแรก' }))

  const migrated = new ShippingLabelStore(labels, names)
  assert.deepEqual(migrated.getNames(accountId), {
    123: 'ชื่อในโฟลเดอร์ใหม่', 124: 'ชื่อเดิม', 125: 'ชื่อจากโครงสร้างรุ่นแรก',
  })
  assert.ok(fs.existsSync(path.join(names, `${accountId}.json`)))
  assert.equal(fs.existsSync(path.join(labels, 'names')), false)
  assert.equal(fs.existsSync(path.join(oldAccountFolder, 'names.json')), false)
  assert.deepEqual(new ShippingLabelStore(labels, names).getNames(accountId), migrated.getNames(accountId))
})

function setup(t, { arranged = false, carrier = 'spx', multiplePackages = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'label-workflow-test-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const store = new ShippingLabelStore(temp)
  const order = {
    orderId, buyerName: '', orderTime: '', status: 'ยังไม่ดำเนินการ',
    items: [{ productId: '123', productName: 'สินค้า', variant: 'สีฟ้า', quantity: 1, imageUrl: '' }],
    shipping: { arranged, carrier, multiplePackages, pickupOnly: false, packageNumber: 'package-1' },
  }
  const result = { accountId, platform: 'shopee', toShipOrders: [order] }
  const calls = { arrange: 0, download: 0, pickup: undefined }
  const shopee = new ShopeeShippingLabelGateway({})
  const labels = {
    blockReason: shipping => shopee.blockReason(shipping),
    presentation: shipping => shopee.presentation(shipping),
    packingPhotoUrl: item => shopee.packingPhotoUrl(item),
    async getDocument(_orderId, shipping, pickup, beforeConfirm) {
      if (shipping.arranged) {
        calls.download++
        return [originalPdf]
      }
      calls.arrange++
      calls.pickup = pickup
      beforeConfirm()
      order.shipping.arranged = true
      return [originalPdf]
    },
    async pickupOptions() {
      return { arranged: false, options: [{ date: '23-11-2026 จันทร์', times: ['12:30 - 15:30'] }] }
    },
  }
  const renderer = {
    preflight() {},
    async checkDocument() {},
    async render() { return { image, widthMm: 210, heightMm: 297 } },
  }
  const account = {
    name: 'Shop One', platform: 'shopee', latest: { getLatest: () => result },
    orders: { async fetchAll() { return result } }, labels, labelRenderer: renderer,
  }
  const service = () => new ManageShippingLabelsUseCase(new Map([[accountId, account]]), store)
  return { store, order, result, calls, labels, renderer, account, service }
}

test('each account uses its own document gateway and renderer even when order numbers match', async t => {
  const { store, account, order, calls } = setup(t, { arranged: true })
  const otherAccountId = 'fixture-other-shop'
  const otherOrder = { ...order, shipping: { ...order.shipping, carrier: 'fixture-carrier', multiplePackages: true } }
  const otherResult = { accountId: otherAccountId, platform: 'lazada', toShipOrders: [otherOrder] }
  const otherPdf = Buffer.from('%PDF-other')
  const otherImage = Buffer.from('PNG-other')
  const otherAccount = {
    name: 'Fixture shop', platform: 'lazada',
    orders: { async fetchAll() { return otherResult } },
    latest: { getLatest: () => otherResult },
    labels: {
      blockReason: () => undefined,
      presentation: () => ({
        carrierName: 'Fixture carrier', requiresPickupSlot: true,
        packingTextPrefix: ['รายการแพ็ก'], arrangeActionLabel: 'นัดรับและสร้างใบ',
      }),
      async getDocument(id, shipping) {
        assert.equal(id, orderId)
        assert.equal(shipping.carrier, 'fixture-carrier')
        return [otherPdf]
      },
    },
    labelRenderer: {
      preflight() {},
      async checkDocument(pdf) { assert.deepEqual(pdf, otherPdf) },
      async render() { return { image: otherImage, widthMm: 100, heightMm: 150 } },
    },
  }
  const service = new ManageShippingLabelsUseCase(new Map([[accountId, account], [otherAccountId, otherAccount]]), store)
  assert.equal(service.get(otherAccountId, orderId).presentation.carrierName, 'Fixture carrier')
  await Promise.all([accountId, otherAccountId].map(id => service.generate(id, orderId, input, 'read-label')))
  assert.equal(calls.download, 1)
  assert.deepEqual(fs.readFileSync(service.imagePath(accountId, orderId)), image)
  assert.deepEqual(fs.readFileSync(service.imagePath(otherAccountId, orderId)), otherImage)
  assert.deepEqual(new Map(service.list().map(entry => [entry.accountId, entry.platform])),
    new Map([[accountId, 'shopee'], [otherAccountId, 'lazada']]))
})

test('an order outside the current feed can re-render its original PDF', async t => {
  const monday = new Date('2026-11-23T16:59:00Z')
  const tuesday = new Date('2026-11-23T17:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now: monday })
  const { store, result, calls, renderer, service } = setup(t)
  const renderTimes = []
  renderer.render = async (_pdf, _orderId, _carrier, _text, renderedAt) => {
    renderTimes.push(renderedAt)
    return { image, widthMm: 210, heightMm: 297 }
  }
  const label = await service().generate(accountId, orderId, input, 'arrange')
  const originalPath = store.artifactPath(accountId, orderId, 'png')
  t.mock.timers.setTime(tuesday.getTime())
  result.toShipOrders = []
  assert.deepEqual(service().list().map(order => order.orderId), [orderId])
  const edited = { ...input, text: 'แก้ชื่อ\nสีฟ้า 1 ชิ้น', textMode: 'manual' }
  const updated = await service().generate(accountId, orderId, edited, 'read-label')
  assert.equal(calls.arrange, 1)
  assert.equal(calls.download, 0)
  assert.equal(updated.firstCreatedAt, label.firstCreatedAt)
  assert.deepEqual(renderTimes, [monday.toISOString(), tuesday.toISOString()])
  assert.equal(store.artifactPath(accountId, orderId, 'png'), originalPath)
  assert.notEqual(updated.imageVersion, label.imageVersion)
  assert.equal(service().get(accountId, orderId).record.textMode, 'manual')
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
  const getDocument = labels.getDocument
  labels.getDocument = async (id, shipping, pickup, beforeConfirm) => {
    if (shipping.arranged) return getDocument(id, shipping, pickup, beforeConfirm)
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

test('confirmed Shopee photos and free-form notes survive a failed job and reprint without arranging again', async t => {
  const { store, account, order, renderer, calls } = setup(t)
  order.items[0].imageUrl = 'https://cf.shopee.co.th/file/demo-blue-variant'
  const state = { variantChanges: [] }
  const sent = []
  const service = new ManageShippingLabelsUseCase(new Map([[accountId, account]]), store,
    { sendingEnabled: true, sendImage: async (...args) => { sent.push(args) } }, { get: () => state })
  const [photo] = service.get(accountId, orderId).photos
  const draft = { ...input, text: 'แพ็กแยก 2 ถุง\nฝากแจ้งหน้าร้าน', textMode: 'manual', photoKeys: [photo.key] }
  const render = renderer.render
  renderer.render = async (_pdf, _id, _carrier, text, _date, photos) => {
    assert.equal(text, draft.text)
    assert.deepEqual(photos, [photo])
    throw new ShippingLabelError('ดาวน์โหลดรูปไม่ได้', 422, 'packing-photo', photo.key)
  }
  await assert.rejects(service.generate(accountId, orderId, draft, 'arrange'), { issue: 'packing-photo', photoKey: photo.key })
  assert.deepEqual(sent, [])
  assert.equal(store.hasPdf(accountId, orderId), true)
  assert.deepEqual(store.get(accountId, orderId).photoKeys, draft.photoKeys)
  renderer.render = render
  assert.deepEqual(await service.preview(accountId, orderId, draft), image)
  assert.deepEqual(sent, [])
  const record = await service.generate(accountId, orderId, draft, 'read-label')
  assert.deepEqual(record.photoKeys, draft.photoKeys)
  assert.equal(record.text, draft.text)
  assert.equal(sent.length, 1)
  state.variantChanges = [{ productName: 'สินค้า', originalVariant: 'สีฟ้า', replacementVariant: 'สีเขียว', occurrence: 0 }]
  assert.deepEqual(service.get(accountId, orderId).photos, [])
  await assert.rejects(service.generate(accountId, orderId, draft, 'read-label'), { issue: 'packing-photo' })
  assert.equal(store.get(accountId, orderId).imageVersion, record.imageVersion)
  await service.generate(accountId, orderId, { ...draft, photoKeys: [] }, 'read-label')
  assert.deepEqual([calls.arrange, calls.download, sent.length], [1, 0, 2])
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

test('an old Express PDF cannot stand in for a new pickup or skip downloading the live label', async t => {
  const { store, order, calls, renderer, labels, service } = setup(t, { carrier: 'express', arranged: true })
  const draft = { ...input, pickup: { date: '08-12-2026 อังคาร', time: '14:30 - 17:30' } }
  const refreshed = Buffer.from('%PDF-current-pickup')
  await service().generate(accountId, orderId, draft, 'read-label')
  order.shipping.arranged = false
  assert.equal(service().get(accountId, orderId).arranged, false)
  await assert.rejects(service().generate(accountId, orderId, draft, 'read-label'), /ยังไม่ดำเนินการ/)
  const getDocument = labels.getDocument
  labels.getDocument = async (...args) => { await getDocument(...args); return [refreshed] }
  renderer.render = async pdf => {
    assert.deepEqual(pdf, refreshed)
    return { image, widthMm: 210, heightMm: 297 }
  }
  await service().generate(accountId, orderId, draft, 'arrange')
  assert.equal(calls.arrange, 1)
  assert.deepEqual(calls.pickup, draft.pickup)
  await service().generate(accountId, orderId, { ...draft, pickup: undefined }, 'read-label')
  assert.deepEqual([calls.arrange, calls.download], [1, 2])
})
