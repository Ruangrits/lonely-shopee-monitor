<script lang="ts">
  import type { Snippet } from 'svelte'
  import { quantityTotals, type Order, type VariantChange } from '../order'
  import PlatformLogo from './PlatformLogo.svelte'
  import OrderItems from './OrderItems.svelte'

  let { order, variantChanges = [], note, statusDetails, onOpenOrder, orderActionLabel, onOpenImage, lineDelivered = false, labelGenerated = false, labelInProgress = false, adminHeader = false }: {
    order: Order
    variantChanges?: VariantChange[]
    note?: string
    statusDetails?: Snippet
    onOpenOrder?: () => void
    orderActionLabel?: string
    onOpenImage?: (src: string, alt: string) => void
    lineDelivered?: boolean
    labelGenerated?: boolean
    labelInProgress?: boolean
    adminHeader?: boolean
  } = $props()

  const totals = $derived(quantityTotals(order.items).map(({ quantity, unit }) => `${quantity} ${unit}`).join(' · '))
  const processed = $derived(order.status === 'ดำเนินการแล้ว' || order.status === 'มีของ')
  const statusStyle = $derived(
    labelInProgress ? 'bg-orange-100 text-orange-900 ring-1 ring-inset ring-orange-200'
    : order.status === 'ยังไม่ดำเนินการ'
      ? 'bg-primary-50 text-primary-500'
      : ['ไม่มีของ', 'ไม่มีสินค้า'].includes(order.status)
        ? 'bg-red-50 text-red-800'
        : adminHeader && processed && !labelGenerated
          ? 'bg-slate-100 text-slate-700'
          : processed || order.status === 'เสร็จสิ้น'
            ? 'bg-emerald-50 text-emerald-800'
            : 'bg-amber-50 text-amber-900'
  )
</script>

<div class="group relative isolate w-full overflow-hidden rounded-2xl border border-slate-200 bg-white text-left text-slate-950 shadow-sm {onOpenOrder ? 'transition-shadow hover:shadow-md' : ''}">
  {#if onOpenOrder}
    <button
      type="button"
      class="absolute inset-0 z-10 cursor-pointer rounded-2xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
      aria-label={orderActionLabel ?? `ดูรายละเอียดออเดอร์ ${order.orderId}`}
      onclick={onOpenOrder}
    ></button>
  {/if}
  <div class="order-card-header order-card-section relative border-b border-slate-200 px-3.5 py-3 sm:px-5">
    {#if lineDelivered}
      <span class="absolute top-3 right-3.5 inline-flex size-6 items-center justify-center text-emerald-700 sm:right-5"
        role="img" aria-label="ส่งใบปะหน้าเข้า LINE แล้ว" title="ส่งใบปะหน้าเข้า LINE แล้ว">
        <!-- order_approve from Google Material Symbols Outlined (Apache-2.0) -->
        <svg width="18" height="18" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">
          <path d="m691-150 139-138-42-42-97 95-39-39-42 43 81 81ZM240-600h480v-80H240v80ZM720-40q-83 0-141.5-58.5T520-240q0-83 58.5-141.5T720-440q83 0 141.5 58.5T920-240q0 83-58.5 141.5T720-40ZM120-80v-680q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v267q-19-9-39-15t-41-9v-243H200v562h243q5 31 15.5 59T486-86l-6 6-60-60-60 60-60-60-60 60-60-60-60 60Zm120-200h203q3-21 9-41t15-39H240v80Zm0-160h284q38-37 88.5-58.5T720-520H240v80Zm-40 242v-562 562Z" />
        </svg>
      </span>
    {/if}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm [overflow-wrap:anywhere] sm:gap-x-4 {lineDelivered ? (adminHeader ? 'sm:pr-8' : 'pr-8') : ''}">
      <div class={adminHeader ? `flex min-w-0 max-w-full items-center gap-2 sm:gap-4 max-sm:basis-full ${lineDelivered ? 'max-sm:pr-8' : ''}` : 'contents'}>
        <div class="order-card-account flex min-w-0 items-center gap-1.5 text-sm font-semibold">
          <PlatformLogo platform={order.platform} size={20} />
          {#if order.accountName}
            <span class="min-w-0 text-slate-700" class:truncate={adminHeader}>{order.accountName}</span>
          {/if}
        </div>
        <span class="font-semibold tabular-nums text-primary-500 {adminHeader ? 'shrink-0' : ''}">#{order.orderId}</span>
      </div>
      <div class={adminHeader ? 'flex min-w-0 flex-1 basis-full items-center gap-2 sm:basis-0 sm:gap-3' : 'contents'}>
        <span class="inline-flex min-w-0 items-center gap-1 text-slate-600">
          <span class="material-icons-outlined md-12 shrink-0" aria-hidden="true">person</span>
          <span class="sr-only">ลูกค้า</span>
          <span class="min-w-0" class:truncate={adminHeader}>{order.buyerName || '—'}</span>
        </span>
        <span class="inline-flex items-center gap-1 whitespace-nowrap text-slate-600 {adminHeader ? 'shrink-0' : ''}">
          <span class="material-icons-outlined md-12 shrink-0" aria-hidden="true">calendar_today</span>
          <span class="sr-only">วันที่สั่งซื้อ</span>
          <span>{order.orderTime || '—'}</span>
        </span>
        <span class="ml-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs leading-tight font-semibold {adminHeader ? 'shrink-0 whitespace-nowrap' : ''} {statusStyle}"
          class:pending-shake={labelInProgress}>
          <span
            class="size-1.5 shrink-0 rounded-full bg-current"
            class:pending-shake={!labelInProgress && order.status === 'ยังไม่ดำเนินการ'}
            aria-hidden="true"
          ></span>
          {labelInProgress ? 'กำลังทำใบปะหน้า' : order.status === 'มีของ' ? 'ดำเนินการแล้ว' : order.status}
        </span>
      </div>
    </div>
    {#if statusDetails}
      <div class="mt-2.5 border-t border-slate-200 pt-2.5">
        {@render statusDetails()}
      </div>
    {/if}
  </div>

  <div class="order-card-items order-card-section divide-y divide-slate-200 px-3.5 sm:px-5">
    <OrderItems items={order.items} {variantChanges} {onOpenImage} />
  </div>

  {#if note || order.items.length > 1}
    <div class="order-card-footer order-card-section border-t border-slate-200 px-3.5 py-2.5 text-sm sm:px-5">
      {#if note}
        <p class="text-slate-700 [overflow-wrap:anywhere]"><strong>โน้ต</strong> {note}</p>
      {/if}
      {#if order.items.length > 1}
        <p class="text-right font-semibold tabular-nums text-slate-700">รวม {order.items.length} รายการ · {totals}</p>
      {/if}
    </div>
  {/if}

</div>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .pending-shake {
      animation: pending-shake 1.5s ease-in-out infinite;
    }
  }

  @keyframes pending-shake {
    0%, 25%, 100% { transform: translateX(0); }
    2.5%, 7.5%, 12.5%, 17.5%, 22.5% { transform: translateX(-1.5px); }
    5%, 10%, 15%, 20% { transform: translateX(1.5px); }
  }
</style>
