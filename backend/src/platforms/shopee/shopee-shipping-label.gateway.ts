import type { Locator, Page, Response } from 'playwright'
import type { OrderItem, OrderShipping } from '../../domain/entities.js'
import { ShippingLabelError, type PickupOption, type PickupSelection, type ShippingLabelGateway } from '../../domain/shipping-label.js'
import type { ShopeeAuthGateway } from './shopee-auth.gateway.js'
import { isShopeePackingPhoto } from './shopee-packing-photo.js'

const sellerCentre = 'https://seller.shopee.co.th'
const printLabel = 'พิมพ์ใบปะหน้าพัสดุ'
const carrierNames = new Map([['spx', 'SPX Express'], ['flash', 'Flash Express'], ['express', 'Express Delivery']])
const confirm = 'ยืนยัน'
const datePattern = /^\d{2}[-/]\d{2}[-/]\d{4}(?:\s+\S+)?$/u
const bookedPickupPattern = /^รับพัสดุในวันที่\s*(\d{2}[-/]\d{2}[-/]\d{4})$/u
const timePattern = /^\d{2}:\d{2}\s*[-–]\s*\d{2}:\d{2}$/u
const controlTimeout = 7000
const labelPreparationTimeout = 30000
const pdfFrameSelector = 'iframe[type="application/pdf"][src^="blob:"]'

class OrderActionUnavailable extends ShippingLabelError {}
class OrderNotFound extends ShippingLabelError {}

function button(page: Page | Locator, label: string) {
  return page.getByRole('button', { name: label, exact: true }).or(page.getByRole('link', { name: label, exact: true }))
}

async function exactAction(scope: Page | Locator, label: string) {
  const semantic = button(scope, label).filter({ visible: true })
  return await semantic.count() ? semantic : scope.getByText(label, { exact: true }).filter({ visible: true })
}

function containingAction(anchor: Locator, label: string) {
  return anchor.locator('xpath=ancestor::*[.//*[normalize-space(.)=' + JSON.stringify(label) + ']][1]')
}

function orderPattern(orderId: string) {
  if (!/^[a-z0-9]+$/i.test(orderId)) throw new ShippingLabelError('เลขคำสั่งซื้อไม่ถูกต้อง', 400)
  return new RegExp(`(?:^#?|หมายเลขคำสั่งซื้อ\\s*[:#]?\\s*)${orderId}$`, 'i')
}

async function browserStep<T>(message: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ShippingLabelError) throw error
    throw new ShippingLabelError(message, 502)
  }
}

async function orderAction(page: Page, orderId: string, ...labels: string[]): Promise<{ action: Locator; label: string; card: Locator }> {
  const match = page.getByText(orderPattern(orderId)).filter({ visible: true })
  const otherOrder = new RegExp(`หมายเลขคำสั่งซื้อ\\s*[:#]?\\s*(?!${orderId}\\b)[a-z0-9]{10,25}\\b`, 'i')
  const choices = labels.map(label => {
    const card = containingAction(match, label).filter({ hasNotText: otherOrder, visible: true })
    return { label, card, visible: card.getByText(label, { exact: true }).filter({ visible: true }) }
  })
  try {
    await choices.map(choice => choice.visible).reduce((all, choice) => all.or(choice)).first().waitFor({ timeout: controlTimeout })
  } catch {
    throw new OrderActionUnavailable(`ไม่พบปุ่ม “${labels.join('” หรือ “')}” ของออเดอร์นี้ใน Shopee`)
  }
  for (const { label, card, visible } of choices) {
    if (!(await visible.count())) continue
    if (await card.count() !== 1) throw new ShippingLabelError('พบหลายการ์ดที่ตรงกับออเดอร์ใน Shopee')
    const action = await exactAction(card, label)
    if (await action.count() !== 1) throw new ShippingLabelError('ปุ่มของออเดอร์นี้ใน Shopee ไม่ชัดเจน')
    return { action, label, card }
  }
  throw new OrderActionUnavailable('ปุ่มของออเดอร์นี้ใน Shopee เปลี่ยนระหว่างค้นหา กรุณาลองใหม่')
}

