/**
 * Placing a detection on the runtime's scene: the first resolver tier when the AR provider has a SceneCapability (`provider.sceneGraph`)
 * (Quest Browser's planes and meshes, ARCore's planes).
 *
 * The capture camera's own rays (not the viewer's, not the window's cover-crop) are cast through samples of the
 * 2D box against plane polygons and mesh triangles in the scan frame. A box whose rays mostly land on one bounded
 * scene object with a matching label adopts that object's measured box; otherwise the object sits at the median
 * hit, sized from the 2D box at that distance.
 *
 * The rules, in order (webxr-quest design §5.5; every figure below is adopted, not measured):
 *  1. Nine rays, through u = x0 + (0.2, 0.5, 0.8)(x1 - x0) and v = y0 + (0.2, 0.5, 0.8)(y1 - y0), from the camera's
 *     pose with its vertical field of view and the image's aspect. Each takes its nearest hit within MIN_DEPTH_M to
 *     MAX_DEPTH_M (0.5 to 5 m, the resolver's depth window): a plane polygon (even-odd inside test), a mesh triangle
 *     (either side), or a volume's box where the scene has no triangles for it.
 *  2. Adopt. When ADOPT_MIN_RAYS (5) or more rays land on one bounded scene object (a volume, or a labelled mesh that
 *     is not structure) whose tag matches the label (couch and sofa; screen, tv and monitor; storage, cabinet and
 *     shelf; table and desk), the detection takes that object's box: placement 'scene-volume' or 'scene-mesh', with
 *     its id.
 *  3. Otherwise estimate a box from the 2D box at optical depth r: width 2r·tan(φh/2)·(x1 - x0), height
 *     2r·tan(φ/2)·(y1 - y0), depth the smaller of the two (basis 'bbox-at-distance'), turned to face the camera:
 *     - standing on a support: when a ray of the bottom row lands on a surface that faces up (within 25° of
 *       vertical: the floor, a table top), the box stands on it there, unless that
 *       surface carries the label's own tag (a table's top, seen from above), when the box runs from it down to the
 *       floor;
 *     - on a wall: otherwise, when the centre ray lands on a surface that faces sideways (within 25° of level), the
 *       box sits against it, centred where the centre ray meets it, at most WALL_OBJECT_DEPTH_M deep;
 *     - otherwise at the median hit along the centre ray, lifted out of the floor if it would sink into it.
 *     Trim the estimate at measured room boundaries. Flag implausible proposals so the resolver can defer to
 *     native feature points or discard the proposal without inventing another placement.
 *  4. No ray lands: null, and the resolver goes on to its own tiers.
 *
 * Pure and browser-safe: no three.js, no DOM. The targets built from a snapshot are kept (a WeakMap on the snapshot
 * object), so the resolver's calls for one capture's boxes, which share a snapshot, build them once.
 */
import type { SceneMeshGeometry } from '../ar/provider.ts'
import type { ObjectBox, ObjectPlacement, Quat, SceneGraphSummary, ScenePose, Vec3 } from '../world/types.ts'
import { MAX_DEPTH_M, MIN_DEPTH_M } from '../shared/panoptic_lift.ts'
import { isStructuralTag, normalizeSceneLabel, sceneLabelKey } from '../shared/scene-labels.ts'
import {
  UP,
  add,
  boundsOf,
  cross,
  dot,
  isFiniteVec3,
  isUsablePose,
  isUsableQuat,
  length,
  normalize,
  planeNormal,
  pointInPolygon,
  rotate,
  rotateInverse,
  scale,
  sub,
  unitQuat,
  uprightBoxAround,
  yawQuatFacing,
} from '../ar/scene-geometry.ts'

/** The capture camera: its pose in the scan frame, and the vertical field of view and aspect of the image. */
export interface SceneCaptureCamera {
  position: Vec3
  /** Camera looks down its local -Z, +Y up (the WebXR / three.js convention). */
  quaternion: Quat
  fovYDeg: number
  /** Image width / height. */
  aspect: number
}

export interface ScenePlacement {
  worldPos: Vec3
  worldRot?: Quat
  placement: Extract<ObjectPlacement, 'scene-volume' | 'scene-mesh' | 'scene-plane'>
  /** The SceneVolume or SceneMesh the detection was adopted onto. */
  sceneObjectId?: string
  /** The adopted object's measured box, or the 2D box sized at the hit distance. */
  obb?: ObjectBox
  /** Distance from the camera to worldPos, metres. */
  distanceM: number
  /** Semantic tag of what the centre ray hit (a plane's or mesh's), when it has one. */
  hitTag?: string | null
  /** A rejected estimate is evidence against placing this tag. A null result is just a miss. */
  rejected?: 'outside-room' | 'size' | 'scene-conflict'
}

