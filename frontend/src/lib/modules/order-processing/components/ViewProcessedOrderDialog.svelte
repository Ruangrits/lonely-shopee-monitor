<script lang="ts">
  import type { Order } from '$lib/orders/order'
  import OrderItems from '$lib/orders/components/OrderItems.svelte'
  import { orderProcessingService } from '$lib/orders/order-processing.service'
  import { noStockReasonLabels, type LocalOrderState } from '$lib/orders/order-state'
  import ImageLightbox from '$lib/components/ImageLightbox.svelte'

  let { order, localState, onClose }: {
    order: Order
    localState: LocalOrderState
    onClose: () => void
  } = $props()

  let lightboxUrl = $state<string | null>(null)
  let lightboxAlt = $state('')

  const stateLabel = $derived(localState.state === 'with_stock' ? 'ดำเนินการแล้ว' : 'ไม่มีสินค้า')
  const stateStyle = $derived(
    localState.state === 'with_stock'
      ? 'bg-success-50 text-success-200 border-success-100'
      : 'bg-danger-50 text-danger-200 border-danger-100'
  )
  const reasonLabel = $derived(localState.reason ? noStockReasonLabels[localState.reason] : '')
  const processedTime = $derived(() => {
    try {
      return new Date(localState.processedAt).toLocaleString('th-TH', {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      })
    } catch { return localState.processedAt }
  })
</script>

<div
  class="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
  onclick={(e) => { if (e.target === e.currentTarget) onClose() }}
  onkeydown={(e) => { if (e.key === 'Escape') onClose() }}
  role="dialog"
  aria-modal="true"
  tabindex={-1}
>
  <div class="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto">

    <!-- Handle (mobile) -->
    <div class="flex justify-center pt-3 pb-1 sm:hidden">
      <div class="w-10 h-1 bg-grey-200 rounded-full"></div>
    </div>

    <!-- Header -->
    <div class="flex justify-between items-center px-4 py-3 border-b border-grey-100">
      <div class="flex items-center gap-2">
        <h2 class="text-grey-400 font-bold text-base">รายละเอียดคำสั่งซื้อ</h2>
        <span class="text-2xs px-2 py-1 rounded-full font-semibold border {stateStyle}">{stateLabel}</span>
      </div>
      <button class="min-h-11 min-w-11 rounded-lg text-lg text-slate-700 hover:bg-slate-100" onclick={onClose} aria-label="ปิด">✕</button>
    </div>

    <!-- Order info -->
    <div class="px-4 py-3 border-b border-grey-100">
      <div class="text-xs text-grey-300 mb-2">#{order.orderId} · {order.buyerName || '-'}</div>
      <div class="divide-y divide-slate-200">
        <OrderItems items={order.items} variantChanges={localState.variantChanges} />
      </div>
    </div>

    <!-- Processing result -->
    <div class="px-4 py-4 space-y-3">

      {#if reasonLabel}
        <div class="rounded-lg bg-red-50 px-3 py-2 text-red-900">
          <div class="text-sm font-semibold">สาเหตุ</div>
          <div class="font-semibold">{reasonLabel}</div>
        </div>
      {/if}

      {#if localState.imageUrls.length > 0}
        <div>
          <div class="mb-2 text-sm font-semibold text-slate-700">รูปหลักฐาน ({localState.imageUrls.length} รูป)</div>
          <div class="grid grid-cols-3 gap-2">
            {#each localState.imageUrls as url, i}
              <button
                class="w-full aspect-square rounded-lg overflow-hidden border border-grey-100 bg-grey-50"
                onclick={() => { lightboxUrl = orderProcessingService.imageUrl(url); lightboxAlt = `รูปแนบ ${i + 1}` }}
                aria-label="ดูรูปภาพ {i + 1}"
              >
                <img
                  src={orderProcessingService.imageUrl(url)}
                  alt="รูปแนบ {i + 1}"
                  class="w-full h-full object-cover"
                />
              </button>
            {/each}
          </div>
        </div>
      {/if}

      {#if localState.note}
        <div class="bg-grey-50 rounded-lg p-3">
          <div class="text-grey-200 text-xs mb-1">โน้ต</div>
          <div class="text-grey-400 text-sm whitespace-pre-wrap">{localState.note}</div>
        </div>
      {/if}

      <div class="text-grey-200 text-xs">
        ดำเนินการเมื่อ: {processedTime()}
      </div>

    </div>

  </div>
</div>

{#if lightboxUrl}
  <ImageLightbox src={lightboxUrl} alt={lightboxAlt} onClose={() => lightboxUrl = null} />
{/if}
