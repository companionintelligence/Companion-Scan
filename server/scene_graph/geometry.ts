import type { SceneGraphNode, SceneRelationKind } from '../../src/world/scene-graph.ts'

export function relationCategory(kind: SceneRelationKind) {
  if (kind === 'part-of') return 'part' as const
  return kind === 'controls' || kind === 'opens' || kind === 'powers' || kind === 'connected-to'
    ? ('functional' as const)
    : ('spatial' as const)
}

/** Never infer support, containment or function from proximity. Grid layouts cannot compare different scans. */
export function distanceM(a: SceneGraphNode, b: SceneGraphNode) {
  const x = a.observations[0],
    y = b.observations[0]
  if (!x || !y || a.stale || b.stale || !x.metric || !y.metric || (x.scanId !== y.scanId && (!x.placed || !y.placed)))
    return null
  const distance = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z)
  return Number.isFinite(distance) ? distance : null
}
