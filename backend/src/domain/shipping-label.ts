import type { Order, OrderShipping, ShippingCarrier } from './entities.js'

export interface PickupOption {
  date: string
  times: string[]
}

export interface PickupSelection {
  date: string
  time: string
}

export interface PackingLine {
  name: string
  options: string
}

export interface ShippingLabelDraft {
  lines: PackingLine[]
  text: string
  textMode?: 'automatic' | 'manual'
  pickup?: PickupSelection
}

export type ShippingLabelIntent = 'arrange' | 'read-label'

export interface ShippingLabelRecord extends ShippingLabelDraft {
  accountId: string
  order: Order
  firstCreatedAt?: string
  confirmationPending?: boolean
  imageVersion?: string
  widthMm?: number
  heightMm?: number
  lineDelivery?: 'accepted' | 'failed'
  lineDelivered?: true
}

export interface ShippingLabelDocument {
  carrier: ShippingCarrier
  arranged: boolean
  blockReason?: string
  rememberedNames: Record<string, string>
  record?: ShippingLabelRecord
  hasPdf: boolean
}

export interface ShippingLabelGateway {
  pickupOptions(orderId: string): Promise<PickupOption[]>
  download(orderId: string, shipping: OrderShipping): Promise<Buffer[]>
  arrange(orderId: string, shipping: OrderShipping, pickup: PickupSelection | undefined, beforeConfirm: () => void): Promise<Buffer[]>
}

export interface ShippingLabelLinePort {
  readonly sendingEnabled: boolean
  sendImage(accountId: string, orderId: string, version: string): Promise<void>
}

export interface ShippingLabelRendererPort {
  preflight(text: string, carrier: ShippingCarrier): void
  checkDocument(pdf: Buffer, orderId: string): Promise<unknown>
  render(pdf: Buffer, orderId: string, carrier: ShippingCarrier, text: string, renderedAt: string): Promise<{
    image: Buffer; widthMm: number; heightMm: number
  }>
}

export interface ShippingLabelStorePort {
  get(accountId: string, orderId: string): ShippingLabelRecord | undefined
  save(record: ShippingLabelRecord): void
  list(accountIds: string[]): ShippingLabelRecord[]
  getNames(accountId: string): Record<string, string>
  rememberName(accountId: string, productId: string, name: string): void
  hasPdf(accountId: string, orderId: string): boolean
  readPdf(accountId: string, orderId: string): Buffer
  savePdf(accountId: string, orderId: string, pdf: Buffer): void
  saveImage(accountId: string, orderId: string, image: Buffer): void
  artifactPath(accountId: string, orderId: string, extension: 'png' | 'pdf'): string
}

export class ShippingLabelError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message)
  }
}
