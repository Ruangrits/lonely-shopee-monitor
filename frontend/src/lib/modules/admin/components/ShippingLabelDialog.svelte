<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { formatVariant, platformNames, replacementFor, type Order } from '$lib/orders/order'
  import type { LocalOrderState } from '$lib/orders/order-state'
  import { orderProcessingService } from '$lib/orders/order-processing.service'
  import { labelJobStatus, labelPresentation, shippingLabelService, type LabelDocument, type LabelDraft, type LabelJob, type PackingLine, type PickupOption } from '../shipping-label.service'

  let { order, localState, draft, jobActive = false, failedJob, onClose, onChanged, onQueued }: {
    order: Order
    localState: LocalOrderState | null
    onClose: () => void
    onChanged: (hasPdf: boolean, lineDelivered: boolean, labelGenerated: boolean) => void
    draft?: LabelDraft
    jobActive?: boolean
    failedJob?: LabelJob
    onQueued: (job: LabelJob) => void
  } = $props()

  let dialog: HTMLDialogElement
  let label = $state<LabelDocument>()
  let lines = $state<PackingLine[]>([])
  let editedText = $state<string | null>(null)
  let photoKeys = $state<string[]>([])
  let shownPhotos = $state(new Set<string>())
  let previewOpen = $state(false)
  let previewArea: HTMLElement | undefined = $state()
  let checkingPreview = $state(false)
  let checkedPreview = $state<{ url: string; signature: string }>()
  let previewError = $state<{ message: string; signature: string; blocks: boolean }>()
  let previewRequest: AbortController | undefined
  let failedJobDismissed = $state(false)
  let legacyText = $state<string | null>(null)
  let options = $state<PickupOption[]>([])
  let date = $state('')
  let time = $state('')
  let loading = $state(true)
  let loadingTimes = $state(false)
  let pickupChecked = $state(false)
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
  const liveDocument = $derived(label?.liveDocument ?? (order.platform === 'shopee' && label?.carrier === 'express'))
  const photos = $derived((label?.photos ?? []).filter(photo => {
    const item = order.items[photo.index]
    return item?.productName === photo.productName && item.imageUrl === photo.url && item.variant === photo.variant &&
      !replacementFor(order.items, photo.index, localState?.variantChanges ?? [])
  }))
  const selectedPhotos = $derived(photos.filter(photo => photoKeys.includes(photo.key)))
  const missingPhotoKeys = $derived(photoKeys.filter(key => !photos.some(photo => photo.key === key)))
  const photoSignature = (keys: string[] = []) => [...keys].sort().join(',')
  const previewSignature = $derived(JSON.stringify([text, photoSignature(photoKeys)]))
  const showPickup = $derived(label && presentation?.requiresPickupSlot &&
    (liveDocument || (!label.arranged && !label.hasPdf)) && !label.blockReason)
  const needsPickup = $derived(showPickup && !label?.arranged)
  const times = $derived(options.find(option => option.date === date)?.times ?? [])
  const record = $derived(label?.record)
  const imageUrl = $derived((!liveDocument || (label?.arranged && record?.livePickupVerified && !record.confirmationPending)) &&
    record?.imageVersion && record.text === text &&
    photoSignature(record.photoKeys) === photoSignature(photoKeys)
    ? shippingLabelService.imageUrl(order, record.imageVersion) : '')
  const downloadUrl = $derived(imageUrl ? `${imageUrl}&download=1` : '')
  const previewBlocks = $derived(previewError?.signature === previewSignature && previewError.blocks)
  const canGenerate = $derived(!jobActive && !!label && !label.blockReason && !previewBlocks && !missingPhotoKeys.length && !!lines.length &&
    lines.every(line => !!line.name.trim()) && !!text.trim() && (!showPickup || pickupChecked) &&
    (!needsPickup || (date && times.includes(time))))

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
      photoKeys = saved?.photoKeys ?? []
      date = saved?.pickup?.date ?? ''
      time = saved?.pickup?.time ?? ''
      if (showPickup) void loadTimes()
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

  function changePhoto(key: string, enabled: boolean) {
    photoKeys = enabled ? [...photoKeys, key] : photoKeys.filter(selected => selected !== key)
    failedJobDismissed = true
  }

  function currentDraft(): LabelDraft {
    return {
      lines: lines.map(line => ({ ...line })), text,
      textMode: editedText !== null ? 'manual' : legacyText === null ? 'automatic' : undefined,
      photoKeys: [...photoKeys],
      pickup: needsPickup ? { date, time } : undefined,
    }
  }

  async function showPreview() {
    previewOpen = true
    await tick()
    previewArea?.scrollIntoView({ block: 'nearest' })
    if (!label?.hasPdf || liveDocument || checkingPreview || !text.trim() || missingPhotoKeys.length) return
    const signature = previewSignature
    if (checkedPreview?.signature === signature) return
    checkingPreview = true
    const controller = new AbortController()
    previewRequest = controller
    try {
      const image = await shippingLabelService.preview(order, currentDraft(), controller.signal)
      if (controller.signal.aborted || signature !== previewSignature) return
      if (checkedPreview) URL.revokeObjectURL(checkedPreview.url)
      checkedPreview = { url: URL.createObjectURL(image), signature }
      previewError = undefined
    } catch (cause) {
      if (!controller.signal.aborted) {
        const issue = cause instanceof Error && 'issue' in cause ? cause.issue : undefined
        previewError = { message: message(cause), signature, blocks: issue === 'packing-fit' }
      }
    } finally {
      checkingPreview = false
    }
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
    if (loadingTimes) return
    loadingTimes = true
    pickupChecked = false
    timeError = ''
    options = []
    try {
      const result = await shippingLabelService.pickupOptions(order)
      if (label) label.arranged = result.arranged
      pickupChecked = true
      if (result.arranged) return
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
      const queued = await shippingLabelService.enqueue(order, currentDraft(),
        label.arranged || (label.hasPdf && !liveDocument) ? 'read-label' : 'arrange', requestId ??= crypto.randomUUID())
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
      if (showPickup) void loadTimes()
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
    return () => {
      previewRequest?.abort()
      if (checkedPreview) URL.revokeObjectURL(checkedPreview.url)
    }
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
          {#if label.photos}
            <p class="text-xs text-slate-600">เปิดใส่รูปเฉพาะเมื่อรูปตรงกับสีหรือแบบที่สั่ง</p>
          {/if}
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
                {@const photo = photos.find(candidate => candidate.index === index)}
                <div class="space-y-2.5">
                  <div class="flex items-start gap-3">
                    {#if item.imageUrl}
                      <div class="w-12 shrink-0 overflow-hidden rounded-md border border-slate-200 bg-white">
                        <img src={item.imageUrl} alt="" class="block size-12 object-contain" loading="lazy"
                          onload={() => { if (photo) shownPhotos = new Set([...shownPhotos, photo.key]) }} />
                        {#if replacement}<p class="bg-slate-100 text-center text-xs text-slate-700">รูปเดิม</p>{/if}
                      </div>
                    {/if}
                    <p class="min-w-0 flex-1 self-center text-sm font-semibold leading-snug text-slate-950 [overflow-wrap:anywhere]">
                      {#if label.photos}<span class="mr-1 text-xs tabular-nums text-slate-600">#{index + 1}</span>{/if}{item.productName}
                    </p>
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
                  {#if photo}
                    <label class="flex min-h-11 w-fit items-center gap-2 text-sm font-semibold text-slate-800">
                      <input type="checkbox" role="switch" class="toggle toggle-sm text-primary-600"
                        aria-label={`ยืนยันรูปตรงตัวเลือกและใส่รูปของรายการ ${index + 1}`}
                        checked={photoKeys.includes(photo.key)}
                        disabled={!photoKeys.includes(photo.key) && !shownPhotos.has(photo.key)}
                        onchange={(event) => changePhoto(photo.key, event.currentTarget.checked)} />
                      ใส่รูป
                      {#if !shownPhotos.has(photo.key)}<span class="text-xs font-normal text-slate-600">รูปยังไม่พร้อมตรวจ</span>{/if}
                    </label>
                  {:else if label.photos}
                    <p class="text-xs text-slate-600">ไม่มีรูปที่ยืนยันได้</p>
                  {/if}
                </div>
              {/if}
              <label class="grid gap-1 text-sm font-medium">
                ชื่อสำหรับคนแพ็ค
                <textarea class="field py-2" bind:value={line.name} required maxlength={200} rows={2}></textarea>
              </label>
              {#if item?.productId}
                <button type="button" class="min-h-9 text-sm font-semibold text-primary-600 hover:underline disabled:opacity-60" disabled={savingName !== null || !line.name.trim()} onclick={() => remember(index)}>
                  {savingName === index ? 'กำลังจำชื่อ…' : 'จำชื่อนี้'}
                </button>
              {/if}
              <label class="grid gap-1 text-sm font-medium">
                ตัวเลือกและจำนวน
                <textarea class="field py-2" bind:value={line.options} maxlength={300} rows={2}></textarea>
              </label>
            </section>
          {/each}
        </fieldset>

        <div class="min-w-0 space-y-4">
          <div>
            <label for="shipping-label-text" class="font-semibold">ข้อความบนใบปะหน้า</label>
            <textarea id="shipping-label-text" class="field mt-2 min-h-42 py-2" rows={7} value={text} maxlength={4000}
              disabled={generating} oninput={(event) => editedText = event.currentTarget.value}></textarea>
            <p class="mt-1 text-xs text-slate-600">ใบปะหน้าจะใช้ข้อความในช่องนี้ตามที่จัดไว้</p>
            {#if editedText !== null || (legacyText !== null && legacyText !== suggestedText)}
              <button type="button" class="min-h-10 text-sm font-semibold text-primary-600 hover:underline" disabled={generating}
                onclick={useItemText}>แทนด้วยข้อความจากรายการสินค้า</button>
            {/if}
          </div>

          {#if failedJob?.issue && !failedJobDismissed}
            {@const failedKey = failedJob.photoKey}
            <div class="rounded-lg bg-amber-50 p-3 text-sm text-amber-950" role="status">
              <p class="font-semibold">{labelJobStatus(failedJob)}</p>
              <p>{failedJob.error}</p>
              {#if failedKey && photoKeys.includes(failedKey)}
                <button type="button" class="min-h-11 font-semibold underline underline-offset-2"
                  onclick={() => changePhoto(failedKey, false)}>ปิดรูปนี้</button>
              {/if}
            </div>
          {/if}
          {#if missingPhotoKeys.length}
            <div class="rounded-lg bg-amber-50 p-3 text-sm text-amber-950" role="status">
              <p>รูปที่เคยเลือกไว้ใช้ไม่ได้กับรายการปัจจุบัน</p>
              <button type="button" class="min-h-11 font-semibold underline underline-offset-2"
                onclick={() => photoKeys = selectedPhotos.map(photo => photo.key)}>เอารูปที่ใช้ไม่ได้ออก</button>
            </div>
          {/if}

          <section id="packing-layout-preview" bind:this={previewArea}
            class="rounded-lg border border-slate-200 bg-slate-50 p-3 {previewOpen ? '' : 'hidden lg:block'}" aria-label="ตัวอย่างการจัดวาง">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <h3 class="text-sm font-semibold">{checkedPreview?.signature === previewSignature ? 'ตัวอย่างจากใบต้นฉบับ' : 'ตัวอย่างการจัดวาง'}</h3>
              {#if label.hasPdf && !liveDocument}
                <button type="button" class="min-h-11 text-sm font-semibold text-primary-600 hover:underline"
                  disabled={checkingPreview || !text.trim() || missingPhotoKeys.length > 0} onclick={showPreview}>
                  {checkingPreview ? 'กำลังตรวจขนาด…' : 'ตรวจจากใบต้นฉบับ'}
                </button>
              {/if}
            </div>
            {#if checkedPreview?.signature === previewSignature}
              <img src={checkedPreview.url} alt="ตัวอย่างใบปะหน้าตามข้อความและรูปที่เลือก" class="mx-auto max-h-96 object-contain" />
            {:else}
              <p class="my-2 text-xs text-slate-600">ระบบตรวจพื้นที่จริงจากใบ Shopee ก่อนสร้างรูปส่ง LINE</p>
              <div class="grid max-h-64 items-end gap-2 overflow-auto rounded border border-slate-200 bg-white p-2
                {selectedPhotos.length ? 'grid-cols-[16%_minmax(0,1fr)_16%]' : 'grid-cols-1'}">
                {#if selectedPhotos.length}
                  <div class="grid gap-2">
                    {#each selectedPhotos as photo (photo.key)}
                      <figure>
                        <img src={photo.url} alt="" class="mx-auto aspect-square w-full max-w-12 object-contain" />
                        <figcaption class="text-center text-[0.625rem] text-slate-700 [overflow-wrap:anywhere]">#{photo.index + 1} · {photo.variant}</figcaption>
                      </figure>
                    {/each}
                  </div>
                {/if}
                <p class="text-center text-xs font-medium whitespace-pre-wrap text-slate-800 [overflow-wrap:anywhere]">{text}</p>
              </div>
            {/if}
            {#if previewError?.signature === previewSignature}
              <p class="mt-2 text-sm text-red-800" role="alert">{previewError.message}</p>
            {/if}
          </section>

          {#if showPickup}
            <fieldset class="space-y-2 border-t border-slate-200 pt-3" disabled={generating || loadingTimes}>
              <legend class="font-semibold">นัดรับสินค้า</legend>
              {#if loadingTimes}<p class="text-sm text-slate-700" role="status">กำลังโหลดช่วงเวลาจาก {marketplace}…</p>{/if}
              {#if timeError}<p class="text-sm text-red-800" role="alert">{timeError}</p>{/if}
              {#if pickupChecked && label.arranged}
                <p class="text-sm text-slate-700" role="status">Shopee ยืนยันนัดรับแล้ว หากต้องเปลี่ยนวันหรือเวลา ให้เปิดออเดอร์ใน Seller Centre</p>
              {/if}
              {#if needsPickup}
                <div class="grid gap-1 text-sm font-medium">
                  <label for="shopee-pickup-date">วันเข้ารับสินค้า</label>
                  <select id="shopee-pickup-date" class="field" bind:value={date} disabled={!options.length} onchange={() => time = ''}>
                    <option value="">เลือกวัน</option>
                    {#each options as option (option.date)}<option value={option.date}>{option.date}</option>{/each}
                  </select>
                </div>
                <div class="grid gap-1 text-sm font-medium">
                  <label for="shopee-pickup-time">ช่วงเวลา</label>
                  <select id="shopee-pickup-time" class="field" bind:value={time} disabled={!date || !times.length}>
                    <option value="">เลือกช่วงเวลา</option>
                    {#each times as value (value)}<option {value}>{value}</option>{/each}
                  </select>
                </div>
              {/if}
              <button type="button" class="min-h-10 text-sm font-semibold text-primary-600 hover:underline" onclick={loadTimes}>โหลดช่วงเวลาล่าสุด</button>
            </fieldset>
          {/if}

          {#if liveDocument}
            <p class="text-xs text-slate-600">
              ระบบจะดึงใบ Express จาก Shopee ทุกครั้งที่สร้างใหม่
              <a href="https://seller.shopee.co.th/portal/sale/order?type=toship&source=all" target="_blank" rel="noreferrer"
                class="inline-flex min-h-11 items-center font-semibold text-primary-600 underline underline-offset-2">เปิด Shopee Seller Centre</a>
            </p>
          {/if}

          {#if imageUrl}
            <figure class="rounded-lg border border-slate-200 bg-slate-100 px-3 py-2">
              <figcaption class="pb-2 text-sm font-semibold">{liveDocument ? 'ใบที่สร้างครั้งล่าสุด' : 'ตัวอย่างก่อนพิมพ์'}</figcaption>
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
        <button type="button" class="action col-span-2 lg:hidden" aria-controls="packing-layout-preview" aria-expanded={previewOpen}
          disabled={checkingPreview} onclick={showPreview}>ดูตัวอย่าง</button>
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
            : failedJob?.issue === 'packing-photo' && !failedJobDismissed ? 'ลองสร้างใบปะหน้าอีกครั้ง'
            : liveDocument && label.arranged ? 'ดึงใบล่าสุดจาก Shopee'
            : liveDocument ? presentation?.arrangeActionLabel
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
