import type { ScrapeResult } from './entities.js'

export interface OrderGateway {
  fetchAll(): Promise<ScrapeResult>
}
export interface Scheduler {
  start(callback: () => void | Promise<void>, intervalMs: number): void
  stop(): void
  setInterval(intervalMs: number): void
  isRunning(): boolean
  getIntervalMs(): number
}
