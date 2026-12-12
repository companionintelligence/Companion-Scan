/**
 * Each pose solver's file is read the way that solver writes it.
 *
 * `colmap.poses.json` and `lingbot-map.poses.json` have one shape and one key, `cameraToWorld`, and the matrices under it
 * are not the same thing: COLMAP's is an OpenCV world-to-camera, LingBot-Map's an OpenCV camera-to-world
 * (p_world = R·p_camera + t; LingBot's commit b9dd1b1de5 corrected the docstring that said otherwise). The server inverted
 * both, so every camera LingBot solved but its first was read in the wrong place: a splat trained on its poses, the floor
 * plan and the LAS export all started from that.
 *
 * Run: node --test tests/unit/server/solved_pose_sources.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import {
  buildBrushDataset,
  openCvC2wToOpenGl,
  openCvW2cToC2w,
  readLingbotPoses,
  readSolvedPoses,
} from '../../../server/splat/splat_train_dataset.ts'

type V3 = [number, number, number]

/** 2×2 baseline JPEG (SOF0): enough for readJpegDimensions. */
const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02,
  0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
])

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
