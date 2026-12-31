/**
 * A splat that starts from the depth the phone measured (server/layers/depth_seed.ts), through the dataset the trainers read.
 * The sessions are synthetic: a phone looks straight down -Z at a flat wall 2 m away through a 40 x 30 grid, so where every
 * point belongs is known.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/depth_seed.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, assertEquals } from './assert.ts'
import { buildBrushDataset, readKeyframes } from '../../../server/splat/splat_train_dataset.ts'
import { depthSeed, SEED_MIN_POINTS } from '../../../server/layers/depth_seed.ts'
import { phoneDepth, writeSession } from './layers_fixture.ts'

const [GRID_W, GRID_H] = [40, 30]
const WALL_MM = 2000
/** The least a reader takes for a picture's size: an 80 x 60 JPEG's start of frame. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 60, 0x00, 80, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9])
const LENS = { fx: 80, fy: 80, cx: 40, cy: 30, width: 80, height: 60 }

function frame(index: number, opts: { x?: number; epoch?: number; depth?: Record<string, unknown> | null; samples?: number[]; posed?: boolean } = {}) {
  const name = `kf-${String(index).padStart(5, '0')}`
  const bytes = phoneDepth(opts.samples ?? new Array(GRID_W * GRID_H).fill(WALL_MM))
  return {
    line: {
      index, file: `${name}.jpg`, epoch: opts.epoch ?? 0, intrinsics: LENS,
      ...(opts.posed === false ? {} : { pose: { position: { x: opts.x ?? 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }),
      ...(opts.depth === null ? {} : {
        depth: {
          schema: 1, width: GRID_W, height: GRID_H, unit: 'millimetre', type: 'uint16le', encoding: 'deflate', invalid: 0,
          intrinsics: LENS, registration: 'color-frame', source: 'arkit', file: `${name}.depth`, bytes: bytes.byteLength, ...opts.depth,
        },
      }),
    },
    files: { [`${name}.jpg`]: JPEG, ...(opts.depth === null ? {} : { [`${name}.depth`]: bytes }) },
  }
}

async function session(frames: Array<ReturnType<typeof frame>>, run: (dir: string) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(join(tmpdir(), 'depth-seed-'))
  try {
    await writeSession(`${root}/sess-a`, frames)
    await run(`${root}/sess-a`)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

/** The points of a PLY as pointsToPly writes it: three floats and three bytes each. */
function points(ply: Uint8Array): Array<{ xyz: number[]; rgb: number[] }> {
  const text = new TextDecoder('latin1').decode(ply)
  const start = text.indexOf('end_header\n') + 'end_header\n'.length
  const count = Number(/element vertex (\d+)/.exec(text)![1])
  const view = new DataView(ply.buffer, ply.byteOffset + start)
  assertEquals(view.byteLength, count * 15)
  return Array.from({ length: count }, (_, i) => ({
    xyz: [0, 4, 8].map((at) => view.getFloat32(i * 15 + at, true)),
    rgb: [12, 13, 14].map((at) => view.getUint8(i * 15 + at)),
  }))
}

test('a session trained on the phone\'s own poses starts from the depth measured with its photos, in the frame of those poses', async () => {
  await session([0, 0.1, 0.2].map((x, i) => frame(i, { x })), async (dir) => {
    const dataset = await buildBrushDataset({ sessionDir: dir })
    assertEquals(dataset.posedFrames, { fromCapture: 3, fromSolver: 0 })
    const transforms = JSON.parse(await fs.readFile(dataset.transformsPath, 'utf8'))
    assertEquals(transforms.ply_file_path, 'sparse_pc.ply')
    const cloud = points(await fs.readFile(dataset.seedPlyPath!))
    assertEquals(dataset.depthSeed, { points: cloud.length, keyframes: 3 })
    assert(cloud.length >= SEED_MIN_POINTS)
    for (const { xyz } of cloud) {
      assert(Math.abs(xyz[2]! + 2) < 1e-3, 'on the wall, 2 m in front of the phone')
      assert(xyz[0]! > -1.05 && xyz[0]! < 1.25 && Math.abs(xyz[1]!) < 0.8, 'and where the phones looked')
    }
  })
})

test('the colours are the photo\'s own, as sRGB bytes', async () => {
  await session([frame(0), frame(1)], async (dir) => {
    const data = new Uint8Array(80 * 60 * 4)
    for (let i = 0; i < 80 * 60; i++) data.set([200, 100, 50, 255], i * 4)
    const seed = await depthSeed(dir, await readKeyframes(dir), async () => ({ width: 80, height: 60, data }))
    assertEquals(points(seed!.ply)[0]!.rgb, [200, 100, 50])
  })
})

test('depth that cannot be placed, of another stretch of tracking, or too little of it starts nothing', async () => {
  const cases: Record<string, Array<ReturnType<typeof frame>>> = {
    'no depth': [frame(0, { depth: null }), frame(1, { depth: null })],
    'ARCore, whose grid is not registered to the picture': [frame(0, { depth: { registration: 'unverified', source: 'arcore' } }), frame(1, { depth: null })],
    'only the stretch that is not trained on has depth': [frame(0, { depth: null }), frame(1, { depth: null }), frame(2, { epoch: 1 })],
    'a few points': [frame(0, { samples: new Array(GRID_W * GRID_H).fill(0).map((_, i) => (i < 50 ? WALL_MM : 0)) })],
  }
  for (const [name, frames] of Object.entries(cases)) {
    await session(frames, async (dir) => {
      const dataset = await buildBrushDataset({ sessionDir: dir })
      assertEquals([dataset.seedPlyPath, dataset.depthSeed], [undefined, undefined], name)
      assertEquals(JSON.parse(await fs.readFile(dataset.transformsPath, 'utf8')).ply_file_path, undefined, name)
    })
  }
})

test('a set with a solver\'s poses never gets it: they are in another frame', async () => {
  await session([frame(0), frame(1), frame(2, { posed: false, depth: null })], async (dir) => {
    await fs.writeFile(`${dir}/lingbot-map.poses.json`, JSON.stringify({ frames: [{ file: 'kf-00002.jpg', cameraToWorld: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]] }] }))
    const dataset = await buildBrushDataset({ sessionDir: dir })
    assertEquals(dataset.posedFrames.fromSolver, 1)
    assertEquals(dataset.depthSeed, undefined)
  })
})

test('SPLAT_TRAIN_DEPTH_SEED=0 leaves it out, and takes the last run\'s away, so one capture can be trained both ways', async (t) => {
  t.after(() => { delete process.env.SPLAT_TRAIN_DEPTH_SEED })
  await session([frame(0), frame(1)], async (dir) => {
    const seeded = await buildBrushDataset({ sessionDir: dir })
    assert(seeded.depthSeed)
    process.env.SPLAT_TRAIN_DEPTH_SEED = '0'
    assertEquals((await buildBrushDataset({ sessionDir: dir })).seedPlyPath, undefined)
    assertEquals(await fs.stat(seeded.seedPlyPath!).then(() => true, () => false), false)
  })
})
