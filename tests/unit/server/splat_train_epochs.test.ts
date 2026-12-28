/**
 * A splat is trained on the frames of one stretch of tracking.
 *
 * A capture's poses are in one coordinate frame only while the AR runtime's tracking holds: after a loss, a
 * relocalization or a recentre the next frames can stand most of a metre off, and each frame says which stretch it is
 * from (`epoch`). The dataset builder took them all, so both trainers were shown the same wall from two sets of cameras
 * that disagree. It now keeps the stretch with the most posed frames, and the manifest and the job say how many it left.
 *
 * Run: node --test tests/unit/server/splat_train_epochs.test.ts
 */
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { rejects } from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import { buildBrushDataset } from '../../../server/splat/splat_train_dataset.ts'
import { runSplatTrain } from '../../../server/splat/splat_train.ts'
import { runSpirulaTrain } from '../../../server/splat/spirula_train.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { startServer } from './server_core_harness.ts'

/** A baseline JPEG header (SOF0) for a 2×2 picture. */
const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 2, 0, 2, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
])

const kf = (i: number) => `kf-${String(i).padStart(5, '0')}.jpg`

/** One keyframe per entry: the epoch its pose is in, undefined for a frame that names none, null for one with no pose. */
async function writeWalk(dir: string, epochs: ReadonlyArray<number | undefined | null>): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  const records = epochs.map((epoch, i) => ({
    index: i,
    file: kf(i),
    ...(epoch === null ? {} : { epoch, pose: { position: { x: i, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }),
  }))
  for (const { file } of records) await fs.writeFile(`${dir}/${file}`, TINY_JPEG)
  await fs.writeFile(`${dir}/keyframes.jsonl`, records.map((r) => JSON.stringify(r)).join('\n') + '\n')
}

async function withWalk(epochs: ReadonlyArray<number | undefined | null>, fn: (dir: string, root: string) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'splat-epochs-' })
  try {
    await writeWalk(`${root}/sess-epochs`, epochs)
    await fn(`${root}/sess-epochs`, root)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

/** The frames of the set by number, and how many the builder left for being from another stretch. */
async function trainedOn(dir: string): Promise<{ frames: number[]; left: number }> {
  const ds = await buildBrushDataset({ sessionDir: dir })
  const { frames } = JSON.parse(await fs.readFile(ds.transformsPath, 'utf8')) as { frames: Array<{ file_path: string }> }
  assertEquals(ds.droppedFrames, 0)
  assertEquals(ds.frameCount, frames.length)
  return { frames: frames.map((f) => Number(/kf-(\d+)/.exec(f.file_path)![1])), left: ds.otherEpochFrames }
}

test('the set holds the stretch of tracking with the most posed frames', async () => {
  for (const [epochs, frames] of [
    [[0, 0, 1, 1, 1, 2], [2, 3, 4]],
    [[0, 0, 1, 1], [0, 1]], // a tie goes to the earlier one
    [[undefined, 0, undefined, 3], [0, 1, 2]], // a frame that names none is in the first
    [[4, 4, 4], [0, 1, 2]],
    [[undefined, undefined], [0, 1]],
  ] as const) {
    await withWalk(epochs, async (dir) => {
      assertEquals(await trainedOn(dir), { frames: [...frames], left: epochs.length - frames.length }, JSON.stringify(epochs))
    })
  }
})

test('a frame with no pose of its own says nothing about tracking: the solver poses it as before', async () => {
  await withWalk([null, null, null, null], async (dir) => {
    const at = (x: number) => [[1, 0, 0, x], [0, 1, 0, 0], [0, 0, 1, 0]]
    await fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify({ frames: [0, 1, 2, 3].map((i) => ({ file: kf(i), cameraToWorld: at(i) })) }))
    assertEquals(await trainedOn(dir), { frames: [0, 1, 2, 3], left: 0 })
  })
  // Three frames nobody posed, which name no epoch, do not outvote the two the capture did.
  await withWalk([null, null, null, 2, 2], async (dir) => {
    const ds = await buildBrushDataset({ sessionDir: dir })
    assertEquals([ds.frameCount, ds.droppedFrames, ds.otherEpochFrames], [2, 3, 0])
  })
})

