import fs from 'node:fs'
import path from 'node:path'
import productUnitDefaults from '../config/product-unit-defaults.json' with { type: 'json' }

function normalizeName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ')
}

function mapDefaultUnits(units: Record<string, string>) {
  return new Map(Object.entries(units).map(([name, unit]) => [normalizeName(name), unit]))
}

const defaultUnits = mapDefaultUnits(productUnitDefaults.common)
const accountDefaultUnits = new Map(
  Object.entries(productUnitDefaults.byAccount).map(([accountId, units]) => [accountId, mapDefaultUnits(units)]),
)

export class ProductUnitStore {
  private units: Record<string, string>

  constructor(private readonly filePath: string) {
    this.units = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf-8')) : {}
  }

  get(accountId: string, productName: string): string | undefined {
    const name = normalizeName(productName)
    return this.units[JSON.stringify([accountId, name])]
      ?? accountDefaultUnits.get(accountId)?.get(name)
      ?? defaultUnits.get(name)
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
