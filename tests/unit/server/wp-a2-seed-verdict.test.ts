/**
 * WP-A2 (F33): a LingBot cloud that its own run judged collapsed must not seed
 * the splat. The file stays on disk, so the dataset builder has to read the
 * verdict. Only an explicit degenerate verdict rejects the cloud. The cloud goes
 * with the poses (solved_pose_sources.test.ts), so the verdict costs both.
 *
 * Run: node --test tests/unit/server/wp-a2-seed-verdict.test.ts
 */
import { assertEquals, assertRejects } from './assert.ts'
import { buildBrushDataset, lingBotCloudCollapsed, SEED_CLOUDS } from '../../../server/splat/splat_train_dataset.ts'
import * as fs from 'node:fs/promises'
import { resolve } from 'node:path'
import { makeTempDir } from '../../../server/fs_util.ts'
import { test } from 'node:test'

async function withSession(manifest: unknown | null, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await makeTempDir({ prefix: 'wp-a2-seed-' })
  try {
    if (manifest !== null) {
      await fs.writeFile(`${dir}/lingbot-map.manifest.json`, typeof manifest === 'string' ? manifest : JSON.stringify(manifest))
    }
    await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true })
  }
}

test('seed verdict: a LingBot cloud judged degenerate is rejected as a seed', async () => {
  await withSession({ status: 'error', quality: { degenerate: true, status: 'needs-rescan' } }, async (dir) => {
    assertEquals(await lingBotCloudCollapsed(dir), true)
  })
})

test('seed verdict: a LingBot cloud judged ready is kept as a seed', async () => {
  await withSession({ status: 'ok', quality: { degenerate: false, status: 'ready' } }, async (dir) => {
    assertEquals(await lingBotCloudCollapsed(dir), false)
  })
})

test('seed verdict: a manifest from before the verdict existed is not rejected on that account', async () => {
  await withSession({ status: 'ok', pointCount: 1234 }, async (dir) => {
    assertEquals(await lingBotCloudCollapsed(dir), false)
  })
})

test('seed verdict: an unreadable manifest is not rejected', async () => {
  await withSession('{ not json', async (dir) => {
    assertEquals(await lingBotCloudCollapsed(dir), false)
  })
  await withSession(null, async (dir) => {
    assertEquals(await lingBotCloudCollapsed(dir), false)
  })
})

test('seed verdict: the solver clouds are listed in the order of their pose files', () => {
  assertEquals(SEED_CLOUDS, ['colmap.point-cloud.ply', 'lingbot-map.point-cloud.ply'])
})

// ── Dataset level: does the verdict reach the Brush seed file? ───────────────

/** 2×2 baseline JPEG (SOF0), enough for the dataset reader to take its size. */
const TINY_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02,
  0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
])

/**
 * A session with two keyframes that only LingBot posed, and its cloud, so the
 * LingBot cloud is the only seed candidate. `manifest` null = no manifest.
 */
async function datasetSession(tmp: string, manifest: unknown | null): Promise<string> {
  const sessionDir = `${tmp}/sess-seed-verdict`
  await fs.mkdir(sessionDir, { recursive: true })
  for (const file of ['kf-00000.jpg', 'kf-00001.jpg']) {
    await fs.writeFile(`${sessionDir}/${file}`, TINY_JPEG)
  }
  const files = [0, 1].map((i) => `kf-${String(i).padStart(5, '0')}.jpg`)
  const lines = files.map((file, index) => JSON.stringify({ index, file, intrinsics: { width: 2, height: 2, fovYDeg: 55 } }))
  await fs.writeFile(`${sessionDir}/keyframes.jsonl`, lines.join('\n') + '\n')
  await fs.writeFile(`${sessionDir}/lingbot-map.poses.json`, JSON.stringify({
      frames: files.map((file, i) => ({ file, cameraToWorld: [[1, 0, 0, i], [0, 1, 0, 0], [0, 0, 1, 0]] })),
    }))
  await fs.writeFile(`${sessionDir}/lingbot-map.point-cloud.ply`, 'ply\nformat binary_little_endian 1.0\nelement vertex 0\nend_header\n')
  if (manifest !== null) {
    await fs.writeFile(`${sessionDir}/lingbot-map.manifest.json`, JSON.stringify(manifest))
  }
  return sessionDir
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

test('seed verdict: a degenerate LingBot manifest keeps its poses and its cloud out of the dataset', async () => {
  const tmp = await makeTempDir({ prefix: 'wp-a2-seed-dataset-' })
  try {
    const sessionDir = await datasetSession(tmp, {
      status: 'error',
      quality: { degenerate: true, status: 'needs-rescan' },
    })
    const datasetDir = `${tmp}/brush-dataset`
    await assertRejects(() => buildBrushDataset({ sessionDir, datasetDir }), Error, 'no camera poses')
    assertEquals(await exists(`${datasetDir}/sparse_pc.ply`), false)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('seed verdict: the same session with a ready LingBot verdict seeds the dataset from its cloud', async () => {
  // The control for the test above: the absence there is the verdict's doing.
  const tmp = await makeTempDir({ prefix: 'wp-a2-seed-dataset-' })
  try {
    const sessionDir = await datasetSession(tmp, { status: 'ok', quality: { degenerate: false, status: 'ready' } })
    const datasetDir = resolve(tmp, 'brush-dataset')
    const result = await buildBrushDataset({ sessionDir, datasetDir })

    assertEquals(result.frameCount, 2)
    assertEquals(result.seedPlyPath, `${datasetDir}/sparse_pc.ply`)
    assertEquals(await exists(`${datasetDir}/sparse_pc.ply`), true)
    const transforms = JSON.parse(await fs.readFile(`${datasetDir}/transforms.json`, 'utf8'))
    assertEquals(transforms.ply_file_path, 'sparse_pc.ply')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})
