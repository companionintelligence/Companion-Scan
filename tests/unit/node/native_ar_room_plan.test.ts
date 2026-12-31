/**
 * Room outline: on an iPhone or iPad with LiDAR, saving a walk first takes the room with Apple's RoomPlan on the scan's own
 * ARKit session. The room joins the scan's scene (./room_plan_scene.test.ts) and goes up as the upload's `roomPlan` part. On
 * unless the person turned it off, and offered only where the plugin says RoomPlan runs.
 *
 * What runs here: the setting (src/ar/room-model.ts), the native provider's captureRoom() over the fake plugin
 * (./support/fake-scan-ar.ts), and exportToGLB's upload in node. What is read as text: the Swift plugin's surface, the Xcode
 * project, index.html's button and src/main.ts's wiring, because the page and the phone are for a device run (Checklist D
 * row 23 in docs/testing/DEVICE_TESTING.md). NOTHING HERE HAS RUN ON A DEVICE: RoomPlan's behaviour is what its SDK
 * interface declares, and the room below is written by hand in the shape the Swift writes.
 *
 * The server's half (keeping, serving, deleting and bounding the room) is tests/unit/server/room_plan.test.ts.
 *
 * Run: npm run test:native-ar
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NativeARProvider } from '../../../src/ar/native.ts'
import { AR_STOPPED_REASON, personClipBlocked } from '../../../src/capture/clip-camera.ts'
import { rememberRoomModel, roomModelOffered, roomModelWanted } from '../../../src/ar/room-model.ts'
import { exportToGLB } from '../../../src/export/gltf.ts'
import { ROOM_PLAN_PART, ROOM_PLAN_VERSION, readRoomPlanRoom } from '../../../src/world/room-plan.ts'
import { ROOM_MODEL_KEY } from '../../../src/shared/storage-keys.ts'
import type { RoomOutline, RoomPlanRoom } from '../../../src/world/types.ts'
import type { DetectionStore } from '../../../src/scene/store.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { Pose } from '../../../src/ar/provider.ts'
import { fakeCanvas, fakePlugin, perspective, providerOptions, translation, type FakePlugin } from './support/fake-scan-ar.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

// The provider and the export log what they do (a device run reads it); not output of these tests.
console.log = () => undefined
console.info = () => undefined
console.warn = () => undefined

const settle = () => new Promise((resolve) => setImmediate(resolve))

// ── A room, as the Swift writes it (ScanARPlugin.roomObject) ─────────────────────────────────────────────

const WALL_ID = 'A1B2C3D4-0000-4000-8000-000000000001'
const WALL = { id: WALL_ID, dimensions: [4, 2.5, 0], transform: translation(0, 1.25, -2), confidence: 'high' }
const DOOR = { id: 'A1B2C3D4-0000-4000-8000-000000000002', dimensions: [0.9, 2.1, 0], transform: translation(1, 1.05, -2), confidence: 'medium', isOpen: true, parentId: WALL_ID }
const FLOOR = {
  id: 'A1B2C3D4-0000-4000-8000-000000000003',
  dimensions: [4, 3, 0],
  transform: translation(0, 0, -0.5),
  confidence: 'high',
  polygonCorners: [[-2, -1.5, 0], [2, -1.5, 0], [2, 1.5, 0], [-2, 1.5, 0]],
}
const SOFA = { id: 'A1B2C3D4-0000-4000-8000-000000000004', category: 'sofa', dimensions: [2, 0.8, 0.9], transform: translation(0, 0.4, 0), confidence: 'high' }
/** What the plugin answers: a wall and a sofa that are not well formed, and a field the reader does not name. */
const SENT = {
  version: 1,
  source: 'roomplan',
  roomPlanVersion: 2,
  osVersion: '27.2.0',
  capturedAt: '2026-12-03T10:00:00Z',
  frame: 'scan',
  walls: [WALL, { id: 'no-dimensions', transform: translation(0, 0, 0), confidence: 'high' }],
  doors: [DOOR],
  windows: [],
  openings: [],
  floors: [FLOOR],
  objects: [SOFA, { id: 'sofa', category: 'sofa' }],
  deviceName: 'not a field of the room',
}

