/**
 * Spatial resolver — converts VLM bounding boxes into 3D world positions.
 *
 * For each detection:
 *   1. Compute the bbox centroid in pixel space
 *   2. Normalise to 0–1 screen coords (matching XR8.XrController.hitTest convention)
 *   3. Place it, by the first tier that answers (each records its `placement`):
 *        0. the runtime's scene, when the provider has one (`provider.sceneGraph`): the capture camera's rays
 *           through the box against planes, meshes and volumes (./scene-raycast.ts) → 'scene-volume' |
 *           'scene-mesh' | 'scene-plane', with `sceneObjectId` and `obb` when it gives them. On a scene of
 *           ARCore's planes alone its estimate waits until tiers 1 to 3 have missed (sceneEstimateWaits)
 *        1. the live hit-test, while the phone is still where it captured → 'hit-test'
 *        2. the asynchronous hit-test (WebXR, native) → 'hit-test'
 *        3. the capture ray against the point cloud → 'point-cloud'
 *        4. 2 m along the capture ray, or straight ahead → 'fallback'
 *   4. Normalise the model's words about the object (`attributes`) into `facts` (src/shared/object-facts.ts),
 *      each with the source 'vision'; an adopted scene object adds what the runtime measured (source 'measured')
 *   5. Deduplicate (mergeDetections): a later sighting of the same object updates the record it matches instead of
 *      adding one, and never replaces what a person set (label, description, facts). One that found a surface takes
 *      the place of the 'fallback' position it matches
 *
 * For the WebXR provider, hitTest() is synchronous but returns null —
 * the caller must pass an async hitTestFn override in that case.
 */
import * as THREE from 'three'
import { epochOf } from '../ar/frame-epoch.ts'
import type { ARProvider, Pose, HitResult, SceneCapability } from '../ar/provider.ts'
import type { RawDetection } from '../inference/prompt.ts'
import type { PointCloud } from '../scene/pointcloud.ts'
import type {
  DetectionObservation, LabelSource, ObjectBox, ObjectFacts, ObjectFactSources, ObjectOrigin, ObjectPlacement,
  SceneGraphSummary, Vec3,
} from '../world/types.ts'
import type { FactsWithSources } from '../shared/object-facts.ts'
import { MAX_DEPTH_M, MIN_DEPTH_M } from '../shared/panoptic_lift.ts'
import { factsFromBox, isFactsEmpty, mergeFacts, normalizeFacts, sourcesFor } from '../shared/object-facts.ts'
import { defaultCategoryForTag, normalizeSceneLabel } from '../shared/scene-labels.ts'
import { newObjectId } from '../shared/object-id.ts'
import { placeDetectionOnScene } from './scene-raycast.ts'
import type { SceneCaptureCamera, ScenePlacement } from './scene-raycast.ts'

// Widened from 0.3 m: hit-test/raycast noise and viewing-angle differences
// commonly place the same real object 0.3-0.4 m apart across two captures,
// which was defeating dedup outright. Still a fixed radius, not adaptive to
// object size. Kept below 0.5 m deliberately — the existing "highly cluttered
// environment" test (tests/e2e-suite.spec.ts, Test 34) treats two same-label
// objects 0.5 m apart as genuinely distinct, and that's a real constraint on
// how far this can be pushed without merging separate furniture.
const DEDUP_RADIUS_M = 0.4
const FALLBACK_DEPTH_M = 2.0

/**
 * Furthest a hit-test result may be from the camera and still be believed, in
 * metres.
 *
 * The acceptance test below used to have a floor (`dist >= 0.3`) and no
 * ceiling, which made it strictly more permissive than its own fallback:
 * `raycastPointCloud()` bounds depth to `maxDepth = 5.0`, and
 * `FALLBACK_DEPTH_M` is 2.0, yet an unbounded SLAM hit was taken at face
 * value. On a sparsely-tracked room scan that produced detections 18-26 m out
 * — a sofa recorded 23 m away and a monitor 4.7 m in the air — because 8th
 * Wall will happily return a distant or degenerate feature when the local map
 * is thin.
 *
 * Matched to `raycastPointCloud()`'s existing `maxDepth` so the primary path
 * and its fallback agree on what counts as a plausible distance. Rejecting
 * here is not fatal: the caller falls through to the async hit-test, then the
 * point-cloud raycast, then the camera-relative fallback.
 *
 * A room-scale bound by construction, adopted by decision rather than
 * measurement (ticket 0006 closed unrun). Scanning a space genuinely deeper
 * than this needs it raised, and that should be a deliberate change rather
 * than a silent default. It is the panoptic lift's depth window's far edge,
 * `MAX_DEPTH_M` in src/shared/panoptic_lift.ts, which was lifted from here:
 * one number, in one place (FN-041).
 *
 * **Revisit when:** legitimate far detections start disappearing in a large
 * space. The rejection is logged with the measured distance, so the log says
 * plainly whether this bound is the reason.
 */
const MAX_HIT_DISTANCE_M = MAX_DEPTH_M

/** Nearest a hit-test result may be to the camera and still be believed, in metres. */
const MIN_HIT_DISTANCE_M = 0.3

export interface ViewSize {
  width: number
  height: number
}

export interface WorldDetection extends RawDetection {
  detectionId: string
  /**
   * The object's stable id across exports and uploads (src/shared/object-id.ts): minted when it is first seen and kept by
   * every merge. Absent on a detection recorded before it existed; the store gives it one when it is next saved.
   */
  objectId?: string
  observations: DetectionObservation[]
  lastSeenAt: number
  worldPos: { x: number; y: number; z: number }
  worldRot: { x: number; y: number; z: number; w: number }
  /**
   * The first sighting's time on the clock of whatever made it: the camera frame's for a photo's find (milliseconds since
   * the page started in 8th Wall and WebXR, seconds on the device's own clock in the phone apps), Date.now() for a tag
   * placed by hand or an object of the room setup. sharePhoto tells one photo's sightings from another's by it, so it
   * stays the camera's. It is no time of day and orders nothing across sources: `foundAt` does.
   */
  captureTimestamp: number
  /**
   * When the thing was found, in milliseconds on the wall clock (Date.now()): when the photo that found it was taken, when
   * a person placed it or when the room setup gave it. A merge keeps the earlier of the two (withSightings). Absent on a
   * record made before it existed: read it through detectionFoundAt (src/ui/detection-facts.ts), which knows what such a
   * record holds.
   */
  foundAt?: number
  /** Sequential index of the capture event that produced this detection (1-based) */
  captureIndex?: number
  /** Physical facts in Companion Memory's names and units (src/shared/object-facts.ts normalises `attributes` into these). */
  facts?: ObjectFacts
  /** Where each fact came from; a 'user' fact is never replaced by a later capture. */
  factSources?: ObjectFactSources
  /** The vision model's label, kept when a person relabels the object; matching later captures uses it. */
  aiLabel?: string
  labelSource?: LabelSource
  /**
   * Who wrote the description shown now. Absent or 'vision' is the model's, which a more confident sighting may
   * replace; 'user' is a person's, which no capture replaces (mergeDetections).
   */
  descriptionSource?: LabelSource
  /** Absent means 'vision' (every detection made before this field existed). */
  origin?: ObjectOrigin
  placement?: ObjectPlacement
  /** The scene object (SceneVolume or SceneMesh id) this detection was adopted onto. */
  sceneObjectId?: string
  /** A measured box (scene volume or mesh) or an estimate from the 2D box at the hit distance. */
  obb?: ObjectBox
  /**
   * Only while `placement` is 'fallback': where the camera was. `worldPos` is 2 m from here along the ray the object
   * was seen on (straight ahead for a capture with no camera model), a depth nothing measured, so a later sighting on a
   * surface is matched to that line (mergeDetections). Stays on the device: the export does not carry it.
   */
  seenFrom?: Vec3
}

