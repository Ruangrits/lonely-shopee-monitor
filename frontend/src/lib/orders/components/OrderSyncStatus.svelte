<script lang="ts">
  import type { AccountSync } from '../orders.service'
  let { accounts }: { accounts: AccountSync[] } = $props()

  const date = new Intl.DateTimeFormat('th-TH', {
    timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })

  function status(account: AccountSync) {
    if (account.status === 'ready') return 'อัปเดตแล้ว'
    if (account.status === 'syncing') return 'กำลังอัปเดต'
    if (account.status === 'disconnected') return 'ตรวจการเข้าสู่ระบบ'
    if (account.status === 'failed') return 'ซิงก์ไม่สำเร็จ'
    return account.lastSuccessAt ? 'รออัปเดต' : 'ยังไม่เคยซิงก์'
  }
</script>

{#if accounts.length}
  <ul class="hidden flex-wrap gap-x-4 gap-y-1 text-xs leading-relaxed text-slate-600 md:flex" aria-label="สถานะซิงก์แต่ละร้าน">
    {#each accounts as account (account.accountId)}
      <li class="[overflow-wrap:anywhere]">
        <span class="font-semibold text-slate-800">{account.accountName}</span>
        <span class:text-amber-800={account.status === 'failed' || account.status === 'disconnected'}>{status(account)}</span>
        {#if account.lastSuccessAt}
          <span> · {account.status === 'ready' ? 'ล่าสุด' : 'ใช้ข้อมูลรอบ'}
            <time datetime={account.lastSuccessAt}>{date.format(new Date(account.lastSuccessAt))}</time>
          </span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
