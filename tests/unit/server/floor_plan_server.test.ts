/**
 * The floor-plan job on the real server: the wiring tests/unit/server/floor_plan.test.ts cannot reach.
 *
 *   - POST /worlds/:slug/jobs takes the type, the pump dispatches it, and a job queued with no scan fails by name.
 *   - A scan whose session has no LingBot-Map cloud completes as skipped, with the fix in the job's own words.
 *   - With an interpreter that has numpy (the one the job would use here), a session holding a synthetic captured room
 *     (its cloud in a tilted LingBot frame, its keyframes' AR poses) gets its plan: the job's artifact, the three files
 *     served with their types, both drawings (SVG and DXF) under a policy that runs nothing, the manifest with no server
 *     path in it, and all four taken when the scan is deleted. The scan records no scale kind, so the plan is in session
 *     units.
 *   - The DXF with a stand-in worker, so without numpy: its type and headers, and that deleting one scan, or all of
 *     them, takes it.
 *   - An older copy of the worker as FLOORPLAN_WORKER, from before the DXF (a real Python run, without numpy): the job
 *     completes, and no DXF is named, offered or served.
 *   - The plan's unit, with a stand-in worker, for a scan with no calibration (from its keyframes' `scaleMode` stamps):
 *     in metres when WebXR or the native plugin posed them, and in approximate metres when 8th Wall did in absolute
 *     scale with its estimate in. An 8th Wall one in responsive scale, a calibrated one that recorded no unit, or an
 *     uncalibrated one splat-align has since sized from measured distances, is in session units as before.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'

import { withReplacedCalibration } from '../../../server/calibration_fields.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import type { FloorPlanManifest, WorldJob } from '../../../src/world/types.ts'
import { floorPlanPython, PRE_DXF_WORKER, ROOM, TINY_PLY, writeCapturedRoom } from './floor_plan_fixtures.ts'
import { filesUnder, type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { makeTempDir } from '../../../server/fs_util.ts'

const PYTHON = await floorPlanPython()
const JOB_TIMEOUT_MS = 45_000

const ROOM_SESSION = 'sess-floorplan-room'
const ROOM_BASE = '1700000000000_room'
const BARE_SESSION = 'sess-floorplan-bare'
const BARE_BASE = '1700000000001_bare'
const BED_SESSION = 'sess-floorplan-bed'
const BED_BASE = '1700000000002_bed'

/** The smallest valid GLB: a header and an asset-only JSON chunk. The scan is filed by its session, not its size. */
function glb(): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

/** Files a scan and its session. `meta` is laid into the scan's sidecar beside its `sessionId`. */
async function storeScan(
  scansDir: string,
  sessionsDir: string,
  base: string,
  session: string,
  meta: Record<string, unknown> = {},
): Promise<string> {
  await fs.mkdir(`${sessionsDir}/${session}`, { recursive: true })
  await fs.writeFile(`${sessionsDir}/${session}/session.json`, JSON.stringify({ sessionId: session, glbFilename: `${base}.glb` }))
  await fs.writeFile(`${scansDir}/${base}.glb`, glb())
  await fs.writeFile(`${scansDir}/${base}.json`, JSON.stringify({ sessionId: session, ...meta }))
  return `${sessionsDir}/${session}`
}

async function queue(server: RunningServer, body: Record<string, unknown>): Promise<WorldJob> {
  const reply = await server.post('/worlds/default/jobs', body)
  assertEquals(reply.status, 202, `POST /worlds/default/jobs ${JSON.stringify(body)}\n${server.log()}`)
  const job = reply.json<WorldJob>()
  assertEquals(job.type, body.type)
  return job
}

async function settled(server: RunningServer, jobId: string): Promise<WorldJob> {
  const deadline = Date.now() + JOB_TIMEOUT_MS
  while (Date.now() < deadline) {
    const jobs = (await server.get('/worlds/default/jobs')).json<WorldJob[]>()
    const seen = jobs.find((job) => job.jobId === jobId)
    if (seen && (seen.status === 'completed' || seen.status === 'failed')) return seen
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`job ${jobId} did not settle in ${JOB_TIMEOUT_MS} ms\n${server.log()}`)
}