/** Async hit-test override for WebXR (which needs a frame context) */
export type AsyncHitTestFn = (x: number, y: number) => Promise<HitResult | null>

export interface ResolveOptions {
  provider: ARProvider
  /** Pass WebXRProvider.hitTestAsync when using WebXR */
  asyncHitTest?: AsyncHitTestFn
  /** Current camera pose — used to estimate world pos when hit test returns nothing */
  cameraPose?: Pose
  /**
   * Three.js PerspectiveCamera built from the capture-time SLAM pose + intrinsics.
   * When provided, the resolver casts a proper frustum ray from the camera through
   * the bbox NDC.
   */
  captureCamera?: THREE.PerspectiveCamera
  /** Dimensions of the image sent to inference, or the same aspect before downscale. */
  imageSize?: ViewSize
  /** Dimensions of the live AR viewport receiving XR hit-tests. */
  viewportSize?: ViewSize
  /** Accumulated point cloud from room scanning, used for raycasting fallback */
  pointCloud?: PointCloud
  /** The frame epoch the photo was taken in (CaptureResult.frameEpoch). The provider's current one when absent. */
  frameEpoch?: number
  sessionId?: string
  /**
   * When the photo was taken, in milliseconds on the wall clock (CaptureResult.capturedAt): every detection resolved from
   * it was found then (WorldDetection.foundAt). The time of the call when absent.
   */
  foundAt?: number
}

/**
 * Resolve raw detections to world positions.
 * Returns an array of WorldDetection — may be shorter than `detections`
 * if some hit-tests return no result.
 */
function ensureValidRotation(q: any): { x: number; y: number; z: number; w: number } {
  if (!q) return { x: 0, y: 0, z: 0, w: 1 }

  // Extract values, checking standard properties (x, y, z, w), private fields (_x, _y, _z, _w), and arrays
  let x = typeof q.x === 'number' ? q.x : (typeof q._x === 'number' ? q._x : (Array.isArray(q) ? q[0] : undefined))
  let y = typeof q.y === 'number' ? q.y : (typeof q._y === 'number' ? q._y : (Array.isArray(q) ? q[1] : undefined))
  let z = typeof q.z === 'number' ? q.z : (typeof q._z === 'number' ? q._z : (Array.isArray(q) ? q[2] : undefined))
  let w = typeof q.w === 'number' ? q.w : (typeof q._w === 'number' ? q._w : (Array.isArray(q) ? q[3] : undefined))

  // If any values are missing, non-numeric, or null, use default identity quaternion parts
  if (x === undefined || x === null || isNaN(x)) x = 0
  if (y === undefined || y === null || isNaN(y)) y = 0
  if (z === undefined || z === null || isNaN(z)) z = 0
  if (w === undefined || w === null || isNaN(w)) w = 1

  const lenSq = x * x + y * y + z * z + w * w
  // If quaternion has zero/near-zero length or is invalid, return identity quaternion
  if (lenSq < 0.001 || isNaN(lenSq)) {
    return { x: 0, y: 0, z: 0, w: 1 }
  }

  const len = Math.sqrt(lenSq)
  return { x: x / len, y: y / len, z: z / len, w: w / len }
}

/** A hit-test/fallback position is only usable once every axis is a real, finite number. */
function isFiniteVec3(p: { x: number; y: number; z: number } | null | undefined): p is { x: number; y: number; z: number } {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
}

/**
 * Tier 3: the cloud point most nearly on the capture ray, inside a fixed 0.25 m cylinder and the 0.5-5.0 m depth window,
 * says how far away the thing is. The thing itself is put on the ray: that is where it was seen, and the point can be on
 * something up to 0.25 m beside it (#960). Only points of the photo's own frame epoch count: coordinates do not carry over.
 *
 * Not `liftSegment` (src/shared/panoptic_lift.ts), which places a panoptic segment from the same kind of cloud, and the
 * two are not one policy with two copies (FN-041). This one always answers when any point is near the ray, and the most
 * collinear point wins; `liftSegment` sizes its cone from the segment's area, takes the nearest depth cluster with enough
 * points as the surface, and abstains when none qualifies or two disagree. On a cloud with a stray point near the camera
 * in front of a real surface they give different answers, and on a sparse cloud this answers where `liftSegment` does not
 * (tests/unit/node/wp-capture-core-resolver-lift.test.ts shows both). What they share is the depth window, which is
 * `liftSegment`'s constants. Moving this tier onto `liftSegment` would change where live detections land and how many
 * fall to the 2 m fallback below, which no measurement on this tier's inputs has looked at: an owner decision, not a
 * refactor.
 */
function raycastPointCloud(
  ray: THREE.Raycaster,
  pointCloud: PointCloud,
  epoch: number,
  maxDistanceToRay = 0.25, // 25 cm tolerance
  minDepth = MIN_DEPTH_M,
  maxDepth = MAX_DEPTH_M
): { position: { x: number; y: number; z: number } } | null {
  const pts = pointCloud.toFloat32Array()
  const epochs = pointCloud.toEpochArray?.()
  const count = pointCloud.count
  if (count === 0) return null

  let bestDepth: number | null = null
  let bestDistToRay = Infinity

  const rayOrigin = ray.ray.origin
  const rayDir = ray.ray.direction

  for (let i = 0; i < count; i++) {
    if (epochs && epochs[i] !== epoch) continue
    const px = pts[i * 3]
    const py = pts[i * 3 + 1]
    const pz = pts[i * 3 + 2]

    // Calculate projection of point onto ray
    // v = p - origin
    const vx = px - rayOrigin.x
    const vy = py - rayOrigin.y
    const vz = pz - rayOrigin.z

    // depth along the ray (dot product)
    const depth = vx * rayDir.x + vy * rayDir.y + vz * rayDir.z
    if (depth < minDepth || depth > maxDepth) continue

    // perpendicular distance to ray
    // perp = v - depth * dir
    const perpx = vx - depth * rayDir.x
    const perpy = vy - depth * rayDir.y
    const perpz = vz - depth * rayDir.z
    const distToRay = Math.sqrt(perpx * perpx + perpy * perpy + perpz * perpz)

    if (distToRay < maxDistanceToRay) {
      if (distToRay < bestDistToRay) {
        bestDistToRay = distToRay
        bestDepth = depth
      }
    }
  }

  if (bestDepth === null) return null
  const { x, y, z } = ray.ray.at(bestDepth, new THREE.Vector3())
  return { position: { x, y, z } }
}

function pointOnCaptureRay(
  cx: number,
  cy: number,
  camera: THREE.PerspectiveCamera,
  depth = FALLBACK_DEPTH_M,
): { x: number; y: number; z: number } {
  const ndc = new THREE.Vector2(cx * 2 - 1, -(cy * 2 - 1))
  const ray = new THREE.Raycaster()
  ray.setFromCamera(ndc, camera)
  const point = ray.ray.origin.clone().add(ray.ray.direction.clone().multiplyScalar(depth))
  return { x: point.x, y: point.y, z: point.z }
}

