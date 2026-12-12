import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { ShopeeAuthGateway } from '../dist/platforms/shopee/shopee-auth.gateway.js'
import { ShopeeApiGateway } from '../dist/platforms/shopee/shopee-api.gateway.js'
import { ShopeeShippingLabelGateway } from '../dist/platforms/shopee/shopee-shipping-label.gateway.js'
import { CheckShopeeAuth } from '../dist/platforms/shopee/check-shopee-auth.js'

const orderId = '261100TEST01'
const today = '23-11-2026 จันทร์'
const tomorrow = '24-11-2026 อังคาร'
const firstTime = '12:30 - 15:30'
const laterTime = '14:00 - 17:00'
const session = anchor => Object.assign(new ShopeeAuthGateway('fixtures/test-profile'), {
  getPage: () => anchor,
  isActive: () => true,
})
const print = '<button onclick="window.open(\'/awbprint?job_id=test\')">พิมพ์ใบปะหน้าพัสดุ</button>'
const shippingFilters = `
  <div>
    <span>ความเร่งด่วน ในการจัดส่ง</span><button id="all-urgency">ทั้งหมด</button>
    <button aria-pressed="true">ส่งภายในวันนี้ (11)</button><button>ส่งภายในวันพรุ่งนี้ (5)</button>
  </div>`
const searchControls = `
  <div><span>สถานะคำสั่งซื้อ</span><button>ทั้งหมด</button><button>ยังไม่ดำเนินการ (16)</button></div>
  ${shippingFilters}
  <input placeholder="ระบุรหัสคำสั่งซื้อ">
  <button onclick="document.getElementById('result').hidden = !document.getElementById('all-urgency').dataset.selected || document.querySelector('input').value !== '${orderId}'">ตกลง</button>
  <script>document.getElementById('all-urgency').onclick = event => { event.target.dataset.selected = 'true' }</script>`
const form = `
<dialog id="shipment">
  <h2>จัดส่งสินค้า</h2>
  <p id="date-label">วันเข้ารับสินค้า</p><button id="date">${today}</button>
  <div id="dates" role="listbox" hidden><button role="option">${today}</button><button role="option">${tomorrow}</button></div>
  <p id="time-label">ช่วงเวลา</p><button id="time">${firstTime}</button>
  <div id="times" role="listbox" hidden></div>
  <button id="confirm">ยืนยัน</button>
</dialog>
<script>
  const byId = (id) => document.getElementById(id)
  byId('date').onclick = () => { byId('dates').hidden = !byId('dates').hidden }
  byId('date-label').onclick = () => { byId('dates').hidden = true }
  byId('time').onclick = () => {
    byId('times').hidden = !byId('times').hidden
    byId('times').innerHTML = '<button role="option">' + byId('time').textContent + '</button>'
    byId('times').firstElementChild.onclick = () => { byId('times').hidden = true }
  }
  byId('time-label').onclick = () => { byId('times').hidden = true }
  for (const option of byId('dates').children) option.onclick = () => {
    byId('date').textContent = option.textContent
    byId('time').textContent = option.textContent === '${tomorrow}' ? '${laterTime}' : '${firstTime}'
    byId('dates').hidden = true
  }
  byId('confirm').onclick = async () => {
    await fetch('/mock-confirm', { method: 'POST' })
    byId('pickup-action').remove()
    byId('shipment').close()
  }
</script>`

