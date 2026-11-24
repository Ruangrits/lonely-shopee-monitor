import { Router, type Request, type Response } from 'express'
import { readFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { ShippingLabelError, type ShippingLabelDraft } from '../domain/shipping-label.js'
import type { LineMessaging } from '../infrastructure/line-messaging.js'
import type { ManageShippingLabelsUseCase } from '../usecases/manage-shipping-labels.usecase.js'

function isText(value: unknown, length: number): value is string {
  return typeof value === 'string' && value.length <= length
}

function draftFrom(value: unknown): ShippingLabelDraft {
  const body = value as Partial<ShippingLabelDraft> | undefined
  if (!body || !isText(body.text, 4000) || !body.text.trim() || !Array.isArray(body.lines) ||
      body.lines.length === 0 || body.lines.length > 100 || body.lines.some(line =>
        !line || !isText(line.name, 200) || !line.name.trim() || !isText(line.options, 300)) ||
      (body.textMode !== undefined && body.textMode !== 'automatic' && body.textMode !== 'manual') ||
      (body.pickup !== undefined && (!body.pickup || !isText(body.pickup.date, 100) || !isText(body.pickup.time, 100)))) {
    throw new ShippingLabelError('กรุณากรอกชื่อสินค้าและตรวจข้อความบนใบปะหน้า', 400)
  }
  return {
    text: body.text.trim(), lines: body.lines.map(line => ({ name: line.name.trim(), options: line.options.trim() })),
    textMode: body.textMode,
    pickup: body.pickup ? { date: body.pickup.date, time: body.pickup.time } : undefined,
  }
}

export function createShippingLabelRoutes(labels: ManageShippingLabelsUseCase, line?: LineMessaging) {
  const router = Router()
  const order = Router({ mergeParams: true })
  const ids = (request: Request) => [String(request.params.accountId), String(request.params.orderId)] as const

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store')
    next()
  })
  router.get('/', (_req, res) => { res.json(labels.list()) })
  router.get('/line-deliveries', (_req, res) => { res.json(labels.lineDeliveries()) })
  router.use('/:accountId/:orderId', (req, _res, next) => {
    const [accountId, orderId] = ids(req)
    if (!/^[a-z0-9_-]{1,100}$/i.test(accountId) || !/^[a-z0-9]{1,40}$/i.test(orderId)) {
      throw new ShippingLabelError('เลขออเดอร์หรือบัญชีไม่ถูกต้อง', 400)
    }
    next()
  }, order)

  order.get('/', (req, res) => { res.json(labels.get(...ids(req))) })
  order.get('/pickup-options', async (req, res) => { res.json(await labels.pickupOptions(...ids(req))) })
  order.post('/generate', async (req, res) => {
    const intent = req.body?.intent
    if (intent !== 'arrange' && intent !== 'read-label') throw new ShippingLabelError('กรุณาระบุขั้นตอนสำหรับใบปะหน้า', 400)
    res.json(await labels.generate(...ids(req), draftFrom(req.body), intent))
  })
  order.put('/names/:index', (req, res) => {
    const index = Number(req.params.index)
    const name: unknown = req.body?.name
    if (!Number.isSafeInteger(index) || index < 0 || !isText(name, 200) || !name.trim()) {
      throw new ShippingLabelError('ชื่อสินค้าไม่ถูกต้อง', 400)
    }
    labels.rememberName(...ids(req), index, name.trim())
    res.json({ ok: true })
  })
  order.get('/image', (req, res) => {
    const file = labels.imagePath(...ids(req))
    if (req.query.download === '1') res.download(file)
    else res.sendFile(file)
  })
  order.get('/line-image', async (req, res) => {
    const { kind, version, expires, signature } = req.query
    const [accountId, orderId] = ids(req)
    if ((kind !== 'original' && kind !== 'preview') || typeof version !== 'string' || typeof expires !== 'string'
      || !line?.verifyImage(accountId, orderId, version, kind, expires, signature)) {
      throw new ShippingLabelError('ลิงก์รูปไม่ถูกต้องหรือหมดอายุ', 403)
    }
    const file = readFileSync(labels.imagePath(accountId, orderId, version))
    if (kind === 'original') {
      res.type('image/png').send(file)
      return
    }
    const image = await loadImage(file)
    const scale = Math.min(1, 640 / Math.max(image.width, image.height))
    const preview = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)))
    preview.getContext('2d').drawImage(image, 0, 0, preview.width, preview.height)
    res.type('image/jpeg').send(preview.toBuffer('image/jpeg', 85))
  })

  router.use((error: unknown, _req: Request, res: Response, next: (error?: unknown) => void) => {
    if (res.headersSent) return next(error)
    if (error instanceof ShippingLabelError) return res.status(error.status).json({ error: error.message })
    console.error('Shipping label request failed:', error instanceof Error ? error.name : 'Unknown error')
    return res.status(502).json({ error: 'ทำใบปะหน้าไม่สำเร็จ กรุณาตรวจสถานะใน Shopee ก่อนลองอีกครั้ง' })
  })
  return router
}
