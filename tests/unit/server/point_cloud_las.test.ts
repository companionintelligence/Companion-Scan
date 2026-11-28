/**
 * A scan's point cloud as LAS (server/point_cloud_las.ts), from real files in temp folders, read back by ./las_reader.ts.
 *
 *   - LingBot-Map: fitted to the capture's AR poses and turned Z up, in metres only when the capture's runtime measured
 *     in metres, with its photograph colours; left in its own frame, and said not to be metric, when the fit is refused;
 *     refused when its run judged it degenerate.
 *   - Live: the scanner's `point-cloud` node of the scan's GLB, through the node's transform, with its height-ramp
 *     colour; a solver's cloud in a GLB is not offered as it. What the sidecar records about tracking interruptions goes
 *     into the file, with a warning when the points may not share one frame; a GLB declaring too much is refused.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'

import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

import { makeTempDir } from '../../../server/fs_util.ts'
import { buildLingBotMapGlb } from '../../../server/lingbot-map/lingbot_map_glb.ts'
import {
  LIVE_CLOUD_MAX_POINTS,
  LIVE_GLB_MAX_ACCESSOR_VALUES,
  type ScanLasOptions,
  type ScanLasResult,
  scanPointCloudLas,
} from '../../../server/point_cloud_las.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import type { PointCloudLasProvenance } from '../../../src/world/types.ts'
import { apply3, LINGBOT_TILTED, type Vec3, writeCapturedRoom } from './floor_plan_fixtures.ts'
import { lasProvenance, lingbotPly, readLas } from './las_reader.ts'

const BASE = '1700000000000_room'
const SESSION = 'sess-las-room'
const NOW = new Date('2026-11-27T12:00:00Z')

/** The sidecar the scanner writes for a scan it never calibrated (src/export/gltf.ts). */
const UNCALIBRATED = { sessionId: SESSION, calibrationMethod: null, calibration: null, scaleKind: null, scaleMode: null }

/** Points of the room as the AR session has them (Y up), and their colours. */
const AR_POINTS: Vec3[] = [[0, 0, 0], [4, 0, 0], [4, 2.5, 3], [1.234, 1.5, 0.5], [0, 2.5, 3]]
const COLOURS: Vec3[] = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [10, 20, 30], [255, 255, 255]]
/** Where each belongs in the file: (x, -z, y). */
const Z_UP = AR_POINTS.map(([x, y, z]) => [x, -z, y])

/** The same points in LingBot's frame: p_lb = s·R·p_ar + t. */
const inLingbotFrame = (p: Vec3): number[] =>
  apply3(LINGBOT_TILTED.rotation, p).map((v, i) => LINGBOT_TILTED.scale * v + LINGBOT_TILTED.translation[i]!)

interface Rig {
  scansDir: string
  sessionsDir: string
  session: string
  las(source: ScanLasOptions['source'], sidecar?: Record<string, unknown> | null, filename?: string): Promise<ScanLasResult>
}

async function withRig(run: (rig: Rig) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'las-' })
  try {
    const scansDir = `${root}/scans`
    const sessionsDir = `${root}/sessions`
    const session = `${sessionsDir}/${SESSION}`
    await fs.mkdir(scansDir, { recursive: true })
    await fs.mkdir(session, { recursive: true })
    await run({
      scansDir,
      sessionsDir,
      session,
      las: (source, sidecar = UNCALIBRATED, filename = `${BASE}.glb`) =>
        scanPointCloudLas({ filename, source, scansDir, sessionsDir, meta: sidecar ?? {}, sidecar, now: NOW }),
    })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

/** A captured room's cameras, with the cloud replaced by AR_POINTS carried into LingBot's frame. */
async function captured(session: string, scaleMode?: string): Promise<void> {
  await writeCapturedRoom(session, { write: { cloud: false }, scaleMode })
  await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, lingbotPly(AR_POINTS.map(inLingbotFrame), COLOURS))
}

