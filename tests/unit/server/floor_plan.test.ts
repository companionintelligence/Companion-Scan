/**
 * The floor-plan driver (server/floor_plan.ts) and its worker (scripts/floor_plan_worker.py), ported from PR #273.
 *
 * The fit to the capture (`fitCloudToSession`): it finds the similarity a synthetic capture was built with, from a
 * loop and from a hallway's straight line, and refuses a capture with no AR poses, too few of them, cameras that did
 * not move, orientations that disagree, and a camera path that does not match.
 *
 * Through the `_spawn` seam: the argument order, every skip (no cloud, a degenerate cloud, no fit, no interpreter, no
 * worker, no numpy) and every error (a crash, a timeout, no plan, a plan that is not JSON), and that a failed run
 * leaves a plan already beside the scan alone. Then the real worker: with numpy shadowed by a module that will not
 * import, which must come back as a skip and not a failure; and on synthetic captured rooms whose LingBot frame is
 * shrunk to 0.3 and tilted 35°, which must come back in metres within 10% of the truth, the right way up, not mirrored,
 * and a hallway as a hallway. The DXF lands with the JSON and SVG, is named in the manifest and holds the JSON's walls
 * (the writer itself is tests/unit/python/test_floor_plan_dxf.py). The DXF is optional: a worker that writes none, or an
 * older copy that does not accept `--out-dxf`, still lands its plan, with no `dxfPath` and the reason in
 * `dxfSkippedReason`. The real runs need the interpreter the job would use (`floorPlanPython`); without one
 * they are skipped, and `node --test` reports them as skipped.
 *
 * Also the job's place in the rules table and the chain predicate (server/world/job_request.ts).
 */
import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from './assert.ts'

import {
  buildFloorPlanArgs,
  fitCloudToSession,
  floorPlanUnitsFor,
  isValidSessionDir,
  MAX_ORIENTATION_RESIDUAL_DEG,
  NO_AR_POSES_REMEDIATION,
  NO_NUMPY_REMEDIATION,
  resolveParams,
  runFloorPlan,
  scaleKindOfScan,
  summarizePlan,
} from '../../../server/floor_plan.ts'
import { numFromEnv } from '../../../server/run_with_deadline.ts'
import { type KeyframeRecord, readKeyframes, readLingbotPoses } from '../../../server/splat/splat_train_dataset.ts'
import {
  floorPlanFollowsReconstruct,
  REQUEST_ONLY_JOB_TYPES,
  REQUESTABLE_JOB_TYPES,
  WORLD_JOB_RULES,
} from '../../../server/world/job_request.ts'
import { jobRequiresScan } from '../../../src/world/job-types.ts'
import {
  expectedArFromLingbot,
  floorPlanPython,
  LINGBOT_TILTED,
  PRE_DXF_WORKER,
  ROOM,
  TINY_PLY,
  writeCapturedRoom,
} from './floor_plan_fixtures.ts'
import * as fs from 'node:fs/promises'
import { makeTempDir } from '../../../server/fs_util.ts'
import { test } from 'node:test'
import { runCommand } from '../../../server/subprocess.ts'
import { reportingInterpreter } from './fake_worker.ts'

const PYTHON = await floorPlanPython()
/** Any file that exists and is executable, to stand in for an interpreter the `_spawn` seam never runs. */
const RUNNABLE = process.execPath
const NEVER = () => {
  throw new Error('spawn must not be reached')
}

/**
 * A temp dir holding a server-shaped session dir (`sess-…`), with `ply` written as its LingBot-Map cloud, and the
 * keyframes' AR and LingBot-Map poses of a captured room, so the fit passes (`poses: false` leaves them out).
 */
async function makeSession(
  ply?: Uint8Array,
  lingbotManifest?: unknown,
  poses = true,
): Promise<{ tmp: string; session: string }> {
  const tmp = await makeTempDir({ prefix: 'floor-plan-test-' })
  const session = `${tmp}/sess-floorplan-test`
  await fs.mkdir(session, { recursive: true })
  if (ply) await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, ply)
  if (lingbotManifest) await fs.writeFile(`${session}/lingbot-map.manifest.json`, JSON.stringify(lingbotManifest))
  if (poses) await writeCapturedRoom(session, { write: { cloud: false } })
  return { tmp, session }
}

/** The AR and LingBot-Map poses of a synthetic capture, as the fit reads them from disk. */
async function capturedPoses(opts: Parameters<typeof writeCapturedRoom>[1] = {}) {
  const dir = await makeTempDir({ prefix: 'floor-plan-fit-' })
  try {
    await writeCapturedRoom(dir, { ...opts, write: { cloud: false } })
    return { lingbot: await readLingbotPoses(dir), records: await readKeyframes(dir) }
  } finally {
    await fs.rm(dir, { recursive: true })
  }
}

function assertClose(actual: number[], expected: number[], tol: number, what: string) {
  assertEquals(actual.length, expected.length, what)
  const worst = Math.max(...actual.map((v, i) => Math.abs(v - expected[i]!)))
  assert(worst <= tol, `${what}: off by ${worst}`)
}

function outputs(tmp: string) {
  return {
    outputJsonPath: `${tmp}/scan.floor-plan.json`,
    outputSvgPath: `${tmp}/scan.floor-plan.svg`,
  }
}

async function readManifest(tmp: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(`${tmp}/scan.floor-plan.manifest.json`, 'utf8'))
}

