/**
 * The RoomPlan room an upload may carry (server/room_plan.ts): read by the
 * contract reader (src/world/room-plan.ts) with its bounds, stored beside the scan as `<base>.roomplan.json` before the
 * scan can be listed (server/world/scan_store.ts), served with the scan's sidecars, deleted with the scan
 * (server/scan_deletion.ts), and never a reason to refuse the scan. The last part runs on the real server
 * (./server_core_harness.ts).
 *
 * The phone's half (the setting, the provider, the upload part, the Swift) is tests/unit/node/native_ar_room_plan.test.ts.
 * Nothing here has run against a room RoomPlan took: the rooms are written by hand in the shape the Swift writes.
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import { ROOM_PLAN_MAX_CHARS, ROOM_PLAN_SUFFIX, uploadedRoomPlan } from '../../../server/room_plan.ts'
import { storeUploadedScan, type StoreStep } from '../../../server/world/scan_store.ts'
import { uploadReplayKey } from '../../../server/scan_upload_replay.ts'
import { isServedFileOfScanBeingDeleted, removeScanFiles } from '../../../server/scan_deletion.ts'
import { markScansBeingDeleted } from '../../../server/scan_job_guard.ts'
import {
  ROOM_PLAN_MAX_CORNERS,
  ROOM_PLAN_MAX_COORD_M,
  ROOM_PLAN_MAX_SURFACES,
  ROOM_PLAN_PART,
  readRoomPlanRoom,
  roomPlanSurfaceCount,
} from '../../../src/world/room-plan.ts'
import type { RoomPlanRoom, WorldJob } from '../../../src/world/types.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { glbOfLength } from './glb_header_bytes.ts'

const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.2, -2, 1]
const WALL_ID = '5F0C1E52-8A43-4F7B-9A1E-0C7D2B4E6A11'

function wall(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: WALL_ID, dimensions: [4.2, 2.5, 0], transform: MOVED, confidence: 'high', ...over }
}

/** A room as the Swift writes it (ScanARPlugin.roomObject), with fields the reader does not name. */
function sentRoom(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    source: 'roomplan',
    roomPlanVersion: 2,
    osVersion: '27.2.0',
    capturedAt: '2026-12-03T10:00:00Z',
    frame: 'scan',
    walls: [wall()],
    doors: [{ id: '5f0c1e52-8a43-4f7b-9a1e-0c7d2b4e6a12', dimensions: [0.9, 2.1, 0], transform: MOVED, confidence: 'medium', isOpen: false, parentId: WALL_ID }],
    windows: [{ id: '5f0c1e52-8a43-4f7b-9a1e-0c7d2b4e6a13', dimensions: [1.2, 1, 0], transform: MOVED, confidence: 'low', parentId: WALL_ID }],
    openings: [],
    floors: [{ id: '5f0c1e52-8a43-4f7b-9a1e-0c7d2b4e6a14', dimensions: [4.2, 3, 0], transform: MOVED, confidence: 'high', polygonCorners: [[-2.1, -1.5, 0], [2.1, -1.5, 0], [2.1, 1.5, 0], [-2.1, 1.5, 0]] }],
    objects: [{ id: '5F0C1E52-8A43-4F7B-9A1E-0C7D2B4E6A15', category: 'sofa', dimensions: [2, 0.8, 0.9], transform: MOVED, confidence: 'high', attributes: ['private'] }],
    deviceName: 'Somebody\'s iPhone',
    ...over,
  }
}

function keptRoom(value: unknown): { room: RoomPlanRoom; dropped: number } {
  const read = readRoomPlanRoom(value)
  assert('room' in read, `the room was refused: ${JSON.stringify(read)}`)
  return read
}

// ── The reader: what is kept, what is left out, what refuses the room ─────────────────────────────────────

