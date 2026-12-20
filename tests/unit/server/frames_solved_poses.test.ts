/**
 * The frame list of a video or photo upload, on the real server (server_core_harness.ts): the upload records no pose, so
 * GET /worlds/:slug/frames/:scanId takes each camera from the solve beside the keyframes (server/solved_frames.ts),
 * COLMAP's before LingBot-Map's, and leaves a capture's own poses alone.
 *
 *   node --test tests/unit/server/frames_solved_poses.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import type { FrameObservation } from '../../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { after, before, test } from 'node:test'

/** The smallest GLB the server takes for a scan. */
function glb(): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode('{"asset":{"version":"2.0"}} ')
  const bytes = new Uint8Array(20 + json.length)
  const view = new DataView(bytes.buffer)
  for (const [at, value] of [[0, 0x46546C67], [4, 2], [8, bytes.length], [12, json.length], [16, 0x4E4F534A]] as const) view.setUint32(at, value, true)
  bytes.set(json, 20)
  return bytes
}

/** The start of a JPEG of `width` x `height`: enough for the server to read its size. */
function jpegHead(width: number, height: number): Uint8Array {
  return Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 0, 0, 0, 0, 0, 0, 0, 0)
}

const LENS = { fx: 500, fy: 500, cx: 320, cy: 240, width: 640, height: 480 }
const TURNED = { fx: 510, fy: 510, cx: 240, cy: 320, width: 480, height: 640 }
/** COLMAP's matrix is a world-to-camera in OpenCV axes, so this camera stands at (1, 2, 3) and looks along +Z. */
const COLMAP_AT_123 = [[1, 0, 0, -1], [0, 1, 0, -2], [0, 0, 1, -3]]
/** LingBot-Map's is a camera-to-world, so this camera stands at (4, 5, 6). */
const LINGBOT_AT_456 = [[1, 0, 0, 4], [0, 1, 0, 5], [0, 0, 1, 6]]
/** A half turn about X, as OpenCV's axes (+Z ahead, +Y down) read in the frame list's (-Z ahead, +Y up). */
const HALF_TURN = { x: 1, y: 0, z: 0, w: 0 }

interface Session {
  /** What each keyframe's record holds besides its index, file and time. */
  records: object[]
  colmap?: { camera: object; otherCameras?: object[]; frames: object[] }
  lingbot?: { camera: object; frames: object[] }
  images?: Uint8Array[]
}

