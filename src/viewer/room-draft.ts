/** A local massing study. The footprint and storey height are observations.
 * The upright walls, closed openings and flat caps are hypotheses. */
import { ShapeUtils, Vector2 } from 'three'
import type { FitPoint, FitSurface } from '../shared/surface-fit.ts'

export interface RoomDraft {
  outline: Vector2[] // counterclockwise in XZ
  bottom: number
  top: number
}

const layoutError = 'Choose one flat floor with a simple, closed outline and one level ceiling.'
const invalid = 'This would cross a wall or collapse a corner. Try a smaller offset.'

function height(surface: FitSurface) {
  const levels = surface.triangles.flat().map(p => p[1])
  const low = Math.min(...levels), high = Math.max(...levels)
  // A level cap may move by at most one millimetre from any recorded vertex.
  if (!Number.isFinite(low + high) || (high - low) / 2 > .001) throw Error(layoutError)
  return (low + high) / 2
}

/** Cancel shared interior edges. An exact match is deliberate. Snapping nearby
 * corners can silently seal a hole or connect two neighbouring rooms. */
function boundary(floor: FitSurface) {
  if (!floor.triangles.length || floor.triangles.length > 1024) throw Error(layoutError)
  const points: Vector2[] = []
  const keys = new Map<string, number>()
  const vertex = ([x,,z]: FitPoint) => {
    const key = x + ',' + z
    if (!keys.has(key)) {
      keys.set(key, points.length)
      points.push(new Vector2(x, z))
    }
    return keys.get(key)!
  }
  const edges = new Map<string, [number, number] | null>()
  let area = 0
  for (const t of floor.triangles) {
    const ids = t.map(vertex)
    const size = ShapeUtils.area(ids.map(i => points[i]!))
    if (!(Math.abs(size) > 1e-9)) throw Error(layoutError)
    area += Math.abs(size)
    if (size < 0) ids.reverse()
    for (const [j, a] of ids.entries()) {
      const b = ids[(j + 1) % 3]!
      const key = Math.min(a,b) + '/' + Math.max(a,b)
      const prior = edges.get(key)
      if (prior === null || prior?.[0] === a) throw Error(layoutError)
      edges.set(key, prior ? null : [a,b])
    }
  }
  const next = new Map<number, number>()
  for (const pair of edges.values()) if (pair) {
    if (next.has(pair[0])) throw Error(layoutError)
    next.set(...pair)
  }
  if (next.size < 3 || next.size > 128) throw Error(layoutError)
  // Stable numbering independent of triangle order.
  const start = [...next.keys()].sort((a,b)=>points[a]!.x - points[b]!.x || points[a]!.y - points[b]!.y)[0]!
  let current = start
  const loop: Vector2[] = []
  do {
    const to = next.get(current)
    if (to === undefined) throw Error(layoutError)
    loop.push(points[current]!)
    next.delete(current)
    current = to
  } while (current !== start)
  if (next.size || Math.abs(ShapeUtils.area(loop) - area) > 1e-6) throw Error(layoutError)
  return loop
}

function intersects(a: Vector2, b: Vector2, c: Vector2, d: Vector2) {
  const separates = (x: Vector2, y: Vector2, p: Vector2, q: Vector2) => {
    const v = y.clone().sub(x)
    const l = v.cross(p.clone().sub(x)), r = v.cross(q.clone().sub(x))
    return Math.min(l,r) > 1e-9 || Math.max(l,r) < -1e-9
  }
  for (const k of ['x','y'] as const) {
    if (Math.max(a[k], b[k]) < Math.min(c[k], d[k]) - 1e-9 ||
      Math.max(c[k], d[k]) < Math.min(a[k], b[k]) - 1e-9) return false
  }
  return !separates(a,b,c,d) && !separates(c,d,a,b)
}