test('the reader keeps the fields it names and nothing else, in lower-case ids', () => {
  const { room, dropped } = keptRoom(sentRoom())
  assertEquals(dropped, 0)
  assertEquals(Object.keys(room), ['version', 'source', 'roomPlanVersion', 'osVersion', 'capturedAt', 'frame', 'walls', 'doors', 'windows', 'openings', 'floors', 'objects'])
  assertEquals([room.version, room.source, room.roomPlanVersion, room.osVersion, room.capturedAt, room.frame], [1, 'roomplan', 2, '27.2.0', '2026-12-03T10:00:00Z', 'scan'])
  assertEquals(room.walls, [{ id: WALL_ID.toLowerCase(), dimensions: [4.2, 2.5, 0], transform: MOVED, confidence: 'high' }])
  assertEquals(room.doors[0]?.isOpen, false)
  assertEquals(room.doors[0]?.parentId, WALL_ID.toLowerCase())
  assertEquals(room.floors[0]?.polygonCorners?.length, 4)
  assertEquals(roomPlanSurfaceCount(room), 4)
  assertEquals(room.objects, [{ id: '5f0c1e52-8a43-4f7b-9a1e-0c7d2b4e6a15', category: 'sofa', dimensions: [2, 0.8, 0.9], transform: MOVED, confidence: 'high' }])
  assertFalse(JSON.stringify(room).includes('private') || JSON.stringify(room).includes('iPhone'), 'unnamed fields stay behind')
  // A list the room does not have is an empty one, and anything but "scan" is a frame nobody checked.
  const sparse = keptRoom({ version: 1, source: 'roomplan', frame: 'world', walls: [wall()] })
  assertEquals([sparse.room.doors, sparse.room.floors, sparse.room.frame], [[], [], 'unverified'])
  assertEquals([sparse.room.roomPlanVersion, sparse.room.osVersion, sparse.room.capturedAt], [null, null, null])
})

test('a surface that is not well formed is left out and counted, and the rest of the room is kept', () => {
  const bad = [
    wall({ dimensions: [4.2, 2.5] }),
    wall({ dimensions: [4.2, -2.5, 0] }),
    wall({ dimensions: [4.2, '2.5', 0] }),
    wall({ transform: MOVED.slice(1) }),
    wall({ transform: MOVED.map((v, i) => (i === 12 ? ROOM_PLAN_MAX_COORD_M + 1 : v)) }),
    wall({ confidence: 'certain' }),
    wall({ id: '../../etc/passwd' }),
    wall({ id: 'x'.repeat(65) }),
    wall({ isOpen: true }),
    wall({ curved: 'yes' }),
    wall({ parentId: 'not/an/id' }),
    wall({ polygonCorners: Array.from({ length: ROOM_PLAN_MAX_CORNERS + 1 }, () => [0, 0, 0]) }),
    wall({ polygonCorners: [[0, 0]] }),
    'a wall',
  ]
  const { room, dropped } = keptRoom(sentRoom({ walls: [wall(), ...bad] }))
  assertEquals(dropped, bad.length)
  assertEquals(room.walls.length, 1)
  assertEquals(room.doors.length, 1, 'the other lists are kept')
  assertEquals(keptRoom(sentRoom({ walls: [wall({ curved: true })] })).room.walls[0]?.curved, true)
  assertEquals('curved' in (keptRoom(sentRoom({ walls: [wall({ curved: false })] })).room.walls[0] ?? {}), false, 'false is not written')
  const metadata = keptRoom(sentRoom({ roomPlanVersion: 1.5, osVersion: '27.2 beta', capturedAt: 'yesterday' })).room
  assertEquals([metadata.roomPlanVersion, metadata.osVersion, metadata.capturedAt], [null, null, null])
})

test('a room of another kind, of another version, or past the bound is refused whole', () => {
  assertEquals(readRoomPlanRoom(null), { rejected: 'not-a-room' })
  assertEquals(readRoomPlanRoom([sentRoom()]), { rejected: 'not-a-room' })
  assertEquals(readRoomPlanRoom(sentRoom({ version: 2 })), { rejected: 'unknown-version' })
  assertEquals(readRoomPlanRoom(sentRoom({ source: 'arkit' })), { rejected: 'unknown-version' })
  assertEquals(readRoomPlanRoom(sentRoom({ walls: { 0: wall() } })), { rejected: 'not-a-list' })
  const many = (n: number) => Array.from({ length: n }, () => wall())
  assertEquals(keptRoom(sentRoom({ walls: many(ROOM_PLAN_MAX_SURFACES) })).room.walls.length, ROOM_PLAN_MAX_SURFACES)
  assertEquals(readRoomPlanRoom(sentRoom({ walls: many(ROOM_PLAN_MAX_SURFACES + 1) })), { rejected: 'too-many-surfaces' })
})

// ── The upload's part: the text the server keeps, or why it keeps none ─────────────────────────────────────