test('the floor-plan job on the server: queued, run, skipped or drawn, served, and deleted with its scan', async (t) => {
  let root = ''
  const server = await startServer(
    PYTHON ? { LINGBOT_MAP_PYTHON: PYTHON.path } : {},
    async ({ root: r, scansDir, sessionsDir }) => {
      root = r
      const roomSession = await storeScan(scansDir, sessionsDir, ROOM_BASE, ROOM_SESSION)
      await writeCapturedRoom(roomSession)
      await storeScan(scansDir, sessionsDir, BARE_BASE, BARE_SESSION)
      // The same room, its sidecar holding one live detection with a position inside it.
      const bed = { label: 'bed', confidence: 0.8, worldPos: { x: ROOM.width / 2, y: 0.4, z: ROOM.depth / 2 } }
      await writeCapturedRoom(await storeScan(scansDir, sessionsDir, BED_BASE, BED_SESSION, { detections: [bed] }))
    },
  )
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    await t.test('a job queued with no scan fails, and says it needs one', async () => {
      const job = await queue(server, { type: 'floor-plan' })
      const done = await settled(server, job.jobId)
      assertEquals(done.status, 'failed', why('no scan'))
      assertEquals(done.error, 'floor-plan requires a selected scan.')
    })

    await t.test('a scan whose session has no LingBot-Map cloud completes as skipped, with the fix', async () => {
      const job = await queue(server, { type: 'floor-plan', scanId: scanIdFor(`${BARE_BASE}.glb`) })
      const done = await settled(server, job.jobId)
      assertEquals(done.status, 'completed', why('bare scan'))
      assert(done.result?.startsWith('Floor plan skipped: no point cloud'), done.result)
      assertStringIncludes(done.result ?? '', 'lingbot-map-reconstruct')
      assertEquals(done.artifacts?.[0]?.type, 'floor-plan-skip')
      const manifest = await server.get(`/scans/${BARE_BASE}.floor-plan.manifest.json`)
      assertEquals(manifest.status, 200, why('skip manifest'))
      assertEquals(manifest.json<{ status: string }>().status, 'skipped')
      assertEquals((await server.get(`/scans/${BARE_BASE}.floor-plan.svg`)).status, 404, 'a skip writes no drawing')
    })

    await t.test('with numpy, the room is drawn, and its four files are served the way the editor reads them', { skip: !PYTHON?.numpy }, async () => {
      const job = await queue(server, { type: 'floor-plan', scanId: scanIdFor(`${ROOM_BASE}.glb`), payload: { minWallM: 0.5 } })
      const done = await settled(server, job.jobId)
      assertEquals(done.status, 'completed', why(`room: ${done.error ?? done.result}`))
      assertStringIncludes(done.result ?? '', 'fitted to the capture\'s AR poses')
      const artifact = done.artifacts?.find((a) => a.type === 'floor-plan')
      assert(artifact, `no floor-plan artifact: ${JSON.stringify(done.artifacts)}`)
      assertEquals(artifact.url, `/scans/${ROOM_BASE}.floor-plan.json`)
      const metadata = artifact.metadata as { areaM2: number; ceilingHeightM: number; units: string }
      assert(Math.abs(metadata.ceilingHeightM - ROOM.height) <= 0.1)
      assertFalse('missingCoverage' in metadata)
      assert(Math.abs(metadata.areaM2 - ROOM.width * ROOM.depth) <= 1.2, `area ${metadata.areaM2}`)
      assertEquals(metadata.units, 'session', 'a scan that recorded no scale kind is not taken to be in metres')

      const manifest = await server.get(`/scans/${ROOM_BASE}.floor-plan.manifest.json`)
      assertEquals(manifest.status, 200, why('manifest'))
      assertEquals(manifest.headers.get('content-type'), 'application/json')
      const body = manifest.json<{ status: string; params: { python: string; workerPath: string } }>()
      assertEquals(body.status, 'ok')
      assertEquals(body.params.workerPath, 'floor_plan_worker.py', 'the server path is cut to the file name')
      assertFalse(manifest.text.includes(root), 'no server path')
      assertFalse(body.params.python.includes('/'), 'the interpreter is named, not located')

      const plan = await server.get(`/scans/${ROOM_BASE}.floor-plan.json`)
      assertEquals(plan.status, 200, why('plan'))
      assertEquals(plan.headers.get('content-type'), 'application/json')
      assert(plan.json<{ walls: unknown[] }>().walls.length >= 4)

      const svg = await server.get(`/scans/${ROOM_BASE}.floor-plan.svg`)
      assertEquals(svg.status, 200, why('svg'))
      assertEquals(svg.headers.get('content-type'), 'image/svg+xml')
      assertStringIncludes(svg.headers.get('content-security-policy') ?? '', "default-src 'none'")
      assertStringIncludes(svg.headers.get('content-security-policy') ?? '', 'sandbox')
      assertEquals(svg.headers.get('x-content-type-options'), 'nosniff')
      assertStringIncludes(svg.text, '<svg xmlns="http://www.w3.org/2000/svg"')
      // The DXF: its own type, and the drawing's headers.
      assertEquals((artifact.metadata as { dxfUrl: string }).dxfUrl, `/scans/${ROOM_BASE}.floor-plan.dxf`)
      assertEquals((body as { dxfPath?: string }).dxfPath, `${ROOM_BASE}.floor-plan.dxf`)
      const dxf = await server.get(`/scans/${ROOM_BASE}.floor-plan.dxf`)
      assertEquals(dxf.status, 200, why('dxf'))
      assertEquals(dxf.headers.get('content-type'), 'image/vnd.dxf')
      assertEquals(dxf.headers.get('content-security-policy'), svg.headers.get('content-security-policy'))
      assertEquals(dxf.headers.get('x-content-type-options'), 'nosniff')
      assertEquals(dxf.headers.get('cache-control'), svg.headers.get('cache-control'))
      assert(dxf.text.startsWith('  0\nSECTION\n'), dxf.text.slice(0, 80))
      for (const layer of ['WALLS', 'ROOMS', 'DIMENSIONS', 'NOTES']) assertStringIncludes(dxf.text, `\n  8\n${layer}\n`)
      assertStringIncludes(dxf.text, 'AR session units, not known to be metres')
      assertFalse(dxf.text.includes(root), 'no server path')

      // The JSON sidecars are not sandboxed: the policy is the drawings'.
      assertEquals(plan.headers.get('content-security-policy'), null)
    })

    await t.test('the job reads the scan\'s detections for a room name, and says why it has no openings', { skip: !PYTHON?.numpy }, async () => {
      const job = await queue(server, { type: 'floor-plan', scanId: scanIdFor(`${BED_BASE}.glb`) })
      const done = await settled(server, job.jobId)
      assertEquals(done.status, 'completed', why(`bed: ${done.error ?? done.result}`))
      const manifest = (await server.get(`/scans/${BED_BASE}.floor-plan.manifest.json`)).json<FloorPlanManifest>()
      assertEquals(manifest.roomName?.name, 'bedroom', why(JSON.stringify(manifest)))
      assertEquals(manifest.openings, undefined)
      assertStringIncludes(manifest.openingsSkippedReason ?? '', 'no pose-linked detections')
      assertEquals(manifest.estimatesDrawingSkippedReason, undefined)
      assertStringIncludes((await server.get(`/scans/${BED_BASE}.floor-plan.svg`)).text, 'possibly bedroom (estimate')
    })

    await t.test('the artifact route turns away other suffixes and a path out of the scans dir', async () => {
      assert((await server.get(`/scans/${ROOM_BASE}.floor-plan.exe`)).status >= 400)
      assert((await server.get(`/scans/${ROOM_BASE}.floor-plan.svg/../../main.ts`)).status >= 400)
      assert((await server.get(`/scans/..%2F${ROOM_BASE}.floor-plan.svg`)).status >= 400)
    })

    await t.test('deleting a scan takes its floor-plan files', async () => {
      const deleted = await server.request('DELETE', `/scans/${BARE_BASE}.glb`)
      assertEquals(deleted.status, 200, why('DELETE bare'))
      let left = await filesUnder(server.scansDir)
      assertFalse(left.some((name) => name.startsWith(`${BARE_BASE}.floor-plan`)), `left: ${left}`)
      if (PYTHON?.numpy) {
        assertEquals((await server.request('DELETE', `/scans/${ROOM_BASE}.glb`)).status, 200, why('DELETE room'))
        left = await filesUnder(server.scansDir)
        assertFalse(left.some((name) => name.startsWith(`${ROOM_BASE}.floor-plan`)), `left: ${left}`)
      }
    })
  } finally {
    await server.stop()
  }
})