/**
 * Convert a VLM bbox point from captured-image coordinates into live viewport
 * coordinates, assuming the feed is cover-cropped to fill the window: when the
 * captured camera frame has a different aspect ratio than the viewport, the
 * visual feed is effectively cropped. This is the window mapping. A provider
 * that frames its camera differently supplies its own (see
 * {@link ImageHitTestContract}), and this is the fallback for a provider that
 * does not.
 */
export function imagePointToViewportPoint(
  x: number,
  y: number,
  imageSize: ViewSize | undefined,
  viewportSize: ViewSize | undefined,
): { x: number; y: number } {
  if (!imageSize || !viewportSize) return { x, y }
  const iw = imageSize.width
  const ih = imageSize.height
  const vw = viewportSize.width
  const vh = viewportSize.height
  if (![iw, ih, vw, vh].every((n) => Number.isFinite(n) && n > 0)) return { x, y }

  const scale = Math.max(vw / iw, vh / ih)
  const displayedW = iw * scale
  const displayedH = ih * scale
  const offsetX = (vw - displayedW) / 2
  const offsetY = (vh - displayedH) / 2
  return {
    x: (x * iw * scale + offsetX) / vw,
    y: (y * ih * scale + offsetY) / vh,
  }
}

/**
 * A provider's own answer to "where does a point on the captured image sit, in
 * the coordinates my hit-test takes?" Each AR runtime frames its camera
 * differently, so the mapping belongs to the provider. 8th Wall under `contain`
 * (its default) puts the whole camera frame on the canvas and its hit-test takes
 * canvas coordinates, so the point is unchanged. Under `cover`, and for WebXR,
 * the window cover-crop applies.
 */
export interface ImageHitTestContract {
  imagePointToHitTestPoint(
    x: number,
    y: number,
    imageSize: ViewSize | undefined,
    viewportSize: ViewSize | undefined,
  ): { x: number; y: number }
}

/**
 * The point a provider's hit-test, and the capture-camera ray, should use for an
 * image-normalised point. A provider with no contract of its own gets the window
 * cover-crop, which is the mapping this resolver has always used.
 */
function hitTestPointFor(
  provider: ARProvider,
  x: number,
  y: number,
  imageSize: ViewSize | undefined,
  viewportSize: ViewSize | undefined,
): { x: number; y: number } {
  const contract = provider as ARProvider & Partial<ImageHitTestContract>
  if (typeof contract.imagePointToHitTestPoint === 'function') {
    return contract.imagePointToHitTestPoint(x, y, imageSize, viewportSize)
  }
  return imagePointToViewportPoint(x, y, imageSize, viewportSize)
}

/**
 * The inverse of {@link imagePointToViewportPoint}: a live viewport
 * coordinate back into the captured image's own coordinates.
 *
 * Wave 09 ticket 0007 needs this direction. A calibration tap is normalised
 * against the **canvas**, but the reference photo it is drawn on is the
 * **camera frame**, and the two do not share an aspect ratio — the feed is
 * cover-cropped to fill the screen, so the stored image contains strictly more
 * than the user saw. Storing the raw canvas coordinate and drawing it over the
 * photo would put the crosshair off the tapped feature by however much the
 * crop removed, and a crosshair that points at the wrong spot is worse than
 * none: the user would still trust it.
 *
 * Lives beside its forward direction rather than in the calibration module so
 * there is one owner of the cover-crop convention (ADR 0001). The pair
 * round-trips: mapping a point through both returns it unchanged.
 *
 * Note the result is deliberately **not** clamped to 0..1. A viewport point
 * always lies inside the cover-cropped image, so an out-of-range result means
 * the caller passed sizes that do not describe this frame — better surfaced by
 * a validator than silently pinned to an edge.
 */
export function viewportPointToImagePoint(
  x: number,
  y: number,
  imageSize: ViewSize | undefined,
  viewportSize: ViewSize | undefined,
): { x: number; y: number } {
  if (!imageSize || !viewportSize) return { x, y }
  const iw = imageSize.width
  const ih = imageSize.height
  const vw = viewportSize.width
  const vh = viewportSize.height
  if (![iw, ih, vw, vh].every((n) => Number.isFinite(n) && n > 0)) return { x, y }

  const scale = Math.max(vw / iw, vh / ih)
  const displayedW = iw * scale
  const displayedH = ih * scale
  const offsetX = (vw - displayedW) / 2
  const offsetY = (vh - displayedH) / 2
  return {
    x: (x * vw - offsetX) / (iw * scale),
    y: (y * vh - offsetY) / (ih * scale),
  }
}

/**
 * How far the phone may move, in metres, and still count as where it was. Adopted, not measured (ADR 0005 rule 5): the
 * figure this file has always used for "the live hit-test still casts from the viewpoint the frame was captured at".
 */
const STILL_MAX_SHIFT_M = 0.02

/** How far the phone may turn, in degrees, and still count as where it was. Adopted, not measured; see `STILL_MAX_SHIFT_M`. */
const STILL_MAX_TURN_DEG = 2

/**
 * Whether two camera poses are the same place for this app's purposes: within 2 cm and 2 degrees of each other. The
 * live hit-test casts from the camera's current pose, so once the phone has moved its ray starts from the wrong
 * viewpoint (`resolveDetections`), and a tap's pixel stops being where its marker is in a later picture
 * (src/ar/reference-photo-flow.ts). Quaternions are compared as given, so they must be unit length, as every pose
 * the providers publish is.
 */
export function posesAreStill(a: Pose, b: Pose): boolean {
  const dp = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z)
  const dot = Math.abs(
    a.rotation.x * b.rotation.x + a.rotation.y * b.rotation.y + a.rotation.z * b.rotation.z + a.rotation.w * b.rotation.w,
  )
  const angleDeg = 2 * Math.acos(Math.min(1, dot)) * (180 / Math.PI)
  return dp < STILL_MAX_SHIFT_M && angleDeg < STILL_MAX_TURN_DEG
}

/**
 * True while the phone is still where the frame was captured. The live hit-test casts from
 * the camera's current pose, so once the phone has moved its ray starts from the wrong
 * viewpoint, and only the capture-time paths are valid. Within 2 cm and 2 degrees counts as
 * still.
 */
function stillAtCapturePose(provider: ARProvider, capturePose: Pose | undefined): boolean {
  if (!capturePose || typeof provider.getPose !== 'function') return true
  const now = provider.getPose()
  if (!now?.position || !now.rotation) return true
  return posesAreStill(now, capturePose)
}

// ── Tier 0: the runtime's scene ──────────────────────────────────────────────

/**
 * The scene as it stands, read once per capture. Null when the runtime has none, when it holds no plane, mesh or
 * volume yet, or when reading it throws: the tier is then skipped and the others place the detection as they always did.
 */
function sceneSnapshotOf(sceneGraph: SceneCapability | undefined, provider: ARProvider): SceneGraphSummary | null {
  if (!sceneGraph) return null
  try {
    let scene = sceneGraph.snapshot()
    // NativeScene keeps older tracking frames for export. Their geometry cannot
    // support an observation made after tracking reset, even at the same coordinates.
    if ((scene.source === 'arcore' || scene.source === 'arkit') && provider.getFrameEpoch) {
      const epoch = epochOf(provider)
      const current = (record: { epoch?: number }) => (record.epoch ?? 0) === epoch
      scene = {
        ...scene,
        planes: scene.planes.filter(current),
        volumes: scene.volumes.filter(current),
        meshes: scene.meshes.filter(current),
      }
    }
    const held = (scene?.planes?.length ?? 0) + (scene?.meshes?.length ?? 0) + (scene?.volumes?.length ?? 0)
    return held > 0 ? scene : null
  } catch (err) {
    console.warn('[resolver] the scene could not be read, so the scene tier is skipped:', err)
    return null
  }
}