/** How many of the nine rays must land on one scene object before a detection takes that object's box. */
export const ADOPT_MIN_RAYS = 5

/** The most a box estimated against a wall is deep, metres: a picture, a screen or a window is thin. */
export const WALL_OBJECT_DEPTH_M = 0.1

/** How far above the floor a support must be before it can be an object's own top rather than the floor, metres. */
const OWN_TOP_MIN_M = 0.1

/** Where the nine rays go across the box, as fractions of its width and height. */
const SAMPLE_FRACTIONS = [0.2, 0.5, 0.8] as const

/** A surface faces up when its normal is within 25° of vertical, and sideways when within 25° of level. */
const SUPPORT_MIN_NORMAL_Y = Math.cos((25 * Math.PI) / 180)
const WALL_MAX_NORMAL_Y = Math.sin((25 * Math.PI) / 180)

/** A ray's range for a pointer (the headset panel's Add tag here): from a hand, not a camera. */
const POINTER_NEAR_M = 0.1
const POINTER_FAR_M = 10

/** Tags that name one kind of object, so a label of one may adopt a scene object of another. */
const MATCH_GROUPS: ReadonlyArray<readonly string[]> = [
  ['sofa'],
  ['tv', 'monitor'],
  ['cabinet', 'shelf', 'wardrobe', 'bookshelf', 'bookcase', 'dresser'],
  ['table', 'desk'],
]

export type SceneTargetKind = 'plane' | 'mesh' | 'volume'

/** Where a ray lands on the scene. */
export interface SceneRayHit {
  distance: number
  point: Vec3
  /** The surface normal there, turned to face where the ray came from. */
  normal: Vec3
  kind: SceneTargetKind
  /** The plane's, the mesh's or the volume's id. */
  targetId: string
  tag: string | null
  /** The bounded scene object it belongs to (a volume, or a labelled mesh that is not structure), or null. */
  objectId: string | null
  /** A room mesh immediately behind this plane agrees with the plane hit. */
  meshAtPlane?: boolean
}

interface PlaneTarget {
  id: string
  tag: string | null
  pose: ScenePose
  normal: Vec3
  polygon: Array<[number, number]>
}

interface MeshTarget {
  id: string
  tag: string | null
  objectId: string | null
  positions: Float32Array
  indices: Uint32Array
  min: Vec3
  max: Vec3
}

interface VolumeTarget {
  id: string
  tag: string | null
  center: Vec3
  rotation: Quat
  half: Vec3
}

interface SceneObject {
  id: string
  tag: string | null
  kind: 'volume' | 'mesh'
  box: ObjectBox
}

interface SceneTargets {
  planes: PlaneTarget[]
  meshes: MeshTarget[]
  volumes: VolumeTarget[]
  objects: Map<string, SceneObject>
  floorY: number | null
}

type MeshGeometryLookup = ((id: string) => SceneMeshGeometry | null) | undefined

const targetCache = new WeakMap<SceneGraphSummary, { lookup: MeshGeometryLookup; targets: SceneTargets }>()

/** A label's tags: the whole label and its last word, each folded as a scene label is ("couch" is "sofa"). */
function labelTags(label: string): string[] {
  const key = sceneLabelKey(label)
  const tags = new Set<string>()
  const whole = normalizeSceneLabel(key).tag
  if (whole) tags.add(whole)
  const last = key.split(' ').pop()
  if (last && last !== key) {
    const tag = normalizeSceneLabel(last).tag
    if (tag) tags.add(tag)
  }
  return [...tags]
}

/**
 * Whether a detection's label names the kind of object a scene tag does: the same tag once both are folded
 * (normalizeSceneLabel: couch is sofa, screen is tv, storage is cabinet, wall art is picture), or two tags of one group
 * (tv and monitor; cabinet, shelf and wardrobe; table and desk). A label's last word counts too ("coffee table").
 */
export function sceneTagMatchesLabel(tag: string | null | undefined, label: string | null | undefined): boolean {
  if (!tag || !label) return false
  // RoomPlan's appliances keep their own word as the tag (refrigerator), and a photo's folds to 'appliance'.
  const kind = normalizeSceneLabel(tag).tag ?? tag
  for (const candidate of labelTags(label)) {
    if (candidate === kind) return true
    if (MATCH_GROUPS.some((group) => group.includes(candidate) && group.includes(kind))) return true
  }
  return false
}

/** A capture camera from a pose and a lens, or null when any part is not usable. */
export function sceneCaptureCamera(pose: { position: Vec3; rotation: Quat }, fovYDeg: number, aspect: number): SceneCaptureCamera | null {
  const camera = { position: pose.position, quaternion: pose.rotation, fovYDeg, aspect }
  return usableCamera(camera)
}

