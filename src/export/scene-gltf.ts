/**
 * The runtime's scene in a scan's GLB and its upload sidecar, in the wire convention the server, the Spatial Editor
 * and the Unity Quest app share (the scan frame: right-handed, +Y up, metres):
 *
 *  - group `scene-planes`: one node per plane, named `plane-<tag or unlabelled>-<n>`. Its mesh is the plane's polygon,
 *    triangulated in the plane's own x, z (local +Y is the normal, the faces look along it), and the node's transform
 *    is the plane's pose. userData `{ type: 'xr_plane', planeId, semanticLabel, rawSemanticLabel, orientation, polygon,
 *    outline, areaM2, source }`.
 *  - group `scene-meshes`: one node per mesh kept, named `mesh-<tag or room>-<n>`, its triangles as
 *    SceneCapability.meshGeometry gives them, already in the scan frame, so the node's transform is the identity.
 *    userData `{ type: 'xr_mesh', meshId, semanticLabel, rawSemanticLabel, vertexCount, triangleCount, source }`. At
 *    most MAX_SCENE_MESH_VERTICES vertices in all: a mesh that would pass it is listed in the sidecar only, with no
 *    `glbNode`.
 *  - no node here carries a `label` key: the editor takes any node with one for a detection (src/viewer/detections.ts).
 *  - the sidecar's `sceneGraph` is the SceneGraphSummary with each kept mesh's `glbNode` (and no vertices), held under
 *    MAX_SCENE_SIDECAR_CHARS.
 *
 * Volumes are not drawn here. Each is a detection with origin 'scene' (src/scene/scene-objects.ts), exported with the
 * other detections in the `detections` group (src/export/gltf.ts).
 *
 * No DOM: the Node tests export a scene through it.
 */
import * as THREE from 'three'
import type { SceneMeshGeometry } from '../ar/provider.ts'
import type { SceneGraphSummary, SceneMesh, ScenePlane } from '../world/types.ts'
import type { ScanProvenance } from '../shared/provenance.ts'
import { labelDisplayHex } from '../shared/cv-palette.ts'

/** Vertices of scene mesh kept in one GLB, in all. */
export const MAX_SCENE_MESH_VERTICES = 200_000

/** The sidecar's `sceneGraph` is held under this many characters of JSON (the sidecar as a whole is checked at 8 M). */
export const MAX_SCENE_SIDECAR_CHARS = 2_000_000

