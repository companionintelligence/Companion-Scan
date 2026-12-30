/**
 * FN-118: text that reaches a client names no server path (server/wp-a-log.ts withoutServerPaths).
 *
 * A file error's message names the path it failed on. The error replies are generic now (app.onError and the routes'
 * own 500s), and the text that is still worth sending (an ingest script's stderr, a job's error) has its paths cut to
 * file names. The whole message stays in the server log.
 *
 *   node --test tests/unit/server/server_core_paths.test.ts
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import { jobWithoutServerPaths, withoutServerPaths } from '../../../server/wp-a-log.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

test('paths: a file error keeps its words and loses its folders', () => {
  assertEquals(
    withoutServerPaths("No such file or directory (os error 2): readfile '/srv/scan/scans/a.glb'"),
    "No such file or directory (os error 2): readfile 'a.glb'",
  )
  assertEquals(withoutServerPaths('spawn /usr/bin/python3 ENOENT'), 'spawn python3 ENOENT')
  assertEquals(withoutServerPaths('ffprobe failed on /tmp/x/scans/tmp/ingest-1.mp4: Invalid data'), 'ffprobe failed on ingest-1.mp4: Invalid data')
  assertEquals(withoutServerPaths('open C:\\Users\\someone\\scans\\a.glb failed'), 'open a.glb failed')
  assertEquals(withoutServerPaths('path=/var/lib/scan/worlds/default.json'), 'path=default.json')
  // A path under the server's own folder, as splat-finish names one with SCANS_DIR left at ./scans.
  assertEquals(withoutServerPaths('no trained splat: ./scans/1700000000001_a.splat.ply does not exist'), 'no trained splat: 1700000000001_a.splat.ply does not exist')
  assertEquals(withoutServerPaths("read '../data/scans/a.glb'"), "read 'a.glb'")
  // A runner's fallback on Windows: USERPROFILE, then the POSIX tail the lookup appends (runnerToolLookups).
  assertEquals(withoutServerPaths('COLMAP binary not found on PATH or at C:\\Users\\someone/.local/micromamba/envs/colmap/bin/colmap'),
    'COLMAP binary not found on PATH or at colmap')
})

test('paths: spaced home and tool folders leave no account name in a job note', () => {
  for (const tool of [
    '/Users/First Last/.local/bin/colmap',
    'C:\\Users\\First Last/.local/bin/colmap',
    'C:/Program Files/Tools/colmap',
    '\\\\host\\Private Share\\Tools\\colmap',
    './Local Tools/bin/colmap',
  ]) {
    const result = 'COLMAP skipped: tool not found at ' + tool
    const served = jobWithoutServerPaths({ result, artifacts: [{ type: 'skip', label: 'Skipped', metadata: { reason: result } }] })
    assertEquals(served.result, 'COLMAP skipped: tool not found at colmap', tool)
    assertEquals(served.artifacts[0]!.metadata.reason, served.result, tool)
    assertEquals(withoutServerPaths(served.result), served.result, tool)
  }
  assertEquals(jobWithoutServerPaths({ result: 'read file:///Users/First%20Last/bin/colmap' }).result, 'read [url]')
  assertEquals(withoutServerPaths('<frozen /usr/lib/a.py> and <frozen /srv/scan/b.py>'), '<frozen a.py> and <frozen b.py>')
  assertEquals(withoutServerPaths('open /Users/First Last/tools/picture.glb or /sessions/s1/report.json'),
    'open picture.glb or /sessions/s1/report.json')
  assertEquals(withoutServerPaths('see /worlds/default/jobs and https://example.org/help/tools'),
    'see /worlds/default/jobs and https://example.org/help/tools')
})

test('paths: what is not a server path is left alone', () => {
  for (const text of [
    'Gaussian splat trained with Brush.',
    'see https://example.com/docs/setup for the fix',
    'relative/name.glb was not found',
    'exit 1 after 3s',
    'set BRUSH_BIN, then retry',
    '/tmp alone',
    'the walk took 2.5 s... then stopped',
    'v0.2.8 of the image',
  ]) {
    assertEquals(withoutServerPaths(text), text, text)
  }
})

/** A job as a server that looked for COLMAP in the container's own folders stored it (#911). */
const COLMAP_AT = '/home/node/.local/micromamba/envs/colmap/bin/colmap'
function storedSkip(): WorldJob {
  return {
    jobId: 'job-1',
    worldId: 'world-1',
    type: 'colmap-poses',
    status: 'completed',
    outcome: 'skipped',
    scanId: 'scan-1',
    capabilities: [],
    result: `COLMAP skipped: COLMAP binary not found on PATH or at ${COLMAP_AT}`,
    artifacts: [{
      type: 'colmap-poses-skip',
      label: 'COLMAP run skipped',
      url: '/sessions/sess-1/colmap-poses.manifest.json',
      metadata: { sessionId: 'sess-1', skippedReason: `COLMAP binary not found on PATH or at ${COLMAP_AT}`, remediation: 'Install COLMAP.' },
    }],
    createdAt: '2026-12-28T16:50:00.000Z',
    updatedAt: '2026-12-28T16:50:02.000Z',
  }
}

