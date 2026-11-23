import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { ShopeeShippingLabelGateway } from '../dist/infrastructure/shopee/shopee-shipping-label.gateway.js'

const orderId = '261100TEST01'
const today = '23-11-2026 จันทร์'
const tomorrow = '24-11-2026 อังคาร'
const firstTime = '12:30 - 15:30'
const laterTime = '14:00 - 17:00'
const print = '<button onclick="window.open(\'/awbprint?job_id=test\')">พิมพ์ใบปะหน้าพัสดุ</button>'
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

test('Shopee adapter keeps pickup options current and never confirms print-only requests', async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  let confirmed = 0
  await context.route('https://seller.shopee.co.th/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/mock-confirm') {
      confirmed++
      return route.fulfill({ status: 204 })
    }
    if (url.pathname === '/awbprint') {
      return route.fulfill({ contentType: 'text/html', body: '<h1>พิมพ์เอกสาร</h1><p>' + orderId + '</p>' })
    }
    const processed = url.searchParams.get('source') === 'processed'
    const actions = processed
      ? print
      : '<button id="pickup-action" onclick="document.getElementById(\'shipment\').showModal()">นัดรับสินค้า</button>' + print
    return route.fulfill({
      contentType: 'text/html',
      body: `<article><span>หมายเลขคำสั่งซื้อ ${orderId}</span>${actions}</article>${processed ? '' : form}`,
    })
  })
  const anchor = await context.newPage()
  const gateway = new ShopeeShippingLabelGateway({ getPage: () => anchor, isActive: () => true })
  const options = await gateway.pickupOptions(orderId)
  assert.deepEqual(options, [{ date: today, times: [firstTime] }, { date: tomorrow, times: [laterTime] }])
  const shipping = { carrier: 'express', arranged: false, multiplePackages: false, pickupOnly: true }
  await assert.rejects(gateway.arrange(orderId, shipping, { date: today, time: laterTime }, () => {
    assert.fail('Expired time must not pass the confirmation boundary')
  }), /เลือกใหม่/)
  assert.equal(confirmed, 0)
  const files = await gateway.download(orderId, { ...shipping, arranged: true })
  assert.equal(confirmed, 0)
  assert.ok(files.some(file => file.subarray(0, 5).toString() === '%PDF-'))
  let persisted = false
  await gateway.arrange(orderId, shipping, { date: tomorrow, time: laterTime }, () => { persisted = true })
  assert.equal(persisted, true)
  assert.equal(confirmed, 1)
})