/** A tag as a node-name part: lowercase letters and digits joined by `_`, or `fallback` for none. */
export function nodeNamePart(tag: string | null | undefined, fallback: string): string {
  const safe = (tag ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return safe || fallback
}

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

/**
 * A plane polygon (plane-local x, z) as triangles in the plane's own space: vertices at (x, 0, z), each triangle
 * wound so its face looks along +Y, the plane's normal. Null for a polygon of fewer than three distinct points, one
 * with a coordinate that is not a finite number, or one with no area.
 */
export function triangulatePolygon(polygon: ReadonlyArray<readonly [number, number]>): { positions: Float32Array; indices: Uint32Array } | null {
  if (!Array.isArray(polygon) || polygon.length < 3) return null
  const contour: THREE.Vector2[] = []
  for (const point of polygon) {
    if (!Array.isArray(point) || !finite(point[0]) || !finite(point[1])) return null
    contour.push(new THREE.Vector2(point[0], point[1]))
  }
  if (Math.abs(THREE.ShapeUtils.area(contour)) < 1e-6) return null
  // triangulateShape drops a closing point equal to the first, on the array it is given; positions are built from it after.
  const faces = THREE.ShapeUtils.triangulateShape(contour, [])
  if (faces.length === 0) return null
  const positions = new Float32Array(contour.length * 3)
  contour.forEach((p, i) => {
    positions[i * 3] = p.x
    positions[i * 3 + 1] = 0
    positions[i * 3 + 2] = p.y
  })
  const indices = new Uint32Array(faces.length * 3)
  faces.forEach((face, f) => {
    let [a, b, c] = face as [number, number, number]
    const pa = contour[a]!
    const pb = contour[b]!
    const pc = contour[c]!
    // The face normal's y for vertices (x, 0, z): (b - a) × (c - a), taken along y. Negative faces down: swap two.
    const ny = (pb.y - pa.y) * (pc.x - pa.x) - (pb.x - pa.x) * (pc.y - pa.y)
    if (ny < 0) [b, c] = [c, b]
    indices[f * 3] = a
    indices[f * 3 + 1] = b
    indices[f * 3 + 2] = c
  })
  return { positions, indices }
}

function unitQuaternion(q: { x: number; y: number; z: number; w: number } | undefined): THREE.Quaternion | null {
  if (!q || !finite(q.x) || !finite(q.y) || !finite(q.z) || !finite(q.w)) return null
  const quat = new THREE.Quaternion(q.x, q.y, q.z, q.w)
  if (quat.lengthSq() < 1e-6) return null
  return quat.normalize()
}

/** One material per tag within a group, so a room of many planes writes a handful of materials, not one each. */
function sceneMaterials(opacity: number): (tag: string | null) => THREE.MeshBasicMaterial {
  const byTag = new Map<string, THREE.MeshBasicMaterial>()
  return (tag) => {
    const key = tag ?? ''
    let material = byTag.get(key)
    if (!material) {
      material = new THREE.MeshBasicMaterial({
        color: labelDisplayHex(key),
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      byTag.set(key, material)
    }
    return material
  }
}

/**
 * The `scene-planes` group, or null when there is no plane with a usable pose. A plane whose polygon cannot be
 * triangulated is still a node (its outline is in its userData), with no mesh.
 */
export function scenePlanesGroup(planes: readonly ScenePlane[], provenance: ScanProvenance): THREE.Group | null {
  const group = new THREE.Group()
  group.name = 'scene-planes'
  group.userData = { type: 'scene_planes', ...provenance }
  const materialFor = sceneMaterials(0.35)
  let n = 0
  for (const plane of planes) {
    const rotation = unitQuaternion(plane?.pose?.rotation)
    const position = plane?.pose?.position
    if (!rotation || !position || !finite(position.x) || !finite(position.y) || !finite(position.z)) continue
    n++
    const triangles = triangulatePolygon(plane.polygon)
    let node: THREE.Object3D
    if (triangles) {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(triangles.positions, 3))
      geometry.setIndex(new THREE.BufferAttribute(triangles.indices, 1))
      node = new THREE.Mesh(geometry, materialFor(plane.semanticLabel))
    } else {
      node = new THREE.Object3D()
    }
    node.name = `plane-${nodeNamePart(plane.semanticLabel, 'unlabelled')}-${n}`
    node.position.set(position.x, position.y, position.z)
    node.quaternion.copy(rotation)
    node.userData = {
      type: 'xr_plane',
      planeId: plane.id,
      semanticLabel: plane.semanticLabel,
      rawSemanticLabel: plane.rawSemanticLabel,
      orientation: plane.orientation,
      polygon: plane.polygon,
      outline: plane.outline,
      areaM2: plane.areaM2,
      source: plane.source,
      ...provenance,
    }
    group.add(node)
  }
  return n > 0 ? group : null
}

/** A mesh's geometry as the GLB may hold it: copied, with whole triangles and indices that name vertices it has. */
function usableGeometry(geometry: SceneMeshGeometry | null | undefined): { positions: Float32Array; indices: Uint32Array } | null {
  if (!geometry || !(geometry.positions instanceof Float32Array) || !(geometry.indices instanceof Uint32Array)) return null
  const { positions, indices } = geometry
  if (positions.length === 0 || positions.length % 3 !== 0 || indices.length === 0 || indices.length % 3 !== 0) return null
  const vertexCount = positions.length / 3
  for (let i = 0; i < positions.length; i++) if (!Number.isFinite(positions[i]!)) return null
  for (let i = 0; i < indices.length; i++) if (indices[i]! >= vertexCount) return null
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

/**
 * The `scene-meshes` group (null when no mesh is kept) and, for each kept mesh's id, the name of its node. Meshes are
 * taken in their order while their vertices fit under `maxVertices`; one that would pass it, or that has no usable
 * geometry, is left out of the GLB.
 */
export function sceneMeshesGroup(
  meshes: readonly SceneMesh[],
  geometryOf: (id: string) => SceneMeshGeometry | null,
  provenance: ScanProvenance,
  maxVertices: number = MAX_SCENE_MESH_VERTICES,
): { group: THREE.Group | null; kept: Map<string, string> } {
  const group = new THREE.Group()
  group.name = 'scene-meshes'
  group.userData = { type: 'scene_meshes', ...provenance }
  const kept = new Map<string, string>()
  const materialFor = sceneMaterials(0.25)
  let vertices = 0
  let n = 0
  for (const mesh of meshes) {
    let geometry: { positions: Float32Array; indices: Uint32Array } | null
    try {
      geometry = usableGeometry(geometryOf(mesh.id))
    } catch (err) {
      console.warn(`[export] scene mesh ${mesh.id} could not be read:`, err)
      geometry = null
    }
    if (!geometry) continue
    const vertexCount = geometry.positions.length / 3
    if (vertices + vertexCount > maxVertices) continue
    vertices += vertexCount
    n++
    const buffer = new THREE.BufferGeometry()
    buffer.setAttribute('position', new THREE.BufferAttribute(geometry.positions, 3))
    buffer.setIndex(new THREE.BufferAttribute(geometry.indices, 1))
    const node = new THREE.Mesh(buffer, materialFor(mesh.semanticLabel))
    node.name = `mesh-${nodeNamePart(mesh.semanticLabel, 'room')}-${n}`
    node.userData = {
      type: 'xr_mesh',
      meshId: mesh.id,
      semanticLabel: mesh.semanticLabel,
      rawSemanticLabel: mesh.rawSemanticLabel,
      vertexCount,
      triangleCount: geometry.indices.length / 3,
      source: mesh.source,
      ...provenance,
    }
    group.add(node)
    kept.set(mesh.id, node.name)
  }
  if (kept.size < meshes.length) {
    console.log(`[export] ${kept.size} of ${meshes.length} scene meshes in the GLB (${vertices} vertices); the rest are in the sidecar only`)
  }
  return { group: n > 0 ? group : null, kept }
}

/**
 * The scene as the upload sidecar carries it: the summary, each kept mesh naming its GLB node and every other mesh
 * naming none. Over `maxChars` of JSON the plane outlines go first (a plane's pose and polygon give the same points),
 * and then, as a last resort, the records past what fits, each list in its order; either is logged.
 */
export function sceneGraphForSidecar(
  summary: SceneGraphSummary,
  kept: ReadonlyMap<string, string>,
  maxChars: number = MAX_SCENE_SIDECAR_CHARS,
): SceneGraphSummary {
  const meshes = summary.meshes.map((mesh) => {
    const node = kept.get(mesh.id)
    const copy: SceneMesh = { ...mesh }
    if (node) copy.glbNode = node
    else delete copy.glbNode
    return copy
  })
  let out: SceneGraphSummary = { ...summary, meshes }
  if (JSON.stringify(out).length <= maxChars) return out
  out = { ...out, planes: out.planes.map((plane) => ({ ...plane, outline: [] })) }
  if (JSON.stringify(out).length <= maxChars) {
    console.warn('[export] the scene was too large for the sidecar: plane outlines left out (pose and polygon kept)')
    return out
  }
  const lists = { planes: [...out.planes], meshes: [...out.meshes], volumes: [...out.volumes] }
  const size = () => JSON.stringify({ ...out, ...lists }).length
  while (size() > maxChars && (lists.planes.length > 0 || lists.meshes.length > 0 || lists.volumes.length > 0)) {
    const longest = (['planes', 'meshes', 'volumes'] as const).reduce((a, b) => (lists[b].length > lists[a].length ? b : a))
    lists[longest].pop()
  }
  console.warn(`[export] the scene was too large for the sidecar: kept ${lists.planes.length} planes, ${lists.meshes.length} meshes, ${lists.volumes.length} volumes`)
  return { ...out, ...lists }
}

/**
 * The floor's height in the scan frame from the scene: the summary's own `floorY`, or else the lowest horizontal plane
 * tagged floor. Null when the scene has no floor.
 */
export function floorYOfScene(summary: SceneGraphSummary | null | undefined): number | null {
  if (!summary) return null
  if (finite(summary.floorY)) return summary.floorY
  const heights = summary.planes
    .filter((plane) => plane.semanticLabel === 'floor' && plane.orientation !== 'vertical')
    .map((plane) => plane.pose?.position?.y)
    .filter(finite)
  return heights.length > 0 ? Math.min(...heights) : null
}
