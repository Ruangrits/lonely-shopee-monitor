import type { Order, OrderItem, OrderShipping } from './entities.js'

export const lineImageLifetimeSeconds = 24 * 60 * 60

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
  photoKeys?: string[]
}

export interface PackingPhoto {
  key: string
  index: number
  url: string
  productName: string
  variant: string
}

export type ShippingLabelIssue = 'packing-fit' | 'packing-photo'

export type ShippingLabelIntent = 'arrange' | 'read-label'

export interface ShippingLabelRecord extends ShippingLabelDraft {
  accountId: string
  order: Order
  firstCreatedAt?: string
  confirmationPending?: boolean
  livePickupVerified?: true
  imageVersion?: string
  widthMm?: number
  heightMm?: number
  lineDelivery?: 'accepted' | 'failed'
  lineDelivered?: true
  jobId?: string
  lineStartedAt?: number
  lineDestinationKey?: string
}

export interface ShippingLabelDocument {
  carrier: OrderShipping['carrier']
  arranged: boolean
  blockReason?: string
  rememberedNames: Record<string, string>
  record?: ShippingLabelRecord
  hasPdf: boolean
  liveDocument?: boolean
  presentation: ShippingLabelPresentation
  photos?: PackingPhoto[]
}

export interface ShippingLabelPresentation {
  carrierName: string
  requiresPickupSlot: boolean
  packingTextPrefix: string[]
  arrangeActionLabel: string
}

export interface ShippingLabelGateway {
  presentation(shipping: OrderShipping): ShippingLabelPresentation
  packingPhotoUrl?(item: OrderItem): string | undefined
  blockReason(shipping: OrderShipping): string | undefined
  pickupOptions(orderId: string, shipping: OrderShipping): Promise<{ arranged: boolean; options: PickupOption[] }>
  // Call beforeConfirm immediately before any marketplace request that confirms shipment.
  getDocument(orderId: string, shipping: OrderShipping, pickup: PickupSelection | undefined,
    beforeConfirm: () => void, onPickupDate?: (date: string) => void): Promise<Buffer[]>
}

export interface ShippingLabelLinePort {
  readonly sendingEnabled: boolean
  readonly destinationKey?: string
  sendImage(accountId: string, orderId: string, version: string, startedAt?: number): Promise<void>
}

export interface ShippingLabelRendererPort {
  preflight(text: string, carrier: OrderShipping['carrier']): void
  checkDocument(pdf: Buffer, orderId: string, pickup?: { date?: string }): Promise<unknown>
  render(pdf: Buffer, orderId: string, carrier: OrderShipping['carrier'], text: string, renderedAt: string, photos?: PackingPhoto[]): Promise<{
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
  hasImage(accountId: string, orderId: string): boolean
  readPdf(accountId: string, orderId: string): Buffer
  savePdf(accountId: string, orderId: string, pdf: Buffer): void
  saveImage(accountId: string, orderId: string, image: Buffer): void
  archiveImage(accountId: string, orderId: string, version: string): void
  archivedImagePath(accountId: string, orderId: string, version: string): string | undefined
  artifactPath(accountId: string, orderId: string, extension: 'png' | 'pdf'): string
}

export class ShippingLabelError extends Error {
  constructor(message: string, readonly status = 409, readonly issue?: ShippingLabelIssue, readonly photoKey?: string) {
    super(message)
  }
}
