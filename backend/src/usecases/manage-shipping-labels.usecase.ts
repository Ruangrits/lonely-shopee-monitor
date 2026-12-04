import { randomUUID } from 'node:crypto'
import { isOrderFeedFor, platformNames, type Order, type OrderShipping } from '../domain/entities.js'
import type { PlatformAccount } from '../domain/platform-account.js'
import {
  lineImageLifetimeSeconds, ShippingLabelError, type ShippingLabelDocument, type ShippingLabelDraft,
  type ShippingLabelIntent, type ShippingLabelLinePort, type ShippingLabelRecord, type ShippingLabelStorePort,
} from '../domain/shipping-label.js'
import type { FetchOrdersUseCase } from './fetch-orders.usecase.js'

interface ShippingAccount extends Pick<PlatformAccount, 'name' | 'platform' | 'orders' | 'labels' | 'labelRenderer'> {
  latest: Pick<FetchOrdersUseCase, 'getLatest'>
}

export class ManageShippingLabelsUseCase {
  private running = new Set<string>()

  constructor(
    private accounts: Map<string, ShippingAccount>,
    private store: ShippingLabelStorePort,
    private line?: ShippingLabelLinePort,
  ) {}

  list() {
    return this.store.list([...this.accounts.keys()]).map(record => {
      const account = this.account(record.accountId)
      return { ...record.order, accountId: record.accountId, accountName: account.name, platform: account.platform }
    })
  }

  lineDeliveries() {
    return this.store.list([...this.accounts.keys()])
      .filter(record => record.lineDelivered || record.lineDelivery === 'accepted')
      .map(({ accountId, order }) => ({ accountId, orderId: order.orderId }))
  }

  labelActivity() {
    return this.store.list([...this.accounts.keys()]).flatMap(record => {
      const lineDelivered = !!(record.lineDelivered || record.lineDelivery === 'accepted')
      if (!record.firstCreatedAt && !record.imageVersion && !lineDelivered) return []
      return [{ accountId: record.accountId, orderId: record.order.orderId, lineDelivered }]
    })
  }

  get(accountId: string, orderId: string): ShippingLabelDocument {
    const account = this.account(accountId)
    const record = this.store.get(accountId, orderId)
    const orders = account.latest.getLatest().toShipOrders
    const order = this.find(orders, orderId) ?? record?.order
    if (!order?.shipping) throw new ShippingLabelError(`ไม่พบข้อมูลจัดส่งของออเดอร์นี้ กรุณาซิงก์จาก ${platformNames[account.platform]}`, 404)
    const hasPdf = this.store.hasPdf(accountId, orderId)
    const shipping = hasPdf ? { ...order.shipping, arranged: true } : order.shipping
    const names = this.store.getNames(accountId)
    const rememberedNames = Object.fromEntries(order.items.flatMap(({ productId }) =>
      productId && Object.hasOwn(names, productId) ? [[productId, names[productId]]] : []))
    return {
      carrier: shipping.carrier,
      presentation: account.labels.presentation(shipping),
      arranged: shipping.arranged,
      blockReason: account.labels.blockReason(shipping),
      record,
      rememberedNames,
      hasPdf,
    }
  }

  async pickupOptions(accountId: string, orderId: string) {
    const account = this.account(accountId)
    const order = await this.freshOrder(account, accountId, orderId)
    const shipping = order.shipping!
    this.ensureSupported(account, shipping)
    return account.labels.pickupOptions(orderId, shipping)
  }

  rememberName(accountId: string, orderId: string, index: number, name: string) {
    const account = this.account(accountId)
    const order = this.find(account.latest.getLatest().toShipOrders, orderId) ?? this.store.get(accountId, orderId)?.order
    const productId = order?.items[index]?.productId
    if (!productId) throw new ShippingLabelError('สินค้านี้ยังไม่มีรหัสสำหรับจำชื่อ', 422)
    this.store.rememberName(accountId, productId, name)
  }

