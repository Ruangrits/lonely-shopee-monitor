import fs from 'node:fs'
import path from 'node:path'

const cheerPomPom = 'พู่เชียร์ กีฬาสี หนา ฟู หลากสี หนา 40G ราคาต่อคู่(สินค้าพร้อมส่ง)'

function normalizeName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ')
}

export class ProductUnitStore {
  private units: Record<string, string>

  constructor(private readonly filePath: string) {
    this.units = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf-8')) : {}
  }

  get(accountId: string, productName: string): string | undefined {
    const name = normalizeName(productName)
    return this.units[JSON.stringify([accountId, name])] ?? (name === cheerPomPom ? 'คู่' : undefined)
  }

  update(accountId: string, changes: Array<{ productName: string; unit: string }>): void {
    const next = { ...this.units }
    for (const { productName, unit } of changes) {
      const key = JSON.stringify([accountId, normalizeName(productName)])
      if (unit) next[key] = unit
      else delete next[key]
    }

    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const temporaryPath = `${this.filePath}.tmp`
    fs.writeFileSync(temporaryPath, JSON.stringify(next, null, 2))
    fs.renameSync(temporaryPath, this.filePath)
    this.units = next
  }
}
