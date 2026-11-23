export interface OrderItem {
	productId?: string
	productName: string
	variant: string
	variantOptions?: Array<{ label: string; value: string }>
	quantity: number
	unit?: string
	imageUrl: string
}

export function quantityTotals(items: OrderItem[]): Array<{ unit: string; quantity: number }> {
	const totals = new Map<string, number>()
	for (const item of items) {
		const unit = item.unit ?? 'ชิ้น'
		totals.set(unit, (totals.get(unit) ?? 0) + item.quantity)
	}
	return Array.from(totals, ([unit, quantity]) => ({ unit, quantity }))
}

export interface VariantChange {
	occurrence: number
	productName: string
	originalVariant: string
	replacementVariant: string
}

export function variantIdentity(items: OrderItem[], index: number): Omit<VariantChange, 'replacementVariant'> {
	const { productName, variant: originalVariant } = items[index]
	const occurrence = items.slice(0, index).filter(item =>
		item.productName === productName && item.variant === originalVariant
	).length
	return { productName, originalVariant, occurrence }
}

export function replacementFor(items: OrderItem[], index: number, changes: VariantChange[]): string | undefined {
	if (!changes.length) return undefined
	const { productName, originalVariant, occurrence } = variantIdentity(items, index)
	return changes.find(change => change.occurrence === occurrence &&
		change.productName === productName && change.originalVariant === originalVariant)?.replacementVariant
}

export type Platform = 'shopee' | 'lazada' | 'tiktok'
export type ShippingCarrier = 'spx' | 'flash' | 'express'

export interface Order {
	orderId: string
	buyerName: string
	orderTime: string
	items: OrderItem[]
	status: string
	accountId?: string
	accountName?: string
	platform?: Platform
	shipping?: { carrier: ShippingCarrier; arranged: boolean }
}

export interface OrderSummary {
	toShip: number
	toShipUnprocessed: number
	toShipProcessed: number
}

export interface AccountResult {
	accountId: string
	accountName: string
	platform: Platform
	summary: OrderSummary
	toShipOrders: Order[]
	scrapedAt: string
}

export interface MultiAccountResponse {
	accounts: AccountResult[]
}

export interface AuthStatus {
	loggedIn: boolean
	accounts?: Array<{ loggedIn: boolean }>
}
