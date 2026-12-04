<script lang="ts">
  import { replacementFor, type OrderItem, type VariantChange } from '../order'
  import OrderItemRow from './OrderItemRow.svelte'

  let { items, variantChanges = [], emphasizeQuantity = false, onOpenImage }: {
    items: OrderItem[]
    variantChanges?: VariantChange[]
    emphasizeQuantity?: boolean
    onOpenImage?: (src: string, alt: string) => void
  } = $props()
</script>

{#each items as item, index}
  <OrderItemRow {item} replacement={replacementFor(items, index, variantChanges)} {emphasizeQuantity} {onOpenImage} />
{/each}