function validate({ outline, bottom, top }: RoomDraft) {
  const n = outline.length
  if (!(top - bottom >= .1 && ShapeUtils.area(outline) > .01)) throw Error(invalid)
  for (let i = 0; i < n; i++) {
    const a = outline[i]!, b = outline[(i+1)%n]!
    if (!(a.distanceTo(b) > .005) || !(a.length() <= 10000)) throw Error(invalid)
    const prev = outline[(i+n-1)%n]!
    if (prev.clone().sub(a).normalize().dot(b.clone().sub(a).normalize()) > 1-1e-9) throw Error(invalid)
    for (let j = i+2; j < n; j++) {
      if (i === 0 && j === n-1) continue
      if (intersects(a, b, outline[j]!, outline[(j+1)%n]!)) throw Error(invalid)
    }
  }
}

export function roomDraft(planes: FitSurface[]): RoomDraft {
  const floors = planes.filter(s => s.label === 'floor')
  const ceilings = planes.filter(s => s.label === 'ceiling')
  if (floors.length !== 1 || ceilings.length !== 1) throw Error(layoutError)
  const room = { outline: boundary(floors[0]!), bottom: height(floors[0]!), top: height(ceilings[0]!) }
  validate(room)
  return room
}

/** Positive means outward. Intersect the shifted infinite line with both
 * neighbours. Keep the old directions and reject non-local or inverted joints. */
export function moveRoom(original: RoomDraft, index:number, mm:number): RoomDraft {
  const { outline: base } = original
  const n = base.length
  if (!Number.isInteger(index) || index < 0 || index > n+1) throw Error('Choose a room surface.')
  if (!Number.isInteger(mm) || Math.abs(mm) > 1000) throw Error('Use whole millimetres from −1000 to 1000.')
  const outline = base.map(p=>p.clone())
  const room = {...original, outline}
  const offset = mm/1000
  if (index === n) room.bottom -= offset
  else if (index === n+1) room.top += offset
  else if (mm) {
    const end = (index + 1) % n
    const edge = base[end]!.clone().sub(base[index]!).normalize()
    const normal = new Vector2(edge.y,-edge.x)
    function move(i:number, neighbour:number) {
      const along = base[neighbour]!.clone().sub(base[i]!).normalize()
      const cosine = normal.dot(along)
      if (Math.abs(cosine) < .1 || Math.abs(offset/cosine) > 2)
        throw Error('This junction is too shallow. Try another wall.')
      outline[i]!.addScaledVector(along, offset/cosine)
    }
    move(index, (index+n-1)%n)
    move(end, (end+1)%n)
    for (let i=0; i<n; i++) {
      const j = (i+1)%n
      if (outline[j]!.clone().sub(outline[i]!).dot(base[j]!.clone().sub(base[i]!)) <= 0) throw Error(invalid)
    }
  }
  validate(room)
  return room
}

export function roomSurfaces({outline,bottom,top}: RoomDraft): FitSurface[] {
  const n = outline.length
  const lift = (height:number) => outline.map(({x,y}):FitPoint=>[x,height,y])
  const lo = lift(bottom), hi = lift(top)
  const walls = outline.map((_,i): FitSurface => {
    const j = (i+1)%n
    return {id:'wall-'+(i+1), label:'wall '+(i+1),
      triangles:[[lo[i]!,hi[i]!,lo[j]!],[hi[i]!,hi[j]!,lo[j]!]]}
  })
  const floor: FitSurface = {id:'floor',label:'floor',triangles:[]}
  const ceiling: FitSurface = {id:'ceiling',label:'ceiling',triangles:[]}
  const faces = ShapeUtils.triangulateShape(outline.slice(), [])
  if (faces.length !== n - 2) throw Error(layoutError)
  for (const face of faces) {
    const a = face[0]!, b = face[1]!, c = face[2]!
    if (!(ShapeUtils.area([outline[a]!,outline[b]!,outline[c]!]) > 1e-9)) throw Error(layoutError)
    floor.triangles.push([lo[a]!,lo[b]!,lo[c]!])
    ceiling.triangles.push([hi[c]!,hi[b]!,hi[a]!])
  }
  return [...walls, floor, ceiling]
}