/**
 * The capture camera as the scene tier takes it: the frame's pose, with the vertical field of view and the aspect of the
 * coordinates the box is given in (see sceneBoxFor). It is the camera tiers 3 and 4 cast through, so tier 0 casts the
 * rays tier 3 would. Null without a capture camera (the frame was taken while the runtime was not tracking), or with one
 * that is not finite.
 */
function sceneCameraOf(camera: THREE.PerspectiveCamera | undefined): SceneCaptureCamera | null {
  if (!camera) return null
  const position = { x: camera.position.x, y: camera.position.y, z: camera.position.z }
  const q = camera.quaternion
  const quaternion = { x: q.x, y: q.y, z: q.z, w: q.w }
  const numbers = [quaternion.x, quaternion.y, quaternion.z, quaternion.w, camera.fov, camera.aspect]
  if (!isFiniteVec3(position) || !numbers.every(Number.isFinite) || camera.fov <= 0 || camera.aspect <= 0) return null
  return { position, quaternion, fovYDeg: camera.fov, aspect: camera.aspect }
}

/**
 * The box in the coordinates the capture camera describes: each corner through the provider's own mapping
 * (hitTestPointFor), the one tiers 1 to 3 use for the centre. Where the provider frames the image the way its camera
 * describes it (8th Wall under contain, the native layer, a headset with a camera model) that is the box unchanged.
 */
function sceneBoxFor(
  provider: ARProvider,
  bbox: [number, number, number, number],
  imageSize: ViewSize | undefined,
  viewportSize: ViewSize | undefined,
): [number, number, number, number] {
  const a = hitTestPointFor(provider, bbox[0], bbox[1], imageSize, viewportSize)
  const b = hitTestPointFor(provider, bbox[2], bbox[3], imageSize, viewportSize)
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)]
}

/** Tier 0's answer for one box, or null when there is none: no hit, a position that is not finite, or a throw. */
function placeOnScene(
  scene: SceneGraphSummary,
  meshLookup: SceneCapability['meshGeometry'] | undefined,
  camera: SceneCaptureCamera,
  box: [number, number, number, number],
  label: string,
): ScenePlacement | null {
  let placed: ScenePlacement | null
  try {
    placed = placeDetectionOnScene(scene, camera, box, label, meshLookup)
  } catch (err) {
    console.warn(`[resolver] scene placement of "${label}" failed, falling through to the hit-test:`, err)
    return null
  }
  if (!placed) return null
  if (!isFiniteVec3(placed.worldPos)) {
    console.warn(`[resolver] scene placement of "${label}" rejected: non-finite position`, JSON.stringify(placed.worldPos))
    return null
  }
  return placed
}

/**
 * Whether tier 0's answer waits until tiers 1 to 3 have missed, and is taken only then, before the 2 m fallback: an
 * estimate (not an adoption) on a scene that holds planes alone, from a runtime that also gives feature points (ARCore,
 * in the Android app). Planes are all such a scene knows, so its rays cannot see the object itself: past a mug on a desk
 * that is not a plane they meet the floor behind it, and the box would stand there, sized for that distance. ARCore's
 * hit test and its feature points (the point cloud) can land on the mug, as they did before the scene tier existed.
 * An adoption, a scene with meshes or volumes (Quest's Space Setup) and any WebXR scene keep tier 0 first: WebXR gives
 * the page no feature points, so its hit test and its point cloud see no more than the room's own surfaces.
 */
function sceneEstimateWaits(scene: SceneGraphSummary, placed: ScenePlacement): boolean {
  if (placed.sceneObjectId && isAdoption(placed)) return false
  if ((scene.meshes?.length ?? 0) > 0 || (scene.volumes?.length ?? 0) > 0) return false
  return scene.source !== 'webxr'
}

/** Whether a box was measured by the runtime (a scene volume, a scene mesh's bounds), not estimated or typed. */
export function isMeasuredBox(box: ObjectBox | null | undefined): boolean {
  return !!box && (box.basis === 'scene-volume' || box.basis === 'scene-mesh')
}

/**
 * What a scene object the runtime measured says about the thing: its box's sides as length, width and height
 * (factsFromBox) and the broad category its tag implies (defaultCategoryForTag), all with the source 'measured'. Tier 0's
 * adoptions use it, and so do the scene's own objects (src/scene/scene-objects.ts), so both say the same of one box.
 */
export function sceneObjectFacts(size: Vec3, tag: string | null | undefined): FactsWithSources {
  const facts: ObjectFacts = { ...factsFromBox(size) }
  const category = defaultCategoryForTag(tag) ?? defaultCategoryForTag(normalizeSceneLabel(tag).tag)
  if (category) facts.category = category
  return { facts, sources: sourcesFor(facts, 'measured') }
}

/** The tag of the scene object a placement adopted, read from the scene it was placed on; else what the centre ray hit. */
function adoptedTag(scene: SceneGraphSummary, placed: ScenePlacement): string | null {
  const id = placed.sceneObjectId
  if (id) {
    const volume = scene.volumes.find((v) => v.id === id)
    if (volume) return volume.semanticLabel
    const mesh = scene.meshes.find((m) => m.id === id)
    if (mesh) return mesh.semanticLabel
  }
  return placed.hitTag ?? null
}

/**
 * A detection's facts: the model's words normalised (`vision`, each with the source 'vision'), and over them what an
 * adopted scene object measured, which outranks an estimate (mergeFacts). Null when there are none.
 */
function captureFacts(
  vision: ObjectFacts,
  placed: ScenePlacement | null,
  scene: SceneGraphSummary | null,
): FactsWithSources | null {
  let out: FactsWithSources = { facts: vision, sources: sourcesFor(vision, 'vision') }
  if (placed && scene && placed.obb && isMeasuredBox(placed.obb)) {
    out = mergeFacts(out, sceneObjectFacts(placed.obb.size, adoptedTag(scene, placed)))
  }
  return isFactsEmpty(out.facts) ? null : out
}

