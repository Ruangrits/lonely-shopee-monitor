import { createRequire } from 'node:module'
import path from 'node:path'
import { createCanvas, GlobalFonts, loadImage, type Canvas } from '@napi-rs/canvas'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { isShopeePackingPhoto } from './shopee-packing-photo.js'
import { ShippingLabelError } from '../../domain/shipping-label.js'
import type { PackingPhoto, ShippingLabelRendererPort } from '../../domain/shipping-label.js'

const dpi = 300
const scale = dpi / 72
const maxPdfBytes = 12 * 1024 * 1024
const thaiFont = ['Noto Sans Thai', 'Sukhumvit Set', 'Loma'].find(font => GlobalFonts.has(font))
const pdfjsDir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const pickupHeader = ['นัดรับ', 'ไรเดอร์มารับ']
const dayColors = ['#db6b76', '#d9ab38', '#e07b9f', '#58b07e', '#e38f4d', '#57a0d6', '#a67bd4']
const thaiDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'Asia/Bangkok' })
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const photoColumn = 92
const photoSizes = [68, 54, 40]
const photoGap = 6
const captionLineHeight = 10
const maxPhotoBytes = 4 * 1024 * 1024
const graphemes = new Intl.Segmenter('th', { granularity: 'grapheme' })

interface PageLayout {
  canvas: Canvas
  width: number
  height: number
  top: number
  bottom: number
}

function wrapCaption(context: ReturnType<Canvas['getContext']>, caption: string) {
  const lines: string[] = []
  let line = ''
  for (const { segment } of graphemes.segment(caption.replace(/\s+/g, ' '))) {
    if (line && context.measureText(line + segment).width > photoColumn - 12) {
      lines.push(line.trim())
      line = ''
    }
    line += segment
  }
  if (line.trim()) lines.push(line.trim())
  return lines
}

async function fetchPhoto(url: string) {
  if (!isShopeePackingPhoto(url)) throw new Error('Invalid Shopee image URL')
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) })
  if (!response.body || !response.ok || !/^image\/(?:jpe?g|png|webp)(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel()
    throw new Error('Invalid Shopee image response')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxPhotoBytes) throw new Error('Shopee image is too large')
    chunks.push(Buffer.from(chunk))
  }
  const bytes = Buffer.concat(chunks, size)
  if (!bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) &&
    !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
    !(bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')) {
    throw new Error('Invalid Shopee image bytes')
  }
  return bytes
}
export interface LabelSize {
  widthMm: number
  heightMm: number
}

export class ShopeeShippingLabelRenderer implements ShippingLabelRendererPort {
  constructor(private readPhoto = fetchPhoto) {}

  preflight(text: string, carrier: string) {
    // All three reference labels leave about 291 pt after a single item.
    this.layout(createCanvas(1, 1), text, carrier, 537, 291)
  }

  async checkDocument(pdf: Buffer, orderId: string, pickup?: { date?: string }): Promise<LabelSize> {
    const layout = await this.readPage(pdf, orderId, pickup)
    return { widthMm: layout.width * 25.4 / 72, heightMm: layout.height * 25.4 / 72 }
  }

  async render(pdf: Buffer, orderId: string, carrier: string, text: string, renderedAt: string, photos: PackingPhoto[] = []) {
    const { canvas, width, height, top, bottom } = await this.readPage(pdf, orderId)
    const context = canvas.getContext('2d')
    const areaWidth = width - 56
    const areaHeight = bottom - top
    const packing = this.packingLayout(canvas, carrier, text, areaWidth, areaHeight, photos)
    const images = await Promise.all(photos.map(async photo => {
      try {
        const image = await loadImage(await this.readPhoto(photo.url))
        if (!image.width || !image.height || Math.max(image.width, image.height) > 4096) throw new Error('Invalid image size')
        return image
      } catch {
        throw new ShippingLabelError(`โหลดรูปของรายการ ${photo.index + 1} ไม่สำเร็จ กรุณาลองใหม่หรือปิดรูปนี้`, 422, 'packing-photo', photo.key)
      }
    }))
    let y = bottom
    context.scale(canvas.width / width, canvas.height / height)
    context.textAlign = 'center'
    context.textBaseline = 'alphabetic'
    context.fillStyle = carrier === 'express' ? '#d41f2e' : dayColors[weekdays.indexOf(thaiDay.format(new Date(renderedAt)))]
    for (const line of packing.lines.reverse()) {
      context.font = line.font
      context.fillText(line.text, width / 2, y - line.descent)
      y -= line.height
    }
    y = bottom
    context.fillStyle = '#1e293b'
    context.font = `600 8px "${thaiFont}"`
    for (let index = images.length - 1; index >= 0; index--) {
      const image = images[index]
      const caption = packing.captions[index]
      const center = 28 + photoColumn / 2
      for (const line of [...caption].reverse()) {
        context.fillText(line, center, y - 2)
        y -= captionLineHeight
      }
      const ratio = packing.size / Math.max(image.width, image.height)
      const imageWidth = image.width * ratio
      const imageHeight = image.height * ratio
      context.drawImage(image, center - imageWidth / 2, y - (packing.size + imageHeight) / 2, imageWidth, imageHeight)
      y -= packing.size + photoGap
    }
    return { image: withPrintResolution(canvas.toBuffer('image/png')), widthMm: width * 25.4 / 72, heightMm: height * 25.4 / 72 }
  }

