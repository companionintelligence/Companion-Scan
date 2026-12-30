/**
 * When a thing was found (#912). A photo's finds carry the camera's clock in `captureTimestamp`: milliseconds since the
 * page started in 8th Wall and WebXR, seconds on the device's clock in the phone apps. A tag placed by hand and an object
 * of the room setup carry Date.now() there. sharePhoto (src/spatial/resolver.ts) tells one photo from another by that
 * field, so it stays as it is, and `foundAt` holds the time of day for all three. detectionFoundAt reads it, and reads
 * what an earlier build saved without it. The walk's Things (footprint_walk.test.ts), the camera's names
 * (wp-ar-run-views.test.ts) and the session summary (here) order or print by it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/thing_found_time.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { exportSessionSummary } from '../../../src/export/summary.ts'
import { DetectionStore } from '../../../src/scene/store.ts'
import { detectionFoundAt, newestFoundFirst } from '../../../src/ui/detection-facts.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'

/** A time of day on 28 December 2026, in milliseconds on the wall clock. */
const at = (time: string): number => Date.parse(`2026-12-28T${time}Z`)

function thing(label: string, over: Partial<WorldDetection>): WorldDetection {
  return {
    label,
    confidence: 0.9,
    description: '',
    bbox: [0.4, 0.4, 0.6, 0.6],
    worldPos: { x: 0, y: 0, z: -2 },
    worldRot: { x: 0, y: 0, z: 0, w: 1 },
    observations: [],
    ...over,
  } as WorldDetection
}

test('detectionFoundAt: foundAt where a record has it, whatever made it', () => {
  assert.equal(detectionFoundAt(thing('counter', { captureTimestamp: 15_010, foundAt: at('17:09:36') })), at('17:09:36'))
  assert.equal(detectionFoundAt(thing('Lamp', { origin: 'user', captureTimestamp: at('17:09:29'), foundAt: at('17:09:29') })), at('17:09:29'))
  // A phone app's photo: seconds since the device started.
  assert.equal(detectionFoundAt(thing('chair', { origin: 'vision', captureTimestamp: 351_207.25, foundAt: at('17:10:02') })), at('17:10:02'))
})

test('detectionFoundAt: an earlier build\'s record has a time of day only if a person placed it or the room setup gave it', () => {
  assert.equal(detectionFoundAt(thing('Lamp', { origin: 'user', captureTimestamp: at('17:09:29') })), at('17:09:29'))
  assert.equal(detectionFoundAt(thing('table', { origin: 'scene', captureTimestamp: at('17:08:00') })), at('17:08:00'))
  assert.equal(detectionFoundAt(thing('sofa', { captureTimestamp: 15_010 })), null, 'a photo\'s find: the camera\'s clock is no time of day')
  assert.equal(detectionFoundAt(thing('sofa', { origin: 'vision', captureTimestamp: 351_207.25 })), null)
  assert.equal(detectionFoundAt(thing('sofa', { origin: 'vision', labelSource: 'user', captureTimestamp: 15_010 })), null, 'a person renaming it does not change its clock')
  assert.equal(detectionFoundAt(thing('Lamp', { origin: 'user', captureTimestamp: Number.NaN })), null)
  assert.equal(detectionFoundAt(thing('Lamp', { origin: 'user', captureTimestamp: 0, foundAt: Number.NaN })), 0, 'a foundAt that is no number is not read')
})

test('newestFoundFirst: by the wall clock across sources; one with no known time after, by its own clock', () => {
  const lamp = thing('Lamp', { origin: 'user', captureTimestamp: at('17:09:29'), foundAt: at('17:09:29') })
  const counter = thing('counter', { captureTimestamp: 15_010, foundAt: at('17:09:36') })
  const oldSofa = thing('sofa', { captureTimestamp: 15_010 })
  const oldRug = thing('rug', { captureTimestamp: 9_000 })
  const order = [oldRug, lamp, oldSofa, counter].sort(newestFoundFirst).map((det) => det.label)
  assert.deepEqual(order, ['counter', 'Lamp', 'sofa', 'rug'])
  assert.equal(newestFoundFirst(oldSofa, thing('table', { captureTimestamp: 15_010 })), 0, 'one photo\'s finds keep their order')
})

