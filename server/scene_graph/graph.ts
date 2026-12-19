/** Rebuild from edited scan tag centres. Keep geometry out of the operator decision log. */
import { createHash } from 'node:crypto'
import { isObjectId } from '../../src/shared/object-id.ts'
import { isInPlaceFrame } from '../../src/world/frame-generations.ts'
import { transformPoint } from '../../src/world/geo.ts'
import { isMatrix16 } from '../../src/world/mat4.ts'
import { scaleKindOfScan } from '../../src/world/scale-mode.ts'
import { isHandPlaced } from '../../src/world/scan-hand-placement.ts'
import { checkPlacementMatrix } from '../../src/world/scan-placement.ts'
import type { WorldProject, ScanManifest, Vec3 } from '../../src/world/types.ts'
import type {
  SceneBinding,
  SceneGraph,
  SceneGraphNode,
  SceneGraphQuery,
  SceneGraphState,
  SceneObservation,
  SceneRelation,
} from '../../src/world/scene-graph.ts'
import { distanceM, relationCategory } from './geometry.ts'

export { editSceneGraph, pruneSceneGraph, SceneGraphError } from './edits.ts'
export type SceneTag = Record<string, unknown>

const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
const key = (scanId: string, objectId: string) => JSON.stringify([scanId, objectId])
const text = (x: unknown, max = 120) =>
  typeof x === 'string' && x.trim() && x.length <= max && !/[<>\u0000-\u001f\u007f]/.test(x) ? x.trim() : null

export function resolveSceneBinding(
  state: SceneGraphState | undefined,
  scanId: string,
  objectId: string,
): SceneBinding | undefined {
  return state?.bindings.find((b) => b.scanId === scanId && b.objectId === objectId)
}

function point(input: unknown): Vec3 | null {
  if (!input || typeof input !== 'object') return null
  const { x, y, z } = input as Vec3
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null
}

function scanFrame(world: WorldProject, scan: ScanManifest) {
  const manual = isHandPlaced(world.editPatches ?? [], scan)
  const misplaced =
    scan.calibrationOutsidePlaceFrame ||
    (scan.calibrationFrameId &&
      world.georeference?.anchorRef &&
      scan.calibrationFrameId !== world.georeference.anchorRef)
  const stale = !!(
    scan.placementStale ||
    !checkPlacementMatrix(scan.localToWorld).ok ||
    (!manual && (misplaced || scan.geoOutlier))
  )
  const metric = scaleKindOfScan(scan) !== 'arbitrary'
  const placed = !!(
    metric &&
    !stale &&
    (manual ||
      scan.placementSource === 'place-frame' ||
      scan.placementSource === 'georeference' ||
      (!scan.placementSource && isInPlaceFrame(scan)))
  )
  return { stale, metric, placed }
}

interface Tagged {
  observation: SceneObservation
  binding?: SceneBinding
  label: string
  temporal: boolean
  frameVersion: string
  observationVersion: string
  thingId: string | null
}