const SESSIONS: Record<string, Session> = {
  'sess-solved-same-size': {
    records: [{}, {}, { intrinsics: { fx: 410, fy: 410, width: 640, height: 480 } }],
    colmap: {
      camera: LENS, otherCameras: [{ ...LENS, fx: 675, fy: 677 }],
      frames: [1, 0, 2].map((cameraIndex, i) => ({ file: `kf-0000${i}.jpg`, cameraToWorld: COLMAP_AT_123, cameraIndex })),
    },
    images: [jpegHead(640, 480), jpegHead(640, 480), jpegHead(640, 480)],
  },
  // Both solved it; COLMAP did not place the third picture.
  'sess-solved-colmap': {
    records: [{}, {}, {}],
    colmap: { camera: LENS, frames: [{ file: 'kf-00000.jpg', cameraToWorld: COLMAP_AT_123 }, { file: 'kf-00001.jpg', cameraToWorld: COLMAP_AT_123 }] },
    lingbot: { camera: TURNED, frames: [{ file: 'kf-00000.jpg', cameraToWorld: LINGBOT_AT_456 }, { file: 'kf-00002.jpg', cameraToWorld: LINGBOT_AT_456 }] },
  },
  'sess-solved-lingbot': {
    records: [{}, { intrinsics: { width: 640, height: 480, fovYDeg: 70 } }],
    lingbot: { camera: LENS, frames: [{ file: 'kf-00000.jpg', cameraToWorld: LINGBOT_AT_456 }, { file: 'kf-00001.jpg', cameraToWorld: LINGBOT_AT_456 }] },
  },
  // A capture that recorded its own poses: a solve of it is in another frame, so it fills nothing in.
  'sess-solved-device': {
    records: [{ pose: { position: { x: 7, y: 8, z: 9 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }, {}],
    colmap: { camera: LENS, frames: [{ file: 'kf-00000.jpg', cameraToWorld: COLMAP_AT_123 }, { file: 'kf-00001.jpg', cameraToWorld: COLMAP_AT_123 }] },
  },
  // Photos held both ways: a lens for each size, and the picture says which is its own.
  'sess-solved-turned': {
    records: [{}, {}],
    colmap: { camera: LENS, otherCameras: [TURNED], frames: [{ file: 'kf-00000.jpg', cameraToWorld: COLMAP_AT_123 }, { file: 'kf-00001.jpg', cameraToWorld: COLMAP_AT_123 }] },
    images: [jpegHead(480, 640), jpegHead(640, 480)],
  },
}

const scanFile = (sessionId: string): string => `1700000000001_${sessionId}.glb`

async function seed(dirs: { scansDir: string; sessionsDir: string }): Promise<void> {
  for (const [sessionId, session] of Object.entries(SESSIONS)) {
    const dir = `${dirs.sessionsDir}/${sessionId}`
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(`${dir}/session.json`, JSON.stringify({ sessionId, source: 'photo-ingest' }))
    const lines = session.records.map((extra, i) => JSON.stringify({ index: i, file: `kf-0000${i}.jpg`, timestamp: i, ...extra }))
    await fs.writeFile(`${dir}/keyframes.jsonl`, lines.join('\n') + '\n')
    if (session.colmap) await fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify(session.colmap))
    if (session.lingbot) await fs.writeFile(`${dir}/lingbot-map.poses.json`, JSON.stringify(session.lingbot))
    for (const [i, image] of (session.images ?? []).entries()) await fs.writeFile(`${dir}/kf-0000${i}.jpg`, image)
    await fs.writeFile(`${dirs.scansDir}/${scanFile(sessionId)}`, glb())
    await fs.writeFile(`${dirs.scansDir}/${scanFile(sessionId).replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId, name: sessionId }))
  }
}

let server: RunningServer
before(async () => {
  server = await startServer({}, seed)
})
after(async () => {
  await server.stop()
})

async function framesOf(sessionId: string): Promise<FrameObservation[]> {
  const world = (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>()
  const scan = world.scans.find((row) => row.filename === scanFile(sessionId))
  assert(scan, `no scan for ${sessionId}\n${server.log()}`)
  return (await server.get(`/worlds/default/frames/${scan.scanId}`)).json<{ frames: FrameObservation[] }>().frames
}

test("an upload's frames take COLMAP's cameras and lens, and one it did not place stays unposed", async () => {
  const [first, second, third] = await framesOf('sess-solved-colmap')
  assertEquals([first!.posed, first!.poseSource, first!.pose], [true, 'colmap', { position: { x: 1, y: 2, z: 3 }, rotation: HALF_TURN }])
  assertEquals([second!.posed, second!.poseSource], [true, 'colmap'])
  assertEquals({ ...first!.intrinsics, fovYDeg: Math.round(first!.intrinsics.fovYDeg!) }, { ...LENS, fovYDeg: 51 })
  assertEquals([first!.frustum.aspect, Math.round(first!.frustum.fovYDeg)], [640 / 480, 51])
  assertEquals([third!.posed, third!.poseSource, third!.pose.position], [false, undefined, { x: 0, y: 0, z: 0 }], 'not from LingBot: its frame is another')
})

test("with no COLMAP solve they take LingBot-Map's, and a lens the capture recorded is kept", async () => {
  const [first, second] = await framesOf('sess-solved-lingbot')
  assertEquals([first!.posed, first!.poseSource, first!.pose], [true, 'lingbot', { position: { x: 4, y: 5, z: 6 }, rotation: HALF_TURN }])
  assertEquals([first!.intrinsics.fx, first!.intrinsics.width], [500, 640])
  assertEquals([second!.intrinsics.fovYDeg, second!.intrinsics.fx], [70, undefined])
})

test('a capture with poses of its own is left as it recorded them', async () => {
  const [first, second] = await framesOf('sess-solved-device')
  assertEquals([first!.posed, first!.poseSource, first!.pose.position], [true, 'device', { x: 7, y: 8, z: 9 }])
  assertEquals([second!.posed, second!.poseSource], [false, undefined])
})

test('frame review uses the fitted camera index and keeps the recorded lens on a bad reference', async () => {
  const frames = await framesOf('sess-solved-same-size')
  assertEquals(frames.map(f => f.intrinsics.fx), [675, 500, 410])
})

test('each picture of a set held both ways takes the lens of its own size', async () => {
  const [first, second] = await framesOf('sess-solved-turned')
  assertEquals([first!.intrinsics.fx, first!.intrinsics.width], [510, 480])
  assertEquals([second!.intrinsics.fx, second!.intrinsics.width], [500, 640])
})
