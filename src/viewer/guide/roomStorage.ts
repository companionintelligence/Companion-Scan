import type { Plan, Point } from './guideChannel.ts'
import { validGuideMarks, type GuideARRoom } from '../guide-ar-room.ts'
import { floorAt, meshQuality, readMesh, type Mesh } from './reconstruction-geometry.ts'

export type VisitKey = 'a' | 'b'
export type Room = { mesh: Mesh | null; marks: GuideARRoom['marks'] | null; position: Point | null }
export type RoomState = { scope: string; version: number; room: Room | null }
export type RoomRequest =
  | { action: 'room-read'; record: VisitKey }
  | { action: 'room-save'; record: VisitKey; version: number; room: Room | null }
export type RoomAPI = (request: RoomRequest) => Promise<RoomState>

function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid room response')
}
function keys(data: unknown, fields: string): asserts data is Record<string, unknown> {
  ensure(data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).sort().join(' ') === fields)
}
export const validPoint = (p: unknown): p is Point =>
  Array.isArray(p) &&
  p.length === 2 &&
  Object.keys(p).length === 2 &&
  [p[0], p[1]].every((n) => Number.isFinite(n) && Math.abs(n) <= 100)

export function readRoom(data: unknown): RoomState {
  keys(data, 'room scope version')
  const { version, scope, room } = data
  ensure(typeof version === 'number' && Number.isInteger(version) && version >= 0 && version <= 2147483647)
  ensure(
    typeof scope === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scope),
  )
  if (room === null) return { scope, version, room }
  keys(room, 'marks mesh position')
  const { marks, position } = room
  const mesh = room.mesh === null ? null : readMesh(room.mesh)
  if (mesh) {
    const quality = meshQuality(mesh)
    ensure(quality.floorM2 >= 1 && quality.heightM >= 1.5 && quality.verticalM2 >= 0.75)
  }
  ensure(
    marks === null
      ? mesh && position === null
      : Array.isArray(marks) &&
          marks.length === 3 &&
          Object.keys(marks).length === 3 &&
          [marks[0], marks[1], marks[2]].every(validPoint) &&
          validGuideMarks(marks),
  )
  ensure(position === null || validPoint(position))
  const checked = { marks: marks as Room['marks'], position, mesh }
  if (mesh) ensure(validFrame(checked, undefined))
  return { scope, version, room: checked }
}

// Use the actual outline, including concavities. A point on its boundary is a valid floor mark.
export function insideFloor(mesh: Mesh | null, plan: Plan | undefined, p: Point) {
  if (!validPoint(p)) return false
  const [x, z] = p
  if (mesh) return floorAt(mesh, x, z)
  return !!plan?.outlines.some((poly) => {
    let inside = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [a, b] = poly[j],
        [c, d] = poly[i]
      const u = c - a,
        v = d - b,
        len2 = u * u + v * v
      const t = len2 ? Math.min(1, Math.max(0, ((x - a) * u + (z - b) * v) / len2)) : 0
      if (Math.hypot(a + t * u - x, b + t * v - z) < 0.001) return true
      if (b > z !== d > z && x < a + ((z - b) * u) / v) inside = !inside
    }
    return inside
  })
}
export function validFrame(room: Room, plan: Plan | undefined) {
  return (
    (!room.marks || room.marks.every((p) => insideFloor(room.mesh, plan, p))) &&
    (!room.position || insideFloor(room.mesh, plan, room.position))
  )
}
function equalRoom(a: Room | null, b: Room | null) {
  if (!a || !b) return a === b
  return (
    JSON.stringify(a.position) === JSON.stringify(b.position) &&
    JSON.stringify(a.marks) === JSON.stringify(b.marks) &&
    a.mesh?.origin === b.mesh?.origin &&
    a.mesh?.source === b.mesh?.source &&
    JSON.stringify(a.mesh?.indices) === JSON.stringify(b.mesh?.indices) &&
    JSON.stringify(a.mesh?.xyz) === JSON.stringify(b.mesh?.xyz)
  )
}

/** One independent revision per visit. A missing response is resolved by reading, never replaying a write. */
export function roomStorage(api: RoomAPI, record: VisitKey, current: () => boolean) {
  let state: RoomState | undefined
  let busy = false,
    stale = false
  function compatible(s: RoomState) {
    return (
      !state ||
      (s.scope === state.scope &&
        (s.version > state.version || (s.version === state.version && equalRoom(s.room, state.room))))
    )
  }
  async function read() {
    if (!current() || busy) return false
    busy = true
    try {
      const next = await api({ action: 'room-read', record })
      if (!current() || !compatible(next)) throw Error()
      state = next
      stale = false
      return true
    } catch {
      stale = true
      return false
    } finally {
      busy = false
    }
  }
  async function save(next: Room | null) {
    if (busy || stale || !state || !current()) return false
    const old = state
    busy = true
    try {
      const matches = (s: RoomState) =>
        s.scope === old.scope && s.version === old.version + 1 && equalRoom(next, s.room)
      const receipt = await api({ action: 'room-save', record, version: old.version, room: next }).catch(
        () => undefined,
      )
      if (!current()) return false
      const confirmed = receipt && matches(receipt) ? receipt : await api({ action: 'room-read', record })
      if (!current() || !matches(confirmed)) throw Error()
      state = confirmed
      return true
    } catch {
      stale = true
      return false
    } finally {
      busy = false
    }
  }
  return { read, save, state: () => (stale ? undefined : state), busy: () => busy, stale: () => stale }
}
