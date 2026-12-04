import type { Platform } from './entities.js'
import type { OrderGateway } from './ports.js'
import type { ShippingLabelGateway, ShippingLabelRendererPort } from './shipping-label.js'

export interface OrderMonitoringAccount {
  id: string
  name: string
  platform: Platform
  orderCacheKey?: string
  checkAuth(): Promise<{ loggedIn: boolean }>
  orders: OrderGateway
  close(): Promise<void>
}

export interface PlatformAccount extends OrderMonitoringAccount {
  labels: ShippingLabelGateway
  labelRenderer: ShippingLabelRendererPort
}
