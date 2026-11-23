<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { shopeeOrderService } from '$lib/core/services/shopee-order-service'
  import { orderProcessingService } from '$lib/modules/order-processing/order-processing.service'
  import { adminService } from './admin.service'
  import { shippingLabelService } from './shipping-label.service'
  import type { Order } from '$lib/modules/dashboard/data'
  import type { LocalOrderState } from '$lib/modules/order-processing/data'
  import OrderCard from '$lib/modules/dashboard/components/OrderCard.svelte'
  import AdminTabFilter from './components/AdminTabFilter.svelte'
  import AdminActionSheet from './components/AdminActionSheet.svelte'
  import ShippingLabelDialog from './components/ShippingLabelDialog.svelte'

  interface OrderEntry { order: Order; localState: LocalOrderState | null }

  let loggedIn = $state(false)
  let loading = $state(true)
  let initError = $state('')

  let shopeeOrders = $state<Order[]>([])
  let localStates = $state<LocalOrderState[]>([])
  let archivedOrders = $state<Order[]>([])
  let activeTab = $state<'pending' | 'with_stock' | 'no_stock' | 'admin_completed'>('pending')
  let selectedEntry = $state<OrderEntry | null>(null)
  let labelEntry = $state<OrderEntry | null>(null)
  let syncing = $state(false)
  let cleaning = $state(false)
  let lastSyncedAt = $state('')
  let syncError = $state('')
  let toastMsg = $state('')
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  let syncInterval: ReturnType<typeof setInterval> | null = null

  const stateMap = $derived(new Map(localStates.map(s => [s.orderId, s])))
  const orderKey = (order: Order) => `${order.accountId ?? ''}/${order.orderId}`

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

  function showToast(msg: string) {
    toastMsg = msg
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
    toastTimer = setTimeout(() => { toastMsg = '' }, 3000)
  }

  async function updateArchive() {
    const orders = await shippingLabelService.list().catch(() => undefined)
    if (orders) archivedOrders = orders
  }

  function labelChanged(order: Order, hasPdf: boolean) {
    if (hasPdf) {
      shopeeOrders = shopeeOrders.map(current => orderKey(current) === orderKey(order) && current.shipping
        ? { ...current, shipping: { ...current.shipping, arranged: true }, status: 'ดำเนินการแล้ว' }
        : current)
    }
    void updateArchive()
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

      const [ordersResult, statesResult] = await Promise.all([refreshPromise, statesPromise, updateArchive()])

      if (ordersResult.isRight) {
        const data = ordersResult.getRight()
        const orders = (data.accounts ?? []).flatMap(acc =>
          acc.toShipOrders.map(o => ({ ...o, accountId: acc.accountId, accountName: acc.accountName, platform: acc.platform }))
        )
        shopeeOrders = [...new Map(orders.map(order => [orderKey(order), order])).values()]
        console.log('[Admin] refreshOrders OK — orders:', shopeeOrders.length)
      } else {
        console.warn('[Admin] refreshOrders failed (Left)', ordersResult)
        syncError = 'ดึงออเดอร์จาก Shopee ไม่สำเร็จ'
      }
      if (statesResult.isRight) localStates = statesResult.getRight()
      if (ordersResult.isRight || statesResult.isRight) lastSyncedAt = new Date().toISOString()
    } catch (e) {
      console.error('[Admin] sync threw:', e)
      syncError = 'เชื่อมต่อ backend ไม่ได้'
    } finally {
      syncing = false
    }
  }

  async function runCleanup() {
    if (syncing || cleaning) return
    cleaning = true
    try {
      const result = await adminService.cleanup().promise
      if (result.isRight) {
        const { deleted } = result.getRight()
        showToast(`ลบ ${deleted} รายการเก่าแล้ว`)
        if (deleted > 0) {
          const statesResult = await orderProcessingService.getOrderStates().promise
          if (statesResult.isRight) localStates = statesResult.getRight()
        }
      }
    } finally {
      cleaning = false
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
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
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
        <div class="text-lg font-bold text-grey-400">Admin จัดการออเดอร์</div>
        <div class="p-3 bg-danger-50 text-danger-200 rounded-lg text-sm">{initError}</div>
        <div class="text-xs text-grey-200">
          ตั้งค่า SHOPEE_USERNAME และ SHOPEE_PASSWORD ในไฟล์ backend/.env แล้ว restart backend
        </div>
      </div>
    </div>
  </div>
{:else}

<div class="min-h-screen bg-grey-50">

  <!-- Sticky header -->
  <div class="bg-white border-b border-grey-100 px-4 py-3 flex justify-between items-center gap-2 sticky top-0 z-10">
    <div>
      <h1 class="text-base font-bold text-grey-400">Admin จัดการออเดอร์</h1>
      {#if syncError}
        <div class="text-xs text-danger-200 mt-0.5">{syncError}</div>
      {:else if lastSyncedAt}
        <div class="text-xs text-grey-200 mt-0.5">อัปเดต: {formatTime(lastSyncedAt)}</div>
      {/if}
    </div>
    <div class="flex gap-2 shrink-0">
      <button
        class="px-3 py-1.5 text-xs font-semibold text-grey-300 border border-grey-200 rounded-lg hover:bg-grey-50 transition-colors disabled:opacity-50"
        onclick={runCleanup}
        disabled={cleaning}
        aria-label={cleaning ? 'กำลังลบ...' : 'ลบประวัติเก่า'}
      >
        {cleaning ? '...' : 'ลบประวัติเก่า'}
      </button>
      <button
        class="px-3 py-1.5 bg-primary-400 hover:bg-primary-500 text-white text-xs font-semibold rounded-lg transition-colors disabled:opacity-50"
        onclick={sync}
        disabled={syncing}
        aria-label={syncing ? 'กำลังซิงก์...' : 'ซิงก์ข้อมูล'}
        aria-busy={syncing}
      >
        {syncing ? '...' : 'Sync'}
      </button>
    </div>
  </div>

  <!-- Tabs -->
  <AdminTabFilter
    {activeTab}
    pendingCount={pendingOrders.length}
    withStockCount={withStockOrders.length}
    noStockCount={noStockOrders.length}
    adminCompletedCount={adminCompletedOrders.length}
    onTabChange={(tab) => activeTab = tab}
  />

  <!-- Card list -->
  <div class="p-3 flex flex-col gap-3 max-w-3xl mx-auto">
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
          <OrderCard order={entry.order} variantChanges={entry.localState?.variantChanges} />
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

<!-- Toast notification -->
{#if toastMsg}
  <div class="fixed bottom-6 left-1/2 -translate-x-1/2 bg-grey-400 text-white px-5 py-2.5 rounded-full text-sm font-semibold shadow-lg z-50 whitespace-nowrap">
    {toastMsg}
  </div>
{/if}

<!-- Action Sheet -->
{#if selectedEntry}
  <AdminActionSheet
    order={selectedEntry.order}
    localState={selectedEntry.localState}
    onClose={() => selectedEntry = null}
    onUpdated={() => { selectedEntry = null; sync() }}
    onLabel={() => { labelEntry = selectedEntry; selectedEntry = null }}
  />
{/if}
{#if labelEntry}
  {@const currentLabelEntry = labelEntry}
  <ShippingLabelDialog order={labelEntry.order} localState={labelEntry.localState}
    onClose={() => labelEntry = null} onChanged={(hasPdf) => labelChanged(currentLabelEntry.order, hasPdf)} />
{/if}

{/if}
