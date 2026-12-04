<script lang="ts">
  import { onMount } from 'svelte'
  import { formatVariant, platformNames, replacementFor, type Order } from '$lib/orders/order'
  import type { LocalOrderState } from '$lib/orders/order-state'
  import { orderProcessingService } from '$lib/orders/order-processing.service'
  import { labelPresentation, shippingLabelService, type LabelDocument, type LabelDraft, type LabelJob, type PackingLine, type PickupOption } from '../shipping-label.service'

  let { order, localState, draft, jobActive = false, onClose, onChanged, onQueued }: {
    order: Order
    localState: LocalOrderState | null
    onClose: () => void
    onChanged: (hasPdf: boolean, lineDelivered: boolean, labelGenerated: boolean) => void
    draft?: LabelDraft
    jobActive?: boolean
    onQueued: (job: LabelJob) => void
  } = $props()

  let dialog: HTMLDialogElement
  let label = $state<LabelDocument>()
  let lines = $state<PackingLine[]>([])
  let editedText = $state<string | null>(null)
  let legacyText = $state<string | null>(null)
  let options = $state<PickupOption[]>([])
  let date = $state('')
  let time = $state('')
  let loading = $state(true)
  let loadingTimes = $state(false)
  let generating = $state(false)
  let checkingLabel = $state(false)
  let printing = $state(false)
  let shareableImage = $state<{ url: string; file: File }>()
  let preparingShare = $state(false)
  let sharingImage = $state(false)
  let savingName = $state<number | null>(null)
  let error = $state('')
  let generationError = $state('')
  let timeError = $state('')
  let feedback = $state('')
  let requestId: string | undefined
  const presentation = $derived(label && labelPresentation(label, order.platform))
  const marketplace = $derived(order.platform ? platformNames[order.platform] : platformNames.shopee)
  const suggestedText = $derived([
    ...(presentation?.packingTextPrefix ?? []),
    ...lines.flatMap(line => [line.name.trim(), line.options.trim()].filter(Boolean)),
  ].join('\n'))
  const text = $derived(editedText ?? legacyText ?? suggestedText)
  const needsPickup = $derived(label && presentation?.requiresPickupSlot && !label.arranged && !label.hasPdf && !label.blockReason)
  const times = $derived(options.find(option => option.date === date)?.times ?? [])
  const record = $derived(label?.record)
  const imageUrl = $derived(record?.imageVersion && record.text === text.trim()
    ? shippingLabelService.imageUrl(order, record.imageVersion) : '')
  const downloadUrl = $derived(imageUrl ? `${imageUrl}&download=1` : '')
  const canGenerate = $derived(!jobActive && !!label && !label.blockReason && !!lines.length &&
    lines.every(line => !!line.name.trim()) && !!text.trim() && (!needsPickup || (date && times.includes(time))))

  $effect(() => {
    const url = imageUrl
    const fileName = `${order.orderId}.png`
    shareableImage = undefined
    preparingShare = false
    if (!url || !matchMedia('(pointer: coarse)').matches || !navigator.share || !navigator.canShare) return

    const controller = new AbortController()
    preparingShare = true
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal })
        if (!response.ok) return
        const file = new File([await response.blob()], fileName, { type: 'image/png' })
        if (!controller.signal.aborted && navigator.canShare({ files: [file] })) shareableImage = { url, file }
      } catch {
        // The download link remains available when the file cannot be shared.
      } finally {
        if (!controller.signal.aborted) preparingShare = false
      }
    })()
    return () => controller.abort()
  })

  async function shareImage() {
    if (!shareableImage || shareableImage.url !== imageUrl || sharingImage) return
    sharingImage = true
    try {
      await navigator.share({ files: [shareableImage.file] })
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) shareableImage = undefined
    } finally {
      sharingImage = false
    }
  }

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : 'เกิดข้อผิดพลาด กรุณาลองใหม่'
  }

  async function load() {
    loading = true
    error = ''
    try {
      label = await shippingLabelService.get(order)
      const rememberedNames = label.rememberedNames
      const saved = draft ?? label.record
      lines = saved?.lines.map(line => ({ ...line })) ?? order.items.map((item, index) => {
        const variant = replacementFor(order.items, index, localState?.variantChanges ?? []) ?? item.variant
        const rememberedName = item.productId && Object.hasOwn(rememberedNames, item.productId)
          ? rememberedNames[item.productId] : undefined
        return {
          name: (rememberedName || item.productName).slice(0, 200),
          options: packingOptions(variant, item.quantity, item.unit),
        }
      })
      editedText = saved?.textMode === 'manual' ? saved.text : null
      legacyText = saved && !saved.textMode ? saved.text : null
      date = saved?.pickup?.date ?? ''
      time = saved?.pickup?.time ?? ''
      if (needsPickup) void loadTimes()
    } catch (cause) {
      error = message(cause)
    } finally {
      loading = false
    }
  }

  function useItemText() {
    editedText = null
    legacyText = null
  }

  function packingOptions(variant: string, quantity: number, unit = 'ชิ้น') {
    const choices = variant.split(/[,，]/u).map(value => value.trim()).filter(Boolean)
    const last = choices.at(-1)
    if (last && choices.length > 1 && /^(?:\d{1,3}|[2-9]?X[SL]|S|M|L)$/i.test(last)) {
      choices[choices.length - 1] = `${last}/${quantity}`
    } else {
      choices.push(`จำนวน ${quantity} ${unit}`)
    }
    return choices.join('\n')
  }

  async function loadTimes() {
    loadingTimes = true
    timeError = ''
    options = []
    try {
      const result = await shippingLabelService.pickupOptions(order)
      if (result.arranged && label) {
        label.arranged = true
        return
      }
      options = result.options.filter(option => option.times.length)
      if (!options.some(option => option.date === date)) date = ''
      if (!options.find(option => option.date === date)?.times.includes(time)) time = ''
      if (!options.length) timeError = `${marketplace} ยังไม่มีช่วงเวลาที่เปิดให้จอง`
    } catch (cause) {
      timeError = message(cause)
    } finally {
      loadingTimes = false
    }
  }

  async function remember(index: number) {
    savingName = index
    error = ''
    feedback = ''
    try {
      await shippingLabelService.remember(order, index, lines[index].name)
      feedback = 'บันทึกชื่อสำหรับออเดอร์ครั้งถัดไปแล้ว'
    } catch (cause) {
      error = message(cause)
    } finally {
      savingName = null
    }
  }

  async function generate(event: SubmitEvent) {
    event.preventDefault()
    if (!canGenerate || generating || checkingLabel || !label) return
    generating = true
    error = ''
    generationError = ''
    feedback = ''
    try {
      const queued = await shippingLabelService.enqueue(order, {
        lines: lines.map(line => ({ ...line })), text,
        textMode: editedText !== null ? 'manual' : legacyText === null ? 'automatic' : undefined,
        pickup: needsPickup ? { date, time } : undefined,
      }, label.hasPdf || label.arranged ? 'read-label' : 'arrange', requestId ??= crypto.randomUUID())
      onQueued(queued)
      dialog.close()
    } catch (cause) {
      generationError = message(cause)
      await refreshLabelStatus()
    } finally {
      generating = false
    }
  }

  async function refreshLabelStatus() {
    if (checkingLabel) return
    checkingLabel = true
    try {
      const updated = await shippingLabelService.get(order).catch(() => undefined)
      if (updated) label = updated
      if (updated && imageUrl) generationError = ''
      if (needsPickup) void loadTimes()
      if (label?.record) {
        onChanged(label.hasPdf, label.record.lineDelivered === true || label.record.lineDelivery === 'accepted',
          !!(label.record.firstCreatedAt || label.record.imageVersion))
      }
    } finally {
      checkingLabel = false
    }
  }

  async function print() {
    if (!imageUrl || !record?.widthMm || !record.heightMm || printing) return
    printing = true
    error = ''
    const frame = document.createElement('iframe')
    frame.title = 'พิมพ์ใบปะหน้าพัสดุ'
    Object.assign(frame.style, { position: 'fixed', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' })
    let source = ''
    const cleanUp = () => {
      frame.remove()
      if (source) URL.revokeObjectURL(source)
      printing = false
    }
    try {
      const response = await fetch(imageUrl)
      if (!response.ok) throw new Error('เปิดรูปสำหรับพิมพ์ไม่สำเร็จ')
      source = URL.createObjectURL(await response.blob())
      document.body.append(frame)
      const target = frame.contentDocument
      const view = frame.contentWindow
      if (!target || !view) throw new Error('เปิดหน้าพิมพ์ไม่สำเร็จ')
      const style = target.createElement('style')
      style.textContent = `@page { size: ${record.widthMm}mm ${record.heightMm}mm; margin: 0; }
        html, body { margin: 0; padding: 0; }
        img { display: block; width: ${record.widthMm}mm; height: ${record.heightMm}mm; }`
      target.head.append(style)
      const image = target.createElement('img')
      image.alt = 'ใบปะหน้าพัสดุ'
      image.src = source
      target.body.append(image)
      await image.decode()
      view.addEventListener('afterprint', cleanUp, { once: true })
      view.print()
    } catch (cause) {
      cleanUp()
      error = message(cause)
    }
  }

  onMount(() => {
    dialog.showModal()
    void load()
  })
</script>

<dialog
  bind:this={dialog}
  class="m-auto max-h-[min(90dvh,58rem)] w-[calc(100%_-_1rem)] max-w-4xl flex-col overflow-hidden rounded-2xl bg-white text-slate-950 open:flex backdrop:bg-slate-950/45"
  aria-labelledby="shipping-label-title"
  onclose={onClose}
  oncancel={(event) => { if (generating) event.preventDefault() }}
>
  <header class="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
    <div>
      <h2 id="shipping-label-title" class="text-lg font-bold">ใบปะหน้าพัสดุ</h2>
      <p class="mt-1 break-all text-sm text-slate-700">{order.orderId}{label ? ` · ${presentation?.carrierName ?? label.carrier}` : ''}</p>
    </div>
    <button type="button" class="min-h-11 px-3 text-sm text-slate-700 hover:bg-slate-100" disabled={generating} onclick={() => dialog.close()}>ปิด</button>
  </header>

  {#if loading}
    <p class="px-4 py-8 text-sm text-slate-700 sm:px-6" role="status">กำลังโหลดข้อมูลใบปะหน้า…</p>
  {:else if !label}
    <div class="space-y-3 p-4 sm:p-6">
      <p class="text-sm text-red-800" role="alert">{error}</p>
      <button type="button" class="min-h-11 rounded-lg border border-slate-300 px-4 text-sm" onclick={load}>โหลดใหม่</button>
    </div>
  {:else}
    <form class="flex min-h-0 flex-col" onsubmit={generate}>
      <div class="grid min-h-0 gap-5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 lg:grid-cols-2">
        <fieldset class="min-w-0 space-y-4 disabled:opacity-75" disabled={generating}>
          <legend class="mb-2 font-semibold">รายการสินค้า</legend>
          {#if localState?.imageUrls.length}
            <details open class="rounded-lg border border-slate-200 p-3">
              <summary class="cursor-pointer text-sm font-semibold">รูปจากหน้าร้าน ({localState.imageUrls.length})</summary>
              <div class="mt-3 flex flex-wrap gap-2">
                {#each localState.imageUrls as url}
                  <a href={orderProcessingService.imageUrl(url)} target="_blank" rel="noreferrer" aria-label="เปิดรูปจากหน้าร้าน">
                    <img class="size-20 rounded-md object-cover" src={orderProcessingService.imageUrl(url)} alt="รูปจากหน้าร้าน" loading="lazy" />
                  </a>
                {/each}
              </div>
            </details>
          {/if}
          {#each lines as line, index}
            {@const item = order.items[index]}
            <section class="space-y-2 border-b border-slate-200 pb-4 last:border-b-0">
              {#if item}
                {@const replacement = replacementFor(order.items, index, localState?.variantChanges ?? [])}
                {@const originalVariant = formatVariant(item)}
                <div class="space-y-2.5">
                  <div class="flex items-start gap-3">
                    {#if item.imageUrl}
                      <div class="w-12 shrink-0 overflow-hidden rounded-md border border-slate-200 bg-white">
                        <img src={item.imageUrl} alt="" class="block size-12 object-contain" loading="lazy" />
                        {#if replacement}<p class="bg-slate-100 text-center text-xs text-slate-700">รูปเดิม</p>{/if}
                      </div>
                    {/if}
                    <p class="min-w-0 self-center text-sm font-semibold leading-snug text-slate-950 [overflow-wrap:anywhere]">{item.productName}</p>
                  </div>
                  <dl class="grid grid-cols-[minmax(0,1fr)_auto] overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                    <div class="min-w-0 px-3 py-2 [overflow-wrap:anywhere]">
                      <dt class="text-xs font-medium text-slate-600">ตัวเลือกสินค้า</dt>
                      <dd class="mt-0.5 text-sm">
                        {#if replacement}
                          <span class="block text-xs text-slate-600">เดิม <s>{originalVariant}</s></span>
                          <span class="mt-0.5 block font-semibold text-red-800">เปลี่ยนเป็น {replacement}</span>
                        {:else}
                          <span class="font-medium text-slate-950">{originalVariant}</span>
                        {/if}
                      </dd>
                    </div>
                    <div class="max-w-28 border-l border-slate-200 px-3 py-2 text-center [overflow-wrap:anywhere]">
                      <dt class="text-xs font-medium text-slate-600">จำนวนที่สั่ง</dt>
                      <dd class="mt-0.5 text-sm font-semibold tabular-nums text-slate-950">{item.quantity} {item.unit ?? 'ชิ้น'}</dd>
                    </div>
                  </dl>
                </div>
              {/if}
              <label class="grid gap-1 text-sm font-medium">
                ชื่อสำหรับคนแพ็ค
                <textarea class="field py-2" bind:value={line.name} required maxlength={200} rows={2}
                  oninput={useItemText}></textarea>
              </label>
              {#if item?.productId}
                <button type="button" class="min-h-9 text-sm font-semibold text-primary-600 hover:underline disabled:opacity-60" disabled={savingName !== null || !line.name.trim()} onclick={() => remember(index)}>
                  {savingName === index ? 'กำลังจำชื่อ…' : 'จำชื่อนี้'}
                </button>
              {/if}
              <label class="grid gap-1 text-sm font-medium">
                ตัวเลือกและจำนวน
                <textarea class="field py-2" bind:value={line.options} maxlength={300} rows={2}
                  oninput={useItemText}></textarea>
              </label>
            </section>
          {/each}
        </fieldset>

        <div class="min-w-0 space-y-4">
          <div>
            <label for="shipping-label-text" class="font-semibold">ข้อความบนใบปะหน้า</label>
            <textarea id="shipping-label-text" class="field mt-2 min-h-42 py-2" rows={7} value={text} maxlength={4000}
              disabled={generating} oninput={(event) => editedText = event.currentTarget.value}></textarea>
            {#if editedText !== null}
              <p class="mt-1 text-xs text-slate-600">กำลังใช้ข้อความที่จัดเอง การแก้ช่องรายสินค้าจะกลับไปใช้ข้อความจากรายการสินค้า</p>
            {/if}
            {#if editedText !== null || (legacyText !== null && legacyText !== suggestedText)}
              <button type="button" class="min-h-10 text-sm font-semibold text-primary-600 hover:underline" disabled={generating}
                onclick={useItemText}>สร้างข้อความใหม่จากรายการสินค้า</button>
            {/if}
          </div>

          {#if needsPickup}
            <fieldset class="space-y-2 border-t border-slate-200 pt-3" disabled={generating || loadingTimes}>
              <legend class="font-semibold">นัดรับสินค้า</legend>
              {#if loadingTimes}<p class="text-sm text-slate-700" role="status">กำลังโหลดช่วงเวลาจาก {marketplace}…</p>{/if}
              {#if timeError}<p class="text-sm text-red-800" role="alert">{timeError}</p>{/if}
              {#if options.length}
                <label class="grid gap-1 text-sm font-medium">
                  วันเข้ารับสินค้า
                  <select class="field" bind:value={date} onchange={() => time = ''}>
                    <option value="">เลือกวัน</option>
                    {#each options as option (option.date)}<option value={option.date}>{option.date}</option>{/each}
                  </select>
                </label>
                <label class="grid gap-1 text-sm font-medium">
                  ช่วงเวลา
                  <select class="field" bind:value={time} disabled={!date}>
                    <option value="">เลือกช่วงเวลา</option>
                    {#each times as value (value)}<option {value}>{value}</option>{/each}
                  </select>
                </label>
              {/if}
              <button type="button" class="min-h-10 text-sm font-semibold text-primary-600 hover:underline" onclick={loadTimes}>โหลดช่วงเวลาล่าสุด</button>
            </fieldset>
          {/if}

          {#if imageUrl}
            <figure class="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2">
              <figcaption class="pb-2 text-sm font-semibold">ตัวอย่างก่อนพิมพ์</figcaption>
              <a href={imageUrl} target="_blank" rel="noreferrer" aria-label="เปิดภาพใบปะหน้าขนาดจริง">
                <img src={imageUrl} alt="ตัวอย่างใบปะหน้าพัสดุ" class="mx-auto max-h-96 object-contain" />
              </a>
              {#if shareableImage?.url === imageUrl}
                <a href={downloadUrl} download={`${order.orderId}.png`}
                  class="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-slate-700 underline underline-offset-2">ดาวน์โหลดไฟล์</a>
              {/if}
            </figure>
            {#if record?.lineDelivery === 'accepted'}
              <p class="text-sm font-medium text-emerald-800" role="status">LINE รับใบปะหน้าแล้ว</p>
            {:else if record?.lineDelivery === 'failed'}
              <p class="text-sm text-red-800" role="alert">สร้างใบปะหน้าแล้ว แต่ส่งเข้า LINE ไม่สำเร็จ</p>
            {/if}
          {:else if record?.imageVersion && !generating}
            <p class="text-sm text-slate-600" role="status">กดสร้างรูปใหม่เพื่ออัปเดตภาพให้ตรงกับข้อความล่าสุด</p>
          {/if}

          {#if label.blockReason}<p class="rounded-lg bg-amber-50 p-3 text-sm text-amber-950" role="status">{label.blockReason}</p>{/if}
          {#if error}<p class="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>{/if}
          {#if generationError}
            <div class="rounded-lg bg-red-50 px-3 pt-3 text-sm text-red-800">
              <p role="alert">{generationError}</p>
              <button type="button" class="min-h-10 font-semibold hover:underline disabled:opacity-60"
                disabled={generating || checkingLabel} onclick={refreshLabelStatus}>
                {checkingLabel ? 'กำลังตรวจสถานะ…' : 'ตรวจสถานะใบปะหน้า'}
              </button>
            </div>
          {/if}
          {#if feedback}<p class="text-sm text-emerald-800" role="status">{feedback}</p>{/if}
        </div>
      </div>
      <footer class="grid shrink-0 grid-cols-2 gap-2 border-t border-slate-200 bg-white px-4 py-3 sm:flex sm:flex-wrap sm:justify-end sm:px-6">
        {#if imageUrl}
          {#if preparingShare || shareableImage?.url === imageUrl}
            <button type="button" class="action" disabled={preparingShare || sharingImage}
              onclick={shareImage}>{preparingShare ? 'กำลังเตรียมรูป…' : 'บันทึกรูป'}</button>
          {:else}
            <a href={downloadUrl} download={`${order.orderId}.png`} class="action inline-flex items-center justify-center text-center">ดาวน์โหลดรูป</a>
          {/if}
          <button type="button" class="action" disabled={printing} onclick={print}>{printing ? 'กำลังเปิดหน้าพิมพ์…' : 'พิมพ์'}</button>
        {/if}
        <button class="action col-span-2 bg-primary-500 text-white hover:bg-primary-600" disabled={!canGenerate || generating || checkingLabel || loadingTimes}>
          {generating ? 'กำลังเพิ่มเข้าคิว…'
            : jobActive ? 'อยู่ในคิวทำใบปะหน้าแล้ว'
            : label.hasPdf ? 'สร้างรูปใหม่พร้อมส่งไลน์'
            : label.arranged ? `รับใบจาก ${marketplace} และสร้างรูป`
            : presentation?.arrangeActionLabel}
        </button>
      </footer>
    </form>
  {/if}
</dialog>

<style>
  .field {
    width: 100%;
    min-height: 2.75rem;
    border: 1px solid #94a3b8;
    border-radius: 0.5rem;
    padding-inline: 0.75rem;
    background: white;
    color: #0f172a;
    font-size: 1rem;
  }
  .action {
    min-height: 2.75rem;
    padding-inline: 0.875rem;
    border: 1px solid #cbd5e1;
    border-radius: 0.5rem;
    font-size: 0.875rem;
    font-weight: 600;
  }
  .action:disabled { opacity: 0.55; }
</style>