function usableCamera(camera: SceneCaptureCamera | null | undefined): SceneCaptureCamera | null {
  if (!camera || !isFiniteVec3(camera.position) || !isUsableQuat(camera.quaternion)) return null
  if (!(camera.fovYDeg > 1 && camera.fovYDeg < 179) || !(camera.aspect > 0) || !Number.isFinite(camera.aspect)) return null
  return { position: { ...camera.position }, quaternion: unitQuat(camera.quaternion), fovYDeg: camera.fovYDeg, aspect: camera.aspect }
}

/** The box clamped to the image, or null when it has no area or is not numbers. */
function usableBox(bbox: readonly number[]): [number, number, number, number] | null {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) return null
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const x0 = clamp(Math.min(bbox[0]!, bbox[2]!))
  const x1 = clamp(Math.max(bbox[0]!, bbox[2]!))
  const y0 = clamp(Math.min(bbox[1]!, bbox[3]!))
  const y1 = clamp(Math.max(bbox[1]!, bbox[3]!))
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null
}

function targetsFor(scene: SceneGraphSummary, lookup: MeshGeometryLookup): SceneTargets {
  const cached = targetCache.get(scene)
  if (cached && cached.lookup === lookup) return cached.targets
  const targets = buildTargets(scene, lookup)
  targetCache.set(scene, { lookup, targets })
  return targets
}

function isObjectTag(tag: string | null): boolean {
  return tag !== null && tag !== '' && !isStructuralTag(tag)
}

function buildTargets(scene: SceneGraphSummary, lookup: MeshGeometryLookup): SceneTargets {
  const planes: PlaneTarget[] = []
  for (const plane of scene.planes ?? []) {
    if (!isUsablePose(plane.pose) || !Array.isArray(plane.polygon) || plane.polygon.length < 3) continue
    const pose = { position: plane.pose.position, rotation: unitQuat(plane.pose.rotation) }
    planes.push({ id: plane.id, tag: plane.semanticLabel ?? null, pose, normal: planeNormal(pose), polygon: plane.polygon })
  }
  const objects = new Map<string, SceneObject>()
  const volumeIds = new Set<string>()
  for (const volume of scene.volumes ?? []) {
    if (!isFiniteVec3(volume.center) || !isUsableQuat(volume.rotation) || !isFiniteVec3(volume.size)) continue
    volumeIds.add(volume.id)
    if (isObjectTag(volume.semanticLabel)) {
      objects.set(volume.id, {
        id: volume.id,
        tag: volume.semanticLabel,
        kind: 'volume',
        box: { center: { ...volume.center }, rotation: unitQuat(volume.rotation), size: { ...volume.size }, basis: 'scene-volume' },
      })
    }
  }
  const meshes: MeshTarget[] = []
  const meshIdsWithGeometry = new Set<string>()
  for (const mesh of scene.meshes ?? []) {
    if (!volumeIds.has(mesh.id) && isObjectTag(mesh.semanticLabel) && isUsablePose(mesh.pose) && mesh.boundsLocal) {
      const box = uprightBoxAround(mesh.pose, mesh.boundsLocal.min, mesh.boundsLocal.max)
      if (box) objects.set(mesh.id, { id: mesh.id, tag: mesh.semanticLabel, kind: 'mesh', box: { ...box, basis: 'scene-mesh' } })
    }
    let geometry: SceneMeshGeometry | null = null
    try {
      geometry = lookup?.(mesh.id) ?? null
    } catch {
      geometry = null
    }
    if (!geometry || geometry.indices.length < 3 || geometry.positions.length < 9) continue
    // Geometry with an index past its vertices, or a vertex that is not a number, is not a mesh to cast against.
    const vertexCount = Math.floor(geometry.positions.length / 3)
    let usable = true
    for (let k = 0; usable && k < geometry.indices.length; k++) if (geometry.indices[k]! >= vertexCount) usable = false
    for (let k = 0; usable && k < vertexCount * 3; k++) if (!Number.isFinite(geometry.positions[k]!)) usable = false
    const bounds = usable ? boundsOf(geometry.positions) : null
    if (!bounds) continue
    const { min, max } = bounds
    meshIdsWithGeometry.add(mesh.id)
    meshes.push({
      id: mesh.id,
      tag: mesh.semanticLabel ?? null,
      objectId: objects.has(mesh.id) ? mesh.id : null,
      positions: geometry.positions,
      indices: geometry.indices,
      min,
      max,
    })
  }
  // A volume whose mesh has triangles is hit through them; the box stands in only where there are none. So does the box
  // of a labelled mesh whose triangles are not kept (past the vertex budget). The room mesh has no such stand-in: its box
  // is the room, and from inside it is no surface.
  const volumes: VolumeTarget[] = []
  const boxTarget = (id: string, tag: string | null, box: { center: Vec3; rotation: Quat; size: Vec3 }): VolumeTarget => ({
    id,
    tag,
    center: box.center,
    rotation: unitQuat(box.rotation),
    half: { x: Math.abs(box.size.x) / 2, y: Math.abs(box.size.y) / 2, z: Math.abs(box.size.z) / 2 },
  })
  for (const volume of scene.volumes ?? []) {
    if (!volumeIds.has(volume.id) || meshIdsWithGeometry.has(volume.id)) continue
    volumes.push(boxTarget(volume.id, volume.semanticLabel ?? null, volume))
  }
  for (const object of objects.values()) {
    if (object.kind === 'mesh' && !meshIdsWithGeometry.has(object.id)) volumes.push(boxTarget(object.id, object.tag, object.box))
  }
  return { planes, meshes, volumes, objects, floorY: typeof scene.floorY === 'number' && Number.isFinite(scene.floorY) ? scene.floorY : null }
}

