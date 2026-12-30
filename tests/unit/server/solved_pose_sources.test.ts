/**
 * Each pose solver's file is read the way that solver writes it.
 *
 * `colmap.poses.json` and `lingbot-map.poses.json` have one shape and one key, `cameraToWorld`, and the matrices under it
 * are not the same thing: COLMAP's is an OpenCV world-to-camera, LingBot-Map's an OpenCV camera-to-world
 * (p_world = R·p_camera + t; LingBot's commit b9dd1b1de5 corrected the docstring that said otherwise). The server inverted
 * both, so every camera LingBot solved but its first was read in the wrong place: a splat trained on its poses, the floor
 * plan and the LAS export all started from that.
 *
 * And what one solver left goes with that solver's poses: its lens, its cloud as the seed, its verdict on itself.
 *
 * Run: node --test tests/unit/server/solved_pose_sources.test.ts
 */
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { buildPosesJson } from '../../../server/colmap/colmap_model.ts'
import {
  buildBrushDataset,
  lensForFrame,
  lensForPicture,
  openCvC2wToOpenGl,
  openCvW2cToC2w,
  readLingbotPoses,
  readSolvedPoseFile,
  readSolvedPoses,
} from '../../../server/splat/splat_train_dataset.ts'
import { runSplatTrain } from '../../../server/splat/splat_train.ts'
import { runSpirulaTrain } from '../../../server/splat/spirula_train.ts'

type V3 = [number, number, number]

const TINY_JPEG = jpeg(2, 2)

/** A baseline JPEG header (SOF0) for a picture of this size. */
function jpeg(w: number, h: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ])
}

const kf = (i: number) => `kf-${String(i).padStart(5, '0')}.jpg`

/** A camera: where it stands, and its axes (OpenCV: right, down, forward) as the columns of a rotation. */
interface Camera {
  centre: V3
  r: number[][]
}

/** A camera at `centre`, turned `yaw` about y and then `pitch` about its own x. */
function camera(centre: V3, yaw: number, pitch: number): Camera {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
  return { centre, r: [[cy, sy * sp, sy * cp], [0, cp, -sp], [-sy, cy * sp, cy * cp]] }
}

/** A world point in the camera's own OpenCV axes: x right, y down, z ahead. */
function seenBy({ centre, r }: Camera, p: V3): V3 {
  const d = p.map((v, i) => v - centre[i]!)
  return [0, 1, 2].map((k) => r[0]![k]! * d[0]! + r[1]![k]! * d[1]! + r[2]![k]! * d[2]!) as V3
}

/** The same through a matrix the reader returned: OpenGL axes, x right, y up, z behind. */
function seenThrough(m: number[][], p: V3): V3 {
  return seenBy({ centre: [m[0]![3]!, m[1]![3]!, m[2]![3]!], r: m.slice(0, 3).map((row) => row.slice(0, 3)) }, p)
}

/** As scripts/lingbot_map_worker.py stores it: camera-to-world, [R | centre]. */
const lingbotEntry = ({ centre, r }: Camera) => r.map((row, i) => [...row, centre[i]!])

/** As COLMAP stores it: world-to-camera, [Rᵀ | -Rᵀ·centre]. */
function colmapEntry(c: Camera): number[][] {
  const t = seenBy(c, [0, 0, 0])
  return [0, 1, 2].map((k) => [c.r[0]![k]!, c.r[1]![k]!, c.r[2]![k]!, t[k]!])
}

/** A short walk, turning: no camera but the first is at the origin or unturned. */
const WALK = [
  camera([0, 0, 0], 0, 0),
  camera([0.8, -0.1, 0.4], 0.7, 0.1),
  camera([1.5, 0.05, 1.6], 1.6, -0.2),
  camera([0.9, 0.1, 2.8], 2.9, 0.15),
]

