<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { shopeeOrderService } from '$lib/core/services/shopee-order-service'
  import { orderProcessingService } from '$lib/modules/order-processing/order-processing.service'
  import { shippingLabelService } from './shipping-label.service'
  import type { Order } from '$lib/modules/dashboard/data'
  import type { LocalOrderState } from '$lib/modules/order-processing/data'
  import OrderCard from '$lib/modules/dashboard/components/OrderCard.svelte'
  import AdminTabFilter from './components/AdminTabFilter.svelte'
  import AdminActionSheet from './components/AdminActionSheet.svelte'
  import ShippingLabelDialog from './components/ShippingLabelDialog.svelte'

  interface OrderEntry { order: Order; localState: LocalOrderState | null }

  const showCompletedTab = false

  let loggedIn = $state(false)
  let loading = $state(true)
  let initError = $state('')

  let shopeeOrders = $state<Order[]>([])
  let localStates = $state<LocalOrderState[]>([])
  let archivedOrders = $state<Order[]>([])
  let lineDeliveredOrders = $state(new Set<string>())
  let activeTab = $state<'pending' | 'with_stock' | 'no_stock' | 'admin_completed'>('pending')
  let selectedEntry = $state<OrderEntry | null>(null)
  let labelEntry = $state<OrderEntry | null>(null)
  let syncing = $state(false)
  let lastSyncedAt = $state('')
  let syncError = $state('')
  let syncInterval: ReturnType<typeof setInterval> | null = null
  let lineSentOrderId = $state('')
  let lineToastTimeout: ReturnType<typeof setTimeout> | undefined

  const stateMap = $derived(new Map(localStates.map(s => [s.orderId, s])))
  const orderKey = (order: Pick<Order, 'accountId' | 'orderId'>) => `${order.accountId ?? ''}/${order.orderId}`

  const pendingOrders = $derived(
    shopeeOrders
      .filter(o => { const ls = stateMap.get(o.orderId); return !ls || ls.state === 'pending' })
      .map(o => ({ order: o, localState: stateMap.get(o.orderId) ?? null }) satisfies OrderEntry)
  )

  const withStockOrders = $derived(
    shopeeOrders.flatMap(o => {
      const ls = stateMap.get(o.orderId)
      return ls?.state === 'with_stock' ? [{ order: { ...o, status: 'มีของ' }, localState: ls }] : []
    })
  )

  const noStockOrders = $derived(
    shopeeOrders.flatMap(o => {
      const ls = stateMap.get(o.orderId)
      return ls?.state === 'no_stock' ? [{ order: { ...o, status: 'ไม่มีของ' }, localState: ls }] : []
    })
  )

  const adminCompletedOrders = $derived.by(() => {
    const current = new Map(shopeeOrders.map(order => [orderKey(order), order]))
    const archived = archivedOrders.filter(order => !current.has(orderKey(order)))
    const fromLocalState = localStates.filter(ls => ls.state === 'admin_completed').map(ls => {
      const found = shopeeOrders.find(o => o.orderId === ls.orderId) ?? archived.find(o => o.orderId === ls.orderId)
      const order: Order = found
        ? { ...found, status: 'เสร็จสิ้น' }
        : { orderId: ls.orderId, buyerName: '', orderTime: ls.processedAt, items: [], status: 'เสร็จสิ้น' }
      return { order, localState: ls }
    })
    const included = new Set(fromLocalState.map(entry => orderKey(entry.order)))
    return [...fromLocalState, ...archived.flatMap(order => included.has(orderKey(order)) ? [] : [{
      order: { ...order, status: 'เสร็จสิ้น' }, localState: stateMap.get(order.orderId) ?? null,
    }])]
  })

  const displayedOrders = $derived(
    activeTab === 'pending' ? pendingOrders
    : activeTab === 'with_stock' ? withStockOrders
    : activeTab === 'no_stock' ? noStockOrders
    : adminCompletedOrders
  )

  async function updateArchive() {
    if (!showCompletedTab) return
    const orders = await shippingLabelService.list().catch(() => undefined)
    if (orders) archivedOrders = orders
  }

  async function updateLineDeliveries() {
    const deliveries = await shippingLabelService.lineDeliveries().catch(() => undefined)
    if (deliveries) {
      lineDeliveredOrders = new Set([...lineDeliveredOrders, ...deliveries.map(orderKey)])
    }
  }

  function labelChanged(order: Order, hasPdf: boolean, lineDelivered: boolean) {
    if (lineDelivered) lineDeliveredOrders = new Set([...lineDeliveredOrders, orderKey(order)])
    if (hasPdf) {
      shopeeOrders = shopeeOrders.map(current => orderKey(current) === orderKey(order) && current.shipping
        ? { ...current, shipping: { ...current.shipping, arranged: true }, status: 'ดำเนินการแล้ว' }
        : current)
    }
    void updateArchive()
  }

  function showLineSentToast(orderId: string) {
    clearTimeout(lineToastTimeout)
    lineSentOrderId = orderId
    lineToastTimeout = setTimeout(() => { lineSentOrderId = '' }, 3000)
  }

  async function sync() {
    if (syncing) return
    syncing = true
    syncError = ''
    try {
      console.log('[Admin] sync: calling refreshOrders() → POST /api/orders/refresh')
      // Refresh orders from Shopee (Playwright — may take 10–30s)
      const refreshPromise = shopeeOrderService.refreshOrders().promise
      // Load local order states in parallel (fast)
      const statesPromise = orderProcessingService.getOrderStates().promise

      const [ordersResult, statesResult] = await Promise.all([refreshPromise, statesPromise, updateArchive(), updateLineDeliveries()])

      if (ordersResult.isRight) {
        const data = ordersResult.getRight()
        const accounts = data.accounts ?? []
        const orders = accounts.flatMap(acc =>
          acc.toShipOrders.map(o => ({ ...o, accountId: acc.accountId, accountName: acc.accountName, platform: acc.platform }))
        )
        shopeeOrders = [...new Map(orders.map(order => [orderKey(order), order])).values()]
        lastSyncedAt = accounts.map(account => account.scrapedAt).sort()[0] ?? ''
        console.log('[Admin] refreshOrders OK — orders:', shopeeOrders.length)
      } else {
        console.warn('[Admin] refreshOrders failed (Left)', ordersResult)
        syncError = 'ดึงออเดอร์จาก Shopee ไม่สำเร็จ'
      }
      if (statesResult.isRight) localStates = statesResult.getRight()
    } catch (e) {
      console.error('[Admin] sync threw:', e)
      syncError = 'เชื่อมต่อ backend ไม่ได้'
    } finally {
      syncing = false
    }
  }

  function reasonLabel(reason: string | undefined): string {
    if (reason === 'out_of_stock') return 'สินค้าหมด'
    if (reason === 'different_variant') return 'มีสินค้า (สี/ไซซ์/ขนาด) อื่น แต่แบบเดียวกัน'
    return ''
  }

  function formatTime(iso: string): string {
    if (!iso) return ''
    try {
      return new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
    } catch { return '' }
  }

  async function init() {
    loading = true
    initError = ''
    const either = await shopeeOrderService.getAuthStatus().promise
    if (either.isRight) {
      loggedIn = either.getRight().loggedIn
      if (!loggedIn) {
        initError = 'ยังไม่ได้ login Shopee — กรุณาตรวจสอบ SHOPEE_USERNAME/PASSWORD ใน .env แล้ว restart backend'
      }
    } else {
      initError = 'ไม่สามารถเชื่อมต่อ backend ได้ — กรุณาตรวจสอบว่า backend กำลังทำงานอยู่'
    }
    loading = false
  }

  onMount(async () => {
    await init()
    if (loggedIn) {
      sync()
      syncInterval = setInterval(sync, 5 * 60 * 1000)
    }
  })

  onDestroy(() => {
    if (syncInterval) { clearInterval(syncInterval); syncInterval = null }
    clearTimeout(lineToastTimeout)
  })
