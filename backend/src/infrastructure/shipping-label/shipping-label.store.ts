import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { lineImageLifetimeSeconds, ShippingLabelError } from '../../domain/shipping-label.js'
import type { ShippingLabelRecord } from '../../domain/shipping-label.js'
import { accountIdPattern as accountDirectory, encodedOrderDirectoryName, orderDirectoryName, orderIdFromDirectory } from '../../domain/order-reference.js'

const labelDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok', dateStyle: 'short' })
const dateDirectory = /^\d{4}-\d{2}-\d{2}$/
const imageVersion = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
// Include time between writing the PNG and signing its LINE URL.
const imageArchiveRetentionMs = (lineImageLifetimeSeconds + 3600) * 1000
const imageArchiveFolder = 'line-images'

export class ShippingLabelStore {
  private directories = new Map<string, Map<string, string>>()
  private volumes: Set<string>

  constructor(private root: string, private namesRoot = path.join(root, 'names')) {
    this.volumes = new Set([root, namesRoot].flatMap(folder => {
      const volume = path.resolve(folder).match(/^\/Volumes\/[^/]+/)?.[0]
      return volume ? [volume] : []
    }))
    this.assertAvailable()
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    fs.mkdirSync(namesRoot, { recursive: true, mode: 0o700 })
    const folders = this.subdirectories(root)
    const legacyAccounts = folders.filter(name => name !== 'names' && !dateDirectory.test(name))
    this.moveLegacyNames(legacyAccounts)
    for (const day of folders.filter(name => dateDirectory.test(name)).sort()) {
      const daily = path.join(root, day)
      for (const account of this.subdirectories(daily)) this.indexAccount(account, path.join(daily, account))
    }
    // Continue to read records saved before date folders were introduced.
    for (const account of legacyAccounts) {
      this.indexAccount(account, path.join(root, account, 'orders'))
    }
  }

  assertAvailable() {
    for (const volume of this.volumes) {
      if (!fs.statSync(volume, { throwIfNoEntry: false })?.isDirectory()) {
        throw new ShippingLabelError('ยังเข้า NAS สำหรับใบปะหน้าไม่ได้ กรุณาเชื่อมต่อ NAS แล้วลองใหม่', 503)
      }
    }
  }

  get(accountId: string, orderId: string) {
    const directory = this.directories.get(accountId)?.get(orderId)
    return directory ? this.readJson<ShippingLabelRecord>(path.join(directory, 'label.json')) : undefined
  }

  save(record: ShippingLabelRecord) {
    const { accountId, order: { orderId } } = record
    const prior = this.directories.get(accountId)?.get(orderId)
    const directory = prior && fs.existsSync(path.join(prior, 'label.json'))
      ? prior : this.datedDirectory(accountId, orderId, record.firstCreatedAt)
    this.write(path.join(directory, 'label.json'), JSON.stringify(record))
    this.rememberDirectory(accountId, orderId, directory)
  }

  list(accountIds: string[]) {
    return accountIds.flatMap(accountId =>
      Array.from(this.directories.get(accountId)?.values() ?? []).flatMap(directory => {
        const saved = this.readJson<ShippingLabelRecord>(path.join(directory, 'label.json'))
        return saved ? [saved] : []
      }))
  }

  getNames(accountId: string) {
    return this.readJson<Record<string, string>>(this.nameFile(accountId))
      ?? this.readJson<Record<string, string>>(path.join(this.root, accountId, 'names.json'))
      ?? {}
  }

  rememberName(accountId: string, productId: string, name: string) {
    this.write(this.nameFile(accountId), JSON.stringify({ ...this.getNames(accountId), [productId]: name }))
  }

  copyFrom(sourceRoot: string, accountIds: string[]) {
    if (path.resolve(this.root) === path.resolve(sourceRoot)) return 0
    if (!fs.existsSync(sourceRoot)) return 0

    const marker = path.join(sourceRoot, '.copied-shipping-label-destinations.json')
    const destinations = this.readJson<string[]>(marker) ?? []
    const destination = path.resolve(this.root)
    if (destinations.includes(destination)) return 0

    const source = new ShippingLabelStore(sourceRoot)
    let copied = 0
    for (const accountId of new Set([...accountIds, ...source.directories.keys()])) {
      const oldNames = source.getNames(accountId)
      if (Object.keys(oldNames).length) {
        this.write(this.nameFile(accountId), JSON.stringify({ ...oldNames, ...this.getNames(accountId) }))
      }
      for (const [orderId, directory] of source.directories.get(accountId) ?? []) {
        if (this.get(accountId, orderId)) continue
        const metadata = path.join(directory, 'label.json')
        const record = this.readJson<ShippingLabelRecord>(metadata)
        if (!record) continue
        const sourceDay = path.basename(path.dirname(path.dirname(directory)))
        const stats = fs.statSync(metadata)
        const dest = dateDirectory.test(sourceDay)
          ? this.directoryForDate(sourceDay, accountId, orderId)
          : this.datedDirectory(accountId, orderId, record.firstCreatedAt, stats.birthtimeMs > 0 ? stats.birthtime : stats.mtime)
        for (const extension of ['pdf', 'png']) {
          const from = path.join(directory, `${orderId}.${extension}`)
          if (fs.existsSync(from)) this.write(path.join(dest, path.basename(from)), fs.readFileSync(from))
        }
        const archive = path.join(directory, imageArchiveFolder)
        for (const file of this.archivedImages(archive)) {
          this.write(path.join(dest, imageArchiveFolder, file), fs.readFileSync(path.join(archive, file)))
        }
        // Publish the record after the artifacts can be opened.
        this.write(path.join(dest, 'label.json'), JSON.stringify(record))
        this.rememberDirectory(accountId, orderId, dest)
        copied++
      }
    }
    this.write(marker, JSON.stringify([...destinations, destination]))
    return copied
  }