/** Points of a room around that walk. */
const ROOM: V3[] = [[2, 0.5, 3], [-1, -1, 1], [0.3, 0.2, -2], [3, 1, 0]]

function assertSameCamera(m: number[][] | null | undefined, c: Camera): void {
  assert(m, 'the matrix is read')
  for (const p of ROOM) {
    const [x, y, z] = seenBy(c, p)
    const got = seenThrough(m, p)
    ;[x, -y, -z].forEach((want, k) => assertAlmostEquals(got[k]!, want, 1e-9))
  }
}

/** A pose-less session (as photo and video ingest write them) with one keyframe per camera of the walk. */
async function withWalk(fn: (dir: string) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'solved-pose-sources-' })
  const dir = `${root}/sess-walk`
  try {
    await fs.mkdir(dir, { recursive: true })
    for (let i = 0; i < WALK.length; i++) await fs.writeFile(`${dir}/${kf(i)}`, TINY_JPEG)
    await fs.writeFile(`${dir}/keyframes.jsonl`, WALK.map((_, i) => JSON.stringify({ index: i, file: kf(i) })).join('\n') + '\n')
    await fn(dir)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

const posesOf = (entry: (c: Camera) => number[][]) =>
  JSON.stringify({ frames: WALK.map((c, i) => ({ file: kf(i), cameraToWorld: entry(c) })) })

test('a camera written the way each solver writes it is the same camera once read', () => {
  for (const c of WALK) {
    assertSameCamera(openCvC2wToOpenGl(lingbotEntry(c)), c)
    assertSameCamera(openCvW2cToC2w(colmapEntry(c)), c)
  }
})

test('the LingBot converter takes 3×4, 4×4 and flat matrices, and refuses anything else', () => {
  const rows = lingbotEntry(WALK[1]!)
  const want = openCvC2wToOpenGl(rows)
  assertEquals(openCvC2wToOpenGl([...rows, [0, 0, 0, 1]]), want)
  assertEquals(openCvC2wToOpenGl(rows.flat()), want)
  assertEquals(openCvC2wToOpenGl([...rows.flat(), 0, 0, 0, 1]), want)
  for (const bad of [null, [], [1, 2, 3], [[1, 0, 0, 0], [0, 1, 0, 0]], [[1, 0, 0, NaN], [0, 1, 0, 0], [0, 0, 1, 0]]]) {
    assertEquals(openCvC2wToOpenGl(bad), null)
  }
})

test('each solver\'s file gives the cameras that solver solved', async () => {
  for (const [name, entry] of [['lingbot-map.poses.json', lingbotEntry], ['colmap.poses.json', colmapEntry]] as const) {
    await withWalk(async (dir) => {
      await fs.writeFile(`${dir}/${name}`, posesOf(entry))
      const poses = await readSolvedPoses(dir)
      WALK.forEach((c, i) => assertSameCamera(poses?.get(kf(i)), c))
    })
  }
})

test('readLingbotPoses gives LingBot\'s own cameras with a COLMAP solve beside them', async () => {
  await withWalk(async (dir) => {
    await fs.writeFile(`${dir}/lingbot-map.poses.json`, posesOf(lingbotEntry))
    await fs.writeFile(`${dir}/colmap.poses.json`, posesOf((c) => colmapEntry({ ...c, centre: [9, 9, 9] })))
    const poses = await readLingbotPoses(dir)
    WALK.forEach((c, i) => assertSameCamera(poses?.get(kf(i)), c))
  })
})

test('a splat dataset posed by LingBot stands its cameras where LingBot put them', async () => {
  await withWalk(async (dir) => {
    await fs.writeFile(`${dir}/lingbot-map.poses.json`, posesOf(lingbotEntry))
    const ds = await buildBrushDataset({ sessionDir: dir })
    const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as {
      frames: Array<{ file_path: string; transform_matrix: number[][] }>
    }
    assertEquals(frames.map((f) => f.file_path), WALK.map((_, i) => `images/${kf(i)}`))
    frames.forEach((f, i) => assertSameCamera(f.transform_matrix, WALK[i]!))
  })
})

// ─── One solver's lens, cloud and verdict go with its own poses ──────────────

/** A binary xyz PLY of a filled cube `size` units a side. */
function cube(size: number): Uint8Array {
  const n = 1000
  const head = new TextEncoder().encode(
    `ply\nformat binary_little_endian 1.0\nelement vertex ${n}\nproperty float x\nproperty float y\nproperty float z\nend_header\n`,
  )
  const body = new DataView(new ArrayBuffer(n * 12))
  for (let i = 0; i < n; i++) {
    ;[i % 10, Math.floor(i / 10) % 10, Math.floor(i / 100)].forEach((v, k) => body.setFloat32(i * 12 + k * 4, (v * size) / 9, true))
  }
  return new Uint8Array([...head, ...new Uint8Array(body.buffer)])
}

const COLMAP_LENS = { fx: 800, fy: 800, cx: 355, cy: 470, width: 720, height: 960 }

/** Both solvers' files. COLMAP's carries its lens and, when `unusable`, its verdict on itself. */
async function writeBothSolvers(dir: string, unusable: boolean): Promise<void> {
  await fs.writeFile(`${dir}/lingbot-map.poses.json`, posesOf(lingbotEntry))
  await fs.writeFile(`${dir}/lingbot-map.point-cloud.ply`, cube(4))
  await fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify({ ...JSON.parse(posesOf(colmapEntry)), camera: COLMAP_LENS, seedSha256: createHash('sha256').update(cube(9)).digest('hex') }))
  await fs.writeFile(`${dir}/colmap.point-cloud.ply`, cube(9))
  await fs.writeFile(`${dir}/colmap-poses.manifest.json`, JSON.stringify({ status: 'ok', quality: { degenerate: unusable } }))
}

