/** Bridge between resolved GLB nodes and the live graph. Never read a graph from uploaded extras. */
import type { Document, Node } from '@gltf-transform/core'
import { transformPoint } from '../../src/world/geo.ts'
import { objectEarthFrame } from '../../src/world/object-earth.ts'
import type { WorldProject, Vec3 } from '../../src/world/types.ts'
import type { SceneGraph, SceneGraphNode } from '../../src/world/scene-graph.ts'
import { maskSource, type ScanTags } from '../scan_tags.ts'
import { meshInputs } from '../object_mesh.ts'
import { buildSceneGraph, type SceneTag } from './graph.ts'

function visibleTags(doc: Document, world: WorldProject, visit: (node: Node, tag: SceneTag) => void) {
  const scans = new Map(world.scans.map((s) => [s.scanId, s]))
  for (const root of doc.getRoot().getDefaultScene()?.listChildren() ?? []) {
    const scan = scans.get(String(root.getExtras().scanId))
    if (!scan) continue
    root.traverse((node) => {
      const e = node.getExtras()
      if (e.scanId !== scan.scanId || typeof e.objectId !== 'string' || typeof e.label !== 'string' || !e.scanPosition)
        return
      const placePosition = transformPoint(scan.localToWorld, e.scanPosition as Vec3)
      visit(node, {
        scanId: scan.scanId,
        objectId: e.objectId,
        targetId: e.targetId,
        thingId: e.thingId,
        label: e.label,
        localTransform: node.getMatrix(),
        scanPosition: e.scanPosition,
        placePosition,
        confidence: e.confidence,
        reviewRequired: e.reviewRequired,
        placement: e.placement,
        movedByHand: e.movedByHand,
        reviewedByUser: e.reviewedByUser,
        temporalScope: e.temporalScope,
        derivedBy: e.derivedBy,
        addedByHand: e.addedByHand,
      })
    })
  }
}

export function collectSceneTags(doc: Document, world: WorldProject, evidence?: ScanTags): SceneTag[] {
  const tags: SceneTag[] = []
  const views = new Map(evidence && meshInputs(evidence).map(input => [input.objectId, input]))
  visibleTags(doc, world, (node, tag) => {
    const id = maskSource(node)
    const input = id && views.get(id)
    if (input) {
      const { view } = input
      tag.sourceView = {
        file: view.file, imageSha256: view.imageSha256, bboxPx: view.bboxPx,
        support: { views: input.views, samples: view.depthSamples, coverage: view.depthCoverage,
          maskSha256: view.maskSha256, index: view.index, source: input.source },
      }
    }
    tags.push(tag)
  })
  return tags
}

export function projectSceneGraph(world: WorldProject, tags: SceneTag[], locate = false): SceneGraph {
  const graph = buildSceneGraph(world, tags, world.sceneGraph)
  if (!locate) return graph
  // These come only from the server's accepted mask evidence. An uploaded GLB cannot supply a photo.
  const views = new Map(
    tags.filter((t) => t.sourceView).map((t) => [JSON.stringify([t.scanId, t.objectId]), t.sourceView]),
  )
  const frames = new Map(world.scans.map((s) => [s.scanId, objectEarthFrame(world, s)]))
  for (const node of graph.nodes) {
    for (const observation of node.observations) {
      const view = views.get(JSON.stringify([observation.scanId, observation.objectId]))
      if (view) observation.sourceView = view as typeof observation.sourceView
    }
    if (node.stale || !node.observations.length) continue
    const positions = node.observations.map((o) => frames.get(o.scanId)?.atScene(node.position))
    const first = positions[0]
    if (!first || positions.some((p) => !p)) continue
    const accuracies = positions.map((p) => p?.placementAccuracyM)
    node.earthPosition = {
      ...first,
      approximate: positions.some((p) => p?.approximate),
      placementAccuracyM: accuracies.every((n): n is number => typeof n === 'number') ? Math.max(...accuracies) : null,
    }
  }
  return graph
}

/** Minimum data for Compass. No candidate guesses, raw evidence, notes, session IDs, or keyframes. */
export function compassFeatures(graph: SceneGraph) {
  return {
    type: 'FeatureCollection',
    version: graph.version,
    features: graph.nodes.flatMap((n) => {
      const p = n.earthPosition
      if (!p || !n.thingId || n.temporal || n.stale || n.reviewRequired) return []
      const coordinates = [p.lng, p.lat]
      if (p.height?.datum === 'ellipsoid') coordinates.push(p.height.heightM)
      return [
        {
          type: 'Feature',
          id: n.thingId,
          geometry: { type: 'Point', coordinates },
          properties: {
            name: n.label,
            thingId: n.thingId,
            approximate: p.approximate,
            accuracyM: p.placementAccuracyM,
            overlays: graph.annotations
              .filter((a) => !a.stale && a.nodeId === n.id)
              .map((a) => ({ kind: a.kind, title: a.title })),
          },
        },
      ]
    }),
  }
}

export function attachSceneGraph(doc: Document, world: WorldProject) {
  const scene = doc.getRoot().getDefaultScene()
  if (!scene) return
  const graph = projectSceneGraph(world, collectSceneTags(doc, world))
  const byObservation = new Map<string, SceneGraphNode>()
  const key = (scan: unknown, id: unknown) => JSON.stringify([scan, id])
  for (const n of graph.nodes) for (const o of n.observations) byObservation.set(key(o.scanId, o.objectId), n)
  visibleTags(doc, world, (node, tag) => {
    const n = byObservation.get(key(tag.scanId, tag.objectId))
    if (!n) return
    const e = node.getExtras()
    node.setExtras({
      ...e,
      sceneNodeId: n.id,
      sceneState: n.state,
      ...(n.thingId ? { thingId: n.thingId } : {}),
      ...(!n.reviewRequired ? { label: n.label, reviewRequired: false, reviewedByUser: true } : {}),
    })
  })
  // Only include the subgraph present in this file. Offsets always follow scene axes, even in a scan GLB.
  const relations = graph.relations.map(({ id, from, to, relation, category, distanceM, stale, observedAt }) => ({
    id,
    from,
    to,
    relation,
    category,
    distanceM,
    stale,
    observedAt,
  }))
  const annotations = graph.annotations.map(({ id, nodeId, title, kind, offset, stale }) => ({
    id,
    nodeId,
    title,
    kind,
    offset,
    stale,
  }))
  scene.setExtras({
    ...scene.getExtras(),
    sceneGraph: { revision: graph.revision, version: graph.version, offsetFrame: 'scene', relations, annotations },
  })
}
