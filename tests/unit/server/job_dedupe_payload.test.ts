/**
 * Two requests for the same type and target are one job only when they ask for the same work (ADR 0003 "Dedupe").
 *
 * The key was the target alone for most types, so a request that named another prompt, model, task or keyframe got the
 * job that was already waiting for its scan, and its own payload was dropped without a word: the caller paid for work it
 * did not ask for and never saw the work it did.
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import { dedupeKeyFor } from '../../../server/world/job_request.ts'
import { defaultWorldTokens, type JobRecord, startServer, waitForJob } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const key = (type: string, payload?: Record<string, unknown>, scanId: string | undefined = 'scan-a') =>
  dedupeKeyFor({ type: type as never, scanId, payload })
/** A job that names no scan: its file, or nothing. */
const keyNoScan = (type: string, payload?: Record<string, unknown>) => dedupeKeyFor({ type: type as never, payload })

// ── The key ──────────────────────────────────────────────────────────────────

test('a request that asks for other work is another job', () => {
  const differs: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['splat-detect', { prompt: 'chair' }, { prompt: 'table' }],
    ['splat-detect', { prompt: 'chair' }, {}],
    ['splat-detect', { quality: 'high' }, { quality: 'fast' }],
    ['splat-detect', { scoreThreshold: 0.2 }, { scoreThreshold: 0.4 }],
    ['splat-detect', { minVotes: 2 }, { minVotes: 3 }],
    ['splat-detect', { minPeakScore: 0.1 }, { minPeakScore: 0.3 }],
    ['panoptic-scan', { maxFrames: 10 }, { maxFrames: 20 }],
    ['object-mesh', {engine: 'observed'}, {engine: 'trellis2'}],
    ['object-mesh', {objectId: 'a'}, {objectId: 'b'}],
    ['panoptic-lift', { minSegmentPixels: 100 }, { minSegmentPixels: 500 }],
    ['sensenova-vision', { task: 'depth' }, { task: 'normal' }],
    ['sensenova-vision', { query: 'the sofa' }, { query: 'the lamp' }],
    ['floor-plan', { minWallM: 0.3 }, { minWallM: 0.6 }],
    ['thing-interactive-asset', { keyframe: 'kf-00001.jpg' }, { keyframe: 'kf-00002.jpg' }],
    ['thing-interactive-asset', { keyframe: 'kf-00001.jpg', thingId: 'a' }, { keyframe: 'kf-00001.jpg', thingId: 'b' }],
    ['splat-train', { useRefinedPoses: true }, {}],
    ['splat-train', { evalHoldout: true }, {}],
    ['splat-train', { evalHoldout: false }, {}],
    ['splat-train', { evalHoldout: false }, { evalHoldout: true }],
    ['splat-train', { useOther: true }, {}],
    ['export-world', { includeGeoPose: true }, {}],
    ['place-register', { method: 'sfm' }, {}],
    ['keyframe-purge', { days: 7 }, { days: 30 }],
    ['keyframe-purge', { days: 7 }, {}],
  ]
  for (const [type, one, other] of differs) {
    assert(key(type, one) !== key(type, other), `${type}: ${JSON.stringify(one)} and ${JSON.stringify(other)} are not the same job`)
  }
})

