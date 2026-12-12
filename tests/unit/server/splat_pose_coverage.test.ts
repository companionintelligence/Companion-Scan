/**
 * A splat must not be trained on a short share of the walk without saying so.
 *
 * LingBot-Map reconstructs a capped number of frames (16 by default), so on a long ingested walk its pose file poses a
 * small share of the frames. The dataset builder used to drop every frame it did not pose and train on the rest, which
 * on a 120-frame video gave a splat of the walk's first 8 s with only `frameCount: 16` in the manifest. Now a LingBot
 * file under the coverage floor makes `auto_poses.ts` ask COLMAP for every frame; when COLMAP cannot, or auto-solving is
 * off, the run trains on LingBot's share and records why in `poseCoverage.partial`. A LingBot run judged degenerate is
 * no pose source at all, and a COLMAP solve that judged itself unusable (it finishes `ok` and keeps its pose file) is the
 * last resort: the first version of that repair let the 3 frames of such a solve replace LingBot's 16.
 *
 * Run: node --test tests/unit/server/splat_pose_coverage.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals, assertMatch } from './assert.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import {
  buildBrushDataset,
  isPartialPosesError,
  readSolvedPoseFile,
  readSolvedPoses,
} from '../../../server/splat/splat_train_dataset.ts'
import { buildDatasetWithAutoPoses } from '../../../server/splat/auto_poses.ts'
import type { runColmapPoses } from '../../../server/colmap/colmap_poses.ts'

/** 2×2 baseline JPEG (SOF0): enough for readJpegDimensions. */
const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02,
  0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
])

const kf = (i: number) => `kf-${String(i).padStart(5, '0')}.jpg`