// ── The setting ───────────────────────────────────────────────────────────────────────────────────────

/** A localStorage stand-in. `fails` makes it throw, as storage that is turned off does. */
function storage(values: Record<string, string> = {}, fails = false) {
  const kept = new Map(Object.entries(values))
  return {
    kept,
    getItem(key: string) {
      if (fails) throw new Error('storage is off')
      return kept.get(key) ?? null
    },
    setItem(key: string, value: string) {
      if (fails) throw new Error('storage is off')
      kept.set(key, value)
    },
  }
}

test('Room is offered only where the native session runs the scan and the plugin says RoomPlan runs', () => {
  const lidarIphone = { supported: true, roomPlan: true }
  assert.equal(roomModelOffered(lidarIphone, true), true)
  assert.equal(roomModelOffered(lidarIphone, false), false, 'a scan on a web runtime')
  assert.equal(roomModelOffered({ supported: true, roomPlan: false }, true), false, 'an iPhone without LiDAR')
  assert.equal(roomModelOffered({ supported: true }, true), false, 'Android, whose plugin does not say roomPlan')
  assert.equal(roomModelOffered({ supported: false, roomPlan: true }, true), false, 'a native layer that cannot start a session')
  assert.equal(roomModelOffered(null, true), false, 'no native layer')
})

test('Room is on until the person turns it off, and reads on when storage cannot say', () => {
  assert.equal(ROOM_MODEL_KEY, 'companion-scan-room-model', 'the name wave 23 planned for the setting')
  assert.equal(roomModelWanted(storage()), true, 'on by default')
  assert.equal(roomModelWanted(storage({ [ROOM_MODEL_KEY]: 'on' })), true)
  assert.equal(roomModelWanted(storage({ [ROOM_MODEL_KEY]: 'off' })), false)
  assert.equal(roomModelWanted(storage({ [ROOM_MODEL_KEY]: 'yes' })), true, 'only "off" turns it off')
  assert.equal(roomModelWanted(storage({}, true)), true, 'storage that throws')
  assert.equal(roomModelWanted(null), true, 'no storage')
  const kept = storage()
  rememberRoomModel(true, kept)
  assert.equal(kept.kept.get(ROOM_MODEL_KEY), 'on')
  assert.equal(roomModelWanted(kept), true)
  rememberRoomModel(false, kept)
  assert.equal(kept.kept.get(ROOM_MODEL_KEY), 'off')
  assert.equal(roomModelWanted(kept), false)
  assert.doesNotThrow(() => rememberRoomModel(true, storage({}, true)), 'storage that refuses keeps nothing, quietly')
})

test('Room outline is a row of More only where Room is offered, and a tap turns Room on or off', () => {
  const sheets = read('src/ui/fp/walk-sheets.ts')
  const row = sheets.slice(sheets.indexOf('if (deps.roomOffered()) {'), sheets.indexOf('if (deps.checkOffered()) {'))
  assert.ok(row.length > 0, 'More asks whether Room is offered each time it opens')
  assert.match(row, /title: WALK_COPY\.roomOutline, secondary: WALK_COPY\.roomOutlineLine, icon: 'square-dashed'/)
  assert.match(row, /room\.id = 'room-model-btn'/)
  const main = read('src/main.ts')
  assert.match(main, /const roomOffered = roomModelOffered\(nativeProbe, nativeActive\)/)
  assert.match(main, /const canOutlineRoom = \(\) => roomOffered && walkKind !== 'object'/)
  assert.match(main, /roomOffered: canOutlineRoom,\n\s*roomOn: roomModelWanted,\n\s*room: toggleRoomModel,/)
  const toggle = main.slice(main.indexOf('function toggleRoomModel(): void {'), main.indexOf('// ── Person capture'))
  assert.match(toggle, /rememberRoomModel\(!roomModelWanted\(\)\)/)
  assert.ok(!read('index.html').includes('room-model-btn'), 'the rail\'s button went with it')
})