test('the same request is one job, however it is spelled and wherever it came from', () => {
  // What the runner reads the same way is the same work.
  assertEquals(key('splat-detect', { prompt: 'chair' }), key('splat-detect', { prompt: '  chair  ' }))
  assertEquals(key('splat-detect', { minVotes: 2 }), key('splat-detect', { minVotes: '2' }), 'the runner passes either on as text')
  assertEquals(key('splat-detect', { prompt: '   ' }), key('splat-detect'), 'a blank prompt is the default prompt')
  assertEquals(key('floor-plan', { minWallM: -1 }), key('floor-plan'), 'a value the driver ignores asks for nothing')
  assertEquals(key('panoptic-scan', { maxFrames: 'many' }), key('panoptic-scan'), 'maxFrames is read as a number only')
  assertEquals(key('panoptic-scan', { model: 'small' }), key('panoptic-scan', { model: 'large' }), 'the runner takes no model from a request')
  assertEquals(key('export-world', { includeGeoPose: 'yes' }), key('export-world'), 'only true asks for a GeoPose')
  assertEquals(key('splat-train', { evalHoldout: 'false' }), key('splat-train'), 'nor does the text "false" turn the photo check off')
  assertEquals(key('splat-train', { useRefinedPoses: 'true' }), key('splat-train'), 'nor does the text "true" ask for refined poses')
  // Where a job came from says nothing about its work: a click and a chain that ask for the same thing are one job.
  assertEquals(
    key('floor-plan', { source: 'auto-chain', reconstructJobId: 'job-1', sessionId: 'sess-a' }),
    key('floor-plan'),
  )
  assertEquals(key('panoptic-lift', { source: 'auto-chain', scanJobId: 'job-2' }), key('panoptic-lift'))
  // A real purge deletes by the server's setting alone, so a period means nothing to it.
  assertEquals(key('keyframe-purge', { dryRun: false, days: 7 }), key('keyframe-purge', { dryRun: false }))
  // Fields a type does not read do not split it (the existing rule for splat-detect and a holdout flag).
  assertEquals(key('splat-detect', { evalHoldout: true }), key('splat-detect'))
  assertEquals(key('colmap-poses', { prompt: 'chair' }), key('colmap-poses'))
  // Only `method: 'sfm'` asks for the photos; the runner reads any other spelling as not asking.
  assertEquals(key('place-register', { method: 'sfm', source: 'viewer', requestedAt: 'now' }), key('place-register', { method: 'sfm' }))
  assertEquals(key('place-register', { method: 'SFM' }), key('place-register'))
})

test('a request with none of these fields keeps the key it always had', () => {
  assertEquals(key('splat-detect'), 'target:scan-a')
  assertEquals(key('floor-plan', { source: 'upload-scene-planes' }), 'target:scan-a')
  assertEquals(key('place-register', { source: 'upload' }), 'target:scan-a')
  assertEquals(key('splat-train', { useRefinedPoses: true }), 'target:scan-a:refined')
  assertEquals(key('splat-train', { useRefinedPoses: true, evalHoldout: true }), 'target:scan-a:refined:holdout')
  assert(key('splat-train', { useRefinedPoses: false }) !== key('splat-train'), 'the recorded poses by name are not the default')
  assertEquals(key('export-world'), 'world')
  assertEquals(key('thing-correspondence', { anything: 1 }), 'world')
  assertEquals(key('keyframe-purge', { dryRun: false }), 'world:purge')
  assertEquals(key('keyframe-purge'), 'world:purge-dry-run')
  assertEquals(keyNoScan('optimize-scan', { filename: 'a.glb' }), 'target:a.glb')
  assertEquals(keyNoScan('session-delete', { sessionId: 'sess-a' }), 'session:sess-a')
  assertEquals(keyNoScan('ingest'), undefined, 'a job with no target is never deduped')
})

test('a value cannot be spelled to pass for another field', () => {
  // The fields are joined as JSON, not text, so no prompt can read as the next field.
  assert(
    key('splat-detect', { prompt: 'chair", "quality": "high' }) !== key('splat-detect', { prompt: 'chair', quality: 'high' }),
  )
  assert(key('sensenova-vision', { task: 'depth', query: 'a' }) !== key('sensenova-vision', { task: 'depth', query: 'a", "x": "' }))
})

// ── Over HTTP ────────────────────────────────────────────────────────────────

const SCAN = '1700000000002_dedupe.glb'
const SESSION = 'sess-dedupe-0001'

function glb(): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

type Queued = JobRecord & { deduped?: boolean }

async function queueOn(server: Awaited<ReturnType<typeof startServer>>, body: unknown): Promise<Queued> {
  const reply = await server.post('/worlds/default/jobs', body)
  assertEquals(reply.status, 202, `${JSON.stringify(body)}: ${reply.text}\n${server.log()}`)
  return reply.json<Queued>()
}