function ok(result: ScanLasResult) {
  assert(result.ok, JSON.stringify(result))
  const las = readLas(result.bytes)
  const provenance = lasProvenance<PointCloudLasProvenance>(las)
  assertEquals(provenance, result.provenance, 'the record in the file is the one reported')
  return { las, provenance, name: result.downloadName }
}

/** Every file coordinate within the stored step of `want`, plus what float32 input costs. */
function assertPositions(las: ReturnType<typeof readLas>, want: number[][], tolerance = 0.001) {
  assertEquals(las.pointCount, want.length)
  las.points.forEach((point, i) => {
    point.position.forEach((v, k) => assert(Math.abs(v - want[i]![k]!) <= tolerance, `point ${i} axis ${k}: ${v} vs ${want[i]![k]}`))
  })
}

test('a LingBot-Map cloud is fitted to the AR poses, turned Z up, coloured, and in metres when WebXR posed it', async () => {
  await withRig(async ({ session, las }) => {
    await captured(session, 'webxr-metric')
    const { las: file, provenance, name } = ok(await las('lingbot-map'))
    assertEquals(name, `${BASE}.lingbot-map.las`)
    assertEquals(file.version, '1.2')
    assertEquals(file.systemIdentifier, 'LingBot-Map estimate')
    assertEquals(file.generatingSoftware, 'Companion Scan LAS export')
    assertEquals(file.scale, [0.001, 0.001, 0.001])
    assertPositions(file, Z_UP)
    assertEquals(file.pointFormat, 2)
    assertEquals(file.points.map((p) => p.rgb), COLOURS.map(([r, g, b]) => [r * 257, g * 257, b * 257] as Vec3))

    assertEquals(file.vlrs[0]!.description, 'estimated, not surveyed')
    assertEquals(provenance.scanId, scanIdFor(`${BASE}.glb`))
    assertEquals(provenance.sessionId, SESSION)
    assertEquals(provenance.estimate, 'estimated, not surveyed')
    assertEquals(provenance.scaleKind, 'metric')
    assertEquals(provenance.units, 'm')
    assertEquals(provenance.metric, true)
    assertEquals(provenance.frame, 'scan')
    assertEquals(provenance.colour, 'camera')
    assertEquals(provenance.pointCount, AR_POINTS.length)
    assertEquals(provenance.droppedPoints, 0)
    assertEquals(provenance.sourceFile, 'lingbot-map.point-cloud.ply')
    assert(provenance.alignment && Math.abs(provenance.alignment.scale - 1 / LINGBOT_TILTED.scale) < 1e-3)
    assertStringIncludes(provenance.unitsNote, 'in metres')
  })
})

test('the unit is the scan\'s: estimated and unknown units are not called metric, and a calibration is not overridden', async () => {
  const cases = [
    { mode: 'absolute-ready', sidecar: UNCALIBRATED, kind: 'estimated-metric', units: 'm-estimated' },
    { mode: 'responsive-unconfigured', sidecar: UNCALIBRATED, kind: 'arbitrary', units: 'session' },
    { mode: undefined, sidecar: UNCALIBRATED, kind: 'unrecorded', units: 'session' },
    // A calibration's unit wins over the keyframes', and one that recorded none leaves the session's own units.
    { mode: 'webxr-metric', sidecar: { sessionId: SESSION, calibrationMethod: 'two-point-ground', scaleKind: 'arbitrary' }, kind: 'arbitrary', units: 'session' },
    { mode: 'webxr-metric', sidecar: { sessionId: SESSION, calibrationMethod: 'two-point-ground' }, kind: 'unrecorded', units: 'session' },
  ]
  for (const wanted of cases) {
    await withRig(async ({ session, las }) => {
      await captured(session, wanted.mode)
      const { provenance } = ok(await las('lingbot-map', wanted.sidecar))
      assertEquals([provenance.scaleKind, provenance.units, provenance.metric], [wanted.kind, wanted.units, false], JSON.stringify(wanted))
      assertStringIncludes(provenance.unitsNote, 'not metric')
    })
  }
})