test('paths: a skipped job says where it looked by file name only, in its result and in its artifact', () => {
  const stored = storedSkip()
  const before = structuredClone(stored)
  const served = jobWithoutServerPaths(stored)
  assertEquals(served.result, 'COLMAP skipped: COLMAP binary not found on PATH or at colmap')
  assertEquals(served.artifacts?.[0]?.metadata, { sessionId: 'sess-1', skippedReason: 'COLMAP binary not found on PATH or at colmap', remediation: 'Install COLMAP.' })
  // What code reads back is left: the manifest's address, the label, the type, the outcome.
  assertEquals(served.artifacts?.[0]?.url, '/sessions/sess-1/colmap-poses.manifest.json')
  assertEquals(served.artifacts?.[0]?.label, 'COLMAP run skipped')
  assertEquals(served.outcome, 'skipped')
  assertEquals(stored, before, 'the stored job is not changed')
})

test('paths: every note of every job type loses its folders, and the data beside it does not', () => {
  const job = (type: string, result: string, metadata: Record<string, unknown>): WorldJob => ({
    ...storedSkip(), type: type as WorldJob['type'], result, artifacts: [{ type: `${type}-skip`, label: type, metadata }],
  })
  const cases: Array<[WorldJob, string, Record<string, unknown>]> = [
    [job('splat-train', 'Splat train skipped: Brush binary not found (looked in: PATH brush-cli, /home/node/brush/target/release/brush-cli)', {}),
      'Splat train skipped: Brush binary not found (looked in: PATH brush-cli, brush-cli)', {}],
    [job('splat-detect', 'Splat detect skipped: splat-analyzer python not found or not executable: /home/node/.venvs/splat-analyzer/bin/python', {}),
      'Splat detect skipped: splat-analyzer python not found or not executable: python', {}],
    [job('panoptic-lift', 'Object placement skipped: run a panoptic scan first',
      { remediation: 'run a panoptic scan first', reason: 'no readable panoptic segments at /app/scans/sessions/sess-1/panoptic.segments.json' }),
      'Object placement skipped: run a panoptic scan first',
      { remediation: 'run a panoptic scan first', reason: 'no readable panoptic segments at panoptic.segments.json' }],
    [job('splat-finish', 'Splat finish skipped: no trained splat: ./scans/a.splat.ply does not exist', { skippedReason: 'no trained splat: ./scans/a.splat.ply does not exist' }),
      'Splat finish skipped: no trained splat: a.splat.ply does not exist', { skippedReason: 'no trained splat: a.splat.ply does not exist' }],
  ]
  for (const [stored, result, metadata] of cases) {
    const served = jobWithoutServerPaths(stored)
    assertEquals(served.result, result, stored.type)
    assertEquals(served.artifacts?.[0]?.metadata, metadata, stored.type)
  }
  // A failure's error and result, as before.
  const failed = jobWithoutServerPaths({ ...storedSkip(), status: 'failed', outcome: undefined, artifacts: [], error: "readfile '/srv/scan/scans/a.glb'", result: "readfile '/srv/scan/scans/a.glb'" })
  assertEquals([failed.error, failed.result], ["readfile 'a.glb'", "readfile 'a.glb'"])
  // A finished run's data is read back by the editor (outputFileNames in src/viewer/job-results.ts): it stays whole.
  const output = { outputDir: '/app/scans/.sensenova/job-2', files: ['/app/scans/.sensenova/job-2/run-1/depth.png'] }
  const done = jobWithoutServerPaths({ ...storedSkip(), type: 'sensenova-vision', outcome: undefined, result: 'SenseNova depth completed.', artifacts: [{ type: 'sensenova-output', label: 'SenseNova output', metadata: output }] })
  assertEquals(done.artifacts?.[0]?.metadata, output)
})

test('paths: a job that names no server path is handed back as it is', () => {
  const clean = jobWithoutServerPaths(storedSkip())
  assert(jobWithoutServerPaths(clean) === clean, 'nothing to cut, no copy')
  const bare = { result: undefined, error: undefined, artifacts: undefined }
  assert(jobWithoutServerPaths(bare) === bare)
  // A stored row a reader cannot trust the shape of is not a crash.
  const odd = { result: 'done', artifacts: [{ type: 'x', label: 'x', metadata: 'not an object' as unknown as Record<string, unknown> }] }
  assert(jobWithoutServerPaths(odd) === odd)
})

test('paths: main.ts cuts paths from job errors and ingest details, and its 500s are generic', async () => {
  const main = await fs.readFile(fileURLToPath(new URL('server/main.ts', REPO_ROOT)), 'utf8')
  assert(main.includes('return withoutServerPaths(err instanceof Error ? err.message : String(err))'), 'errorMessage')
  assert(main.includes('Object.assign(job, jobWithoutServerPaths(job))'), 'commitWorldJob, for every job it writes')
  assert(main.includes('.map(jobWithoutServerPaths))'), 'GET /worlds/:slug/jobs, for the jobs stored before')
  assertEquals((main.match(/detail: withoutServerPaths\(stderr/g) ?? []).length, 2, 'both ingest scripts')
  assertFalse(/error: String\(err\)/.test(main), 'no reply echoes an error')
  assertFalse(/error: err\.message/.test(main), 'no reply echoes an error message')
})
