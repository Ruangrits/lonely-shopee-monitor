import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import multer from 'multer'
import fs from 'fs'
import path from 'path'
import type { OrderStateStore, LocalOrderState, VariantChange } from '../infrastructure/order-state.store.js'

export const IMAGE_BASE = process.env.IMAGE_DIR || '/Volumes/public/lonely-monitor/image-verify'

function getUploadDir(orderId: string): string {
  if (!orderId || !/^[a-zA-Z0-9_-]+$/.test(orderId)) {
    throw new Error(`Invalid orderId: ${orderId}`)
  }
  const now = new Date()
  const dd = String(now.getDate()).padStart(2, '0')
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const yyyy = now.getFullYear()
  return path.join(IMAGE_BASE, `${dd}-${mm}-${yyyy}`, orderId)
}

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      try {
        const orderId = Array.isArray(req.params.orderId) ? req.params.orderId[0] : req.params.orderId
        const dir = getUploadDir(orderId)
        fs.mkdirSync(dir, { recursive: true })
        cb(null, dir)
      } catch (err) {
        const error = err instanceof Error ? err : new Error('Failed to create upload directory')
        cb(error as NodeJS.ErrnoException, '')
      }
    },
    filename: (_req, file, cb) => {
      const ext = MIME_TO_EXT[file.mimetype] || '.jpg'
      cb(null, `${randomUUID()}${ext}`)
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true)
    } else {
      cb(new Error(`Invalid file type: ${file.mimetype}. Allowed: ${ALLOWED_MIME_TYPES.join(', ')}`))
    }
  },
})

const VALID_STATES = ['pending', 'with_stock', 'no_stock', 'admin_completed']
const VALID_REASONS = ['out_of_stock', 'different_variant']
const SAFE_ID = /^[a-zA-Z0-9_-]+$/

interface ValidatedBody {
  error?: string
  state?: string
  reason?: string
  imageUrls?: string[]
  note?: string
}

function validateOrderStateBody(body: Record<string, unknown>): ValidatedBody {
  const { state, reason, imageUrls, note } = body
  if (!state || !VALID_STATES.includes(state as string)) {
    return { error: `state must be one of: ${VALID_STATES.join(', ')}` }
  }
  if (reason && !VALID_REASONS.includes(reason as string)) {
    return { error: 'Invalid reason' }
  }
  if (imageUrls && (!Array.isArray(imageUrls) || !imageUrls.every((u: unknown) => typeof u === 'string'))) {
    return { error: 'imageUrls must be an array of strings' }
  }
  if (note !== undefined && typeof note !== 'string') {
    return { error: 'note must be a string' }
  }
  return {
    state: state as string,
    reason: reason as string | undefined,
    imageUrls: imageUrls as string[] | undefined,
    note: note as string | undefined,
  }
}