test('an upload without a room has none; one with a room keeps what the reader read, bounded in size', () => {
  assertEquals(uploadedRoomPlan(null), null)
  assertEquals(uploadedRoomPlan(undefined), null)
  const text = JSON.stringify(sentRoom())
  const kept = uploadedRoomPlan(text)
  assert(kept && 'text' in kept)
  assertEquals(JSON.parse(kept.text), keptRoom(sentRoom()).room)
  assertEquals([kept.surfaces, kept.dropped], [4, 0])
  // JSON may carry whitespace, so a room padded to the bound is still read, and one character more is not.
  const atBound = `${' '.repeat(ROOM_PLAN_MAX_CHARS - text.length)}${text}`
  assertEquals(atBound.length, ROOM_PLAN_MAX_CHARS)
  assert(uploadedRoomPlan(atBound) && 'text' in uploadedRoomPlan(atBound)!, 'a room at the bound is read')
  assertEquals(uploadedRoomPlan(` ${atBound}`), { rejected: 'too-large' })
  assertEquals(uploadedRoomPlan('{"version":1,'), { rejected: 'not-json' })
  assertEquals(uploadedRoomPlan(new Blob([text])), { rejected: 'not-text' })
  assertEquals(uploadedRoomPlan(JSON.stringify(sentRoom({ version: 7 }))), { rejected: 'unknown-version' })
})

test('the replay key of an upload without a room is what it always was, and a room changes it', () => {
  const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0])
  const without = uploadReplayKey('key-1', glb, '{}')
  assertEquals(uploadReplayKey('key-1', glb, '{}', null), without)
  const withRoom = uploadReplayKey('key-1', glb, '{}', JSON.stringify(sentRoom()))
  assert(withRoom && without && withRoom !== without, 'a retry that adds a room is not the first upload')
  assert(withRoom !== uploadReplayKey('key-1', glb, '{}', JSON.stringify(sentRoom({ walls: [] }))), 'nor is one with another room')
})

// ── The store: the room is in place before the scan can be listed, and goes if the write fails ───────────────

async function withDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await makeTempDir({ prefix: 'room-plan-' })
  try {
    await body(dir)
  } finally {
    await fs.rm(dir, { recursive: true })
  }
}

const namesIn = async (dir: string) => (await fs.readdir(dir)).sort()

test('the room is written beside the scan, before the scan can be listed', async () => {
  await withDir(async (dir) => {
    const room = uploadedRoomPlan(JSON.stringify(sentRoom()))
    assert(room && 'text' in room)
    const seen: Array<{ step: StoreStep; names: string[] }> = []
    const filename = await storeUploadedScan({
      dir, ts: 42, safeName: 'room.glb', bytes: new Uint8Array(300).fill(1), sidecar: '{}', room: room.text,
      observe: async (step) => {
        seen.push({ step, names: await namesIn(dir) })
      },
    })
    assertEquals(filename, '42_room.glb')
    const written = seen.find((entry) => entry.step === 'sidecar-written')!
    assert(written.names.includes(`42_room${ROOM_PLAN_SUFFIX}`), 'the room is there before the .glb')
    assertFalse(written.names.includes('42_room.glb'))
    assertEquals(await namesIn(dir), ['42_room.glb', '42_room.json', `42_room${ROOM_PLAN_SUFFIX}`], 'no temporary file is left')
    assertEquals(await fs.readFile(`${dir}/42_room${ROOM_PLAN_SUFFIX}`, 'utf8'), room.text)
  })
  await withDir(async (dir) => {
    await storeUploadedScan({ dir, ts: 43, safeName: 'plain.glb', bytes: new Uint8Array(300), sidecar: null })
    assertEquals(await namesIn(dir), ['43_plain.glb'], 'no room, no file')
  })
})

test('a store that fails before the scan is published leaves no room behind', async () => {
  for (const failAt of ['claimed', 'bytes-written', 'sidecar-written'] as const) {
    await withDir(async (dir) => {
      const failed = await storeUploadedScan({
        dir, ts: 44, safeName: 'fails.glb', bytes: new Uint8Array(300), sidecar: '{}', room: JSON.stringify(keptRoom(sentRoom()).room),
        observe: (step) => {
          if (step === failAt) throw new Error(`stopped after ${step}`)
        },
      }).then(() => false, () => true)
      assert(failed, `the store failed after ${failAt}`)
      assertEquals(await namesIn(dir), [], `after a failure at ${failAt}`)
    })
  }
})

// ── The deletion: the room goes with its scan ─────────────────────────────────────────────────────────────