const PLAN = {
  areaM2: 12.0,
  ceilingHeightM: 2.5,
  disclaimer: 'derived, not survey-grade; in the point cloud\'s own units',
  walls: [{}, {}, {}, {}],
  rooms: [{ polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], areaM2: 12.0 }],
}

// ── Params and arguments ────────────────────────────────────────────────────

test('resolveParams: an explicit worker and wall length win; a wall length that is not a number takes the default', () => {
  const p = resolveParams({ workerPath: '/opt/worker.py', minWallM: 0.8 })
  assertEquals(p.workerPath, '/opt/worker.py')
  assertEquals(p.minWallM, 0.8)
  assertEquals(resolveParams({ minWallM: Number.NaN }).minWallM, numFromEnv('FLOORPLAN_MIN_WALL_M', 0.5))
  assertEquals(resolveParams({ minWallM: -1 }).minWallM, numFromEnv('FLOORPLAN_MIN_WALL_M', 0.5))
  assert(resolveParams({}).workerPath.endsWith('floor_plan_worker.py'), 'the default is the worker this checkout ships')
})

test('buildFloorPlanArgs assembles the worker CLI in a stable order', () => {
  assertEquals(
    buildFloorPlanArgs('/repo/scripts/floor_plan_worker.py', '/sess/lingbot-map.point-cloud.ply', '/job/plan.json', '/job/plan.svg', { minWallM: 0.5 }),
    [
      '/repo/scripts/floor_plan_worker.py',
      '--ply', '/sess/lingbot-map.point-cloud.ply',
      '--out-json', '/job/plan.json',
      '--out-svg', '/job/plan.svg',
      '--min-wall-m', '0.5',
    ],
  )
  const withDxf = buildFloorPlanArgs('/w.py', '/c.ply', '/p.json', '/p.svg', { minWallM: 0.5, outDxfPath: '/p.dxf' })
  assertEquals(withDxf.slice(-2), ['--out-dxf', '/p.dxf'])
  const fitted = buildFloorPlanArgs('/w.py', '/c.ply', '/p.json', '/p.svg', {
    minWallM: 0.5,
    transform: [2, 0, 0, 1, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1],
    units: 'm',
  })
  assertEquals(fitted.slice(-5), ['--transform=2,0,0,1,0,2,0,0,0,0,2,0,0,0,0,1', '--up-axis', 'y', '--units', 'm'])
  // A transform whose first term is negative stays one argument, so argparse cannot read it as an option.
  const negative = buildFloorPlanArgs('/w.py', '/c.ply', '/p.json', '/p.svg', { minWallM: 0.5, transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1] })
  assertEquals(negative.filter((a) => a.startsWith('--transform')), ['--transform=-1,0,0,0,0,1,0,0,0,0,-1,0,0,0,0,1'])
})

// ── The fit to the capture ──────────────────────────────────────────────────

test('fitCloudToSession finds the similarity a capture was built with, from a loop and from a straight line', async () => {
  for (const path of ['loop', 'line'] as const) {
    const { lingbot, records } = await capturedPoses({ path })
    const fit = fitCloudToSession(lingbot, records)
    assert(fit.ok, `${path}: ${!fit.ok && fit.reason}`)
    assertClose(fit.alignment.transform, expectedArFromLingbot(LINGBOT_TILTED), 1e-9, `${path}: the transform`)
    assert(Math.abs(fit.alignment.scale - 1 / LINGBOT_TILTED.scale) < 1e-9, `${path}: scale ${fit.alignment.scale}`)
    assertEquals(fit.alignment.pairedFrames, 8)
    assert(fit.alignment.residual < 1e-9)
    assert(fit.alignment.orientationResidualDeg < 1e-3)
  }
})

test('fitCloudToSession refuses a capture with no AR poses, and says what fixes it', async () => {
  const { lingbot, records } = await capturedPoses({ noArPoses: true })
  const fit = fitCloudToSession(lingbot, records)
  assertFalse(fit.ok)
  assertStringIncludes(fit.reason, 'no AR poses')
  assertEquals(fit.remediation, NO_AR_POSES_REMEDIATION)
  assertFalse(fitCloudToSession(lingbot, []).ok, 'no keyframes.jsonl at all')
})

test('fitCloudToSession refuses fewer than four keyframes posed by both, and a reconstruction with no poses', async () => {
  const { lingbot, records } = await capturedPoses()
  const three = fitCloudToSession(lingbot, records.slice(0, 3))
  assertFalse(three.ok)
  assertStringIncludes(three.reason, 'only 3 keyframes')
  const none = fitCloudToSession(null, records)
  assertFalse(none.ok)
  assertStringIncludes(none.reason, 'only 0 keyframes')
})

test('fitCloudToSession refuses cameras that turned on the spot: nothing gives the scale', async () => {
  const { lingbot, records } = await capturedPoses()
  const still = records.map((r): KeyframeRecord => ({ ...r, pose: { ...r.pose, position: { x: 1, y: 1.4, z: 1 } } }))
  const fit = fitCloudToSession(lingbot, still)
  assertFalse(fit.ok)
  assertStringIncludes(fit.reason, 'did not move')
})

test('fitCloudToSession refuses orientations that disagree, and a camera path that does not match', async () => {
  const { lingbot, records } = await capturedPoses()
  // Half the AR cameras turned a quarter turn the reconstruction did not see.
  const turned = records.map((r, k): KeyframeRecord => k % 2 ? r : { ...r, pose: { ...r.pose, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } } })
  const twisted = fitCloudToSession(lingbot, turned)
  assertFalse(twisted.ok)
  assertStringIncludes(twisted.reason, `limit ${MAX_ORIENTATION_RESIDUAL_DEG}°`)
  // One AR camera a metre off where the reconstruction put it.
  const moved = records.map((r, k): KeyframeRecord =>
    k === 3 ? { ...r, pose: { ...r.pose, position: { ...r.pose!.position, x: (r.pose!.position!.x ?? 0) + 1 } } } : r
  )
  const off = fitCloudToSession(lingbot, moved)
  assertFalse(off.ok)
  assertStringIncludes(off.reason, 'does not match the AR one')
})

