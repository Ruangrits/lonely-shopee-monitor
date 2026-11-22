<script lang="ts">
  let {
    pendingCount = 0,
    withStockCount = 0,
    noStockCount = 0,
    activeTab = 'pending',
    onTabChange
  }: {
    pendingCount?: number
    withStockCount?: number
    noStockCount?: number
    activeTab?: string
    onTabChange?: (tab: string) => void
  } = $props()

  const tabs = $derived([
    { id: 'pending', label: 'รอจัดสินค้า', count: pendingCount },
    { id: 'with_stock', label: 'จัดแล้ว', count: withStockCount },
    { id: 'no_stock', label: 'ไม่มีสินค้า', count: noStockCount },
  ])
</script>

<div class="grid grid-cols-3 gap-1.5 sm:gap-3" role="tablist" aria-label="สถานะการจัดสินค้า">
  {#each tabs as tab}
    {@const selected = activeTab === tab.id}
    <button
      role="tab"
      aria-selected={selected}
      class="grid min-h-20 min-w-0 grid-rows-[auto_1fr] justify-items-center gap-1 rounded-xl border-2 px-1 py-2 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 sm:min-h-22 sm:px-3 sm:py-2.5
        {selected
          ? 'border-primary-300 bg-primary-50 text-primary-500'
          : 'border-slate-200 bg-white text-slate-700 hover:border-primary-300 hover:bg-primary-50'}"
      onclick={() => onTabChange?.(tab.id)}
    >
      <span class="text-base font-semibold leading-tight sm:text-lg">{tab.label}</span>
      <span class="flex flex-col items-center justify-center gap-0.5">
        <span class="text-2xl leading-none font-semibold tabular-nums sm:text-3xl">{tab.count}</span>
        <span class="text-sm leading-snug text-slate-600">ออเดอร์</span>
      </span>
    </button>
  {/each}
</div>
