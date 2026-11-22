<script lang="ts">
  import type { Snippet } from 'svelte'
  import { quantityTotals, replacementFor, type Order, type VariantChange } from '../data'
  import PlatformLogo from './PlatformLogo.svelte'
  import OrderItemRow from './OrderItemRow.svelte'

  let { order, variantChanges = [], note, statusDetails, onOpenOrder, orderActionLabel, onOpenImage }: {
    order: Order
    variantChanges?: VariantChange[]
    note?: string
    statusDetails?: Snippet
    onOpenOrder?: () => void
    orderActionLabel?: string
    onOpenImage?: (src: string, alt: string) => void
  } = $props()

  const totals = $derived(quantityTotals(order.items).map(({ quantity, unit }) => `${quantity} ${unit}`).join(' · '))
  const statusStyle = $derived(
    order.status === 'ยังไม่ดำเนินการ'
      ? 'bg-primary-50 text-primary-500'
      : ['ไม่มีของ', 'ไม่มีสินค้า'].includes(order.status)
        ? 'bg-red-50 text-red-800'
        : ['ดำเนินการแล้ว', 'มีของ', 'เสร็จสิ้น'].includes(order.status)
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
  <div class="order-card-header order-card-section border-b border-slate-200 px-3.5 py-3 sm:px-5">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm [overflow-wrap:anywhere] sm:gap-x-4">
      <div class="order-card-account flex min-w-0 items-center gap-1.5 text-sm font-semibold">
        <PlatformLogo platform={order.platform} size={20} />
        {#if order.accountName}
          <span class="min-w-0 text-slate-700">{order.accountName}</span>
        {/if}
      </div>
      <span class="font-semibold tabular-nums text-primary-500">#{order.orderId}</span>
      <span class="inline-flex min-w-0 items-center gap-1 text-slate-600">
        <span class="material-icons-outlined md-12 shrink-0" aria-hidden="true">person</span>
        <span class="sr-only">ลูกค้า</span>
        <span class="min-w-0">{order.buyerName || '—'}</span>
      </span>
      <span class="inline-flex items-center gap-1 whitespace-nowrap text-slate-600">
        <span class="material-icons-outlined md-12 shrink-0" aria-hidden="true">calendar_today</span>
        <span class="sr-only">วันที่สั่งซื้อ</span>
        <span>{order.orderTime || '—'}</span>
      </span>
      <span class="ml-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs leading-tight font-semibold {statusStyle}">
        <span
          class="size-1.5 shrink-0 rounded-full bg-current"
          class:pending-shake={order.status === 'ยังไม่ดำเนินการ'}
          aria-hidden="true"
        ></span>
        {order.status === 'มีของ' ? 'ดำเนินการแล้ว' : order.status}
      </span>
    </div>
    {#if statusDetails}
      <div class="mt-2.5 border-t border-slate-200 pt-2.5">
        {@render statusDetails()}
      </div>
    {/if}
  </div>

  <div class="order-card-items order-card-section divide-y divide-slate-200 px-3.5 sm:px-5">
    {#each order.items as item, index}
      <OrderItemRow {item} replacement={replacementFor(order.items, index, variantChanges)} {onOpenImage} />
    {/each}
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