test('the lens and the seed cloud come from the solver the poses came from', async () => {
  for (const unusable of [false, true]) {
    await withWalk(async (dir) => {
      await writeBothSolvers(dir, unusable)
      const ds = await buildBrushDataset({ sessionDir: dir })
      assertEquals(ds.poseCoverage?.source, unusable ? 'lingbot-map.poses.json' : 'colmap.poses.json')
      assertEquals(new Uint8Array(await fs.readFile(ds.seedPlyPath!)), cube(unusable ? 4 : 9))
      const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as { frames: Array<{ fl_x: number; cx: number }> }
      const colmapFocal = (COLMAP_LENS.fx * 2) / COLMAP_LENS.width
      for (const f of frames) assertEquals(Math.abs(f.fl_x - colmapFocal) < 1e-9, !unusable)
    })
  }
})

test('a solver that left no cloud is not given the other solver\'s', async () => {
  await withWalk(async (dir) => {
    await writeBothSolvers(dir, false)
    await fs.rm(`${dir}/colmap.point-cloud.ply`)
    const ds = await buildBrushDataset({ sessionDir: dir })
    assertEquals(ds.poseCoverage?.source, 'colmap.poses.json')
    assertEquals(ds.seedPlyPath, undefined)
    assertEquals('ply_file_path' in JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')), false)
  })
})

/** Both trainers, each writing a splat that fills a 4-unit cube. */
const TRAINERS = {
  brush: (sessionDir: string, outputPlyPath: string) =>
    runSplatTrain({
      sessionDir,
      outputPlyPath,
      brushBin: process.execPath,
      _spawn: async (_bin, args) => {
        await fs.writeFile(`${args[args.indexOf('--export-path') + 1]}/splat_15000.ply`, cube(4))
        return { code: 0, stderr: '' }
      },
    }),
  spirula: (sessionDir: string, outputPlyPath: string) =>
    runSpirulaTrain({
      sessionDir,
      outputPlyPath,
      spirulaBin: process.execPath,
      _spawn: async (_bin, args) => {
        const run = `${args[args.indexOf('--output-dir-prefix') + 1]}/run/step-000015000.ckpt`
        await fs.mkdir(run, { recursive: true })
        await fs.writeFile(`${run}/splat.ply`, cube(4))
        return { code: 0, stderr: '' }
      },
    }),
}

test('both trainers judge a splat by the solve it was trained on', async () => {
  for (const [name, train] of Object.entries(TRAINERS)) {
    await withWalk(async (dir) => {
      await writeBothSolvers(dir, true)
      const onLingbot = await train(dir, `${dir}/../scan.splat.ply`)
      assertEquals([name, onLingbot.status, onLingbot.quality?.reasons], [name, 'ok', []])
      // Without LingBot's poses the unusable solve is what the splat is trained on, and its verdict is the splat's.
      await fs.rm(`${dir}/lingbot-map.poses.json`)
      await fs.writeFile(`${dir}/colmap.point-cloud.ply`, cube(4))
      const onColmap = await train(dir, `${dir}/../scan.splat.ply`)
      assertEquals([name, onColmap.status, onColmap.quality?.reasons], [name, 'ok', ['degenerate-poses']])
    })
  }
})

/** Give every keyframe the capture's own pose, as a phone or headset records it. */
async function addCapturePoses(dir: string, intrinsics?: Record<string, number>): Promise<void> {
  await fs.writeFile(
    `${dir}/keyframes.jsonl`,
    WALK.map(({ centre: [x, y, z] }, i) =>
      JSON.stringify({ index: i, file: kf(i), intrinsics, pose: { position: { x, y, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } } })
    ).join('\n') + '\n',
  )
}

test('a splat on the capture\'s own poses takes no solver\'s cloud and no solver\'s verdict', async () => {
  // Either cloud stands in its solver's frame: elsewhere, and at another size.
  for (const [name, train] of Object.entries(TRAINERS)) {
    await withWalk(async (dir) => {
      await writeBothSolvers(dir, true)
      await addCapturePoses(dir)
      const { status, quality, manifest } = await train(dir, `${dir}/../scan.splat.ply`)
      assertEquals([name, status, quality?.scaleFrame, quality?.reasons], [name, 'ok', 'metric', []])
      assertEquals(quality?.extentRatio, undefined)
      assertEquals(manifest.poseCoverage, undefined)
      const dataset = `${dir}/${name}-dataset`
      assertEquals((await fs.readdir(dataset)).filter((f) => f.endsWith('.ply')), [])
      assertEquals('ply_file_path' in JSON.parse(await fs.readFile(`${dataset}/transforms.json`, 'utf8')), false)
    })
  }
})

test('the capture\'s poses keep COLMAP\'s lens, unless COLMAP judged that solve unusable', async () => {
  for (const unusable of [false, true]) {
    await withWalk(async (dir) => {
      await writeBothSolvers(dir, unusable)
      await fs.rm(`${dir}/lingbot-map.poses.json`)
      await addCapturePoses(dir)
      const ds = await buildBrushDataset({ sessionDir: dir })
      const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as { frames: Array<{ fl_x: number }> }
      const colmapFocal = (COLMAP_LENS.fx * 2) / COLMAP_LENS.width
      for (const f of frames) assertEquals(Math.abs(f.fl_x - colmapFocal) < 1e-9, !unusable)
    })
  }
})

test('a picture taken with the phone turned keeps its own lens beside COLMAP\'s', async () => {
  await withWalk(async (dir) => {
    await writeBothSolvers(dir, false)
    // Upright, upright at another scale, and turned. The recorded lens is square-pixelled, as every client's is.
    const sizes = [[720, 960], [360, 480], [960, 720], [540, 721]] as const
    const recorded = { fx: 700, fy: 700, cx: 480, cy: 360, width: 960, height: 720 }
    for (const [i, [w, h]] of sizes.entries()) await fs.writeFile(`${dir}/${kf(i)}`, jpeg(w, h))
    await addCapturePoses(dir, recorded)
    const ds = await buildBrushDataset({ sessionDir: dir })
    const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as {
      frames: Array<{ fl_x: number; fl_y: number; cx: number; cy: number }>
    }
    const lenses = frames.map((f) => [f.fl_x, f.fl_y, f.cx, f.cy].map((v) => Math.round(v)))
    assertEquals(lenses, [[800, 800, 355, 470], [400, 400, 178, 235], [700, 700, 480, 360], [600, 601, 266, 353]])
  })
})

test('same-size COLMAP cameras keep their frame association through sorting and Brush export', async () => {
  await withWalk(async (dir) => {
    const images = [7, 9, 9, 9].map((cameraId, i) => ({
      imageId: i + 1, name: `images/${kf(i)}`, cameraId,
      qvec: [1, 0, 0, 0] as [number, number, number, number],
      tvec: [-i, 0, 0] as V3,
    }))
    const camera = (cameraId: number, fx: number) => ({
      cameraId, modelId: 1, width: 640, height: 480, fx, fy: fx + 1, cx: 320, cy: 240,
    })
    const payload = buildPosesJson(images, 'colmap', [camera(7, 480), camera(8, 999), camera(9, 505)])
    assertEquals(payload.camera?.fx, 505)
    assertEquals(payload.otherCameras?.map(c => c.fx), [480])
    await fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify(payload))
    for (const [i, w] of [640, 640, 320, 640].entries()) await fs.writeFile(`${dir}/${kf(i)}`, jpeg(w, w * 3 / 4))
    const ds = await buildBrushDataset({ sessionDir: dir })
    const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as {
      frames: Array<{ fl_x: number; fl_y: number }>
    }
    assertEquals(frames.map(f => [f.fl_x, f.fl_y]), [[480, 481], [505, 506], [252.5, 253], [505, 506]])
    assertEquals(payload.frames.map(f => f.cameraIndex), [1, 0, 0, 0])
  })
})