test('the units follow what the scan\'s AR session is worth', () => {
  assertEquals(floorPlanUnitsFor('metric'), 'm')
  assertEquals(floorPlanUnitsFor('estimated-metric'), 'm-estimated')
  assertEquals(floorPlanUnitsFor('arbitrary'), 'session')
  assertEquals(floorPlanUnitsFor(undefined), 'session', 'a scan that recorded nothing is not taken to be metric')
  assertEquals(scaleKindOfScan({ scaleKind: 'metric' }), 'metric')
  assertEquals(scaleKindOfScan({ scaleMode: 'responsive-unconfigured' }), 'arbitrary')
  assertEquals(scaleKindOfScan({}), undefined)
})

test('isValidSessionDir is the shared check: a server session id, nothing else', () => {
  assert(isValidSessionDir('/data/sessions/sess-abc-123'))
  assertFalse(isValidSessionDir('/data/sessions/../../etc'))
  assertFalse(isValidSessionDir('/data/sessions/whatever'))
})

test('summarizePlan pulls the headline numbers and the disclaimer, and rejects what is not a plan', () => {
  const s = summarizePlan(JSON.stringify({ areaM2: 11.9, ceilingHeightM: 2.5, walls: [{}, {}, {}, {}], rooms: [{ polygon: [], areaM2: 11.9 }] }))
  assertEquals(s, { areaM2: 11.9, wallCount: 4, roomCount: 1, ceilingHeightM: 2.5 })
  assertEquals(summarizePlan(JSON.stringify(PLAN))?.disclaimer, PLAN.disclaimer)
  assertEquals(summarizePlan(JSON.stringify({ walls: [], rooms: [], areaM2: 'big' }))?.areaM2, 0, 'a number that is not one reads as 0')
  assertEquals(summarizePlan('not json'), null)
  assertEquals(summarizePlan('{"walls": 3}'), null)
  assertEquals(summarizePlan('[[], []]'), null)
  assertEquals(summarizePlan('null'), null)
})

// ── Skips: the worker is never started ──────────────────────────────────────

test('runFloorPlan skips a scan whose session has no point cloud, and names the job that makes one', async () => {
  const { tmp, session } = await makeSession()
  try {
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: RUNNABLE, _spawn: NEVER })
    assertEquals(result.status, 'skipped')
    assertEquals(result.exitCode, 0)
    assertStringIncludes(result.manifest.skippedReason ?? '', 'no point cloud')
    assertStringIncludes(result.manifest.remediation ?? '', 'lingbot-map-reconstruct')
    const written = await readManifest(tmp)
    assertEquals(written.status, 'skipped')
    assertEquals(written.tool, 'floor-plan-worker')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan skips a scan with no session, and a directory that is not a server session', async () => {
  const tmp = await makeTempDir({ prefix: 'floor-plan-test-' })
  try {
    const none = await runFloorPlan({ ...outputs(tmp), python: RUNNABLE, _spawn: NEVER })
    assertEquals(none.status, 'skipped')
    assertStringIncludes(none.manifest.skippedReason ?? '', 'no point cloud')
    // A cloud is there, but not in a session dir: it is not read.
    await fs.mkdir(`${tmp}/not-a-session`)
    await fs.writeFile(`${tmp}/not-a-session/lingbot-map.point-cloud.ply`, TINY_PLY)
    const stray = await runFloorPlan({ sessionDir: `${tmp}/not-a-session`, ...outputs(tmp), python: RUNNABLE, _spawn: NEVER })
    assertEquals(stray.status, 'skipped')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan skips a cloud its own LingBot run judged degenerate, as splat-detect does', async () => {
  const { tmp, session } = await makeSession(TINY_PLY, { status: 'error', quality: { degenerate: true } })
  try {
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: RUNNABLE, _spawn: NEVER })
    assertEquals(result.status, 'skipped')
    assertStringIncludes(result.manifest.skippedReason ?? '', 'degenerate')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan skips a cloud it cannot fit to the capture, rather than draw it on a guess', async () => {
  const { tmp, session } = await makeSession(TINY_PLY, undefined, false)
  try {
    // A photo or video ingest: keyframes, and LingBot-Map poses, but no AR poses.
    await writeCapturedRoom(session, { write: { cloud: false }, noArPoses: true })
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: RUNNABLE, _spawn: NEVER })
    assertEquals(result.status, 'skipped')
    assertEquals(result.exitCode, 0)
    assertStringIncludes(result.manifest.skippedReason ?? '', 'cannot fit the point cloud to the capture: no AR poses')
    assertEquals(result.manifest.remediation, NO_AR_POSES_REMEDIATION)
    assertEquals((await readManifest(tmp)).status, 'skipped')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan skips when the interpreter is not found, with the remediation GET /capabilities prints', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: `${tmp}/no/such/python`,
      _spawn: NEVER,
    })
    assertEquals(result.status, 'skipped')
    assertEquals(result.exitCode, 0)
    assertStringIncludes(result.manifest.skippedReason ?? '', 'not found')
    assertStringIncludes(result.manifest.remediation ?? '', 'LINGBOT_MAP_PYTHON')
    assertEquals((await readManifest(tmp)).status, 'skipped')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan skips when the worker script is missing, and says how to point at one', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      workerPath: `${tmp}/no/floor_plan_worker.py`,
      _spawn: NEVER,
    })
    assertEquals(result.status, 'skipped')
    assertStringIncludes(result.manifest.skippedReason ?? '', 'floor_plan_worker.py not found')
    assertStringIncludes(result.manifest.remediation ?? '', 'FLOORPLAN_WORKER')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