test('a cloudless or interrupted replacement cannot attach the previous solver seed', async () => {
  await withWalk([null, null, null, null], async dir => {
    const frames = [0, 1, 2, 3].map(i => ({
      file: kf(i), cameraToWorld: [[1, 0, 0, i], [0, 1, 0, 0], [0, 0, 1, 0]],
    }))
    const save = (seedSha256: string | null) =>
      fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify({ frames, seedSha256 }))
    const cloud = `${dir}/colmap.point-cloud.ply`
    await fs.writeFile(cloud, 'first')
    await save(createHash('sha256').update('first').digest('hex'))
    const paired = await buildBrushDataset({ sessionDir: dir })
    assertEquals(await fs.readFile(paired.seedPlyPath!, 'utf8'), 'first')
    await fs.writeFile(cloud, 'second')
    assertEquals((await buildBrushDataset({ sessionDir: dir })).seedPlyPath, undefined)
    await rejects(() => fs.stat(paired.seedPlyPath!), { code: 'ENOENT' })
    // On the first replacement after upgrade the old JSON has no digest.
    await fs.writeFile(`${dir}/colmap.poses.json`, JSON.stringify({ frames }))
    const legacy = await buildBrushDataset({ sessionDir: dir })
    assertEquals(legacy.frameCount, 4)
    assertEquals(legacy.seedPlyPath, undefined)
    await save(null)
    assertEquals((await buildBrushDataset({ sessionDir: dir })).seedPlyPath, undefined)
  })
})

test('both trainers record how many frames were left out, and nothing when none was', async () => {
  for (const [epochs, left] of [[[0, 1, 1, 1], 1], [[1, 1, 1, 1], undefined]] as const) {
    await withWalk(epochs, async (dir, root) => {
      const options = {
        sessionDir: dir,
        outputPlyPath: `${root}/x.splat.ply`,
        _spawn: () => Promise.resolve({ code: 1, stderr: 'stop here: only the dataset is under test' }),
      }
      for (const { manifest } of [
        await runSplatTrain({ ...options, brushBin: process.execPath }),
        await runSpirulaTrain({ ...options, spirulaBin: process.execPath }),
      ]) {
        assertEquals([manifest.otherEpochFrames, manifest.frameCount], [left, 4 - (left ?? 0)], manifest.tool)
      }
    })
  }
})

test('the job says so in words', { skip: process.platform === 'win32' }, async () => {
  const tools = await makeTempDir({ prefix: 'splat-epochs-brush-' })
  // A trainer that exports one gaussian: what the job says about the frames is under test, not the splat.
  await fs.writeFile(`${tools}/brush`, `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = --export-path ] && out="$2"; shift; done
[ -n "$out" ] || exit 0
mkdir -p "$out" && cp '${tools}/one.ply' "$out/splat_15000.ply"
`, { mode: 0o755 })
  await fs.writeFile(`${tools}/one.ply`, 'ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n\0\0\0\0')
  const scans = { broken: [0, 0, 1, 1, 1], whole: [0, 0, 0] }
  const server = await startServer({ BRUSH_BIN: `${tools}/brush`, SPLAT_FINISH_AUTO: '0' }, async ({ scansDir, sessionsDir }) => {
    for (const [name, epochs] of Object.entries(scans)) {
      await writeWalk(`${sessionsDir}/sess-epochs-${name}`, epochs)
      await fs.writeFile(`${sessionsDir}/sess-epochs-${name}/session.json`, JSON.stringify({ sessionId: `sess-epochs-${name}`, glbFilename: `17_${name}.glb` }))
      await fs.writeFile(`${scansDir}/17_${name}.glb`, new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]))
      await fs.writeFile(`${scansDir}/17_${name}.json`, JSON.stringify({ sessionId: `sess-epochs-${name}` }))
    }
  })
  try {
    const results: Record<string, string> = {}
    for (const name of Object.keys(scans)) {
      const reply = await server.post('/worlds/default/jobs', { type: 'splat-train', scanId: scanIdFor(`17_${name}.glb`) })
      assertEquals(reply.status, 202, server.log())
      const { jobId } = reply.json<WorldJob>()
      let job: WorldJob | undefined
      for (const deadline = Date.now() + 60_000; Date.now() < deadline && job?.status !== 'completed' && job?.status !== 'failed';) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        job = (await server.get('/worlds/default/jobs')).json<WorldJob[]>().find((j) => j.jobId === jobId)
      }
      assertEquals(job?.status, 'completed', `${job?.error}\n${server.log()}`)
      results[name] = job!.result!
    }
    assertStringIncludes(results['broken']!, ' 2 frame(s) from another stretch of tracking were left out: their positions do not line up with the rest.')
    assertFalse(results['whole']!.includes('stretch of tracking'), results['whole'])
  } finally {
    await server.stop()
    await fs.rm(tools, { recursive: true, force: true })
  }
})

test('same epoch numbers in separate AR runs are not a common set of splat cameras', async () => {
  await withWalk([0, 0, 0, 1], async dir => {
    const path = dir + '/keyframes.jsonl'
    const rows = (await fs.readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const save = () => fs.writeFile(path, rows.map(row => JSON.stringify(row)).join('\n'))
    for (const [i, row] of rows.entries()) row.arRunId = i < 2 ? 'run-a' : 'run-b'
    await save()
    await rejects(() => buildBrushDataset({sessionDir:dir}), /different tracking runs/)
    rows[2].arRunId = 'run-a'
    await save()
    assertEquals(await trainedOn(dir), { frames: [0,1,2], left: 1 })
  })
})