test('Shopee searches tomorrow orders after selecting all shipping urgency', async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  await context.route('https://seller.shopee.co.th/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `
      <nav><button>ทั้งหมด</button></nav>
      <div><span>สถานะคำสั่งซื้อ</span><button>ทั้งหมด</button><button>ยังไม่ดำเนินการ (16)</button></div>
      ${shippingFilters}
      <input placeholder="ระบุรหัสคำสั่งซื้อ"><button id="search">ตกลง</button>
      <article hidden id="result">
        <span>หมายเลขคำสั่งซื้อ ${orderId}</span>
      </article>
      <template id="pickup-button">
        <button id="pickup-action" onclick="document.getElementById('shipment').showModal()">นัดรับสินค้า</button>
      </template>
      ${form}
      <script>
        document.getElementById('all-urgency').onclick = () => {
          document.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false')
          document.getElementById('all-urgency').setAttribute('aria-pressed', 'true')
        }
        document.getElementById('search').onclick = () => {
          const allSelected = document.getElementById('all-urgency').getAttribute('aria-pressed') === 'true'
          const matchingId = document.querySelector('input').value === '${orderId}'
          const result = document.getElementById('result')
          result.hidden = !allSelected || !matchingId
          if (!result.hidden) {
            setTimeout(() => result.append(document.getElementById('pickup-button').content.cloneNode(true)), 350)
          }
        }
      </script>`,
  }))
  const anchor = await context.newPage()
  const gateway = new ShopeeShippingLabelGateway(session(anchor))
  const shipping = { carrier: 'express', arranged: false, multiplePackages: false, pickupOnly: true }
  assert.deepEqual(await gateway.pickupOptions(orderId, shipping), { arranged: false, options: [
    { date: today, times: [firstTime] }, { date: tomorrow, times: [laterTime] },
  ] })
})

test('Drop Off searches all orders, waits for the dialog print button, and reopens existing labels directly', { timeout: 40000 }, async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  let confirmed = 0
  let searches = 0
  let prepared = false
  let syncRequests = 0
  const confirmationStarted = Promise.withResolvers()
  const finishConfirmation = Promise.withResolvers()
  const previews = []
  await context.route('https://seller.shopee.co.th/**', async route => {
    const url = new URL(route.request().url())
    const html = body => route.fulfill({ contentType: 'text/html; charset=utf-8', body })
    if (url.pathname.startsWith('/api/')) {
      syncRequests++
      assert.equal(searches, 1)
      return route.fulfill({ json: { code: 0, data: {} } })
    }
    if (url.pathname === '/mock-confirm') {
      confirmed++
      confirmationStarted.resolve()
      await finishConfirmation.promise
      return route.fulfill({ status: 204 })
    }
    if (url.pathname === '/awbprint') {
      previews.push(url.searchParams.get('job_id'))
      return html(`<h1>พิมพ์เอกสาร</h1><p>${orderId}</p>`)
    }
    if (url.pathname === '/mock-ready') {
      prepared = true
      return route.fulfill({ status: 204 })
    }
    if (url.searchParams.get('source') !== 'all') return route.fulfill({ status: 404 })
    searches++
    if (prepared) return html(`${searchControls}<article hidden id="result"><span>หมายเลขคำสั่งซื้อ ${orderId}</span>${print}</article>`)
    return html(`
      ${searchControls}
      <article hidden id="result"><span>หมายเลขคำสั่งซื้อ ${orderId}</span>
        <button onclick="document.getElementById('shipment').showModal()">จัดส่งสินค้า</button>
      </article>
      <dialog id="shipment">
        <span>หมายเลขคำสั่งซื้อ ${orderId}</span>
        <label><input type="radio" onclick="document.getElementById('submit').disabled = false">ฉันจะจัดส่งเอง</label>
        <button disabled id="submit">ยืนยัน</button>
      </dialog>
      <dialog id="detail"><p>Drop-off Detail</p>
        <button id="first-print" disabled onclick="window.open('/awbprint?job_id=first')">พิมพ์ใบปะหน้าพัสดุ</button>
      </dialog>
      <script>
        document.getElementById('submit').onclick = async () => {
          await fetch('/mock-confirm', { method: 'POST' })
          document.getElementById('shipment').close()
          document.getElementById('detail').showModal()
          setTimeout(async () => {
            await fetch('/mock-ready')
            document.getElementById('first-print').disabled = false
          }, 900)
        }
      </script>
    `)
  })
  const anchor = await context.newPage()
  const auth = session(anchor)
  const gateway = new ShopeeShippingLabelGateway(auth)
  const orders = new ShopeeApiGateway(auth, 'fixture-shop')
  const checkAuth = new CheckShopeeAuth(auth, '', '')
  const shipping = { carrier: 'spx', arranged: false, multiplePackages: false, pickupOnly: false }
  const generating = gateway.getDocument(orderId, shipping, undefined, () => assert.equal(confirmed, 0))
  await Promise.race([confirmationStarted.promise, generating])
  const syncing = orders.fetchAll()
  try {
    assert.deepEqual(await Promise.all([checkAuth.execute(), checkAuth.execute()]), [
      { loggedIn: true }, { loggedIn: true },
    ])
    assert.equal(syncRequests, 0)
    assert.equal(anchor.url(), 'about:blank')
  } finally {
    finishConfirmation.resolve()
  }
  const [files, result] = await Promise.all([generating, syncing])
  assert.equal(result.accountId, 'fixture-shop')
  assert.equal(syncRequests, 3)
  assert.equal(confirmed, 1)
  assert.equal(searches, 1)
  assert.deepEqual(previews, ['first'])
  assert.ok(files.some(file => file.subarray(0, 5).toString() === '%PDF-'))
  await gateway.getDocument(orderId, shipping, undefined, () => assert.fail('Existing label must not confirm again'))
  await gateway.getDocument(orderId, { ...shipping, arranged: true }, undefined, () => assert.fail('Print-only requests must not confirm'))
  assert.equal(searches, 3)
  assert.equal(confirmed, 1)
  assert.deepEqual(previews, ['first', 'test', 'test'])
})

test('Shopee adapter keeps pickup options current and never confirms print-only requests', async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  let confirmed = 0
  let printBeforePickup = 0
  await context.route('https://seller.shopee.co.th/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/mock-confirm') {
      confirmed++
      return route.fulfill({ status: 204 })
    }
    if (url.pathname === '/awbprint') {
      if (!confirmed) printBeforePickup++
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>พิมพ์เอกสาร</h1><p>' + orderId + '</p>' })
    }
    const arranged = confirmed > 0
    const actions = arranged
      ? `<span>รับพัสดุในวันที่24/11/2026</span>${print}`
      : print + '<button id="pickup-action" onclick="document.getElementById(\'shipment\').showModal()">นัดรับสินค้า</button>'
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `${searchControls}<article hidden id="result"><span>หมายเลขคำสั่งซื้อ ${orderId}</span>${actions}</article>${arranged ? '' : form.replace("byId('shipment').close()", '')}`,
    })
  })
  const anchor = await context.newPage()
  const gateway = new ShopeeShippingLabelGateway(session(anchor))
  const shipping = { carrier: 'express', arranged: false, multiplePackages: false, pickupOnly: true }
  const pickup = await gateway.pickupOptions(orderId, shipping)
  assert.deepEqual(pickup, { arranged: false, options: [
    { date: today, times: [firstTime] }, { date: tomorrow, times: [laterTime] },
  ] })
  await assert.rejects(gateway.getDocument(orderId, shipping, { date: today, time: laterTime }, () => {
    assert.fail('Expired time must not pass the confirmation boundary')
  }), /เลือกใหม่/)
  assert.equal(confirmed, 0)
  assert.equal(printBeforePickup, 0)
  assert.equal(confirmed, 0)
  let persisted = false
  const bookedDates = []
  await gateway.getDocument(orderId, shipping, { date: tomorrow, time: laterTime },
    () => { persisted = true }, date => bookedDates.push(date))
  assert.equal(persisted, true)
  assert.equal(confirmed, 1)
  const files = await gateway.getDocument(orderId, { ...shipping, arranged: true }, undefined,
    () => assert.fail('Print-only requests must not confirm'), date => bookedDates.push(date))
  assert.deepEqual(bookedDates, ['24-11-2026', '24-11-2026'])
  assert.ok(files.some(file => file.subarray(0, 5).toString() === '%PDF-'))
  assert.equal(confirmed, 1)
  assert.equal(printBeforePickup, 0)
})

test('Shopee reads the next page before treating a larger order queue as complete', async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  const pages = []
  await context.route('https://seller.shopee.co.th/**', async route => {
    const request = route.request()
    const endpoint = new URL(request.url()).pathname
    if (!endpoint.startsWith('/api/')) return route.fulfill({ body: '<html></html>', contentType: 'text/html' })
    let data = {}
    if (endpoint.endsWith('/search_order_list_index')) {
      const { filter, pagination } = request.postDataJSON()
      const page = pagination.from_page_number
      const count = filter.order_to_ship_status === 1 ? (page === 1 ? 40 : 1) : 0
      pages.push([filter.order_to_ship_status, page])
      data = {
        index_list: Array.from({ length: count }, (_, index) => ({ shop_id: 1, region_id: 'TH', order_id: (page - 1) * 40 + index + 1 })),
        pagination: { total: filter.order_to_ship_status === 1 ? 41 : 0 },
      }
    }
    if (endpoint.endsWith('/get_order_list_card_list')) {
      data = { card_list: request.postDataJSON().order_param_list.map(({ order_id }) => ({
        order_card: { card_header: { order_sn: 'SHOPEE' + order_id } },
      })) }
    }
    return route.fulfill({ json: { code: 0, data } })
  })
  const anchor = await context.newPage()
  await anchor.goto('https://seller.shopee.co.th/portal/sale/order')
  const result = await new ShopeeApiGateway(session(anchor), 'fixture-shop').fetchAll()
  assert.ok(pages.some(([status, page]) => status === 1 && page === 2))
  assert.equal(result.toShipOrders.length, 41)
  assert.equal(result.legacyOwnershipComplete, true)
})
