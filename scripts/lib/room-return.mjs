import { Quaternion, Vector3 } from 'three'

// Only direct projected colour earns credit. Group triangles by their nearest
// aligned, finite plane, including horizontal supports. A large unrelated
// surface behind a table must not credit the table. The path is a reversed
// camera breadcrumb trail, never an assertion that a route is walkable.
export function photoGaps(faces, anchors, cameras) {
  if (!cameras.length || !faces.length) return
  const surfaces = anchors.filter(a => a.role === 'surface' && a.id &&
    /^(FLOOR|CEILING|WALL|TABLE|DESK|COUNTER|SHELF|OTHER|SURFACE)$/.test(a.tag))
  if (!surfaces.length || surfaces.length > 128 || faces.length * surfaces.length > 8e6) return
  const planes = surfaces.map(a => {
    const q = new Quaternion().fromArray(a.rotation)
    return { a, normal: new Vector3(0,1,0).applyQuaternion(q), inv: q.invert(),
      center: new Vector3().fromArray(a.center), area: 0, photo: 0, gap: 0 }
  })
  const p = new Vector3()
  for (const f of faces) {
    if (!(f.area > 0) || !Number.isFinite(f.coverage)) continue
    let match, best = .12
    for (const plane of planes) {
      if (Math.abs(plane.normal.dot(f.normal)) < .94) continue
      p.subVectors(f.center, plane.center).applyQuaternion(plane.inv)
      const [w,,d] = plane.a.size
      if (Math.abs(p.y) >= best || Math.abs(p.x) > w/2+.03 || Math.abs(p.z) > d/2+.03) continue
      best = Math.abs(p.y)
      match = plane
    }
    if (!match) continue
    match.area += f.area
    match.photo += f.area * f.coverage
    const gap = f.area * (1-f.coverage)
    if (gap > match.gap) {
      match.gap = gap
      match.aim = f.center.toArray()
    }
  }
  const rows = planes.filter(s => s.area > .02)
    .sort((a,b) => (b.area-b.photo)-(a.area-a.photo))
  if (!rows.length) return
  const result = { surfaces: rows.map(s => ({ id:s.a.id, fraction:s.photo/s.area, areaM2:s.area })) }
  const next = rows.find(s => s.aim && s.area-s.photo > .04 && s.photo/s.area < .97)
  if (!next) return result
  let best = Infinity, end = -1
  for (const [i, cam] of cameras.entries()) {
    const v = p.fromArray(cam.position).sub(new Vector3().fromArray(next.aim))
    const distance = v.length()
    const angle = Math.abs(v.normalize().dot(next.normal))
    const cost = Math.abs(distance-1.8) + 2*(1-angle)
    if (distance > .5 && angle > .35 && cost < best) { best = cost; end = i }
  }
  if (end < 0) return result
  const trail = []
  for (let i = cameras.length-1; i >= end; i--) {
    const pos = cameras[i].position
    if (trail.length && p.fromArray(pos).distanceTo(new Vector3().fromArray(trail.at(-1))) > 1.5) break
    trail.push(pos)
  }
  result.next = { id:next.a.id, aim:next.aim, from:cameras[end].position,
    trail:trail.length === cameras.length-end && trail.length <= 192 ? trail : [] }
  return result
}
