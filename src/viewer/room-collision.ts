import { Quaternion, ShapeUtils, Vector2, Vector3 } from 'three'
import { doorUsd, type DoorReplay } from './room-door.ts'
import type { Anchor, Plan } from '../explore/model.ts'

export interface BodyReview {
  id: string
  reviewed: true
  massKg: number
  friction: number
  restitution: number
}

export interface Shell {
  polygon: Vector2[]
  floor: number
  ceiling: number
  xyz: Float32Array
}

// Closed perimeter, including thresholds. Never uses the bounding rectangle of
// a concave floor or treats a window or a missing wall as a walkable opening.
export function collisionShell(plan?: Plan): Shell {
  if (
    !plan ||
    plan.rooms.length !== 1 ||
    plan.ceilingZ == null ||
    !(plan.ceilingZ - plan.floorZ > 1 && plan.ceilingZ - plan.floorZ < 100)
  )
    throw Error('A measured floor contour and ceiling are required.')
  const floor = plan.floorZ,
    ceiling = plan.ceilingZ
  const polygon = plan.rooms[0].polygon.map(([x, y]) => new Vector2(x, -y))
  if (polygon.length > 1 && polygon[0].equals(polygon.at(-1)!)) polygon.pop()
  if (
    polygon.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)) ||
    polygon.length < 3 ||
    polygon.length > 512 ||
    Math.abs(ShapeUtils.area(polygon)) < 0.1
  )
    throw Error('Incomplete floor outline.')
  if (!ShapeUtils.isClockWise(polygon)) polygon.reverse()
  const edges = polygon.map((p, i) => [p, polygon[(i + 1) % polygon.length]])
  for (const [i, [a, b]] of edges.entries()) {
    if (!(a.distanceTo(b) > 0.001)) throw Error('Overlapping corners.')
    for (let j = i + 2; j < edges.length; j++) {
      if (!i && j === edges.length - 1) continue
      if (intersects(a, b, edges[j][0], edges[j][1])) throw Error('Crossing floor edges.')
    }
  }
  const triangles = ShapeUtils.triangulateShape(polygon, [])
  const xyz: number[] = []
  const v = (p: Vector2, y: number) => xyz.push(p.x, y, p.y)
  let area = 0
  for (const [i, j, k] of triangles) {
    const [a, b, c] = [polygon[i], polygon[j], polygon[k]]
    area += Math.abs(orient(a, b, c)) * 0.5
    // Earcut returns counterclockwise xz. Face the floor up and ceiling down.
    v(a, floor)
    v(c, floor)
    v(b, floor)
    v(a, ceiling)
    v(b, ceiling)
    v(c, ceiling)
  }
  if (Math.abs(area - Math.abs(ShapeUtils.area(polygon))) > 0.001)
    throw Error('Floor triangulation lost part of the outline.')
  for (const [a, b] of edges) {
    v(a, floor)
    v(a, ceiling)
    v(b, floor)
    v(b, floor)
    v(a, ceiling)
    v(b, ceiling)
  }
  return { polygon, floor, ceiling, xyz: Float32Array.from(xyz) }
}

const orient = (a: Vector2, b: Vector2, p: Vector2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
function intersects(a: Vector2, b: Vector2, c: Vector2, d: Vector2) {
  if (
    (['x', 'y'] as const).some((key) => {
      return (
        Math.max(a[key], b[key]) < Math.min(c[key], d[key]) ||
        Math.max(c[key], d[key]) < Math.min(a[key], b[key])
      )
    })
  )
    return false
  return orient(a, b, c) * orient(a, b, d) <= 0 && orient(c, d, a) * orient(c, d, b) <= 0
}

export function inside(p: Vector2, polygon: Vector2[]) {
  let hit = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i],
      b = polygon[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit
  }
  return hit
}

export function supportedBox(shell: Shell, a: Anchor) {
  const q = new Quaternion().fromArray(a.rotation).normalize()
  const center = new Vector3().fromArray(a.center),
    size = new Vector3().fromArray(a.size)
  if (
    Math.abs(Math.hypot(...a.rotation) - 1) > 0.01 ||
    Math.hypot(q.x, q.z) > 0.0001 ||
    !a.size.every((s) => s > 0.01 && s <= 20) ||
    Math.abs(center.y - size.y / 2 - shell.floor) > 0.02 ||
    shell.floor + size.y >= shell.ceiling - 0.02
  )
    throw Error('Select an upright object resting on the floor within 2 cm.')
  // Seat the simulation proxy exactly on the floor. Keep the observed
  // transform separately so a reviewer can see the correction.
  const seated = center.clone()
  seated.y = shell.floor + size.y / 2
  const extent = new Vector3(
    Math.abs(1 - 2 * q.y * q.y) * size.x + Math.abs(2 * q.y * q.w) * size.z,
    size.y,
    Math.abs(1 - 2 * q.y * q.y) * size.z + Math.abs(2 * q.y * q.w) * size.x,
  ).multiplyScalar(0.5)
  const min = seated.clone().sub(extent),
    max = seated.clone().add(extent)
  const footprint = [
    [min.x, min.z],
    [max.x, min.z],
    [max.x, max.z],
    [min.x, max.z],
  ].map(([x, z]) => new Vector2(x, z))
  const poly = shell.polygon
  if (
    footprint.some(
      (p, i) =>
        !inside(p, poly) ||
        poly.some((b, j) => intersects(p, footprint[(i + 1) % 4], b, poly[(j + 1) % poly.length])),
    )
  )
    throw Error('A selected box crosses the room boundary.')
  return { anchor: a, center, seated, q, size, min, max }
}