/**
 * Stands in for LINGBOT_MAP_PYTHON, as the stand-in in wp-runners-signal-pump.test.ts does. Run as LingBot-Map's worker
 * it leaves a prepared reconstruction in the session (a captured room: its cloud and its cameras, which match the
 * session's AR keyframes, so the run's quality verdict and the floor plan's fit both pass); run as the floor-plan worker
 * it writes a small plan where it is told to. Anything else is refused.
 */
function interpreterStub(fixtureDir: string): string {
  return `#!/bin/sh
case "$1" in
  *lingbot_map_worker.py)
    while [ $# -gt 0 ]; do
      if [ "$1" = "--session-dir" ]; then dir="$2"; fi
      shift
    done
    cp "${fixtureDir}/lingbot-map.point-cloud.ply" "${fixtureDir}/lingbot-map.poses.json" "$dir/"
    printf '{"schemaVersion":1,"tool":"lingbot-map","status":"ok","frameCount":2}' > "$dir/lingbot-map.manifest.json"
    ;;
  *floor_plan_worker.py)
    while [ $# -gt 0 ]; do
      case "$1" in
        --out-json) json="$2" ;;
        --out-svg) svg="$2" ;;
        --out-dxf) dxf="$2" ;;
      esac
      shift
    done
    printf '{"areaM2":12,"ceilingHeightM":2.5,"walls":[{},{},{},{}],"rooms":[{}],"disclaimer":"stand-in"}' > "$json"
    printf '<svg xmlns="http://www.w3.org/2000/svg"></svg>' > "$svg"
    printf '  0\\nEOF\\n' > "$dxf"
    ;;
  *) exit 64 ;;
esac
`
}