async function optionsFor(page: Page, form: Locator, pattern: RegExp, read: (choices: string[]) => Promise<void>) {
  const field = form.getByText(pattern).filter({ visible: true })
  if (await field.count() !== 1) throw new ShippingLabelError('เปิดตัวเลือกวันหรือเวลานัดรับจาก Shopee ไม่ได้')
  const current = (await field.innerText()).trim()
  await field.click({ timeout: controlTimeout })
  const menu = page.getByRole('option').filter({ hasText: pattern, visible: true })
  const values = await menu.count() ? menu : page.getByText(pattern).filter({ visible: true })
  const choices = [...new Set((await values.allInnerTexts()).map(value => value.trim()))]
  if (!choices.length) throw new ShippingLabelError('Shopee ยังไม่มีตัวเลือกนัดรับ')
  await read(choices)
  return current
}

async function selectOption(page: Page, form: Locator, value: string, pattern: RegExp) {
  await optionsFor(page, form, pattern, async choices => {
    if (!choices.includes(value)) throw new ShippingLabelError('ตัวเลือกนัดรับเปลี่ยนแล้ว กรุณาโหลดช่วงเวลาและเลือกใหม่')
    const semantic = page.getByRole('option', { name: value, exact: true }).filter({ visible: true })
    const option = await semantic.count() === 1 ? semantic : page.getByText(value, { exact: true }).filter({ visible: true }).last()
    await option.click({ timeout: controlTimeout })
  })
}

export class ShopeeShippingLabelGateway implements ShippingLabelGateway {
  constructor(private auth: ShopeeAuthGateway) {}

  packingPhotoUrl(item: OrderItem) {
    return isShopeePackingPhoto(item.imageUrl) ? item.imageUrl : undefined
  }

  presentation(shipping: OrderShipping) {
    const express = shipping.carrier === 'express'
    return {
      carrierName: carrierNames.get(shipping.carrier) ?? shipping.carrier,
      requiresPickupSlot: express,
      packingTextPrefix: express ? ['นัดรับ', 'ไรเดอร์มารับ'] : [],
      arrangeActionLabel: express ? 'ยืนยันนัดรับและทำใบปะหน้า' : 'ยืนยัน Drop Off และทำใบปะหน้า',
    }
  }

  blockReason(shipping: OrderShipping) {
    if (shipping.multiplePackages) return 'ออเดอร์นี้มีหลายพัสดุ กรุณาจัดการใบปะหน้าใน Seller Centre'
    if (!shipping.arranged && shipping.carrier !== 'express' && shipping.pickupOnly) {
      return 'Shopee มีเฉพาะ Pickup สำหรับออเดอร์นี้ กรุณาจัดการใน Seller Centre'
    }
  }

  async pickupOptions(orderId: string, shipping: OrderShipping) {
    if (shipping.carrier !== 'express' || shipping.arranged) return { arranged: shipping.arranged, options: [] }
    return { arranged: false, options: await this.readPickupOptions(orderId) }
  }

  getDocument(orderId: string, shipping: OrderShipping, pickup: PickupSelection | undefined,
    beforeConfirm: () => void, onPickupDate?: (date: string) => void) {
    return shipping.arranged
      ? this.withPage(page => this.printExistingOrder(page, orderId, shipping.carrier === 'express', onPickupDate))
      : this.arrange(orderId, shipping, pickup, beforeConfirm, onPickupDate)
  }