/** What a stand-in worker writes as its DXF: the driver moves it and never reads into it. */
const STAND_IN_DXF = '  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n'

/** Each LINE on the WALLS layer of a DXF, as [x1, y1, x2, y2]. */
function dxfWallLines(dxf: string): number[][] {
  return dxf.split('\n  0\n')
    .filter((record) => record.startsWith('LINE\n  8\nWALLS\n'))
    .map((record) => {
      const lines = record.split('\n').slice(1)
      const codes = new Map<number, string>()
      for (let i = 0; i + 1 < lines.length; i += 2) codes.set(Number(lines[i]), lines[i + 1]!)
      return [10, 20, 11, 21].map((code) => Number(codes.get(code)))
    })
}

test('runFloorPlan starts the worker in a process group of its own, with a stdin pipe that closes when the server goes', { skip: process.platform === 'win32' }, async () => {
  // So the server stops it when the server stops, and the worker stops itself if the server is killed outright
  // (server/subprocess.ts, scripts/_exit_with_parent.py).
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const python = await reportingInterpreter(tmp)
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: python.bin, workerPath: python.bin })
    assertEquals(result.status, 'error', 'the stand-in exits 1')
    const started = await python.report()
    assertEquals(started.pgid, started.pid, 'the worker leads a process group of its own')
    assertEquals(started.stdin, 'pipe')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

// ── Through the seam: ok, skip and error ────────────────────────────────────

