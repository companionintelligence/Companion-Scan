import { strict as assert } from 'node:assert'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { mountScanOutbox } from '../../../src/ui/scan-outbox-ui.ts'
import type { ScanOutbox, ScanOutboxRecord } from '../../../src/capture/scan-outbox.ts'
import { forgetDestination, primeDestination } from '../../../src/shared/scan-destination.ts'
import { PLACE_ACCESS_ENDED } from '../../../src/shared/place-access.ts'
import { OPEN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'
import { RETRY_HELD_EVENT } from '../../../src/page-upload-queue.ts'

test('the scanner badge counts only this login and cannot reappear after a delayed read across logout', async t => {
  const previousFetch = globalThis.fetch
  const env = globalThis as unknown as { location?: URL }
  const server = 'https://home.example'
  env.location = new URL(server)
  let account = 'A'
  globalThis.fetch = async () => Response.json({ sub: account })
  t.after(() => { forgetDestination(); globalThis.fetch = previousFetch; delete env.location })
  const a = await primeDestination()
  assert.ok(a)
  const doc = new EventTarget()
  const button = { hidden: true, textContent: '', addEventListener() {} }
  const ui = { defaultView: doc, getElementById: () => button } as unknown as Document
  const rows = [
    { state: 'queued', destination: a },
    { state: 'synced', destination: a },
    { state: 'queued', destination: { server, subject: 'B' } },
    { state: 'queued', destination: { server: 'https://other.example', subject: 'A' } },
  ] as ScanOutboxRecord[]
  let notify!: () => void
  let list = async () => rows
  const outbox = { list: () => list(), subscribe(fn: () => void) { notify = fn; return () => {} } } as ScanOutbox
  mountScanOutbox(outbox, () => {}, ui)
  await tick()
  assert.equal(button.textContent, 'Scans on this phone (1)')
  assert.equal(button.hidden, false)
  const pending = Promise.withResolvers<ScanOutboxRecord[]>()
  list = () => pending.promise
  notify()
  doc.dispatchEvent(new Event(PLACE_ACCESS_ENDED))
  assert.equal(button.hidden, true)
  assert.equal(button.textContent, '')
  pending.resolve(rows)
  await tick()
  assert.equal(button.textContent, '')
  forgetDestination()
  account = 'C'
  list = async () => rows
  doc.dispatchEvent(new Event(RETRY_HELD_EVENT))
  await tick()
  assert.equal(button.hidden, true)
  assert.equal(button.textContent, '')
  account = 'B'
  forgetDestination()
  doc.dispatchEvent(new Event(RETRY_HELD_EVENT))
  await tick()
  assert.equal(button.textContent, 'Scans on this phone (1)')
  assert.equal(button.hidden, false)
})

test('the badge counts the scans of a server without accounts while that server is away', async t => {
  const env = globalThis as unknown as { location?: URL, localStorage?: unknown, fetch: typeof fetch }
  const { fetch: previousFetch, localStorage: previousStorage } = env
  const kept = new Map([[OPEN_SERVER_KEY, 'https://home.example']])
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) } }
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  env.location = new URL('https://home.example')
  env.fetch = async () => { throw new TypeError('Failed to fetch') }
  t.after(() => {
    forgetDestination()
    env.fetch = previousFetch
    delete env.location
    Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true, writable: true })
  })
  const button = { hidden: true, textContent: '', addEventListener() {} }
  const ui = { defaultView: new EventTarget(), getElementById: () => button } as unknown as Document
  const rows = [
    { state: 'queued', destination: { server: 'https://home.example', subject: null } },
    { state: 'queued', destination: { server: 'https://home.example', subject: 'A' } },
    { state: 'queued', destination: { server: 'https://other.example', subject: null } },
  ] as ScanOutboxRecord[]
  mountScanOutbox({ list: async () => rows, subscribe: () => () => {} } as unknown as ScanOutbox, () => {}, ui)
  await tick()
  assert.equal(button.textContent, 'Scans on this phone (1)')
  assert.equal(button.hidden, false)
})