// Conservative upright rigid bodies only. Reject floating boxes and overlap
// before extracting any triangles or writing physics. Never infer mass.
export function checkBodies(shell: Shell, anchors: Anchor[], reviews: BodyReview[]) {
  if (reviews.length > 16) throw Error('Review at most 16 objects per package.')
  const boxes: { min: Vector3; max: Vector3 }[] = []
  return reviews.map((r) => {
    const hits = anchors.filter((a) => a.role === 'object' && a.boundary === 'box' && a.id === r.id)
    if (
      hits.length !== 1 ||
      r.reviewed !== true ||
      ![r.massKg, r.friction, r.restitution].every(Number.isFinite) ||
      !(
        r.massKg > 0 &&
        r.massKg <= 10000 &&
        r.friction >= 0 &&
        r.friction <= 2 &&
        r.restitution >= 0 &&
        r.restitution <= 1
      )
    )
      throw Error('Confirm the object and physical properties before exporting.')
    const a = hits[0]
    const body = supportedBox(shell, a)
    const { min, max } = body
    if (boxes.some((b) => b.max.x >= min.x && b.min.x <= max.x && b.max.z >= min.z && b.min.z <= max.z))
      throw Error('Selected collision bounds overlap. Exclude one of the objects.')
    boxes.push({ min, max })
    return { ...body, review: r }
  })
}

export type Body = ReturnType<typeof checkBodies>[number]

// Only numbers and generated identifiers reach USDA. Labels, paths and
// arbitrary scene strings belong in the JSON manifest, never in executable syntax.
export function stageUsd(shell: Shell, bodies: Body[], door?: DoorReplay) {
  const coords = (arr: number[]) => '(' + arr.join(', ') + ')'
  const points = Array.from({ length: shell.xyz.length / 3 }, (_, i) =>
    coords(Array.from(shell.xyz.slice(i * 3, i * 3 + 3))),
  )
  return `#usda 1.0
(
    defaultPrim = "Room"
    metersPerUnit = 1
    kilogramsPerUnit = 1
    upAxis = "Y"${door ? '\n    startTimeCode = 0\n    endTimeCode = 120\n    timeCodesPerSecond = 60' : ''}
)
def Xform "Room"
{
    def PhysicsScene "Gravity"
    {
        vector3f physics:gravityDirection = (0, -1, 0)
        float physics:gravityMagnitude = 9.81
    }
    def Mesh "Shell" (
        prepend apiSchemas = ["PhysicsCollisionAPI"]
    )
    {
        point3f[] points = [${points.join(', ')}]
        int[] faceVertexCounts = [${Array(points.length / 3)
          .fill(3)
          .join(', ')}]
        int[] faceVertexIndices = [${points.map((_, i) => i).join(', ')}]
        uniform token subdivisionScheme = "none"
        uniform bool doubleSided = true
        bool physics:collisionEnabled = true
    }
${door ? doorUsd(door) : ''}
${bodies
  .map(
    ({ q, size, seated, review: r }, i) => `    def Material "Material_${i}" (
        prepend apiSchemas = ["PhysicsMaterialAPI"]
    )
    {
        float physics:dynamicFriction = ${r.friction}
        float physics:staticFriction = ${r.friction}
        float physics:restitution = ${r.restitution}
    }
    def Cube "Body_${i}" (
        prepend apiSchemas = ["PhysicsRigidBodyAPI", "PhysicsCollisionAPI", "PhysicsMassAPI", "MaterialBindingAPI"]
    )
    {
        double size = 1
        double3 xformOp:translate = ${coords(seated.toArray())}
        quatf xformOp:orient = ${coords([q.w, q.x, q.y, q.z])}
        float3 xformOp:scale = ${coords(size.toArray())}
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:orient", "xformOp:scale"]
        bool physics:rigidBodyEnabled = true
        bool physics:collisionEnabled = true
        float physics:mass = ${r.massKg}
        rel material:binding:physics = </Room/Material_${i}>
    }`,
  )
  .join('\n')}
}
`
}
