/** Owner-only, transient alignment to an existing scan. Never publishes or activates a visual map. */
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { spawnCommand, type SpawnedCommand } from '../subprocess.ts'
import { holdSessionFrames } from '../physag3d/asset_files.ts'
import { evaluate, validMatch, type Match, type Query } from './position.ts'
import { rotationAngleDeg } from '../../src/shared/pose-math.ts'
import { checkMarker } from './marker_check.ts'
import { placeGeorefVersion } from '../../src/world/georef.ts'
import { objectEarthFrame } from '../../src/world/object-earth.ts'
import type { ScanManifest, WorldProject } from '../../src/world/types.ts'
import { composeSim3, sim3FromColumnMajor, sim3ToColumnMajor } from '../register/sim3_chain.ts'

interface Worker {
  scope: string
  sessionId: string
  child: SpawnedCommand
  idle?: NodeJS.Timeout
}
type ReferenceMatch = Match & {
  checks: Match[]
  selectedViews: number
  geometry?: 'registered-depth' | 'triangulated' | 'wide-depth'
}
interface Reply {
  fingerprint: string
  views: number
  reused: boolean
  results: (ReferenceMatch | null)[]
}

let busy = false
let worker: Worker | undefined

/** The server can disable the low-texture recovery path without changing the worker protocol. */
export function sparseDepthEnabled() {
  const value = process.env.SCAN_VPS_SPARSE_DEPTH
  return value === undefined || value === '1'
}

/** The session deletion and retention hook calls this before any source disappears. */
export async function clearRgbdReference(sessionId: string) {
  const current = worker
  if (!current || current.sessionId !== sessionId) return
  worker = undefined
  clearTimeout(current.idle)
  current.child.ref(true)
  current.child.kill('SIGKILL')
  await current.child.status.catch(() => {})
}

async function referenceWorker(python: string, session: string, scan: ScanManifest, world: WorldProject) {
  const sparse = sparseDepthEnabled()
  const scope = JSON.stringify([python, session, scan.sessionId, scan.scanId, world.worldId, world.projectId, sparse])
  if (worker && worker.scope !== scope) await clearRgbdReference(worker.sessionId)
  if (worker) {
    clearTimeout(worker.idle)
    worker.child.ref(true)
    return worker
  }
  const child = await spawnCommand(python, {
    args: [
      fileURLToPath(new URL('../../scripts/vps_rgbd.py', import.meta.url)),
      '--session',
      session,
      '--serve',
      ...(sparse ? ['--sparse-depth'] : []),
    ],
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'null',
    processGroup: true,
    clearEnv: true,
    env: { PATH: process.env.PATH, PYTHONNOUSERSITE: '1', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '2' },
  })
  worker = { scope, sessionId: scan.sessionId!, child }
  void child.status
    .catch(() => {})
    .finally(() => {
      if (worker?.child === child) {
        clearTimeout(worker.idle)
        worker = undefined
      }
    })
  return worker
}

/** One JSON line in flight. Any interruption destroys this pipe before a subsequent request can read it. */
async function exchange(current: Worker, q: Query, signal: AbortSignal): Promise<Reply> {
  const child = current.child
  const writer = child.stdin.getWriter()
  const reader = child.stdout.getReader()
  const stop = () => child.kill('SIGKILL')
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    // No tracking pose, coarse position, token, or user-defined extra field reaches the solver.
    const frames = q.frames.map(({ image, intrinsics: { width, height, fx, fy, cx, cy } }) => ({
      image: { base64: image.base64 },
      intrinsics: { width, height, fx, fy, cx, cy },
    }))
    await writer.write(Buffer.from(JSON.stringify({ frames }) + '\n'))
    let line = ''
    while (true) {
      const chunk = await reader.read()
      if (chunk.done || line.length + chunk.value.length > 65536) throw new Error('RGB-D worker response failed')
      line += Buffer.from(chunk.value).toString('ascii')
      if (line.endsWith('\n')) break
    }
    signal.throwIfAborted()
    const reply = JSON.parse(line) as Reply
    if (
      worker !== current ||
      !/^[a-f0-9]{64}$/.test(reply.fingerprint) ||
      typeof reply.reused !== 'boolean' ||
      !Number.isInteger(reply.views) ||
      reply.views < 2 ||
      reply.views > 32 ||
      !Array.isArray(reply.results) ||
      reply.results.length !== q.frames.length ||
      reply.results.some(
        (m) =>
          m !== null &&
          (!validMatch(m) ||
            !Array.isArray(m.checks) ||
            m.checks.length > reply.views ||
            !m.checks.every(validMatch) ||
            (m.geometry !== undefined && !['registered-depth', 'triangulated', 'wide-depth'].includes(m.geometry)) ||
            (m.geometry === 'triangulated' && (m.selectedViews < 3 || m.reprojectionErrorPx > Math.SQRT2)) ||
            (m.geometry === 'wide-depth' &&
              (!sparseDepthEnabled() || m.selectedViews < 2 || m.reprojectionErrorPx > 2.5)) ||
            !Number.isInteger(m.selectedViews) ||
            m.selectedViews < 1 ||
            m.selectedViews > Math.min(16, reply.views)),
      )
    ) {
      throw new Error('Invalid RGB-D reply')
    }
    child.unref(true)
    current.idle = setTimeout(() => {
      if (worker === current) void clearRgbdReference(current.sessionId)
    }, 60000)
    current.idle.unref()
    return reply
  } finally {
    signal.removeEventListener('abort', stop)
    writer.releaseLock()
    reader.releaseLock()
  }
}

