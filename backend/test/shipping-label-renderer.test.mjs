import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { ShopeeShippingLabelRenderer } from '../dist/platforms/shopee/shopee-shipping-label-renderer.js'

const orderId = '261100TEST01'

function labelPdf(pickupDate = '') {
  const content = `q
15 75 565 335 re W n
15 75 565 335 re S
BT /F1 12 Tf 30 380 Td (${orderId}) Tj ET
${pickupDate ? `BT /F1 11 Tf 200 370 Td (PICKUP DATE) Tj 95 0 Td (${pickupDate}) Tj ET` : ''}
Q
`
  const objects = [
    '<</Type /Catalog /Pages 2 0 R>>',
    '<</Type /Pages /Kids [3 0 R] /Count 1>>',
    '<</Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources <</Font <</F1 4 0 R>>>> /Contents 5 0 R>>',
    '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>',
    `<</Length ${Buffer.byteLength(content)}>>\nstream\n${content}endstream`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf))
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  return Buffer.from(pdf + `trailer\n<</Size ${offsets.length} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`)
}

test('renderer draws clipped PDF content and applies print resolution without losing the measured page size', async () => {
  const renderer = new ShopeeShippingLabelRenderer()
  const result = await renderer.render(
    labelPdf(), orderId, 'express', 'นัดรับ\nไรเดอร์มารับ\nชุดไทย', '2026-11-23T03:00:00Z',
  )
  assert.deepEqual([result.image.readUInt32BE(16), result.image.readUInt32BE(20)], [2479, 3508])
  assert.equal(result.image.subarray(37, 41).toString(), 'pHYs')
  assert.equal(result.image.readUInt32BE(41), 11811)
  const raster = await loadImage(result.image)
  const canvas = createCanvas(raster.width, raster.height)
  const context = canvas.getContext('2d')
  context.drawImage(raster, 0, 0)
  const footer = Math.round(767 * raster.height / 842)
  const strip = context.getImageData(600, footer - 60, 1200, 60)
  let bottomOfText = -1
  for (let i = 0; i < strip.data.length; i += 4) {
    if (strip.data[i] - strip.data[i + 1] > 80) bottomOfText = Math.floor(i / (4 * strip.width))
  }
  const gapMm = (60 - bottomOfText) * 25.4 / 300
  assert.ok(gapMm >= 1.5 && gapMm <= 3.2, `Expected the text to sit close above the table border, got ${gapMm} mm`)
  await assert.rejects(renderer.checkDocument(labelPdf(), 'DIFFERENTORDER'), /ไม่ตรง/)
})

test('standard labels change ink color at midnight in Bangkok', async () => {
  const renderer = new ShopeeShippingLabelRenderer()
  const pdf = labelPdf()
  for (const [carrier, date, expected] of [
    ['spx', '2026-11-23T16:59:00Z', [217, 171, 56]],
    ['spx', '2026-11-23T17:00:00Z', [224, 123, 159]],
    ['flash', '2026-11-23T17:00:00Z', [224, 123, 159]],
  ]) {
    const { image } = await renderer.render(pdf, orderId, carrier, 'ชุดไทย', date)
    const raster = await loadImage(image)
    const canvas = createCanvas(raster.width, raster.height)
    const context = canvas.getContext('2d')
    context.drawImage(raster, 0, 0)
    const footer = Math.round(767 * raster.height / 842)
    const { data } = context.getImageData(600, footer - 150, 1200, 150)
    assert.ok(data.some((red, index) => index % 4 === 0 && red === expected[0]
      && data[index + 1] === expected[1] && data[index + 2] === expected[2]),
    `Expected ${carrier} ink color ${expected.join(',')} at ${date}`)
  }
})

test('Express validates the pickup date on the original PDF', async () => {
  const renderer = new ShopeeShippingLabelRenderer()
  await assert.rejects(renderer.checkDocument(labelPdf('-'), orderId, {}), /วันนัดรับ/)
  await assert.rejects(renderer.checkDocument(labelPdf(), orderId, { date: '09-12-2026' }), /วันนัดรับ/)
  await assert.rejects(renderer.checkDocument(labelPdf('08-12-2026'), orderId, { date: '09-12-2026 พุธ' }), /วันนัดรับ/)
  await renderer.checkDocument(labelPdf('-'), orderId, { date: '09-12-2026' })
  await renderer.checkDocument(labelPdf('09-12-2026'), orderId, { date: '09-12-2026 พุธ' })
})

test('free-form notes stay centered beside the photo and oversized layouts fail before loading photos', async () => {
  const swatch = createCanvas(32, 32)
  swatch.getContext('2d').fillStyle = '#00ef00'
  swatch.getContext('2d').fillRect(0, 0, 32, 32)
  let fetched = 0
  const renderer = new ShopeeShippingLabelRenderer(async () => { fetched++; return swatch.toBuffer('image/png') })
  const text = 'แพ็กแยก 2 ถุง\nส่งพร้อมกัน'
  const photo = { key: 'selected', index: 0, variant: 'สีเขียว', url: 'https://cf.shopee.co.th/file/fixture' }
  const pdf = labelPdf()
  const { image } = await renderer.render(pdf, orderId, 'spx', text, '2026-11-23T16:59:00Z', [photo])
  const raster = await loadImage(image)
  const canvas = createCanvas(raster.width, raster.height)
  const context = canvas.getContext('2d')
  context.drawImage(raster, 0, 0)
  const strip = context.getImageData(0, 2600, raster.width, 590)
  let greenOnLeft = false
  let inkAtCenter = false
  for (let offset = 0; offset < strip.data.length; offset += 4) {
    const x = offset / 4 % strip.width
    const [r, g, b] = strip.data.subarray(offset, offset + 3)
    if (x < 540 && g > 200 && r < 30 && b < 30) greenOnLeft = true
    if (Math.abs(x - raster.width / 2) < 120 && r === 217 && g === 171 && b === 56) inkAtCenter = true
  }
  assert.ok(greenOnLeft)
  assert.ok(inkAtCenter)
  await assert.rejects(renderer.render(pdf, orderId, 'spx', text, '2026-11-23T16:59:00Z',
    Array.from({ length: 9 }, (_, index) => ({ ...photo, index }))), { issue: 'packing-fit' })
  assert.equal(fetched, 1)
})
