import { createRequire } from 'node:module'
import path from 'node:path'
import { createCanvas, GlobalFonts, type Canvas } from '@napi-rs/canvas'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { ShippingLabelError } from '../../domain/shipping-label.js'
import type { ShippingLabelRendererPort } from '../../domain/shipping-label.js'

const dpi = 300
const scale = dpi / 72
const maxPdfBytes = 12 * 1024 * 1024
const thaiFont = ['Noto Sans Thai', 'Sukhumvit Set', 'Loma'].find(font => GlobalFonts.has(font))
const pdfjsDir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const pickupHeader = ['นัดรับ', 'ไรเดอร์มารับ']
const dayColors = ['#db6b76', '#d9ab38', '#e07b9f', '#58b07e', '#e38f4d', '#57a0d6', '#a67bd4']
const thaiDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'Asia/Bangkok' })
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

interface PageLayout {
  canvas: Canvas
  width: number
  height: number
  top: number
  bottom: number
}
export interface LabelSize {
  widthMm: number
  heightMm: number
}

export class ShopeeShippingLabelRenderer implements ShippingLabelRendererPort {
  preflight(text: string, carrier: string) {
    // All three reference labels leave about 291 pt after a single item.
    this.layout(createCanvas(1, 1), text, carrier, 537, 291)
  }

  async checkDocument(pdf: Buffer, orderId: string): Promise<LabelSize> {
    const layout = await this.readPage(pdf, orderId)
    return { widthMm: layout.width * 25.4 / 72, heightMm: layout.height * 25.4 / 72 }
  }

  async render(pdf: Buffer, orderId: string, carrier: string, text: string, renderedAt: string) {
    const { canvas, width, height, top, bottom } = await this.readPage(pdf, orderId)
    const context = canvas.getContext('2d')
    const lines = this.layout(canvas, text, carrier, width - 56, bottom - top)
    let y = bottom
    context.scale(canvas.width / width, canvas.height / height)
    context.textAlign = 'center'
    context.textBaseline = 'alphabetic'
    context.fillStyle = carrier === 'express' ? '#d41f2e' : dayColors[weekdays.indexOf(thaiDay.format(new Date(renderedAt)))]
    for (const line of lines.reverse()) {
      context.font = line.font
      context.fillText(line.text, width / 2, y - line.descent)
      y -= line.height
    }
    return { image: withPrintResolution(canvas.toBuffer('image/png')), widthMm: width * 25.4 / 72, heightMm: height * 25.4 / 72 }
  }

