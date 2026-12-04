<script lang="ts">
  import { untrack } from 'svelte'
  import ImageLightbox from '$lib/components/ImageLightbox.svelte'
  import { formatVariant, replacementFor, variantIdentity, type Order, type VariantChange } from '$lib/orders/order'
  import { orderProcessingService } from '$lib/orders/order-processing.service'
  import type { LocalOrderState, NoStockReason } from '$lib/orders/order-state'
  import { adminService } from '../admin.service'
  import AdminImageManagerDialog from './AdminImageManagerDialog.svelte'

  let { order, localState, onClose, onUpdated, onLabel }: {
    order: Order
    localState: LocalOrderState | null
    onClose: () => void
    onUpdated: (state?: LocalOrderState) => void
    onLabel: () => void
  } = $props()

  type SheetMode = 'main' | 'change_status' | 'move_to_pending' | 'add_note' | 'edit_variants' | 'edit_units'
  let mode = $state<SheetMode>('main')
  let newState = $state<'with_stock' | 'no_stock'>('with_stock')
  let newReason = $state<NoStockReason | ''>('')
  let newNote = $state(untrack(() => localState?.note ?? ''))
  let pendingNote = $state('')
  let submitting = $state(false)
  let errorMsg = $state('')
  let showImageManager = $state(false)
  let openImage = $state<{ src: string; alt: string } | null>(null)
  let failedImages = $state<string[]>([])
  let replacements = $state<string[]>([])
  let unitDrafts = $state<Array<{ productName: string; originalUnit: string; unit: string }>>([])

  const orderState = $derived(localState?.state ?? 'pending')
  const checkingStock = $derived(mode === 'main' && orderState === 'with_stock')
  const evidenceImages = $derived(localState?.imageUrls ?? [])

  function editVariants() {
    replacements = order.items.map((_, index) => replacementFor(order.items, index, localState?.variantChanges ?? []) ?? '')
    errorMsg = ''
    mode = 'edit_variants'
  }

  async function saveVariants(event: SubmitEvent) {
    event.preventDefault()
    if (submitting) return
    submitting = true
    errorMsg = ''
    const changes: VariantChange[] = []
    for (const [itemIndex, item] of order.items.entries()) {
      const replacementVariant = replacements[itemIndex].trim()
      if (replacementVariant && replacementVariant !== item.variant.trim()) {
        changes.push({ ...variantIdentity(order.items, itemIndex), replacementVariant })
      }
    }
    try {
      await adminService.updateVariants(order, changes)
      onUpdated()
    } catch {
      errorMsg = 'บันทึกตัวเลือกไม่สำเร็จ กรุณาลองใหม่'
    } finally {
      submitting = false
    }
  }

  function editUnits() {
    const products = new Map<string, { productName: string; originalUnit: string; unit: string }>()
    for (const item of order.items) {
      const productName = item.productName.normalize('NFC').trim().replace(/\s+/g, ' ')
      if (!productName || products.has(productName)) continue
      const unit = item.unit ?? ''
      products.set(productName, { productName: item.productName, originalUnit: unit, unit })
    }
    unitDrafts = [...products.values()]
    errorMsg = ''
    mode = 'edit_units'
  }

  async function saveUnits(event: SubmitEvent) {
    event.preventDefault()
    if (submitting || !order.accountId) return
    const changes = unitDrafts
      .filter(({ unit, originalUnit }) => unit.trim() !== originalUnit)
      .map(({ productName, unit }) => ({ productName, unit: unit.trim() }))
    if (!changes.length) return
    submitting = true
    errorMsg = ''
    try {
      await adminService.updateProductUnits(order.accountId, changes)
      onUpdated()
    } catch {
      errorMsg = 'บันทึกหน่วยสินค้าไม่สำเร็จ กรุณาลองใหม่'
    } finally {
      submitting = false
    }
  }

  async function confirmMoveToPending() {
    submitting = true
    errorMsg = ''
    try {
      const note = pendingNote.trim()
      if (note) {
        const payload = { state: 'pending' as const, imageUrls: localState?.imageUrls ?? [], note }
        const result = localState
          ? await adminService.updateOrderState(order, payload).promise
          : await adminService.createOrderState(order, payload).promise
        if (result.isRight) onUpdated()
        else errorMsg = 'ดำเนินการไม่สำเร็จ'
      } else {
        if (localState) {
          const result = await adminService.deleteOrderState(order).promise
          if (result.isRight) onUpdated()
          else errorMsg = 'ดำเนินการไม่สำเร็จ'
        } else {
          onUpdated()
        }
      }
    } catch {
      errorMsg = 'เกิดข้อผิดพลาด'
    } finally {
      submitting = false
    }
  }

  async function confirmAddNote() {
    submitting = true
    errorMsg = ''
    try {
      const note = pendingNote.trim()
      if (note || localState?.imageUrls.length || localState?.variantChanges?.length) {
        const payload = { state: 'pending' as const, imageUrls: localState?.imageUrls ?? [], note }
        const result = localState
          ? await adminService.updateOrderState(order, payload).promise
          : await adminService.createOrderState(order, payload).promise
        if (result.isRight) onUpdated()
        else errorMsg = 'ดำเนินการไม่สำเร็จ'
      } else {
        if (localState) {
          const result = await adminService.deleteOrderState(order).promise
          if (result.isRight) onUpdated()
          else errorMsg = 'ดำเนินการไม่สำเร็จ'
        } else {
          onUpdated()
        }
      }
    } catch {
      errorMsg = 'เกิดข้อผิดพลาด'
    } finally {
      submitting = false
    }
  }

  async function markAdminCompleted() {
    submitting = true
    errorMsg = ''
    try {
      const payload = {
        state: 'admin_completed' as const,
        reason: localState?.reason,
        imageUrls: localState?.imageUrls ?? [],
        note: localState?.note,
      }
      const result = localState
        ? await adminService.updateOrderState(order, payload).promise
        : await adminService.createOrderState(order, payload).promise
      if (result.isRight) {
        onUpdated()
      } else {
        errorMsg = 'ดำเนินการไม่สำเร็จ'
      }
    } catch {
      errorMsg = 'เกิดข้อผิดพลาด'
    } finally {
      submitting = false
    }
  }

  async function confirmChangeStatus() {
    submitting = true
    errorMsg = ''
    try {
      const payload = {
        state: newState,
        reason: newState === 'no_stock' ? (newReason as NoStockReason) || undefined : undefined,
        imageUrls: localState?.imageUrls ?? [],
        note: newNote.trim() || undefined,
      }
      const result = await adminService.updateOrderState(order, payload).promise
      if (result.isRight) {
        onUpdated()
      } else {
        errorMsg = 'ดำเนินการไม่สำเร็จ'
      }
    } catch {
      errorMsg = 'เกิดข้อผิดพลาด'
    } finally {
      submitting = false
    }
  }