test('a cloud the poses cannot be fitted to is written as stored, and said not to be metric', async () => {
  await withRig(async ({ session, las }) => {
    await writeCapturedRoom(session, { write: { cloud: false }, noArPoses: true, scaleMode: 'webxr-metric' })
    const stored = [[0.25, -1.5, 3], [1, 2, -0.5]]
    await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, lingbotPly(stored))
    const { las: file, provenance } = ok(await las('lingbot-map'))
    assertPositions(file, stored)
    assertEquals(file.pointFormat, 0, 'a PLY with no colour gives a LAS with none')
    assertEquals(provenance.colour, 'none')
    assertEquals([provenance.scaleKind, provenance.units, provenance.metric, provenance.frame], ['arbitrary', 'cloud', false, 'cloud'])
    assertStringIncludes(provenance.alignmentSkippedReason ?? '', 'no AR poses')
    assertStringIncludes(provenance.unitsNote, 'not metric')
    assertEquals(provenance.alignment, undefined)
  })
})

test('a point that is not finite is left out and counted', async () => {
  await withRig(async ({ session, las }) => {
    await fs.writeFile(
      `${session}/lingbot-map.point-cloud.ply`,
      lingbotPly([[1, 1, 1], [Number.NaN, 0, 0], [2, 2, 2]], [[1, 1, 1], [2, 2, 2], [3, 3, 3]]),
    )
    const { las: file, provenance } = ok(await las('lingbot-map'))
    assertPositions(file, [[1, 1, 1], [2, 2, 2]])
    assertEquals(file.points.map((p) => p.rgb), [[257, 257, 257], [771, 771, 771]])
    assertEquals(provenance.droppedPoints, 1)
  })
})

test('a LingBot-Map cloud that is absent, degenerate, unreadable or empty is refused with the reason', async () => {
  await withRig(async ({ session, las }) => {
    const refusal = async () => {
      const result = await las('lingbot-map')
      assert(!result.ok, 'refused')
      return result
    }
    const absent = await refusal()
    assertEquals(absent.status, 404)
    assertStringIncludes(absent.body.remediation ?? '', 'lingbot-map-reconstruct')

    await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, 'not a ply')
    assertEquals((await refusal()).status, 422)

    await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, lingbotPly([]))
    assertEquals((await refusal()).status, 404)

    await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, lingbotPly([[0, 0, 0]]))
    await fs.writeFile(
      `${session}/lingbot-map.manifest.json`,
      JSON.stringify({ status: 'error', error: 'collapsed', quality: { degenerate: true, reasons: ['collapsed-extent'] } }),
    )
    const degenerate = await refusal()
    assertEquals(degenerate.status, 409)
    assertEquals(degenerate.body.reasons, ['collapsed-extent'])
    assertEquals(degenerate.body.error, 'collapsed')
  })
})

/**
 * A scan GLB as the scanner exports it: a `point-cloud` node of float positions and height-ramp colours under floor and
 * room groups, with a camera path beside it. `scale` and `translation` go on the node, as a quantizing pass puts them.
 */
async function liveGlb(opts: { colour?: boolean; scale?: number; translation?: Vec3 } = {}): Promise<Uint8Array> {
  const scale = opts.scale ?? 1
  const t = opts.translation ?? [0, 0, 0]
  const doc = new Document()
  const buffer = doc.createBuffer()
  const accessor = (values: number[]) => doc.createAccessor().setType('VEC3').setArray(Float32Array.from(values)).setBuffer(buffer)
  const prim = doc.createPrimitive()
    .setMode(Primitive.Mode.POINTS)
    .setAttribute('POSITION', accessor(AR_POINTS.flatMap((p) => p.map((v, k) => (v - t[k]!) / scale))))
  if (opts.colour ?? true) prim.setAttribute('COLOR_0', accessor(COLOURS.flatMap((c) => c.map((v) => v / 255))))
  const cloud = doc.createNode('point-cloud')
    .setMesh(doc.createMesh().addPrimitive(prim))
    .setScale([scale, scale, scale])
    .setTranslation(t)
    .setExtras({ type: 'slam_feature_points', count: AR_POINTS.length })
  const path = doc.createNode('camera-path').setMesh(doc.createMesh().addPrimitive(
    doc.createPrimitive().setMode(Primitive.Mode.LINE_STRIP).setAttribute('POSITION', accessor([9, 9, 9, 8, 8, 8])),
  ))
  const room = doc.createNode('room').addChild(cloud).addChild(path)
  doc.createScene().addChild(doc.createNode('floor').addChild(room))
  return await new NodeIO().writeBinary(doc)
}

