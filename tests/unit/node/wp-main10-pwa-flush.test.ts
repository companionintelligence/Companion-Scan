/**
 * MAIN10-3: a read-only scanner tab must not flush the offline upload queue.
 *
 * src/pwa.ts cannot be imported under node (it reads import.meta.env), so these
 * checks read the source, the same way the other wp-main tests do.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const pwa = readFileSync(new URL('../../../src/pwa.ts', import.meta.url), 'utf8')
const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')

test('source shape: MAIN10-3 registerPWA takes an option that defaults to flushing', () => {
  assert.match(pwa, /export function registerPWA\(options: \{ flushQueue\?: boolean, withoutWorker\?: \(\) => void \} = \{\}\): void/)
  assert.match(pwa, /const flushQueue = options\.flushQueue !== false/)
})

test('source shape: MAIN10-3 the online listener and the first flush sit behind the option', () => {
  assert.match(pwa, /if \(flushQueue\) \{\s*window\.addEventListener\('online', flush\)\s*flush\(\)\s*\}/)
})

test('source shape: MAIN10-3 the scanner passes flushQueue false only when its tab is read-only', () => {
  assert.match(main, /registerPWA\(\{ flushQueue: !readOnlyScanner, withoutWorker: runQueueHere \}\)/)
})

/** registerPWA() itself, with the page's globals given: src/pwa.ts cannot be imported here (it reads import.meta.env). */
async function registerIn(
  world: {
    secure?: boolean,
    online?: (() => void)[],
    worker?: {
      register: () => Promise<unknown>,
      existing?: object,
      /** The worker in charge of the page, read each time the page asks, so a test can set it once the page is taken over. */
      controller?: object,
      ready?: Promise<{ active: object | null }>,
      /** Filled with the listeners the page adds to navigator.serviceWorker, by event type. */
      listeners?: Map<string, () => void>,
    },
  },
  forget: () => Promise<number> = async () => 0,
  keep: (worker: object | null) => void = () => {},
  room: () => void = () => {},
  still: (worker: object | null) => void = () => {},
): Promise<number> {
  const from = pwa.indexOf('export function registerPWA(')
  const body = stripTypeScriptTypes(pwa.slice(from, pwa.indexOf('\n}\n', from) + 3))
    .replace('export function', 'function')
    .replaceAll('import.meta.env.VITE_DISABLE_PWA', 'false')
  const navigator = world.worker
    ? {
        serviceWorker: {
          register: world.worker.register,
          getRegistration: async () => world.worker?.existing,
          addEventListener: (type: string, listener: () => void) => { world.worker?.listeners?.set(type, listener) },
          get controller() { return world.worker?.controller ?? null },
          ready: world.worker.ready ?? new Promise(() => {}),
        },
      }
    : {}
  const window = { isSecureContext: world.secure !== false, addEventListener: (event: string, fn: () => void) => {
    if (event === 'online') world.online?.push(fn)
  } }
  const run = new Function('window', 'navigator', 'document', 'whenPageLoaded', 'showQueueNotice', 'SW_SYNC_TAG', 'console', 'forgetFramesFromBeforeLaunch',
    'keepFirstVisitFiles', 'keepRoomForFirstVisitFiles', 'keepFilesStillLoading', `${body}\nreturn registerPWA`)(window, navigator, {},
    (_w: object, _d: object, then: () => void) => then(), () => {}, 'sync', { warn: () => {} }, forget, keep, room, still) as
    (options: { withoutWorker: () => void }) => void
  let told = 0
  run({ withoutWorker: () => { told++ } })
  await turns()
  return told
}

async function turns(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve))
}

