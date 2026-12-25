/**
 * What a first visit's page tells the service worker to keep (src/shared/first-visit-files.ts): the bundle's files it
 * fetched before any worker served it. The worker's half is in tests/unit/node/sw_offline_queue.test.ts.
 *
 * Run: node --no-warnings --test tests/unit/node/first_visit_files.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bundleFiles, KEEP_FILES_MESSAGE, keepFirstVisitFiles, keepRoomForFirstVisitFiles, RESOURCE_TIMING_ROOM } from '../../../src/shared/first-visit-files.ts'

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

test('the page keeps room for more Resource Timing entries than the 250 a browser keeps by default', () => {
  const sizes: number[] = []
  keepRoomForFirstVisitFiles({ setResourceTimingBufferSize: (size: number) => { sizes.push(size) } })
  assert.deepEqual(sizes, [RESOURCE_TIMING_ROOM])
  assert.ok(RESOURCE_TIMING_ROOM > 250)
  // A browser without the call is left as it is.
  keepRoomForFirstVisitFiles({})
})