export async function resolveDetections(
  detections: RawDetection[],
  timestamp: number,
  opts: ResolveOptions,
): Promise<WorldDetection[]> {
  const results: WorldDetection[] = []
  const foundAt = opts.foundAt ?? Date.now()
  const liveValid = stillAtCapturePose(opts.provider, opts.cameraPose)
  if (!liveValid) {
    console.log('[resolver] phone moved since capture — live hit-tests skipped, using the capture-time camera')
  }
  const frameEpoch = opts.frameEpoch ?? epochOf(opts.provider)
  // Tier 0's inputs, read once for the whole capture: the scene as it stands now, and the capture camera.
  const sceneGraph = opts.provider.sceneGraph
  const scene = sceneSnapshotOf(sceneGraph, opts.provider)
  const sceneCamera = scene ? sceneCameraOf(opts.captureCamera) : null
  // One stable lookup for the entire batch lets the scene raycaster cache validated triangles.
  const meshLookup = sceneGraph?.meshGeometry?.bind(sceneGraph)

  for (const det of detections) {
    console.log(`[resolver] Resolving object "${det.label}" with bbox:`, JSON.stringify(det.bbox))
    const [x1, y1, x2, y2] = det.bbox
    // Masks can be concave. Keep the full box for sizing and thumbnail capture.
    const pixel = det.maskPoint
    const interior = pixel && pixel[0] >= x1 && pixel[0] <= x2 && pixel[1] >= y1 && pixel[1] <= y2
      && pixel.every(n => Number.isFinite(n) && n >= 0 && n <= 1)
    const imageCx = interior ? pixel[0] : (x1 + x2) / 2
    const imageCy = interior ? pixel[1] : (y1 + y2) / 2
    const mapped = hitTestPointFor(opts.provider, imageCx, imageCy, opts.imageSize, opts.viewportSize)
    const cx = mapped.x
    const cy = mapped.y
    if (cx !== imageCx || cy !== imageCy) {
      console.log('[resolver] image bbox center mapped to viewport:', JSON.stringify({
        image: { x: imageCx, y: imageCy },
        viewport: { x: cx, y: cy },
        imageSize: opts.imageSize,
        viewportSize: opts.viewportSize,
      }))
    }

    let hitPos: { x: number; y: number; z: number } | null = null
    let hitRot = { x: 0, y: 0, z: 0, w: 1 }
    let placement: ObjectPlacement | undefined
    let seenFrom: Vec3 | undefined
    let onScene: ScenePlacement | null = null
    /** Tier 0's estimate on a scene of planes alone, kept until tiers 1 to 3 have missed (sceneEstimateWaits). */
    let sceneEstimate: ScenePlacement | null = null

    // 0. The runtime's scene: the capture camera's rays through the box, against its planes, meshes and volumes.
    // Cast from the capture pose, so it does not need the phone to have stayed still.
    if (scene && sceneCamera && sceneGraph) {
      const placed = placeOnScene(scene, meshLookup, sceneCamera, sceneBoxFor(opts.provider, det.bbox, opts.imageSize, opts.viewportSize), det.label)
      if (placed && sceneEstimateWaits(scene, placed)) {
        sceneEstimate = placed
        console.log(`[resolver] Scene estimate (${placed.placement}) at ${Number(placed.distanceM).toFixed(2)}m kept until the hit test and the point cloud have missed: planes alone cannot see the object`)
      } else if (placed?.rejected) {
        // A conflict with measured geometry must not turn into a new tag at a guessed depth.
        continue
      } else if (placed) {
        onScene = placed
        hitPos = onScene.worldPos
        hitRot = ensureValidRotation(onScene.worldRot ?? opts.cameraPose?.rotation ?? opts.captureCamera?.quaternion)
        placement = onScene.placement
        console.log(`[resolver] Scene placement (${onScene.placement}) at ${Number(onScene.distanceM).toFixed(2)}m:`, JSON.stringify(hitPos))
      }
    }

    // 1. Try synchronous provider hit-testing at centroid (0-1 screen coordinates)
    const syncHit = !hitPos && liveValid ? opts.provider.hitTest(cx, cy) : null
    if (syncHit) {
      let dist = syncHit.distance
      if (dist === undefined || isNaN(dist)) {
        if (opts.cameraPose) {
          const cp = opts.cameraPose.position
          const hp = syncHit.position
          dist = Math.sqrt((cp.x - hp.x) ** 2 + (cp.y - hp.y) ** 2 + (cp.z - hp.z) ** 2)
        } else {
          dist = 1.0
        }
      }
      if (dist >= MIN_HIT_DISTANCE_M && dist <= MAX_HIT_DISTANCE_M) {
        if (isFiniteVec3(syncHit.position)) {
          hitPos = syncHit.position
          hitRot = ensureValidRotation(syncHit.rotation)
          placement = 'hit-test'
          console.log(`[resolver] Centroid hitTest accepted at distance ${dist.toFixed(2)}m:`, JSON.stringify(hitPos))
        } else {
          console.warn('[resolver] Centroid hitTest rejected: non-finite position', JSON.stringify(syncHit.position))
        }
      } else if (dist < MIN_HIT_DISTANCE_M) {
        console.warn(`[resolver] Centroid hitTest rejected: too close to camera (${dist.toFixed(3)}m)`)
      } else {
        console.warn(`[resolver] Centroid hitTest rejected: implausibly far (${dist.toFixed(2)}m > ${MAX_HIT_DISTANCE_M}m) — falling through`)
      }
    }

    // 2. Try asynchronous hit-testing fallback (for WebXR frame context)
    if (!hitPos && liveValid && opts.asyncHitTest) {
      const asyncHit = await opts.asyncHitTest(cx, cy)
      if (asyncHit) {
        let dist = asyncHit.distance
        if (dist === undefined || isNaN(dist)) {
          if (opts.cameraPose) {
            const cp = opts.cameraPose.position
            const hp = asyncHit.position
            dist = Math.sqrt((cp.x - hp.x) ** 2 + (cp.y - hp.y) ** 2 + (cp.z - hp.z) ** 2)
          } else {
            dist = 1.0
          }
        }
        if (dist >= MIN_HIT_DISTANCE_M && dist <= MAX_HIT_DISTANCE_M) {
          if (isFiniteVec3(asyncHit.position)) {
            hitPos = asyncHit.position
            hitRot = ensureValidRotation(asyncHit.rotation)
            placement = 'hit-test'
            console.log(`[resolver] Async hitTest accepted at distance ${dist.toFixed(2)}m:`, JSON.stringify(hitPos))
          } else {
            console.warn('[resolver] Async hitTest rejected: non-finite position', JSON.stringify(asyncHit.position))
          }
        } else if (dist < MIN_HIT_DISTANCE_M) {
          console.warn(`[resolver] Async hitTest rejected: too close to camera (${dist.toFixed(3)}m)`)
        } else {
          console.warn(`[resolver] Async hitTest rejected: implausibly far (${dist.toFixed(2)}m > ${MAX_HIT_DISTANCE_M}m) — falling through`)
        }
      }
    }

    // 3. Try raycasting against the accumulated point cloud
    if (!hitPos && opts.captureCamera && opts.pointCloud) {
      const cam = opts.captureCamera
      const ndc = new THREE.Vector2(cx * 2 - 1, -(cy * 2 - 1))
      const ray = new THREE.Raycaster()
      ray.setFromCamera(ndc, cam)

      const cloudHit = raycastPointCloud(ray, opts.pointCloud, frameEpoch)
      if (cloudHit && isFiniteVec3(cloudHit.position)) {
        hitPos = cloudHit.position
        // Fallback to camera orientation
        hitRot = ensureValidRotation(opts.cameraPose?.rotation)
        placement = 'point-cloud'
        console.log('[resolver] Point cloud raycast hit:', JSON.stringify(hitPos))
      } else if (cloudHit) {
        console.warn('[resolver] Point cloud raycast rejected: non-finite position', JSON.stringify(cloudHit.position))
      }
    }

    // The scene's estimate that waited for tiers 1 to 3: they all missed, and where the capture's rays met the room is a
    // better guess than 2 m along the ray.
    if (!hitPos && sceneEstimate) {
      // Native hit tests and feature points had first refusal on a planes-only scene.
      if (sceneEstimate.rejected) continue
      onScene = sceneEstimate
      hitPos = onScene.worldPos
      hitRot = ensureValidRotation(onScene.worldRot ?? opts.cameraPose?.rotation ?? opts.captureCamera?.quaternion)
      placement = onScene.placement
      console.log(`[resolver] Scene placement (${onScene.placement}) at ${Number(onScene.distanceM).toFixed(2)}m, the hit test and the point cloud having missed:`, JSON.stringify(hitPos))
    }

    // 4. Fallback: place object along its bbox camera ray, or straight ahead
    // when no capture camera is available. These are two independent attempts,
    // not an either/or on which inputs happen to be present — a non-finite
    // bbox-ray candidate (4a) must still fall through to the camera-pose
    // candidate (4b) when cameraPose is also available, same as every earlier
    // tier falls through on an invalid result.
    if (!hitPos && opts.captureCamera) {
      const candidate = pointOnCaptureRay(cx, cy, opts.captureCamera)
      if (isFiniteVec3(candidate)) {
        hitPos = candidate
        hitRot = ensureValidRotation(opts.cameraPose?.rotation ?? opts.captureCamera.quaternion)
        placement = 'fallback'
        const eye = opts.captureCamera.position
        seenFrom = { x: eye.x, y: eye.y, z: eye.z }
        console.warn(`[resolver] Hit test miss for "${det.label}" — using bbox ray fallback:`, JSON.stringify(hitPos))
      } else {
        console.warn(`[resolver] Hit test miss for "${det.label}" — bbox ray fallback produced a non-finite position`)
      }
    }

    if (!hitPos && opts.cameraPose) {
      const p = opts.cameraPose.position
      const q = opts.cameraPose.rotation
      const cameraDir = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w))
      const candidate = {
        x: p.x + cameraDir.x * FALLBACK_DEPTH_M,
        y: p.y + cameraDir.y * FALLBACK_DEPTH_M,
        z: p.z + cameraDir.z * FALLBACK_DEPTH_M,
      }
      if (isFiniteVec3(candidate)) {
        hitPos = candidate
        hitRot = ensureValidRotation(q)
        placement = 'fallback'
        seenFrom = { x: p.x, y: p.y, z: p.z }
        console.warn(`[resolver] Hit test miss for "${det.label}" — using fallback position in front of camera:`, JSON.stringify(hitPos))
      } else {
        console.warn(`[resolver] Hit test miss for "${det.label}" — camera-relative fallback produced a non-finite position`)
      }
    }

    if (!hitPos && !opts.captureCamera && !opts.cameraPose) {
      console.warn(`[resolver] Hit test miss for "${det.label}" and no camera pose — skipping`)
    }

    // Every tier above only assigns hitPos once its candidate passes isFiniteVec3 — this is
    // the single place that catches "no tier produced anything usable" and skips the
    // detection, rather than persisting a NaN/Infinity worldPos that would corrupt dedup
    // bucketing (bucket()/dist() both go silently wrong on non-finite input) and any
    // downstream bounding-box math.
    if (!hitPos) {
      console.warn(`[resolver] No usable position for "${det.label}" — skipping`)
      continue
    }

    console.log(`[resolver] Resolved "${det.label}" to worldPos:`, JSON.stringify(hitPos), 'worldRot:', JSON.stringify(hitRot))

    // The model's words about the object, in Companion Memory's names and units. A word that cannot be read is
    // dropped and logged, never guessed (src/shared/object-facts.ts).
    const normalized = normalizeFacts(det.attributes)
    if (normalized.problems.length > 0) {
      console.log(`[resolver] "${det.label}" facts not kept: ${normalized.problems.join('; ')}`)
    }
    const facts = captureFacts(normalized.facts, onScene, scene)

    const captureIndex = (det as { captureIndex?: number }).captureIndex
    const observation = observationFromDetection(det, hitPos, hitRot, timestamp, opts.sessionId ?? 'local', captureIndex, normalized.facts)
    // The words stay behind: `facts` says what they said, and is the one copy every reader takes.
    const raw: RawDetection = { ...det }
    delete raw.attributes
    results.push({
      ...raw,
      detectionId: `det-${timestamp}-${crypto.randomUUID().slice(0, 8)}`,
      objectId: newObjectId(),
      observations: [observation],
      lastSeenAt: timestamp,
      label: det.label,
      confidence: det.confidence,
      description: det.description,
      bbox: det.bbox,
      worldPos: hitPos,
      worldRot: hitRot,
      captureTimestamp: timestamp,
      foundAt,
      aiLabel: det.label,
      labelSource: 'vision',
      origin: 'vision',
      ...(placement ? { placement } : {}),
      ...(seenFrom ? { seenFrom } : {}),
      ...(onScene?.sceneObjectId ? { sceneObjectId: onScene.sceneObjectId } : {}),
      ...(onScene?.obb ? { obb: onScene.obb } : {}),
      ...(facts ? { facts: facts.facts, factSources: facts.sources } : {}),
    })
  }

  return results
}