/** Checks from independently solved keyframes cannot rescue a weak pooled solve. */
export function checkRevisit(q: Query, results: (ReferenceMatch | null)[]) {
  const result = evaluate(q.frames, results)
  if (result.reason) return result
  // Pairwise drift can pass twice, yet disagree over the entire three-frame baseline.
  if (q.frames.length === 3) {
    const span = evaluate([q.frames[0]!, q.frames[2]!], [results[0]!, results[2]!])
    if (span.reason) return { reason: 'disagreement' } as const
    result.distanceM = Math.max(result.distanceM, span.distanceM)
    result.angleDeg = Math.max(result.angleDeg, span.angleDeg)
  }
  const support = []
  for (const m of results as ReferenceMatch[]) {
    const strong = m.checks.filter((check) => check.inliers >= 50 && check.reprojectionErrorPx <= 4)
    for (const check of strong) {
      const a = check.position,
        b = m.position
      if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 0.25 || rotationAngleDeg(check.rotation, m.rotation) > 5)
        return { reason: 'ambiguous' } as const
    }
    support.push({
      selectedViews: m.selectedViews,
      corroboratingViews: strong.length,
      geometry: m.geometry ?? 'registered-depth',
    })
  }
  return { ...result, support }
}

export async function locateInScan(
  python: string,
  session: string,
  scan: ScanManifest,
  world: WorldProject,
  q: Query,
  signal: AbortSignal,
) {
  const requestId = q.requestId ?? randomUUID()
  if (busy) return { outcome: 'busy', requestId }
  busy = true
  const release = holdSessionFrames(scan.sessionId!)
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60000)])
    const current = await referenceWorker(python, session, scan, world)
    const { fingerprint, views, results, reused } = await exchange(current, q, deadline)
    const result = checkRevisit(q, results)
    if (result.reason) return { outcome: 'refused', requestId, reason: result.reason }
    const earth = objectEarthFrame(world, scan)
    const placement = sim3FromColumnMajor(scan.localToWorld)
    const trackingToScene =
      earth && placement
        ? sim3ToColumnMajor(composeSim3(placement, sim3FromColumnMajor(result.trackingToReference)!))
        : undefined
    const check = checkMarker(
      q,
      { frame: 'scene', scanId: scan.scanId, georefVersion: placeGeorefVersion(world) },
      trackingToScene,
    )
    if (check.reason) return { outcome: 'refused', requestId, reason: check.reason }
    return {
      outcome: 'accepted',
      requestId,
      scanId: scan.scanId,
      frame: 'scan',
      pose: result.pose,
      trackingToScan: result.trackingToReference,
      ...(earth && trackingToScene ? { earthPosition: earth.atScan(result.pose.position), trackingToScene } : {}),
      provenance: {
        ...(check.agreement ? { markerCheck: check.agreement } : {}),
        engine: result.support.some(m => m.geometry === 'wide-depth') ? 'rgbd-sift-orb-pnp' : 'rgbd-sift-pnp',
        scanToScene: scan.localToWorld,
        fingerprint,
        views,
        referenceReused: reused,
        selection: 'complementary-grid',
        epoch: q.epoch,
        frames: result.quality.map((frame, i) => ({ ...frame, ...result.support[i] })),
        translationDisagreementM: result.distanceM,
        rotationDisagreementDeg: result.angleDeg,
      },
    }
  } catch (error) {
    await clearRgbdReference(scan.sessionId!)
    throw error
  } finally {
    release()
    busy = false
  }
}