test('a LingBot-Map run that succeeds queues a floor plan on the same interpreter, and FLOORPLAN_AUTO=0 stops that', { skip: process.platform === 'win32' }, async (t) => {
  const tools = await makeTempDir({ prefix: 'floor-plan-chain-' })
  try {
    // The reconstruction the stand-in leaves (cloud and poses), and the keyframes the session holds (AR poses).
    await writeCapturedRoom(tools)
    const keyframes = await fs.readFile(`${tools}/keyframes.jsonl`, 'utf8')
    const stub = `${tools}/python`
    await fs.writeFile(stub, interpreterStub(tools))
    await fs.chmod(stub, 0o755)

    for (const auto of ['1', '0']) {
      await t.test(`FLOORPLAN_AUTO=${auto}`, async () => {
        const server = await startServer({ LINGBOT_MAP_PYTHON: stub, FLOORPLAN_AUTO: auto }, async ({ scansDir, sessionsDir }) => {
          const session = await storeScan(scansDir, sessionsDir, ROOM_BASE, ROOM_SESSION)
          await fs.writeFile(`${session}/keyframes.jsonl`, keyframes)
        })
        const why = (what: string) => `${what}\n${server.log()}`
        try {
          const reconstruct = await queue(server, { type: 'lingbot-map-reconstruct', scanId: scanIdFor(`${ROOM_BASE}.glb`) })
          const done = await settled(server, reconstruct.jobId)
          assertEquals(done.status, 'completed', why(`reconstruct: ${done.error ?? done.result}`))
          // The chain is written in the same commit as that completion, so it is in the list now or never.
          const chained = (await server.get('/worlds/default/jobs')).json<WorldJob[]>().filter((job) => job.type === 'floor-plan')
          if (auto === '0') {
            assertEquals(chained.length, 0, 'FLOORPLAN_AUTO=0 queues no floor plan')
            return
          }
          assertEquals(chained.length, 1, why('one floor plan follows the reconstruction'))
          const job = chained[0]!
          assertEquals(job.scanId, scanIdFor(`${ROOM_BASE}.glb`))
          assertEquals(job.payload?.['source'], 'auto-chain')
          assertEquals(job.payload?.['reconstructJobId'], reconstruct.jobId)
          const plan = await settled(server, job.jobId)
          assertEquals(plan.status, 'completed', why(`floor plan: ${plan.error ?? plan.result}`))
          assert(plan.artifacts?.some((a) => a.type === 'floor-plan'), 'it ran on the same interpreter and drew a plan')
          const manifest = (await server.get(`/scans/${ROOM_BASE}.floor-plan.manifest.json`)).json<{ status: string; disclaimer?: string }>()
          assertEquals(manifest.status, 'ok')
          assertEquals(manifest.disclaimer, 'stand-in', 'the plan is the one the stand-in wrote')
        } finally {
          await server.stop()
        }
      })
    }
  } finally {
    await fs.rm(tools, { recursive: true })
  }
})

