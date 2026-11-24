import { randomUUID } from 'node:crypto'
import type { Order, OrderShipping } from '../domain/entities.js'
import type { OrderGateway } from '../domain/ports.js'
import {
  ShippingLabelError, type ShippingLabelDocument, type ShippingLabelDraft, type ShippingLabelGateway,
  type ShippingLabelIntent, type ShippingLabelLinePort, type ShippingLabelRecord, type ShippingLabelRendererPort, type ShippingLabelStorePort,
} from '../domain/shipping-label.js'
import type { FetchOrdersUseCase } from './fetch-orders.usecase.js'

interface ShippingAccount {
  name: string
  orders: OrderGateway
  latest: Pick<FetchOrdersUseCase, 'getLatest'>
  labels: ShippingLabelGateway
}

export class ManageShippingLabelsUseCase {
  private running = new Set<string>()

  constructor(
    private accounts: Map<string, ShippingAccount>,
    private store: ShippingLabelStorePort,
    private renderer: ShippingLabelRendererPort,
    private line?: ShippingLabelLinePort,
  ) {}

  list() {
    return this.store.list([...this.accounts.keys()]).map(record => ({
      ...record.order, accountId: record.accountId, accountName: this.account(record.accountId).name, platform: 'shopee',
    }))
  }

  lineDeliveries() {
    return this.store.list([...this.accounts.keys()])
      .filter(record => record.lineDelivered || record.lineDelivery === 'accepted')
      .map(({ accountId, order }) => ({ accountId, orderId: order.orderId }))
  }

  get(accountId: string, orderId: string): ShippingLabelDocument {
    const account = this.account(accountId)
    const record = this.store.get(accountId, orderId)
    const orders = account.latest.getLatest().toShipOrders
    const order = this.find(orders, orderId) ?? record?.order
    if (!order?.shipping) throw new ShippingLabelError('ไม่พบข้อมูลจัดส่งของออเดอร์นี้ กรุณาซิงก์จาก Shopee', 404)
    const hasPdf = this.store.hasPdf(accountId, orderId)
    const shipping = hasPdf ? { ...order.shipping, arranged: true } : order.shipping
    const names = this.store.getNames(accountId)
    const rememberedNames = Object.fromEntries(order.items.flatMap(({ productId }) =>
      productId && Object.hasOwn(names, productId) ? [[productId, names[productId]]] : []))
    return {
      carrier: shipping.carrier,
      arranged: shipping.arranged,
      blockReason: this.blockReason(shipping),
      record,
      rememberedNames,
      hasPdf,
    }
  }

  async pickupOptions(accountId: string, orderId: string) {
    const account = this.account(accountId)
    const order = await this.freshOrder(account, accountId, orderId)
    const shipping = order.shipping!
    this.ensureSupported(shipping)
    if (shipping.carrier !== 'express' || shipping.arranged) return { arranged: shipping.arranged, options: [] }
    return { arranged: false, options: await account.labels.pickupOptions(orderId) }
  }

  rememberName(accountId: string, orderId: string, index: number, name: string) {
    const account = this.account(accountId)
    const order = this.find(account.latest.getLatest().toShipOrders, orderId) ?? this.store.get(accountId, orderId)?.order
    const productId = order?.items[index]?.productId
    if (!productId || !/^\d+$/.test(productId)) throw new ShippingLabelError('สินค้านี้ยังไม่มีรหัสสำหรับจำชื่อ', 422)
    this.store.rememberName(accountId, productId, name)
  }

  imagePath(accountId: string, orderId: string, version?: string) {
    this.account(accountId)
    const record = this.store.get(accountId, orderId)
    if (!record?.imageVersion || (version !== undefined && record.imageVersion !== version)) {
      throw new ShippingLabelError('ยังไม่มีไฟล์ใบปะหน้าสำหรับออเดอร์นี้', 404)
    }
    return this.store.artifactPath(accountId, orderId, 'png')
  }

  async generate(accountId: string, orderId: string, draft: ShippingLabelDraft, intent: ShippingLabelIntent) {
    const key = `${accountId}/${orderId}`
    if (this.running.has(key)) throw new ShippingLabelError('กำลังสร้างใบปะหน้าของออเดอร์นี้')
    const account = this.account(accountId)
    this.running.add(key)
    try {
      const saved = this.store.get(accountId, orderId)
      const hasPdf = this.store.hasPdf(accountId, orderId)
      const order = hasPdf && saved ? saved.order : await this.freshOrder(account, accountId, orderId)
      const shipping = order.shipping!
      this.ensureSupported(shipping)
      if (!hasPdf && !shipping.arranged && intent === 'read-label') {
        throw new ShippingLabelError('Shopee ยังแสดงออเดอร์นี้ว่ายังไม่ดำเนินการ กรุณาตรวจสถานะแล้วเปิดฟอร์มใหม่')
      }
      if (draft.lines.length !== order.items.length) throw new ShippingLabelError('รายการสินค้าเปลี่ยนแล้ว กรุณาเปิดฟอร์มใหม่', 422)
      this.renderer.preflight(draft.text, shipping.carrier)
      let record: ShippingLabelRecord = {
        ...saved, ...draft, accountId, order,
        pickup: draft.pickup ?? saved?.pickup,
        imageVersion: undefined,
        lineDelivery: undefined,
        lineDelivered: saved?.lineDelivery === 'accepted' ? true : saved?.lineDelivered,
      }
      this.store.save(record)
      if (!hasPdf) {
        if (saved?.confirmationPending && !shipping.arranged) {
          throw new ShippingLabelError('ยังยืนยันผลการจัดส่งครั้งก่อนไม่ได้ กรุณาตรวจใน Seller Centre ก่อน')
        }
        const candidates = shipping.arranged
          ? await account.labels.download(orderId, shipping)
          : await account.labels.arrange(orderId, shipping, draft.pickup, () => {
            record = { ...record, confirmationPending: true }
            this.store.save(record)
          })
        let received = false
        let documentError: ShippingLabelError | undefined
        for (const pdf of candidates) {
          try {
            await this.renderer.checkDocument(pdf, orderId)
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
      const rendered = await this.renderer.render(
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
          await this.line.sendImage(accountId, orderId, imageVersion)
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

  private account(accountId: string) {
    const account = this.accounts.get(accountId)
    if (!account) throw new ShippingLabelError('ไม่พบบัญชี Shopee นี้', 404)
    return account
  }

  private async freshOrder(account: ShippingAccount, accountId: string, orderId: string) {
    const result = await account.orders.fetchAll()
    if (result.accountId !== accountId) throw new ShippingLabelError('กรุณาเชื่อมบัญชี Shopee และซิงก์ออเดอร์', 503)
    const order = this.find(result.toShipOrders, orderId)
    if (!order?.shipping) throw new ShippingLabelError('ไม่พบออเดอร์หรือช่องทางจัดส่งล่าสุดใน Shopee', 404)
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

  private ensureSupported(shipping: OrderShipping) {
    const reason = this.blockReason(shipping)
    if (reason) throw new ShippingLabelError(reason)
  }

  private blockReason(shipping: OrderShipping) {
    if (shipping.multiplePackages) return 'ออเดอร์นี้มีหลายพัสดุ กรุณาจัดการใบปะหน้าใน Seller Centre'
    if (!shipping.arranged && shipping.carrier !== 'express' && shipping.pickupOnly) {
      return 'Shopee มีเฉพาะ Pickup สำหรับออเดอร์นี้ กรุณาจัดการใน Seller Centre'
    }
  }
}
