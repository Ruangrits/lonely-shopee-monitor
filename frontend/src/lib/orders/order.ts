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

export function formatVariant(item: OrderItem): string {
	return item.variantOptions?.map(({ label, value }) => `${label} ${value}`).join(' · ') || item.variant || 'ไม่มีตัวเลือก'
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
export const platformNames: Record<Platform, string> = { shopee: 'Shopee', lazada: 'Lazada', tiktok: 'TikTok' }

export interface OrderReference {
	orderId: string
	accountId?: string
}

export interface Order extends OrderReference {
	buyerName: string
	orderTime: string
	items: OrderItem[]
	status: string
	accountName?: string
	platform?: Platform
	shipping?: { carrier: string; arranged: boolean; packageNumber?: string; multiplePackages?: boolean }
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

export function orderKey(order: OrderReference): string {
	return `${order.accountId ?? ''}/${order.orderId}`
}

export function orderRequestPath(base: string, order: OrderReference, suffix = ''): string {
	const scope = order.accountId ? `?accountId=${encodeURIComponent(order.accountId)}` : ''
	return `${base}/${encodeURIComponent(order.orderId)}${suffix}${scope}`
}

export function flattenAccountOrders(accounts: AccountResult[]): Order[] {
	return accounts.flatMap(({ accountId, accountName, platform, toShipOrders }) => {
		const byOrder = new Map<string, Order[]>()
		for (const card of toShipOrders) {
			const cards = byOrder.get(card.orderId)
			if (cards) cards.push(card)
			else byOrder.set(card.orderId, [card])
		}
		return Array.from(byOrder.values(), cards => {
			// Order-level cards already include their package lines.
			const order = cards.find(card => !card.shipping?.packageNumber) ?? cards[0]
			if (!order.shipping?.packageNumber) return { ...order, accountId, accountName, platform }
			const packages = new Map(cards.map(card => [card.shipping?.packageNumber, card]))
			const arranged = Array.from(packages.values()).every(card => card.shipping?.arranged)
			return {
				...order, accountId, accountName, platform,
				status: arranged ? 'ดำเนินการแล้ว' : 'ยังไม่ดำเนินการ',
				items: Array.from(packages.values()).flatMap(card => card.items),
				shipping: { ...order.shipping, arranged, multiplePackages: packages.size > 1 || order.shipping.multiplePackages },
			}
		})
	})
}

export interface MultiAccountResponse {
	accounts: AccountResult[]
}

export interface AuthStatus {
	loggedIn: boolean
	accounts?: Array<{ loggedIn: boolean }>
}