/** The flat keys the scanner writes for a scan it never calibrated (src/export/gltf.ts). */
const UNCALIBRATED_SIDECAR = {
  calibrationMethod: null,
  calibrationStatus: 'uncalibrated',
  scaleMode: null,
  scaleKind: null,
  calibration: null,
}

/** A two-point calibration from before units were recorded: a tier, and no unit anywhere in the sidecar. */
const CALIBRATED_NO_UNIT_SIDECAR = {
  calibrationMethod: 'two-point-ground',
  calibrationStatus: 'provisional',
  calibration: {
    method: 'two-point-ground',
    status: 'provisional',
    sessionToProject: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    calibratedAt: '2026-11-24T00:00:00.000Z',
  },
}

/**
 * An uncalibrated scan's sidecar after splat-align sized it from measured distances: the job replaced the record with a
 * known-distance one and left the flat summary saying none (withReplacedCalibration), so the manifest shows no tier.
 */
const SIZED_BY_SPLAT_ALIGN_SIDECAR = withReplacedCalibration(UNCALIBRATED_SIDECAR, {
  method: 'known-distance',
  sessionToProject: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1],
  calibratedAt: '2026-11-24T00:00:00.000Z',
  status: 'provisional',
  separationM: 3,
  residualM: 0,
  toleranceM: 0.05,
  gravityAligned: false,
})

/** A scan whose AR runtime tracked one patch of floor, 1.8 m on a side, and no wall: with a LingBot-Map cloud, and without. */
const PATCH_WITH_CLOUD = '1700000000016_patch_cloud'
const PATCH_ONLY = '1700000000017_patch_only'
const FLOOR_PATCH_SIDECAR = {
  sceneGraph: {
    version: 1,
    source: 'arcore',
    planes: [{
      id: 'patch',
      semanticLabel: 'floor',
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      outline: [[0, 0, 0], [1.8, 0, 0], [1.8, 0, 1.8], [0, 0, 1.8]],
    }],
  },
}

