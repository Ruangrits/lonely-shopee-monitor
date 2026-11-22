<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { shopeeOrderService } from '$lib/core/services/shopee-order-service'
  import { orderProcessingService } from './order-processing.service'
  import type { Order } from '$lib/modules/dashboard/data'
  import { noStockReasonLabels, type LocalOrderState } from './data'
  import OrderCard from '$lib/modules/dashboard/components/OrderCard.svelte'
  import ImageLightbox from '$lib/components/ImageLightbox.svelte'
  import ProcessingTabFilter from './components/ProcessingTabFilter.svelte'
  import ProcessOrderDialog from './components/ProcessOrderDialog.svelte'
  import ViewProcessedOrderDialog from './components/ViewProcessedOrderDialog.svelte'

  interface ProcessedEntry { order: Order; localState: LocalOrderState }

  let loggedIn = $state(false)
  let loading = $state(true)
  let initError = $state('')

  let shopeeOrders = $state<Order[]>([])
  let localStates = $state<LocalOrderState[]>([])
  let activeTab = $state<'pending' | 'with_stock' | 'no_stock'>('pending')
  let selectedPending = $state<Order | null>(null)
  let selectedProcessed = $state<ProcessedEntry | null>(null)
  let selectedImage = $state<{ src: string; alt: string } | null>(null)
  let syncing = $state(false)
  let lastSyncedAt = $state('')
  let syncError = $state('')
  let syncInterval: ReturnType<typeof setInterval> | null = null

  const stateMap = $derived(new Map(localStates.map(s => [s.orderId, s])))

  const pendingOrders = $derived(
    shopeeOrders.filter(o => {
      const ls = stateMap.get(o.orderId)
      return o.status === 'ยังไม่ดำเนินการ' && (!ls || ls.state === 'pending')
    })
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
      return ls?.state === 'no_stock' ? [{ order: { ...o, status: 'ไม่มีสินค้า' }, localState: ls }] : []
    })
  )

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

  async function sync() {
    if (syncing) return
    syncing = true
    syncError = ''
    try {
      const [ordersResult, statesResult] = await Promise.all([
        shopeeOrderService.refreshOrders().promise,
        orderProcessingService.getOrderStates().promise,
      ])

      if (ordersResult.isRight) {
        const data = ordersResult.getRight()
        shopeeOrders = (data.accounts ?? []).flatMap(acc =>
          acc.toShipOrders.map(o => ({
            ...o,
            accountName: acc.accountName,
            platform: acc.platform,
          }))
        )
      } else {
        syncError = 'ดึงออเดอร์จาก Shopee ไม่สำเร็จ'
      }

      if (statesResult.isRight) {
        localStates = statesResult.getRight()
      } else {
        syncError = 'โหลดสถานะและตัวเลือกที่แก้ไขไม่สำเร็จ กรุณาโหลดใหม่'
      }
      if (ordersResult.isRight && statesResult.isRight) lastSyncedAt = new Date().toISOString()
    } catch {
      syncError = 'เชื่อมต่อ backend ไม่ได้'
    } finally {
      syncing = false
    }
  }

  function handleProcessed(state: LocalOrderState) {
    localStates = [...localStates.filter(s => s.orderId !== state.orderId), state]
    selectedPending = null
  }

  function openImage(src: string, alt: string) {
    selectedImage = { src, alt }
  }

  function formatTime(iso: string): string {
    if (!iso) return ''
    try {
      return new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
    } catch { return '' }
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
        <div class="text-lg font-bold text-grey-400">จัดการคำสั่งซื้อ</div>
        <div class="p-3 bg-danger-50 text-danger-200 rounded-lg text-sm">{initError}</div>
        <div class="text-xs text-grey-200">
          ตั้งค่า SHOPEE_USERNAME และ SHOPEE_PASSWORD ในไฟล์ backend/.env แล้ว restart backend
        </div>
      </div>
    </div>
  </div>
{:else}

<div class="order-list-page min-h-screen bg-grey-50 p-2.5 sm:p-4">
  <div class="max-w-4xl mx-auto">

    <header class="mb-4 space-y-3 sm:mb-5 sm:space-y-4">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <h1 class="text-[1.125rem] leading-tight font-semibold text-slate-900 sm:text-[1.25rem]">จัดรายการสินค้า</h1>
          {#if lastSyncedAt}
            <p class="mt-1 text-[0.6875rem] leading-snug tabular-nums text-slate-600 sm:text-[0.75rem]">อัปเดตล่าสุด {formatTime(lastSyncedAt)}</p>
          {/if}
        </div>
        <button
          class="inline-flex min-h-11 w-28 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2 text-[0.8125rem] font-medium text-slate-700 transition-colors hover:border-primary-300 hover:bg-primary-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 disabled:opacity-65 sm:w-32 sm:text-[0.875rem]"
          onclick={sync}
          disabled={syncing}
          aria-busy={syncing}
        >
          <span class="text-[1.125rem] leading-none" aria-hidden="true">↻</span>
          {syncing ? 'กำลังโหลด…' : 'โหลดใหม่'}
        </button>
      </div>
      {#if syncError}
        <p class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800" role="status">{syncError}</p>
      {/if}
      <ProcessingTabFilter
        pendingCount={pendingOrders.length}
        withStockCount={withStockOrders.length}
        noStockCount={noStockOrders.length}
        {activeTab}
        onTabChange={(tab) => activeTab = tab as typeof activeTab}
      />
    </header>

    {#snippet emptyMessage(message: string)}
      <p class="rounded-2xl border border-slate-200 bg-white px-4 py-12 text-center text-lg font-semibold text-slate-800">
        {message}
      </p>
    {/snippet}

    <div class="flex flex-col gap-4" aria-busy={syncing}>
      {#if !lastSyncedAt}
        {#if syncing}
          {@render emptyMessage('กำลังโหลดออเดอร์…')}
        {/if}
      {:else if activeTab === 'pending'}
        {#if pendingOrders.length === 0}
          {@render emptyMessage('ไม่มีออเดอร์รอจัดสินค้า')}
        {:else}
          {#each pendingOrders as order (order.orderId)}
            {@const ls = stateMap.get(order.orderId)}
            <OrderCard
              {order}
              variantChanges={ls?.variantChanges}
              note={ls?.note}
              onOpenOrder={() => selectedPending = order}
              orderActionLabel="กดเพื่อดำเนินการออเดอร์ {order.orderId}"
              onOpenImage={openImage}
            />
          {/each}
        {/if}

      {:else if activeTab === 'with_stock'}
        {#if withStockOrders.length === 0}
          {@render emptyMessage('ยังไม่มีออเดอร์ที่จัดแล้ว')}
        {:else}
          {#each withStockOrders as entry (entry.order.orderId)}
            <OrderCard
              order={entry.order}
              variantChanges={entry.localState.variantChanges}
              onOpenOrder={() => selectedProcessed = entry}
              onOpenImage={openImage}
            />
          {/each}
        {/if}

      {:else}
        {#if noStockOrders.length === 0}
          {@render emptyMessage('ยังไม่มีออเดอร์ที่แจ้งว่าไม่มีสินค้า')}
        {:else}
          {#each noStockOrders as entry (entry.order.orderId)}
            {@const reason = entry.localState.reason}
            {@const photoCount = entry.localState.imageUrls.length}
            <OrderCard
              order={entry.order}
              variantChanges={entry.localState.variantChanges}
              onOpenOrder={() => selectedProcessed = entry}
              onOpenImage={openImage}
            >
              {#snippet statusDetails()}
                <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div class="text-base font-semibold text-red-800">
                    <span class="text-sm font-medium">สาเหตุ</span>
                    {reason ? noStockReasonLabels[reason] : 'ไม่ได้ระบุ'}
                  </div>
                  <span class="inline-flex min-h-10 items-center gap-2 rounded-lg border border-primary-100 bg-primary-50 px-3 text-sm font-bold text-primary-500 group-hover:bg-primary-100">
                    {photoCount > 0 ? `ดูรายละเอียดและรูป (${photoCount})` : 'ดูรายละเอียด'}
                    <span aria-hidden="true">›</span>
                  </span>
                </div>
              {/snippet}
            </OrderCard>
          {/each}
        {/if}
      {/if}
    </div>

  </div>
</div>

{#if selectedPending}
  <ProcessOrderDialog
    order={selectedPending}
    variantChanges={stateMap.get(selectedPending.orderId)?.variantChanges}
    onClose={() => selectedPending = null}
    onProcessed={handleProcessed}
  />
{/if}

{#if selectedProcessed}
  <ViewProcessedOrderDialog
    order={selectedProcessed.order}
    localState={selectedProcessed.localState}
    onClose={() => selectedProcessed = null}
  />
{/if}

{#if selectedImage}
  <ImageLightbox src={selectedImage.src} alt={selectedImage.alt} onClose={() => selectedImage = null} />
{/if}

{/if}

<style>
  .order-list-page {
    --text-xs: 0.375rem;
    --text-sm: 0.5rem;
    --text-base: 0.625rem;
    --text-lg: 0.75rem;
    --text-xl: 0.875rem;
    --text-2xl: 1.125rem;
    --text-3xl: 1.5rem;
  }

  .order-list-page :global(.order-card-section) {
    --text-xs: 0.625rem;
    --text-sm: 0.625rem;
    padding-inline: 0.625rem;
  }

  .order-list-page :global(.order-card-header) {
    --text-xs: 0.6875rem;
    --text-sm: 0.75rem;
    padding-block: 0.75rem;
  }

  .order-list-page :global(.order-card-items) {
    padding-block-end: 0.25rem;
  }

  .order-list-page :global(.order-card-footer) {
    padding-block: 0.75rem;
  }

  .order-list-page :global(.order-card-account) {
    font-size: 0.8125rem;
    line-height: 1.35;
  }

  .order-list-page :global(.order-card-account > img) {
    width: 1.5rem;
    height: 1.5rem;
  }

  .order-list-page :global(.order-item-row) {
    --order-item-title-size: 0.75rem;
    --text-xs: 0.5625rem;
    --text-base: 0.8125rem;
    grid-template-columns: 2.75rem minmax(0, 1fr);
    align-items: center;
    column-gap: 0.625rem;
    padding-block: 0.5rem;
  }

  .order-list-page :global(.order-item-image) {
    grid-row: auto;
  }

  .order-list-page :global(.order-item-copy) {
    display: grid;
    min-width: 0;
    grid-template-areas: 'title quantity' 'variants quantity';
    grid-template-columns: minmax(0, 1fr) minmax(4rem, auto);
    align-items: center;
    gap: 0.25rem 0.5rem;
  }

  .order-list-page :global(.order-item-copy > p) {
    grid-area: title;
  }

  .order-list-page :global(.order-item-pick-details) {
    --text-sm: 0.4375rem;
    --text-base: 0.5rem;
    --text-lg: 0.75rem;
    --text-xl: 0.875rem;
    --text-2xl: 1.25rem;
    --text-3xl: 1.375rem;
    display: contents;
  }

  .order-list-page :global(.order-item-pick-details > div) {
    padding: 0;
    background: transparent;
  }

  .order-list-page :global(.order-item-variants) {
    grid-area: variants;
  }

  .order-list-page :global(.order-item-variants-inline) {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.375rem;
    font-size: 0.75rem;
    line-height: 1.4;
  }

  .order-list-page :global(.order-item-option-fields) {
    display: contents;
  }

  .order-list-page :global(.order-item-option-field) {
    flex-basis: auto;
    column-gap: 0.25rem;
  }

  .order-list-page :global(.order-item-variants-inline .order-item-option-heading),
  .order-list-page :global(.order-item-option-label),
  .order-list-page :global(.order-item-option-value),
  .order-list-page :global(.order-item-variant-change) {
    margin: 0;
    font-size: inherit;
    line-height: inherit;
  }

  .order-list-page :global(.order-item-option-value) {
    color: var(--color-slate-900);
  }

  .order-list-page :global(.order-item-pick-details > .order-item-quantity) {
    grid-area: quantity;
    display: flex;
    min-width: 0;
    flex-direction: column;
    align-items: center;
    row-gap: 0.25rem;
    border-inline-start: 1px solid var(--color-slate-200);
    padding-inline-start: 0.5rem;
    white-space: nowrap;
  }

  .order-list-page :global(.order-item-quantity-label) {
    margin: 0;
    font-size: 0.625rem;
    line-height: 1.25;
    color: var(--color-slate-600);
  }

  .order-list-page :global(.order-item-quantity-value) {
    order: -1;
  }

  .order-list-page :global(.order-item-quantity-unit) {
    font-size: 0.625rem;
    color: var(--color-slate-700);
  }

  @media (min-width: 40rem) {
    .order-list-page :global(.order-card-section) {
      padding-inline: 0.875rem;
    }

    .order-list-page :global(.order-item-row) {
      grid-template-columns: 4.25rem minmax(0, 1fr);
      column-gap: 0.875rem;
    }

    .order-list-page :global(.order-item-copy) {
      grid-template-columns: minmax(0, 1fr) minmax(5.5rem, auto);
      column-gap: 0.75rem;
    }

    .order-list-page :global(.order-item-variants-inline) {
      column-gap: 0.625rem;
      font-size: 0.875rem;
    }
  }
</style>