test('camera indices preserve invalid slots and cannot borrow a different lens', async () => {
  await withWalk(async (dir) => {
    const indices = [0, 1, 2, '2', null, -1, 0.5, 3, undefined, 0]
    const frames = indices.map((cameraIndex, i) => ({ file: kf(i), cameraToWorld: colmapEntry(WALK[0]!), cameraIndex }))
    // One bad entry cannot shift camera 2 to index 1. Two poses for the
    // same file cannot establish which camera belongs to the kept pose.
    frames.push({ ...frames[9]!, cameraIndex: 2 })
    const turned = { ...COLMAP_LENS, width: 960, height: 720, fx: 535 }
    await fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify({
      camera: COLMAP_LENS, otherCameras: [{ ...COLMAP_LENS, fy: 0 }, turned], frames,
    }))
    const solved = await readSolvedPoseFile(dir)
    assert(solved)
    assertEquals(solved.cameras, [COLMAP_LENS, turned])
    assertEquals(solved.poses.has(kf(9)), false, 'neither repeated pose is authoritative')
    assertEquals(lensForFrame(solved, kf(0), 360, 480), COLMAP_LENS)
    assertEquals(lensForFrame(solved, kf(2), 960, 720), turned)
    assertEquals(lensForFrame(solved, kf(2), 720, 960), null)
    for (const i of [1, 3, 4, 5, 6, 7, 8, 9]) {
      assertEquals(lensForFrame(solved, kf(i), 720, 960), null, `invalid association ${i}`)
      assertEquals(lensForFrame(solved, kf(i), 960, 720), null)
    }
  })
})

