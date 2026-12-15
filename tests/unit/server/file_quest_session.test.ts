import { test } from 'node:test'
import { assertEquals, assertRejects } from './assert.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { fileQuestSession } from '../../../server/world/file_quest_session.ts'
import { withWorldLock } from '../../../server/world/world_lock.ts'

const sessionId = 'sess-demo'
const scanId = 'scan-sess-demo'
const filename = 'sess-demo.glb'
const owner = { sub: 'test', email: 'owner@example.org' }
const destination = { projectId: 'proj-1', floorId: null, roomId: null, areaId: null }

function fixture() {
  const src = 'default'
  const dst = 'project-proj-1'
  const meta = { sessionId, projectId: null, source: 'quest-passthrough' }
  const record = { ...meta, owner, registeredScanId: scanId, glbFilename: filename, keyframeCount: 2, finalizedAt: '2026-12-14T00:00:00Z' }
  const geoPose = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
  const times = { createdAt: record.finalizedAt, updatedAt: record.finalizedAt }
  const world = (slug: string): WorldProject => ({
    shareSlug: slug, worldId: slug, name: slug, projectId: slug === src ? null : 'proj-1', ...times,
    originGeoPose: geoPose, localFrame: { type: 'ENU_Y_UP', origin: geoPose, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    members: [], things: [], comments: [], editPatches: [], thingObservations: [],
    scans: slug === src ? [{
      scanId, filename, sessionId, projectId: null, name: filename, glbUrl: '/scans/' + filename, geoPose,
      localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], status: 'processing',
      capturedAt: null, accuracyM: null, geoDistanceM: null, pointCount: null, detectionCount: null, layerIndex: [],
    }] : [],
    jobs: slug === src ? [{
      jobId: 'a', worldId: src, scanId, status: 'failed', type: 'colmap-poses', capabilities: [], progress: 0, ...times,
    }] : [],
  })
  const files: Record<string, unknown> = { record, meta, [src]: world(src), [dst]: world(dst) }
  const writes: string[] = []
  const write = async (name: string, value: unknown) => {
    writes.push(name)
    if (name === src) throw new Error('source save failed')
    files[name] = structuredClone(value)
  }
  const store: Parameters<typeof fileQuestSession>[5] = {
    projectSlug: id => 'project-' + id,
    readWorld: async slug => structuredClone(files[slug] as WorldProject),
    writeWorld: world => write(world.shareSlug, world),
    writeRecord: value => write('record', value),
    writeSidecar: value => write('meta', value),
    place: row => ({ ...row, projectId: destination.projectId }),
    unavailable: async () => false,
  }
  return { src, dst, files, writes, record, meta, store }
}

test('Quest filing restores all prior files when the source world cannot be replaced', async () => {
  const { src, dst, files, writes, record, meta, store } = fixture()
  const before = structuredClone(files)
  await assertRejects(() => fileQuestSession(sessionId, record, meta, owner, destination, store), Error, 'source save failed')
  assertEquals(writes, ['meta', 'record', dst, src, dst, 'record', 'meta'])
  assertEquals(files, before)
})

test('Quest filing never waits on a busy destination or writes on mismatched identity or evidence', async () => {
  const { dst, writes, record, meta, store } = fixture()
  const move = (extra = {}) => fileQuestSession(sessionId, record, { ...meta, ...extra }, owner, destination, store)
  assertEquals((await withWorldLock(dst, move)).status, 409)
  assertEquals((await move({ owner: { ...owner, sub: 'someone-else' } })).status, 404)
  assertEquals((await fileQuestSession(sessionId, record, meta, null, destination, store)).status, 404)
  assertEquals((await move({ source: 'session-stream' })).status, 404)
  assertEquals((await move({ calibrationFrameId: 'calibrated' })).status, 409)
  store.unavailable = async () => true
  assertEquals((await move()).status, 404)
  assertEquals(writes, [])
})