  hasPdf(accountId: string, orderId: string) {
    return fs.existsSync(this.artifactPath(accountId, orderId, 'pdf'))
  }

  hasImage(accountId: string, orderId: string) {
    return fs.existsSync(this.artifactPath(accountId, orderId, 'png'))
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

  archiveImage(accountId: string, orderId: string, version: string) {
    if (!imageVersion.test(version)) return
    const source = this.artifactPath(accountId, orderId, 'png')
    const archive = path.join(path.dirname(source), imageArchiveFolder)
    const cutoff = Date.now() - imageArchiveRetentionMs
    for (const name of this.archivedImages(archive)) {
      const file = path.join(archive, name)
      const saved = fs.statSync(file, { throwIfNoEntry: false })
      if (saved && saved.mtimeMs <= cutoff) fs.rmSync(file, { force: true })
    }
    const stats = fs.statSync(source, { throwIfNoEntry: false })
    const destination = path.join(archive, `${version}.png`)
    if (stats?.isFile() && stats.mtimeMs > cutoff && !fs.existsSync(destination)) {
      this.write(destination, fs.readFileSync(source))
    }
  }

  archivedImagePath(accountId: string, orderId: string, version: string) {
    if (!imageVersion.test(version)) return
    const latest = this.artifactPath(accountId, orderId, 'png')
    const file = path.join(path.dirname(latest), imageArchiveFolder, `${version}.png`)
    if (fs.existsSync(file)) return file
  }

  private archivedImages(folder: string) {
    try {
      return fs.readdirSync(folder, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.png') && imageVersion.test(path.basename(entry.name, '.png')))
        .map(entry => entry.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return []
    }
  }

  artifactPath(accountId: string, orderId: string, extension: 'png' | 'pdf') {
    const directory = this.directories.get(accountId)?.get(orderId) ?? this.datedDirectory(accountId, orderId)
    return path.join(directory, `${orderId}.${extension}`)
  }

  private nameFile(accountId: string) {
    return path.join(this.namesRoot, `${accountId}.json`)
  }

  private moveLegacyNames(legacyAccounts: string[]) {
    const legacyNames = path.join(this.root, 'names')
    if (path.resolve(legacyNames) === path.resolve(this.namesRoot)) return

    if (fs.existsSync(legacyNames)) {
      for (const entry of fs.readdirSync(legacyNames, { withFileTypes: true })) {
        const accountId = path.basename(entry.name, '.json')
        if (!entry.isFile() || !entry.name.endsWith('.json') || !accountDirectory.test(accountId)) continue
        this.moveNameFile(accountId, path.join(legacyNames, entry.name))
      }
      if (fs.readdirSync(legacyNames).length === 0) fs.rmdirSync(legacyNames)
    }
    for (const accountId of legacyAccounts.filter(name => accountDirectory.test(name))) {
      this.moveNameFile(accountId, path.join(this.root, accountId, 'names.json'))
    }
  }

  private moveNameFile(accountId: string, from: string) {
    const old = this.readJson<Record<string, string>>(from)
    if (!old) return
    const to = this.nameFile(accountId)
    const current = this.readJson<Record<string, string>>(to)
    const merged = { ...old, ...current }
    if (!current || Object.keys(current).length !== Object.keys(merged).length) {
      this.write(to, JSON.stringify(merged))
    }
    // Keep the older file if a name conflicts with a name already in the new folder.
    const moved = this.readJson<Record<string, string>>(to)
    if (moved && Object.entries(old).every(([id, name]) => moved[id] === name)) fs.unlinkSync(from)
  }

  private datedDirectory(accountId: string, orderId: string, timestamp?: string, fallback = new Date()) {
    const date = timestamp ? new Date(timestamp) : fallback
    return this.directoryForDate(labelDate.format(Number.isNaN(date.getTime()) ? fallback : date), accountId, orderId)
  }

  private directoryForDate(day: string, accountId: string, orderId: string) {
    const folder = path.join(this.root, day, accountId)
    const name = orderDirectoryName(orderId)
    const collidesWithLegacyName = name === orderId && /[A-Z]/.test(name) && this.subdirectories(folder)
      .some(sibling => sibling !== name && sibling.toLowerCase() === name.toLowerCase())
    return path.join(folder, collidesWithLegacyName ? encodedOrderDirectoryName(orderId) : name)
  }

  private indexAccount(accountId: string, folder: string) {
    if (!accountDirectory.test(accountId)) return
    for (const name of this.subdirectories(folder)) {
      const orderId = orderIdFromDirectory(name)
      if (!orderId || this.directories.get(accountId)?.has(orderId)) continue
      const directory = path.join(folder, name)
      if (fs.existsSync(path.join(directory, 'label.json'))) this.rememberDirectory(accountId, orderId, directory)
    }
  }

  private rememberDirectory(accountId: string, orderId: string, directory: string) {
    const orders = this.directories.get(accountId) ?? new Map<string, string>()
    orders.set(orderId, directory)
    this.directories.set(accountId, orders)
  }

  private subdirectories(folder: string) {
    try {
      return fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return []
    }
  }

  private readJson<T>(file: string): T | undefined {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  private write(file: string, content: string | Buffer) {
    this.assertAvailable()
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
