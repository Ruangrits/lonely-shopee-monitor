import path from 'node:path'
import { createHash } from 'node:crypto'
import { Platform } from '../../domain/entities.js'
import type { PlatformAccount } from '../../domain/platform-account.js'
import { CheckShopeeAuth } from './check-shopee-auth.js'
import { ShopeeApiGateway } from './shopee-api.gateway.js'
import { ShopeeAuthGateway } from './shopee-auth.gateway.js'
import { ShopeeShippingLabelGateway } from './shopee-shipping-label.gateway.js'
import { ShopeeShippingLabelRenderer } from './shopee-shipping-label-renderer.js'

export function createShopeeAccounts(env: NodeJS.ProcessEnv, dataDir: string): PlatformAccount[] {
  const accounts = [
    {
      id: 'lonely-universe',
      name: 'lonely universe',
      username: env.SHOPEE_USERNAME || '',
      password: env.SHOPEE_PASSWORD || '',
      profileDir: path.join(dataDir, 'browser-profile-1'),
    },
    {
      id: 'alone-in-universe',
      name: 'alone in universe',
      username: env.SHOPEE_USERNAME_2 || '',
      password: env.SHOPEE_PASSWORD_2 || '',
      profileDir: path.join(dataDir, 'browser-profile-2'),
    },
  ]
  const labelRenderer = new ShopeeShippingLabelRenderer()
  return accounts.filter(account => account.username).map(account => {
    const auth = new ShopeeAuthGateway(account.profileDir)
    const checkAuth = new CheckShopeeAuth(auth, account.username, account.password)
    return {
      id: account.id,
      name: account.name,
      platform: Platform.Shopee,
      orderCacheKey: createHash('sha256').update(account.username.trim()).digest('hex'),
      checkAuth: () => checkAuth.execute(),
      orders: new ShopeeApiGateway(auth, account.id, account.name),
      labels: new ShopeeShippingLabelGateway(auth),
      labelRenderer,
      close: () => auth.close(),
    }
  })
}
