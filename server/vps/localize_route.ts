/** Transient camera observations. A scanner credential only opens an active map of its own Place. */
import { checkMarker } from './marker_check.ts'
import { randomUUID } from 'node:crypto'
import type { Hono } from 'hono'
import type { Project, WorldProject } from '../../src/world/types.ts'
import { answeringRevision, isVpsRevisionId, placeVpsMapsVersion } from '../../src/world/vps-maps.ts'
import { activeMemberForToken } from '../world/world_access.ts'
import { agentMcpTokens } from '../agent_mcp/mcp_server.ts'
import { readTextCapped } from '../wp-a-body.ts'
import { HitLimiter } from '../wp-a-client-logs.ts'
import { scansNear } from '../gis/place_index.ts'
import { sim3FromColumnMajor } from '../register/sim3_chain.ts'
import { fetchWorkerHealth, vpsWorkerConfig, workerPinProblem } from './vps_worker.ts'
import {
  cameraEarth,
  covariance,
  evaluate,
  oscpRequest,
  queryProblem,
  workerMatch,
  type Query,
  type WorkerAnswer,
  type Match,
} from './position.ts'

interface Deps {
  listWorlds: () => Promise<WorldProject[]>
  projectWorldSlug: (projectId: string) => string
  loadProjects: () => Promise<Project[]>
  maxBytes: number
}

function access(worlds: WorldProject[], tokens: string[], slug: Deps['projectWorldSlug']) {
  return worlds.flatMap((world) => {
    if (!world.projectId || world.shareSlug !== slug(world.projectId) || !Array.isArray(world.members)) return []
    const member = tokens.map((t) => activeMemberForToken(world, t)).find((m) => m?.role === 'scanner')
    return member ? [{ world, projectId: world.projectId, key: world.worldId + '/' + member.memberId }] : []
  })
}

function candidates(request: Query, opened: ReturnType<typeof access>, projects: Project[]) {
  const keys = new Set(opened.map((row) => row.projectId))
  const coarse = request.coarse
  const ids = request.projectId
    ? [request.projectId]
    : (request.placeHint ??
      (coarse
        ? scansNear(
            opened.flatMap(({ projectId, world }) =>
              world.scans.map((s) => ({ scanId: s.scanId, geoPose: s.geoPose, projectId })),
            ),
            { ...coarse, altitudeM: null, bearing: null },
            25,
          ).map((hit) => hit.scan.projectId)
        : []))
  return [...new Set(ids)]
    .flatMap((id) => {
      if (!keys.has(id)) return []
      const place = projects.find((p) => p.projectId === id)
      if (!place) return []
      const revision = answeringRevision(place)
      if (!revision?.fit || revision.projectId !== id || !isVpsRevisionId(revision.revisionId)) return []
      const fit = sim3FromColumnMajor(revision.fit.mapToPlace)
      return fit ? [{ place, revision, fit, version: placeVpsMapsVersion(place) }] : []
    })
    .slice(0, 3)
}

