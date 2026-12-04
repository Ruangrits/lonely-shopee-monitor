import { API_BASE } from '$lib/core/api-base'
import { Blizzard } from 'th-lonely-universe-web-lib/blizzard'
import { Either } from 'th-lonely-universe-web-lib/fp'
import type { Future } from 'th-lonely-universe-web-lib/async'
import type { AuthStatus, MultiAccountResponse } from './order'
import type { LocalOrderState } from './order-state'

const client = Blizzard(API_BASE, { 'Content-Type': 'application/json' })

export interface AccountSync {
	accountId: string
	accountName: string
	status: 'idle' | 'syncing' | 'ready' | 'disconnected' | 'failed'
	lastSuccessAt: string | null
}

export interface OrdersSnapshot extends MultiAccountResponse {
	accountSync: AccountSync[]
	states: LocalOrderState[]
}

export function emptyOrdersMessage(accounts: AccountSync[], verifiedMessage: string) {
	if (accounts.length && accounts.every(account => account.status === 'ready' && account.lastSuccessAt)) return verifiedMessage
	if (accounts.some(account => !account.lastSuccessAt && (account.status === 'idle' || account.status === 'syncing'))) {
		return 'กำลังซิงก์ออเดอร์ครั้งแรก…'
	}
	return 'ยังยืนยันรายการออเดอร์ของทุกร้านไม่ได้'
}

export function createOrderFeed(onSnapshot: (snapshot: OrdersSnapshot) => void, onError: () => void) {
	let request: AbortController | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	let stopped = false

	async function load(sync = false) {
		if (stopped) return
		clearTimeout(timer)
		request?.abort()
		const controller = new AbortController()
		request = controller
		const deadline = setTimeout(() => controller.abort(), 8000)
		let delay = 12_000
		try {
			const response = await fetch(`${API_BASE}/api/orders/${sync ? 'sync' : 'snapshot'}`, {
				method: sync ? 'POST' : 'GET', cache: 'no-store', signal: controller.signal,
			})
			if (!response.ok) throw new Error('Could not read order snapshot')
			const snapshot: OrdersSnapshot = await response.json()
			if (!controller.signal.aborted && !stopped) {
				onSnapshot(snapshot)
				if (snapshot.accountSync.some(account => account.status === 'syncing' || account.status === 'idle')) delay = 2_000
			}
		} catch {
			if (request === controller && !stopped) onError()
		} finally {
			clearTimeout(deadline)
			if (request === controller && !stopped) {
				request = undefined
				if (!document.hidden) timer = setTimeout(load, delay)
			}
		}
	}

	function onVisibilityChange() {
		if (document.hidden) clearTimeout(timer)
		else void load()
	}

	return {
		start() { document.addEventListener('visibilitychange', onVisibilityChange); void load() },
		stop() { stopped = true; clearTimeout(timer); request?.abort(); document.removeEventListener('visibilitychange', onVisibilityChange) },
		read: () => load(),
		sync: () => load(true),
	}
}

export const ordersService = {
	getAuthStatus(): Future<unknown, AuthStatus> {
		return client.get('/api/auth/status').fetch().readToJson()
			.deserialize<unknown, AuthStatus>((j) => Either.Right(j as AuthStatus)).toFuture()
	},

	refreshOrders(): Future<unknown, MultiAccountResponse> {
		return client.post('/api/orders/refresh').withBody('{}').fetch().readToJson()
			.deserialize<unknown, MultiAccountResponse>((j) => Either.Right(j as MultiAccountResponse)).toFuture()
	},
}