export function createOrderStateRoutes(store: OrderStateStore) {
  const router = Router()

  router.get('/', (_req, res) => {
    try {
      res.json(store.getAll())
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  // POST /cleanup must come before POST /:orderId to avoid matching 'cleanup' as orderId
  router.post('/cleanup', (_req, res) => {
    try {
      const deleted = store.cleanup(30)
      res.json({ deleted })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  router.post('/:orderId/processing', (req, res) => {
    const { orderId } = req.params
    if (!SAFE_ID.test(orderId)) {
      res.status(400).json({ error: 'Invalid orderId' })
      return
    }
    try {
      const { state, reason, imageUrls, note, error } = validateOrderStateBody(req.body ?? {})
      if (error || !Array.isArray(imageUrls) ||
          (state !== 'with_stock' && state !== 'no_stock') ||
          (state === 'no_stock' && !reason) ||
          (state === 'with_stock' && reason) ||
          ((state === 'with_stock' || reason === 'different_variant') && !imageUrls.length)) {
        res.status(400).json({ error: error || 'Invalid processing status or missing photos' })
        return
      }
      const existing = store.get(orderId)
      if (existing && existing.state !== 'pending' &&
          (state !== existing.state || reason !== existing.reason)) {
        res.status(409).json({ error: 'Order status has already changed' })
        return
      }
      const mergedImages = [...new Set([...(existing?.imageUrls ?? []), ...imageUrls])]
      const localState: LocalOrderState = existing && existing.state !== 'pending'
        ? { ...existing, imageUrls: mergedImages }
        : {
            orderId, state, reason: reason as LocalOrderState['reason'], imageUrls: mergedImages,
            note: note === undefined ? existing?.note : note.trim() || undefined,
            processedAt: new Date().toISOString(),
            variantChanges: existing?.variantChanges,
          }
      store.set(localState)
      res.json(localState)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  router.put('/:orderId/images', (req, res) => {
    const { orderId } = req.params
    const { add, remove } = req.body ?? {}
    if (!SAFE_ID.test(orderId) ||
        !Array.isArray(add) || !add.every(url => typeof url === 'string') ||
        !Array.isArray(remove) || !remove.every(url => typeof url === 'string')) {
      res.status(400).json({ error: 'Invalid image update' })
      return
    }
    try {
      const existing = store.get(orderId)
      const removed = new Set<string>(remove)
      const imageUrls = [...new Set([...(existing?.imageUrls ?? []).filter(url => !removed.has(url)), ...add])]
      if (existing || imageUrls.length) {
        store.set({ ...(existing ?? { orderId, state: 'pending', processedAt: new Date().toISOString() }), imageUrls })
      }
      res.json({ imageUrls })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  router.post('/:orderId', (req, res) => {
    if (!SAFE_ID.test(req.params.orderId)) {
      res.status(400).json({ error: 'Invalid orderId' })
      return
    }
    try {
      const { orderId } = req.params
      const validated = validateOrderStateBody(req.body)
      if (validated.error) {
        res.status(400).json({ error: validated.error })
        return
      }
      const localState: LocalOrderState = {
        orderId,
        state: validated.state as LocalOrderState['state'],
        reason: validated.reason as LocalOrderState['reason'],
        imageUrls: validated.imageUrls ?? [],
        note: validated.note?.trim() || undefined,
        processedAt: new Date().toISOString(),
        variantChanges: store.get(orderId)?.variantChanges,
      }
      store.set(localState)
      res.status(201).json(localState)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  router.put('/:orderId', (req, res) => {
    if (!SAFE_ID.test(req.params.orderId)) {
      res.status(400).json({ error: 'Invalid orderId' })
      return
    }
    try {
      const { orderId } = req.params
      const validated = validateOrderStateBody(req.body)
      if (validated.error) {
        res.status(400).json({ error: validated.error })
        return
      }
      const existing = store.get(orderId)
      const localState: LocalOrderState = {
        orderId,
        state: validated.state as LocalOrderState['state'],
        reason: validated.reason as LocalOrderState['reason'],
        imageUrls: validated.imageUrls ?? [],
        note: validated.note?.trim() || undefined,
        processedAt: existing?.processedAt ?? new Date().toISOString(),
        variantChanges: existing?.variantChanges,
      }
      store.set(localState)
      res.status(200).json(localState)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  router.put('/:orderId/variants', (req, res) => {
    const { orderId } = req.params
    if (!SAFE_ID.test(orderId)) {
      res.status(400).json({ error: 'Invalid orderId' })
      return
    }
    const changes: unknown = req.body?.variantChanges
    if (!Array.isArray(changes)) {
      res.status(400).json({ error: 'variantChanges must be an array' })
      return
    }

    const variantChanges: VariantChange[] = []
    const identities = new Set<string>()
    for (const change of changes) {
      if (!change || !Number.isSafeInteger(change.occurrence) || change.occurrence < 0 ||
          typeof change.productName !== 'string' ||
          typeof change.originalVariant !== 'string' || typeof change.replacementVariant !== 'string' ||
          !change.replacementVariant.trim() || change.replacementVariant.length > 160 ||
          change.replacementVariant.trim() === change.originalVariant.trim()) {
        res.status(400).json({ error: 'Invalid variant change' })
        return
      }
      const { occurrence, productName, originalVariant, replacementVariant } = change
      const identity = JSON.stringify([productName, originalVariant, occurrence])
      if (identities.has(identity)) {
        res.status(400).json({ error: 'Duplicate variant change' })
        return
      }
      identities.add(identity)
      variantChanges.push({ occurrence, productName, originalVariant, replacementVariant: replacementVariant.trim() })
    }

    try {
      const existing = store.get(orderId)
      const localState: LocalOrderState = {
        ...(existing ?? { orderId, state: 'pending', imageUrls: [], processedAt: new Date().toISOString() }),
        variantChanges,
      }
      store.set(localState)
      res.json(localState)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  router.delete('/:orderId', (req, res) => {
    if (!SAFE_ID.test(req.params.orderId)) {
      res.status(400).json({ error: 'Invalid orderId' })
      return
    }
    try {
      const orderId = req.params.orderId
      const existing = store.get(orderId)
      if (existing?.variantChanges?.length) {
        store.set({ orderId, state: 'pending', imageUrls: [], processedAt: new Date().toISOString(), variantChanges: existing.variantChanges })
        res.json({ ok: true })
        return
      }
      const existed = store.delete(orderId)
      if (!existed) {
        res.status(404).json({ error: 'Order state not found' })
        return
      }
      // Return 200 with body (not 204) so JSON clients can parse the response
      res.status(200).json({ ok: true })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  return router
}

export function createUploadRoutes() {
  const router = Router()

  router.post('/:orderId', upload.array('images'), (req, res) => {
    try {
      const files = req.files as Express.Multer.File[] | undefined
      if (!files || files.length === 0) {
        res.status(400).json({ error: 'No files uploaded' })
        return
      }
      // Return relative paths so browsers can load them via /api/images/*
      const imageUrls = files.map(f => path.relative(IMAGE_BASE, f.path))
      res.status(201).json({ imageUrls })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error'
      res.status(500).json({ error: message })
    }
  })

  return router
}