/** `n` turned, if need be, to face back along the ray. */
function facing(n: Vec3, dir: Vec3): Vec3 {
  return dot(n, dir) > 0 ? scale(n, -1) : n
}

/** Whether the ray meets the axis-aligned box between `near` and `far`. */
function rayMeetsBox(o: Vec3, d: Vec3, min: Vec3, max: Vec3, near: number, far: number): boolean {
  let t0 = near
  let t1 = far
  for (const axis of ['x', 'y', 'z'] as const) {
    if (Math.abs(d[axis]) < 1e-12) {
      if (o[axis] < min[axis] || o[axis] > max[axis]) return false
      continue
    }
    let ta = (min[axis] - o[axis]) / d[axis]
    let tb = (max[axis] - o[axis]) / d[axis]
    if (ta > tb) [ta, tb] = [tb, ta]
    t0 = Math.max(t0, ta)
    t1 = Math.min(t1, tb)
    if (t0 > t1) return false
  }
  return true
}

/** The nearest triangle of a mesh the ray meets in [near, far), either side, by Möller–Trumbore. */
function rayMesh(mesh: MeshTarget, o: Vec3, d: Vec3, near: number, far: number): { t: number; normal: Vec3 } | null {
  if (!rayMeetsBox(o, d, mesh.min, mesh.max, near, far)) return null
  const p = mesh.positions
  const idx = mesh.indices
  let bestT = far
  let best: Vec3 | null = null
  for (let k = 0; k + 2 < idx.length; k += 3) {
    const a = idx[k]! * 3
    const b = idx[k + 1]! * 3
    const c = idx[k + 2]! * 3
    const ax = p[a]!
    const ay = p[a + 1]!
    const az = p[a + 2]!
    const e1x = p[b]! - ax
    const e1y = p[b + 1]! - ay
    const e1z = p[b + 2]! - az
    const e2x = p[c]! - ax
    const e2y = p[c + 1]! - ay
    const e2z = p[c + 2]! - az
    const px = d.y * e2z - d.z * e2y
    const py = d.z * e2x - d.x * e2z
    const pz = d.x * e2y - d.y * e2x
    const det = e1x * px + e1y * py + e1z * pz
    if (det > -1e-12 && det < 1e-12) continue
    const inv = 1 / det
    const tx = o.x - ax
    const ty = o.y - ay
    const tz = o.z - az
    // Written as "not inside" so that a NaN (a vertex that is not a number) is never a hit.
    const u = (tx * px + ty * py + tz * pz) * inv
    if (!(u >= 0 && u <= 1)) continue
    const qx = ty * e1z - tz * e1y
    const qy = tz * e1x - tx * e1z
    const qz = tx * e1y - ty * e1x
    const v = (d.x * qx + d.y * qy + d.z * qz) * inv
    if (!(v >= 0 && u + v <= 1)) continue
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv
    if (!(t >= near && t < bestT)) continue
    bestT = t
    best = { x: e1y * e2z - e1z * e2y, y: e1z * e2x - e1x * e2z, z: e1x * e2y - e1y * e2x }
  }
  const normal = best ? normalize(best) : null
  return normal ? { t: bestT, normal } : null
}

/** Where the ray meets a plane's polygon, or null. */
function rayPlane(plane: PlaneTarget, o: Vec3, d: Vec3, near: number, far: number): number | null {
  const lo = rotateInverse(plane.pose.rotation, sub(o, plane.pose.position))
  const ld = rotateInverse(plane.pose.rotation, d)
  if (Math.abs(ld.y) < 1e-9) return null
  const s = -lo.y / ld.y
  if (!(s >= near && s <= far)) return null
  return pointInPolygon(lo.x + s * ld.x, lo.z + s * ld.z, plane.polygon) ? s : null
}

