/**
 * A LingBot-Map run that was killed, or ended without a manifest of its own, is an error, whatever an earlier run left.
 *
 * The worker writes its manifest at its end and nowhere else, and the server read whatever manifest was there once the
 * worker had gone. A re-run that the out-of-memory killer ended, or that crashed in CUDA, reported the earlier run's
 * `ok` with the earlier cloud, and the floor plan was queued on it. Only a timeout was kept from reading the old file.
 *
 * The workers here are shell scripts, so no model or GPU is needed.
 *
 * Run: node --test tests/unit/server/lingbot_crash_manifest.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { runLingBotMapReconstruction } from '../../../server/lingbot-map/lingbot_map.ts'
import { lingBotCloudCollapsed } from '../../../server/splat/splat_train_dataset.ts'
import { degenerateCloudRefusal } from '../../../server/wp-a-cloud-verdict.ts'
import { whichPath } from '../../../server/exec_probe.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const SH = await whichPath('sh')
const skip = process.platform === 'win32' || SH === null

/** A binary PLY of xyz float32 points, in the layout the LingBot worker writes. */
function plyFile(points: Array<[number, number, number]>): Uint8Array {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${points.length}`,
    'property float x',
    'property float y',
    'property float z',
    'end_header',
    '',
  ].join('\n')
  const head = new TextEncoder().encode(header)
  const body = new Uint8Array(points.length * 12)
  const view = new DataView(body.buffer)
  points.forEach(([x, y, z], i) => {
    view.setFloat32(i * 12, x, true)
    view.setFloat32(i * 12 + 4, y, true)
    view.setFloat32(i * 12 + 8, z, true)
  })
  const out = new Uint8Array(head.length + body.length)
  out.set(head, 0)
  out.set(body, head.length)
  return out
}

/** `frames` camera poses walking `step` metres apart along x. */
function posesJson(frames: number, step: number): string {
  return JSON.stringify({
    schemaVersion: 1,
    frames: Array.from({ length: frames }, (_, i) => ({
      index: i,
      file: `kf-${String(i).padStart(5, '0')}.jpg`,
      cameraToWorld: [[1, 0, 0, -i * step], [0, 1, 0, 0], [0, 0, 1, 0]],
    })),
  })
}

const manifestJson = (pointCount: number, frameCount: number) =>
  JSON.stringify({ schemaVersion: 1, tool: 'lingbot-map', status: 'ok', frameCount, pointCount, params: { resolvedDevice: 'cpu', deviceVendor: 'CPU' } })

/** Points spread across a room about 6 m by 2 m by 4 m. */
const roomCloud = (n: number) =>
  Array.from({ length: n }, (_, i) => [-3 + ((i * 37) % 100) / 100 * 6, -1 + ((i * 53) % 100) / 100 * 2, -2 + ((i * 71) % 100) / 100 * 4] as [number, number, number])

/** Points inside a 3.7 cm cube: a collapsed reconstruction. */
const collapsedCloud = (n: number) =>
  Array.from({ length: n }, (_, i) => [
    0.0465 + ((i * 37) % 100) / 100 * 0.037,
    -0.0113 + ((i * 53) % 100) / 100 * 0.0364,
    -0.0916 + ((i * 71) % 100) / 100 * 0.0367,
  ] as [number, number, number])

interface Session {
  root: string
  sessionDir: string
  manifestFile: string
  worker: (script: string) => Promise<string>
}

/** A session that an earlier run reconstructed: its cloud, its poses and its manifest, in the worker's layout. */
async function earlierRun(cloud: Array<[number, number, number]>): Promise<Session> {
  const root = await makeTempDir({ prefix: 'lingbot-crash-' })
  const sessionDir = `${root}/sess-lingbot-crash-0001`
  await fs.mkdir(sessionDir, { recursive: true })
  await fs.writeFile(`${sessionDir}/lingbot-map.point-cloud.ply`, plyFile(cloud))
  await fs.writeFile(`${sessionDir}/lingbot-map.poses.json`, posesJson(16, 0.15))
  const manifestFile = `${sessionDir}/lingbot-map.manifest.json`
  await fs.writeFile(manifestFile, manifestJson(cloud.length, 16))
  // Let the file system's clock tick past the earlier run's write, as the minutes between two real runs do.
  await new Promise((resolve) => setTimeout(resolve, 20))
  return {
    root,
    sessionDir,
    manifestFile,
    worker: async (script) => {
      const path = `${root}/worker-${crypto.randomUUID().slice(0, 8)}.sh`
      await fs.writeFile(path, `#!/bin/sh\n${script}\n`)
      return path
    },
  }
}

const run = (session: Session, scriptPath: string) =>
  runLingBotMapReconstruction({ sessionDir: session.sessionDir, scriptPath, python: SH!, device: 'cpu' })

const manifestOf = async (session: Session) => JSON.parse(await fs.readFile(session.manifestFile, 'utf8')) as Record<string, any>