test('the live cloud is the scanner\'s node of the scan GLB, through its transform, Z up, with its height-ramp colour', async () => {
  for (const placed of [{}, { scale: 2.47, translation: [0, 1.3, 0] as Vec3 }]) {
    await withRig(async ({ scansDir, session, las }) => {
      await writeCapturedRoom(session, { write: { cloud: false }, scaleMode: 'native-metric' })
      await fs.writeFile(`${scansDir}/${BASE}.glb`, await liveGlb(placed))
      const { las: file, provenance, name } = ok(await las('live'))
      assertEquals(name, `${BASE}.live.las`)
      assertEquals(file.systemIdentifier, 'AR tracking estimate')
      assertPositions(file, Z_UP)
      file.points.forEach((point, i) => {
        point.rgb!.forEach((v, k) => assert(Math.abs(v - COLOURS[i]![k]! * 257) <= 1, `colour ${i}/${k}: ${v}`))
      })
      assertEquals(provenance.source, 'live')
      assertEquals(provenance.sourceFile, `${BASE}.glb`)
      assertEquals(provenance.colour, 'height-ramp')
      assertEquals([provenance.scaleKind, provenance.units, provenance.metric, provenance.frame], ['metric', 'm', true, 'scan'])
      assertEquals(provenance.estimate, 'estimated, not surveyed')
    })
  }
})

test('a live cloud with no colour or no session says so', async () => {
  await withRig(async ({ scansDir, las }) => {
    await fs.writeFile(`${scansDir}/${BASE}.glb`, await liveGlb({ colour: false }))
    const { las: file, provenance } = ok(await las('live', null))
    assertEquals(file.pointFormat, 0)
    assertPositions(file, Z_UP)
    assertEquals([provenance.colour, provenance.scaleKind, provenance.units, provenance.metric], ['none', 'unrecorded', 'session', false])
    assertEquals(provenance.sessionId, undefined, 'a scan name that is no session id names no session')
  })
})

test('a solver\'s cloud, a missing GLB and an unreadable one are not offered as the live cloud', async () => {
  await withRig(async ({ scansDir, las }) => {
    const status = async () => {
      const result = await las('live')
      assert(!result.ok, 'refused')
      return result.status
    }
    assertEquals(await status(), 404, 'no GLB')
    const solved = await buildLingBotMapGlb(
      lingbotPly([[1, 2, 3]]),
      { source: 'colmap', pointCount: 1, poseCount: 0, sessionId: SESSION, manifestPath: 'm' },
      { quantize: false },
    )
    await fs.writeFile(`${scansDir}/${BASE}.glb`, solved.bytes)
    assertEquals(await status(), 404, 'a COLMAP seed cloud is in solver units, not what the phone recorded')
    await fs.writeFile(`${scansDir}/${BASE}.glb`, 'not a glb')
    assertEquals(await status(), 422)
  })
})