/**
 * How far outside a measured box (a scene volume, a scene mesh's bounds) a later sighting may land and still be the
 * object in it, in metres. A hit lands on an object's surface, and a large object's surface is further from its centre
 * than DEDUP_RADIUS_M, so without this a sofa the room setup knows would gain a second record from the first photo of
 * it. Adopted, not measured.
 */
const BOX_MATCH_MARGIN_M = 0.15

/**
 * The label a detection is matched by: the vision model's, which a person's relabel keeps as `aiLabel`, so a relabelled
 * pin goes on absorbing later sightings of its object instead of gaining a duplicate (scan-tags §7c). A record from
 * before `aiLabel` existed has the model's label on its first observation; a scene object or a tag placed by hand has
 * its own first label there.
 */
export function matchLabelOf(det: Pick<WorldDetection, 'label' | 'aiLabel' | 'observations'>): string {
  return det.aiLabel ?? det.observations?.[0]?.label ?? det.label
}

/** Whether a detection was adopted onto a bounded scene object (and so is that object), not only placed on a surface. */
export function isAdoption(det: Pick<WorldDetection, 'placement'>): boolean {
  return det.placement === 'scene-volume' || det.placement === 'scene-mesh'
}

/** Whether any field of a detection came from a person: it was placed by hand, or its label, description or a fact was typed. */
export function reviewedByUser(det: Pick<WorldDetection, 'origin' | 'labelSource' | 'descriptionSource' | 'factSources'>): boolean {
  if (det.origin === 'user' || det.labelSource === 'user' || det.descriptionSource === 'user') return true
  return Object.values(det.factSources ?? {}).includes('user')
}

/**
 * Whether `p` is inside a box the runtime measured, give or take BOX_MATCH_MARGIN_M: where a sighting of the object in
 * the box can land. False for a box that was only estimated.
 */
export function insideMeasuredBox(p: Vec3, box: ObjectBox | null | undefined): boolean {
  return !!box && isMeasuredBox(box) && insideBox(p, box, BOX_MATCH_MARGIN_M)
}

/**
 * Merge a new set of world detections into an existing accumulator. A detection updates an existing record instead of
 * adding one when, in this order:
 *   1. both are the same scene object: it was adopted onto the `sceneObjectId` the record was adopted onto, or that the
 *      record stands for (a scene object, origin 'scene'), whatever the distance and label;
 *   2. their match labels (matchLabelOf) are the same and one lies inside the other's measured box, give or take
 *      BOX_MATCH_MARGIN_M (the sighting inside the record's box, or the record inside the box the sighting was adopted onto);
 *   3. their match labels are the same and it is within DEDUP_RADIUS_M: the nearest such record.
 * A 'fallback' position is a bearing with a made-up depth, so a sighting that found a surface passes over such records
 * in 2 and 3, and also
 *   4. takes in those of its match label that it is another look at (defaultsSeenAgain): it lies within DEDUP_RADIUS_M
 *      of the line the object was seen on (`seenFrom` through `worldPos`), or that line runs through the measured box it
 *      was adopted onto. With no record from 1 to 3, one of them is the record updated, and moves to the surface. The
 *      others are folded into the record updated and are no longer in the result, except one a person wrote on and one
 *      seen in the same photo, which is another object.
 * An update raises the confidence to the higher of the two, appends the observation, and merges the facts by source
 * (mergeFacts: a person's over a measurement over the model's, and at equal rank the more confident sighting's). It
 * never changes the label, never replaces a description a person wrote, and never moves a tag a person placed.
 *
 * Returns a new Map — does not mutate `existing`.
 */
