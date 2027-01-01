import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { SceneGraph } from '../src/world/scene-graph.ts'
import type { WorldProject } from '../src/world/types.ts'
import type { QuestFrameTags } from '../src/shared/quest-frame-tags.ts'

interface Evidence {
  scanId: string
  simulated: boolean
  capturedAt: string | null
  frames: QuestFrameTags[]
}

// Publication crosses a trust boundary. Build an allow-list, never serialize WorldProject,
// a photo, an annotation, a link to a private server or the operator's unpublished drafts.
export function spaceSnapshot(
  world: WorldProject,
  graph: SceneGraph,
  evidence: Evidence[],
  tags: Record<string, unknown>[] = [],
) {
  const labels = new Map(tags.map((t) => [JSON.stringify([t['scanId'], t['objectId']]), t['label']]))
  return {
    name: world.name,
    simulated: evidence.some((s) => s.simulated),
    frame: createHash('sha256')
      .update(JSON.stringify([world.worldId, world.localFrame, world.georefVersion ?? 0]))
      .digest('hex'),
    version: graph.version,
    objects: graph.nodes.flatMap((n) => {
      if (!n.thingId || n.stale || n.temporal || n.reviewRequired) return []
      const current = n.observations.filter((o) => !o.stale)
      if (!current.length) return []
      const p = n.earthPosition
      return [
        {
          id: n.thingId,
          label: n.label,
          frameVersion: n.frameVersion,
          position: current.every((o) => o.metric && o.placed) ? [n.position.x, n.position.y, n.position.z] : null,
          geo: p
            ? {
                lon: p.lng,
                lat: p.lat,
                height: p.height?.datum === 'ellipsoid' ? p.height.heightM : null,
                accuracyM: p.placementAccuracyM,
                approximate: p.approximate,
              }
            : null,
          observations: current.map((o) => ({
            scanId: o.scanId,
            objectId: o.objectId,
            capturedAt: o.capturedAt,
            confidence: o.confidence,
            source: o.source,
            observedLabel: labels.get(JSON.stringify([o.scanId, o.objectId])),
            ...(o.sourceView ? { frameHash: o.sourceView.imageSha256, box: o.sourceView.bboxPx } : {}),
          })),
        },
      ]
    }),
    sightings: evidence.flatMap((s) =>
      s.frames.flatMap((f) =>
        f.detections.map((d, detection) => ({
          scanId: s.scanId,
          frame: f.index,
          detection,
          label: d.label,
          confidence: d.confidence,
          boxNormalized: d.bbox,
          detector: 'NanoDet',
          capturedAt: s.capturedAt,
        })),
      ),
    ),
  }
}

const note = z.string().trim().max(140).regex(/^[^<>\p{Cc}\u202a-\u202e\u2066-\u2069]*$/u)
const approval = z.strictObject({
  thingId: z.string().min(1),
  scanId: z.string().min(1),
  objectId: z.string().min(1),
  alias: note,
  room: note,
  spatial: z.boolean(),
})

/** Pick one reviewed observation under the same lock and version check as a full publication.
 * Never copy raw detector labels, adjacent evidence, photo references or group coordinates. */
export function observationSnapshot(world: WorldProject, graph: SceneGraph, evidence: Evidence[], input: unknown) {
  const checked = approval.safeParse(input)
  if (!checked.success) return null
  const { thingId, scanId, objectId, alias, room, spatial } = checked.data
  const candidates = graph.nodes.filter(n => n.thingId === thingId)
  const n = candidates[0]
  if (candidates.length !== 1 || !n || n.stale || n.temporal || n.reviewRequired) return null
  const matches = n.observations.filter(o => o.scanId === scanId && o.objectId === objectId)
  const o = matches[0]
  const source = evidence.find(s => s.scanId === scanId)
  if (!source || matches.length !== 1 || !o || o.stale) return null
  const located = spatial && o.metric && o.placed
  const p = located && n.observations.length === 1 ? n.earthPosition : null
  const objects = [{
    id: thingId, label: n.label,
    position: located ? [o.position.x, o.position.y, o.position.z] : null,
    geo: p ? {
      lon:p.lng, lat:p.lat, height:p.height?.datum === 'ellipsoid' ? p.height.heightM : null,
      accuracyM:p.placementAccuracyM, approximate:p.approximate,
    } : null,
    observations: [{
      scanId, objectId, capturedAt:o.capturedAt, confidence:o.confidence, source:o.source,
      ...(alias ? { observedLabel:alias } : {}),
      ...(room ? { room } : {}),
    }],
  }]
  return {
    name: n.label,
    simulated: source.simulated,
    frame: located ? createHash('sha256').update(JSON.stringify([world.worldId, world.localFrame, world.georefVersion ?? 0])).digest('hex') : 'none',
    version: createHash('sha256').update(JSON.stringify(objects)).digest('hex'),
    objects,
    sightings: [],
  }
}

// Fresh source per approved payload. Identical retries are idempotent in Memory.
// An edit creates a separate private Place and cannot change an existing grant.
export function observationSource(ref: NonNullable<WorldProject['memorySpace']>, snapshot: Publication) {
  return {
    source: createHash('sha256').update(JSON.stringify(['observation',ref.source,snapshot])).digest('hex'),
    revision: 0,
  }
}

type Publication = ReturnType<typeof spaceSnapshot> | NonNullable<ReturnType<typeof observationSnapshot>>

export async function publishSpace(
  cfg: { baseUrl: string; token: string },
  ref: NonNullable<WorldProject['memorySpace']>,
  snapshot: Publication,
) {
  const response = await fetch(cfg.baseUrl + '/spaces/publish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.token },
    body: JSON.stringify({ source: ref.source, expected: ref.revision, snapshot }),
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
  })
  // A Memory without the route (2026.12.22, the one the store installs, has none) answers 404: that one needs updating.
  if (!response.ok) return response.status === 409 ? 'conflict' : response.status === 404 ? 'unsupported' : 'rejected'
  const data = (await response.json()) as { id: string; revision: number }
  if (
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(data.id) ||
    (ref.id && data.id !== ref.id) ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < Math.max(1, ref.revision)
  )
    return 'rejected'
  return { id: data.id, revision: data.revision }
}
