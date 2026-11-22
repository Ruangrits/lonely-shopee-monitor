<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { replacementFor, type Order, type VariantChange } from '$lib/modules/dashboard/data'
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
  let photos = $state<{ file: File; preview: string }[]>([])
  let note = $state('')
  let submitting = $state(false)
  let errorMsg = $state('')
  let photoError = $state('')
  let formHeading: HTMLHeadingElement | undefined = $state()
  let statusButtons: HTMLDivElement | undefined = $state()

  const totalQuantity = $derived(order.items.reduce((total, item) => total + item.quantity, 0))

  onDestroy(clearPhotos)

  const uploadRequired = $derived(
    step === 'with_stock' || (step === 'no_stock' && noStockReason === 'different_variant')
  )

  const canSubmit = $derived(
    step !== 'choose' &&
    (step === 'no_stock' ? noStockReason !== '' : true) &&
    (!uploadRequired || photos.length > 0) &&
    !submitting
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
    clearPhotos()
    note = ''
    errorMsg = ''
    photoError = ''
    await tick()
    statusButtons?.querySelector<HTMLButtonElement>(`[data-status="${status}"]`)?.focus()
  }

  function addFiles(e: Event) {
    const input = e.target as HTMLInputElement
    if (!input.files) return
    const files = Array.from(input.files)
    const accepted = files.filter(file => imageTypes.includes(file.type) && file.size <= maxImageBytes)
    photoError = accepted.length < files.length
      ? 'บางรูปแนบไม่ได้ กรุณาใช้ JPG, PNG, WEBP หรือ GIF ขนาดไม่เกิน 10 MB ต่อรูป'
      : ''
    photos = [...photos, ...accepted.map(file => ({ file, preview: URL.createObjectURL(file) }))]
    input.value = ''
  }

  function removePhoto(preview: string) {
    URL.revokeObjectURL(preview)
    photos = photos.filter(photo => photo.preview !== preview)
  }

  function clearPhotos() {
    for (const { preview } of photos) URL.revokeObjectURL(preview)
    photos = []
  }

  function closeDialog() {
    if (!submitting) onClose()
  }

  async function submit() {
    if (!canSubmit) return
    submitting = true
    errorMsg = ''
    try {
      let imageUrls: string[] = []
      if (photos.length > 0) {
        const uploaded = await orderProcessingService.uploadImages(order.orderId, photos.map(({ file }) => file))
        imageUrls = uploaded.imageUrls
      }

      const payload = {
        state: (step === 'with_stock' ? 'with_stock' : 'no_stock') as LocalOrderState['state'],
        reason: step === 'no_stock' ? (noStockReason as NoStockReason) : undefined,
        imageUrls,
        note: note.trim() || undefined,
      }

      const result = await orderProcessingService.setOrderState(order.orderId, payload).promise
      if (result.isRight) {
        onProcessed(result.getRight())
      } else {
        errorMsg = 'บันทึกไม่สำเร็จ กรุณาลองใหม่'
      }
    } catch {
      errorMsg = 'เกิดข้อผิดพลาด กรุณาลองใหม่'
    }
    submitting = false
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
        <div class="flex items-baseline gap-1.5">
          <span class="text-3xl leading-none font-extrabold tabular-nums sm:text-4xl">{totalQuantity}</span>
          <span class="font-semibold">ชิ้น</span>
        </div>
      </div>
    </header>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll region needs keyboard access even when the items contain no controls.) -->
    <div class="min-h-0 overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500" role="region" aria-label="รายการสินค้า" tabindex="0">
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
      <div class="shrink-0 border-t border-slate-200 bg-white px-4 py-3 sm:px-6 [@media(max-height:480px)]:py-2">
        {#if errorMsg}
          <p class="mb-2 text-sm text-red-800" role="alert">{errorMsg}</p>
        {/if}
        <div class="flex items-center justify-between gap-3">
          <p class="text-sm font-medium tabular-nums text-slate-700" aria-live="polite">แนบแล้ว {photos.length} รูป</p>
          <button
            type="button"
            class="min-h-11 min-w-32 rounded-lg bg-primary-500 px-4 py-2 text-sm font-semibold text-white transition-[filter] enabled:hover:brightness-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
            disabled={!canSubmit}
            onclick={submit}
          >
            {submitting ? 'กำลังบันทึก...' : 'ยืนยัน'}
          </button>
        </div>
      </div>
    {/if}
  </div>
</div>

{#snippet statusForm()}
  <section class="border-t border-slate-200 bg-slate-50 px-4 py-4 sm:px-6" aria-labelledby="order-status-form-title">
    <div class="mb-3 flex items-center gap-3">
      <button
        type="button"
        class="min-h-11 shrink-0 rounded-lg px-2 text-sm font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50"
        onclick={() => returnToStatus(step === 'with_stock' ? 'with_stock' : 'no_stock')}
        disabled={submitting}
        aria-label="กลับ"
      >← กลับ</button>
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
        disabled={submitting}
      >
        <option value="">เลือกสาเหตุ</option>
        <option value="out_of_stock">สินค้าหมด</option>
        <option value="different_variant">มีสินค้า (สี/ไซซ์/ขนาด) อื่น แต่แบบเดียวกัน</option>
      </select>
    {/if}

    <p id="order-photo-requirement" class="mb-2 text-sm text-slate-700">
      {uploadRequired ? 'แนบรูปสินค้าอย่างน้อย 1 รูป' : 'แนบรูปประกอบได้ (ไม่บังคับ)'}
    </p>
    <div class="grid grid-cols-2 gap-2 sm:gap-3">
      <label class="relative flex min-h-12 min-w-0 items-center justify-center gap-2 rounded-xl border border-primary-200 bg-primary-50 px-2 py-2 text-center text-sm font-semibold text-rose-800 hover:bg-primary-100 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-500">
        <input type="file" accept="image/*" capture="environment" class="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default" aria-label="ถ่ายรูป" aria-describedby="order-photo-requirement" disabled={submitting} onchange={addFiles} />
        <span class="material-icons-outlined md-18 shrink-0" aria-hidden="true">photo_camera</span>
        ถ่ายรูป
      </label>
      <label class="relative flex min-h-12 min-w-0 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-2 py-2 text-center text-sm font-semibold text-slate-800 hover:bg-slate-100 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-500">
        <input type="file" accept={imageTypes.join(',')} multiple class="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default" aria-label="เลือกรูปจากเครื่อง" aria-describedby="order-photo-requirement" disabled={submitting} onchange={addFiles} />
        <span class="material-icons-outlined md-18 shrink-0" aria-hidden="true">photo_library</span>
        เลือกรูปจากเครื่อง
      </label>
    </div>
    {#if photoError}
      <p class="mt-2 text-sm text-red-800" role="alert">{photoError}</p>
    {/if}

    {#if photos.length > 0}
      <ul class="mt-3 flex flex-wrap gap-2" aria-label="รูปที่แนบ">
        {#each photos as { preview }, i (preview)}
          <li class="relative size-16 sm:size-20">
            <img src={preview} alt="รูปที่แนบ {i + 1}" class="size-full rounded-lg border border-slate-200 object-cover" decoding="async" />
            <button
              type="button"
              class="absolute top-0 right-0 flex size-11 items-start justify-end rounded-lg p-1 text-white focus-visible:outline-2 focus-visible:outline-primary-500 disabled:opacity-50"
              aria-label="ลบรูปที่ {i + 1}"
              onclick={() => removePhoto(preview)}
              disabled={submitting}
            ><span class="flex size-6 items-center justify-center rounded-full bg-slate-950/80 text-sm" aria-hidden="true">✕</span></button>
          </li>
        {/each}
      </ul>
    {/if}

    <div class="mt-4">
      <label for="order-note" class="mb-1.5 block text-sm font-medium text-slate-700">โน้ต (ไม่บังคับ)</label>
      <textarea
        id="order-note"
        class="w-full resize-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900"
        rows={2}
        placeholder="เพิ่มข้อความสำหรับออเดอร์นี้..."
        bind:value={note}
        disabled={submitting}
      ></textarea>
    </div>
  </section>
{/snippet}
