import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ShippingLabelRecord } from '../../domain/shipping-label.js'

export class ShippingLabelStore {
  constructor(private root: string) {}

  get(accountId: string, orderId: string) {
    return this.readJson<ShippingLabelRecord>(path.join(this.directory(accountId, orderId), 'label.json'))
  }

  save(record: ShippingLabelRecord) {
    this.write(path.join(this.directory(record.accountId, record.order.orderId), 'label.json'), JSON.stringify(record))
  }

  list(accountIds: string[]) {
    return accountIds.flatMap(accountId => {
      const dir = path.join(this.root, accountId, 'orders')
      if (!fs.existsSync(dir)) return []
      return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        if (!entry.isDirectory()) return []
        const saved = this.get(accountId, entry.name)
        return saved ? [saved] : []
      })
    })
  }

  getNames(accountId: string) {
    return this.readJson<Record<string, string>>(path.join(this.root, accountId, 'names.json')) ?? {}
  }

  rememberName(accountId: string, productId: string, name: string) {
    this.write(path.join(this.root, accountId, 'names.json'), JSON.stringify({ ...this.getNames(accountId), [productId]: name }))
  }

  hasPdf(accountId: string, orderId: string) {
    return fs.existsSync(this.artifactPath(accountId, orderId, 'pdf'))
  }

  readPdf(accountId: string, orderId: string) {
    return fs.readFileSync(this.artifactPath(accountId, orderId, 'pdf'))
  }

  savePdf(accountId: string, orderId: string, pdf: Buffer) {
    this.write(this.artifactPath(accountId, orderId, 'pdf'), pdf)
  }

  saveImage(accountId: string, orderId: string, image: Buffer) {
    this.write(this.artifactPath(accountId, orderId, 'png'), image)
  }

  artifactPath(accountId: string, orderId: string, extension: 'png' | 'pdf') {
    return path.join(this.directory(accountId, orderId), `${orderId}.${extension}`)
  }

  private directory(accountId: string, orderId: string) {
    return path.join(this.root, accountId, 'orders', orderId)
  }

  private readJson<T>(file: string): T | undefined {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  private write(file: string, content: string | Buffer) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' })
      fs.renameSync(temp, file)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
}