/** Only server-known observation links count. A client GLB can contain arbitrary extras, including a made-up thingId. */
export function buildSceneGraph(
  world: WorldProject,
  nodes: readonly SceneTag[],
  state: SceneGraphState | undefined = world.sceneGraph,
): SceneGraph {
  const revision = state?.revision ?? 0
  const separated = new Set(state?.separated?.map((b) => key(b.scanId, b.objectId)))
  const byTag = new Map(state?.bindings.map((b) => [key(b.scanId, b.objectId), b]))
  const reviewedIds = new Set(state?.bindings.map((b) => b.thingId))
  const things = new Map(world.things.map((t) => [t.thingId, t]))
  const matches = new Map(world.thingObservations.map((o) => [key(o.scanId, o.targetId), o.thingId]))
  const frames = new Map(world.scans.map((s) => [s.scanId, { scan: s, ...scanFrame(world, s) }]))
  const groups = new Map<string, Tagged[]>()
  const worldFrame = digest(
    world.worldId,
    world.projectId,
    world.georefVersion ?? 0,
    world.georeference?.anchorRef,
    world.georeference?.origin,
    world.georeference?.bearingDeg,
    world.localFrame,
    world.originGeoPose,
  )
  // Duplicate tag identities are ambiguous. Neither copy may inherit a confirmed binding.
  const counts = new Map<string, number>()
  for (const { scanId, objectId } of nodes) {
    if (typeof scanId !== 'string' || !isObjectId(objectId)) continue
    const k = key(scanId, objectId)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  for (const raw of nodes) {
    const { scanId, objectId } = raw
    const row = typeof scanId === 'string' ? frames.get(scanId) : undefined
    const label = text(raw.label)
    if (
      !row ||
      typeof scanId !== 'string' ||
      !isObjectId(objectId) ||
      !label ||
      (raw.placement === 'fallback' && !raw.movedByHand)
    )
      continue
    const { scan, stale, metric, placed } = row
    const local = point(raw.scanPosition)
    const position =
      point(raw.placePosition) ??
      (local && isMatrix16(scan.localToWorld) ? point(transformPoint(scan.localToWorld, local)) : null)
    const tag = key(scanId, objectId)
    if (!position || counts.get(tag) !== 1) continue
    const targetId = objectId.startsWith(scanId + ':') ? objectId : scanId + ':' + objectId + ':lod'
    const temporal = raw.temporalScope === 'sighting'
    const binding = temporal ? undefined : byTag.get(tag)
    const match = !separated.has(tag) && matches.get(key(scanId, targetId))
    const thing = match && !temporal ? things.get(match) : undefined
    // A matcher rerun must not silently move a reviewed anchor onto a new, unreviewed detection.
    const matched =
      thing && !reviewedIds.has(thing.thingId) && thing.changeKind !== 'ambiguous' && thing.changeKind !== 'removed'
    const thingId = binding?.thingId ?? (matched ? thing.thingId : null)
    const id = thingId ?? 'thing-sg-' + digest(world.worldId, scanId, objectId)
    const observation: SceneObservation = {
      scanId,
      objectId,
      targetId,
      position,
      capturedAt: scan.capturedAt ?? null,
      confidence:
        typeof raw.confidence === 'number' && raw.confidence >= 0 && raw.confidence <= 1 ? raw.confidence : null,
      source: text(raw.derivedBy, 64) ?? 'scan',
      stale,
      metric,
      placed,
    }
    const frameVersion = digest(worldFrame, scan.calibrationFrameId, scan.placementSource)
    const observationVersion = digest(
      frameVersion,
      scan.localToWorld,
      observation,
      local,
      isMatrix16(raw.localTransform) ? raw.localTransform : null,
    )
    const group = groups.get(id) ?? []
    group.push({ observation, binding, label, temporal, frameVersion, observationVersion, thingId })
    groups.set(id, group)
  }

  const result = new Map<string, SceneGraphNode>()
  for (const [id, group] of groups) {
    // The newest sighting wins. Never average positions of an object that may have moved.
    group.sort(
      (a, b) =>
        (b.observation.capturedAt ?? '').localeCompare(a.observation.capturedAt ?? '') ||
        (b.binding?.revision ?? 0) - (a.binding?.revision ?? 0) ||
        a.observation.scanId.localeCompare(b.observation.scanId) ||
        a.observation.objectId.localeCompare(b.observation.objectId),
    )
    const current = group[0]!
    const reviewed = group.find((t) => t.binding)?.binding
    // The original anchor must keep its ID and history. Removing that observation
    // would recreate the same ID and silently put it back into this group.
    if (group.length > 1 && !current.observation.stale && !current.temporal) {
      for (const { observation: o } of group) {
        if (!o.stale && 'thing-sg-' + digest(world.worldId, o.scanId, o.objectId) !== id)
          o.canSplit = true
      }
    }
    const thing = current.thingId ? things.get(current.thingId) : undefined
    const reviewRequired = !reviewed && (!thing || thing.origin !== 'user')
    result.set(id, {
      id,
      thingId: current.thingId,
      label: reviewed?.label ?? current.label,
      position: current.observation.position,
      reviewRequired,
      temporal: current.temporal,
      stale: current.observation.stale,
      observations: group.map((t) => t.observation),
      // Evidence is attached to this sighting, including in a single-scan export.
      observationVersion: current.observationVersion,
      frameVersion: current.frameVersion,
      state: {},
      history: [],
    })
  }

  for (const event of state?.events ?? []) {
    const node = result.get(event.nodeId)
    if (!node) continue
    const stale = node.stale || node.reviewRequired || event.observationVersion !== node.observationVersion
    node.history.push({ ...event, stale })
    if (!stale) node.state[event.key] = event.value
  }
  const relations: SceneRelation[] = []
  for (const edge of state?.relations ?? []) {
    const a = result.get(edge.from),
      b = result.get(edge.to)
    if (!a || !b) continue
    const stale =
      a.stale ||
      b.stale ||
      a.reviewRequired ||
      b.reviewRequired ||
      edge.fromVersion !== a.observationVersion ||
      edge.toVersion !== b.observationVersion
    relations.push({
      ...edge,
      stale,
      category: relationCategory(edge.relation),
      distanceM: stale ? null : distanceM(a, b),
    })
  }
  const annotations = (state?.annotations ?? []).flatMap((annotation) => {
    const node = result.get(annotation.nodeId)
    if (!node) return []
    const { x, y, z } = node.position,
      d = annotation.offset
    const stale =
      node.stale ||
      node.reviewRequired ||
      !node.observations[0]!.metric ||
      annotation.frameVersion !== node.frameVersion
    return [{ ...annotation, stale, position: { x: x + d.x, y: y + d.y, z: z + d.z } }]
  })
  const list = [...result.values()].sort((a, b) => a.id.localeCompare(b.id))
  const version = digest(
    worldFrame,
    revision,
    list.map((n) => [n.id, n.label, n.reviewRequired, groups.get(n.id)!.map((t) => t.observationVersion)]),
  )
  return { version, revision, frame: 'scene', nodes: list, relations, annotations, total: list.length }
}

/** Direct node lookups also return incoming and outgoing edges, without expanding the rest of the scene. */
export function querySceneGraph(graph: SceneGraph, query: SceneGraphQuery = {}): SceneGraph {
  const { id, label, scanId, relation, limit } = query
  const relations = graph.relations.filter((r) => !relation || (r.relation === relation && !r.stale))
  const related = new Set(relations.flatMap((r) => [r.from, r.to]))
  const filtered = graph.nodes.filter(
    (n) =>
      (!id || n.id === id) &&
      (!label || n.label.toLowerCase().includes(label.toLowerCase())) &&
      (!scanId || n.observations.some((o) => o.scanId === scanId)) &&
      (!relation || related.has(n.id)),
  )
  const nodes = limit === undefined ? filtered : filtered.slice(0, Math.max(0, Math.floor(limit)))
  const ids = new Set(nodes.map((n) => n.id))
  return {
    ...graph,
    nodes,
    total: filtered.length,
    relations: relations.filter((r) => ids.has(r.from) || ids.has(r.to)),
    annotations: graph.annotations.filter((a) => ids.has(a.nodeId)),
  }
}

export function sceneNeighbors(graph: SceneGraph, id: string, limit = 8) {
  const focus = graph.nodes.find((n) => n.id === id)
  if (!focus || focus.stale || focus.temporal) return []
  return graph.nodes
    .flatMap((other) => {
      if (other.id === id || other.stale || other.temporal) return []
      const distance = distanceM(focus, other)
      return distance === null
        ? []
        : [
            {
              id: other.id,
              label: other.label,
              distanceM: distance,
              basis: 'centre-distance' as const,
              reviewRequired: other.reviewRequired,
            },
          ]
    })
    .sort((a, b) => a.distanceM - b.distanceM || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, Math.floor(limit)))
}
