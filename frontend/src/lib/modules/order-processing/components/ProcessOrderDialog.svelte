<script lang="ts">
  import { tick } from 'svelte'
  import ImageLightbox from '$lib/components/ImageLightbox.svelte'
  import { quantityTotals, replacementFor, type Order, type VariantChange } from '$lib/modules/dashboard/data'
  import OrderItemRow from '$lib/modules/dashboard/components/OrderItemRow.svelte'
  import type { LocalOrderState, NoStockReason } from '../data'
  import { orderProcessingService } from '../order-processing.service'

  let { order, variantChanges = [], onClose, onProcessed }: {
    order: Order
    variantChanges?: VariantChange[]
    onClose: () => void
    onProcessed: (state: LocalOrderState) => void
  } = $props()

  type Step = 'choose' | 'with_stock' | 'no_stock'
  const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
  const maxImageBytes = 10 * 1024 * 1024

  let step = $state<Step>('choose')
  let noStockReason = $state<NoStockReason | ''>('')
  let pendingFiles = $state<File[]>([])
  let uploadedUrls = $state<string[] | undefined>()
  let saved = $state<LocalOrderState>()
  let submitting = $state(false)
  let errorMsg = $state('')
  let photoError = $state('')
  let enlargedPhoto = $state<{ src: string; alt: string } | null>(null)
  let scrollRegion: HTMLDivElement
  let formHeading: HTMLHeadingElement | undefined = $state()
  let statusButtons: HTMLDivElement | undefined = $state()

  const totals = $derived(quantityTotals(order.items))

  const uploadRequired = $derived(
    step === 'with_stock' || (step === 'no_stock' && noStockReason === 'different_variant')
  )

  const canPickPhotos = $derived(
    !submitting && pendingFiles.length === 0 && (step === 'with_stock' || noStockReason !== '')
  )

  async function chooseStatus(status: Exclude<Step, 'choose'>) {
    step = status
    await tick()
    formHeading?.focus({ preventScroll: true })
    formHeading?.scrollIntoView({ block: 'start' })
  }

  async function returnToStatus(status: Exclude<Step, 'choose'>) {
    step = 'choose'
    noStockReason = ''
    pendingFiles = []
    uploadedUrls = undefined
    errorMsg = ''
    photoError = ''
    await tick()
    statusButtons?.querySelector<HTMLButtonElement>(`[data-status="${status}"]`)?.focus()
  }

  function addFiles(e: Event) {
    const input = e.target as HTMLInputElement
    if (!input.files) return
    const files = Array.from(input.files)
    input.value = ''
    if (!canPickPhotos || !files.length) return
    const accepted = files.filter(file => imageTypes.includes(file.type) && file.size <= maxImageBytes)
    photoError = accepted.length < files.length
      ? 'บางรูปแนบไม่ได้ กรุณาใช้ JPG, PNG, WEBP หรือ GIF ขนาดไม่เกิน 10 MB ต่อรูป'
      : ''
    if (accepted.length) {
      pendingFiles = accepted
      void submit()
    }
  }

  function closeDialog() {
    if (!submitting) onClose()
  }

  async function submit() {
    if (submitting || step === 'choose' || (step === 'no_stock' && !noStockReason) ||
        (uploadRequired && !pendingFiles.length)) return
    submitting = true
    errorMsg = ''
    try {
      if (pendingFiles.length && !uploadedUrls) {
        const uploaded = await orderProcessingService.uploadImages(order.orderId, pendingFiles)
        uploadedUrls = uploaded.imageUrls
      }

      const payload = {
        state: step,
        reason: step === 'no_stock' && noStockReason ? noStockReason : undefined,
        imageUrls: uploadedUrls ?? [],
      }

      saved = await orderProcessingService.saveProcessing(order.orderId, payload)
      pendingFiles = []
      uploadedUrls = undefined
      onProcessed(saved)
    } catch {
      errorMsg = 'บันทึกไม่สำเร็จ กรุณาลองใหม่'
      return
    } finally {
      submitting = false
    }

    if (!saved?.imageUrls.length) {
      onClose()
      return
    }

    await tick()
    if (scrollRegion) scrollRegion.scrollTop = scrollRegion.scrollHeight
  }
</script>

<div
  class="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
  onclick={(e) => { if (e.target === e.currentTarget) closeDialog() }}
  onkeydown={(e) => { if (e.key === 'Escape') closeDialog() }}
  role="dialog"
  aria-modal="true"
  aria-labelledby="process-order-title"
  tabindex={-1}