test('partial coverage survives JSON serialization without reporting zero area or height', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  const partial = {
    ...PLAN, walls: PLAN.walls.slice(0, 3), rooms: [], floorZ: null, ceilingZ: 2.5, ceilingHeightM: null,
    areaM2: null, perimeterM: null, missingCoverage: ['floor', 'walls'],
  }
  try {
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      scaleKind: 'metric',
      _spawn: async (_bin, args) => {
        await fs.writeFile(args[args.indexOf('--out-json') + 1]!, JSON.stringify(partial))
        await fs.writeFile(args[args.indexOf('--out-svg') + 1]!, '<svg/>')
        return { code: 0, stderr: '' }
      },
    })
    assertEquals(result.status, 'ok')
    assertFalse('areaM2' in result)
    const manifest = await readManifest(tmp)
    assertEquals(manifest.missingCoverage, ['floor', 'walls'])
    assertEquals([manifest.wallCount, manifest.roomCount], [3, 0])
    assertFalse('areaM2' in manifest)
    assertFalse('ceilingHeightM' in manifest)
    assertStringIncludes(String(manifest.openingsSkippedReason), 'floor and ceiling')
    assertEquals(JSON.parse(await fs.readFile(outputs(tmp).outputJsonPath, 'utf8')), partial)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan lands the plan JSON, SVG and DXF and writes an ok manifest with the disclaimer', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const spawns: Array<{ bin: string; args: string[] }> = []
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      minWallM: 0.7,
      provenance: { sessionId: 'sess-floorplan-test', scanId: 'scan-3' },
      scaleKind: 'metric',
      _spawn: async (bin, args) => {
        spawns.push({ bin, args })
        await fs.writeFile(args[args.indexOf('--out-json') + 1]!, JSON.stringify(PLAN))
        await fs.writeFile(args[args.indexOf('--out-svg') + 1]!, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
        await fs.writeFile(args[args.indexOf('--out-dxf') + 1]!, STAND_IN_DXF)
        return { code: 0, stderr: '' }
      },
    })

    assertEquals(result.status, 'ok')
    assertEquals(spawns.length, 1)
    assertEquals(spawns[0]!.bin, RUNNABLE, 'the interpreter it was given')
    const args = spawns[0]!.args
    assertEquals(args[args.indexOf('--ply') + 1], `${session}/lingbot-map.point-cloud.ply`)
    assertEquals(args[args.indexOf('--min-wall-m') + 1], '0.7')
    assertFalse(args[args.indexOf('--out-json') + 1]!.startsWith(tmp), 'the worker writes into its own temp dir')
    assertFalse(args[args.indexOf('--out-dxf') + 1]!.startsWith(tmp), 'the DXF too')
    // The fit rides along: the similarity into the AR frame, Y up, and the scan's units.
    assertClose(args.find((a) => a.startsWith('--transform='))!.slice('--transform='.length).split(',').map(Number), expectedArFromLingbot(LINGBOT_TILTED), 1e-9, 'transform')
    assertEquals(args[args.indexOf('--up-axis') + 1], 'y')
    assertEquals(args[args.indexOf('--units') + 1], 'm')
    assertEquals(result.areaM2, 12)
    assertEquals(result.wallCount, 4)
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'), JSON.stringify(PLAN))
    assertStringIncludes(await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8'), '<svg')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8'), STAND_IN_DXF)
    assertEquals(result.planDxfPath, `${tmp}/scan.floor-plan.dxf`, 'beside the SVG when the caller names no path')

    const manifest = await readManifest(tmp)
    assertEquals(manifest.status, 'ok')
    assertEquals(manifest.planPath, 'scan.floor-plan.json')
    assertEquals(manifest.svgPath, 'scan.floor-plan.svg')
    assertEquals(manifest.dxfPath, 'scan.floor-plan.dxf')
    assertFalse('dxfSkippedReason' in manifest)
    assertEquals(manifest.areaM2, 12)
    assertEquals(manifest.wallCount, 4)
    assertEquals(manifest.roomCount, 1)
    assertEquals(manifest.ceilingHeightM, 2.5)
    assertEquals(manifest.disclaimer, PLAN.disclaimer)
    assertEquals(manifest.sessionId, 'sess-floorplan-test')
    assertEquals(manifest.scanId, 'scan-3')
    assertEquals((manifest.params as { minWallM: number }).minWallM, 0.7)
    assertEquals(manifest.units, 'm')
    assertEquals(manifest.frame, 'scan')
    const alignment = manifest.alignment as { pairedFrames: number; scale: number; residual: number }
    assertEquals(alignment.pairedFrames, 8)
    assert(Math.abs(alignment.scale - 1 / LINGBOT_TILTED.scale) < 1e-9, `scale ${alignment.scale}`)
    assertFalse('transform' in alignment, 'the manifest records the fit, not the matrix')
    assert(typeof (manifest.timing as { elapsedMs?: number } | undefined)?.elapsedMs === 'number')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan reads the worker\'s exit 3 as numpy missing: a skip with the fix, not a failure', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: () => Promise.resolve({ code: 3, stderr: 'floor-plan: numpy is not installed for this interpreter' }),
    })
    assertEquals(result.status, 'skipped')
    assertEquals(result.exitCode, 0)
    assertStringIncludes(result.manifest.skippedReason ?? '', 'numpy is not installed')
    assertEquals(result.manifest.remediation, NO_NUMPY_REMEDIATION)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan surfaces a worker crash as an error manifest with the stderr tail', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: () => Promise.resolve({ code: 2, stderr: 'floor-plan: too few points (3)' }),
    })
    assertEquals(result.status, 'error')
    assertEquals(result.exitCode, 2)
    assertStringIncludes(result.log, 'too few points')
    const manifest = await readManifest(tmp)
    assertEquals(manifest.status, 'error')
    assertStringIncludes(String(manifest.error), 'exited 2')
    assertStringIncludes(String(manifest.error), 'too few points')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan reports a run its deadline stopped as stopped, even when the kill left code 3', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: () => Promise.resolve({ code: 3, stderr: '', timeoutReason: 'timed out after 10 min' }),
    })
    assertEquals(result.status, 'error')
    assertStringIncludes(result.manifest.error ?? '', 'timed out after 10 min and was stopped')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('runFloorPlan errors when the worker exits 0 but wrote no plan, or a plan that is not one', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const silent = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: () => Promise.resolve({ code: 0, stderr: '' }),
    })
    assertEquals(silent.status, 'error')
    assertStringIncludes(silent.manifest.error ?? '', 'produced no plan')

    // The JSON alone is not the plan: the drawing is part of it (the DXF is not, see below). Nothing lands.
    const noSvg = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: async (_bin, args) => {
        await fs.writeFile(args[args.indexOf('--out-json') + 1]!, JSON.stringify(PLAN))
        await fs.writeFile(args[args.indexOf('--out-dxf') + 1]!, STAND_IN_DXF)
        return { code: 0, stderr: '' }
      },
    })
    assertEquals(noSvg.status, 'error')
    assertStringIncludes(noSvg.manifest.error ?? '', 'produced no plan JSON/SVG')
    await assertRejects(() => fs.stat(`${tmp}/scan.floor-plan.json`))

    const garbled = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: async (_bin, args) => {
        await fs.writeFile(args[args.indexOf('--out-json') + 1]!, '{"walls": "four"}')
        await fs.writeFile(args[args.indexOf('--out-svg') + 1]!, '<svg/>')
        await fs.writeFile(args[args.indexOf('--out-dxf') + 1]!, STAND_IN_DXF)
        return { code: 0, stderr: '' }
      },
    })
    assertEquals(garbled.status, 'error')
    assertStringIncludes(garbled.manifest.error ?? '', 'unparseable')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a run that finds no wall and no room is a skip with the fix, and leaves an earlier plan; walls alone are a plan', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  const draws = (plan: Record<string, unknown>) => async (_bin: string, args: string[]) => {
    await fs.writeFile(args[args.indexOf('--out-json') + 1]!, JSON.stringify({ ...PLAN, ...plan }))
    await fs.writeFile(args[args.indexOf('--out-svg') + 1]!, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    return { code: 0, stderr: '' }
  }
  try {
    await fs.writeFile(`${tmp}/scan.floor-plan.json`, 'earlier')
    const empty = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: RUNNABLE, _spawn: draws({ walls: [], rooms: [], areaM2: 0 }) })
    assertEquals(empty.status, 'skipped')
    assertEquals(empty.manifest.skippedReason, 'no wall was found in the point cloud')
    assertStringIncludes(empty.manifest.remediation ?? '', 'lingbot-map-reconstruct')
    assertEquals((await readManifest(tmp)).status, 'skipped')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'), 'earlier')
    await assertRejects(() => fs.stat(`${tmp}/scan.floor-plan.svg`))

    const open = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: RUNNABLE, _spawn: draws({ rooms: [], areaM2: 0 }) })
    assertEquals([open.status, open.manifest.wallCount, open.manifest.roomCount], ['ok', 4, 0])
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a failed run leaves the plan already beside the scan as it was', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    await fs.writeFile(`${tmp}/scan.floor-plan.json`, JSON.stringify(PLAN))
    await fs.writeFile(`${tmp}/scan.floor-plan.svg`, '<svg>earlier</svg>')
    await fs.writeFile(`${tmp}/scan.floor-plan.dxf`, 'earlier dxf')
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: async (_bin, args) => {
        // Half a run: the worker wrote its JSON and died before the SVG.
        await fs.writeFile(args[args.indexOf('--out-json') + 1]!, '{"partial": true}')
        return { code: 1, stderr: 'Traceback (most recent call last): MemoryError' }
      },
    })
    assertEquals(result.status, 'error')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'), JSON.stringify(PLAN))
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8'), '<svg>earlier</svg>')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8'), 'earlier dxf')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