  private layout(canvas: Canvas, text: string, carrier: string, width: number, height: number) {
    if (!thaiFont) throw new ShippingLabelError('ไม่พบแบบอักษรภาษาไทยบน backend', 503)
    const values = text.trim().split(/\r?\n/).map(line => line.trim())
    if (!values.some(Boolean) || (carrier === 'express' && pickupHeader.some((header, index) => values[index] !== header))) {
      throw new ShippingLabelError('ตรวจข้อความบนใบปะหน้า สำหรับ Express ให้ขึ้นต้นด้วย นัดรับ และ ไรเดอร์มารับ คนละบรรทัด', 422)
    }
    const context = canvas.getContext('2d')
    context.textBaseline = 'alphabetic'
    const lines = values.map((line, index) => {
      const size = carrier === 'express' && index < 2 ? 28 : 24
      const font = `600 ${size}px "${thaiFont}"`
      context.font = font
      const bounds = context.measureText(line)
      if (Math.max(bounds.width, bounds.actualBoundingBoxLeft + bounds.actualBoundingBoxRight) > width) {
        throw new ShippingLabelError('ข้อความกว้างเกินใบปะหน้า กรุณาแบ่งบรรทัดหรือย่อข้อความ', 422)
      }
      const { actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = bounds
      return { text: line, font, descent, height: line ? Math.max(size + 5, ascent + descent + 4) : 10 }
    })
    if (lines.reduce((sum, line) => sum + line.height, 0) > height) {
      throw new ShippingLabelError('ข้อความไม่พอดีในใบเดียว กรุณาย่อหรือตัดข้อความ', 422)
    }
    return lines
  }

  private async readPage(pdf: Buffer, orderId: string): Promise<PageLayout> {
    if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) || pdf.length > maxPdfBytes) {
      throw new ShippingLabelError('ไฟล์จาก Shopee ไม่ใช่ PDF ใบปะหน้าที่ใช้ได้', 422)
    }
    const task = getDocument({
      data: Uint8Array.from(pdf),
      standardFontDataUrl: path.join(pdfjsDir, 'standard_fonts') + path.sep,
      cMapUrl: path.join(pdfjsDir, 'cmaps') + path.sep,
      wasmUrl: path.join(pdfjsDir, 'wasm') + path.sep,
      disableFontFace: true,
    })
    try {
      const document = await task.promise
      if (document.numPages !== 1) throw new ShippingLabelError('ใบปะหน้าต้องมีหนึ่งหน้า กรุณาจัดการใน Seller Centre', 422)
      const page = await document.getPage(1)
      const text = (await page.getTextContent()).items.flatMap(item => 'str' in item ? [item.str] : []).join(' ')
      if (!text.split(/[^0-9a-z]+/i).includes(orderId) || /ตัวอย่างก่อนพิมพ์|shipping documents have been generated/iu.test(text)) {
        throw new ShippingLabelError('PDF ไม่ตรงกับเลขคำสั่งซื้อหรือยังมีส่วนของหน้าตัวอย่าง Shopee', 422)
      }
      const { width, height } = page.getViewport({ scale: 1 })
      if (width < 280 || width > 850 || height < 400 || height > 1200) {
        throw new ShippingLabelError('ขนาดกระดาษของใบปะหน้ายังไม่รองรับ', 422)
      }
      const viewport = page.getViewport({ scale })
      const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height))
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport, background: '#ffffff' }).promise
      return { canvas, width, height, ...findWhitespace(canvas, height) }
    } finally {
      await task.destroy()
    }
  }
}

function findWhitespace(canvas: Canvas, heightPt: number) {
  const { width, height } = canvas
  const context = canvas.getContext('2d')
  const firstRow = Math.floor(height * 0.48)
  const rows = Math.ceil(height * 0.94) - firstRow
  const pixels = context.getImageData(0, firstRow, width, rows).data
  const margin = Math.ceil(24 * width / 595)
  const minimumRuleWidth = width * 0.75
  function darkPixels(row: number, start: number, end: number, stopAt: number) {
    let dark = 0
    for (let x = start; x < end; x++) {
      const index = (row * width + x) * 4
      if (Math.min(pixels[index], pixels[index + 1], pixels[index + 2]) < 235 && ++dark >= stopAt) break
    }
    return dark
  }
  let bottom = -1
  for (let row = 0; row < rows; row++) {
    const ratio = (row + firstRow) / height
    if (darkPixels(row, margin, width - margin, minimumRuleWidth) >= minimumRuleWidth &&
        ratio > 0.67 && (bottom === -1 || row - bottom < 6)) {
      bottom = row
    }
  }
  if (bottom === -1) throw new ShippingLabelError('หาขอบพื้นที่ข้อความบนใบปะหน้าไม่พบ กรุณาตรวจใบใน Seller Centre', 422)
  // Walk up from the table footer to the last printed item. The inner strip
  // excludes the vertical table rules, but includes all of the new text.
  while (bottom > 0 && darkPixels(bottom, margin, width - margin, 1)) bottom--
  let top = bottom
  while (top > 0 && !darkPixels(top, margin, width - margin, 1)) top--
  const bottomGap = 2 * 72 / 25.4
  return {
    top: (top + firstRow) * heightPt / height + 10,
    bottom: (bottom + firstRow) * heightPt / height - bottomGap,
  }
}

function withPrintResolution(image: Buffer) {
  // png pHYs stores integer pixels per metre. Insert it after IHDR.
  const chunk = Buffer.alloc(21)
  chunk.writeUInt32BE(9)
  chunk.write('pHYs', 4)
  const pixelsPerMetre = Math.round(dpi / 0.0254)
  chunk.writeUInt32BE(pixelsPerMetre, 8)
  chunk.writeUInt32BE(pixelsPerMetre, 12)
  chunk[16] = 1
  let crc = 0xffffffff
  for (const byte of chunk.subarray(4, 17)) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 17)
  return Buffer.concat([image.subarray(0, 33), chunk, image.subarray(33)])
}