test('deleting a scan deletes its room, whatever the served list says, and leaves another scan\'s', async () => {
  await withDir(async (dir) => {
    for (const name of ['100_room.glb', '100_room.json', `100_room${ROOM_PLAN_SUFFIX}`, '100_room-two.glb', `100_room-two${ROOM_PLAN_SUFFIX}`]) {
      await fs.writeFile(`${dir}/${name}`, '{}')
    }
    const removed = await removeScanFiles({ scansDir: dir, filename: '100_room.glb', splatSuffixes: [] })
    assertEquals([removed.glb, removed.metadata, removed.derived, removed.failed], [true, true, 1, 0])
    assertEquals(await namesIn(dir), ['100_room-two.glb', `100_room-two${ROOM_PLAN_SUFFIX}`])
  })
  const lift = markScansBeingDeleted(['100_room.glb'])
  try {
    assert(isServedFileOfScanBeingDeleted(`100_room${ROOM_PLAN_SUFFIX}`, []), 'the room of a scan being deleted is not served')
    assertFalse(isServedFileOfScanBeingDeleted(`100_room-two${ROOM_PLAN_SUFFIX}`, []), 'another scan\'s is')
  } finally {
    lift()
  }
})

// ── The real server ───────────────────────────────────────────────────────────────────────────────────────

async function upload(server: RunningServer, name: string, room?: string | Blob): Promise<Record<string, unknown>> {
  const form = new FormData()
  form.append('file', new Blob([glbOfLength(600, 7)], { type: 'model/gltf-binary' }), name)
  form.append('metadata', JSON.stringify({ sessionId: null, detections: [] }))
  if (room !== undefined) form.append(ROOM_PLAN_PART, room)
  const reply = await server.request('POST', '/upload-scan', { body: form })
  assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
  return reply.json<Record<string, unknown>>()
}

/** Every job has finished, so a deletion is not kept for one that is running (C-01). */
async function untilJobsSettle(server: RunningServer): Promise<void> {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const jobs = (await server.get('/worlds/default/jobs')).json<WorldJob[]>()
    if (jobs.every((job) => job.status === 'completed' || job.status === 'failed')) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`the jobs did not settle\n${server.log()}`)
}

test('the server keeps the room beside the scan, serves it, says so, and deletes it with the scan; a bad room never costs the scan', async () => {
  const server = await startServer()
  try {
    const reply = await upload(server, 'kitchen.glb', JSON.stringify(sentRoom()))
    const filename = String(reply['filename'])
    const roomFile = filename.replace(/\.glb$/, ROOM_PLAN_SUFFIX)
    assertEquals(reply['roomPlan'], roomFile, 'the reply names the room\'s file')
    assertFalse('roomPlanRejected' in reply)
    const expected = keptRoom(sentRoom()).room
    assertEquals(JSON.parse(await fs.readFile(`${server.scansDir}/${roomFile}`, 'utf8')), expected, 'what is kept is the room as read')
    const served = await server.get(`/scans/${roomFile}`)
    assertEquals(served.status, 200, served.text)
    assertEquals(served.headers.get('content-type'), 'application/json')
    assertEquals(served.json(), expected)

    // A room that is not kept: the scan is stored as it would be without one, with 200, and the reply says why.
    for (const [name, room, why] of [
      ['too-big.glb', `${' '.repeat(ROOM_PLAN_MAX_CHARS)}{}`, 'too-large'],
      ['broken.glb', '{"walls": [', 'not-json'],
      ['future.glb', JSON.stringify(sentRoom({ version: 9 })), 'unknown-version'],
      ['as-a-file.glb', new Blob([JSON.stringify(sentRoom())], { type: 'application/json' }), 'not-text'],
    ] as const) {
      const refused = await upload(server, name, room)
      assertEquals(refused['roomPlanRejected'], why, name)
      assertFalse('roomPlan' in refused, name)
      const stored = String(refused['filename'])
      assertEquals((await server.get(`/scans/${stored}`)).status, 200, `${name}: the scan is stored`)
      assertEquals((await server.get(`/scans/${stored.replace(/\.glb$/, ROOM_PLAN_SUFFIX)}`)).status, 404, `${name}: no room is`)
    }

    // An upload without a room is the one it always was: no new field in the reply, no file.
    const plain = await upload(server, 'plain.glb')
    assertFalse('roomPlan' in plain || 'roomPlanRejected' in plain)
    assertFalse((await fs.readdir(server.scansDir)).includes(String(plain['filename']).replace(/\.glb$/, ROOM_PLAN_SUFFIX)))

    assertEquals((await server.get('/worlds/default')).status, 200)
    await untilJobsSettle(server)
    const deleted = await server.request('DELETE', `/scans/${encodeURIComponent(filename)}`)
    assertEquals(deleted.status, 200, `${deleted.text}\n${server.log()}`)
    assertFalse((await fs.readdir(server.scansDir)).includes(roomFile), 'the room went with its scan')
    assertEquals((await server.get(`/scans/${roomFile}`)).status, 404)
  } finally {
    await server.stop()
  }
})