test('the page runs the upload queue itself only where no service worker will', async () => {
  const refuses = async () => { throw new Error('SecurityError: the certificate is not trusted') }
  const registers = async () => ({ active: null })
  assert.equal(await registerIn({}), 1, 'no support for workers')
  assert.equal(await registerIn({ secure: false, worker: { register: registers } }), 1, 'a page that is not secure')
  assert.equal(await registerIn({ worker: { register: refuses } }), 1, 'registration failed and none is there')
  assert.equal(await registerIn({ worker: { register: refuses, existing: {} } }), 0, 'an earlier visit\'s worker still runs the queue')
  assert.equal(await registerIn({ worker: { register: registers } }), 0, 'the worker runs it')
  // A browser that blocks workers answers with no registration at all: that is a registration that failed, and no error
  // is left for the page to report.
  const online: (() => void)[] = []
  assert.equal(await registerIn({ online, worker: { register: async () => undefined } }), 1, 'workers blocked')
  assert.equal(online.length, 0, 'a failed registration must not leave a broken flush listener on reconnect')
  assert.equal(await registerIn({ online, worker: { register: registers } }), 0)
  assert.equal(online.length, 1, 'successful registration retains online flushing')
})

test('the camera frames an earlier build queued are deleted by the page before anything is told to send the queue', async () => {
  // The worker in charge may be that build's, which sends what it queued when told to flush, and knows no way to be
  // asked to delete it.
  const order: string[] = []
  let deleted!: () => void
  const worker = { postMessage: (message: { type: string }) => order.push(message.type) }
  const registration = { active: worker, sync: { register: async () => { order.push('sync') } } }
  await registerIn({ worker: { register: async () => registration } }, () => new Promise((resolve) => {
    order.push('deleting')
    deleted = () => { order.push('deleted'); resolve(3) }
  }))
  assert.deepEqual(order, ['deleting'], 'neither told to flush nor given a sync while it deletes')
  deleted()
  await turns()
  assert.deepEqual(order, ['deleting', 'deleted', 'flushQueue', 'sync'])
})

test('a page no worker served tells the worker the bundle files it fetched once the worker is active: a served page does not', async () => {
  const active = { postMessage: () => {} }
  const ready = Promise.resolve({ active })
  const registers = async () => ({ active: null })
  const told: Array<object | null> = []
  assert.equal(await registerIn({ worker: { register: registers, ready } }, undefined, (worker) => told.push(worker)), 0)
  assert.deepEqual(told, [active], 'a first visit: the worker that became active is told')
  told.length = 0
  await registerIn({ worker: { register: registers, ready, controller: {} } }, undefined, (worker) => told.push(worker))
  assert.deepEqual(told, [], 'a worker served this page and kept its files as it answered them')
  // Read before registering: the worker takes the page over once it is active.
  assert.match(pwa, /const unserved = !navigator\.serviceWorker\.controller\s*navigator\.serviceWorker\.register\('\/sw\.js'/)
})

test('a page no worker served tells the worker again once it is taken over: a file fetched while the worker activated is named too', async () => {
  const active = { postMessage: () => {} }
  const ready = Promise.resolve({ active })
  const listeners = new Map<string, () => void>()
  const told: Array<object | null> = []
  const watched: Array<object | null> = []
  const worker: { register: () => Promise<unknown>, ready: typeof ready, listeners: typeof listeners, controller?: object } =
    { register: async () => ({ active: null }), ready, listeners }
  await registerIn({ worker }, undefined, (named) => told.push(named), undefined, (still) => watched.push(still))
  assert.deepEqual(told, [active], 'told once the worker is active')
  assert.deepEqual(watched, [], 'nothing is watched before the worker is in charge')
  worker.controller = active
  listeners.get('controllerchange')!()
  await turns()
  assert.deepEqual(told, [active, active], 'and again once it is in charge')
  assert.deepEqual(watched, [active], 'a file still loading as it took over is named to the worker in charge as it ends')
  listeners.clear()
  await registerIn({ worker: { register: async () => ({ active: null }), ready, listeners, controller: {} } })
  assert.equal(listeners.has('controllerchange'), false, 'a page a worker served waits for nothing')
})

test('a page no worker served makes room for all its Resource Timing entries before any file is named: a served page does not', async () => {
  let made = 0
  await registerIn({ worker: { register: async () => ({ active: null }) } }, undefined, undefined, () => { made++ })
  assert.equal(made, 1)
  await registerIn({ worker: { register: async () => ({ active: null }), controller: {} } }, undefined, undefined, () => { made++ })
  assert.equal(made, 1)
})