test('an old solve can still identify a unique lens, but size or aspect alone cannot choose between two', () => {
  const lenses = [COLMAP_LENS, { ...COLMAP_LENS, fx: 900 }]
  assertEquals(lensForPicture(lenses, 720, 960), null)
  assertEquals(lensForPicture(lenses, 360, 480), null)
  assertEquals(lensForPicture([COLMAP_LENS], 360, 480), COLMAP_LENS)
})

test('an unknown or repeated COLMAP ID has no assignment, even when one camera remains usable', () => {
  const images = [3, 5, 7].map((cameraId, i) => ({
    imageId: i + 1, name: kf(i), cameraId,
    qvec: [1, 0, 0, 0] as [number, number, number, number], tvec: [0, 0, 0] as V3,
  }))
  const a = { ...COLMAP_LENS, modelId: 1, cameraId: 3 }
  const b = { ...a, cameraId: 5 }
  const assigned = buildPosesJson(images, 'colmap', [a, b, b])
  assertEquals(assigned.frames.map(f => f.cameraIndex), [0, null, null])
  const one = buildPosesJson(images.slice(0, 1), 'colmap', [a, b])
  assertEquals('cameraIndex' in one.frames[0]!, false)
})

test('each picture takes the lens COLMAP fitted to its own size, else to its shape', async () => {
  await withWalk(async (dir) => {
    await writeBothSolvers(dir, false)
    const solve = JSON.parse(await fs.readFile(`${dir}/colmap.poses.json`, 'utf8')) as object
    const turned = { fx: 840, fy: 840, cx: 474, cy: 363, width: 960, height: 720 }
    const small = { fx: 420, fy: 420, cx: 181, cy: 242, width: 360, height: 480 }
    await fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify({ ...solve, otherCameras: [turned, small] }))
    for (const [i, [w, h]] of ([[720, 960], [960, 720], [360, 480], [480, 360]] as const).entries()) await fs.writeFile(`${dir}/${kf(i)}`, jpeg(w, h))
    const ds = await buildBrushDataset({ sessionDir: dir })
    const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as { frames: Array<{ fl_x: number; cx: number; cy: number }> }
    const lenses = frames.map((f) => [f.fl_x, f.cx, f.cy].map((v) => Math.round(v * 10) / 10))
    assertEquals(lenses, [[800, 355, 470], [840, 474, 363], [420, 181, 242], [420, 237, 181.5]])
  })
})