test('a live file repeats what the sidecar records about tracking, and warns when the points may not share one frame', async () => {
  /** The sidecar's two records (src/export/gltf.ts), and what the file should then say. */
  const cases = [
    { shifts: 2, mixed: true, note: /interrupted \(2 recorded\).*may not share one frame.*offset or rotated/ },
    { shifts: undefined, mixed: true, note: /^The points come from more than one stretch of tracking/ },
    { shifts: 1, mixed: undefined, note: /interrupted \(1 recorded\).*not recorded: they may not share one frame/ },
    // One stretch of tracking holds every point, or nothing was interrupted: facts, and no warning.
    { shifts: 1, mixed: false, note: undefined },
    { shifts: 0, mixed: false, note: undefined },
    // A sidecar from before these were recorded: neither is filled in.
    { shifts: undefined, mixed: undefined, note: undefined },
  ]
  for (const wanted of cases) {
    await withRig(async ({ scansDir, session, las }) => {
      await writeCapturedRoom(session, { write: { cloud: false }, scaleMode: 'webxr-metric' })
      await fs.writeFile(`${scansDir}/${BASE}.glb`, await liveGlb())
      const sidecar = {
        ...UNCALIBRATED,
        ...(wanted.shifts === undefined ? {} : { qualitySummary: { frameShifts: wanted.shifts } }),
        ...(wanted.mixed === undefined ? {} : { frameEpochs: { mixedEpochs: wanted.mixed } }),
      }
      const { provenance } = ok(await las('live', sidecar))
      const about = JSON.stringify({ shifts: wanted.shifts, mixed: wanted.mixed })
      assertEquals(provenance.frameShifts, wanted.shifts, about)
      assertEquals(provenance.mixedEpochs, wanted.mixed, about)
      assertEquals('frameShifts' in provenance, wanted.shifts !== undefined, about)
      assertEquals('mixedEpochs' in provenance, wanted.mixed !== undefined, about)
      if (wanted.note) assert(wanted.note.test(provenance.frameNote ?? ''), `${about}: ${provenance.frameNote}`)
      else assertEquals(provenance.frameNote, undefined, about)
      // The unit is still the runtime's metre: the warning is about the frame.
      assertEquals([provenance.units, provenance.metric], ['m', true], about)
    })
  }
})

/**
 * A GLB of a few hundred bytes and no binary data: its one accessor has no buffer view, so it reads as `count` zeros.
 * `clouds` scanner nodes share it.
 */
function declaredGlb(count: number, opts: { clouds?: number; sparse?: number } = {}): Uint8Array {
  const clouds = opts.clouds ?? 1
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: Array.from({ length: clouds }, (_, i) => i) }],
    nodes: Array.from({ length: clouds }, () => ({ name: 'point-cloud', mesh: 0, extras: { type: 'slam_feature_points' } })),
    meshes: [{ primitives: [{ mode: 0, attributes: { POSITION: 0 } }] }],
    accessors: [{
      componentType: 5126,
      type: 'VEC3',
      count,
      ...(opts.sparse ? { sparse: { count: opts.sparse, indices: { componentType: 5125 }, values: {} } } : {}),
    }],
  }
  let text = JSON.stringify(json)
  text += ' '.repeat((4 - (text.length % 4)) % 4)
  const chunk = new TextEncoder().encode(text)
  const bytes = new Uint8Array(20 + chunk.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, chunk.length, true)
  view.setUint32(16, 0x4e4f534a, true) // 'JSON'
  bytes.set(chunk, 20)
  return bytes
}

test('a small GLB that declares a huge cloud is refused, not expanded', async () => {
  await withRig(async ({ scansDir, las }) => {
    const answer = async (glb: Uint8Array) => {
      assert(glb.length < 2000, `${glb.length} bytes`)
      await fs.writeFile(`${scansDir}/${BASE}.glb`, glb)
      return await las('live', null)
    }
    // The hand-written container is a readable one.
    assertEquals(ok(await answer(declaredGlb(3))).las.pointCount, 3)

    for (const glb of [
      declaredGlb(LIVE_CLOUD_MAX_POINTS + 1),
      // Each use of a shared accessor counts.
      declaredGlb(LIVE_CLOUD_MAX_POINTS / 2 + 1, { clouds: 2 }),
      // Over the limit on what is decoded at all: refused before anything is allocated for it.
      declaredGlb(LIVE_GLB_MAX_ACCESSOR_VALUES),
      declaredGlb(1_000_000_000),
      declaredGlb(3, { sparse: 1_000_000_000 }),
    ]) {
      const result = await answer(glb)
      assert(!result.ok, 'refused')
      assertEquals(result.status, 422)
      assertStringIncludes(result.body.error, 'more data than this export reads')
    }
  })
})
