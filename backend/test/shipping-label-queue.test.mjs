import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import express from 'express'
import { ShippingLabelError } from '../dist/domain/shipping-label.js'
import { ShippingLabelQueue } from '../dist/infrastructure/shipping-label/shipping-label-queue.js'
import { createShippingLabelJobRoutes } from '../dist/routes/shipping-label.routes.js'

const draft = { lines: [{ name: 'ชุดไทย', options: '' }], text: 'ชุดไทย' }
const command = { kind: 'generate', draft, intent: 'arrange' }
const input = (accountId, orderId) => ({ id: randomUUID(), accountId, accountName: accountId, orderId, command })

function jobFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-label-job-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'jobs.json')
}

async function waitFor(check) {
  const until = Date.now() + 2500
  while (!check()) {
    if (Date.now() >= until) throw new Error('Shipping label job did not reach the expected state')
    await delay(10)
  }
}

test('accepts work without waiting, dedupes an order and runs distinct shops in parallel', async t => {
  const started = []
  const gates = new Map()
  const filename = jobFile(t)
  const queue = new ShippingLabelQueue(filename, async job => {
    started.push(job.orderId)
    await new Promise(resolve => gates.set(job.orderId, resolve))
    if (job.orderId === 'A1') throw new ShippingLabelError('ข้อความเกินใบปะหน้า', 422)
    return { hasPdf: true, imageVersion: randomUUID(), lineAccepted: true }
  }, () => undefined)
  t.after(() => { queue.stop(); for (const resolve of gates.values()) resolve() })
  const app = express()
  app.use(express.json())
  app.use('/jobs', createShippingLabelJobRoutes(queue, id => id))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = 'http://127.0.0.1:' + server.address().port + '/jobs'
  const enqueue = async (account, orderId, requestId = randomUUID()) => {
    const response = await fetch(url + '/' + account + '/' + orderId, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...draft, kind: 'generate', intent: 'arrange', requestId }),
    })
    assert.equal(response.status, 202)
    return response.json()
  }
  const first = await enqueue('one', 'A1')
  assert.equal(first.state, 'queued')
  assert.equal((await enqueue('one', 'A1')).id, first.id)
  await enqueue('one', 'A2')
  await enqueue('two', 'B1')
  await waitFor(() => started.length === 2)
  assert.deepEqual(started, ['A1', 'B1'])
  assert.equal(queue.get('one', 'A2').state, 'queued')
  gates.get('A1')()
  await waitFor(() => started.includes('A2'))
  assert.equal(queue.get('one', 'A1').error, 'ข้อความเกินใบปะหน้า')
  const detail = await fetch(url + '/one/A1').then(r => r.json())
  assert.deepEqual(detail.draft, draft)
  for (const id of ['A2', 'B1']) gates.get(id)()
  await waitFor(() => queue.list().filter(job => job.state === 'completed').length === 2)
  assert.equal((await enqueue('one', 'A1', first.id)).state, 'failed')
  assert.equal(started.filter(id => id === 'A1').length, 1)
  const resolve = requestId => fetch(url + '/one/A1', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'resolve', requestId }),
  })
  assert.equal((await resolve(randomUUID())).status, 409)
  assert.equal((await resolve(first.id)).status, 200)
  assert.equal((await resolve(first.id)).status, 200)
  assert.equal(queue.list().some(job => job.id === first.id), false)
  assert.equal((await fetch(url + '/one/A1')).status, 404)
  const reopened = new ShippingLabelQueue(filename, async () => assert.fail('Resolved jobs must never be retried'), () => undefined)
  assert.equal(reopened.list().some(job => job.id === first.id), false)
  assert.equal(reopened.get('one', 'A1').error, 'ข้อความเกินใบปะหน้า')
})

test('restores queued jobs and reconciles work interrupted by a restart without running it again', async t => {
  const filename = jobFile(t)
  const timestamp = new Date().toISOString()
  const interrupted = { ...input('one', 'A1'), state: 'running', queuedAt: timestamp, updatedAt: timestamp }
  const queued = { ...input('one', 'A2'), state: 'queued', queuedAt: timestamp, updatedAt: timestamp }
  fs.writeFileSync(filename, JSON.stringify([interrupted, queued]))
  const executed = []
  const imageVersion = randomUUID()
  const queue = new ShippingLabelQueue(filename, async job => {
    executed.push(job.orderId)
    return { lineAccepted: true }
  }, job => job.orderId === 'A1' ? { hasPdf: true, imageVersion, error: 'ส่ง LINE ไม่สำเร็จ' } : undefined)
  t.after(() => queue.stop())
  queue.start()
  await waitFor(() => queue.get('one', 'A2').state === 'completed')
  assert.deepEqual(executed, ['A2'])
  const failed = queue.get('one', 'A1')
  assert.equal(failed.state, 'failed')
  assert.equal(failed.imageVersion, imageVersion)
  assert.equal(JSON.parse(fs.readFileSync(filename, 'utf8'))[0].state, 'failed')
})