/** Where the ray enters a volume's box (or leaves it, from inside), with that face's normal, or null. */
function rayVolume(volume: VolumeTarget, o: Vec3, d: Vec3, near: number, far: number): { t: number; normal: Vec3 } | null {
  const lo = rotateInverse(volume.rotation, sub(o, volume.center))
  const ld = rotateInverse(volume.rotation, d)
  let tEnter = -Infinity
  let tExit = Infinity
  let enterAxis: 'x' | 'y' | 'z' = 'x'
  let exitAxis: 'x' | 'y' | 'z' = 'x'
  for (const axis of ['x', 'y', 'z'] as const) {
    const h = volume.half[axis]
    if (Math.abs(ld[axis]) < 1e-12) {
      if (Math.abs(lo[axis]) > h) return null
      continue
    }
    let ta = (-h - lo[axis]) / ld[axis]
    let tb = (h - lo[axis]) / ld[axis]
    if (ta > tb) [ta, tb] = [tb, ta]
    if (ta > tEnter) {
      tEnter = ta
      enterAxis = axis
    }
    if (tb < tExit) {
      tExit = tb
      exitAxis = axis
    }
    if (tEnter > tExit) return null
  }
  const fromInside = tEnter < near
  const t = fromInside ? tExit : tEnter
  if (!(t >= near && t <= far)) return null
  const axis = fromInside ? exitAxis : enterAxis
  const local = { x: 0, y: 0, z: 0 }
  local[axis] = 1
  return { t, normal: rotate(volume.rotation, local) }
}

/** The nearest scene surface a ray meets between `near` and `far`, or null. `dir` must be a unit vector. */
function castRay(targets: SceneTargets, o: Vec3, d: Vec3, near: number, far: number, checkShell = false): SceneRayHit | null {
  let best: SceneRayHit | null = null
  let bestT = far
  for (const plane of targets.planes) {
    const t = rayPlane(plane, o, d, near, bestT)
    if (t === null || t > bestT) continue
    bestT = t
    best = { distance: t, point: add(o, scale(d, t)), normal: facing(plane.normal, d), kind: 'plane', targetId: plane.id, tag: plane.tag, objectId: null }
  }
  for (const mesh of targets.meshes) {
    // A wall and the mesh of that same wall can be a few centimetres
    // apart in either direction. Keep the nearest hit for placement.
    const checkBehind = checkShell && !mesh.objectId && best?.kind === 'plane' && SHELL.has(best.tag ?? '')
    const hit = rayMesh(mesh, o, d, near, checkBehind ? Math.min(far, bestT + SHELL_TOLERANCE_M) : bestT)
    if (!hit) continue
    if (hit.t >= bestT && best) {
      if (checkBehind) best.meshAtPlane = true
      continue
    }
    bestT = hit.t
    best = { distance: hit.t, point: add(o, scale(d, hit.t)), normal: facing(hit.normal, d), kind: 'mesh', targetId: mesh.id, tag: mesh.tag, objectId: mesh.objectId }
  }
  for (const volume of targets.volumes) {
    const hit = rayVolume(volume, o, d, near, bestT)
    if (!hit || hit.t > bestT) continue
    bestT = hit.t
    const object = targets.objects.get(volume.id)
    best = {
      distance: hit.t,
      point: add(o, scale(d, hit.t)),
      normal: facing(hit.normal, d),
      // A labelled mesh's box standing in for its triangles is still the mesh.
      kind: object?.kind === 'mesh' ? 'mesh' : 'volume',
      targetId: volume.id,
      tag: volume.tag,
      objectId: object ? volume.id : null,
    }
  }
  return best
}

/**
 * The nearest scene surface a pointer ray meets, from 0.1 to 10 m unless `range` says otherwise: what the headset
 * panel's Add tag here aims with. `direction` need not be unit length. Null when it meets nothing.
 */
export function castSceneRay(
  scene: SceneGraphSummary,
  origin: Vec3,
  direction: Vec3,
  meshGeometry?: (id: string) => SceneMeshGeometry | null,
  range: { near?: number; far?: number } = {},
): SceneRayHit | null {
  const d = isFiniteVec3(direction) ? normalize(direction) : null
  if (!d || !isFiniteVec3(origin)) return null
  return castRay(targetsFor(scene, meshGeometry), origin, d, range.near ?? POINTER_NEAR_M, range.far ?? POINTER_FAR_M)
}

