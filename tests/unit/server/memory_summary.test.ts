import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { makeTempDir } from '../../../server/fs_util.ts'
import { pushMemorySummary, pushScanToMemory, type MemoryPushConfig } from '../../../server/memory_push.ts'
import { memorySnapshot } from '../../../server/memory_snapshot.ts'
import { dedupeKeyFor, jobNeedsCredential, parseJobRequest } from '../../../server/world/job_request.ts'
import { noObjectEdits } from '../../../src/shared/scan-object-edits.ts'
import type { EditPatch, ScanManifest, WorldProject } from '../../../src/world/types.ts'

const cfg: MemoryPushConfig = { enabled: true, baseUrl: 'https://memory.invalid', token: 'secret-key', sourceSystem: 'companion-scan', timeoutMs: 1000, maxUploadBytes: 1024 }
const scan = {
  scanId: 'scan-private-name', name: 'Private Home', filename: 'private.glb', sessionId: 'secret-session', geoPose: { address: '99 Private Lane' },
} as unknown as ScanManifest
const worldPos = { x: 1, y: 0, z: 3 }
const tag = { label: 'bottle', confidence: 0.5, bbox: [0.2, 0.2, 0.3, 0.4] }
const capture = {
  source: 'quest-passthrough', sessionId: scan.sessionId, projectId: 'p1',
  detections: [
    { objectId: 'item_001', label: 'chair', worldPos, fields: { serial: { type: 'string', value: 'Private' } } },
    { objectId: 'item_002', label: 'table', worldPos },
    { objectId: 'item_003', label: '99 Private Lane', worldPos },
    { objectId: 'item_004', label: 'bed', worldPos },
  ],
  frameTags: [{ index: 1, detections: [tag] }, { index: 7, detections: [tag, { ...tag, label: 'person' }] }],
}

test('summary uses the editor credential gate and cannot deduplicate with a media push', () => {
  const request = parseJobRequest({ type: 'memory-summary', scanId: scan.scanId })
  assert(request.ok)
  assert.equal(request.type, 'memory-push')
  assert.deepEqual(request.payload, { memoryMode: 'summary' })
  assert(jobNeedsCredential(request.type, request.payload))
  assert.notEqual(dedupeKeyFor(request), dedupeKeyFor({ type: 'memory-push', scanId: scan.scanId }))
  for (const memoryMode of ['other', '', false, null]) {
    assert.equal(parseJobRequest({ type: 'memory-push', payload: { memoryMode } }).ok, false)
    assert.equal(parseJobRequest({ type: 'memory-summary', payload: { memoryMode } }).ok, false)
  }
  assert.equal(parseJobRequest({ type: 'memory-push', memoryMode: 'summary' }).ok, false)
})

test('explicit summary sends common label counts only, applies edits and preserves repeated and reversed revisions', async () => {
  const scansDir = await makeTempDir({ prefix: 'summary-' })
  try {
    const edits = noObjectEdits()
    edits.byKey.set('item_001', { label: 'lamp', notes: 'Private notes' })
    edits.byKey.set('item_002', { hidden: true })
    const events: string[] = []
    const post: typeof fetch = async (input, init) => {
      assert.equal(String(input), cfg.baseUrl + '/v1/events')
      events.push(String(init?.body))
      return Response.json({ ingested: 1 })
    }
    const send = () => pushMemorySummary(cfg, scan, { scansDir, edits, capture, photos: [
      { index: 1, detections: [{ label: 'bottle', confidence: 0.7, bbox: [0, 0, 1, 1] }] },
      { index: 7, detections: [{ label: 'bottle', confidence: 0.5, bbox: [0, 0, 1, 1] }] },
    ], fetch: post })
    const first = await send()
    const event = JSON.parse(events[0]!).events[0]
    assert.doesNotMatch(events[0]!, /secret|private|notes|table|chair|fields|world_pos|mesh_objects|image|"location"|geo_pose|bbox|session_id|file_id/i)
    assert.deepEqual(event.payload.labels, [
      { label: 'bed', capture_tags: 1, user_tags: 0, photo_sightings: 0 },
      { label: 'bottle', capture_tags: 0, user_tags: 0, photo_sightings: 2 },
      { label: 'lamp', capture_tags: 0, user_tags: 1, photo_sightings: 0 },
      { label: 'other', capture_tags: 1, user_tags: 0, photo_sightings: 0 },
    ])
    assert.equal(event.payload.unique_object_count, null)
    assert.equal((await send()).sourceId, first.sourceId)
    edits.byKey.set('item_001', { hidden: true })
    const second = await send()
    assert.doesNotMatch(events[2]!, /lamp/)
    edits.byKey.set('item_001', { label: 'lamp' })
    const third = await send()
    assert.equal(new Set([first.sourceId, second.sourceId, third.sourceId]).size, 3)
    assert.equal(events.length, 4)
    assert.deepEqual(await fs.readdir(scansDir), ['private.memory-summary.json'])
  } finally { await fs.rm(scansDir, { recursive: true }) }
})

