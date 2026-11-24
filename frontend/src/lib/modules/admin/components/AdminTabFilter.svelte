<script lang="ts">
  type Tab = 'pending' | 'with_stock' | 'no_stock' | 'admin_completed'

  let { activeTab, pendingCount, withStockCount, noStockCount, adminCompletedCount, onTabChange }: {
    activeTab: Tab
    pendingCount: number
    withStockCount: number
    noStockCount: number
    adminCompletedCount?: number
    onTabChange: (tab: Tab) => void
  } = $props()

  const tabs = $derived([
    { id: 'pending', label: 'รอดำเนินการ', count: pendingCount },
    { id: 'with_stock', label: 'มีของ', count: withStockCount },
    { id: 'no_stock', label: 'ไม่มีของ', count: noStockCount },
    ...(adminCompletedCount === undefined
      ? []
      : [{ id: 'admin_completed', label: 'เสร็จสิ้น', count: adminCompletedCount } as const]),
  ] as const)

  let buttons: HTMLButtonElement[] = []

  function navigate(event: KeyboardEvent, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabs.length; break
      case 'ArrowLeft': next = (index - 1 + tabs.length) % tabs.length; break
      case 'Home': next = 0; break
      case 'End': next = tabs.length - 1; break
      default: return
    }
    event.preventDefault()
    onTabChange(tabs[next].id)
    buttons[next]?.focus()
  }
</script>

<div class="grid border-b border-slate-200 {tabs.length === 3 ? 'grid-cols-3' : 'grid-cols-4'}"
  role="tablist" aria-label="สถานะออเดอร์">
  {#each tabs as tab, index (tab.id)}
    {@const selected = activeTab === tab.id}
    <button
      bind:this={buttons[index]}
      type="button"
      id={`admin-order-tab-${tab.id}`}
      role="tab"
      aria-selected={selected}
      aria-controls="admin-order-panel"
      tabindex={selected ? 0 : -1}
      class="-mb-px flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 border-b-2 py-1.5 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-slate-600 motion-reduce:transition-none
        {selected
          ? 'border-primary-500 text-slate-950'
          : 'border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-950'}"
      onclick={() => onTabChange(tab.id)}
      onkeydown={(event) => navigate(event, index)}
    >
      <span class="whitespace-nowrap text-xs font-semibold leading-snug sm:text-sm">{tab.label}</span>
      <span class="text-xs leading-snug tabular-nums {selected ? 'font-semibold' : ''}">{tab.count}</span>
    </button>
  {/each}
</div>
