import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ShopeeAuthGateway } from '../dist/infrastructure/shopee/shopee-auth.gateway.js'
import { CheckAuthUseCase } from '../dist/usecases/check-auth.usecase.js'

test('concurrent auth checks open one session and leave verification in progress', async () => {
  const auth = new ShopeeAuthGateway('fixtures/shop-one')
  const verification = Promise.withResolvers()
  let active = false
  let launches = 0
  let logins = 0
  Object.assign(auth, {
    isActive: () => active,
    launch: async () => { launches++ },
    login: async () => {
      logins++
      return { success: false, needsVerification: true }
    },
    waitForVerification: () => verification.promise,
  })
  const check = new CheckAuthUseCase(auth, 'user', 'password')
  assert.deepEqual(await Promise.all([check.execute(), check.execute()]), [
    { loggedIn: false }, { loggedIn: false },
  ])
  assert.deepEqual(await check.execute(), { loggedIn: false })
  assert.equal(launches, 1)
  assert.equal(logins, 1)

  active = true
  verification.resolve({ success: true })
  assert.deepEqual(await check.execute(), { loggedIn: true })
  assert.equal(launches, 1)
})

test('a session restart waits for its account’s job and still runs if the job fails', async () => {
  const first = new ShopeeAuthGateway('fixtures/shop-one')
  const second = new ShopeeAuthGateway('fixtures/shop-two')
  const release = Promise.withResolvers()
  const started = Promise.withResolvers()
  const job = first.runInSession(async () => {
    started.resolve()
    await release.promise
    throw new Error('print failed')
  })
  const failed = assert.rejects(job, /print failed/)
  await started.promise

  let launches = 0
  first.isActive = () => launches > 0
  first.launch = async () => { launches++ }
  const restarting = new CheckAuthUseCase(first, '', '').execute()
  await second.runInSession(async () => assert.equal(launches, 0))
  release.resolve()
  const [, result] = await Promise.all([failed, restarting])
  assert.deepEqual(result, { loggedIn: true })
  assert.equal(launches, 1)
})
