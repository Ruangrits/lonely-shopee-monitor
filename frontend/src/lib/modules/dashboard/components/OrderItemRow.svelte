<script lang="ts">
  import type { OrderItem } from '../data'

  let { item, replacement, emphasizeQuantity = false, onOpenImage }: {
    item: OrderItem
    replacement?: string
    emphasizeQuantity?: boolean
    onOpenImage?: (src: string, alt: string) => void
  } = $props()
  let failedImage = $state('')
  const originalVariant = $derived(
    item.variantOptions?.map(option => `${option.label} ${option.value}`).join(' · ') ||
      item.variant || 'ไม่มีตัวเลือก'
  )
  const variantValueStyle = $derived(
    emphasizeQuantity ? 'font-bold text-primary-500 sm:text-2xl' : 'font-semibold text-rose-800 sm:text-xl'
  )
</script>

<div class="order-item-row grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-x-3 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-x-4 {emphasizeQuantity ? 'gap-y-3.5 py-5' : 'gap-y-2.5 py-4'}">
  <div class="order-item-image self-center overflow-hidden rounded-xl border border-slate-200 bg-white sm:row-span-2">
    {#if item.imageUrl && failedImage !== item.imageUrl}
      {#snippet thumbnail()}
        <img
          src={item.imageUrl}
          alt={item.productName}
          class="block aspect-square w-full object-contain"
          loading="lazy"
          decoding="async"
          onerror={() => failedImage = item.imageUrl}
        />
      {/snippet}
      {#if onOpenImage}
        <button
          type="button"
          class="relative z-20 block w-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
          aria-label="ดูรูปใหญ่ {item.productName}"
          onclick={() => onOpenImage?.(item.imageUrl, item.productName)}
        >
          {@render thumbnail()}
        </button>
      {:else}
        {@render thumbnail()}
      {/if}
      {#if replacement}
        <span class="block bg-primary-500 px-1 py-1 text-center text-xs font-bold text-white">รูปเดิม</span>
      {/if}
    {:else}
      <div class="flex aspect-square w-full items-center justify-center bg-slate-50 px-1 text-center text-xs text-slate-600">ไม่มีรูปสินค้า</div>
    {/if}
  </div>

  <div class="order-item-copy contents">
    <p class="min-w-0 self-center text-[length:var(--order-item-title-size,0.9375rem)] [overflow-wrap:anywhere] sm:col-start-2 sm:row-start-1 sm:text-base {emphasizeQuantity ? 'leading-normal font-semibold text-slate-900' : 'leading-normal font-normal text-slate-600'}">
      {item.productName}
    </p>

    <div class="order-item-pick-details col-span-2 grid grid-cols-[minmax(0,1fr)_auto] overflow-hidden rounded-xl border border-slate-200 sm:col-span-1 sm:col-start-2 sm:row-start-2">
      <div class="order-item-variants order-item-variants-inline min-w-0 bg-slate-50 px-3 py-2.5 [overflow-wrap:anywhere] sm:px-4">
        <div class="order-item-option-heading mb-1 text-sm font-medium text-slate-600">ตัวเลือกสินค้า</div>
        {#if replacement}
          <span class="order-item-variant-change block text-sm text-red-800">เดิม <s>{originalVariant}</s></span>
          <span class="order-item-variant-change mt-1 block text-lg leading-snug font-bold text-red-800">เปลี่ยนเป็น {replacement}</span>
        {:else if item.variantOptions?.length}
          <div class="order-item-option-fields flex flex-wrap items-baseline gap-x-4 {emphasizeQuantity ? 'gap-y-2' : 'gap-y-1'}">
            {#each item.variantOptions as option}
              <span class="order-item-option-field inline-flex max-w-full flex-wrap items-baseline gap-x-1.5" class:basis-full={option.label === 'แบบ'}>
                <span class="order-item-option-label text-sm font-medium text-slate-600 sm:text-base">{option.label}</span>
                <span class="order-item-option-value min-w-0 text-lg leading-snug {variantValueStyle}">{option.value}</span>
              </span>
            {/each}
          </div>
        {:else}
          <span class="order-item-option-value block text-lg leading-snug {variantValueStyle}">{originalVariant}</span>
        {/if}
      </div>

      <div class="order-item-quantity min-w-24 max-w-36 border-l border-primary-100 bg-primary-50 px-2.5 py-2.5 text-center text-primary-500 sm:min-w-28 sm:max-w-44 sm:px-3.5">
        <div class="order-item-quantity-label mb-1 text-sm font-medium text-slate-700 {emphasizeQuantity ? 'sm:text-base' : ''}">จำนวนที่สั่ง</div>
        <div class="order-item-quantity-value flex flex-wrap items-baseline justify-center gap-x-1">
          <span class="leading-none font-extrabold tabular-nums {emphasizeQuantity ? 'text-3xl sm:text-4xl' : 'text-2xl sm:text-3xl'}">{item.quantity}</span>
          <span class="order-item-quantity-unit min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">{item.unit ?? 'ชิ้น'}</span>
        </div>
      </div>
    </div>
  </div>
</div>