  private async readPickupOptions(orderId: string): Promise<PickupOption[]> {
    return this.withPage(async page => {
      await this.findOrder(page, orderId)
      const { action } = await orderAction(page, orderId, 'นัดรับสินค้า')
      await action.click({ timeout: controlTimeout })
      const form = await this.pickupForm(page)
      const dates: string[] = []
      const currentDate = await optionsFor(page, form, datePattern, async choices => { dates.push(...choices) })
      await form.getByText('วันเข้ารับสินค้า', { exact: true }).click()
      const options: PickupOption[] = []
      for (const date of dates) {
        if (date !== currentDate || options.length) await selectOption(page, form, date, datePattern)
        const time = form.getByText(timePattern).filter({ visible: true })
        if (!await time.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
          options.push({ date, times: [] })
          continue
        }
        await optionsFor(page, form, timePattern, async times => { options.push({ date, times }) })
        await form.getByText('ช่วงเวลา', { exact: true }).click()
      }
      return options
    })
  }

  private async arrange(
    orderId: string,
    shipping: OrderShipping,
    selection: PickupSelection | undefined,
    beforeConfirm: () => void,
    onPickupDate?: (date: string) => void,
  ) {
    return this.withPage(async page => {
      await this.findOrder(page, orderId)
      const express = shipping.carrier === 'express'
      const { action, label } = express
        ? await orderAction(page, orderId, 'นัดรับสินค้า')
        : await orderAction(page, orderId, printLabel, 'จัดส่งสินค้า')
      if (label === printLabel) return this.print(page, action, orderId)
      let form: Locator
      let pickupAction: Locator | undefined
      if (express) {
        if (!selection) throw new ShippingLabelError('เลือกวันและช่วงเวลานัดรับก่อนยืนยัน', 400)
        pickupAction = action
        await pickupAction.click({ timeout: controlTimeout })
        form = await this.pickupForm(page)
        await selectOption(page, form, selection.date, datePattern)
        await selectOption(page, form, selection.time, timePattern)
        if (await form.getByText(selection.date, { exact: true }).filter({ visible: true }).count() !== 1 ||
            await form.getByText(selection.time, { exact: true }).filter({ visible: true }).count() !== 1) {
          throw new ShippingLabelError('Shopee ยังไม่แสดงวันและช่วงเวลาที่เลือก กรุณาตรวจนัดรับก่อนยืนยัน')
        }
      } else {
        await action.click({ timeout: controlTimeout })
        const dropOff = page.getByText('ฉันจะจัดส่งเอง', { exact: true })
        try {
          await dropOff.waitFor({ timeout: controlTimeout })
        } catch {
          throw new ShippingLabelError('Shopee ไม่มีตัวเลือก Drop Off สำหรับออเดอร์นี้ กรุณาจัดการใน Seller Centre')
        }
        form = containingAction(dropOff, confirm)
        if (!await form.getByText(orderPattern(orderId)).filter({ visible: true }).first().isVisible()) {
          throw new ShippingLabelError('เลขคำสั่งซื้อในกล่องจัดส่งของ Shopee ไม่ตรงกับที่เลือก')
        }
        await dropOff.click({ timeout: controlTimeout })
      }
      const confirmation = await exactAction(form, confirm)
      if (await confirmation.count() !== 1 || !await confirmation.isEnabled()) {
        throw new ShippingLabelError('ปุ่มยืนยันจัดส่งใน Shopee ยังไม่พร้อม')
      }
      beforeConfirm()
      await confirmation.click({ timeout: controlTimeout })
      try {
        await browserStep('ยังไม่เห็นผลการยืนยันจัดส่งจาก Shopee กรุณาตรวจสถานะก่อนลองใหม่', async () => {
          await form.waitFor({ state: 'hidden', timeout: 12000 })
          await pickupAction?.waitFor({ state: 'hidden', timeout: 12000 })
        })
      } catch (error) {
        if (!express) throw error
        // Express can be confirmed even while its dialog stays open. The next search is print-only.
      }
      if (!express) {
        try {
          const detail = page.getByText('Drop-off Detail', { exact: true }).filter({ visible: true })
          const scope = containingAction(detail, printLabel)
          await scope.getByText(printLabel, { exact: true }).filter({ visible: true }).first().waitFor({ timeout: labelPreparationTimeout })
          const printAction = await exactAction(scope, printLabel)
          // Wait until Shopee enables printing before starting the popup timeout.
          await printAction.click({ trial: true, timeout: labelPreparationTimeout })
          return await this.print(page, printAction, orderId)
        } catch (error) {
          if (!(error instanceof ShippingLabelError) && !(error instanceof Error && error.name === 'TimeoutError')) throw error
          // The shipment was confirmed. Recover only by searching for its print action.
        }
      }
      return this.printExistingOrder(page, orderId, express, onPickupDate)
    })
  }