test('a worker killed before it writes is an error, not the earlier run\'s ok', { skip }, async () => {
  const session = await earlierRun(roomCloud(2000))
  try {
    // What the out-of-memory killer does: SIGKILL, and the shell reports 128 + 9.
    const result = await run(session, await session.worker('echo "CUDA out of memory" >&2\nkill -KILL $$'))
    assertEquals(result.status, 'error')
    assertEquals(result.exitCode, 137)
    assertEquals(result.pointCloudFile, undefined, 'the earlier cloud is not this run\'s result')
    assertEquals(result.posesFile, undefined)
    assertStringIncludes(result.error ?? '', 'worker exited 137')
    assertStringIncludes(result.error ?? '', 'out-of-memory', 'what a 137 usually is')
    assertStringIncludes(result.error ?? '', 'CUDA out of memory', 'and the last thing the worker said')
    assertStringIncludes(result.error ?? '', 'without writing a manifest')
    assertEquals(result.quality, undefined, 'the old cloud is not judged again as if it were this run\'s')

    // The earlier run's ok must not outlive this one: the file records what happened.
    const manifest = await manifestOf(session)
    assertEquals(manifest.status, 'error')
    assertEquals(manifest.reason, 'no-manifest')
    assertEquals(manifest.error, result.error)
  } finally {
    await fs.rm(session.root, { recursive: true })
  }
})

test('a worker that crashed or exited without writing says how, and leaves no ok behind', { skip }, async () => {
  for (
    const [script, code, words] of [
      ['exit 139', 139, 'segmentation fault'],
      ['exit 134', 134, 'aborted'],
      ['exit 3', 3, 'worker exited 3 without writing a manifest'],
      // Nothing written and nothing wrong with the exit: still not a result, and no cause to find on the way.
      ['exit 0', 0, 'worker exited 0 without writing a manifest'],
    ] as const
  ) {
    const session = await earlierRun(roomCloud(2000))
    try {
      const result = await run(session, await session.worker(script))
      assertEquals(result.status, 'error', script)
      assertEquals(result.exitCode, code, script)
      assertStringIncludes(result.error ?? '', words, script)
      assertEquals(result.pointCloudFile, undefined, script)
      assertEquals((await manifestOf(session)).status, 'error', script)
    } finally {
      await fs.rm(session.root, { recursive: true })
    }
  }
})

test('a worker that wrote this run\'s manifest and then crashed on the way out is still a result', { skip }, async () => {
  // CUDA teardown can fault after the work is done and written. The manifest is this run's, whatever the exit says.
  const session = await earlierRun(roomCloud(2000))
  try {
    const next = `${session.root}/next-manifest.json`
    await fs.writeFile(next, manifestJson(2000, 16))
    const result = await run(session, await session.worker(`cp '${next}' '${session.manifestFile}'\nexit 139`))
    assertEquals(result.status, 'ok', `${result.error}`)
    assertEquals(result.exitCode, 139)
    assertEquals(result.pointCloudFile, 'lingbot-map.point-cloud.ply')
    assertEquals(result.quality?.degenerate, false)
  } finally {
    await fs.rm(session.root, { recursive: true })
  }
})

test('a worker that writes its manifest and exits cleanly is as it was', { skip }, async () => {
  const session = await earlierRun(roomCloud(2000))
  try {
    const next = `${session.root}/next-manifest.json`
    await fs.writeFile(next, manifestJson(2000, 16))
    const result = await run(session, await session.worker(`cp '${next}' '${session.manifestFile}'`))
    assertEquals(result.status, 'ok')
    assertEquals(result.exitCode, 0)
    assertFalse(result.error !== undefined)
  } finally {
    await fs.rm(session.root, { recursive: true })
  }
})

test('a crash with no earlier run says the same, and leaves a manifest for the job to link', { skip }, async () => {
  const root = await makeTempDir({ prefix: 'lingbot-crash-' })
  const sessionDir = `${root}/sess-lingbot-crash-0002`
  await fs.mkdir(sessionDir, { recursive: true })
  try {
    const script = `${root}/die.sh`
    await fs.writeFile(script, '#!/bin/sh\nkill -KILL $$\n')
    const result = await runLingBotMapReconstruction({ sessionDir, scriptPath: script, python: SH!, device: 'cpu' })
    assertEquals(result.status, 'error')
    assertStringIncludes(result.error ?? '', 'worker exited 137')
    const manifest = JSON.parse(await fs.readFile(`${sessionDir}/lingbot-map.manifest.json`, 'utf8'))
    assertEquals(manifest.status, 'error')
    assertEquals(manifest.reason, 'no-manifest')
  } finally {
    await fs.rm(root, { recursive: true })
  }
})

test('a crash after a degenerate run keeps the collapsed cloud refused, with its fix on the record', { skip }, async () => {
  // The earlier verdict is what keeps a collapsed cloud out of the splat seed, the detect input and the artifact route.
  // The cloud is still on disk after a later run dies, so the crash must not erase the verdict.
  const session = await earlierRun(collapsedCloud(2000))
  try {
    const next = `${session.root}/next-manifest.json`
    await fs.writeFile(next, manifestJson(2000, 16))
    const degenerate = await run(session, await session.worker(`cp '${next}' '${session.manifestFile}'`))
    assertEquals(degenerate.quality?.degenerate, true)
    await new Promise((resolve) => setTimeout(resolve, 20))

    const crashed = await run(session, await session.worker('kill -KILL $$'))
    assertEquals(crashed.status, 'error')
    assertStringIncludes(crashed.error ?? '', 'worker exited 137')

    assertEquals(await lingBotCloudCollapsed(session.sessionDir), true)
    const manifest = await manifestOf(session)
    const refusal = degenerateCloudRefusal(manifest)
    assert(refusal !== null, 'the collapsed cloud must still be refused')
    assertEquals(refusal.reasons, ['collapsed-extent'])
    assertEquals(refusal.remediation, degenerate.remediation)
    assertEquals(manifest.status, 'error')
    assertEquals(manifest.reason, 'no-manifest')
  } finally {
    await fs.rm(session.root, { recursive: true })
  }
})
