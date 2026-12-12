<script lang="ts">
  import { labelJobStatus, shippingLabelService, type LabelJob } from '../shipping-label.service'

  let { jobs, error, busyId, onEdit, onRetry, onResolve }: {
    jobs: LabelJob[]
    error: string
    busyId?: string
    onEdit: (job: LabelJob) => void
    onRetry: (job: LabelJob) => void
    onResolve: (job: LabelJob) => void
  } = $props()

  const active = $derived(jobs.filter(job => job.state === 'queued' || job.state === 'running').length)
  const failedJobs = $derived(jobs.filter(job => job.state === 'failed'))
  const listedJobs = $derived([...failedJobs, ...jobs.filter(job => job.state === 'queued' || job.state === 'running')])
</script>

{#if listedJobs.length || error}
  <section class="mx-auto max-w-3xl px-3 pt-3 sm:px-5 lg:px-3" aria-label="คิวใบปะหน้า">
    <details class="rounded-xl border border-slate-200 bg-white" open>
      <summary class="cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-primary-500">
        คิวใบปะหน้า
        {#if active}<span class="ml-2 font-normal text-slate-700">รอ/กำลังทำ {active}</span>{/if}
        {#if failedJobs.length}<span class="ml-2 text-red-800">ต้องตรวจ {failedJobs.length}</span>{/if}
      </summary>
      {#if error}<p role="status" class="border-t border-slate-200 px-4 py-2 text-sm text-amber-800">{error}</p>{/if}
      {#if listedJobs.length}
        <ul class="max-h-72 divide-y divide-slate-100 overflow-y-auto border-t border-slate-200 px-4">
          {#each listedJobs as job (job.id)}
            <li class="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
              <div class="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                <div class="flex flex-wrap items-baseline gap-x-2">
                  <span class="font-semibold tabular-nums text-slate-950">#{job.orderId}</span>
                  <span class="text-xs text-slate-600">{job.accountName}</span>
                </div>
                <p class={job.state === 'failed' ? 'font-medium text-red-800' : 'text-slate-700'}>{labelJobStatus(job)}</p>
                {#if job.error}<p class="text-xs leading-relaxed text-slate-600">{job.error}</p>{/if}
              </div>
              <div class="flex flex-wrap gap-x-4 text-xs font-semibold text-primary-600">
                {#if job.imageVersion}
                  <a href={shippingLabelService.imageUrl(job, job.imageVersion)} target="_blank" rel="noreferrer" class="inline-flex min-h-9 items-center underline underline-offset-2">เปิดรูป</a>
                {/if}
                {#if job.state === 'failed' && job.imageVersion && job.lineRetryUntil && job.lineRetryUntil > Date.now()}
                  <button type="button" class="min-h-9 underline underline-offset-2 disabled:opacity-60" disabled={busyId === job.id} onclick={() => onRetry(job)}>ส่ง LINE อีกครั้ง</button>
                {:else if job.state === 'failed'}
                  {#if job.imageVersion}
                    <p class="min-h-9 py-2 font-normal text-slate-600">ตรวจแชต LINE ก่อนส่งรูปใหม่</p>
                  {:else}
                    <button type="button" class="min-h-9 underline underline-offset-2 disabled:opacity-60" disabled={busyId === job.id} onclick={() => onEdit(job)}>เปิดฟอร์มเพื่อลองใหม่</button>
                  {/if}
                {/if}
                {#if job.state === 'failed'}
                  <button type="button" class="min-h-9 text-slate-700 underline underline-offset-2 disabled:opacity-60"
                    disabled={!!busyId} onclick={() => onResolve(job)}>ทำเสร็จแล้ว ปิดคิว</button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </details>
  </section>
{/if}
