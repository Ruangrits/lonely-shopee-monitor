import type { OrderGateway } from '../../domain/ports.js'
import type { ScrapeResult, Order, OrderItem, OrderSummary } from '../../domain/entities.js'
import { emptyResult, Platform } from '../../domain/entities.js'
import type { ShopeeAuthGateway } from './shopee-auth.gateway.js'

const SELLER_CENTRE_URL = 'https://seller.shopee.co.th'
const ORDER_URL = `${SELLER_CENTRE_URL}/portal/sale/order`
const SHOPEE_IMAGE_CDN = 'https://cf.shopee.co.th/file/'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiResponse = { code: number; data: any; message?: string }

const COLOR_VALUE = /^(?:(?:สี\s*)?(?:ขาว|ดำ|แดง|ฟ้า|น้ำเงิน|กรม(?:ท่า)?|เขียว|เหลือง|ส้ม|ชมพู|ม่วง|น้ำตาล|เทา|ครีม|เบจ|โอรส|ทอง)(?:อ่อน|เข้ม|พาสเทล)?|black|white|red|blue|navy|green|yellow|orange|pink|purple|brown|gr[ae]y|cream|beige)$/iu
const LETTER_SIZE = /^(?:[2-9]?X[SL]|X{2,3}[SL]|S|M|L)$/i

function shippingCarrier(names: string): 'spx' | 'flash' | 'express' | undefined {
  if (/express delivery|shp\s*food/i.test(names)) return 'express'
  if (/\bflash\b/i.test(names)) return 'flash'
  if (/\bspx\b|shopee express/i.test(names)) return 'spx'
}

function parseVariantOptions(variant: string): OrderItem['variantOptions'] {
  const parts = variant.split(/[,，]/u).map(value => value.trim())
  if (parts.some(value => !value)) return undefined

  const [style, ...sizes] = parts
  if (/^(?:แบบ\s*)?\d{2}\s+\S/u.test(style) &&
      sizes.length === 2 && sizes.every(size => /^\d{1,3}$/.test(size))) {
    return [
      { label: 'แบบ', value: style.replace(/^แบบ\s*/u, '') },
      { label: 'ไซส์', value: sizes.join(', ') },
    ]
  }

  const hasColor = parts.some(value => COLOR_VALUE.test(value) || /^(?:สี|colou?r)\s*[:：]/iu.test(value))
  const options = parts.map(value => {
    const explicit = /^(สี|colou?r|ขนาด|ไซ[ซส]์?|size)\s*[:：]\s*(.+)$/iu.exec(value)
    if (explicit) {
      return { label: /^(?:สี|colou?r)$/iu.test(explicit[1]) ? 'สี' : 'ขนาด', value: explicit[2].trim() }
    }
    if (COLOR_VALUE.test(value)) return { label: 'สี', value: value.replace(/^สี\s*/u, '') }
    if (LETTER_SIZE.test(value) || (parts.length === 2 && hasColor && /^\d{1,3}$/.test(value))) {
      return { label: 'ขนาด', value }
    }
    return undefined
  })

  return options.every(option => option !== undefined) ? options : undefined
}

export class ShopeeApiGateway implements OrderGateway {
  constructor(
    private auth: ShopeeAuthGateway,
    private accountId: string = '',
    private accountName: string = '',
  ) {}