>
  <div class="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white sm:max-h-[88dvh] sm:max-w-2xl sm:rounded-2xl">

    <header class="shrink-0 space-y-2.5 border-b border-slate-200 bg-white px-4 pt-3 pb-3 sm:px-6 sm:pt-4 [@media(max-height:480px)]:space-y-1.5 [@media(max-height:480px)]:py-2">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <h2 id="process-order-title" class="text-lg font-bold text-slate-950 sm:text-2xl">รายละเอียดคำสั่งซื้อ</h2>
          <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-sm text-slate-700 [overflow-wrap:anywhere]">
            <span class="font-semibold tabular-nums">#{order.orderId}</span>
            <span>ลูกค้า {order.buyerName || '—'}</span>
          </div>
        </div>
        <button class="min-h-11 min-w-11 shrink-0 rounded-lg text-lg text-slate-700 hover:bg-slate-100 disabled:opacity-50" onclick={closeDialog} disabled={submitting} aria-label="ปิด">✕</button>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-primary-500 px-3.5 py-2.5 text-white sm:px-5 [@media(max-height:480px)]:py-1.5">
        <div class="flex flex-wrap items-center gap-x-2">
          <span class="text-base font-semibold sm:text-lg">{order.items.length > 1 ? 'จำนวนรวมที่ต้องจัด' : 'จำนวนที่ต้องจัด'}</span>
          {#if order.items.length > 1}
            <span class="text-sm font-medium">{order.items.length} รายการ</span>
          {/if}
        </div>
        {#if totals.length === 1}
          <div class="flex items-baseline gap-1.5">
            <span class="text-3xl leading-none font-extrabold tabular-nums sm:text-4xl">{totals[0].quantity}</span>
            <span class="font-semibold">{totals[0].unit}</span>
          </div>
        {:else if totals.length > 1}
          <p class="font-semibold tabular-nums">{totals.map(({ quantity, unit }) => `${quantity} ${unit}`).join(' · ')}</p>
        {/if}
      </div>
    </header>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll region needs keyboard access even when the items contain no controls.) -->
    <div class="min-h-0 overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500" role="region" aria-label="รายการสินค้า" tabindex="0" bind:this={scrollRegion}>
      <div class="px-4 sm:px-6">
        <div class="divide-y divide-slate-200">
          {#each order.items as item, index}
            <OrderItemRow {item} replacement={replacementFor(order.items, index, variantChanges)} emphasizeQuantity />
          {/each}
        </div>
      </div>
      {#if step !== 'choose'}
        {@render statusForm()}
      {/if}
    </div>

    {#if step === 'choose'}
      <div class="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 [@media(max-height:480px)]:py-2 sm:[@media(max-height:480px)]:flex sm:[@media(max-height:480px)]:items-center sm:[@media(max-height:480px)]:gap-4" bind:this={statusButtons}>
        <h3 class="mb-2 text-base font-bold text-slate-900 sm:text-lg sm:[@media(max-height:480px)]:mb-0">เลือกสถานะสินค้า</h3>
        <div class="grid flex-1 grid-cols-2 gap-3">
          <button
            class="min-h-14 rounded-xl border-2 border-emerald-200 bg-emerald-50 px-2 text-lg font-bold text-emerald-900 transition-colors hover:bg-emerald-100 [@media(max-height:480px)]:min-h-11"
            data-status="with_stock"
            onclick={() => chooseStatus('with_stock')}
          >มีของ</button>
          <button
            class="min-h-14 rounded-xl border-2 border-red-200 bg-red-50 px-2 text-lg font-bold text-red-900 transition-colors hover:bg-red-100 [@media(max-height:480px)]:min-h-11"
            data-status="no_stock"
            onclick={() => chooseStatus('no_stock')}
          >ไม่มีของ</button>
        </div>
      </div>
    {:else}
      <div class="shrink-0 border-t border-slate-200 bg-white px-4 py-1.5 sm:px-6">
        {#if errorMsg}
          <p class="mb-2 text-sm text-red-800" role="alert">{errorMsg}</p>
        {/if}
        <div class="flex items-center justify-between gap-3">
          <p class="text-sm font-medium tabular-nums text-slate-700" role="status">
            {#if submitting}
              กำลังบันทึก{pendingFiles.length ? ` ${pendingFiles.length} รูป` : ''}…
            {:else if saved}
              บันทึกแล้ว {saved.imageUrls.length} รูป
            {:else if step === 'with_stock' || noStockReason === 'different_variant'}
              รอแนบรูปสินค้า
            {/if}
          </p>
          {#if !submitting && (errorMsg || saved || noStockReason === 'out_of_stock')}
            <button
              type="button"
              class="min-h-11 shrink-0 rounded-lg bg-[#008354] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 active:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              onclick={saved && !errorMsg ? closeDialog : submit}
            >
              {errorMsg ? 'ลองบันทึกอีกครั้ง' : saved ? 'เสร็จ' : 'บันทึกสถานะ'}
            </button>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</div>

{#if enlargedPhoto}
  <ImageLightbox src={enlargedPhoto.src} alt={enlargedPhoto.alt} onClose={() => enlargedPhoto = null} />
{/if}

{#snippet statusForm()}
  <section class="border-t border-slate-200 bg-slate-50 px-4 py-4 sm:px-6" aria-labelledby="order-status-form-title">
    <div class="mb-3 flex items-center gap-3">
      {#if !saved}
        <button
          type="button"
          class="min-h-11 shrink-0 rounded-lg px-2 text-sm font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50"
          onclick={() => returnToStatus(step === 'with_stock' ? 'with_stock' : 'no_stock')}
          disabled={submitting}
          aria-label="กลับ"
        >← กลับ</button>
      {/if}
      <h3 id="order-status-form-title" class="scroll-mt-4 text-base font-semibold text-slate-950" tabindex="-1" bind:this={formHeading}>
        {step === 'with_stock' ? 'มีของ — แนบรูปสินค้า' : 'ไม่มีของ — ระบุสาเหตุ'}
      </h3>
    </div>

    {#if step === 'no_stock'}
      <label for="order-no-stock-reason" class="mb-1.5 block text-sm font-medium text-slate-700">สาเหตุ</label>
      <select
        id="order-no-stock-reason"
        class="mb-4 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900"
        bind:value={noStockReason}
        disabled={submitting || !!saved || pendingFiles.length > 0}
      >
        <option value="">เลือกสาเหตุ</option>
        <option value="out_of_stock">สินค้าหมด</option>
        <option value="different_variant">มีสินค้า (สี/ไซซ์/ขนาด) อื่น แต่แบบเดียวกัน</option>
      </select>
    {/if}

    <p id="order-photo-requirement" class="mb-2 text-sm text-slate-700">
      {step === 'no_stock' && !noStockReason ? 'เลือกสาเหตุก่อนแนบรูป' : 'ระบบจะบันทึกรูปทันทีหลังถ่ายหรือเลือกไฟล์'}
    </p>
    <div class="grid grid-cols-2 gap-2 sm:gap-3">
      <label class="relative flex min-h-12 min-w-0 items-center justify-center gap-2 rounded-xl border border-primary-200 bg-primary-50 px-2 py-2 text-center text-sm font-semibold text-rose-800 hover:bg-primary-100 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-500">
        <input type="file" accept="image/*" capture="environment" class="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default" aria-label="ถ่ายรูป" aria-describedby="order-photo-requirement" disabled={!canPickPhotos} onchange={addFiles} />
        <span class="material-icons-outlined md-18 shrink-0" aria-hidden="true">photo_camera</span>
        ถ่ายรูป
      </label>
      <label class="relative flex min-h-12 min-w-0 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-2 py-2 text-center text-sm font-semibold text-slate-800 hover:bg-slate-100 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-500">
        <input type="file" accept={imageTypes.join(',')} multiple class="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default" aria-label="เลือกรูปจากเครื่อง" aria-describedby="order-photo-requirement" disabled={!canPickPhotos} onchange={addFiles} />
        <span class="material-icons-outlined md-18 shrink-0" aria-hidden="true">photo_library</span>
        เลือกรูปจากเครื่อง
      </label>
    </div>
    {#if photoError}
      <p class="mt-2 text-sm text-red-800" role="alert">{photoError}</p>
    {/if}

    {#if saved?.imageUrls.length}
      <ul class="mt-3 flex flex-wrap gap-2" aria-label="รูปที่แนบ">
        {#each saved.imageUrls as image, i (image)}
          {@const src = orderProcessingService.imageUrl(image)}
          {@const alt = `รูปที่แนบ ${i + 1}`}
          <li class="size-16 sm:size-20">
            <button
              type="button"
              class="block size-full cursor-zoom-in overflow-hidden rounded-lg border border-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500"
              aria-label="ดูรูปที่แนบ {i + 1}"
              onclick={() => enlargedPhoto = { src, alt }}
            >
              <img {src} {alt} class="size-full object-cover" decoding="async" />
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/snippet}