  imagePath(accountId: string, orderId: string) {
    this.account(accountId)
    const record = this.store.get(accountId, orderId)
    if (!record?.imageVersion) {
      throw new ShippingLabelError('ยังไม่มีไฟล์ใบปะหน้าสำหรับออเดอร์นี้', 404)
    }
    return this.store.artifactPath(accountId, orderId, 'png')
  }

  lineImagePath(accountId: string, orderId: string, version: string) {
    this.account(accountId)
    const archive = this.store.archivedImagePath(accountId, orderId, version)
    if (archive) return archive
    if (this.store.get(accountId, orderId)?.imageVersion === version) {
      return this.store.artifactPath(accountId, orderId, 'png')
    }
    throw new ShippingLabelError('ยังไม่มีไฟล์ใบปะหน้าสำหรับออเดอร์นี้', 404)
  }

  async generate(accountId: string, orderId: string, draft: ShippingLabelDraft, intent: ShippingLabelIntent, jobId?: string) {
    const key = `${accountId}/${orderId}`
    if (this.running.has(key)) throw new ShippingLabelError('กำลังสร้างใบปะหน้าของออเดอร์นี้')
    const account = this.account(accountId)
    this.running.add(key)
    try {
      const saved = this.store.get(accountId, orderId)
      const hasPdf = this.store.hasPdf(accountId, orderId)
      const order = hasPdf && saved ? saved.order : await this.freshOrder(account, accountId, orderId)
      const shipping = order.shipping!
      this.ensureSupported(account, shipping)
      if (!hasPdf && !shipping.arranged && intent === 'read-label') {
        throw new ShippingLabelError(`${platformNames[account.platform]} ยังแสดงออเดอร์นี้ว่ายังไม่ดำเนินการ กรุณาตรวจสถานะแล้วเปิดฟอร์มใหม่`)
      }
      if (draft.lines.length !== order.items.length) throw new ShippingLabelError('รายการสินค้าเปลี่ยนแล้ว กรุณาเปิดฟอร์มใหม่', 422)
      account.labelRenderer.preflight(draft.text, shipping.carrier)
      if (saved?.imageVersion) this.store.archiveImage(accountId, orderId, saved.imageVersion)
      let record: ShippingLabelRecord = {
        ...saved, ...draft, accountId, order, jobId,
        pickup: draft.pickup ?? saved?.pickup,
        imageVersion: undefined,
        lineDelivery: undefined,
        lineStartedAt: undefined,
        lineDestinationKey: undefined,
        lineDelivered: saved?.lineDelivery === 'accepted' ? true : saved?.lineDelivered,
      }
      this.store.save(record)
      if (!hasPdf) {
        if (saved?.confirmationPending && !shipping.arranged) {
          throw new ShippingLabelError(`ยังยืนยันผลการจัดส่งครั้งก่อนไม่ได้ กรุณาตรวจใน ${platformNames[account.platform]} ก่อน`)
        }
        const candidates = await account.labels.getDocument(orderId, shipping, draft.pickup, () => {
          record = { ...record, confirmationPending: true }
          this.store.save(record)
        })
        let received = false
        let documentError: ShippingLabelError | undefined
        for (const pdf of candidates) {
          try {
            await account.labelRenderer.checkDocument(pdf, orderId)
          } catch (error) {
            if (error instanceof ShippingLabelError) documentError ??= error
            continue
          }
          this.store.savePdf(accountId, orderId, pdf)
          received = true
          break
        }
        if (!received) {
          throw documentError ?? new ShippingLabelError('รับไฟล์แล้ว แต่ไม่พบ PDF ใบปะหน้าหน้าเดียวที่ตรงกับเลขออเดอร์นี้', 422)
        }
        // Keep the confirmed original even if rendering the packing text fails.
        record = {
          ...record, confirmationPending: false,
          order: { ...order, shipping: { ...shipping, arranged: true } },
        }
        this.store.save(record)
      }

      const renderedAt = new Date().toISOString()
      const firstCreatedAt = saved?.firstCreatedAt ?? renderedAt
      const rendered = await account.labelRenderer.render(
        this.store.readPdf(accountId, orderId), orderId, shipping.carrier, draft.text, renderedAt,
      )
      const imageVersion = randomUUID()
      const complete: ShippingLabelRecord = {
        ...record, firstCreatedAt, imageVersion,
        widthMm: rendered.widthMm, heightMm: rendered.heightMm,
      }
      this.store.saveImage(accountId, orderId, rendered.image)
      this.store.save(complete)
      if (this.line?.sendingEnabled) {
        complete.lineDelivery = 'failed'
        try {
          if (rendered.image.length > 10_000_000) throw new Error('PNG exceeds LINE size limit')
          complete.lineStartedAt = Date.now()
          complete.lineDestinationKey = this.line.destinationKey
          this.store.save(complete)
          await this.line.sendImage(accountId, orderId, imageVersion, complete.lineStartedAt)
          complete.lineDelivery = 'accepted'
          complete.lineDelivered = true
        } catch {
          console.warn('Automatic LINE label delivery failed:', accountId, orderId)
        }
        try { this.store.save(complete) }
        catch { console.warn('Could not save LINE delivery status:', accountId, orderId) }
      }
      return complete
    } finally {
      this.running.delete(key)
    }
  }