test('Save room takes the room before the save, only with Room on and a provider that can, and only that save carries it', () => {
  const main = read('src/main.ts')
  // Finish's Save room (wave 29, 0009): a read-only tab has no Save room, so it never gets here.
  const save = main.slice(main.indexOf('async function saveWalk('), main.indexOf('/** What a save needs once it has ended'))
  const room = save.indexOf('await captureRoomForScan(review, answer.partialRoom)')
  assert.ok(room > 0, 'Save room asks for the room')
  assert.ok(room < save.indexOf('await sendWalk('), 'before the save, so the save carries it')
  const capture = main.slice(main.indexOf('async function captureRoomForScan('), main.indexOf('// Set once AR has stopped under the scan'))
  assert.match(capture, /^async function captureRoomForScan\(review\?: SaveReview, partialRoom = false\): Promise<void> \{\n\s*if \(!canOutlineRoom\(\) \|\| !roomModelWanted\(\) \|\| !\(provider instanceof NativeARProvider\) \|\| !provider\.canCaptureRoom\(\)\) return\n/,
    'nothing runs unless this walk allows an outline, Room is on and the native provider can')
  assert.match(capture, /roomForUpload = room\.room/)
  assert.match(capture, /const room = await provider\.captureRoom\(\)[\s\S]{0,200}roomOutline = \{ outcome: room\.outcome/, 'the scan says what came of it, whatever it was')
  assert.match(capture, /followRoomScene\(\)\s*await sceneObjects\?\.syncNow\(\)/, 'its furniture is in the things the save reads')
  // Once the room capture has ended the session, the Person button says that AR stopped, as after a failure.
  assert.match(capture, /if \(room\.outcome !== 'unavailable'\) \{\n\s*arStopped = true\n\s*locationWatch\.end\(\)\n\s*autoCapture\.paused = true\n(\s*\/\/.*\n)*\s*if \(!clipRecorder\) setPersonCaptureUI\(false, ''\)\n\s*\}/,
    'ending AR closes the location window, pauses capture and updates the Person control')
  // The room rides on the End-scan save only: every other export of the page is what it was.
  const exports = [...main.matchAll(/exportToGLB\(\s*\{([^}]*)/g)].map((m) => m[1] ?? '')
  assert.ok(exports.length >= 3, `the page's exports were read (${exports.length})`)
  const carrying = exports.filter((fields) => /\broomPlan\b/.test(fields))
  assert.equal(carrying.length, 1, 'one export carries the room')
  assert.match(carrying[0] ?? '', /, roomPlan: roomForUpload, roomOutline,/)
  assert.match(main, /exportScan: async \(\) => \{[\s\S]{0,400}?exportToGLB\(\s*\{[^}]*roomPlan: roomForUpload, /, 'and it is the save Stop makes (scanHost.exportScan)')
})

// What the phone holds before RoomPlan opens is ./scan_outbox_page.test.ts's.
test('a scan that is only to be kept is never sent, also where there is no outbox to keep it in', async () => {
  lastForm = null
  const { upload: outcome, keptOnDevice } = await exportToGLB({ store, pointCloud: cloud, poseHistory: [pose] }, { download: false, upload: true, hold: true })
  assert.deepEqual([outcome, keptOnDevice, lastForm], ['skipped', false, null])
})

// ── The provider: captureRoom() over the fake plugin ─────────────────────────────────────────────────────

interface RoomPlugin {
  plugin: FakePlugin
  asked(): number
  answer(value: { room?: unknown; stopped?: string; cancelled?: boolean }): void
  refuse(message: string): void
}

/** A fake plugin whose capabilities add `extra`, and whose captureRoom() waits for the test to answer it. */
function roomPlugin(extra: Record<string, unknown> = { roomPlan: true }, withMethod = true): RoomPlugin {
  const plugin = fakePlugin()
  const base = plugin.capabilities.bind(plugin)
  plugin.capabilities = async () => ({ ...(await base()), ...extra })
  let asked = 0
  let answer: (value: { room?: unknown; stopped?: string; cancelled?: boolean }) => void = () => undefined
  let refuse: (error: Error) => void = () => undefined
  if (withMethod) {
    plugin.captureRoom = () => {
      asked += 1
      return new Promise((resolveRoom, rejectRoom) => {
        answer = resolveRoom
        refuse = rejectRoom
      })
    }
  }
  return { plugin, asked: () => asked, answer: (value) => answer(value), refuse: (message) => refuse(new Error(message)) }
}

async function running(room: RoomPlugin): Promise<NativeARProvider> {
  const provider = new NativeARProvider(providerOptions(room.plugin))
  await provider.start(fakeCanvas())
  return provider
}

test('a plugin that does not say roomPlan is never asked, and nothing stops', async () => {
  for (const [why, room] of [
    ['an iPhone without LiDAR', roomPlugin({ roomPlan: false })],
    ['a plugin that does not say it (Android)', roomPlugin({})],
    ['a plugin without the method', roomPlugin({ roomPlan: true }, false)],
  ] as const) {
    const provider = await running(room)
    assert.equal(provider.canCaptureRoom(), false, why)
    assert.deepEqual(await provider.captureRoom(), { outcome: 'unavailable' }, why)
    await settle()
    assert.equal(room.asked(), 0, why)
    assert.equal(room.plugin.stopped, 0, `${why}: the scan goes on`)
    assert.equal(provider.activeRuntime(), 'native', why)
    assert.equal(provider.sessionEnded(), null, why)
  }
})

test('a LiDAR iPhone is asked, the room is read by the contract reader, and the scan session ends after it', async () => {
  const room = roomPlugin()
  const provider = await running(room)
  assert.equal(provider.canCaptureRoom(), true)
  const pending = provider.captureRoom()
  assert.equal(room.asked(), 1)
  assert.equal(provider.canCaptureRoom(), false, 'one room capture at a time')
  room.answer({ room: SENT })
  const result = await pending
  assert.equal(result.outcome, 'kept')
  if (result.outcome !== 'kept') return
  const expected = readRoomPlanRoom(SENT)
  assert.ok('room' in expected)
  assert.deepEqual(result.room, expected.room)
  assert.equal(result.dropped, 2, 'the wall and the sofa without dimensions are left out and counted')
  assert.equal(result.room.walls.length, 1)
  assert.equal(result.room.walls[0]?.id, WALL_ID.toLowerCase())
  assert.equal(result.room.doors[0]?.parentId, WALL_ID.toLowerCase())
  assert.equal(result.room.frame, 'scan')
  assert.deepEqual(result.room.objects?.map((object) => object.category), ['sofa'])
  // Kept after the session ends, for the save that follows.
  const scene = provider.sceneGraph?.snapshot()
  assert.deepEqual(scene?.planes.map((plane) => plane.semanticLabel), ['wall', 'door'])
  assert.deepEqual(scene?.volumes.map((volume) => volume.semanticLabel), ['sofa'])
  assert.equal('deviceName' in result.room, false, 'nothing the reader does not name rides along')
  await settle()
  assert.equal(room.plugin.stopped, 1, 'the provider stops the session the room was taken on')
  assert.equal(provider.activeRuntime(), 'idle')
  assert.equal(provider.canCaptureRoom(), false)
  // Idle after the room capture is not idle before a start: no session runs again in this scan, and a person clip says so.
  assert.equal(provider.sessionEnded(), 'the scan ended for the room capture')
  assert.equal(provider.sessionFailed(), null, 'nothing failed')
  assert.equal(personClipBlocked(provider, 'arkit'), AR_STOPPED_REASON)
  await provider.start(fakeCanvas())
  assert.equal(provider.sessionEnded(), null, 'a new start forgets it')
  assert.equal(personClipBlocked(provider, 'arkit'), 'Person capture is off while ARKit runs the scan: both need the camera')
})

test('while RoomPlan has the session the scan reads and captures nothing more from it', async () => {
  const room = roomPlugin()
  const provider = await running(room)
  room.plugin.emit('pose', { timestamp: 1, transform: translation(1, 1.5, 0), projection: perspective(60, 0.75), tracking: 'normal' })
  assert.deepEqual(provider.getPose().position, { x: 1, y: 1.5, z: 0 })
  const pending = provider.captureRoom()
  // A pose already on its way over the bridge is RoomPlan's walk, not the scan's.
  room.plugin.emit('pose', { timestamp: 2, transform: translation(5, 1.5, 0), projection: perspective(60, 0.75), tracking: 'normal' })
  assert.deepEqual(provider.getPose().position, { x: 1, y: 1.5, z: 0 }, 'the pose is not read')
  await assert.rejects(provider.captureFrame(), /the scan ended for the room capture/, 'no photo from RoomPlan\'s walk')
  assert.equal(await provider.hitTestAsync(0.5, 0.5), null, 'no hit test either')
  assert.equal(await provider.captureDepth(), null)
  assert.equal(room.plugin.captures, 0, 'the plugin was not asked for a frame')
  assert.equal(room.plugin.hitCalls.length, 0)
  room.answer({ cancelled: true })
  assert.deepEqual(await pending, { outcome: 'cancelled' })
  await settle()
  assert.equal(room.plugin.stopped, 1, 'a cancelled room ends the scan session too: the walk is over')
})

test('a room RoomPlan did not finish is kept like any other, with the reason it stopped', async () => {
  const room = roomPlugin()
  const provider = await running(room)
  const pending = provider.captureRoom()
  room.answer({ room: SENT, stopped: 'RoomPlan did not finish the room in time.' })
  const result = await pending
  assert.equal(result.outcome, 'kept')
  if (result.outcome !== 'kept') return
  assert.equal(result.stopped, 'RoomPlan did not finish the room in time.')
  assert.equal(result.room.walls.length, 1)
  assert.deepEqual(provider.sceneGraph?.snapshot().planes.map((plane) => plane.semanticLabel), ['wall', 'door'])
})

test('RoomPlan\'s screen sends what it had measured whenever RoomPlan does not finish, and a finished room without a second tap', () => {
  const swift = read('mobile/ios/App/App/ScanARPlugin+RoomPlan.swift')
  const screen = swift.slice(swift.indexOf('final class RoomCaptureController'), swift.indexOf('final class RoomFrameCheck'))
  assert.match(screen, /captureView\.captureSession\.delegate = self/)
  assert.match(screen, /didUpdate room: CapturedRoom\) \{\n\s*DispatchQueue\.main\.async \{ self\.growing = room \}/)
  assert.match(screen, /if let room = growing, !room\.walls\.isEmpty \{\n\s*end\(\.unfinished\(room, reason\)\)/)
  // The time limit, RoomPlan stopping and a room it could not build: each goes through it, and nothing else gives up by itself.
  assert.equal([...screen.matchAll(/endUnfinished\("RoomPlan /g)].length, 3)
  assert.equal([...screen.matchAll(/end\(\.failed\(/g)].length, 1)
  const built = screen.slice(screen.indexOf('didPresent processedResult'))
  assert.match(built, /cancelButton\.isHidden = true/, 'Skip can no longer throw the finished room away')
  assert.match(built, /asyncAfter\(deadline: \.now\(\) \+ RoomCaptureController\.showFor\) \{ \[weak self\] in\n\s*self\?\.end\(\.kept\(processedResult\)\)/)
})

test('a refusal, and a room that does not read, still end the scan session, and say why', async () => {
  const refused = roomPlugin()
  const provider = await running(refused)
  const pending = provider.captureRoom()
  refused.refuse('RoomPlan stopped: the room is too large.')
  assert.deepEqual(await pending, { outcome: 'failed', reason: 'RoomPlan stopped: the room is too large.' })
  await settle()
  assert.equal(refused.plugin.stopped, 1)
  assert.equal(personClipBlocked(provider, 'arkit'), AR_STOPPED_REASON, 'the session ended all the same')

  const unread = roomPlugin()
  const other = await running(unread)
  const asked = other.captureRoom()
  unread.answer({ room: { ...SENT, version: ROOM_PLAN_VERSION + 1 } })
  assert.deepEqual(await asked, { outcome: 'unreadable', reason: 'unknown-version' })
  await settle()
  assert.equal(unread.plugin.stopped, 1)
})

test('no room capture after the session failed, or once the web runtime took over', async () => {
  const failed = roomPlugin()
  const provider = await running(failed)
  failed.plugin.emit('pose', { timestamp: 1, transform: translation(0, 1.5, 0), projection: perspective(60, 0.75), tracking: 'normal' })
  failed.plugin.emit('failed', { message: 'The camera was taken by another app.' })
  assert.equal(provider.canCaptureRoom(), false)
  assert.deepEqual(await provider.captureRoom(), { outcome: 'unavailable' })
  assert.equal(failed.asked(), 0)

  const handedOver = roomPlugin()
  handedOver.plugin.startFails = 'ARKit could not start'
  const web = new NativeARProvider(providerOptions(handedOver.plugin, {
    fallback: async () => ({
      start: async () => undefined,
      stop: () => undefined,
      captureFrame: async () => { throw new Error('unused') },
      hitTest: () => null,
      featurePoints: () => [],
      getPose: () => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
      isTracking: () => true,
      trackingStatus: () => 'NORMAL',
      getCameraFovY: () => 60,
      getCameraAspect: () => 0.75,
    }),
  }))
  await web.start(fakeCanvas())
  assert.equal(web.activeRuntime(), 'fallback')
  assert.equal(web.canCaptureRoom(), false)
  assert.deepEqual(await web.captureRoom(), { outcome: 'unavailable' })
  assert.equal(handedOver.asked(), 0)
})

// ── The upload: the room is its own part, and nothing else changes ───────────────────────────────────────

class NodeFileReader {
  result: ArrayBuffer | null = null
  onloadend: (() => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then(
      (buf) => {
        this.result = buf
        this.onloadend?.()
      },
      (err) => this.onerror?.(err),
    )
  }
}
;(globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader

let lastForm: FormData | null = null
;(globalThis as unknown as { fetch: unknown }).fetch = async (_url: string, init?: RequestInit) => {
  lastForm = init?.body as FormData
  return new Response(JSON.stringify({ filename: 'stored.glb' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

const store = { sessionId: 'sess-room-plan', detections: new Map(), currentRunDetections: () => new Map(), serverSessionOfThisRun: null } as unknown as DetectionStore
const cloud = {
  count: 3,
  toFloat32Array: () => Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  boundingBox: () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } }),
  estimateFloorY: () => 0,
} as unknown as PointCloud
const pose: Pose = { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }

async function upload(roomPlan?: RoomPlanRoom | null, roomOutline?: RoomOutline): Promise<FormData> {
  lastForm = null
  await exportToGLB({ store, pointCloud: cloud, poseHistory: [pose], ...(roomPlan !== undefined ? { roomPlan } : {}), ...(roomOutline ? { roomOutline } : {}) }, { download: false, upload: true })
  assert.ok(lastForm, 'the export uploaded')
  return lastForm
}

test('a captured room goes up as the roomPlan part, beside file and metadata, which do not change', async () => {
  const read = readRoomPlanRoom(SENT)
  assert.ok('room' in read)
  const form = await upload(read.room)
  assert.equal(ROOM_PLAN_PART, 'roomPlan')
  assert.deepEqual([...form.keys()], ['file', 'metadata', ROOM_PLAN_PART])
  assert.deepEqual(JSON.parse(String(form.get(ROOM_PLAN_PART))), read.room)
  const metadata = JSON.parse(String(form.get('metadata'))) as Record<string, unknown>
  assert.equal(Object.keys(metadata).some((key) => /room ?plan/i.test(key)), false, 'the metadata names no room')
  const glb = new Uint8Array(await (form.get('file') as Blob).arrayBuffer())
  assert.equal(new TextDecoder().decode(glb).includes('roomplan'), false, 'nor does the GLB')
})

test('without a room the upload is the one it always was: no roomPlan part', async () => {
  for (const roomPlan of [undefined, null]) {
    const form = await upload(roomPlan)
    assert.deepEqual([...form.keys()], ['file', 'metadata'], String(roomPlan))
  }
})

// ── The phone: what the Swift and the Xcode project give, read as text ──────────────────────────────────

const plugin = read('mobile/ios/App/App/ScanARPlugin.swift')
const roomSwift = read('mobile/ios/App/App/ScanARPlugin+RoomPlan.swift')
/** Swift without its comments, for a question about what the code does and not what it says. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

test('the iOS plugin registers captureRoom, says roomPlan only where RoomPlan runs, and checks it again when asked', () => {
  assert.ok(plugin.includes('CAPPluginMethod(name: "captureRoom", returnType: CAPPluginReturnPromise)'), 'registered for the page')
  assert.match(roomSwift, /@objc func captureRoom\(_ call: CAPPluginCall\)/, 'and implemented')
  assert.match(code(plugin), /"roomPlan": supported && ScanARPlugin\.canCaptureRooms,/, 'capabilities() says it where a session runs and RoomPlan does')
  assert.match(code(roomSwift), /static var canCaptureRooms: Bool \{ RoomCaptureSession\.isSupported \}/, 'which is LiDAR')
  assert.match(code(roomSwift), /guard ScanARPlugin\.canCaptureRooms else \{\s*call\.reject\(/, 'a call where it does not run is refused')
  assert.match(code(roomSwift), /guard self\.isScanRunning else \{\s*call\.reject\(/, 'and so is one with no scan to take the room on')
})

test('RoomPlan runs on the scan\'s own session, which keeps running for the page to end, after the Place\'s map is saved', () => {
  const swift = code(roomSwift)
  assert.match(swift, /RoomCaptureView\(frame: view\.bounds, arSession: session\)/, 'the scan\'s ARSession, not a session of its own')
  assert.match(swift, /captureSession\.stop\(pauseARSession: false\)/, 'RoomPlan stops without pausing the session')
  assert.doesNotMatch(swift, /\.pause\(\)/, 'nothing here pauses the session: the page ends it with stop()')
  const handOver = code(plugin).match(/func handOverSessionForRoom\([\s\S]*?\n {4}\}\n/)?.[0] ?? ''
  assert.ok(handOver, 'the hand-over is in ScanARPlugin.swift, where the session\'s state is')
  const quiet = handOver.indexOf('sendsSessionEvents = false')
  const forget = handOver.indexOf('autosaveName = nil')
  const save = handOver.indexOf('saveCurrentWorldMap(named: name)')
  assert.ok(quiet > 0 && forget > quiet && save > forget, 'events stop, then the map is saved once and never again from this session')
  assert.match(handOver, /stopAutosave\(\)/)
  assert.match(code(plugin), /private func tearDown\(\) \{\s*endRoomCapture\(/, 'a session that ends closes RoomPlan\'s screen first')
})

test('the room the Swift writes is the shape the reader reads, with RoomPlan\'s version and its furniture, and nothing on disk', () => {
  const swift = code(roomSwift)
  const roomObject = swift.slice(swift.indexOf('static func roomObject'), swift.indexOf('private static func furnitureObject'))
  const keys = [...roomObject.matchAll(/^\s*"(\w+)":/gm)].map((m) => m[1])
  assert.deepEqual(keys, ['version', 'source', 'roomPlanVersion', 'osVersion', 'capturedAt', 'frame', 'walls', 'doors', 'windows', 'openings', 'floors', 'objects'])
  assert.match(roomObject, /"version": 1,/)
  assert.equal(ROOM_PLAN_VERSION, 1, 'the version the Swift writes is the one the reader reads')
  assert.match(roomObject, /"source": "roomplan",/)
  assert.match(roomObject, /"roomPlanVersion": room\.version,/, 'RoomPlan\'s own data version goes with the room')
  const surface = swift.slice(swift.indexOf('private static func surfaceObject'), swift.indexOf('private static func confidenceName'))
  const surfaceKeys = [...surface.matchAll(/"(\w+)"/g)].map((m) => m[1])
  assert.deepEqual([...new Set(surfaceKeys)], ['id', 'dimensions', 'transform', 'confidence', 'isOpen', 'curved', 'parentId', 'polygonCorners'])
  const furniture = swift.slice(swift.indexOf('private static func furnitureObject'), swift.indexOf('private static func numbers'))
  assert.deepEqual([...furniture.matchAll(/^\s*"(\w+)":/gm)].map((m) => m[1]), ['id', 'category', 'dimensions', 'transform', 'confidence'])
  assert.doesNotMatch(swift, /FileManager|write\(to:|\.worldmap|ScanWorldMaps|CoreMotion|CMMotion/, 'nothing is written on the phone, and no motion data is read')
  assert.match(swift, /case \.scan|"scan"/, 'the frame check can say scan')
  assert.match(swift, /return "unverified"/, 'and says unverified otherwise')
})

test('the new Swift file is compiled into the app target', () => {
  const project = read('mobile/ios/App/App.xcodeproj/project.pbxproj')
  const buildFile = project.match(/(\w{24}) \/\* ScanARPlugin\+RoomPlan\.swift in Sources \*\/ = \{isa = PBXBuildFile; fileRef = (\w{24}) /)
  assert.ok(buildFile, 'a build file for it')
  assert.match(project, new RegExp(`${buildFile[2]} /\\* ScanARPlugin\\+RoomPlan\\.swift \\*/ = \\{isa = PBXFileReference; [^}]*path = "ScanARPlugin\\+RoomPlan\\.swift";`))
  const sources = project.match(/\/\* Sources \*\/ = \{\s*isa = PBXSourcesBuildPhase;[\s\S]*?files = \(([\s\S]*?)\);/)?.[1] ?? ''
  assert.match(sources, /ScanARPlugin\.swift in Sources/, "the app target's Sources phase was read")
  assert.ok(sources.includes(`${buildFile[1]} /* ScanARPlugin+RoomPlan.swift in Sources */`), "in the app target's Sources phase")
})

test('the saved scan says what came of asking for its room, and says nothing where it was not asked', async () => {
  const extras = async (outline?: RoomOutline) => {
    const file = new Uint8Array(await ((await upload(null, outline)).get('file') as Blob).arrayBuffer())
    const length = new DataView(file.buffer).getUint32(12, true)
    return (JSON.parse(new TextDecoder().decode(file.subarray(20, 20 + length))) as { scenes: Array<{ extras: Record<string, unknown> }> }).scenes[0]!.extras
  }
  const failed: RoomOutline = { outcome: 'failed', reason: 'RoomPlan stopped: the room is too large.' }
  assert.deepEqual((await extras(failed))['roomOutline'], failed)
  assert.equal('roomOutline' in await extras(), false)
})
