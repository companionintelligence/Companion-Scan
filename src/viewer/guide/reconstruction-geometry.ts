import * as THREE from 'three'
import { faceId, inputVertices, inputFaces, oversized, reduce } from './reconstruction-simplify.ts'

/** The complete Memory payload. No names, images, camera path, URLs, labels or device identifiers.
 * One independent right-handed coordinate frame per visit, millimetres, +Y up and zero at the floor.
 * Control points and rendered geometry use metres, in this same frame. */
export type Mesh = {
  origin: 'headset' | 'import'
  source: 'planes' | 'mesh' | 'depth'
  xyz: number[]
  indices: number[]
}

export const vertexLimit = 20_000
export const triangleLimit = 30_000
const invalid = 'Invalid room geometry.'

function triplets(value: unknown, limit: number, min: number, max: number): value is number[] {
  if (!Array.isArray(value) || value.length % 3 || !value.length || value.length > limit * 3) return false
  if (Object.keys(value).length !== value.length) return false
  for (let i = 0; i < value.length; i++) {
    const n = value[i]
    if (!Object.hasOwn(value, i) || !Number.isInteger(n) || n < min || n > max) return false
  }
  return true
}

/** Double projected area on each axis. All intermediate products are exact for
 * the integer bounds on the wire, including near-collinear triangles. */
function normal(xyz: number[], a: number, b: number, c: number) {
  const ux = xyz[b] - xyz[a],
    uy = xyz[b + 1] - xyz[a + 1],
    uz = xyz[b + 2] - xyz[a + 2]
  const vx = xyz[c] - xyz[a],
    vy = xyz[c + 1] - xyz[a + 1],
    vz = xyz[c + 2] - xyz[a + 2]
  return { x: uy * vz - uz * vy, y: uz * vx - ux * vz, z: ux * vy - uy * vx }
}

function zero(n: ReturnType<typeof normal>) {
  return n.x === 0 && n.y === 0 && n.z === 0
}

/** Validate a stored mesh before allocating GPU buffers. */
export function readMesh(raw: unknown): Mesh {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).sort().join(' ') !== 'indices origin source xyz'
  )
    throw Error(invalid)
  const { origin, source, xyz, indices } = raw as Record<string, unknown>
  if (
    (origin !== 'headset' && origin !== 'import') ||
    (source !== 'mesh' && source !== 'planes' && source !== 'depth') ||
    !triplets(xyz, vertexLimit, -100_000, 100_000) ||
    !triplets(indices, triangleLimit, 0, xyz.length / 3 - 1)
  )
    throw Error(invalid)
  for (let i = 0; i < indices.length; i += 3) {
    if (zero(normal(xyz, 3 * indices[i], 3 * indices[i + 1], 3 * indices[i + 2]))) throw Error(invalid)
  }
  return { origin, source, xyz, indices }
}

function nearFloor(v: number[], a: number, b: number, c: number, n: ReturnType<typeof normal>) {
  // Small reconstruction noise is acceptable. Reject steep faces and tabletops.
  return (
    Math.max(Math.abs(v[a + 1]), Math.abs(v[b + 1]), Math.abs(v[c + 1])) <= 80 &&
    Math.abs(n.y) >= 0.96 * Math.hypot(n.x, n.y, n.z)
  )
}

/** Test actual floor triangles instead of a bounding box or a convex hull.
 * x and z are room coordinates, not camera or recentered view coordinates. */
export function floorAt({ xyz: v, indices }: Mesh, x: number, z: number) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false
  const px = x * 1000,
    pz = z * 1000
  const side = (a: number, b: number) => (v[b] - v[a]) * (pz - v[a + 2]) - (v[b + 2] - v[a + 2]) * (px - v[a])
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2]
    if (
      px < Math.min(v[a], v[b], v[c]) ||
      px > Math.max(v[a], v[b], v[c]) ||
      pz < Math.min(v[a + 2], v[b + 2], v[c + 2]) ||
      pz > Math.max(v[a + 2], v[b + 2], v[c + 2])
    )
      continue
    if (!nearFloor(v, a, b, c, normal(v, a, b, c))) continue
    const ab = side(a, b),
      bc = side(b, c),
      ca = side(c, a)
    if (Math.min(ab, bc, ca) >= 0 || Math.max(ab, bc, ca) <= 0) return true
  }
  return false
}

/** Report observed geometry only. Summed floor projections may overlap in a
 * multipart mesh and do not constitute surveyed area or completeness. */
export function meshQuality({ source, xyz: v, indices }: Mesh) {
  let floorM2 = 0,
    verticalM2 = 0,
    heightM = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2]
    const n = normal(v, a, b, c)
    if (nearFloor(v, a, b, c, n)) floorM2 += Math.abs(n.y) / 2e6
    const projected = Math.hypot(n.x, n.z)
    if (Math.abs(n.y) < 0.35 * projected) {
      verticalM2 += projected / 2e6
      heightM = Math.max(heightM, v[a + 1] / 1000, v[b + 1] / 1000, v[c + 1] / 1000)
    }
  }
  const triangles = indices.length / 3
  const name = source === 'planes' ? 'Measured planes' : source === 'depth' ? 'Fused depth' : 'Measured mesh'
  const summary =
    name + ' · ' + triangles.toLocaleString() + ' triangles · ' + heightM.toFixed(2) + ' m top height'
  return { vertices: v.length / 3, triangles, floorM2, verticalM2, heightM, summary }
}

/** Collapse repeated vertices at the storage precision. Never truncate a model
 * to fit a limit. Only triangles collapsing at millimetre precision are dropped. */