/** The camera ray through an image point (u, v from the top left, 0..1). */
function cameraRay(camera: SceneCaptureCamera, u: number, v: number): Vec3 {
  const tanY = Math.tan((camera.fovYDeg * Math.PI) / 360)
  const local = normalize({ x: (2 * u - 1) * camera.aspect * tanY, y: (1 - 2 * v) * tanY, z: -1 })!
  return rotate(camera.quaternion, local)
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function placementOf(kind: SceneTargetKind): ScenePlacement['placement'] {
  return kind === 'plane' ? 'scene-plane' : kind === 'mesh' ? 'scene-mesh' : 'scene-volume'
}

/** The kind most of the hits are, the nearest one's on a tie. */
function majorityKind(hits: SceneRayHit[]): SceneTargetKind {
  const counts = new Map<SceneTargetKind, number>()
  for (const hit of hits) counts.set(hit.kind, (counts.get(hit.kind) ?? 0) + 1)
  const nearest = hits.reduce((a, b) => (b.distance < a.distance ? b : a)).kind
  let best = nearest
  for (const [kind, count] of counts) if (count > (counts.get(best) ?? 0)) best = kind
  return best
}

interface Ray {
  /** Column and row of the 3 × 3 samples, 0..2. */
  i: number
  j: number
  dir: Vec3
  hit: SceneRayHit | null
}

/**
 * Clip a fresh, upright estimate to the inside of measured room surfaces. Only trim at a
 * wall when the perpendicular actually meets its polygon. A wall in the next room or the
 * far side of an opening must not act like an infinite plane. Never edit a measured box.
 */
function fitRoom(box: ObjectBox, origin: Vec3, targets: SceneTargets, ceilingY: number | null): boolean {
  const { center, size, rotation } = box
  const bottom = Math.max(center.y - size.y / 2, targets.floorY ?? -Infinity)
  const top = Math.min(center.y + size.y / 2, ceilingY !== null && Number.isFinite(ceilingY) ? ceilingY : Infinity)
  if (top <= bottom) return false
  center.y = (top + bottom) / 2
  size.y = top - bottom
  const right = rotate(rotation, { x: 1, y: 0, z: 0 })
  const back = rotate(rotation, { x: 0, y: 0, z: 1 })
  for (const wall of targets.planes) {
    if (wall.tag !== 'wall' || Math.abs(wall.normal.y) > 0.1) continue
    const inward = facing(wall.normal, sub(wall.pose.position, origin))
    const distance = dot(sub(center, wall.pose.position), inward)
    const dx = dot(right, inward), dz = dot(back, inward)
    const xSpan = Math.abs(dx) * size.x, zSpan = Math.abs(dz) * size.z
    const over = (xSpan + zSpan) / 2 - distance
    if (over < 1e-6) continue
    const p = rotateInverse(wall.pose.rotation, sub(sub(center, wall.pose.position), scale(inward, distance)))
    if (!pointInPolygon(p.x, p.z, wall.polygon)) continue
    const axis = xSpan > zSpan ? 'x' : 'z'
    const alignment = axis === 'x' ? dx : dz
    const trim = over / Math.abs(alignment)
    if (trim >= size[axis]) return false
    size[axis] -= trim
    const offset = scale(axis === 'x' ? right : back, Math.sign(alignment) * trim / 2)
    center.x += offset.x
    center.z += offset.z
  }
  return true
}

// As in Quest's RoomEvidence, only reject implausible inferred spans. A
// measured object or an edit never goes through these limits (metres).
function exceedsLimits(label: string, size: Vec3): boolean {
  const w = Math.max(size.x, size.z), h = size.y
  const key = sceneLabelKey(label)
  if (key === 'wine glass') return w > .45 || h > .45
  switch (key.split(' ').at(-1)) {
    case 'chair': case 'stool': case 'seat': return w > 1.4 || h > 1.55
    case 'mug': case 'cup': return w > .45 || h > .45
    case 'bottle': case 'bowl': case 'fork': case 'spoon': case 'knife': case 'remote': case 'phone':
      return w > .65 || h > .65
    case 'microwave': case 'toaster': return w > 1.2 || h > .9
    case 'fridge': case 'refrigerator': return w > 1.8 || h > 2.6
    default: return w > 3.6 || h > 2.6
  }
}

const STORAGE = new Set(['cabinet', 'wardrobe', 'shelf', 'countertop'])
const SHELL = new Set(['wall', 'floor', 'ceiling', 'door'])
const SHELL_TOLERANCE_M = .06

/** Mesh depth corroborates a room plane only within its actual polygon. */
function nearPlane(hit: SceneRayHit, planes: PlaneTarget[], tags: Set<string>, tolerance: number): boolean {
  return planes.some(p => {
    if (!p.tag || !tags.has(p.tag)) return false
    const local = rotateInverse(p.pose.rotation, sub(hit.point, p.pose.position))
    return Math.abs(local.y) <= tolerance && pointInPolygon(local.x, local.z, p.polygon)
  })
}

function isFreeStanding(label: string): boolean {
  return /(?:^| )(?:seat|chair|stool|couch|sofa|bed|toilet|fridge|refrigerator|dining table)$/.test(sceneLabelKey(label))
}

function proposalConflict(
  label: string, box: ObjectBox, hits: SceneRayHit[], targets: SceneTargets,
): ScenePlacement['rejected'] {
  if (exceedsLimits(label, box.size)) return 'size'
  if (!isFreeStanding(label)) return
  // A limited floor polygon can simply mean the phone has not seen that
  // part yet. Only use a floor directly under the box as height evidence.
  if (targets.planes.some(p => p.tag === 'floor' && Math.abs(p.normal.y) > .95 &&
    rayPlane(p, box.center, { x: 0, y: -1, z: 0 }, box.size.y / 2 + .25, Infinity) !== null)) return 'scene-conflict'
  let bare = 0, storage = 0
  for (const hit of hits) {
    const unclassified = hit.kind === 'mesh' && !hit.objectId
    if (hit.meshAtPlane || (unclassified && nearPlane(hit, targets.planes, SHELL, SHELL_TOLERANCE_M))) bare++
    if (Math.abs(hit.normal.y) <= WALL_MAX_NORMAL_Y &&
      (STORAGE.has(hit.tag ?? '') || (unclassified && nearPlane(hit, targets.planes, STORAGE, .09)))) storage++
  }
  if (bare >= ADOPT_MIN_RAYS || (storage >= ADOPT_MIN_RAYS && /(?:^| )(?:seat|chair|stool)$/.test(sceneLabelKey(label)))) {
    return 'scene-conflict'
  }
}

/**
 * Where a detection's box lands on the scene, or null when no ray hits it within 0.5 to 5 m.
 * `bbox` is [x0, y0, x1, y1] as fractions of the image (top-left origin).
 */
export function placeDetectionOnScene(
  scene: SceneGraphSummary,
  camera: SceneCaptureCamera,
  bbox: [number, number, number, number],
  label: string,
  meshGeometry?: (id: string) => SceneMeshGeometry | null,
): ScenePlacement | null {
  const cam = usableCamera(camera)
  const box = usableBox(bbox)
  if (!cam || !box || !scene) return null
  const targets = targetsFor(scene, meshGeometry)
  if (targets.planes.length === 0 && targets.meshes.length === 0 && targets.volumes.length === 0) return null
  const [x0, y0, x1, y1] = box
  const origin = cam.position
  const rays: Ray[] = []
  const standing = isFreeStanding(label)
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 3; i++) {
      const dir = cameraRay(cam, x0 + SAMPLE_FRACTIONS[i]! * (x1 - x0), y0 + SAMPLE_FRACTIONS[j]! * (y1 - y0))
      rays.push({ i, j, dir, hit: castRay(targets, origin, dir, MIN_DEPTH_M, MAX_DEPTH_M, standing) })
    }
  }
  const landed = rays.filter((r): r is Ray & { hit: SceneRayHit } => r.hit !== null)
  if (landed.length === 0) return null
  const centre = rays[4]!
  const hitTag = centre.hit?.tag ?? null

  // 2. Adopt the scene object most of the rays land on, when its tag is the label's.
  const votes = new Map<string, number>()
  for (const ray of landed) if (ray.hit.objectId) votes.set(ray.hit.objectId, (votes.get(ray.hit.objectId) ?? 0) + 1)
  let chosen: string | null = null
  for (const [id, count] of votes) {
    const leader = chosen === null ? 0 : votes.get(chosen)!
    if (count > leader || (count === leader && id === centre.hit?.objectId)) chosen = id
  }
  if (chosen !== null && votes.get(chosen)! >= ADOPT_MIN_RAYS) {
    const object = targets.objects.get(chosen)
    if (object && sceneTagMatchesLabel(object.tag, label)) {
      const obb: ObjectBox = { center: { ...object.box.center }, rotation: { ...object.box.rotation }, size: { ...object.box.size }, basis: object.box.basis }
      return {
        worldPos: { ...obb.center },
        worldRot: { ...obb.rotation },
        placement: object.kind === 'volume' ? 'scene-volume' : 'scene-mesh',
        sceneObjectId: object.id,
        obb,
        distanceM: length(sub(obb.center, origin)),
        hitTag,
      }
    }
  }

  // 3. Estimate a box from the 2D box at a distance.
  const tanY = Math.tan((cam.fovYDeg * Math.PI) / 360)
  const tanX = cam.aspect * tanY
  // Width and height in the image plane scale with optical depth. Slant range
  // exaggerates any off-axis detection, especially the bottom row on a floor.
  const opticalAxis = rotate(cam.quaternion, { x: 0, y: 0, z: -1 })
  const sized = (point: Vec3) => {
    const r = dot(sub(point, origin), opticalAxis)
    return { w: 2 * r * tanX * (x1 - x0), h: 2 * r * tanY * (y1 - y0) }
  }
  const centreDir = centre.dir
  const right = rotate(cam.quaternion, { x: 1, y: 0, z: 0 })
  const facingCamera = yawQuatFacing(right) ?? yawQuatFacing(scale(centreDir, -1)) ?? { x: 0, y: 0, z: 0, w: 1 }
  const estimate = (center: Vec3, rotation: Quat, size: Vec3, kind: SceneTargetKind): ScenePlacement => {
    const obb: ObjectBox = { center, rotation, size, basis: 'bbox-at-distance' }
    const rejected = fitRoom(obb, origin, targets, scene.ceilingY)
      ? proposalConflict(label, obb, landed.map(ray => ray.hit), targets)
      : 'outside-room'
    return {
      worldPos: { ...center }, worldRot: { ...rotation }, placement: placementOf(kind), obb,
      distanceM: length(sub(center, origin)), hitTag, ...(rejected ? { rejected } : {}),
    }
  }

  // 3a. Standing on a support that a ray of the bottom row lands on.
  // A floor ray through empty space behind a foreground face must not
  // relocate the detection onto the background. Compare ranges along a
  // common optical axis so a low or wide box does not bias the result.
  const centreFace = centre.hit && Math.abs(centre.hit.normal.y) <= WALL_MAX_NORMAL_Y ? centre.hit : null
  const supports = landed.filter((r) => r.j === 2 && r.hit.normal.y >= SUPPORT_MIN_NORMAL_Y &&
    (!centreFace || r.hit.distance * dot(r.dir, centreDir) <= centreFace.distance + .08))
  if (supports.length > 0) {
    const middle = supports.find((r) => r.i === 1)
    const base = middle ?? supports.slice().sort((a, b) => a.hit.distance - b.hit.distance)[supports.length >> 1]!
    const { w, h } = sized(base.hit.point)
    const depth = Math.min(w, h)
    const forward = normalize({ x: centreDir.x, y: 0, z: centreDir.z }) ?? { x: 0, y: 0, z: -1 }
    const front = add(base.hit.point, scale(forward, depth / 2))
    if (targets.floorY !== null && base.hit.point.y - targets.floorY > OWN_TOP_MIN_M && sceneTagMatchesLabel(base.hit.tag, label)) {
      // The surface is the object's own top (a table seen from above, its top a plane with the table's tag): the box runs
      // from it down to the floor rather than standing on it.
      const height = base.hit.point.y - targets.floorY
      return estimate({ x: front.x, y: targets.floorY + height / 2, z: front.z }, facingCamera, { x: w, y: height, z: depth }, base.hit.kind)
    }
    return estimate(add(front, scale(UP, h / 2)), facingCamera, { x: w, y: h, z: depth }, base.hit.kind)
  }

  // 3b. Against a wall the centre ray lands on.
  const wall = centre.hit && Math.abs(centre.hit.normal.y) <= WALL_MAX_NORMAL_Y ? centre.hit : null
  if (wall) {
    const out = normalize({ x: wall.normal.x, y: 0, z: wall.normal.z }) ?? wall.normal
    const { w, h } = sized(wall.point)
    // A foreground triangle is the near face of a free-standing thing.
    // A mounted item instead sits proud of its supporting surface.
    const front = wall.kind === 'mesh' && standing
    const depth = front ? Math.min(w, h) : Math.min(w, h, WALL_OBJECT_DEPTH_M)
    const rotation = yawQuatFacing(cross(UP, out)) ?? facingCamera
    return estimate(add(wall.point, scale(out, front ? -depth / 2 : depth / 2)), rotation, { x: w, y: h, z: depth }, wall.kind)
  }

  // 3c. At the median hit along the centre ray.
  const r = median(landed.map((ray) => ray.hit.distance * dot(ray.dir, centreDir)))
  const center = add(origin, scale(centreDir, r))
  const { w, h } = sized(center)
  if (targets.floorY !== null && center.y - h / 2 < targets.floorY) center.y = targets.floorY + h / 2
  return estimate(center, facingCamera, { x: w, y: h, z: Math.min(w, h) }, majorityKind(landed.map((ray) => ray.hit)))
}