test('the floor-plan job draws an uncalibrated scan in its runtime\'s unit, and a responsive 8th Wall or calibrated one as before', { skip: process.platform === 'win32' }, async (t) => {
  const tools = await makeTempDir({ prefix: 'floor-plan-units-' })
  // Each scan's session holds a captured room whose keyframes carry `frames` as their scaleMode stamp.
  const scans = [
    { base: '1700000000010_webxr', session: 'sess-floorplan-webxr', meta: UNCALIBRATED_SIDECAR, frames: 'webxr-metric', units: 'm' },
    { base: '1700000000011_native', session: 'sess-floorplan-native', meta: UNCALIBRATED_SIDECAR, frames: 'native-metric', units: 'm' },
    { base: '1700000000012_eighthwall', session: 'sess-floorplan-eighthwall', meta: UNCALIBRATED_SIDECAR, frames: 'responsive-unconfigured', units: 'session' },
    { base: '1700000000015_absolute', session: 'sess-floorplan-absolute', meta: UNCALIBRATED_SIDECAR, frames: 'absolute-ready', units: 'm-estimated' },
    { base: '1700000000013_calibrated', session: 'sess-floorplan-calibrated', meta: CALIBRATED_NO_UNIT_SIDECAR, frames: 'webxr-metric', units: 'session' },
    { base: '1700000000014_sized', session: 'sess-floorplan-sized', meta: SIZED_BY_SPLAT_ALIGN_SIDECAR, frames: 'webxr-metric', units: 'session' },
  ]
  try {
    const stub = `${tools}/python`
    await fs.writeFile(stub, interpreterStub(tools))
    await fs.chmod(stub, 0o755)
    const server = await startServer({ LINGBOT_MAP_PYTHON: stub, FLOORPLAN_AUTO: '0' }, async ({ scansDir, sessionsDir }) => {
      for (const scan of scans) {
        const session = await storeScan(scansDir, sessionsDir, scan.base, scan.session, scan.meta)
        await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, TINY_PLY)
        await writeCapturedRoom(session, { write: { cloud: false }, scaleMode: scan.frames })
      }
      await storeScan(scansDir, sessionsDir, PATCH_ONLY, 'sess-floorplan-patch-only', FLOOR_PATCH_SIDECAR)
      const patch = await storeScan(scansDir, sessionsDir, PATCH_WITH_CLOUD, 'sess-floorplan-patch-cloud', FLOOR_PATCH_SIDECAR)
      await fs.writeFile(`${patch}/lingbot-map.point-cloud.ply`, TINY_PLY)
      await writeCapturedRoom(patch, { write: { cloud: false } })
    })
    const why = (what: string) => `${what}\n${server.log()}`
    try {
      await t.test('a floor plane with no wall gives way to the cloud, and is drawn when there is none', async () => {
        for (const [base, tool, says] of [
          [PATCH_WITH_CLOUD, 'floor-plan-worker', 'from the LingBot-Map point cloud'],
          [PATCH_ONLY, 'scene-planes', 'only the part of the floor it tracked, with no walls'],
        ] as const) {
          const job = await queue(server, { type: 'floor-plan', scanId: scanIdFor(`${base}.glb`) })
          const done = await settled(server, job.jobId)
          assertEquals(done.status, 'completed', why(`${base}: ${done.error ?? done.result}`))
          assertStringIncludes(done.result ?? '', says)
          assertEquals((await server.get(`/scans/${base}.floor-plan.manifest.json`)).json<FloorPlanManifest>().tool, tool)
        }
      })
      for (const scan of scans) {
        await t.test(`${scan.base}: keyframes stamped ${scan.frames} → ${scan.units}`, async () => {
          const job = await queue(server, { type: 'floor-plan', scanId: scanIdFor(`${scan.base}.glb`) })
          const done = await settled(server, job.jobId)
          assertEquals(done.status, 'completed', why(`${scan.base}: ${done.error ?? done.result}`))
          const artifact = done.artifacts?.find((a) => a.type === 'floor-plan')
          assert(artifact, why(`no floor-plan artifact: ${JSON.stringify(done.artifacts)}`))
          assertEquals((artifact.metadata as { units: string }).units, scan.units, 'the job artifact')
          const manifest = await server.get(`/scans/${scan.base}.floor-plan.manifest.json`)
          assertEquals(manifest.status, 200, why('manifest'))
          const body = manifest.json<{ status: string; units: string; disclaimer?: string }>()
          assertEquals(body.status, 'ok')
          assertEquals(body.units, scan.units, 'the manifest the editor reads')
          assertEquals(body.disclaimer, 'stand-in', 'the plan is the one the stand-in wrote')
        })
      }
    } finally {
      await server.stop()
    }
  } finally {
    await fs.rm(tools, { recursive: true })
  }
})