test('LingBot\'s lens stands in for one nobody recorded, and for no other', async () => {
  await withWalk(async (dir) => {
    const camera = { fx: 900, fy: 900, cx: 640, cy: 360, width: 1280, height: 720 }
    await fs.writeFile(`${dir}/lingbot-map.poses.json`, JSON.stringify({ ...JSON.parse(posesOf(lingbotEntry)), camera }))
    // An upload's photo, the same with the phone turned, and two pictures whose device said what lens it had.
    const pictures = [
      { size: [640, 360] },
      { size: [360, 640] },
      { size: [640, 360], intrinsics: { width: 640, height: 360, fovYDeg: 40 } },
      { size: [640, 360], intrinsics: { width: 640, height: 360, fx: 500, fy: 500 } },
    ]
    for (const [i, { size: [w, h] }] of pictures.entries()) await fs.writeFile(`${dir}/${kf(i)}`, jpeg(w!, h!))
    const records = pictures.map(({ intrinsics }, i) => JSON.stringify({ index: i, file: kf(i), intrinsics }))
    await fs.writeFile(`${dir}/keyframes.jsonl`, records.join('\n') + '\n')
    const ds = await buildBrushDataset({ sessionDir: dir })
    const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as { frames: Array<{ fl_x: number; fl_y: number }> }
    const focal = (rows: number, degrees: number) => rows / 2 / Math.tan((degrees * Math.PI) / 360)
    const want = [450, focal(640, 55), focal(360, 40), 500]
    want.forEach((f, i) => [frames[i]!.fl_x, frames[i]!.fl_y].forEach((got) => assertAlmostEquals(got, f, 1e-9)))
  })
})
