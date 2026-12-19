import { createHash } from 'node:crypto'
import type { SceneGraphState } from '../../src/world/scene-graph.ts'
import type { Thing, ThingObservation } from '../../src/world/types.ts'
import { thingFromSightings } from '../thing_match.ts'

type Matches = { things: readonly Thing[]; observations: readonly ThingObservation[] }
const key = (scan: string, target: string) => JSON.stringify([scan, target])
const detachedId = (s: ThingObservation) =>
  'thing-split-' + createHash('sha256').update(key(s.scanId, s.targetId)).digest('hex').slice(0, 24)

/** Apply reviewed identities to a single coordinate frame on read. Do not write
 * these groups into the matcher, which would make undo and rematching lossy. */
export function reviewedThings(state: SceneGraphState | undefined, matched: Matches): Matches {
  if (!state || (!state.bindings.length && !state.separated?.length)) return matched
  const decisions = new Map<string, string | null>()
  const reviewed = new Set(state.bindings.map(b => b.thingId))
  function decide(scan: string, object: string, id: string) {
    const k = key(scan, object.startsWith(scan + ':') ? object : scan + ':' + object + ':lod')
    decisions.set(k, decisions.has(k) ? null : id)
  }
  for (const b of state.bindings) decide(b.scanId, b.objectId, b.thingId)
  for (const b of state.separated ?? []) decide(b.scanId, b.objectId, '')
  // Two records claiming one target cannot inherit a reviewed identity.
  const seen = new Set<string>()
  for (const o of matched.observations) {
    const k = key(o.scanId, o.targetId)
    if (seen.has(k)) decisions.set(k, null)
    seen.add(k)
  }
  const originals = new Map(matched.things.map(t => [t.thingId, t]))
  // Where the grouping already agrees, keep the stored ID and any Thing
  // edits tied to it. A scene ID may predate the matcher and use a different ID.
  const groups = new Map<string, ThingObservation[]>()
  const changed = new Set<string>()
  const destinations = new Map<string, string | null>()
  const sources = new Map<string, string | null>()
  const assign = (map: Map<string, string | null>, from: string, to: string) => {
    map.set(from, map.has(from) && map.get(from) !== to ? null : to)
  }
  const bucket = matched.observations.map(o => {
    if (!originals.has(o.thingId)) return o.thingId
    const decision = decisions.get(key(o.scanId, o.targetId))
    // Never let another proximity match inherit a confirmed anchor.
    const id = decision || (decision === '' || reviewed.has(o.thingId) ? detachedId(o) : o.thingId)
    assign(destinations, o.thingId, id)
    assign(sources, id, o.thingId)
    return id
  })
  const observations = matched.observations.map((o, index) => {
    const target = bucket[index]!
    const unchanged = !originals.has(target) && !reviewed.has(o.thingId) &&
      destinations.get(o.thingId) === target && sources.get(target) === o.thingId
    const id = unchanged ? o.thingId : target
    const row = id === o.thingId ? o : { ...o, thingId: id }
    if (row !== o) {
      changed.add(o.thingId)
      changed.add(id)
    }
    const group = groups.get(id) ?? []
    group.push(row)
    groups.set(id, group)
    return row
  })
  if (!changed.size) return matched
  const things = matched.things.filter(t => !changed.has(t.thingId))
  for (const id of changed) {
    const group = groups.get(id) ?? []
    const old = originals.get(id)
    const first = group[0]
    if (!first) {
      if (old?.origin === 'user') things.push(thingFromSightings(old, [], old.updatedAt))
      continue
    }
    // A detached observation carries its own evidence only. In particular,
    // never clone another object's inferred dimensions or person-entered facts.
    const base = old ?? {
      thingId: id, worldId: matched.things[0]!.worldId, projectId: first.projectId, areaId: first.areaId,
      representativeTargetId: first.targetId, canonicalLabel: first.canonicalLabel,
      position: first.worldPos, firstSeenScanId: first.scanId, lastSeenScanId: first.scanId,
      observationIds: [], origin: first.origin, createdAt: first.observedAt ?? '', updatedAt: first.observedAt ?? '',
    }
    things.push(thingFromSightings(base, group, base.updatedAt))
  }
  return { things, observations }
}