export function mergeDetections(
  existing: Map<string, WorldDetection>,
  incoming: WorldDetection[],
): Map<string, WorldDetection> {
  return mergeWithTargets(existing, incoming).merged
}

/**
 * The key each of `incoming` lands under when mergeDetections merges it into `existing`, in the order of `incoming`: the
 * key of the record it updates, or the new key it is added under. The capture path keys each object's thumbnail and its
 * capture record's detection keys by it, so a sighting that updates a record (a scene object, a tag placed by hand, a
 * relabelled pin) names that record and not a key nothing holds.
 */
export function mergeTargets(existing: Map<string, WorldDetection>, incoming: WorldDetection[]): string[] {
  return mergeWithTargets(existing, incoming).targets
}

/** What one capture does to the records: mergeDetections' result, with where each sighting went and what was folded. */
export interface DetectionMerge {
  merged: Map<string, WorldDetection>
  /** The key each incoming detection landed under, in order (mergeTargets). */
  targets: string[]
  /** Each record folded into another, by its key, and the key of the one that took it in (DetectionStore.upsert). */
  folded: Map<string, string>
}

export function mergeWithTargets(
  existing: Map<string, WorldDetection>,
  incoming: WorldDetection[],
): DetectionMerge {
  const merged = new Map(existing)
  const targets: string[] = []
  const folded = new Map<string, string>()

  for (const det of incoming) {
    const surface = foundSurface(det)
    const defaults = surface ? defaultsSeenAgain(merged, det) : []
    const key = findMatchingKey(merged, det, surface) ?? defaults[0] ?? null
    if (key) {
      let record = mergeSighting(merged.get(key)!, det)
      for (const other of defaults) {
        const extra = merged.get(other)!
        if (other === key || reviewedByUser(extra) || sharePhoto(record, extra)) continue
        record = withSightings(record, extra, extra.observations ?? [])
        merged.delete(other)
        folded.set(other, key)
      }
      merged.set(key, record)
      targets.push(key)
    } else {
      // New unique detection — key by label + position bucket. A record that did not match can still hold that key
      // (one whose label a person changed before `aiLabel` was kept); it is stepped over, never overwritten. A key
      // folded away just now is stepped over too, so `folded` never names a record that is still there.
      const newKey = freeKey(`${det.label}:${bucket(det.worldPos)}`, (k) => merged.has(k) || folded.has(k))
      merged.set(newKey, det)
      targets.push(newKey)
    }
  }

  return { merged, targets, folded }
}

/** `key`, or `key#2`, `key#3`... past each one that is `taken`. */
function freeKey(key: string, taken: (key: string) => boolean): string {
  if (!taken(key)) return key
  for (let n = 2; ; n++) {
    const candidate = `${key}#${n}`
    if (!taken(candidate)) return candidate
  }
}

/** Whether a position is the 2 m default: nothing found where along the capture ray the object is. */
function isDefaultPlaced(det: Pick<WorldDetection, 'placement' | 'origin'>): boolean {
  return det.placement === 'fallback' && det.origin !== 'user'
}

/** Whether a sighting found where its object is, by any tier but the 2 m default. */
function foundSurface(det: Pick<WorldDetection, 'placement'>): boolean {
  return det.placement !== undefined && det.placement !== 'fallback' && det.placement !== 'manual'
}

/** Whether two records were seen in one photo. */
function sharePhoto(a: WorldDetection, b: WorldDetection): boolean {
  const photos = new Set((a.observations ?? []).map((o) => o.captureTimestamp))
  return (b.observations ?? []).some((o) => photos.has(o.captureTimestamp))
}

/**
 * The 2 m default records that `det`, a sighting that found a surface, is another look at (rule 4 of mergeDetections),
 * best first: one a person wrote on, then the nearest to it, by the position or by the line the object was seen on.
 */
function defaultsSeenAgain(map: Map<string, WorldDetection>, det: WorldDetection): string[] {
  const label = matchLabelOf(det)
  const found: Array<{ key: string; reviewed: boolean; off: number }> = []
  for (const [key, record] of map) {
    if (!isDefaultPlaced(record) || matchLabelOf(record) !== label || sharePhoto(record, det)) continue
    const { seenFrom, worldPos } = record
    const off = Math.min(dist(worldPos, det.worldPos), seenFrom ? distanceFromSightLine(det.worldPos, seenFrom, worldPos) : Infinity)
    const boxed = insideMeasuredBox(worldPos, det.obb) || (!!seenFrom && sightLineCrossesBox(seenFrom, worldPos, det.obb))
    if (off < DEDUP_RADIUS_M || boxed) found.push({ key, reviewed: reviewedByUser(record), off })
  }
  return found.sort((a, b) => Number(b.reviewed) - Number(a.reviewed) || a.off - b.off).map((f) => f.key)
}

/**
 * How far `p` is from the ray that leaves `from` through `through`, in metres, over the stretch of it a hit test is
 * believed on. Infinity for a point nearer the camera than that, further, or behind it.
 */
function distanceFromSightLine(p: Vec3, from: Vec3, through: Vec3): number {
  const direction = new THREE.Vector3(through.x - from.x, through.y - from.y, through.z - from.z).normalize()
  const toPoint = new THREE.Vector3(p.x - from.x, p.y - from.y, p.z - from.z)
  const along = toPoint.dot(direction)
  if (!(along >= MIN_HIT_DISTANCE_M && along <= MAX_HIT_DISTANCE_M)) return Infinity
  return toPoint.addScaledVector(direction, -along).length()
}

/** Whether that ray runs through a box the runtime measured, grown by BOX_MATCH_MARGIN_M, as far as a hit is believed. */
function sightLineCrossesBox(from: Vec3, through: Vec3, box: ObjectBox | null | undefined): boolean {
  if (!box || !isMeasuredBox(box)) return false
  const origin = inBoxAxes(from, box)
  const towards = inBoxAxes(through, box)
  if (!origin || !towards) return false
  const half = new THREE.Vector3(box.size.x, box.size.y, box.size.z).multiplyScalar(0.5).addScalar(BOX_MATCH_MARGIN_M)
  const ray = new THREE.Ray(origin, towards.sub(origin).normalize())
  const entry = ray.intersectBox(new THREE.Box3(half.clone().negate(), half), new THREE.Vector3())
  return !!entry && entry.distanceTo(origin) <= MAX_HIT_DISTANCE_M
}

/**
 * One record updated by a later sighting of its object, or by another record of it: the higher confidence, `sightings`
 * appended to its own, the description and facts merged. Its label, position and box stay.
 */