test('a plan\'s DXF is served as a drawing and goes with its scan, when one is deleted and when all are', { skip: process.platform === 'win32' }, async () => {
  const tools = await makeTempDir({ prefix: 'floor-plan-dxf-' })
  const scans = [
    { base: '1700000000020_one', session: 'sess-floorplan-dxf-one' },
    { base: '1700000000021_two', session: 'sess-floorplan-dxf-two' },
  ]
  try {
    const stub = `${tools}/python`
    await fs.writeFile(stub, interpreterStub(tools))
    await fs.chmod(stub, 0o755)
    const server = await startServer({ LINGBOT_MAP_PYTHON: stub, FLOORPLAN_AUTO: '0' }, async ({ scansDir, sessionsDir }) => {
      for (const scan of scans) {
        const session = await storeScan(scansDir, sessionsDir, scan.base, scan.session)
        await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, TINY_PLY)
        await writeCapturedRoom(session, { write: { cloud: false } })
      }
    })
    const why = (what: string) => `${what}\n${server.log()}`
    const planFiles = async (base: string) =>
      (await filesUnder(server.scansDir)).filter((name) => name.startsWith(`${base}.floor-plan`)).sort()
    try {
      for (const scan of scans) {
        const job = await queue(server, { type: 'floor-plan', scanId: scanIdFor(`${scan.base}.glb`) })
        const done = await settled(server, job.jobId)
        assertEquals(done.status, 'completed', why(done.error ?? done.result ?? scan.base))
        assertEquals(await planFiles(scan.base), [
          `${scan.base}.floor-plan.dxf`,
          `${scan.base}.floor-plan.json`,
          `${scan.base}.floor-plan.manifest.json`,
          `${scan.base}.floor-plan.svg`,
        ])
      }
      const [one, two] = scans as [typeof scans[number], typeof scans[number]]

      const dxf = await server.get(`/scans/${one.base}.floor-plan.dxf`)
      assertEquals(dxf.status, 200, why('dxf'))
      assertEquals(dxf.headers.get('content-type'), 'image/vnd.dxf')
      assertEquals(dxf.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      assertEquals(dxf.headers.get('x-content-type-options'), 'nosniff')
      assertEquals(dxf.headers.get('cache-control'), 'private, max-age=300')
      assertEquals(dxf.text, '  0\nEOF\n', 'served byte for byte')
      assert((await server.get(`/scans/..%2F${one.base}.floor-plan.dxf`)).status >= 400)
      assertEquals((await server.get('/scans/1700000000099_none.floor-plan.dxf')).status, 404)

      assertEquals((await server.request('DELETE', `/scans/${one.base}.glb`)).status, 200, why('DELETE one'))
      assertEquals(await planFiles(one.base), [])
      assertEquals((await planFiles(two.base)).length, 4, 'the other scan keeps its plan')

      assertEquals((await server.request('DELETE', '/scans?confirm=delete-all')).status, 200, why('DELETE all'))
      assertEquals(await planFiles(two.base), [])
    } finally {
      await server.stop()
    }
  } finally {
    await fs.rm(tools, { recursive: true })
  }
})

test('a FLOORPLAN_WORKER from before the DXF completes the job, with no DXF named, offered or served', { skip: process.platform === 'win32' || PYTHON === null }, async () => {
  const tools = await makeTempDir({ prefix: 'floor-plan-older-' })
  const base = '1700000000030_older'
  try {
    const worker = `${tools}/floor_plan_worker.py`
    await fs.writeFile(worker, PRE_DXF_WORKER)
    const env = { LINGBOT_MAP_PYTHON: PYTHON!.path, FLOORPLAN_WORKER: worker, FLOORPLAN_AUTO: '0' }
    const server = await startServer(env, async ({ scansDir, sessionsDir }) => {
      const session = await storeScan(scansDir, sessionsDir, base, 'sess-floorplan-older')
      await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, TINY_PLY)
      await writeCapturedRoom(session, { write: { cloud: false } })
    })
    const why = (what: string) => `${what}\n${server.log()}`
    try {
      const job = await queue(server, { type: 'floor-plan', scanId: scanIdFor(`${base}.glb`) })
      const done = await settled(server, job.jobId)
      assertEquals(done.status, 'completed', why(done.error ?? done.result ?? base))
      const artifact = done.artifacts?.find((a) => a.type === 'floor-plan')
      assert(artifact, why(`no floor-plan artifact: ${JSON.stringify(done.artifacts)}`))
      assertEquals((artifact.metadata as { dxfUrl: string | null }).dxfUrl, null)

      const manifest = await server.get(`/scans/${base}.floor-plan.manifest.json`)
      const body = manifest.json<{ status: string; svgPath?: string; dxfPath?: string; dxfSkippedReason?: string }>()
      assertEquals(body.status, 'ok')
      assertEquals(body.svgPath, `${base}.floor-plan.svg`)
      assertEquals(body.dxfPath, undefined)
      assertStringIncludes(body.dxfSkippedReason ?? '', 'floor_plan_worker.py does not accept --out-dxf')
      assertFalse(manifest.text.includes(tools), 'no server path')
      assertEquals((await server.get(`/scans/${base}.floor-plan.svg`)).status, 200, why('svg'))
      assertEquals((await server.get(`/scans/${base}.floor-plan.dxf`)).status, 404, why('dxf'))
    } finally {
      await server.stop()
    }
  } finally {
    await fs.rm(tools, { recursive: true })
  }
})