  async retryLine(accountId: string, orderId: string, imageVersion: string) {
    this.account(accountId)
    const key = `${accountId}/${orderId}`
    if (this.running.has(key)) throw new ShippingLabelError('ใบปะหน้าของออเดอร์นี้กำลังทำงาน')
    const record = this.store.get(accountId, orderId)
    if (!record || record.imageVersion !== imageVersion || !this.store.hasImage(accountId, orderId)) {
      throw new ShippingLabelError('ไม่พบรูปฉบับนี้ กรุณาเปิดใบปะหน้าล่าสุด', 404)
    }
    if (record.lineDelivery === 'accepted') return record
    if (!this.line?.sendingEnabled) throw new ShippingLabelError('ยังไม่ได้ตั้งค่าการส่งใบปะหน้าทาง LINE', 503)
    if (!record.lineStartedAt || Date.now() >= record.lineStartedAt + lineImageLifetimeSeconds * 1000) {
      throw new ShippingLabelError('ส่งรูปเดิมซ้ำไม่ได้ กรุณาตรวจแชต LINE ก่อนเลือกสร้างรูปใหม่', 422)
    }
    if (record.lineDestinationKey !== this.line.destinationKey) {
      throw new ShippingLabelError('การตั้งค่าปลายทาง LINE เปลี่ยนแล้ว กรุณาตรวจแชตก่อนเลือกสร้างรูปใหม่', 409)
    }
    this.running.add(key)
    try {
      await this.line.sendImage(accountId, orderId, imageVersion, record.lineStartedAt)
      const updated = { ...record, lineDelivery: 'accepted', lineDelivered: true } as const
      this.store.save(updated)
      return updated
    } finally {
      this.running.delete(key)
    }
  }

  private account(accountId: string) {
    const account = this.accounts.get(accountId)
    if (!account) throw new ShippingLabelError('ไม่พบบัญชีร้านค้านี้', 404)
    return account
  }

  private async freshOrder(account: ShippingAccount, accountId: string, orderId: string) {
    const result = await account.orders.fetchAll()
    const platform = platformNames[account.platform]
    if (!isOrderFeedFor(result, accountId, account.platform)) {
      throw new ShippingLabelError(`กรุณาเชื่อมบัญชี ${platform} และซิงก์ออเดอร์`, 503)
    }
    const order = this.find(result.toShipOrders, orderId)
    if (!order?.shipping) throw new ShippingLabelError(`ไม่พบออเดอร์หรือช่องทางจัดส่งล่าสุดใน ${platform}`, 404)
    return order
  }

  private find(orders: Order[], orderId: string) {
    const matching = orders.filter(order => order.orderId === orderId)
    const order = matching[0]
    if (order?.shipping && matching.length > 1) {
      return { ...order, shipping: { ...order.shipping, multiplePackages: true } }
    }
    return order
  }

  private ensureSupported(account: ShippingAccount, shipping: OrderShipping) {
    const reason = account.labels.blockReason(shipping)
    if (reason) throw new ShippingLabelError(reason)
  }
}