test('POST /worlds/:slug/jobs: another prompt is another job, the same one is the job already waiting', async () => {
  const server = await startServer({}, async (dirs) => {
    // A scan the world takes for one has the capture session its sidecar names.
    await fs.mkdir(`${dirs.sessionsDir}/${SESSION}`, { recursive: true })
    await fs.writeFile(`${dirs.sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION }))
    await fs.writeFile(`${dirs.scansDir}/${SCAN}`, glb())
    await fs.writeFile(`${dirs.scansDir}/${SCAN.replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId: SESSION, name: 'Dedupe' }))
  })
  const queue = (body: unknown) => queueOn(server, body)
  try {
    await defaultWorldTokens(server)
    const rows = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>().scans
    const scan = rows.find((row) => row.filename === SCAN)
    assert(scan, `the seeded scan is a row: ${JSON.stringify(rows)}\n${server.log()}`)
    const scanId = scan.scanId

    // Two placeholders hold the single-flight pump, so what follows stays queued while it is asked for again.
    await queue({ type: 'ingest' })
    await queue({ type: 'ingest' })

    const chairs = await queue({ type: 'splat-detect', scanId, payload: { prompt: 'chair' } })
    assertFalse(chairs.deduped, 'the first request made the job')
    const tables = await queue({ type: 'splat-detect', scanId, payload: { prompt: 'table' } })
    assert(tables.jobId !== chairs.jobId, 'another prompt is not the chair job')
    assertEquals(tables.payload?.['prompt'], 'table', 'and it keeps the prompt it asked for')
    assertFalse(tables.deduped)

    const chairsAgain = await queue({ type: 'splat-detect', scanId, payload: { prompt: ' chair ', source: 'a click' } })
    assertEquals(chairsAgain.jobId, chairs.jobId, 'the same request is the job already waiting')
    assertEquals(chairsAgain.deduped, true, 'and the answer says it is not a new job')
    assertEquals(chairsAgain.payload?.['prompt'], 'chair', 'whose payload is the one it was queued with')

    const dry7 = await queue({ type: 'keyframe-purge', payload: { dryRun: true, days: 7 } })
    const dry30 = await queue({ type: 'keyframe-purge', payload: { dryRun: true, days: 30 } })
    assert(dry7.jobId !== dry30.jobId, 'a preview of another period is another preview')
    assertEquals((await queue({ type: 'keyframe-purge', payload: { dryRun: true, days: 7 } })).jobId, dry7.jobId)

    for (const job of [chairs, tables, dry7, dry30]) await waitForJob(server, 'default', job.jobId)
  } finally {
    await server.stop()
  }
})

const SCAN_TWO = '1700000000003_dedupe-two.glb'

test('POST /worlds/:slug/jobs: a photo check is not merged into a wall-only one, and does a wall-only one itself', async () => {
  const server = await startServer({}, async (dirs) => {
    await fs.mkdir(`${dirs.sessionsDir}/${SESSION}`, { recursive: true })
    await fs.writeFile(`${dirs.sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION }))
    for (const file of [SCAN, SCAN_TWO]) {
      await fs.writeFile(`${dirs.scansDir}/${file}`, glb())
      await fs.writeFile(`${dirs.scansDir}/${file.replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId: SESSION, name: file }))
    }
  })
  try {
    await defaultWorldTokens(server)
    const rows = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>().scans
    const [one, two] = [SCAN, SCAN_TWO].map((file) => rows.find((row) => row.filename === file)?.scanId)
    assert(one && two, `the seeded scans are rows: ${JSON.stringify(rows)}\n${server.log()}`)

    await queueOn(server, { type: 'ingest' })
    await queueOn(server, { type: 'ingest' })
    const check = (scanId: string, payload?: Record<string, unknown>) => queueOn(server, { type: 'place-register', scanId, payload })

    const walls = await check(one)
    const photos = await check(one, { method: 'sfm', source: 'viewer' })
    assert(photos.jobId !== walls.jobId, 'the waiting wall-only check does not use the photos')
    assertEquals(photos.payload?.['method'], 'sfm', 'and the new job keeps what was asked')
    assertFalse(photos.deduped)
    const photosAgain = await check(one, { method: 'sfm' })
    assertEquals([photosAgain.jobId, photosAgain.deduped], [photos.jobId, true])

    // The other way round is one job: a photo check compares the walls first, and the card shows one check per scan.
    const photosFirst = await check(two, { method: 'sfm' })
    const wallsAfter = await check(two)
    assertEquals([wallsAfter.jobId, wallsAfter.deduped], [photosFirst.jobId, true], 'the waiting photo check does this one too')

    for (const job of [walls, photos, photosFirst]) await waitForJob(server, 'default', job.jobId)
  } finally {
    await server.stop()
  }
})
