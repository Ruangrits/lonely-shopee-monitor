<script lang="ts">
  import { formatThaiTime } from '$lib/core/format-time'
  import { onMount } from 'svelte'
  import { createOrderFeed, emptyOrdersMessage, type AccountSync } from '$lib/orders/orders.service'
  import { labelJobStatus, shippingLabelService, type LabelDraft, type LabelJob } from './shipping-label.service'
  import { flattenAccountOrders, orderKey, type Order } from '$lib/orders/order'
  import { hasUnresolvedShopeeStates, type LocalOrderState } from '$lib/orders/order-state'
  import OrderCard from '$lib/orders/components/OrderCard.svelte'
  import LegacyOrderNotice from '$lib/orders/components/LegacyOrderNotice.svelte'
  import OrderSyncStatus from '$lib/orders/components/OrderSyncStatus.svelte'
  import AdminTabFilter from './components/AdminTabFilter.svelte'
  import AdminActionSheet from './components/AdminActionSheet.svelte'
  import ShippingLabelDialog from './components/ShippingLabelDialog.svelte'
  import ShippingLabelQueuePanel from './components/ShippingLabelQueuePanel.svelte'

  interface OrderEntry { order: Order; localState: LocalOrderState | null }

  const showCompletedTab = false

  let accounts = $state<AccountSync[]>([])
  let loading = $state(true)
  let initError = $state('')

  let marketplaceOrders = $state<Order[]>([])
  let localStates = $state<LocalOrderState[]>([])
  let archivedOrders = $state<Order[]>([])
  let generatedLabelOrders = $state(new Set<string>())
  let lineDeliveredOrders = $state(new Set<string>())
  let activeTab = $state<'pending' | 'with_stock' | 'no_stock' | 'admin_completed'>('pending')
  let selectedEntry = $state<OrderEntry | null>(null)
  let labelEntry = $state<OrderEntry | null>(null)
  let retryDraft = $state<LabelDraft>()
  const syncing = $derived(accounts.some(account => account.status === 'syncing'))
  const lastSyncedAt = $derived(accounts.flatMap(account => account.lastSuccessAt ? [account.lastSuccessAt] : []).sort().at(-1))
  let syncError = $state('')
  const knownArranged = new Set<string>()
  let labelToast = $state<{ orderId: string; text: string; queued: boolean }>()
  let lineToastTimeout: ReturnType<typeof setTimeout> | undefined
  let jobs = $state<LabelJob[]>([])
  let jobsLoadError = $state('')
  let jobActionError = $state('')
  let jobBusyId = $state<string>()
  let jobsTimer: ReturnType<typeof setInterval> | undefined
  let loadingJobs = false
  let jobsRevision = 0
  let disposed = false
  const submittedJobs = new Set<string>()
  const jobMap = $derived(new Map(jobs.map(job => [orderKey(job), job])))
  const openJob = $derived(labelEntry ? jobMap.get(orderKey(labelEntry.order)) : undefined)

  const stateMap = $derived(new Map(localStates.map(state => [orderKey(state), state])))

  const pendingOrders = $derived(
    marketplaceOrders
      .filter(o => { const ls = stateMap.get(orderKey(o)); return !ls || ls.state === 'pending' })
      .map(o => ({ order: o, localState: stateMap.get(orderKey(o)) ?? null }) satisfies OrderEntry)
  )

  const withStockOrders = $derived(
    marketplaceOrders.flatMap(o => {
      const ls = stateMap.get(orderKey(o))
      return ls?.state === 'with_stock' ? [{ order: { ...o, status: 'มีของ' }, localState: ls }] : []
    })
  )

  const noStockOrders = $derived(
    marketplaceOrders.flatMap(o => {
      const ls = stateMap.get(orderKey(o))
      return ls?.state === 'no_stock' ? [{ order: { ...o, status: 'ไม่มีของ' }, localState: ls }] : []
    })
  )

  const adminCompletedOrders = $derived.by(() => {
    const current = new Map(marketplaceOrders.map(order => [orderKey(order), order]))
    const archived = archivedOrders.filter(order => !current.has(orderKey(order)))
    const fromLocalState = localStates.filter(ls => ls.state === 'admin_completed').map(ls => {
      const found = current.get(orderKey(ls)) ?? archived.find(order => orderKey(order) === orderKey(ls))
      const order: Order = found
        ? { ...found, status: 'เสร็จสิ้น' }
        : { accountId: ls.accountId, orderId: ls.orderId, buyerName: '', orderTime: ls.processedAt, items: [], status: 'เสร็จสิ้น' }
      return { order, localState: ls }
    })
    const included = new Set(fromLocalState.map(entry => orderKey(entry.order)))
    return [...fromLocalState, ...archived.flatMap(order => included.has(orderKey(order)) ? [] : [{
      order: { ...order, status: 'เสร็จสิ้น' }, localState: stateMap.get(orderKey(order)) ?? null,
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

  async function updateLabelActivity() {
    const activity = await shippingLabelService.activity().catch(() => undefined)
    if (activity) {
      generatedLabelOrders = new Set([...generatedLabelOrders, ...activity.map(orderKey)])
      lineDeliveredOrders = new Set([...lineDeliveredOrders, ...activity.filter(entry => entry.lineDelivered).map(orderKey)])
    }
  }

  function labelChanged(order: Pick<Order, 'accountId' | 'orderId'>, hasPdf: boolean, lineDelivered: boolean, labelGenerated: boolean) {
    if (labelGenerated) generatedLabelOrders = new Set([...generatedLabelOrders, orderKey(order)])
    if (lineDelivered) lineDeliveredOrders = new Set([...lineDeliveredOrders, orderKey(order)])
    const current = marketplaceOrders.find(entry => orderKey(entry) === orderKey(order))
    if (hasPdf && !(current?.platform === 'shopee' && current.shipping?.carrier === 'express')) {
      knownArranged.add(orderKey(order))
      marketplaceOrders = marketplaceOrders.map(current => orderKey(current) === orderKey(order) && current.shipping
        ? { ...current, shipping: { ...current.shipping, arranged: true }, status: 'ดำเนินการแล้ว' }
        : current)
    }
    if (current?.platform === 'shopee' && current.shipping?.carrier === 'express') void feed.read()
    void updateArchive()
  }

  function showLabelToast(orderId: string, text: string, queued = false) {
    clearTimeout(lineToastTimeout)
    labelToast = { orderId, text, queued }
    lineToastTimeout = setTimeout(() => { labelToast = undefined }, 3000)
  }

  async function updateJobs() {
    if (loadingJobs || disposed) return
    loadingJobs = true
    const revision = jobsRevision
    try {
      const latest = await shippingLabelService.jobs()
      if (disposed || revision !== jobsRevision) return
      for (const job of latest) {
        if (job.state !== 'completed' && job.state !== 'failed') continue
        const previous = jobMap.get(orderKey(job))
        if (previous?.id !== job.id || previous.state !== job.state) {
          labelChanged(job, !!job.hasPdf, !!job.lineAccepted, !!job.imageVersion)
        }
        if (submittedJobs.delete(job.id) && job.lineAccepted) {
          showLabelToast(job.orderId, 'ส่งรูปเข้าไลน์เรียบร้อยแล้ว')
        }
      }
      jobs = latest
      jobsLoadError = ''
    } catch {
      if (!disposed) jobsLoadError = 'โหลดสถานะคิวใบปะหน้าไม่ได้ ระบบจะลองโหลดอีกครั้ง'
    } finally {
      loadingJobs = false
    }
  }

  function jobQueued(job: LabelJob) {
    jobsRevision++
    jobs = [job, ...jobs.filter(entry => orderKey(entry) !== orderKey(job))]
    if (job.state === 'queued' || job.state === 'running') {
      submittedJobs.add(job.id)
      showLabelToast(job.orderId, 'เพิ่มเข้าคิวใบปะหน้าแล้ว', true)
    } else {
      labelChanged(job, !!job.hasPdf, !!job.lineAccepted, !!job.imageVersion)
      if (job.lineAccepted) showLabelToast(job.orderId, 'ส่งรูปเข้าไลน์เรียบร้อยแล้ว')
    }
  }

  async function editFailedJob(job: LabelJob) {
    jobBusyId = job.id
    jobActionError = ''
    try {
      const key = orderKey(job)
      const detail = await shippingLabelService.job(job)
      if (detail.id !== job.id || detail.state !== 'failed' || !detail.draft) {
        void updateJobs()
        return
      }
      const order = marketplaceOrders.find(entry => orderKey(entry) === key) ??
        (await shippingLabelService.list()).find(entry => orderKey(entry) === key)
      if (!order) throw new Error('หาออเดอร์นี้ไม่พบ กรุณาโหลดออเดอร์ล่าสุดหรือตรวจใน Seller Centre')
      retryDraft = detail.draft
      labelEntry = { order, localState: stateMap.get(key) ?? null }
    } catch (error) {
      jobActionError = error instanceof Error ? error.message : 'เปิดฟอร์มสำหรับงานนี้ไม่ได้'
    } finally {
      jobBusyId = undefined
    }
  }

  async function retryLineJob(job: LabelJob) {
    jobBusyId = job.id
    jobActionError = ''
    try {
      jobQueued(await shippingLabelService.retryLine(job))
    } catch (error) {
      jobActionError = error instanceof Error ? error.message : 'เพิ่มงานส่ง LINE เข้าคิวไม่ได้'
    } finally {
      jobBusyId = undefined
    }
  }

  async function resolveFailedJob(job: LabelJob) {
    if (jobBusyId) return
    jobBusyId = job.id
    jobActionError = ''
    try {
      await shippingLabelService.resolveJob(job)
      jobsRevision++
      submittedJobs.delete(job.id)
      jobs = jobs.filter(entry => entry.id !== job.id)
    } catch (error) {
      jobActionError = error instanceof Error ? error.message : 'ปิดงานในคิวไม่ได้'
    } finally {
      jobBusyId = undefined
    }
  }

  const feed = createOrderFeed(snapshot => {
    accounts = snapshot.accountSync
    marketplaceOrders = flattenAccountOrders(snapshot.accounts).map(order => knownArranged.has(orderKey(order)) && order.shipping
      ? { ...order, shipping: { ...order.shipping, arranged: true }, status: 'ดำเนินการแล้ว' }
      : order)
    localStates = snapshot.states
    initError = accounts.length ? '' : 'ยังไม่มีบัญชีร้านค้าที่ตั้งค่าไว้'
    syncError = ''
    loading = false
  }, () => {
    const message = 'โหลดข้อมูลออเดอร์ไม่ได้ ระบบจะลองใหม่อีกครั้ง'
    if (accounts.length) syncError = message
    else initError = message
    loading = false
  })

  function reasonLabel(reason: string | undefined): string {
    if (reason === 'out_of_stock') return 'สินค้าหมด'
    if (reason === 'different_variant') return 'มีสินค้า (สี/ไซซ์/ขนาด) อื่น แต่แบบเดียวกัน'
    return ''
  }

  onMount(() => {
    feed.start()
    void updateJobs()
    void updateArchive()
    void updateLabelActivity()
    jobsTimer = setInterval(updateJobs, 3000)
    return () => {
      disposed = true
      feed.stop()
      clearInterval(jobsTimer)
      clearTimeout(lineToastTimeout)
    }
  })
</script>

{#if loading}
  <div class="flex items-center justify-center min-h-screen">
    <div class="flex flex-col items-center gap-3">
      <div class="w-8 h-8 border-3 border-primary-300 border-t-transparent rounded-full animate-spin"></div>
      <div class="text-sm text-grey-300">กำลังเปิดรายการออเดอร์…</div>
    </div>
  </div>
{:else if !accounts.length}
  <div class="flex items-center justify-center px-3 pt-10 pb-2">
    <div class="max-w-md p-6 bg-white rounded-xl shadow-lg text-center">
      <div class="flex flex-col gap-4">
        <h1 class="text-lg font-bold text-slate-950">ออเดอร์และการจัดส่ง</h1>
        <div class="p-3 bg-danger-50 text-danger-200 rounded-lg text-sm">{initError}</div>
        <div class="text-xs text-grey-200">
          ตรวจสอบการตั้งค่าและการเข้าสู่ระบบของบัญชีร้านค้า
        </div>
      </div>
    </div>
  </div>
  <ShippingLabelQueuePanel {jobs} error={jobActionError || jobsLoadError} busyId={jobBusyId}
    onEdit={() => jobActionError = 'เชื่อมบัญชีร้านค้าแล้วโหลดหน้าอีกครั้งเพื่อแก้ใบปะหน้า'} onRetry={retryLineJob} onResolve={resolveFailedJob} />
{:else}

<div class="min-h-screen bg-grey-50">

  <header class="sticky top-0 z-10 border-b border-slate-200 bg-white">
    <div class="mx-auto max-w-3xl px-3 py-3 sm:px-5 sm:py-4 lg:px-3 lg:py-5">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <h1 class="text-lg font-bold leading-tight text-slate-950 sm:text-2xl">ออเดอร์และการจัดส่ง</h1>
          {#if lastSyncedAt}
            <p class="mt-1 text-xs leading-snug text-slate-600" role="status">
              อัปเดตล่าสุด <time datetime={lastSyncedAt} class="tabular-nums">{formatThaiTime(lastSyncedAt)} น.</time>
            </p>
          {/if}
        </div>
        <button
          type="button"
          class="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary-500 px-3 text-sm font-semibold text-white hover:bg-[#b0174a] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 disabled:bg-slate-100 disabled:text-slate-600 sm:px-4"
          onclick={feed.sync}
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
      {#if hasUnresolvedShopeeStates(marketplaceOrders, stateMap)}
        <LegacyOrderNotice />
      {/if}
    </div>
    <div role="status" class="pointer-events-none absolute inset-x-0 top-full mx-auto mt-2 flex max-w-3xl justify-center px-3">
      {#if labelToast}
        <p class="flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-center text-base font-bold text-white shadow-md sm:w-auto {labelToast.queued ? 'bg-slate-800' : 'bg-emerald-800'}">
          <span class="material-icons-outlined md-20 shrink-0" aria-hidden="true">check_circle</span>
          <span>{labelToast.text}<span class="sr-only"> ออเดอร์ {labelToast.orderId}</span></span>
        </p>
      {/if}
    </div>
  </header>

  <ShippingLabelQueuePanel {jobs} error={jobActionError || jobsLoadError} busyId={jobBusyId} onEdit={editFailedJob} onRetry={retryLineJob} onResolve={resolveFailedJob} />

  <div class="mx-auto max-w-3xl px-3 pt-3 sm:px-5 sm:pt-4 lg:px-3">
    <OrderSyncStatus {accounts} />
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
        <div class="text-sm">{emptyOrdersMessage(accounts, 'ไม่มีรายการ')}</div>
      </div>
    {:else}
      {#each displayedOrders as entry (orderKey(entry.order))}
        {@const job = jobMap.get(orderKey(entry.order))}
        {@const labelInProgress = job?.kind === 'generate' && (job.state === 'queued' || job.state === 'running')}
        <button
          class="w-full text-left hover:opacity-90 transition-opacity focus:outline-none focus:ring-2 focus:ring-primary-300 rounded-xl flex flex-col gap-1.5"
          onclick={() => selectedEntry = entry}
          aria-label="จัดการออเดอร์ {entry.order.orderId}"
        >
          <OrderCard order={entry.order} variantChanges={entry.localState?.variantChanges}
            lineDelivered={lineDeliveredOrders.has(orderKey(entry.order))}
            labelGenerated={generatedLabelOrders.has(orderKey(entry.order))} {labelInProgress} adminHeader />
          {#if job && job.state !== 'completed' && !labelInProgress}
            <span class="rounded-lg px-3 py-1.5 text-xs font-semibold {job.state === 'failed' ? 'bg-red-50 text-red-800' : 'bg-slate-100 text-slate-700'}">{labelJobStatus(job)}</span>
          {/if}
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
      if (state) localStates = [...localStates.filter(entry => orderKey(entry) !== orderKey(state)), state]
      void feed.read()
    }}
    onLabel={() => { retryDraft = undefined; labelEntry = selectedEntry; selectedEntry = null }}
  />
{/if}
{#if labelEntry}
  {@const currentLabelEntry = labelEntry}
  <ShippingLabelDialog order={labelEntry.order} localState={labelEntry.localState}
    draft={retryDraft} jobActive={openJob?.state === 'queued' || openJob?.state === 'running'}
    failedJob={openJob?.state === 'failed' && retryDraft ? openJob : undefined}
    onClose={() => labelEntry = null}
    onChanged={(hasPdf, lineDelivered, labelGenerated) => labelChanged(currentLabelEntry.order, hasPdf, lineDelivered, labelGenerated)}
    onQueued={jobQueued} />
{/if}

{/if}