export function builder(origin: Mesh['origin'], source: Mesh['source'], floorY: number) {
  const mesh: Mesh = { origin, source, xyz: [], indices: [] }
  const vertices = new Map<string, number>(),
    faces = new Set<number>()
  let examined = 0
  const add = (points: ArrayLike<number>, ix?: ArrayLike<number>) => {
    const count = ix?.length ?? points.length / 3
    if (!count || points.length % 3 || count % 3) throw Error(invalid)
    examined += count / 3
    if (examined > inputFaces || points.length > inputFaces * 9) throw Error(oversized)
    const vertex = (k: number) => {
      const index = ix ? ix[k] : k
      const j = 3 * index
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        j + 2 >= points.length ||
        !Number.isFinite(points[j]) ||
        !Number.isFinite(points[j + 1]) ||
        !Number.isFinite(points[j + 2])
      )
        throw Error(invalid)
      const x = Math.round(points[j] * 1000),
        y = Math.round((points[j + 1] - floorY) * 1000),
        z = Math.round(points[j + 2] * 1000)
      if (!(Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 100000)) throw Error(invalid)
      const key = x + ',' + y + ',' + z
      let at = vertices.get(key)
      if (at === undefined) {
        at = vertices.size
        if (at >= inputVertices) throw Error(oversized)
        vertices.set(key, at)
        mesh.xyz.push(x, y, z)
      }
      return at
    }
    let measured = false
    for (let i = 0; i < count; i += 3) {
      const a = vertex(i),
        b = vertex(i + 1),
        c = vertex(i + 2)
      if (zero(normal(mesh.xyz, a * 3, b * 3, c * 3))) continue
      measured = true
      const key = faceId(a, b, c)
      if (faces.has(key)) continue
      faces.add(key)
      mesh.indices.push(a, b, c)
    }
    if (!measured) throw Error(invalid)
  }
  function requireRoom(candidate: Mesh) {
    const quality = meshQuality(candidate)
    if (quality.floorM2 < 1) throw Error('No usable floor. Include a level floor of at least one square metre.')
    if (quality.heightM < 1.5 || quality.verticalM2 < 0.75)
      throw Error('Only partial geometry. Include measured walls and floor in the same tracked room.')
  }
  function finish() {
    requireRoom(mesh)
    // Discard vertices left behind by faces that collapsed when quantized.
    const compact = new Int32Array(mesh.xyz.length / 3).fill(-1)
    const xyz: number[] = []
    const target = Math.min(triangleLimit, faces.size - Math.max(0, vertices.size - vertexLimit) * 2)
    if (target <= 0) throw Error(oversized)
    const selected = faces.size > target ? reduce(mesh.xyz, mesh.indices, target) : mesh.indices
    const indices = selected.map((i) => {
      if (compact[i] < 0) {
        compact[i] = xyz.length / 3
        xyz.push(mesh.xyz[3 * i], mesh.xyz[3 * i + 1], mesh.xyz[3 * i + 2])
      }
      return compact[i]
    })
    if (xyz.length > vertexLimit * 3) throw Error(oversized)
    const result = readMesh({ origin, source, xyz, indices })
    if (selected !== mesh.indices) requireRoom(result)
    return result
  }
  return { add, finish }
}

/** Inward-facing perimeter lets the editor see into a closed room from above.
 * Show low interior details from both sides. Colours indicate orientation, never inferred texture. */
export function roomSurface(mesh: Mesh): THREE.Mesh {
  const { xyz: v, indices } = readMesh(mesh)
  const positions = new Float32Array(indices.length * 3)
  const colors = new Float32Array(positions.length)
  for (let i = 0; i < indices.length; i++) {
    const k = 3 * indices[i]
    for (let j = 0; j < 3; j++) positions[i * 3 + j] = v[k + j] / 1000
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const center = box.getCenter(new THREE.Vector3())
  const color = new THREE.Color()
  const shell: number[] = [],
    details: number[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2]
    const n = normal(v, a, b, c)
    const length = Math.hypot(n.x, n.y, n.z)
    const x = (v[a] + v[b] + v[c]) / 3000,
      y = (v[a + 1] + v[b + 1] + v[c + 1]) / 3000,
      z = (v[a + 2] + v[b + 2] + v[c + 2]) / 3000
    const up = Math.abs(n.y) / length
    const floor = nearFloor(v, a, b, c, n)
    const ceiling = up > 0.95 && y > 1.65 && y > box.max.y - 0.15
    // The same object can have face normals in either direction. Keep tall
    // surfaces on the cutaway, but do not hide the backs of low counters.
    const layer = !floor && !ceiling && Math.max(v[a + 1], v[b + 1], v[c + 1]) <= 1500 ? details : shell
    layer.push(i, i + 1, i + 2)
    const inward = n.x * (center.x - x) + n.y * (center.y - y) + n.z * (center.z - z)
    const flip = floor ? n.y < 0 : ceiling ? n.y > 0 : inward < 0
    const k = i * 3
    if (flip) {
      for (let axis = 0; axis < 3; axis++) {
        const tmp = positions[k + 3 + axis]
        positions[k + 3 + axis] = positions[k + 6 + axis]
        positions[k + 6 + axis] = tmp
      }
    }
    color.setHex(floor ? 0x245259 : ceiling ? 0x477481 : up > 0.62 ? 0x79a79f : 0x3e7b88)
    for (let t = 0; t < 3; t++) color.toArray(colors, k + t * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  const surface = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 })
  if (!details.length) return new THREE.Mesh(geometry, surface)
  const detail = surface.clone()
  detail.side = THREE.DoubleSide
  geometry.setIndex(shell.concat(details))
  geometry.addGroup(0, shell.length, 0)
  geometry.addGroup(shell.length, details.length, 1)
  return new THREE.Mesh(geometry, [surface, detail])
}
