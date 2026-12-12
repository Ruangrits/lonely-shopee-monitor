import { Router, type Request, type Response } from 'express'
import { readFileSync } from 'node:fs'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { ShippingLabelError, type ShippingLabelDraft } from '../domain/shipping-label.js'
import { accountIdPattern, orderIdPattern } from '../domain/order-reference.js'
import type { LineMessaging } from '../infrastructure/line-messaging.js'
import type { ManageShippingLabelsUseCase } from '../usecases/manage-shipping-labels.usecase.js'
import { activeLabelJob, labelJobSummary, type ShippingLabelQueue } from '../infrastructure/shipping-label/shipping-label-queue.js'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const packingPhotoKey = /^[0-9a-f]{64}$/

function isText(value: unknown, length: number): value is string {
  return typeof value === 'string' && value.length <= length
}

function draftFrom(value: unknown): ShippingLabelDraft {
  const body = value as Partial<ShippingLabelDraft> | undefined
  if (!body || !isText(body.text, 4000) || !body.text.trim() || !Array.isArray(body.lines) ||
      body.lines.length === 0 || body.lines.length > 100 || body.lines.some(line =>
        !line || !isText(line.name, 200) || !line.name.trim() || !isText(line.options, 300)) ||
      (body.textMode !== undefined && body.textMode !== 'automatic' && body.textMode !== 'manual') ||
      (body.photoKeys !== undefined && (!Array.isArray(body.photoKeys) || body.photoKeys.length > body.lines.length ||
        body.photoKeys.some(key => typeof key !== 'string' || !packingPhotoKey.test(key)) ||
        new Set(body.photoKeys).size !== body.photoKeys.length)) ||
      (body.pickup !== undefined && (!body.pickup || !isText(body.pickup.date, 100) || !isText(body.pickup.time, 100)))) {
    throw new ShippingLabelError('กรุณากรอกชื่อสินค้าและตรวจข้อความบนใบปะหน้า', 400)
  }
  return {
    text: body.text.replace(/\r\n/g, '\n'), lines: body.lines.map(line => ({ name: line.name.trim(), options: line.options.trim() })),
    textMode: body.textMode,
    photoKeys: body.photoKeys,
    pickup: body.pickup ? { date: body.pickup.date, time: body.pickup.time } : undefined,
  }
}

export function createShippingLabelJobRoutes(queue: ShippingLabelQueue, accountName: (id: string) => string | undefined) {
  const router = Router()
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store')
    next()
  })
  router.get('/', (_req, res) => { res.json(queue.list()) })
  router.route('/:accountId/:orderId')
    .all((req, _res, next) => {
      if (!accountIdPattern.test(req.params.accountId) || !orderIdPattern.test(req.params.orderId)) {
        throw new ShippingLabelError('เลขออเดอร์หรือบัญชีไม่ถูกต้อง', 400)
      }
      next()
    })
    .get((req, res) => {
      const job = queue.get(req.params.accountId, req.params.orderId)
      if (!job || job.resolvedAt) throw new ShippingLabelError('ไม่พบงานใบปะหน้า', 404)
      res.json({ ...labelJobSummary(job), draft: job.command.kind === 'generate' ? job.command.draft : undefined })
    })
    .post((req, res) => {
      const { accountId, orderId } = req.params
      const name = accountName(accountId)
      if (!name) throw new ShippingLabelError('บัญชีนี้ยังไม่รองรับใบปะหน้า', 404)
      const { requestId, kind, intent } = req.body ?? {}
      if (typeof requestId !== 'string' || !uuid.test(requestId)) throw new ShippingLabelError('รหัสคำขอไม่ถูกต้อง', 400)
      if (kind === 'resolve') {
        queue.resolveFailed(accountId, orderId, requestId)
        res.json({ ok: true })
        return
      }
      const previous = queue.get(accountId, orderId)
      if (previous && (activeLabelJob(previous) || previous.id === requestId)) {
        res.status(202).json(labelJobSummary(previous))
        return
      }
      if (kind === 'retry-line') {
        if (!previous?.imageVersion || previous.resolvedAt || previous.state !== 'failed' || req.body.imageVersion !== previous.imageVersion) {
          throw new ShippingLabelError('งานส่ง LINE ฉบับนี้เปลี่ยนแล้ว กรุณาโหลดคิวล่าสุด', 409)
        }
        res.status(202).json(queue.enqueue({ id: requestId, accountId, accountName: name, orderId,
          command: { kind, imageVersion: previous.imageVersion } }))
        return
      }
      if (kind !== 'generate' || (intent !== 'arrange' && intent !== 'read-label')) {
        throw new ShippingLabelError('กรุณาระบุขั้นตอนสำหรับใบปะหน้า', 400)
      }
      res.status(202).json(queue.enqueue({ id: requestId, accountId, accountName: name, orderId,
        command: { kind, intent, draft: draftFrom(req.body) } }))
    })
  router.use(shippingLabelRouteError)
  return router
}

function shippingLabelRouteError(error: unknown, _req: Request, res: Response, next: (error?: unknown) => void) {
  if (res.headersSent) return next(error)
  if (error instanceof ShippingLabelError) return res.status(error.status).json({ error: error.message, ...(error.issue && { issue: error.issue }) })
  console.error('Shipping label request failed:', error instanceof Error ? error.name : 'Unknown error')
  return res.status(502).json({ error: 'ทำใบปะหน้าไม่สำเร็จ กรุณาตรวจสถานะที่แพลตฟอร์มต้นทางก่อนลองอีกครั้ง' })
}

export function createShippingLabelRoutes(labels: ManageShippingLabelsUseCase, line?: LineMessaging, queue?: ShippingLabelQueue) {
  const router = Router()
  const order = Router({ mergeParams: true })
  const ids = (request: Request) => [String(request.params.accountId), String(request.params.orderId)] as const

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store')
    next()
  })
  router.get('/', (_req, res) => { res.json(labels.list()) })
  router.get('/line-deliveries', (_req, res) => { res.json(labels.lineDeliveries()) })
  router.get('/activity', (_req, res) => { res.json(labels.labelActivity()) })
  router.use('/:accountId/:orderId', (req, _res, next) => {
    const [accountId, orderId] = ids(req)
    if (!accountIdPattern.test(accountId) || !orderIdPattern.test(orderId)) {
      throw new ShippingLabelError('เลขออเดอร์หรือบัญชีไม่ถูกต้อง', 400)
    }
    next()
  }, order)

  order.get('/', (req, res) => { res.json(labels.get(...ids(req))) })
  order.get('/pickup-options', async (req, res) => { res.json(await labels.pickupOptions(...ids(req))) })
  order.post('/preview', async (req, res) => {
    res.type('image/png').send(await labels.preview(...ids(req), draftFrom(req.body)))
  })
  order.post('/generate', async (req, res) => {
    const intent = req.body?.intent
    if (intent !== 'arrange' && intent !== 'read-label') throw new ShippingLabelError('กรุณาระบุขั้นตอนสำหรับใบปะหน้า', 400)
    const job = queue?.get(...ids(req))
    if (job && activeLabelJob(job)) throw new ShippingLabelError('ออเดอร์นี้อยู่ในคิวทำใบปะหน้าแล้ว')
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
    const file = readFileSync(labels.lineImagePath(accountId, orderId, version))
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

  router.use(shippingLabelRouteError)
  return router
}