function withSightings(prev: WorldDetection, det: WorldDetection, sightings: DetectionObservation[]): WorldDetection {
  const moreConfident = det.confidence > prev.confidence
  const next: WorldDetection = {
    ...prev,
    confidence: Math.max(prev.confidence, det.confidence),
    description: mergedDescription(prev, det, moreConfident),
    observations: sightings.reduce(appendObservation, prev.observations),
    lastSeenAt: Math.max(prev.lastSeenAt ?? prev.captureTimestamp, det.lastSeenAt ?? det.captureTimestamp),
  }
  // Found when it was first found. Replies to two photos can land in either order and a fold takes in a record that
  // may be older, so the other one can have been found first. A record with no time of its own keeps none.
  if (Number.isFinite(prev.foundAt) && Number.isFinite(det.foundAt) && det.foundAt! < prev.foundAt!) next.foundAt = det.foundAt
  const facts = mergeFacts(factsWithSourcesOf(prev), factsWithSourcesOf(det), moreConfident)
  if (!isFactsEmpty(facts.facts)) {
    next.facts = facts.facts
    next.factSources = facts.sources
  }
  return next
}

/** One record updated by a later sighting of its object. See mergeDetections for what changes and what never does. */
function mergeSighting(prev: WorldDetection, det: WorldDetection): WorldDetection {
  const next = withSightings(prev, det, [observationFromWorldDetection(det)])
  // The sighting's place is the better one in two cases: the record's is the 2 m default and this one found a surface;
  // or the record has no measured box and this one was adopted onto one, the runtime's measurement of the object being
  // a better account of where it is than a hit on its surface. A tag a person placed stays where they put it.
  const better = (isDefaultPlaced(prev) && foundSurface(det)) || (!isMeasuredBox(prev.obb) && isMeasuredBox(det.obb))
  if (better && prev.origin !== 'user') {
    next.worldPos = det.worldPos
    next.worldRot = det.worldRot
    if (det.placement) next.placement = det.placement
    if (det.sceneObjectId) next.sceneObjectId = det.sceneObjectId
    if (det.obb) next.obb = det.obb
    delete next.seenFrom
  }
  return next
}

/**
 * The description a merge keeps: a person's always; the sighting's when the record has none yet (a scene object, a tag
 * placed by hand); otherwise the more confident sighting's, as before.
 */
function mergedDescription(prev: WorldDetection, det: WorldDetection, moreConfident: boolean): string {
  if (prev.descriptionSource === 'user') return prev.description
  const had = (prev.description ?? '').trim() !== ''
  const brings = (det.description ?? '').trim() !== ''
  if (!had) return brings ? det.description : prev.description
  if (!brings) return prev.description
  return moreConfident ? det.description : prev.description
}

function factsWithSourcesOf(det: Pick<WorldDetection, 'facts' | 'factSources'>): FactsWithSources {
  return { facts: det.facts ?? {}, sources: det.factSources ?? {} }
}

/** The facts of a detection that came from `source`. A fact with no recorded source is the model's. */
function factsFromSource(det: Pick<WorldDetection, 'facts' | 'factSources'>, source: 'vision' | 'measured' | 'user'): ObjectFacts {
  const out: ObjectFacts = {}
  if (!det.facts) return out
  for (const [key, value] of Object.entries(det.facts)) {
    if (value === undefined) continue
    const from = det.factSources?.[key as keyof ObjectFacts] ?? 'vision'
    if (from === source) (out as Record<string, unknown>)[key] = value
  }
  return out
}

export function observationFromWorldDetection(det: WorldDetection): DetectionObservation {
  return det.observations?.[0] ?? observationFromDetection(
    det,
    det.worldPos,
    det.worldRot,
    det.captureTimestamp,
    'local',
    det.captureIndex,
    factsFromSource(det, 'vision'),
  )
}

/**
 * One sighting of an object. `facts` are what the model said at this sighting (DetectionObservation.facts), left out
 * when there are none.
 */
export function observationFromDetection(
  det: RawDetection,
  worldPos: { x: number; y: number; z: number },
  worldRot: { x: number; y: number; z: number; w: number },
  captureTimestamp: number,
  sessionId: string,
  captureIndex?: number,
  facts?: ObjectFacts,
): DetectionObservation {
  return {
    observationId: `obs-${captureTimestamp}-${crypto.randomUUID().slice(0, 8)}`,
    sessionId,
    label: det.label,
    confidence: det.confidence,
    description: det.description,
    bbox: det.bbox,
    worldPos,
    worldRot,
    captureTimestamp,
    ...(captureIndex !== undefined ? { captureIndex } : {}),
    ...(facts && !isFactsEmpty(facts) ? { facts } : {}),
  }
}

function appendObservation(
  existing: DetectionObservation[] | undefined,
  incoming: DetectionObservation,
): DetectionObservation[] {
  const observations = existing?.length ? [...existing] : []
  observations.push(incoming)
  if (observations.length <= 50) return observations
  return [observations[0], ...observations.slice(-49)]
}

/**
 * The record `det` is a later sighting of, by the first three rules mergeDetections lists, or null. Among records that
 * match by label, one that shares a measured box with the sighting (either holds the other) wins over one that is only
 * near it, and the nearest wins among each; not just the first one iterated. `skipDefaults` leaves out the records at
 * the 2 m default, which a sighting on a surface matches by rule 4 instead.
 */
function findMatchingKey(map: Map<string, WorldDetection>, det: WorldDetection, skipDefaults: boolean): string | null {
  if (det.sceneObjectId && isAdoption(det)) {
    for (const [key, existing] of map) {
      if (existing.sceneObjectId === det.sceneObjectId && (existing.origin === 'scene' || isAdoption(existing))) return key
    }
  }
  const label = matchLabelOf(det)
  let nearKey: string | null = null
  let nearDist = DEDUP_RADIUS_M
  let boxKey: string | null = null
  let boxDist = Infinity
  for (const [key, existing] of map) {
    if (matchLabelOf(existing) !== label || (skipDefaults && isDefaultPlaced(existing))) continue
    const d = dist(existing.worldPos, det.worldPos)
    if (d < nearDist) {
      nearDist = d
      nearKey = key
    }
    const boxed = insideMeasuredBox(det.worldPos, existing.obb) || insideMeasuredBox(existing.worldPos, det.obb)
    if (boxed && d < boxDist) {
      boxDist = d
      boxKey = key
    }
  }
  return boxKey ?? nearKey
}

/** `p` from the box's centre, in the box's own axes. Null for a point or a box that is not usable. */
function inBoxAxes(p: Vec3, box: ObjectBox): THREE.Vector3 | null {
  const { center, rotation, size } = box
  if (!isFiniteVec3(p) || !isFiniteVec3(center) || !isFiniteVec3(size)) return null
  const q = new THREE.Quaternion(rotation.x, rotation.y, rotation.z, rotation.w)
  if (!Number.isFinite(q.lengthSq()) || q.lengthSq() < 1e-6) return null
  q.normalize().invert()
  return new THREE.Vector3(p.x - center.x, p.y - center.y, p.z - center.z).applyQuaternion(q)
}

/** Whether `p` lies inside `box`, grown by `margin` on every side, in the box's own axes. */
function insideBox(p: Vec3, box: ObjectBox, margin: number): boolean {
  const local = inBoxAxes(p, box)
  if (!local) return false
  const { size } = box
  return Math.abs(local.x) <= size.x / 2 + margin
    && Math.abs(local.y) <= size.y / 2 + margin
    && Math.abs(local.z) <= size.z / 2 + margin
}

function dist(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): number {
  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2)
}

/** Coarse pos bucket for key generation */
export function bucket(p: { x: number; y: number; z: number }): string {
  return `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}`
}