// ── The session summary ──────────────────────────────────────────────────────────────────────────

/** Runs the Markdown summary for `store` against stand-ins for the document and fetch, and returns its text. */
async function summaryOf(store: DetectionStore): Promise<string> {
  const g = globalThis as unknown as Record<string, unknown>
  const saved = { document: g['document'], fetch: g['fetch'], create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  let markdown: Blob | null = null
  g['document'] = { createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) }
  g['fetch'] = async () => new Response('{"filename":"s.md"}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  URL.createObjectURL = (blob: Blob | MediaSource) => { markdown = blob as Blob; return 'blob:summary' }
  URL.revokeObjectURL = () => {}
  try {
    const pointCloud = { count: 0, boundingBox: () => null } as unknown as PointCloud
    await exportSessionSummary({ store, pointCloud, poseHistory: [], captureCount: 1 })
  } finally {
    g['document'] = saved.document
    g['fetch'] = saved.fetch
    URL.createObjectURL = saved.create
    URL.revokeObjectURL = saved.revoke
  }
  assert.ok(markdown)
  return await (markdown as Blob).text()
}

/** The object table's Object and Captured At columns. */
function capturedAt(markdown: string): Array<[string, string]> {
  return markdown.split('\n').filter((line) => /^\| \d+ \|/.test(line)).map((line) => {
    const cells = line.split('|').map((cell) => cell.trim())
    return [cells[2]!.replace(/\*/g, ''), cells[5]!]
  })
}

const timeOfDay = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

test('summary: Captured At gives a photo\'s finds the time the photo was taken, as it gives a hand-added thing its own', async () => {
  const store = new DetectionStore()
  store.startArRun('run-now')
  await store.upsert(new Map([
    ['lamp', thing('Lamp', { origin: 'user', labelSource: 'user', placement: 'manual', captureTimestamp: at('17:09:29'), foundAt: at('17:09:29') })],
    ['sofa', thing('sofa', { origin: 'vision', placement: 'fallback', captureTimestamp: 15_010, foundAt: at('17:09:36'), captureIndex: 1 })],
    ['counter', thing('counter', { origin: 'vision', captureTimestamp: 15_010, foundAt: at('17:09:36'), captureIndex: 1, worldPos: { x: 1, y: 0, z: -2 } })],
    ['vase', thing('Vase', { origin: 'user', labelSource: 'user', placement: 'manual', captureTimestamp: at('17:09:53'), foundAt: at('17:09:53'), worldPos: { x: -1, y: 0, z: -2 } })],
  ]), new Map())
  assert.deepEqual(capturedAt(await summaryOf(store)), [
    ['Lamp', timeOfDay(at('17:09:29'))],
    ['sofa', timeOfDay(at('17:09:36'))],
    ['counter', timeOfDay(at('17:09:36'))],
    ['Vase', timeOfDay(at('17:09:53'))],
  ])
})

test('summary: a photo\'s find an earlier build saved says no time, not a time on 1 January 1970', async () => {
  const store = new DetectionStore()
  store.startArRun('run-now')
  await store.upsert(new Map([
    ['lamp', thing('Lamp', { origin: 'user', placement: 'manual', captureTimestamp: at('17:09:29') })],
    ['sofa', thing('sofa', { captureTimestamp: 15_010, captureIndex: 1, worldPos: { x: 1, y: 0, z: -2 } })],
  ]), new Map())
  assert.deepEqual(capturedAt(await summaryOf(store)), [['Lamp', timeOfDay(at('17:09:29'))], ['sofa', '—']])
})