/** A camera at x = i, unturned, as each solver's pose file holds it: COLMAP's a world-to-camera, LingBot's a camera-to-world. */
function matrixFor(name: string, i: number): number[][] {
  return [[1, 0, 0, name === 'colmap.poses.json' ? -i : i], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
}

/** A pose-less session (as photo and video ingest write them) of `n` frames. */
async function ingestedSession(n: number): Promise<{ root: string; dir: string }> {
  const root = await makeTempDir({ prefix: 'splat-pose-coverage-' })
  const dir = `${root}/sess-coverage`
  await fs.mkdir(dir, { recursive: true })
  const lines: string[] = []
  for (let i = 0; i < n; i++) {
    await fs.writeFile(`${dir}/${kf(i)}`, TINY_JPEG)
    lines.push(JSON.stringify({ index: i, file: kf(i), timestamp: i * 500 }))
  }
  await fs.writeFile(`${dir}/keyframes.jsonl`, lines.join('\n') + '\n')
  return { root, dir }
}

async function writePoses(dir: string, name: string, frames: number[]): Promise<void> {
  await fs.writeFile(`${dir}/${name}`, JSON.stringify({ frames: frames.map((i) => ({ file: kf(i), cameraToWorld: matrixFor(name, i) })) }))
}

/** LingBot's evenly spread 16 of 120. */
const SIXTEEN_OF_120 = Array.from({ length: 16 }, (_, i) => Math.round((i * 119) / 15))

test('a LingBot pose file covering 16 of 120 frames is refused as too short', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    let caught: unknown
    try {
      await buildBrushDataset({ sessionDir: dir })
    } catch (err) {
      caught = err
    }
    assert(isPartialPosesError(caught), `expected a PartialPosesError, got ${String(caught)}`)
    assertEquals(caught.coverage, { needed: 120, posed: 16, source: 'lingbot-map.poses.json' })
    assertMatch(caught.message, /too few camera poses: lingbot-map\.poses\.json poses 16 of the 120/)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('with a reason, the short LingBot file is used and the manifest record says why', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    const ds = await buildBrushDataset({ sessionDir: dir, partialPosesReason: 'COLMAP could not pose the other frames: x' })
    assertEquals(ds.frameCount, 16)
    assertEquals(ds.poseCoverage, {
      needed: 120,
      posed: 16,
      source: 'lingbot-map.poses.json',
      partial: 'COLMAP could not pose the other frames: x',
    })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a LingBot file over the floor is used as it is, and its coverage recorded', async () => {
  const { root, dir } = await ingestedSession(10)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', [0, 1, 2, 3, 4, 5, 6, 7, 8])
    const ds = await buildBrushDataset({ sessionDir: dir })
    assertEquals(ds.frameCount, 9)
    assertEquals(ds.poseCoverage, { needed: 10, posed: 9, source: 'lingbot-map.poses.json' })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a coverage floor of 0 turns the check off', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    const ds = await buildBrushDataset({ sessionDir: dir, minSolverPoseCoverage: 0 })
    assertEquals(ds.frameCount, 16)
    assertEquals(ds.poseCoverage?.partial, undefined)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a short COLMAP file is used as it is: COLMAP was given every frame and registered what it could', async () => {
  const { root, dir } = await ingestedSession(20)
  try {
    await writePoses(dir, 'colmap.poses.json', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    const ds = await buildBrushDataset({ sessionDir: dir })
    assertEquals(ds.frameCount, 10)
    assertEquals(ds.poseCoverage, { needed: 20, posed: 10, source: 'colmap.poses.json' })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a session whose frames all carry capture poses records no coverage', async () => {
  const root = await makeTempDir({ prefix: 'splat-pose-coverage-' })
  const dir = `${root}/sess-captured`
  try {
    await fs.mkdir(dir, { recursive: true })
    const lines: string[] = []
    for (let i = 0; i < 3; i++) {
      await fs.writeFile(`${dir}/${kf(i)}`, TINY_JPEG)
      lines.push(JSON.stringify({ index: i, file: kf(i), pose: { position: { x: i, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }))
    }
    await fs.writeFile(`${dir}/keyframes.jsonl`, lines.join('\n') + '\n')
    await writePoses(dir, 'lingbot-map.poses.json', [0])
    const ds = await buildBrushDataset({ sessionDir: dir })
    assertEquals(ds.frameCount, 3)
    assertEquals(ds.poseCoverage, undefined)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('the poses of a LingBot run judged degenerate are no pose source', async () => {
  const { root, dir } = await ingestedSession(4)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', [0, 1, 2, 3])
    await fs.writeFile(`${dir}/lingbot-map.manifest.json`, JSON.stringify({ status: 'error', quality: { degenerate: true } }))
    assertEquals(await readSolvedPoseFile(dir), null)
    assertEquals(await readSolvedPoses(dir), null)
    let caught: unknown
    try {
      await buildBrushDataset({ sessionDir: dir })
    } catch (err) {
      caught = err
    }
    // The error auto_poses.ts answers with a COLMAP solve.
    assertMatch(String(caught), /no camera poses/)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('a LingBot run without a degenerate verdict still supplies its poses', async () => {
  const { root, dir } = await ingestedSession(4)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', [0, 1, 2, 3])
    await fs.writeFile(`${dir}/lingbot-map.manifest.json`, JSON.stringify({ status: 'ok', quality: { degenerate: false } }))
    const solved = await readSolvedPoseFile(dir)
    assertEquals(solved?.source, 'lingbot-map.poses.json')
    assertEquals(solved?.poses.size, 4)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

/** The verdict COLMAP leaves beside its pose file when it placed too little to be used. */
async function writeUnusableVerdict(dir: string): Promise<void> {
  await fs.writeFile(`${dir}/colmap-poses.manifest.json`, JSON.stringify({ status: 'ok', quality: { degenerate: true, reasons: ['low-registration-ratio'] } }))
}

const UNUSABLE = 'COLMAP judged its own solve unusable, and no other solver posed these frames'

test('a COLMAP solve that judged itself unusable is read after LingBot\'s poses, and alone it says what it is', async () => {
  const { root, dir } = await ingestedSession(10)
  try {
    await writePoses(dir, 'colmap.poses.json', [0, 1, 2])
    await writeUnusableVerdict(dir)
    const alone = await buildBrushDataset({ sessionDir: dir })
    assertEquals(alone.frameCount, 3)
    assertEquals(alone.poseCoverage, { needed: 10, posed: 3, source: 'colmap.poses.json', partial: UNUSABLE })

    await writePoses(dir, 'lingbot-map.poses.json', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    assertEquals((await readSolvedPoseFile(dir))?.source, 'lingbot-map.poses.json')
    const beside = await buildBrushDataset({ sessionDir: dir })
    assertEquals(beside.frameCount, 10)
    assertEquals(beside.poseCoverage, { needed: 10, posed: 10, source: 'lingbot-map.poses.json' })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

type Solve = NonNullable<Parameters<typeof buildDatasetWithAutoPoses>[2]>['solve']

/** A stand-in COLMAP solve: `ok` writes a pose file for `posed` (`unusable`: and COLMAP's verdict on it), anything else reports `reason`. */
function fakeSolve(
  dir: string,
  status: 'ok' | 'skipped' | 'error',
  posed: number[],
  reason = '',
  unusable = false,
): { solve: Solve; calls: () => number } {
  let calls = 0
  const solve = (async () => {
    calls++
    if (status === 'ok') await writePoses(dir, 'colmap.poses.json', posed)
    if (unusable) await writeUnusableVerdict(dir)
    return {
      status,
      manifest: status === 'ok' ? {} : status === 'skipped' ? { skippedReason: reason } : { error: reason },
      log: reason,
    } as unknown as Awaited<ReturnType<typeof runColmapPoses>>
  }) as Solve
  return { solve, calls: () => calls }
}

test('auto-poses: a short LingBot file gets COLMAP to pose every frame, and trains on those', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    const all = Array.from({ length: 120 }, (_, i) => i)
    const colmap = fakeSolve(dir, 'ok', all)
    const out = await buildDatasetWithAutoPoses({ sessionDir: dir }, true, { solve: colmap.solve })
    assertEquals(colmap.calls(), 1)
    assert(out.ok)
    assertEquals(out.dataset.frameCount, 120)
    assertEquals(out.dataset.poseCoverage, { needed: 120, posed: 120, source: 'colmap.poses.json' })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('auto-poses: when COLMAP cannot pose the rest, the run trains on LingBot\'s share and says why', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    const colmap = fakeSolve(dir, 'skipped', [], 'COLMAP binary not found: colmap')
    const out = await buildDatasetWithAutoPoses({ sessionDir: dir }, true, { solve: colmap.solve })
    assertEquals(colmap.calls(), 1)
    assert(out.ok)
    assertEquals(out.dataset.frameCount, 16)
    assertEquals(out.dataset.poseCoverage?.partial, 'COLMAP could not pose the other frames: COLMAP binary not found: colmap')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('auto-poses: a COLMAP solve that judges itself unusable leaves this run and the next on LingBot\'s share', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    const colmap = fakeSolve(dir, 'ok', [40, 41, 42], '', true)
    for (const run of [1, 2]) {
      const out = await buildDatasetWithAutoPoses({ sessionDir: dir }, true, { solve: colmap.solve })
      assertEquals(colmap.calls(), run)
      assert(out.ok)
      assertEquals(out.dataset.frameCount, 16)
      assertEquals(out.dataset.poseCoverage, {
        needed: 120,
        posed: 16,
        source: 'lingbot-map.poses.json',
        partial: 'COLMAP could not pose the other frames: it judged its own solve unusable',
      })
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('auto-poses: with no other poses the run trains on COLMAP\'s unusable solve, and the manifest says so', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    const colmap = fakeSolve(dir, 'ok', [40, 41, 42], '', true)
    const out = await buildDatasetWithAutoPoses({ sessionDir: dir }, true, { solve: colmap.solve })
    assertEquals(colmap.calls(), 1)
    assert(out.ok)
    assertEquals(out.dataset.poseCoverage, { needed: 120, posed: 3, source: 'colmap.poses.json', partial: UNUSABLE })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('auto-poses: with auto-solving off, a short LingBot file is used, and the manifest says so', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    const colmap = fakeSolve(dir, 'ok', [])
    const out = await buildDatasetWithAutoPoses({ sessionDir: dir }, false, { solve: colmap.solve })
    assertEquals(colmap.calls(), 0)
    assert(out.ok)
    assertEquals(out.dataset.frameCount, 16)
    assertMatch(out.dataset.poseCoverage?.partial ?? '', /SPLAT_TRAIN_AUTO_POSES=0/)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('auto-poses: a job stopped during the solve does not go on to train on the short share', async () => {
  const { root, dir } = await ingestedSession(120)
  try {
    await writePoses(dir, 'lingbot-map.poses.json', SIXTEEN_OF_120)
    const controller = new AbortController()
    const solve = (async () => {
      controller.abort()
      return { status: 'error', manifest: { error: 'stopped' }, log: 'stopped' } as unknown as Awaited<ReturnType<typeof runColmapPoses>>
    }) as Solve
    const out = await buildDatasetWithAutoPoses({ sessionDir: dir }, true, { solve, signal: controller.signal })
    assert(!out.ok)
    assertEquals(out.failure.manifest.status, 'error')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
