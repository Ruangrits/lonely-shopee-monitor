import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { OrderSnapshot, OrderSnapshotStore } from '../usecases/fetch-orders.usecase.js'

export class FileOrderSnapshotStore implements OrderSnapshotStore {
  constructor(private filename: string) {}

  read(): OrderSnapshot | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.filename, 'utf8')) as OrderSnapshot
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Could not read cached orders', path.basename(this.filename))
    }
  }

  save(snapshot: OrderSnapshot) {
    fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 })
    const temp = `${this.filename}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temp, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' })
      fs.renameSync(temp, this.filename)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
}
