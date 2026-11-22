<script lang="ts">
  import { onMount } from 'svelte'

  let { src, alt, onClose }: { src: string; alt: string; onClose: () => void } = $props()
  let closeButton: HTMLButtonElement

  onMount(() => {
    const previousFocus = document.activeElement
    closeButton.focus()
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  })
</script>

<div
  class="fixed inset-0 bg-black/90 z-[300] flex items-center justify-center p-4"
  onclick={(e) => { if (e.target === e.currentTarget) onClose() }}
  onkeydown={(e) => {
    if (e.key === 'Escape') onClose()
    if (e.key === 'Tab') e.preventDefault()
  }}
  role="dialog"
  aria-modal="true"
  aria-label="ดูรูปภาพ"
  tabindex={-1}
>
  <button
    bind:this={closeButton}
    class="absolute top-4 right-4 text-white text-2xl size-11 flex items-center justify-center rounded-full hover:bg-white/20 transition-colors"
    onclick={onClose}
    aria-label="ปิด"
  >✕</button>
  <img
    {src}
    {alt}
    class="max-w-full max-h-[90vh] object-contain rounded-lg"
  />
</div>