</script>

{#if loading}
  <div class="flex items-center justify-center min-h-screen">
    <div class="flex flex-col items-center gap-3">
      <div class="w-8 h-8 border-3 border-primary-300 border-t-transparent rounded-full animate-spin"></div>
      <div class="text-sm text-grey-300">กำลังเชื่อมต่อ Shopee...</div>
    </div>
  </div>
{:else if !loggedIn}
  <div class="flex items-center justify-center min-h-screen">
    <div class="max-w-md p-6 bg-white rounded-xl shadow-lg text-center">
      <div class="flex flex-col gap-4">
        <h1 class="text-lg font-bold text-slate-950">ออเดอร์และการจัดส่ง</h1>
        <div class="p-3 bg-danger-50 text-danger-200 rounded-lg text-sm">{initError}</div>
        <div class="text-xs text-grey-200">
          ตั้งค่า SHOPEE_USERNAME และ SHOPEE_PASSWORD ในไฟล์ backend/.env แล้ว restart backend
        </div>
      </div>
    </div>
  </div>
{:else}

<div class="min-h-screen bg-grey-50">

  <header class="sticky top-0 z-10 border-b border-slate-200 bg-white">
    <div class="mx-auto max-w-3xl px-3 py-3 sm:px-5 sm:py-4 lg:px-3 lg:py-5">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <h1 class="text-lg font-bold leading-tight text-slate-950 sm:text-2xl">ออเดอร์และการจัดส่ง</h1>
          {#if lastSyncedAt}
            <p class="mt-1 text-xs leading-snug text-slate-600" role="status">
              อัปเดตล่าสุด <time datetime={lastSyncedAt} class="tabular-nums">{formatTime(lastSyncedAt)} น.</time>
            </p>
          {/if}
        </div>
        <button
          type="button"
          class="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary-500 px-3 text-sm font-semibold text-white hover:bg-[#b0174a] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 disabled:bg-slate-100 disabled:text-slate-600 sm:px-4"
          onclick={sync}
          disabled={syncing}
          aria-busy={syncing}
          aria-label={syncing ? 'กำลังโหลดออเดอร์…' : 'โหลดออเดอร์ล่าสุด'}
        >
          <span class="text-lg leading-none motion-safe:transition-transform" class:motion-safe:animate-spin={syncing} aria-hidden="true">↻</span>
          <span class="sm:hidden">{syncing ? 'กำลังโหลด…' : 'โหลดล่าสุด'}</span>
          <span class="hidden sm:inline">{syncing ? 'กำลังโหลดออเดอร์…' : 'โหลดออเดอร์ล่าสุด'}</span>
        </button>
      </div>
      {#if syncError}
        <p class="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800" role="status">{syncError}</p>
      {/if}
    </div>
    <div role="status" class="pointer-events-none absolute inset-x-0 top-full mx-auto mt-2 flex max-w-3xl justify-center px-3">
      {#if lineSentOrderId}
        <p class="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-800 px-4 py-3 text-center text-base font-bold text-white shadow-md sm:w-auto">
          <span class="material-icons-outlined md-20 shrink-0" aria-hidden="true">check_circle</span>
          <span>ส่งรูปเข้าไลน์เรียบร้อยแล้ว<span class="sr-only"> ออเดอร์ {lineSentOrderId}</span></span>
        </p>
      {/if}
    </div>
  </header>

  <div class="mx-auto max-w-3xl px-3 pt-3 sm:px-5 sm:pt-4 lg:px-3">
    <AdminTabFilter
      {activeTab}
      pendingCount={pendingOrders.length}
      withStockCount={withStockOrders.length}
      noStockCount={noStockOrders.length}
      adminCompletedCount={showCompletedTab ? adminCompletedOrders.length : undefined}
      onTabChange={(tab) => activeTab = tab}
    />
  </div>

  <div id="admin-order-panel" role="tabpanel" aria-labelledby={`admin-order-tab-${activeTab}`}
    tabindex={displayedOrders.length ? undefined : 0} class="mx-auto flex max-w-3xl flex-col gap-3 px-3 py-3 sm:px-5 lg:px-3">
    {#if displayedOrders.length === 0}
      <div class="text-center py-16 text-grey-300">
        <div class="text-4xl mb-3">📋</div>
        <div class="text-sm">ไม่มีรายการ</div>
      </div>
    {:else}
      {#each displayedOrders as entry (orderKey(entry.order))}
        <button
          class="w-full text-left hover:opacity-90 transition-opacity focus:outline-none focus:ring-2 focus:ring-primary-300 rounded-xl flex flex-col gap-1.5"
          onclick={() => selectedEntry = entry}
          aria-label="จัดการออเดอร์ {entry.order.orderId}"
        >
          <OrderCard order={entry.order} variantChanges={entry.localState?.variantChanges}
            lineDelivered={lineDeliveredOrders.has(orderKey(entry.order))} adminHeader />
          {#if entry.localState?.reason || entry.localState?.note}
            <div class="w-full bg-white border border-grey-100 rounded-xl px-3 py-2 flex flex-col gap-1">
              {#if entry.localState.reason}
                {@const label = reasonLabel(entry.localState.reason)}
                {#if label}
                  <div class="flex items-start gap-1.5 text-xs">
                    <span class="text-grey-200 shrink-0">สาเหตุ:</span>
                    <span class="text-danger-200 font-medium">{label}</span>
                  </div>
                {/if}
              {/if}
              {#if entry.localState.note}
                <div class="flex items-start gap-1.5 text-xs">
                  <span class="text-grey-200 shrink-0">โน้ต:</span>
                  <span class="text-grey-400">{entry.localState.note}</span>
                </div>
              {/if}
            </div>
          {/if}
        </button>
      {/each}
    {/if}
  </div>

</div>

<!-- Action Sheet -->
{#if selectedEntry}
  <AdminActionSheet
    order={selectedEntry.order}
    localState={selectedEntry.localState}
    onClose={() => selectedEntry = null}
    onUpdated={(state) => {
      selectedEntry = null
      if (state) localStates = [...localStates.filter(entry => entry.orderId !== state.orderId), state]
      else void sync()
    }}
    onLabel={() => { labelEntry = selectedEntry; selectedEntry = null }}
  />
{/if}
{#if labelEntry}
  {@const currentLabelEntry = labelEntry}
  <ShippingLabelDialog order={labelEntry.order} localState={labelEntry.localState}
    onClose={() => labelEntry = null}
    onChanged={(hasPdf, lineDelivered) => labelChanged(currentLabelEntry.order, hasPdf, lineDelivered)}
    onLineSent={() => showLineSentToast(currentLabelEntry.order.orderId)} />
{/if}

{/if}
