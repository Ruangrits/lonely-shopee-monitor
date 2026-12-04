import { createHmac, timingSafeEqual } from 'node:crypto'
import { lineImageLifetimeSeconds, ShippingLabelError } from '../domain/shipping-label.js'

const destinationPattern = /^[UCR][0-9a-f]{32}$/i
type ImageKind = 'original' | 'preview'

function equal(expected: string, received: unknown) {
  if (typeof received !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && timingSafeEqual(a, b)
}

export class LineMessaging {
  private readonly secret: string
  private readonly accessToken: string
  private readonly target: string
  private readonly publicOrigin?: string

  constructor(env: NodeJS.ProcessEnv, private readonly request = fetch) {
    this.secret = env.LINE_CHANNEL_SECRET?.trim() ?? ''
    this.accessToken = env.LINE_CHANNEL_ACCESS_TOKEN?.trim() ?? ''
    this.target = env.LINE_TARGET_ID?.trim() ?? ''
    try {
      const url = new URL(env.LINE_PUBLIC_BASE_URL ?? '')
      if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) {
        this.publicOrigin = url.origin
      }
    } catch { /* The send action is unavailable until a public HTTPS origin is configured. */ }
  }

  get webhookEnabled() { return !!this.secret }

  get sendingEnabled() {
    return !!(this.secret && this.accessToken && this.publicOrigin && destinationPattern.test(this.target))
  }

  get destinationKey() {
    return createHmac('sha256', this.secret).update(JSON.stringify([this.target, this.publicOrigin])).digest('hex')
  }

  verifyWebhook(body: Buffer, signature: unknown) {
    return this.webhookEnabled && equal(createHmac('sha256', this.secret).update(body).digest('base64'), signature)
  }

  private imageSignature(accountId: string, orderId: string, version: string, kind: ImageKind, expires: string) {
    return createHmac('sha256', this.secret)
      .update(JSON.stringify(['shipping-label-line-image', accountId, orderId, version, kind, expires])).digest('hex')
  }

  verifyImage(accountId: string, orderId: string, version: string, kind: ImageKind, expires: string, signature: unknown) {
    return this.webhookEnabled && /^\d{10}$/.test(expires)
      && Number(expires) > Math.floor(Date.now() / 1000)
      && equal(this.imageSignature(accountId, orderId, version, kind, expires), signature)
  }

  async sendImage(accountId: string, orderId: string, version: string, startedAt = Date.now()) {
    const expires = String(Math.floor(startedAt / 1000) + lineImageLifetimeSeconds)
    const urlFor = (kind: ImageKind) => {
      const url = new URL(`/api/shipping-labels/${encodeURIComponent(accountId)}/${encodeURIComponent(orderId)}/line-image`, this.publicOrigin)
      url.search = new URLSearchParams({ version, kind, expires, signature: this.imageSignature(accountId, orderId, version, kind, expires) }).toString()
      return url.href
    }
    let response: Response
    try {
      response = await this.request('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.accessToken}`, 'Content-Type': 'application/json', 'X-Line-Retry-Key': version },
        body: JSON.stringify({ to: this.target, messages: [{ type: 'image', originalContentUrl: urlFor('original'), previewImageUrl: urlFor('preview') }] }),
        signal: AbortSignal.timeout(10000),
      })
    } catch {
      throw new ShippingLabelError('ติดต่อ LINE ไม่สำเร็จ กรุณาลองส่งอีกครั้ง', 502)
    }
    const accepted = response.ok || (response.status === 409 && !!response.headers.get('x-line-accepted-request-id'))
    await response.body?.cancel()
    if (!accepted) {
      console.warn('LINE push rejected:', response.status, response.headers.get('x-line-request-id'))
      throw new ShippingLabelError('LINE ไม่รับข้อความ กรุณาตรวจ token และแชตปลายทาง', 502)
    }
  }
}
