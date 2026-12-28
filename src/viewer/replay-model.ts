/** Reviewed visit metadata only. The editor retains its meshes, pictures and access keys. */
export type Point = [number, number, number]
export interface Reading {
  objectId: string
  label: string
  positionM: Point | null
  accuracyM: number | null
  confirmed: boolean
  evidenceId: string | null
  earth: { lat: number; lng: number; accuracyM: number | null; approximate: boolean } | null
}
export interface Visit {
  visitId: string
  revision: number
  placeId: string
  placeName: string
  roomId: string
  roomName: string
  observedAt: string
  aligned: boolean
  frameId: string | null
  objects: Reading[]
}
export interface Pair {
  schema: 'companion.visits.v1'
  visits: [Visit, Visit]
}
export type View = 'both' | 'before' | 'after'
export const metres = (n: number) => n.toFixed(2) + ' m'

/** Same conservative rule as Memory's compareSpatialVisits. The two dots never imply a trajectory. */
export function replayRows(pair: Pair) {
  const [a, b] = pair.visits
  if (pair.schema !== 'companion.visits.v1' || pair.visits.length !== 2 || a.visitId === b.visitId ||
    !a.aligned || !b.aligned || !a.frameId || a.frameId !== b.frameId || a.roomId !== b.roomId ||
    a.placeId !== b.placeId || !(Date.parse(a.observedAt) < Date.parse(b.observedAt))) return []
  const index = (v: Visit) => new Map(v.objects.map(o => [o.objectId, o]))
  const left = index(a), right = index(b)
  if (left.size !== a.objects.length || right.size !== b.objects.length || left.size > 200 || right.size > 200) return []
  const ids = [...new Set([...left.keys(), ...right.keys()])]
  const valid = (p: Reading) => p.positionM?.length === 3 && p.positionM.every(n => Number.isFinite(n) && Math.abs(n) <= 1e6)
  if (![...a.objects, ...b.objects].every(valid)) return []
  return ids.map(id => {
    const before = left.get(id), after = right.get(id)
    const label = (after ?? before)!.label
    const x = before?.positionM, y = after?.positionM
    const distance = x && y && before?.confirmed && after?.confirmed &&
      before.accuracyM !== null && after.accuracyM !== null &&
      [before.accuracyM, after.accuracyM].every(n => Number.isFinite(n) && n >= 0)
      ? Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) : null
    const moved = distance !== null && distance >= 0.15 && distance > before!.accuracyM! + after!.accuracyM!
    const status = !before ? 'only_after' : !after ? 'only_before' : distance === null ? 'unverified'
      : moved ? 'moved' : 'within_error'
    const summary = !before ? 'Later sighting only' : !after ? 'Earlier sighting only' : distance === null
      ? 'Accuracy or match unknown' : moved ? metres(distance) + ' apart' : 'Within measurement threshold'
    const answer = !before || !after
      ? 'I saw the ' + label + ' only in the ' + (before ? 'earlier' : 'later') + ' visit. The other scan may have missed it.'
      : distance === null ? 'I couldn’t verify a change in the ' + label + '’s position.'
        : moved ? 'The two recorded positions of the ' + label + ' are ' + metres(distance) +
          ' apart. I can’t tell when it moved or where it is now.'
          : 'The ' + label + ' showed no change beyond the measurement threshold.'
    return { id, label, before, after, distance, moved, status, summary, answer }
  }).sort((x, y) => Number(y.moved) - Number(x.moved) || x.label.localeCompare(y.label))
}
export type Row = ReturnType<typeof replayRows>[number]
