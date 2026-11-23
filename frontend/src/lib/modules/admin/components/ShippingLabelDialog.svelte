<script lang="ts">
  import { onMount } from 'svelte'
  import { replacementFor, type Order } from '$lib/modules/dashboard/data'
  import type { LocalOrderState } from '$lib/modules/order-processing/data'
  import { orderProcessingService } from '$lib/modules/order-processing/order-processing.service'
  import { shippingLabelService, type LabelDocument, type PackingLine, type PickupOption } from '../shipping-label.service'

  let { order, localState, onClose, onChanged }: {
    order: Order
    localState: LocalOrderState | null
    onClose: () => void
    onChanged: (hasPdf: boolean) => void
  } = $props()

  let dialog: HTMLDialogElement
  let label = $state<LabelDocument>()
  let lines = $state<PackingLine[]>([])
  let editedText = $state<string | null>(null)
  let options = $state<PickupOption[]>([])
  let date = $state('')
  let time = $state('')
  let loading = $state(true)
  let loadingTimes = $state(false)
  let generating = $state(false)
  let printing = $state(false)
  let savingName = $state<number | null>(null)
  let error = $state('')
  let timeError = $state('')
  let feedback = $state('')

  const text = $derived(editedText ?? [
    ...(label?.carrier === 'express' ? ['นัดรับ', 'ไรเดอร์มารับ'] : []),
    ...lines.flatMap(line => [line.name.trim(), line.options.trim()].filter(Boolean)),
  ].join('\n'))
  const needsPickup = $derived(label?.carrier === 'express' && !label.arranged && !label.hasPdf && !label.blockReason)
  const times = $derived(options.find(option => option.date === date)?.times ?? [])
  const record = $derived(label?.record)
  const imageUrl = $derived(record?.imageVersion && record.text === text.trim()
    ? shippingLabelService.imageUrl(order, record.imageVersion) : '')
  const canGenerate = $derived(!!label && !label.blockReason && !!lines.length &&
    lines.every(line => !!line.name.trim()) && !!text.trim() && (!needsPickup || (date && times.includes(time))))

  const carrierNames = { spx: 'SPX Express', flash: 'Flash Express', express: 'Express Delivery' }

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : 'เกิดข้อผิดพลาด กรุณาลองใหม่'
  }

  async function load() {
    loading = true
    error = ''
    try {
      label = await shippingLabelService.get(order)
      lines = label.record?.lines.map(line => ({ ...line })) ?? order.items.map((item, index) => {
        const variant = replacementFor(order.items, index, localState?.variantChanges ?? []) ?? item.variant
        return {
          name: (item.productId && label?.rememberedNames[item.productId] || item.productName).slice(0, 200),
          options: packingOptions(variant, item.quantity, item.unit),
        }
      })
      editedText = label.record?.text ?? null
      if (needsPickup) void loadTimes()
    } catch (cause) {
      error = message(cause)
    } finally {
      loading = false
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
      if (!options.length) timeError = 'Shopee ยังไม่มีช่วงเวลาที่เปิดให้จอง'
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
    if (!canGenerate || generating || !label) return
    generating = true
    error = ''
    feedback = ''
    try {
      const generated = await shippingLabelService.generate(order, {
        lines: lines.map(line => ({ ...line })), text,
        pickup: needsPickup ? { date, time } : undefined,
      }, label.hasPdf || label.arranged ? 'read-label' : 'arrange')
      label = { ...label, arranged: true, hasPdf: true, record: generated }
      feedback = 'ใบปะหน้าพร้อมพิมพ์'
      onChanged(true)
    } catch (cause) {
      error = message(cause)
      const updated = await shippingLabelService.get(order).catch(() => undefined)
      if (updated) label = updated
      if (needsPickup) void loadTimes()
      if (label?.record) onChanged(label.hasPdf)
    } finally {
      generating = false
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
  class="m-auto max-h-[min(90dvh,58rem)] w-[calc(100%_-_1rem)] max-w-4xl overflow-y-auto rounded-2xl bg-white text-slate-950 backdrop:bg-slate-950/45"
  aria-labelledby="shipping-label-title"
  onclose={onClose}
  oncancel={(event) => { if (generating) event.preventDefault() }}
>
  <header class="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
    <div>
      <h2 id="shipping-label-title" class="text-lg font-bold">ใบปะหน้าพัสดุ</h2>
      <p class="mt-1 break-all text-sm text-slate-700">{order.orderId}{label ? ` · ${carrierNames[label.carrier]}` : ''}</p>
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
    <form onsubmit={generate}>
      <div class="grid gap-5 px-4 py-4 sm:px-6 lg:grid-cols-2">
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
                <div class="flex items-start gap-2">
                  {#if item.imageUrl}<img src={item.imageUrl} alt="" class="size-11 rounded object-cover" loading="lazy" />{/if}
                  <p class="min-w-0 break-words text-sm text-slate-700">{item.productName}<br />ตัวเลือกเดิม {item.variant || 'ไม่มี'} · {item.quantity} {item.unit ?? 'ชิ้น'}</p>
                </div>
              {/if}
              <label class="grid gap-1 text-sm font-medium">
                ชื่อสำหรับคนแพ็ค
                <input class="field" bind:value={line.name} required maxlength={200} />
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
            {#if editedText !== null}
              <button type="button" class="min-h-10 text-sm font-semibold text-primary-600 hover:underline" disabled={generating}
                onclick={() => editedText = null}>สร้างข้อความใหม่จากรายการสินค้า</button>
            {/if}
          </div>

          {#if needsPickup}
            <fieldset class="space-y-2 border-t border-slate-200 pt-3" disabled={generating || loadingTimes}>
              <legend class="font-semibold">นัดรับสินค้า</legend>
              {#if loadingTimes}<p class="text-sm text-slate-700" role="status">กำลังโหลดช่วงเวลาจาก Shopee…</p>{/if}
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
            </figure>
          {/if}

          {#if label.blockReason}<p class="rounded-lg bg-amber-50 p-3 text-sm text-amber-950" role="status">{label.blockReason}</p>{/if}
          {#if error}<p class="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>{/if}
          {#if feedback}<p class="text-sm text-emerald-800" role="status">{feedback}</p>{/if}
        </div>
      </div>
      <footer class="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
        {#if imageUrl}
          <a href={`${imageUrl}&download=1`} download={`${order.orderId}.png`} class="action inline-flex items-center">ดาวน์โหลด PNG</a>
          <button type="button" class="action" disabled={printing} onclick={print}>{printing ? 'กำลังเปิดหน้าพิมพ์…' : 'พิมพ์'}</button>
        {/if}
        <button class="action bg-primary-500 text-white hover:bg-primary-600" disabled={!canGenerate || generating || loadingTimes}>
          {generating ? 'กำลังทำใบปะหน้า…'
            : label.hasPdf ? 'สร้าง PNG ใหม่'
            : label.arranged ? 'รับใบจาก Shopee และสร้าง PNG'
            : label.carrier === 'express' ? 'ยืนยันนัดรับและทำใบปะหน้า'
            : 'ยืนยัน Drop Off และทำใบปะหน้า'}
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
