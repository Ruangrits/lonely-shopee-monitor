import { raw, Router } from 'express'
import type { LineMessaging } from '../infrastructure/line-messaging.js'

export function createLineWebhookRoutes(line: LineMessaging) {
  const router = Router()
  router.post('/', raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
    if (!line.webhookEnabled) return res.status(503).json({ error: 'LINE webhook is not configured' })
    if (!Buffer.isBuffer(req.body) || !line.verifyWebhook(req.body, req.get('x-line-signature'))) {
      return res.status(401).json({ error: 'Invalid LINE webhook signature' })
    }
    let events: unknown
    try {
      events = JSON.parse(req.body.toString('utf8'))?.events
    } catch {
      return res.status(400).json({ error: 'Invalid LINE webhook body' })
    }
    if (!Array.isArray(events)) return res.status(400).json({ error: 'Invalid LINE webhook events' })
    for (const event of events) {
      if (event?.type !== 'message' || event.message?.type !== 'text' || event.message.text !== '/label-target') continue
      const { type, groupId, roomId, userId } = event.source ?? {}
      const id = type === 'group' ? groupId : type === 'room' ? roomId : type === 'user' ? userId : undefined
      if (typeof id === 'string' && /^[UCR][0-9a-f]{32}$/i.test(id)) console.info('LINE label target candidate:', id)
    }
    res.sendStatus(200)
  })
  return router
}