  private packingLayout(canvas: Canvas, carrier: string, text: string, width: number, height: number, photos: PackingPhoto[]) {
    const fullLines = this.layout(canvas, text, carrier, width, height)
    if (!photos.length) return { lines: fullLines, captions: [], size: 0 }
    const context = canvas.getContext('2d')
    context.font = `600 8px "${thaiFont}"`
    const captions = photos.map(photo => wrapCaption(context, [`#${photo.index + 1}`, photo.variant].filter(Boolean).join(' · ')))
    let lines
    try {
      lines = this.layout(canvas, text, carrier, width - 2 * photoColumn, height)
    } catch (error) {
      if (!(error instanceof ShippingLabelError) || error.issue !== 'packing-fit') throw error
      throw new ShippingLabelError('รูปทำให้พื้นที่ข้อความแคบลง กรุณาแบ่งบรรทัด ย่อข้อความ หรือปิดรูปทั้งหมด', 422, 'packing-fit')
    }
    const captionHeight = captions.flat().length * captionLineHeight
    const totalHeight = (count: number, size: number, captions: number) => count * size + (count - 1) * photoGap + captions
    const size = photoSizes.find(size => totalHeight(photos.length, size, captionHeight) <= height)
    if (size !== undefined) return { lines, captions, size }
    const suggestions = photos.flatMap((photo, index) =>
      photos.length === 1 || totalHeight(photos.length - 1, photoSizes.at(-1)!, captionHeight - captions[index].length * captionLineHeight) <= height
        ? [photo.index + 1] : [])
    throw new ShippingLabelError(suggestions.length
      ? `พื้นที่ไม่พอ ลองปิดรูปของรายการ ${suggestions.join(' หรือ ')}`
      : 'พื้นที่ไม่พอ กรุณาปิดรูปเพิ่มแล้วตรวจใบอีกครั้ง', 422, 'packing-fit')
  }

  private layout(canvas: Canvas, text: string, carrier: string, width: number, height: number) {
    if (!thaiFont) throw new ShippingLabelError('ไม่พบแบบอักษรภาษาไทยบน backend', 503)
    const values = text.split(/\r?\n/)
    if (!text.trim() || (carrier === 'express' && pickupHeader.some((header, index) => values[index]?.trim() !== header))) {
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
        throw new ShippingLabelError('ข้อความกว้างเกินใบปะหน้า กรุณาแบ่งบรรทัดหรือย่อข้อความ', 422, 'packing-fit')
      }
      const { actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = bounds
      return { text: line, font, descent, height: line ? Math.max(size + 5, ascent + descent + 4) : 10 }
    })
    if (lines.reduce((sum, line) => sum + line.height, 0) > height) {
      throw new ShippingLabelError('ข้อความไม่พอดีในใบเดียว กรุณาย่อหรือตัดข้อความ', 422, 'packing-fit')
    }
    return lines
  }

  private async readPage(pdf: Buffer, orderId: string, pickup?: { date?: string }): Promise<PageLayout> {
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
      const items = (await page.getTextContent()).items.filter(item => 'str' in item)
      const text = items.map(item => item.str).join(' ')
      if (!text.split(/[^0-9a-z]+/i).includes(orderId) || /ตัวอย่างก่อนพิมพ์|shipping documents have been generated/iu.test(text)) {
        throw new ShippingLabelError('PDF ไม่ตรงกับเลขคำสั่งซื้อหรือยังมีส่วนของหน้าตัวอย่าง Shopee', 422)
      }
      if (pickup) {
        const pickupLabel = items.find(item => /PICKUP\s+DATE/i.test(item.str))
        const datePattern = /\b\d{2}[-/]\d{2}[-/]\d{4}\b/
        const pickupDate = pickupLabel && [pickupLabel, ...items.filter(item =>
          item.transform[4] > pickupLabel.transform[4] && Math.abs(item.transform[5] - pickupLabel.transform[5]) < 3)]
          .map(item => item.str.match(datePattern)?.[0].replaceAll('/', '-')).find(Boolean)
        const verifiedDate = pickup.date?.match(datePattern)?.[0]?.replaceAll('/', '-')
        // SHP Food can leave this field blank even after Seller Centre shows the booked date.
        if (!pickupLabel || !verifiedDate || (pickupDate && pickupDate !== verifiedDate)) {
          throw new ShippingLabelError('ใบ Express จาก Shopee ยังไม่มีวันนัดรับที่ตรงกัน กรุณาตรวจสถานะและดึงใบล่าสุดอีกครั้ง', 422)
        }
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