  private async printExistingOrder(page: Page, orderId: string, express = false, onPickupDate?: (date: string) => void) {
    const findPrintAction = async () => {
      await this.findOrder(page, orderId)
      const result = await orderAction(page, orderId, ...(express ? ['นัดรับสินค้า', printLabel] : [printLabel]))
      if (result.label !== printLabel) {
        throw new OrderActionUnavailable('Shopee ยังแสดงปุ่มนัดรับสินค้า กรุณาตรวจหรือเลือกเวลานัดรับล่าสุดก่อนดึงใบ')
      }
      if (express && onPickupDate) {
        const label = result.card.getByText(bookedPickupPattern).filter({ visible: true })
        await label.waitFor({ timeout: controlTimeout }).catch(() => {
          throw new OrderActionUnavailable('Shopee ยังไม่แสดงวันนัดรับล่าสุดบนออเดอร์ กรุณาตรวจใน Seller Centre')
        })
        const date = (await label.innerText()).trim().match(bookedPickupPattern)?.[1]
        if (!date) throw new OrderActionUnavailable('อ่านวันนัดรับล่าสุดจาก Shopee ไม่ได้')
        onPickupDate(date.replaceAll('/', '-'))
      }
      return result.action
    }
    const action = await findPrintAction().catch(error => {
      if (!(error instanceof OrderActionUnavailable || error instanceof OrderNotFound)) throw error
      // The order or its print action can take time to appear after confirmation.
      return findPrintAction()
    })
    return this.print(page, action, orderId)
  }

  private async pickupForm(page: Page) {
    const date = page.getByText('วันเข้ารับสินค้า', { exact: true })
    await date.waitFor({ timeout: controlTimeout })
    return containingAction(date, confirm)
  }

  private withPage<T>(operation: (page: Page) => Promise<T>) {
    return this.auth.runInSession(async () => {
      const current = this.auth.getPage()
      if (!current || !this.auth.isActive()) throw new ShippingLabelError('กรุณาเชื่อมบัญชี Shopee ก่อน', 503)
      const page = await current.context().newPage()
      page.setDefaultTimeout(controlTimeout)
      try {
        return await operation(page)
      } finally {
        await page.close().catch(() => {})
      }
    })
  }

