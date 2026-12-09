/**
 * The Add object tool in the 3D view: while it is on, a click on a scanned surface (a mesh, a floor or table-top plane,
 * a detection box or the point cloud) gives the point a new object is placed at, raycast the way MeasureTool raycasts
 * (./measure.ts). A click on nothing falls back to the selected scan's floor, so a sparse phone scan can still take an
 * object where the person points. The viewer asks for the name and saves the object (EditPatch.create).
 *
 * The room's planes and meshes are drawn see-through around the objects (src/export/scene-gltf.ts), and the camera
 * usually looks in from outside the room, above it (fitCamera). So the near wall, the ceiling and the outside of the
 * room mesh lie in front of what the person clicks: the ray passes through them, as SceneEditor.pick lets a pick
 * through (./editor.ts). A plane takes the object only when it is a floor or a raised surface seen from above.
 */
import * as THREE from 'three'
import { objectRenderable } from './editor.ts'
import { sceneNodeOf, sceneNodeTag } from './scene-nodes.ts'

const POINTS_THRESHOLD = 0.06

/** Room planes with these tags never take an object, whichever way they face. */
const NOT_STOOD_ON: ReadonlySet<string> = new Set(['wall', 'ceiling', 'door', 'window'])

/** How near to straight up a plane's normal must be for an object to stand on it: within about 45 degrees. */
const MIN_UP = 0.7

export interface SurfaceHit {
  /** The point hit, in world (scene) coordinates. */
  point: THREE.Vector3
  object: THREE.Object3D
}

/**
 * Whether a new object can stand where the ray hit: on anything that is not the room's structure (a detection, a
 * scanned mesh, the points), or on a room plane that is not a wall, ceiling, door or window and whose face looks up and
 * at the camera. A plane's faces look along its normal (src/export/scene-gltf.ts; the Unity app writes the same), so a
 * wall seen from outside the room, a ceiling seen from above and a floor seen from below all face away. The room
 * mesh is never stood on: seen from outside, its first hit is its outside.
 */
export function takesNewObject(hit: THREE.Intersection, rayDirection: THREE.Vector3): boolean {
  const structure = sceneNodeOf(hit.object)
  if (!structure) return true
  if (structure.type === 'xr_mesh') return false
  const tag = sceneNodeTag(structure)
  if (tag && NOT_STOOD_ON.has(tag)) return false
  if (!hit.face) return false
  const normal = hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld))
  return normal.dot(rayDirection) < 0 && normal.y >= MIN_UP
}

export class AddObjectTool {
  private _active = false
  private readonly _raycaster = new THREE.Raycaster()
  // A plain field, not a parameter property: Node runs this module's tests by stripping its types.
  private readonly getScene: () => THREE.Scene | null

  constructor(getScene: () => THREE.Scene | null) {
    this.getScene = getScene
    this._raycaster.params.Points = { threshold: POINTS_THRESHOLD }
  }

  get active(): boolean {
    return this._active
  }

  setActive(on: boolean): void {
    this._active = on
  }

  /** The ray under normalised device coordinates (-1…1, top +1). */
  rayAt(ndx: number, ndy: number, camera: THREE.Camera): THREE.Ray {
    this._raycaster.setFromCamera(new THREE.Vector2(ndx, ndy), camera)
    return this._raycaster.ray.clone()
  }

  /**
   * The nearest drawn surface under the cursor that a new object can stand on (takesNewObject), or null. `excluded` is
   * passed over (the gizmo's helper).
   */
  surfaceAt(ndx: number, ndy: number, camera: THREE.Camera, excluded: THREE.Object3D | null = null): SurfaceHit | null {
    const scene = this.getScene()
    if (!scene) return null
    this._raycaster.setFromCamera(new THREE.Vector2(ndx, ndy), camera)
    const hits = this._raycaster.intersectObjects(scene.children, true)
    for (const hit of hits) {
      const object = hit.object
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Points)) continue
      if (!objectRenderable(object) || object.name.startsWith('measure-')) continue
      if (excluded && within(object, excluded)) continue
      if (!takesNewObject(hit, this._raycaster.ray.direction)) continue
      return { point: hit.point.clone(), object }
    }
    return null
  }
}

/**
 * Where `ray` (world) meets the horizontal floor of a scan at height `floorY` in its own frame, as a scan-frame point.
 * Null when the ray runs parallel to it or away from it.
 */
export function rayOnScanFloor(ray: THREE.Ray, root: THREE.Object3D, floorY: number): THREE.Vector3 | null {
  root.updateMatrixWorld(true)
  const toScan = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const local = ray.clone().applyMatrix4(toScan)
  const hit = local.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -floorY), new THREE.Vector3())
  return hit
}

function within(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = obj; node; node = node.parent) {
    if (node === root) return true
  }
  return false
}

/** How far from a photo's camera a tag placed by pointing at the photo may land (wave 25, ticket 0007). */
export const PHOTO_TAG_MAX_M = 6

/** Where a ray from a photo's camera met its scan's mesh: the point in the scan frame, and how far it is from the camera. */
export interface ScanMeshHit {
  point: THREE.Vector3
  distanceM: number
  object: THREE.Object3D
}

/**
 * Where a ray in a scan's own frame (a photo's camera ray, `frameRay` in src/shared/frame-projection.ts) first meets a
 * drawn mesh of that scan: the scan is `root`, whose placement takes the ray into the scene. Only meshes under `root`
 * count, so a scan placed over another is not tagged through it; points do not (a sparse cloud would put the tag on
 * whichever point the ray happens to graze), and neither do `excluded` (the photos' own frustums and planes, the gizmo)
 * or a hidden node. Unlike `surfaceAt`, a wall or a ceiling takes the tag: the photo's camera stood in the room, so the
 * first surface along its ray is the one it saw.
 *
 * Null when that first mesh is further than `maxM` from the camera, or there is none: the caller refuses rather than
 * guessing a distance.
 */
export function scanMeshAlong(
  root: THREE.Object3D,
  ray: { origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } },
  excluded: readonly THREE.Object3D[] = [],
  maxM = PHOTO_TAG_MAX_M,
): ScanMeshHit | null {
  root.updateMatrixWorld(true)
  const origin = new THREE.Vector3(ray.origin.x, ray.origin.y, ray.origin.z)
  const raycaster = new THREE.Raycaster(
    origin.clone().applyMatrix4(root.matrixWorld),
    new THREE.Vector3(ray.direction.x, ray.direction.y, ray.direction.z).transformDirection(root.matrixWorld),
  )
  for (const hit of raycaster.intersectObject(root, true)) {
    const object = hit.object
    if (!(object instanceof THREE.Mesh)) continue
    if (!objectRenderable(object) || object.name.startsWith('measure-')) continue
    if (excluded.some((skip) => within(object, skip))) continue
    const point = root.worldToLocal(hit.point.clone())
    const distanceM = point.distanceTo(origin)
    return distanceM <= maxM ? { point, distanceM, object } : null
  }
  return null
}