  private async browserPost(endpoint: string, body: unknown): Promise<ApiResponse> {
    const page = this.auth.getPage()
    if (!page) throw new Error('No browser page available')

    const result = await page.evaluate(
      async ({ endpoint, body }) => {
        const csrfMatch = document.cookie.match(/csrftoken=([^;]+)/)
        const csrfToken = csrfMatch ? csrfMatch[1] : ''
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(csrfToken ? { 'X-CSRFToken': csrfToken } : {}),
          },
          body: JSON.stringify(body),
          credentials: 'include',
          signal: AbortSignal.timeout(15_000),
        })
        return res.json()
      },
      { endpoint: `${SELLER_CENTRE_URL}${endpoint}`, body },
    )

    return result as ApiResponse
  }

  private parseOrderTime(orderSn: string): string {
    const match = orderSn.match(/^(\d{2})(\d{2})(\d{2})/)
    if (!match) return ''
    const thaiYear = parseInt(match[1]) + 43
    const monthNames = ['', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
    return `${parseInt(match[3])} ${monthNames[parseInt(match[2])] || match[2]} ${thaiYear}`
  }

  /** Fetch order indexes for a given toShip status (1=unprocessed, 2=processed) */
  private async getToShipIndexes(orderToShipStatus: number): Promise<{ indexes: Array<Record<string, unknown>>; complete: boolean }> {
    const indexes: Array<Record<string, unknown>> = []
    const seen = new Set<string>()
    let total: number | undefined
    for (let page = 1; page <= 10; page++) {
      const result = await this.getToShipIndexPage(orderToShipStatus, page)
      if (!result || (total !== undefined && total !== result.total)) break
      total = result.total
      const before = indexes.length
      for (const index of result.indexes) {
        const key = JSON.stringify([index.shop_id, index.region_id, index.package_number || index.order_id])
        if (seen.has(key)) continue
        seen.add(key)
        indexes.push(index)
      }
      if (indexes.length === total) return { indexes, complete: true }
      if (total === undefined || indexes.length === before) break
    }
    return { indexes, complete: false }
  }

  private async getToShipIndexPage(orderToShipStatus: number, page: number) {
    const data = await this.browserPost('/api/v3/order/search_order_list_index', {
      order_list_tab: 300,
      entity_type: 1,
      pagination: { from_page_number: page, page_number: 1, page_size: 40 },
      filter: {
        order_to_ship_status: orderToShipStatus,
        fulfillment_type: 0,
        is_drop_off: 0,
        action_filter: 0,
        fulfillment_source: 0,
        // NO shipping_priority → returns ALL priorities (ทั้งหมด)
      },
      sort: { sort_type: 2, ascending: true },
      current_time: Math.floor(Date.now() / 1000),
    })

    if (data.code !== 0) {
      console.warn(`  index API error: code=${data.code} (ots=${orderToShipStatus})`)
      return
    }

    const indexes = data.data?.index_list || []
    const count = data.data?.pagination?.total
    const total = Number.isSafeInteger(count) && count >= 0 ? Number(count) : undefined
    console.log(`  index (ots=${orderToShipStatus}): ${indexes.length} items, total=${total || 0}`)
    return { indexes: indexes as Array<Record<string, unknown>>, total }
  }

  /** Fetch order cards — supports both package_param_list and order_param_list */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async getOrderCards(indexes: Array<Record<string, unknown>>): Promise<any[]> {
    if (!indexes.length) return []

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const allCards: any[] = []
    const batchSize = 5

    for (let i = 0; i < indexes.length; i += batchSize) {
      const batch = indexes.slice(i, i + batchSize)

      // Detect format: if index has package_number, use package_param_list
      const hasPackage = batch.some(idx => idx.package_number)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const body: Record<string, any> = {
        order_list_tab: 300,
        need_count_down_desc: true,
      }

      if (hasPackage) {
        body.package_param_list = batch.map(idx => ({
          package_number: idx.package_number,
          shop_id: idx.shop_id,
          region_id: idx.region_id,
        }))
      } else {
        body.order_param_list = batch.map(idx => ({
          order_id: idx.order_id,
          shop_id: idx.shop_id,
          region_id: idx.region_id,
        }))
      }

      try {
        const data = await this.browserPost('/api/v3/order/get_order_list_card_list', body)
        if (data.code === 0 && data.data?.card_list) {
          allCards.push(...data.data.card_list)
        }
      } catch (err) {
        console.error(`  card batch failed:`, err instanceof Error ? err.message : err)
      }
    }

    return allCards
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private parseCards(cardList: any[], arranged: boolean): Order[] {
    const orders: Order[] = []

    for (const rawCard of cardList) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const card = (rawCard as any).order_card || (rawCard as any).package_level_order_card || (rawCard as any).package_card
      if (!card) {
        console.log(`  unknown card format, keys:`, Object.keys(rawCard))
        continue
      }

      const orderId: string = card.card_header?.order_sn || ''
      const buyerName: string = card.card_header?.buyer_info?.username || ''
      if (!orderId) continue
      const fulfilment = card.fulfilment_info
      const packageInfo = card.package_ext_info
      const carrier = shippingCarrier(`${fulfilment?.fulfilment_channel_name ?? ''} ${fulfilment?.masked_channel_name ?? ''}`)

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let itemInfoLists: any[] = []
      if (card.item_info_group?.item_info_list) {
        itemInfoLists = card.item_info_group.item_info_list
      } else if (card.package_list) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const pkg of card.package_list as any[]) {
          if (pkg.item_info_group?.item_info_list) {
            itemInfoLists.push(...pkg.item_info_group.item_info_list)
          }
        }
      }

      const items: OrderItem[] = []
      for (const group of itemInfoLists) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const item of (group.item_list || []) as any[]) {
          let variant = ''

          // Try multiple possible fields for variant
          if (item.model_name) {
            variant = item.model_name
          } else if (item.variant_name) {
            variant = item.variant_name
          } else if (item.description) {
            const variantMatch = item.description.match(/ตัวเลือกสินค้า:\s*(.+)/)
            variant = variantMatch ? variantMatch[1].trim() : ''
          }
          
          items.push({
            productId: item.inner_item_ext_info?.item_id == null ? undefined : String(item.inner_item_ext_info.item_id),
            productName: item.name || '',
            variant: variant,
            variantOptions: parseVariantOptions(variant),
            quantity: item.amount || 1,
            imageUrl: item.image ? `${SHOPEE_IMAGE_CDN}${item.image}` : '',
          })
        }
      }

      orders.push({
        orderId, buyerName, orderTime: this.parseOrderTime(orderId), items,
        status: arranged ? 'ดำเนินการแล้ว' : 'ยังไม่ดำเนินการ',
        shipping: carrier && {
          carrier, arranged,
          packageNumber: packageInfo?.package_number || undefined,
          multiplePackages: (card.package_list?.length ?? 0) > 1,
          pickupOnly: packageInfo?.is_pickup_only === true,
        },
      })
    }

    return orders
  }

  private async getToShipMeta(): Promise<OrderSummary> {
    try {
      const data = await this.browserPost('/api/v3/order/get_order_list_to_ship_meta', {
        entity_type: 1,
        order_status: 0,
        shipping_priority: 0,
      })

      if (data.code === 0 && data.data) {
        const raw = data.data
        const entityType = raw.entity_type || {}
        const orderStatus = raw.order_status || {}

        const toShip = entityType['1'] || 0
        const unprocessed = orderStatus['1'] || 0
        const processed = orderStatus['2'] || 0

        console.log(`  meta: toShip=${toShip}, unprocessed=${unprocessed}, processed=${processed}`)
        return { toShip, toShipUnprocessed: unprocessed, toShipProcessed: processed }
      }
    } catch (err) {
      console.log('  meta failed:', err instanceof Error ? err.message : err)
    }
    return { toShip: 0, toShipUnprocessed: 0, toShipProcessed: 0 }
  }

  fetchAll(): Promise<ScrapeResult> {
    return this.auth.runInSession(() => this.fetchOrders())
  }

  private async fetchOrders(): Promise<ScrapeResult> {
    const page = this.auth.getPage()
    if (!page || !this.auth.isActive()) {
      console.log('No active Shopee session — cannot fetch')
      return emptyResult(Platform.Shopee)
    }

    console.log('Fetching orders...')

    // Ensure browser is on seller centre
    try {
      if (!page.url().includes(SELLER_CENTRE_URL)) {
        await page.goto(ORDER_URL, { waitUntil: 'domcontentloaded', timeout: 15000 })
        await page.waitForTimeout(2000)
      }
    } catch { /* ignore */ }

    // 1) Get meta counts
    const meta = await this.getToShipMeta()

    // 2) Get order indexes (all shipping priorities)
    const [unprocessedIdx, processedIdx] = await Promise.all([
      this.getToShipIndexes(1),
      this.getToShipIndexes(2),
    ])

    // 3) Get card details
    const [unprocessedCards, processedCards] = await Promise.all([
      this.getOrderCards(unprocessedIdx.indexes),
      this.getOrderCards(processedIdx.indexes),
    ])

    // 4) Parse into orders
    const unprocessedOrders = this.parseCards(unprocessedCards, false)
    const processedOrders = this.parseCards(processedCards, true)

    const toShipOrders = [...unprocessedOrders, ...processedOrders]

    // Use actual count if meta is off
    const summary: OrderSummary = {
      toShip: meta.toShip || toShipOrders.length,
      toShipUnprocessed: meta.toShipUnprocessed || unprocessedOrders.length,
      toShipProcessed: meta.toShipProcessed || processedOrders.length,
    }

    console.log(`Result: ${toShipOrders.length} orders (unprocessed=${unprocessedOrders.length}, processed=${processedOrders.length})`)

    return {
      accountId: this.accountId,
      accountName: this.accountName,
      platform: Platform.Shopee,
      summary,
      toShipOrders,
      legacyOwnershipComplete: unprocessedIdx.complete && processedIdx.complete &&
        unprocessedOrders.length === unprocessedIdx.indexes.length && processedOrders.length === processedIdx.indexes.length,
    }
  }
}