  private async findOrder(page: Page, orderId: string) {
    const url = new URL('/portal/sale/order', sellerCentre)
    url.search = new URLSearchParams({ type: 'toship', source: 'all', sort_by: 'ship_by_date_asc' }).toString()
    await browserStep('เปิดหน้ารายการจัดส่งใน Shopee ไม่สำเร็จ', () =>
      page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 15000 }))
    await browserStep('เลือกความเร่งด่วนในการจัดส่งเป็นทั้งหมดใน Shopee ไม่สำเร็จ', async () => {
      const urgency = page.getByText(/^ความเร่งด่วน\s*ในการจัดส่ง$/u).filter({ visible: true })
      const filters = containingAction(urgency, 'ทั้งหมด')
      await filters.getByText('ทั้งหมด', { exact: true }).filter({ visible: true }).click({ timeout: controlTimeout })
    })
    const order = page.getByText(orderPattern(orderId)).filter({ visible: true }).first()
    const search = page.getByPlaceholder('ระบุรหัสคำสั่งซื้อ')
    const searchFailed = 'ค้นหาออเดอร์ในหมวดจัดส่งของ Shopee ไม่สำเร็จ กรุณาซิงก์ข้อมูลล่าสุด'
    await browserStep(searchFailed, async () => {
      await search.fill(orderId)
      await (await exactAction(page, 'ตกลง')).click()
    })
    await order.waitFor({ timeout: controlTimeout }).catch(() => {
      throw new OrderNotFound(searchFailed, 502)
    })
  }

  private async print(page: Page, action: Locator, orderId: string): Promise<Buffer[]> {
    const pdfs: Array<Promise<Buffer | undefined>> = []
    const context = page.context()
    let popup: Page | undefined
    // Subscribe before clicking so an initial navigation to a PDF can be captured.
    const capturePopupPdf = (response: Response) => {
      if (!/application\/pdf/i.test(response.headers()['content-type'] ?? '')) return
      try {
        const owner = response.request().frame().page()
        pdfs.push((async () => {
          const belongsToPrint = owner === page || owner === popup || await owner.opener() === page
          return belongsToPrint ? response.body() : undefined
        })().catch(() => undefined))
      } catch { /* Responses from service workers have no frame. */ }
    }
    context.on('response', capturePopupPdf)
    try {
      const opened = page.waitForEvent('popup', { timeout: 12000 })
      try {
        await browserStep('กดพิมพ์ใบปะหน้าพัสดุใน Shopee ไม่สำเร็จ', () => action.click({ timeout: controlTimeout }))
        popup = await browserStep('กดพิมพ์แล้ว แต่ Shopee ยังไม่เปิดแท็บใบปะหน้า', () => opened)
      } catch (error) {
        void opened.catch(() => {})
        throw error
      }
      const printPage = popup
      await browserStep('Shopee ไม่เปิดหน้าตัวอย่าง /awbprint', () =>
        printPage.waitForURL(url => url.origin === sellerCentre && url.pathname === '/awbprint', { timeout: controlTimeout }))
      await browserStep('Shopee เปิดแท็บแล้ว แต่ตัวอย่างใบปะหน้ายังไม่พร้อมพิมพ์', () =>
        printPage.getByText('พิมพ์เอกสาร', { exact: true }).waitFor({ timeout: 12000 }))
      const frame = printPage.locator(pdfFrameSelector).first()
      const labelText = printPage.getByText(new RegExp(`\\b${orderId}\\b`, 'i')).filter({ visible: true }).first()
      await Promise.any([
        frame.waitFor({ state: 'attached', timeout: 15000 }),
        labelText.waitFor({ timeout: 15000 }),
      ]).catch(() => {})
      // The document displayed by /awbprint is an iframe backed by a PDF blob.
      const embedded = await printPage.evaluate(async selector => {
        const frame = document.querySelector<HTMLIFrameElement>(selector)
        if (!frame || new URL(frame.src).origin !== location.origin) return null
        const response = await fetch(frame.src)
        if (!response.ok) return null
        const pdf = await response.blob()
        if (pdf.type !== 'application/pdf' || pdf.size > 12 * 1024 * 1024) return null
        return new Promise<string | ArrayBuffer | null>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(pdf)
        })
      }, pdfFrameSelector).catch(() => null)
      const documents = (await Promise.all(pdfs)).filter((item): item is Buffer => !!item)
      if (typeof embedded === 'string') {
        const document = Buffer.from(embedded.split(',')[1] ?? '', 'base64')
        if (!documents.some(candidate => candidate.equals(document))) documents.unshift(document)
      }
      if (documents.length) return documents
      // Some print jobs expose HTML instead of a downloadable PDF.
      try {
        const cdp = await context.newCDPSession(popup)
        try {
          const printed = await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true })
          documents.push(Buffer.from(printed.data, 'base64'))
        } finally {
          await cdp.detach()
        }
      } catch {
        throw new ShippingLabelError('Shopee เปิดหน้าพิมพ์แล้ว แต่ยังรับไฟล์ PDF อัตโนมัติไม่ได้')
      }
      return documents
    } finally {
      context.off('response', capturePopupPdf)
      await popup?.close().catch(() => {})
    }
  }
}