test('Memory jobs stop if the scan is reassigned, deleted, edited, or the retained evidence changes', async () => {
  const scansDir = await makeTempDir({ prefix: 'summary-' })
  try {
    const write = async (projectId: string) => fs.writeFile(`${scansDir}/private.json`, JSON.stringify({ ...capture, projectId }))
    await write('p1')
    const registration = async (registeredScanId: string) => fs.writeFile(`${scansDir}/session.json`,
      JSON.stringify({ sessionId: scan.sessionId, registeredScanId, projectId: 'p1' }))
    await registration(scan.scanId)
    await fs.writeFile(`${scansDir}/kf-00007.jpg`, 'unused')
    const world = {
      worldId: 'w', projectId: 'p1', scans: [scan], things: [], thingObservations: [], editPatches: [],
      jobs: [{ type: 'memory-push', status: 'processing', jobId: 'summary', scanId: scan.scanId, payload: { memoryMode: 'summary' } }],
    } as unknown as WorldProject
    let removed = false
    const args = {
      scan, scansDir, jobId: 'summary', summary: true, readWorld: async () => world,
      sessionDir: async () => scansDir, scanIsBeingDeleted: () => removed, sessionIsBeingDeleted: () => false,
    }
    const before = await memorySnapshot(args)
    assert.deepEqual(before.photos, [{ index: 7, detections: [tag] }])
    await before.assertCurrent()
    await registration('another-scan')
    await assert.rejects(before.assertCurrent)
    await registration(scan.scanId)
    removed = true
    await assert.rejects(before.assertCurrent)
    removed = false
    world.scans = [{ ...scan, name: 'changed' }]
    await assert.rejects(before.assertCurrent)
    world.scans = [scan]
    await write('p2')
    await assert.rejects(before.assertCurrent)
    await write('p1')
    await fs.rm(`${scansDir}/kf-00007.jpg`)
    let sent = false
    await assert.rejects(pushMemorySummary(cfg, scan, { ...before, scansDir, fetch: async () => {
      sent = true
      return Response.json({ ingested: 1 })
    } }), /changed/)
    assert.equal(sent, false)
  } finally { await fs.rm(scansDir, { recursive: true }) }
})

test('a Memory job reads what its title calls the scan from the world\'s patches and the Place\'s areas, as the editor does', async () => {
  const scansDir = await makeTempDir({ prefix: 'summary-' })
  try {
    await fs.writeFile(`${scansDir}/private.json`, JSON.stringify({ projectId: 'p1' }))
    // A scan sent into a room with no name, stored under its session's id.
    const sent = { ...scan, name: 'sess-photo-20261225-125459-6e580e31', source: 'photo-ingest', areaId: 'area-kitchen' } as ScanManifest
    const world = {
      worldId: 'w', projectId: 'p1', scans: [sent], things: [], thingObservations: [], editPatches: [],
      jobs: [{ type: 'memory-push', status: 'processing', jobId: 'full', scanId: sent.scanId }],
    } as unknown as WorldProject
    const job = {
      scan: sent, scansDir, jobId: 'full', summary: false, readWorld: async () => world,
      sessionDir: async () => null, scanIsBeingDeleted: () => false, sessionIsBeingDeleted: () => false,
    }
    const areas = [{ areaId: 'area-p1', name: 'Test flat', kind: 'site' as const }, { areaId: 'area-kitchen', name: 'Kitchen', kind: 'room' as const }]
    const asked: string[] = []
    const readPlace = async (projectId: string) => { asked.push(projectId); return { areas } }
    assert.deepEqual((await memorySnapshot({ ...job, readPlace })).nameAbout, { room: 'Kitchen', saved: false })
    assert.deepEqual(asked, ['p1'], 'the Place of the scan\'s world')
    assert.deepEqual((await memorySnapshot(job)).nameAbout, { room: null, saved: false }, 'with no areas to read, no room')
    world.scans = [{ ...sent, areaId: 'area-p1' } as ScanManifest]
    assert.deepEqual((await memorySnapshot({ ...job, readPlace })).nameAbout, { room: null, saved: false }, 'the Place itself is no room')
    world.scans = [sent]
    world.editPatches = [{ patchId: 'p', worldId: 'w', scanId: sent.scanId, targetId: sent.filename, scope: 'scan', actorId: 'a',
      scanDetails: { name: 'Kitchen' }, createdAt: '2026-12-25T13:00:00Z' } as EditPatch]
    assert.deepEqual((await memorySnapshot({ ...job, readPlace })).nameAbout, { room: 'Kitchen', saved: true })
  } finally { await fs.rm(scansDir, { recursive: true }) }
})

