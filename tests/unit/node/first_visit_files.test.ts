/**
 * What a first visit's page tells the service worker to keep (src/shared/first-visit-files.ts): the bundle's files it
 * fetched before any worker served it. The worker's half is in tests/unit/node/sw_offline_queue.test.ts.
 *
 * Run: node --no-warnings --test tests/unit/node/first_visit_files.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bundleFiles, KEEP_FILES_MESSAGE, keepFilesStillLoading, keepFirstVisitFiles, keepRoomForFirstVisitFiles, RESOURCE_TIMING_ROOM } from '../../../src/shared/first-visit-files.ts'

const ORIGIN = 'https://scan.test'
const entries = (...names: string[]) => ({ getEntriesByType: (type: string) => (type === 'resource' ? names.map((name) => ({ name })) : []) }) as unknown as Performance

test('the bundle files are the hashed files of this origin the page fetched, each once and without a fragment', () => {
  assert.deepEqual(bundleFiles([
    `${ORIGIN}/assets/main-B0nuhtr8.js`,
    `${ORIGIN}/assets/main-BuEP3vwh.css`,
    `${ORIGIN}/assets/main-B0nuhtr8.js#again`,
    `${ORIGIN}/styles/app.css`,
    `${ORIGIN}/projects`,
    'https://other.test/assets/theirs.js',
    'not an address',
  ], ORIGIN), [`${ORIGIN}/assets/main-B0nuhtr8.js`, `${ORIGIN}/assets/main-BuEP3vwh.css`])
})

test('the worker is sent the files in one message: with none to send, or no worker, nothing is sent', () => {
  const sent: unknown[] = []
  const worker = { postMessage: (message: unknown) => sent.push(message) }
  keepFirstVisitFiles(worker, entries(`${ORIGIN}/assets/main-B0nuhtr8.js`, `${ORIGIN}/index.html`), ORIGIN)
  assert.deepEqual(sent, [{ type: KEEP_FILES_MESSAGE, urls: [`${ORIGIN}/assets/main-B0nuhtr8.js`] }])
  keepFirstVisitFiles(worker, entries(`${ORIGIN}/index.html`), ORIGIN)
  keepFirstVisitFiles(null, entries(`${ORIGIN}/assets/main-B0nuhtr8.js`), ORIGIN)
  assert.equal(sent.length, 1)
})

test('a bundle file asked for before the worker took over and still loading then is named as it ends, for a while', () => {
  const sent: unknown[] = []
  const worker = { postMessage: (message: unknown) => sent.push(message) }
  type Entry = { name: string, startTime: number }
  let deliver!: (entries: Entry[]) => void
  let watching = false
  class Observer {
    constructor(callback: (list: { getEntries: () => Entry[] }) => void) {
      deliver = (entries) => callback({ getEntries: () => entries })
    }
    observe(options: { entryTypes: string[] }) {
      assert.deepEqual(options.entryTypes, ['resource'])
      watching = true
    }
    disconnect() {
      watching = false
    }
  }
  let stop!: () => void
  keepFilesStillLoading(worker, 100, Observer as unknown as typeof PerformanceObserver, ORIGIN, (then) => { stop = then })
  assert.equal(watching, true)
  deliver([
    { name: `${ORIGIN}/assets/late-7a7a.js`, startTime: 90 },
    // Asked for once the worker was in charge: it passed through the worker, which kept it.
    { name: `${ORIGIN}/assets/served-1b1b.js`, startTime: 110 },
    { name: `${ORIGIN}/scans/1/thumbnail.jpg`, startTime: 50 },
  ])
  assert.deepEqual(sent, [{ type: KEEP_FILES_MESSAGE, urls: [`${ORIGIN}/assets/late-7a7a.js`] }])
  deliver([{ name: `${ORIGIN}/assets/served-2c2c.js`, startTime: 120 }])
  assert.equal(sent.length, 1, 'nothing to name: nothing is sent')
  stop()
  assert.equal(watching, false)
  // No worker, or a browser with no PerformanceObserver: nothing is watched.
  watching = false
  keepFilesStillLoading(null, 100, Observer as unknown as typeof PerformanceObserver, ORIGIN, () => {})
  keepFilesStillLoading(worker, 100, null, ORIGIN, () => {})
  assert.equal(watching, false)
})

test('the page keeps room for more Resource Timing entries than the 250 a browser keeps by default', () => {
  const sizes: number[] = []
  keepRoomForFirstVisitFiles({ setResourceTimingBufferSize: (size: number) => { sizes.push(size) } })
  assert.deepEqual(sizes, [RESOURCE_TIMING_ROOM])
  assert.ok(RESOURCE_TIMING_ROOM > 250)
  // A browser without the call is left as it is.
  keepRoomForFirstVisitFiles({})
})