</script>

{#snippet actionIcon(name: string)}
  <span class="material-icons-outlined md-18 shrink-0" aria-hidden="true">{name}</span>
{/snippet}

{#if showImageManager}
  <AdminImageManagerDialog
    {order}
    existingImageUrls={evidenceImages}
    markInStock={orderState === 'pending'}
    onSave={(state) => { showImageManager = false; onUpdated(state) }}
    onClose={() => showImageManager = false}
  />
{:else}
  <div
    class="fixed inset-0 z-50 flex items-end justify-center bg-black/50 {checkingStock ? 'sm:items-center sm:px-4' : ''}"
    onclick={(e) => { if (e.target === e.currentTarget) onClose() }}
    onkeydown={(e) => { if (e.key === 'Escape') onClose() }}
    role="dialog"
    aria-modal="true"
    aria-labelledby="admin-order-actions-title"
    tabindex={-1}
  >
    <div class="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white px-4 pb-6 pt-3 {checkingStock ? 'sm:rounded-2xl sm:px-6 sm:pt-5' : ''}">

      <!-- Handle -->
      <div class="mb-3 flex justify-center {checkingStock ? 'sm:hidden' : ''}">
        <div class="w-10 h-1 bg-grey-200 rounded-full"></div>
      </div>

      <div id="admin-order-actions-title" class="mb-4 [overflow-wrap:anywhere] {checkingStock ? 'text-sm font-semibold text-slate-700' : 'text-center text-xs text-grey-300'}">
        #{order.orderId}
        {#if orderState === 'pending'}· รอดำเนินการ
        {:else if orderState === 'with_stock'}· มีของ
        {:else if orderState === 'no_stock'}· ไม่มีของ
        {:else}· เสร็จสิ้น{/if}
        {#if order.buyerName} · <span class="sr-only">ลูกค้า</span> {order.buyerName}{/if}
      </div>

      {#if errorMsg}
        <div class="p-3 bg-danger-50 text-danger-200 text-sm rounded-lg mb-3">{errorMsg}</div>
      {/if}

      {#if mode === 'main'}
        {#if checkingStock && order.items.length}
          <section aria-labelledby="admin-stock-items" class="mb-4">
            <h2 id="admin-stock-items" class="mb-2 text-sm font-semibold text-slate-900">รายการสินค้า</h2>
            <ul class="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50 px-3">
              {#each order.items as item, index}
                {@const originalVariant = formatVariant(item)}
                {@const replacement = replacementFor(order.items, index, localState?.variantChanges ?? [])}
                <li class="py-2.5 text-sm [overflow-wrap:anywhere]">
                  <div class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3">
                    <p class="truncate font-semibold leading-snug text-slate-900" title={item.productName}>{item.productName}</p>
                    <p class="text-right font-semibold leading-snug tabular-nums text-slate-900">
                      <span class="sr-only">จำนวนที่สั่ง</span> {item.quantity} {item.unit ?? 'ชิ้น'}
                    </p>
                  </div>
                  <p class="mt-1 text-slate-700">
                    {#if replacement}
                      <span class="font-semibold text-red-800">เปลี่ยนเป็น {replacement}</span>
                      <span class="block text-xs text-slate-600">เดิม {originalVariant}</span>
                    {:else}
                      {originalVariant}
                    {/if}
                  </p>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
        {#if checkingStock || (orderState === 'pending' && evidenceImages.length)}
          <section aria-labelledby="admin-stock-photos" class="mb-4">
            <h2 id="admin-stock-photos" class="mb-2 text-sm font-semibold text-slate-900">{checkingStock ? 'รูปจากหน้าร้าน' : 'รูปแนบ'}</h2>
            {#if evidenceImages.length}
              <div class="grid gap-2 {evidenceImages.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}">
                {#each evidenceImages as url, index}
                  {@const src = orderProcessingService.imageUrl(url)}
                  {@const alt = `${checkingStock ? 'รูปที่หน้าร้านแนบ' : 'รูปแนบ'} ${index + 1}`}
                  {#if failedImages.includes(url)}
                    <p class="grid min-h-20 place-items-center rounded-lg border border-slate-200 bg-slate-50 p-2 text-center text-xs text-slate-600">เปิดรูป {index + 1} ไม่สำเร็จ</p>
                  {:else}
                    <button type="button" aria-label={`ขยาย${alt}`} onclick={() => openImage = { src, alt }}
                      class="block w-full cursor-zoom-in overflow-hidden rounded-lg border border-slate-200 bg-slate-50 focus-visible:outline-2 focus-visible:outline-primary-500">
                      <img {src} {alt} class="block w-full object-contain {evidenceImages.length > 1 ? 'h-28 sm:h-32' : 'h-40 sm:h-48'}"
                        loading={index < 2 ? 'eager' : 'lazy'} decoding="async" onerror={() => failedImages = [...failedImages, url]} />
                    </button>
                  {/if}
                {/each}
              </div>
            {:else}
              <p class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">ยังไม่มีรูปจากหน้าร้าน</p>
            {/if}
          </section>
        {/if}
        <div class="flex flex-col gap-2">

          {#if order.accountId && order.shipping}
            <button type="button" class="min-h-11 rounded-xl border px-4 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 disabled:opacity-60 {checkingStock
              ? 'border-primary-500 bg-primary-500 text-center text-white hover:bg-[#b0174a]'
              : 'border-primary-300 bg-primary-50 text-left text-slate-950 hover:bg-primary-100'}"
              disabled={submitting} onclick={onLabel}>{checkingStock ? 'พิมพ์ใบปะหน้า' : 'ใบปะหน้าพัสดุ'}</button>
          {/if}

          {#if order.items.length > 0 && orderState !== 'admin_completed'}
            <button
              type="button"
              class="flex items-center gap-2.5 text-left px-4 py-3 bg-primary-50 text-primary-500 border border-primary-100 rounded-xl text-sm font-semibold hover:bg-primary-100"
              onclick={editVariants}
              disabled={submitting}
            >{@render actionIcon('tune')} แก้ตัวเลือกสินค้า</button>
          {/if}

          {#if order.accountId && order.items.some(item => item.productName.trim())}
            <button
              type="button"
              class="flex min-h-11 items-center gap-2.5 rounded-xl border border-slate-300 px-4 py-3 text-left text-sm font-semibold text-slate-800 hover:bg-slate-50"
              onclick={editUnits}
              disabled={submitting}
            >{@render actionIcon('straighten')} ตั้งค่าหน่วยสินค้า</button>
          {/if}

          {#if orderState === 'pending'}
            <button
              type="button"
              class="flex items-center gap-2.5 text-left px-4 py-3 bg-success-50 text-success-200 border border-success-100 rounded-xl text-sm font-semibold hover:bg-success-100 transition-colors disabled:opacity-50"
              disabled={submitting}
              onclick={markAdminCompleted}
            >{@render actionIcon('check_circle_outline')} ทำเครื่องหมายว่าเสร็จสิ้น</button>
            <button
              class="text-left px-4 py-3 bg-yellow-50 text-yellow-700 border border-yellow-200 rounded-xl text-sm font-semibold hover:bg-yellow-100 transition-colors"
              onclick={() => { mode = 'add_note'; pendingNote = localState?.note ?? ''; errorMsg = '' }}
            >📝 {localState?.note ? 'แก้ไขโน้ต' : 'เพิ่มโน้ต'}</button>

          {:else if orderState === 'with_stock' || orderState === 'no_stock'}
            <button
              type="button"
              class="flex items-center gap-2.5 text-left px-4 py-3 bg-orange-50 text-orange-700 border border-orange-200 rounded-xl text-sm font-semibold hover:bg-orange-100 transition-colors disabled:opacity-50"
              disabled={submitting}
              onclick={() => { mode = 'move_to_pending'; pendingNote = ''; errorMsg = '' }}
            >{@render actionIcon('undo')} ย้ายกลับไปรอดำเนินการ</button>
            <button
              type="button"
              class="flex items-center gap-2.5 text-left px-4 py-3 bg-success-50 text-success-200 border border-success-100 rounded-xl text-sm font-semibold hover:bg-success-100 transition-colors disabled:opacity-50"
              disabled={submitting}
              onclick={markAdminCompleted}
            >{@render actionIcon('check_circle_outline')} ทำเครื่องหมายว่าเสร็จสิ้น</button>
            <button
              type="button"
              class="flex items-center gap-2.5 text-left px-4 py-3 bg-purple-50 text-purple-700 border border-purple-200 rounded-xl text-sm font-semibold hover:bg-purple-100 transition-colors"
              onclick={() => {
                mode = 'change_status'
                errorMsg = ''
                newState = orderState === 'with_stock' ? 'no_stock' : 'with_stock'
                newNote = localState?.note ?? ''
              }}
            >{@render actionIcon('swap_horiz')} เปลี่ยนสถานะสินค้า</button>
          {:else if orderState === 'admin_completed'}
            <button
              type="button"
              class="flex items-center gap-2.5 text-left px-4 py-3 bg-orange-50 text-orange-700 border border-orange-200 rounded-xl text-sm font-semibold hover:bg-orange-100 transition-colors disabled:opacity-50"
              disabled={submitting}
              onclick={() => { mode = 'move_to_pending'; pendingNote = ''; errorMsg = '' }}
            >{@render actionIcon('undo')} ย้ายกลับไปรอดำเนินการ</button>
          {/if}

          {#if orderState !== 'admin_completed'}
            <button
              type="button"
              class="flex items-center gap-2.5 text-left px-4 py-3 bg-blue-50 text-blue-700 border border-blue-200 rounded-xl text-sm font-semibold hover:bg-blue-100 transition-colors"
              onclick={() => showImageManager = true}
            >{@render actionIcon('photo_library')} {evidenceImages.length ? `จัดการรูปแนบ (${evidenceImages.length} รูป)` : 'แนบรูปภาพ'}</button>
          {/if}

          <button
            type="button"
            class="flex items-center gap-2.5 text-left px-4 py-3 bg-white text-grey-300 border border-grey-100 rounded-xl text-sm hover:bg-grey-50 transition-colors"
            onclick={onClose}
          >{@render actionIcon('close')} ปิดเมนู</button>
        </div>

      {:else if mode === 'edit_units'}
        <button class="min-h-11 text-sm text-slate-700" disabled={submitting} onclick={() => { mode = 'main'; errorMsg = '' }}>← กลับ</button>
        <h2 class="text-lg font-bold text-slate-950">ตั้งหน่วยสินค้า</h2>
        <p class="mt-1 text-sm text-slate-600">ใช้กับทุกออเดอร์ของสินค้านี้ในร้าน {order.accountName} เว้นว่างเพื่อใช้หน่วยเริ่มต้น</p>
        <form class="mt-3 divide-y divide-slate-200" onsubmit={saveUnits}>
          {#each unitDrafts as draft (draft.productName)}
            <label class="grid gap-1.5 py-3 text-sm text-slate-700">
              <span class="font-semibold text-slate-950 [overflow-wrap:anywhere]">{draft.productName}</span>
              <span>หน่วยสินค้า</span>
              <input
                class="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-base"
                bind:value={draft.unit}
                placeholder="เช่น คู่, ชุด, กล่อง"
                maxlength={24}
                disabled={submitting}
              />
            </label>
          {/each}
          <button class="mt-2 min-h-11 w-full rounded-xl bg-primary-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={submitting || !unitDrafts.some(draft => draft.unit.trim() !== draft.originalUnit)}>
            {submitting ? 'กำลังบันทึก...' : 'บันทึกหน่วยสินค้า'}
          </button>
        </form>

      {:else if mode === 'edit_variants'}
        <button class="min-h-11 text-sm text-slate-700" disabled={submitting} onclick={() => { mode = 'main'; errorMsg = '' }}>← กลับ</button>
        <h2 class="text-lg font-bold text-slate-950">แก้ไขตัวเลือกสินค้า</h2>
        <p class="mt-1 text-sm text-slate-600">ล้างช่องตัวเลือกใหม่เพื่อกลับไปใช้ตัวเลือกเดิม</p>
        <form class="mt-3 divide-y divide-slate-200" onsubmit={saveVariants}>
          {#each order.items as item, index}
            <label class="grid gap-1.5 py-3 text-sm text-slate-700">
              <span class="font-semibold text-slate-950">{item.productName} · {item.quantity} {item.unit ?? 'ชิ้น'}</span>
              <span>ตัวเลือกเดิม {item.variant || 'ไม่มีตัวเลือก'}</span>
              <span class="font-medium">ตัวเลือกใหม่</span>
              <input
                class="min-h-11 w-full rounded-lg border border-slate-300 px-3 text-base"
                bind:value={replacements[index]}
                placeholder="เช่น สีแดง 120"
                maxlength={160}
                disabled={submitting}
              />
            </label>
          {/each}
          <button class="w-full min-h-11 rounded-xl bg-primary-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={submitting}>
            {submitting ? 'กำลังบันทึก...' : 'บันทึกตัวเลือก'}
          </button>
        </form>

      {:else if mode === 'move_to_pending'}
        <div class="flex items-center gap-2 mb-4">
          <button class="text-grey-300 text-sm hover:text-grey-400" onclick={() => { mode = 'main'; errorMsg = '' }} aria-label="กลับ">← กลับ</button>
          <span class="text-grey-400 font-semibold text-sm">ย้ายกลับรอดำเนินการ</span>
        </div>

        <div class="mb-4">
          <label for="pending-reason" class="block text-grey-300 text-xs mb-1.5">สาเหตุที่ย้ายกลับ (ไม่บังคับ)</label>
          <textarea
            id="pending-reason"
            class="w-full border border-grey-200 rounded-lg px-3 py-2 text-base text-grey-400 resize-none focus:outline-none focus:border-primary-300"
            rows={2}
            placeholder="ระบุสาเหตุ..."
            bind:value={pendingNote}
          ></textarea>
        </div>

        <button
          class="w-full py-3 rounded-xl font-semibold text-sm transition-colors
            {submitting ? 'bg-grey-100 text-grey-300 cursor-not-allowed' : 'bg-orange-500 hover:bg-orange-600 text-white'}"
          disabled={submitting}
          onclick={confirmMoveToPending}
        >
          {submitting ? 'กำลังบันทึก...' : 'ยืนยัน'}
        </button>

      {:else if mode === 'add_note'}
        <div class="flex items-center gap-2 mb-4">
          <button class="text-grey-300 text-sm hover:text-grey-400" onclick={() => { mode = 'main'; errorMsg = '' }} aria-label="กลับ">← กลับ</button>
          <span class="text-grey-400 font-semibold text-sm">โน้ต</span>
        </div>

        <div class="mb-4">
          <label for="add-note-input" class="block text-grey-300 text-xs mb-1.5">โน้ต</label>
          <textarea
            id="add-note-input"
            class="w-full border border-grey-200 rounded-lg px-3 py-2 text-base text-grey-400 resize-none focus:outline-none focus:border-primary-300"
            rows={3}
            placeholder="เพิ่มข้อความสำหรับออเดอร์นี้..."
            bind:value={pendingNote}
          ></textarea>
        </div>

        <button
          class="w-full py-3 rounded-xl font-semibold text-sm transition-colors
            {submitting ? 'bg-grey-100 text-grey-300 cursor-not-allowed' : 'bg-primary-400 hover:bg-primary-500 text-white'}"
          disabled={submitting}
          onclick={confirmAddNote}
        >
          {submitting ? 'กำลังบันทึก...' : 'บันทึก'}
        </button>

      {:else}
        <!-- change_status mode -->
        <div class="flex items-center gap-2 mb-4">
          <button class="text-grey-300 text-sm hover:text-grey-400" onclick={() => { mode = 'main'; errorMsg = '' }} aria-label="กลับ">← กลับ</button>
          <span class="text-grey-400 font-semibold text-sm">เปลี่ยน status</span>
        </div>

        <div class="flex gap-2 mb-4">
          <button
            class="flex-1 py-2.5 rounded-xl border-2 text-sm font-semibold transition-colors
              {newState === 'with_stock' ? 'border-success-200 bg-success-50 text-success-200' : 'border-grey-200 text-grey-300 hover:bg-grey-50'}"
            onclick={() => newState = 'with_stock'}
          >มีของ</button>
          <button
            class="flex-1 py-2.5 rounded-xl border-2 text-sm font-semibold transition-colors
              {newState === 'no_stock' ? 'border-danger-200 bg-danger-50 text-danger-200' : 'border-grey-200 text-grey-300 hover:bg-grey-50'}"
            onclick={() => newState = 'no_stock'}
          >ไม่มีของ</button>
        </div>

        {#if newState === 'no_stock'}
          <select
            class="w-full border border-grey-200 rounded-lg px-3 py-2 text-sm text-grey-400 mb-4 focus:outline-none focus:border-primary-300"
            bind:value={newReason}
          >
            <option value="">เลือกสาเหตุ (ไม่บังคับ)</option>
            <option value="out_of_stock">สินค้าหมด</option>
            <option value="different_variant">มีสินค้า (สี/ไซซ์/ขนาด) อื่น แต่แบบเดียวกัน</option>
          </select>
        {/if}

        <div class="mb-4">
          <label for="change-status-note" class="block text-grey-300 text-xs mb-1.5">โน้ต (ไม่บังคับ)</label>
          <textarea
            id="change-status-note"
            class="w-full border border-grey-200 rounded-lg px-3 py-2 text-base text-grey-400 resize-none focus:outline-none focus:border-primary-300"
            rows={2}
            placeholder="เพิ่มข้อความสำหรับออเดอร์นี้..."
            bind:value={newNote}
          ></textarea>
        </div>

        <button
          class="w-full py-3 rounded-xl font-semibold text-sm transition-colors
            {submitting ? 'bg-grey-100 text-grey-300 cursor-not-allowed' : 'bg-primary-400 hover:bg-primary-500 text-white'}"
          disabled={submitting}
          onclick={confirmChangeStatus}
        >
          {submitting ? 'กำลังบันทึก...' : 'ยืนยัน'}
        </button>
      {/if}

    </div>
  </div>
{/if}

{#if openImage}
  <ImageLightbox src={openImage.src} alt={openImage.alt} onClose={() => openImage = null} />
{/if}
