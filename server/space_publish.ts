import { createHash } from 'node:crypto'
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

export async function publishSpace(
  cfg: { baseUrl: string; token: string },
  ref: NonNullable<WorldProject['memorySpace']>,
  snapshot: ReturnType<typeof spaceSnapshot>,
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