// ── The DXF is optional: a run does not fail for want of it ─────────────────

/** Stands in for a worker that writes the plan's JSON and SVG where it is told to, and no DXF. */
async function writePlanWithoutDxf(args: string[]): Promise<void> {
  await fs.writeFile(args[args.indexOf('--out-json') + 1]!, JSON.stringify(PLAN))
  await fs.writeFile(args[args.indexOf('--out-svg') + 1]!, '<svg/>')
}

/** How argparse ends a worker that does not know `--out-dxf`: exit 2, the usage, and the arguments it did not know. */
const REJECTS_OUT_DXF = {
  code: 2,
  stderr: 'usage: floor_plan_worker.py [-h] --ply PLY --out-json OUT_JSON\n' +
    'floor_plan_worker.py: error: unrecognized arguments: --out-dxf /tmp/floor-plan-x/floor-plan.dxf',
}

test('a copy of the worker from before the DXF still draws the plan: ok, no dxfPath, and the manifest says why', { skip: PYTHON === null }, async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const older = `${tmp}/floor_plan_worker.py`
    await fs.writeFile(older, PRE_DXF_WORKER)
    await fs.writeFile(`${tmp}/scan.floor-plan.dxf`, 'a DXF an earlier run left')
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: PYTHON!.path, workerPath: older })
    assertEquals(result.status, 'ok', `the run failed: ${result.manifest.error ?? result.manifest.skippedReason ?? result.log}`)
    assertEquals(result.planDxfPath, undefined)
    const manifest = await readManifest(tmp)
    assertEquals(manifest.status, 'ok')
    assertEquals(manifest.planPath, 'scan.floor-plan.json')
    assertEquals(manifest.svgPath, 'scan.floor-plan.svg')
    assertFalse('dxfPath' in manifest)
    assertStringIncludes(String(manifest.dxfSkippedReason), 'does not accept --out-dxf')
    assertStringIncludes(await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8'), '<svg')
    // The earlier run's DXF is not a drawing of this plan, so it does not stay beside it.
    await assertRejects(() => fs.stat(`${tmp}/scan.floor-plan.dxf`))
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a worker that does not accept --out-dxf is run once more with every other argument as it was', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    const spawns: string[][] = []
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      scaleKind: 'metric',
      _spawn: async (_bin, args) => {
        spawns.push(args)
        if (args.includes('--out-dxf')) return REJECTS_OUT_DXF
        await writePlanWithoutDxf(args)
        return { code: 0, stderr: '' }
      },
    })
    assertEquals(result.status, 'ok', result.manifest.error)
    assertEquals(spawns.length, 2)
    const at = spawns[0]!.indexOf('--out-dxf')
    assert(at > 0, 'the first run asks for the DXF')
    assertEquals(spawns[1], [...spawns[0]!.slice(0, at), ...spawns[0]!.slice(at + 2)])
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a worker that exits 0 and writes no DXF still lands its plan, and the manifest says why with what it printed', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    await fs.writeFile(`${tmp}/scan.floor-plan.dxf`, 'a DXF an earlier run left')
    let runs = 0
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: async (_bin, args) => {
        runs++
        await writePlanWithoutDxf(args)
        return { code: 0, stderr: 'floor-plan: DXF not written: [Errno 28] No space left on device' }
      },
    })
    assertEquals(result.status, 'ok', result.manifest.error)
    assertEquals(runs, 1)
    assertEquals(result.planDxfPath, undefined)
    const manifest = await readManifest(tmp)
    assertEquals(manifest.status, 'ok')
    assertFalse('dxfPath' in manifest)
    assertStringIncludes(String(manifest.dxfSkippedReason), 'wrote no DXF')
    assertStringIncludes(String(manifest.dxfSkippedReason), 'No space left on device')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'), JSON.stringify(PLAN))
    await assertRejects(() => fs.stat(`${tmp}/scan.floor-plan.dxf`))
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('only that rejection is run again: every other failure is reported from the one run', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  const failures: Array<[string, { code: number; stderr: string; timeoutReason?: string }]> = [
    ['bad input', { code: 2, stderr: 'floor-plan: too few points (3)' }],
    ['another unknown argument', { code: 2, stderr: 'floor_plan_worker.py: error: unrecognized arguments: --units session' }],
    // argparse's usage names every option the worker has, --out-dxf among them, whatever it is refusing.
    ['a bad value, with a usage that lists --out-dxf', {
      code: 2,
      stderr: 'usage: floor_plan_worker.py [-h] [--out-dxf OUT_DXF]\nfloor_plan_worker.py: error: argument --units: invalid choice',
    }],
    ['a crash that quotes the line', { code: 1, stderr: REJECTS_OUT_DXF.stderr }],
    ['a run its deadline stopped', { ...REJECTS_OUT_DXF, timeoutReason: 'timed out after 10 min' }],
  ]
  try {
    for (const [what, failure] of failures) {
      let runs = 0
      const result = await runFloorPlan({
        sessionDir: session,
        ...outputs(tmp),
        python: RUNNABLE,
        _spawn: () => {
          runs++
          return Promise.resolve(failure)
        },
      })
      assertEquals(result.status, 'error', what)
      assertEquals(runs, 1, what)
    }
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a second run that fails is the run\'s failure, and the plan already there stays as it was', async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  try {
    await fs.writeFile(`${tmp}/scan.floor-plan.dxf`, 'earlier dxf')
    let runs = 0
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: RUNNABLE,
      _spawn: () => {
        runs++
        return Promise.resolve(runs === 1 ? REJECTS_OUT_DXF : { code: 2, stderr: 'floor-plan: cannot read the point cloud: PLY: missing magic' })
      },
    })
    assertEquals(runs, 2)
    assertEquals(result.status, 'error')
    assertEquals(result.exitCode, 2)
    assertStringIncludes(result.manifest.error ?? '', 'cannot read the point cloud')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8'), 'earlier dxf')
    await assertRejects(() => fs.stat(`${tmp}/scan.floor-plan.json`))
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

// ── The real worker ─────────────────────────────────────────────────────────

test('the real worker without numpy exits 3, and the job reads that as a skip', { skip: PYTHON === null }, async () => {
  const { tmp, session } = await makeSession(TINY_PLY)
  // A `numpy` package that refuses to import, ahead of the real one on the path.
  const shadow = `${tmp}/shadow`
  await fs.mkdir(`${shadow}/numpy`, { recursive: true })
  await fs.writeFile(`${shadow}/numpy/__init__.py`, 'raise ImportError("numpy hidden by the floor-plan test")\n')
  try {
    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: PYTHON!.path,
      _spawn: async (bin, args) => {
        const out = await runCommand(bin, { args, env: { PYTHONPATH: shadow }, stdout: 'piped', stderr: 'piped' })
        return { code: out.code, stderr: new TextDecoder().decode(out.stderr) }
      },
    })
    assertEquals(result.status, 'skipped', `worker said: ${result.log}`)
    assertStringIncludes(result.log, 'numpy is not installed')
    assertEquals(result.manifest.remediation, NO_NUMPY_REMEDIATION)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('the real worker draws a captured 4 x 3 room in metres, the right way up and not mirrored, from a tilted 0.3x cloud', { skip: !PYTHON?.numpy }, async () => {
  const { tmp, session } = await makeSession(undefined, undefined, false)
  try {
    const { points } = await writeCapturedRoom(session)
    assert(points >= 49000, `fixture should be ~50k points, got ${points}`)

    const result = await runFloorPlan({
      sessionDir: session,
      ...outputs(tmp),
      python: PYTHON!.path,
      provenance: { sessionId: 'sess-floorplan-test', scanId: 'scan-room' },
      scaleKind: 'metric',
    })
    assertEquals(result.status, 'ok', `worker failed: ${result.manifest.error ?? result.manifest.skippedReason ?? result.log}`)

    const plan = JSON.parse(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'))
    // Four dominant walls (RANSAC may split a wall across gaps, so up to two more).
    assert(plan.wallCount >= 4 && plan.wallCount <= 6, `expected ~4 walls, got ${plan.wallCount}`)
    const truth = ROOM.width * ROOM.depth
    assert(Math.abs(plan.areaM2 - truth) <= truth * 0.1, `areaM2 ${plan.areaM2} not within 10% of ${truth}`)
    assert(Math.abs(plan.ceilingHeightM - ROOM.height) <= 0.1, `ceilingHeightM ${plan.ceilingHeightM}`)
    assert(Math.abs(plan.floorZ) <= 0.05, `the floor is at the AR frame's y = 0, not the ceiling: floorZ ${plan.floorZ}`)
    assertEquals(plan.upAxis, 'y')
    assertEquals(plan.frame, 'scan')
    assertEquals(plan.units, 'm')
    assertEquals(plan.disclaimer, 'derived, not survey-grade; metres, from the capture\'s AR tracking')
    assertEquals(plan.rooms[0]?.method, 'rectilinear', 'a box room closes as a rectangle')
    // Seen from above with x to the right and -z up the page: the room spans x 0..4 and z 0..3, so v runs -3..0.
    // A mirrored plan would put it at v 0..3.
    const polygon = plan.rooms[0].polygon as number[][]
    const us = polygon.map((p) => p[0]!)
    const vs = polygon.map((p) => p[1]!)
    assert(Math.abs(Math.min(...us)) < 0.1 && Math.abs(Math.max(...us) - ROOM.width) < 0.1, `u ${Math.min(...us)}..${Math.max(...us)}`)
    assert(Math.abs(Math.min(...vs) + ROOM.depth) < 0.1 && Math.abs(Math.max(...vs)) < 0.1, `v ${Math.min(...vs)}..${Math.max(...vs)}`)

    // A standalone SVG, with labels in metres, a one-metre scale bar and the disclaimer.
    const svg = await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8')
    assertStringIncludes(svg, '<svg xmlns="http://www.w3.org/2000/svg"')
    assertStringIncludes(svg, '</svg>')
    assert(/<text class="dimension"[^>]*>\d+\.\d\d m<\/text>/.test(svg), 'a dimension label is in metres')
    assertStringIncludes(svg, '>1 m</text>')
    assertStringIncludes(svg, plan.disclaimer)
    assertFalse(/<script|on[a-z]+=/i.test(svg), 'the drawing runs nothing')

    // The DXF beside it: the JSON's walls as LINEs, on the same axes, in metres.
    const dxf = await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8')
    assertEquals(
      dxfWallLines(dxf),
      (plan.walls as Array<{ x1: number; y1: number; x2: number; y2: number }>).map((w) => [w.x1, w.y1, w.x2, w.y2]),
    )
    assertStringIncludes(dxf, '$INSUNITS\n 70\n6\n')
    assertStringIncludes(dxf, plan.disclaimer)

    const manifest = await readManifest(tmp)
    assertEquals(manifest.status, 'ok')
    assertEquals(manifest.wallCount, plan.wallCount)
    assertEquals(manifest.areaM2, plan.areaM2)
    assertEquals(manifest.disclaimer, plan.disclaimer)
    assertEquals(manifest.units, 'm')
    assertEquals(manifest.dxfPath, 'scan.floor-plan.dxf')
    assertEquals((manifest.params as { python: string }).python, PYTHON!.path)

    // Deterministic: a second run over the same cloud writes the same plan.
    const again = await runFloorPlan({
      sessionDir: session,
      outputJsonPath: `${tmp}/again.floor-plan.json`,
      outputSvgPath: `${tmp}/again.floor-plan.svg`,
      python: PYTHON!.path,
      scaleKind: 'metric',
    })
    assertEquals(again.status, 'ok')
    assertEquals(await fs.readFile(`${tmp}/again.floor-plan.json`, 'utf8'), await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'))
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('the real worker draws a 1.2 m hallway walked in a straight line as a hallway, not as one of its walls', { skip: !PYTHON?.numpy }, async () => {
  const { tmp, session } = await makeSession(undefined, undefined, false)
  const hall = { width: 1.2, depth: 6, height: 2.5 }
  try {
    await writeCapturedRoom(session, { room: hall, path: 'line' })
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: PYTHON!.path, scaleKind: 'metric' })
    assertEquals(result.status, 'ok', `worker failed: ${result.manifest.error ?? result.manifest.skippedReason ?? result.log}`)
    const plan = JSON.parse(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'))
    const truth = hall.width * hall.depth
    assertEquals(plan.upAxis, 'y')
    assert(Math.abs(plan.areaM2 - truth) <= truth * 0.1, `areaM2 ${plan.areaM2} not within 10% of ${truth}`)
    assert(Math.abs(plan.ceilingHeightM - hall.height) <= 0.1, `ceilingHeightM ${plan.ceilingHeightM}`)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a capture in an AR session\'s own units gets a plan with no metre symbol in it', { skip: !PYTHON?.numpy }, async () => {
  const { tmp, session } = await makeSession(undefined, undefined, false)
  try {
    await writeCapturedRoom(session)
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: PYTHON!.path, scaleKind: 'arbitrary' })
    assertEquals(result.status, 'ok', `worker failed: ${result.manifest.error ?? result.manifest.skippedReason ?? result.log}`)
    assertEquals(result.manifest.units, 'session')
    assertStringIncludes(result.manifest.disclaimer ?? '', 'not known to be metres')
    const svg = await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8')
    assert(/<text class="dimension"[^>]*>\d+\.\d\d<\/text>/.test(svg), 'a dimension label is a bare number')
    assertFalse(/ m<\/text>/.test(svg), 'no label claims metres')
    assertStringIncludes(svg, '>1 unit</text>')
    const dxf = await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8')
    assertStringIncludes(dxf, '$INSUNITS\n 70\n0\n')
    assertStringIncludes(dxf, 'Drawing units: AR session units, not known to be metres')
    assertFalse(/^\d+\.\d\d m$/m.test(dxf), 'no dimension claims metres')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('the real worker refuses a cloud that is not a PLY with exit 2, which the job reports as an error', { skip: !PYTHON?.numpy }, async () => {
  const { tmp, session } = await makeSession(new TextEncoder().encode('not a ply at all'))
  try {
    const result = await runFloorPlan({ sessionDir: session, ...outputs(tmp), python: PYTHON!.path })
    assertEquals(result.status, 'error')
    assertEquals(result.exitCode, 2)
    assertStringIncludes(result.manifest.error ?? '', 'cannot read the point cloud')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

// ── The job's rules ─────────────────────────────────────────────────────────

test('floor-plan reads a scan, is queued by request, by a reconstruction and by an upload with scene planes, and is deduped per scan', () => {
  assertEquals(WORLD_JOB_RULES['floor-plan'], { needsScan: true, startedBy: ['jobs-api', 'chain', 'upload'], dedupe: 'target', readsSession: true })
  assert(REQUESTABLE_JOB_TYPES.has('floor-plan'))
  assertFalse(REQUEST_ONLY_JOB_TYPES.includes('floor-plan'), 'a reconstruction queues it too')
  assert(jobRequiresScan('floor-plan'), 'the editor asks for a selected scan before it sends one')
})

test('a reconstruction that succeeded queues a floor plan, unless FLOORPLAN_AUTO turned that off', () => {
  assert(floorPlanFollowsReconstruct({ status: 'ok' }, true))
  assertFalse(floorPlanFollowsReconstruct({ status: 'ok' }, false))
  assertFalse(floorPlanFollowsReconstruct({ status: 'skipped' }, true), 'a skipped run wrote no cloud')
  assertFalse(floorPlanFollowsReconstruct({ status: 'error' }, true), 'a degenerate cloud is reported as an error')
})