export function registerLocalizeRoute(app: Hono, deps: Deps) {
  const limit = new HitLimiter(30, 60000)
  const config = vpsWorkerConfig()
  app.post('/api/vps/localize', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const started = Date.now()
    const tokens = agentMcpTokens(null, c.req.header('Authorization'))
    if (!tokens.length || tokens.length > 32) return c.json({ error: 'A scanner key is required.' }, 401)
    const opened = access(await deps.listWorlds(), tokens, deps.projectWorldSlug)
    if (!opened.length) return c.json({ error: 'This key opens no Place on this server.' }, 401)
    if (opened.some((row) => !limit.allow(row.key, started))) {
      c.header('Retry-After', '60')
      return c.json({ error: 'Wait before sending more images.' }, 429)
    }
    const raw = await readTextCapped(c.req.raw, deps.maxBytes)
    if (raw === null) return c.json({ error: 'Query too large.' }, 413)
    let q: Query
    try {
      q = JSON.parse(raw)
    } catch {
      return c.json({ error: 'Invalid JSON.' }, 400)
    }
    const problem = queryProblem(q)
    if (problem) return c.json({ error: problem, errors: [problem] }, 400)
    if (!config.ok)
      return c.json(
        { error: 'No localization worker.', code: 'vps-worker-unconfigured', remediation: config.remediation },
        503,
      )
    const requestId = q.requestId ?? randomUUID()
    const maps = candidates(q, opened, await deps.loadProjects())
    const refuse = (reason: string) => c.json({ outcome: 'refused', reason, requestId, candidates: maps.length })
    if (!maps.length) return refuse('no-candidate')
    const answers = []
    try {
      const health = await fetchWorkerHealth(config, { timeoutMs: 3000, signal: c.req.raw.signal })
      if (
        health.status !== 'ok' ||
        health.health.stub ||
        !health.health.localizer.ready ||
        workerPinProblem(health.health)
      )
        return c.json({ error: 'The pinned OpenVPS worker is not ready.', requestId }, 502)
      for (const m of maps) {
        const results: (Match | null)[] = []
        for (const f of q.frames) {
          const response = await fetch(config.url + '/maps/' + m.revision.revisionId + '/localize', {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.any([AbortSignal.timeout(3000), c.req.raw.signal]),
            headers: { Accept: 'application/vnd.oscp+json;version=2.0', 'Content-Type': 'application/json' },
            body: JSON.stringify(oscpRequest(f, randomUUID())),
          })
          if (response.status === 404) {
            await response.body?.cancel()
            results.push(null)
            continue
          }
          if (!response.ok) {
            await response.body?.cancel()
            throw new Error('Worker unavailable')
          }
          results.push(workerMatch((await response.json()) as WorkerAnswer, m.fit, m.revision.revisionId))
        }
        answers.push({
          ...m,
          result: evaluate(q.frames, results),
          peak: Math.max(...results.map((r) => r?.inliers ?? 0)),
        })
      }
    } catch {
      return c.json({ error: 'Localization worker failed.', requestId }, 502)
    }
    const best = answers.sort((a, b) => (b.result.score ?? 0) - (a.result.score ?? 0))[0]!
    const result = best.result
    if (result.reason)
      return refuse(
        answers.some((a) => a.result.reason === 'disagreement')
          ? 'disagreement'
          : answers.some((a) => a.result.reason === 'weak-match')
            ? 'weak-match'
            : 'no-match',
      )
    if (answers.slice(1).some((other) => other.peak >= 0.8 * result.score)) return refuse('ambiguous')
    const { projectId, frameId, revisionId, build } = best.revision
    // An owner can retire a map, replace a frame or withdraw a scanner link during inference.
    const checked = access(await deps.listWorlds(), tokens, deps.projectWorldSlug)
    const current = candidates({ ...q, projectId }, checked, await deps.loadProjects())[0]
    if (
      !current ||
      current.version !== best.version ||
      current.revision.revisionId !== revisionId ||
      current.revision.frameId !== frameId
    )
      return refuse('stale-revision')
    const check = checkMarker(q, { frame: 'place', projectId, frameId, revisionId }, result.trackingToReference)
    if (check.reason) return refuse(check.reason)
    const pose = {
      projectId,
      frameId,
      via: 'map',
      pose: result.pose,
      trackingToPlace: result.trackingToReference,
      covariance: covariance(best.revision, result.distanceM, result.angleDeg),
      ...cameraEarth(current.place, result.pose),
    }
    return c.json({
      outcome: 'accepted',
      requestId,
      poses: [pose],
      provenance: {
        ...(check.agreement ? { markerCheck: check.agreement } : {}),
        requestId,
        projectId,
        frameId,
        revisionId,
        epoch: q.epoch,
        cameraTimestampMs: q.frames.at(-1)!.timestampMs,
        build: { upstream: build.upstream, features: build.features, matcher: build.matcher },
        frames: result.quality,
        candidates: maps.length,
        latencyMs: Date.now() - started,
      },
    })
  })
}
