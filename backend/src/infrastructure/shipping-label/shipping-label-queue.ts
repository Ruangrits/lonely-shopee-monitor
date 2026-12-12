import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { orderKey } from '../../domain/order-reference.js'
import { ShippingLabelError, type ShippingLabelDraft, type ShippingLabelIntent, type ShippingLabelIssue } from '../../domain/shipping-label.js'

type Command = { kind: 'generate'; draft: ShippingLabelDraft; intent: ShippingLabelIntent }
  | { kind: 'retry-line'; imageVersion: string }

export interface ShippingLabelJobResult {
  hasPdf?: boolean
  imageVersion?: string
  lineAccepted?: boolean
  lineRetryUntil?: number
  error?: string
  issue?: ShippingLabelIssue
  photoKey?: string
}

interface JobInput {
  id: string
  accountId: string
  accountName: string
  orderId: string
  command: Command
}

export interface ShippingLabelJob extends JobInput, ShippingLabelJobResult {
  state: 'queued' | 'running' | 'completed' | 'failed'
  queuedAt: string
  updatedAt: string
  resolvedAt?: string
}

export const activeLabelJob = (job: ShippingLabelJob) => job.state === 'queued' || job.state === 'running'

export function labelJobSummary({ command, ...job }: ShippingLabelJob) {
  return { ...job, kind: command.kind }
}

export class ShippingLabelQueue {
  private jobs?: Map<string, ShippingLabelJob>
  private activeAccounts = new Set<string>()
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false

  constructor(
    private filename: string,
    private execute: (job: ShippingLabelJob) => Promise<ShippingLabelJobResult>,
    private recover: (job: ShippingLabelJob) => ShippingLabelJobResult | undefined,
  ) {}

  start() { this.schedule() }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
  }

  list() {
    const jobs = [...this.load().values()].filter(job => !job.resolvedAt).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const recent = jobs.filter(job => job.state === 'completed').slice(0, 20)
    return [...jobs.filter(job => job.state !== 'completed'), ...recent].map(labelJobSummary)
  }

  get(accountId: string, orderId: string) {
    return this.load().get(orderKey({ accountId, orderId }))
  }

  resolveFailed(accountId: string, orderId: string, jobId: string) {
    const job = this.get(accountId, orderId)
    if (!job || job.id !== jobId || job.state !== 'failed') {
      throw new ShippingLabelError('งานใบปะหน้าเปลี่ยนแล้ว กรุณาโหลดคิวล่าสุด', 409)
    }
    if (!job.resolvedAt) this.save({ ...job, resolvedAt: new Date().toISOString() })
  }

  enqueue(input: JobInput) {
    if (this.stopped) throw new ShippingLabelError('ระบบกำลังปิด กรุณาลองเข้าคิวอีกครั้ง', 503)
    const existing = this.get(input.accountId, input.orderId)
    if (existing && (activeLabelJob(existing) || existing.id === input.id)) return labelJobSummary(existing)
    const now = new Date().toISOString()
    const job: ShippingLabelJob = { ...input, state: 'queued', queuedAt: now, updatedAt: now }
    this.save(job)
    this.schedule()
    return labelJobSummary(job)
  }

  private load() {
    if (this.jobs) return this.jobs
    let contents: string
    try { contents = fs.readFileSync(this.filename, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return this.jobs = new Map()
      throw error
    }
    const jobs = new Map((JSON.parse(contents) as ShippingLabelJob[]).map(job => [orderKey(job), job]))
    const recovered = new Map(jobs)
    for (const job of jobs.values()) {
      if (job.state !== 'running') continue
      let result: ShippingLabelJobResult | undefined
      try { result = this.recover(job) } catch { /* Artifacts may be unavailable during startup. */ }
      recovered.set(orderKey(job), this.finish(job, result ?? {
        imageVersion: job.command.kind === 'retry-line' ? job.command.imageVersion : undefined,
        error: 'งานหยุดระหว่างรีสตาร์ต กรุณาตรวจสถานะออเดอร์ก่อนลองอีกครั้ง',
      }))
    }
    if ([...jobs.values()].some(job => job.state === 'running')) this.persist(recovered)
    this.jobs = recovered
    return recovered
  }

  private save(job: ShippingLabelJob) {
    const updated = new Map(this.load())
    const cutoff = new Date(Date.now() - 7 * 86400_000).toISOString()
    for (const [key, entry] of updated) {
      if (entry.resolvedAt ? entry.resolvedAt < cutoff : entry.state === 'completed' && entry.updatedAt < cutoff) updated.delete(key)
    }
    const key = orderKey(job)
    if (job.state === 'queued') updated.delete(key)
    updated.set(key, job)
    this.persist(updated)
    this.jobs = updated
  }

  private persist(jobs: Map<string, ShippingLabelJob>) {
    fs.mkdirSync(path.dirname(this.filename), { recursive: true })
    const temporary = `${this.filename}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temporary, JSON.stringify([...jobs.values()]), { flag: 'wx', mode: 0o600 })
      fs.renameSync(temporary, this.filename)
    } finally {
      fs.rmSync(temporary, { force: true })
    }
  }

  private schedule(delay = 0) {
    if (this.stopped || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      try { this.pump() } catch (error) {
        console.error('Could not load or update shipping label queue', error instanceof Error ? error.message : 'Unknown error')
        this.schedule(3000)
      }
    }, delay)
    this.timer.unref()
  }

  private pump() {
    for (const job of this.load().values()) {
      if (this.activeAccounts.size >= 2) break
      if (job.state !== 'queued' || this.activeAccounts.has(job.accountId)) continue
      const running = { ...job, state: 'running', updatedAt: new Date().toISOString() } as const
      this.save(running)
      this.activeAccounts.add(running.accountId)
      void this.run(running)
    }
  }

  private finish(job: ShippingLabelJob, result: ShippingLabelJobResult): ShippingLabelJob {
    return { ...job, ...result, state: result.error ? 'failed' : 'completed', updatedAt: new Date().toISOString() }
  }

  private async run(job: ShippingLabelJob) {
    let result: ShippingLabelJobResult
    try { result = await this.execute(job) } catch (error) {
      let known: ShippingLabelJobResult | undefined
      try { known = this.recover(job) } catch { /* Keep the original error. */ }
      result = {
        ...known,
        imageVersion: known?.imageVersion ?? (job.command.kind === 'retry-line' ? job.command.imageVersion : undefined),
        error: error instanceof ShippingLabelError ? error.message : 'ทำงานไม่สำเร็จ กรุณาตรวจสถานะแล้วลองอีกครั้ง',
        issue: error instanceof ShippingLabelError ? error.issue : undefined,
        photoKey: error instanceof ShippingLabelError ? error.photoKey : undefined,
      }
      if (!(error instanceof ShippingLabelError)) {
        console.error('Shipping label job failed:', job.accountId, job.orderId, error instanceof Error ? error.name : 'Unknown error')
      }
    }
    const finished = this.finish(job, result)
    try { this.save(finished) } catch (error) {
      // Keep showing the outcome in this process and never repeat the side effect because a disk write failed.
      this.jobs?.set(orderKey(job), finished)
      console.error('Could not persist shipping label job result:', job.id, error)
    } finally {
      this.activeAccounts.delete(job.accountId)
      this.schedule()
    }
  }
}