test('a Memory job reads the name of the room its scan is filed under from the Place and stops if the room is renamed', async () => {
  const scansDir = await makeTempDir({ prefix: 'room-' })
  try {
    await fs.writeFile(`${scansDir}/private.json`, JSON.stringify({ ...capture, source: 'web', areaId: 'area-bed' }))
    const filed = { ...scan, areaId: 'area-bed' } as ScanManifest
    const world = {
      worldId: 'w', projectId: 'p1', scans: [filed], things: [], thingObservations: [], editPatches: [],
      jobs: [{ type: 'memory-push', status: 'processing', jobId: 'push', scanId: scan.scanId }],
    } as unknown as WorldProject
    let areas = [{ areaId: 'area-study', name: 'Study', kind: 'room' }, { areaId: 'area-bed', name: 'Bedroom', kind: 'room' }]
    const asked: string[] = []
    const args = {
      scan: filed, scansDir, jobId: 'push', summary: false, readWorld: async () => world,
      readPlace: async (projectId: string) => { asked.push(projectId); return { areas } as never },
      sessionDir: async () => null, scanIsBeingDeleted: () => false, sessionIsBeingDeleted: () => false,
    }
    const snapshot = await memorySnapshot(args)
    assert.deepEqual(snapshot.room, { areaId: 'area-bed', name: 'Bedroom' })
    assert.deepEqual(asked, ['p1'], 'the Place of the scan\'s world')
    await snapshot.assertCurrent()
    areas = [{ areaId: 'area-bed', name: 'Main bedroom', kind: 'room' }]
    await assert.rejects(snapshot.assertCurrent, /changed/)
    // A scan in no room of its Place, or a job with no way to read the Place, names none.
    world.scans = [scan]
    assert.equal((await memorySnapshot({ ...args, scan })).room, null)
    const { readPlace: _unused, ...noPlace } = args
    world.scans = [filed]
    assert.equal((await memorySnapshot(noPlace)).room, null)
    // Nor does a Places registry that cannot be read: the job goes on with no room, as it did before rooms were read.
    const unreadable = { ...args, readPlace: async () => { throw new Error('The Places registry could not be read') } }
    assert.equal((await memorySnapshot(unreadable)).room, null)
    // The Place's site is no room, as the editor counts rooms. An Area stored with no name names none either.
    areas = [{ areaId: 'area-bed', name: 'Unassigned', kind: 'site' }]
    assert.equal((await memorySnapshot(args)).room, null)
    areas = [{ areaId: 'area-bed', kind: 'room' } as unknown as { areaId: string; name: string; kind: string }]
    assert.equal((await memorySnapshot(args)).room, null)
  } finally { await fs.rm(scansDir, { recursive: true }) }
})

test('an invalid or negative Memory receipt cannot advance a revision, send a promotion or expose a secret', async () => {
  for (const response of [
    new Response('OK'), Response.json({ ingested: 0 }), Response.json({ ingested: 1, duplicate: 1 }),
    Response.json({ rejected: [{ reason: 'refused secret-key' }] }),
  ]) {
    const requests: string[] = []
    let written = false
    await assert.rejects(pushScanToMemory(cfg, scan, {
      // The push looks at the GLB's size before it reads it. Nothing else is there.
      scansDir: '/missing', readFile: async () => new Uint8Array(0),
      statFile: async (path) => {
        if (path === `/missing/${scan.filename}`) return { size: 0 }
        throw Object.assign(new Error('none'), { code: 'ENOENT' })
      },
      writeTextFile: async () => { written = true },
      fetch: async input => {
        requests.push(String(input))
        return String(input).endsWith('/files/upload') ? Response.json([{ id: 'file' }]) : response
      },
    }), (err: Error) => /acknowledge|rejected/.test(err.message) && !err.message.includes('secret-key'))
    assert.equal(written, false)
    assert.equal(requests.length, 2)
  }
})

test('a new georeference creates a revision even if no tag changed', async () => {
  const scansDir = await makeTempDir({ prefix: 'summary-' })
  try {
    const send = (georefVersion: number) => pushScanToMemory(cfg, scan, {
      scansDir, readFile: async () => new Uint8Array(0), place: { georeference: null, georefVersion },
      fetch: async input => String(input).endsWith('/files/upload') ? Response.json([{ id: 'file' }]) : Response.json({ ingested: 1 }),
    })
    const a = await send(1)
    assert.equal((await send(1)).sourceId, a.sourceId)
    assert.notEqual((await send(2)).sourceId, a.sourceId)
  } finally { await fs.rm(scansDir, { recursive: true }) }
})
