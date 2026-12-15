/** One camera-to-map convention for the private OpenVPS worker and the in-memory RGB-D solver. */
import type { MarkerCheck } from '../../src/world/marker-check.ts'
import type { Project, Quat, Vec3, VpsMapRevision } from '../../src/world/types.ts'
import { quatFromRotationMatrix, rotationAngleDeg } from '../../src/shared/pose-math.ts'
import {
  ellipsoidalHeightM,
  georeferenceFrameState,
  placeFrameToScene,
  toGeoPoseBasicQuaternion,
} from '../../src/world/georef.ts'
import { enuFromScene, enuToGeodetic } from '../../src/world/enu.ts'
import { frameIdOf } from '../../src/world/frame-generations.ts'
import { poseToMatrix, readJpegDimensions } from '../splat/splat_train_dataset.ts'
import {
  composeSim3,
  invertSim3,
  sim3FromColumnMajor,
  sim3FromRowMajor,
  sim3ToColumnMajor,
  type Sim3,
} from '../register/sim3_chain.ts'

export type Pose = { position: Vec3; rotation: Quat }
export type Match = Pose & { inliers: number; matches: number; reprojectionErrorPx: number }
export interface QueryFrame {
  timestampMs: number
  devicePose: Pose
  intrinsics: { model: 'PINHOLE'; width: number; height: number; fx: number; fy: number; cx: number; cy: number }
  image: { mimeType: 'image/jpeg'; base64: string }
}
export interface Query {
  markerCheck?: MarkerCheck
  requestId?: string
  epoch: number
  frames: QueryFrame[]
  projectId?: string
  placeHint?: string[]
  coarse?: { lat: number; lng: number; accuracyM: number }
}
const validId = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(id)
function validPose(p: Pose) {
  const t = p?.position,
    q = p?.rotation
  return (
    t &&
    q &&
    [t.x, t.y, t.z, q.x, q.y, q.z, q.w].every(Number.isFinite) &&
    Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 0.01
  )
}

/** An image is already upright. EXIF auto-rotation would put the intrinsics in another frame. */
function validImage(f: QueryFrame) {
  const k = f.intrinsics,
    b = f.image?.base64
  if (
    !k ||
    k.model !== 'PINHOLE' ||
    ![k.width, k.height].every(Number.isSafeInteger) ||
    !(k.width > 0 && k.height > 0 && k.width * k.height <= 8_000_000) ||
    ![k.fx, k.fy, k.cx, k.cy].every(Number.isFinite) ||
    !(k.fx > 0 && k.fy > 0 && k.cx >= 0 && k.cy >= 0 && k.cx < k.width && k.cy < k.height) ||
    f.image?.mimeType !== 'image/jpeg' ||
    typeof b !== 'string' ||
    !b.length
  )
    return false
  const buf = Buffer.from(b, 'base64')
  if (buf.toString('base64') !== b || buf.includes(Buffer.from('Exif\0\0')) || buf.at(-2) !== 255 || buf.at(-1) !== 217)
    return false
  const size = readJpegDimensions(buf)
  return size?.w === k.width && size.h === k.height
}

export function queryProblem(q: Query, local = false) {
  if (
    !q ||
    !Array.isArray(q.frames) ||
    q.frames.length < 2 ||
    q.frames.length > 3 ||
    !Number.isSafeInteger(q.epoch) ||
    q.epoch < 0
  )
    return 'Send two or three frames from one tracking epoch.'
  if (q.requestId !== undefined && (!validId(q.requestId) || q.requestId.length > 64)) return 'Invalid request ID.'
  const c = q.coarse
  if (!local && q.projectId === undefined && !q.placeHint && !c) return 'Choose a Place or give a coarse position.'
  if (
    (q.projectId !== undefined && !validId(q.projectId)) ||
    (q.placeHint !== undefined &&
      (!Array.isArray(q.placeHint) || !q.placeHint.length || q.placeHint.length > 3 || !q.placeHint.every(validId))) ||
    (c !== undefined &&
      (!c ||
        ![c.lat, c.lng, c.accuracyM].every(Number.isFinite) ||
        Math.abs(c.lat) > 90 ||
        Math.abs(c.lng) > 180 ||
        c.accuracyM <= 0 ||
        c.accuracyM > 1000))
  )
    return 'Invalid Place selection.'
  const seen = new Set<string>()
  for (const [i, f] of q.frames.entries()) {
    if (
      !f ||
      !Number.isSafeInteger(f.timestampMs) ||
      f.timestampMs < 0 ||
      (i && f.timestampMs - q.frames[i - 1]!.timestampMs < 200) ||
      f.timestampMs - q.frames[0]!.timestampMs > 10000
    )
      return 'Frames must be 200 ms apart or more, within ten seconds.'
    if (!validPose(f.devicePose) || ('epoch' in f && f.epoch !== q.epoch))
      return 'Invalid tracking pose or mixed epochs.'
    if (!validImage(f) || seen.has(f.image.base64))
      return 'Use distinct upright JPEGs without EXIF and matching PINHOLE intrinsics.'
    seen.add(f.image.base64)
  }
  return null
}

export function asMatrix(p: Pose) {
  return sim3FromRowMajor(poseToMatrix(p).flat())!
}
export function asPose(s: Sim3): Pose {
  const [x, y, z] = s.translation
  return { position: { x, y, z }, rotation: quatFromRotationMatrix(s.rotation.flat()) }
}
export function validMatch(m: Match) {
  return (
    validPose(m) &&
    Number.isSafeInteger(m.inliers) &&
    m.inliers >= 0 &&
    Number.isSafeInteger(m.matches) &&
    m.matches >= m.inliers &&
    Number.isFinite(m.reprojectionErrorPx) &&
    m.reprojectionErrorPx >= 0
  )
}

export function oscpRequest(frame: QueryFrame, id: string) {
  const { width, height, fx, fy, cx, cy } = frame.intrinsics
  const timestamp = frame.timestampMs
  return {
    type: 'geopose',
    id,
    timestamp,
    sensors: [{ type: 'camera', id: 'camera' }],
    sensorReadings: {
      cameraReadings: [
        {
          timestamp,
          sensorId: 'camera',
          sequenceNumber: 0,
          imageFormat: 'JPG',
          size: [width, height],
          imageBytes: frame.image.base64,
          params: { model: 'PINHOLE', modelParams: [fx, fy, cx, cy] },
          privacy: {
            dataRetention: [],
            dataAcceptableUse: [],
            dataSanitizationApplied: [],
            dataSanitizationRequested: [],
          },
        },
      ],
    },
  }
}

export interface WorkerAnswer {
  poses?: { pose: { t: Vec3; q: Quat }; frame_ref?: { uuid?: string; coord_convention?: string } }[]
  quality?: { inliers: number; matches: number; reprojectionErrorPx: number }[]
}
export function workerMatch(response: WorkerAnswer, fit: Sim3, revisionId: string): Match | null {
  const picked = response?.poses?.[0],
    pose = picked?.pose,
    quality = response?.quality?.[0]
  // The pinned MapLocalizer derives the frame UUID from the map ID, even for a map with no Earth anchor.
  if (!pose || !quality || picked.frame_ref?.uuid !== revisionId || picked.frame_ref.coord_convention !== 'CV')
    return null
  const raw = {
    position: pose.t,
    rotation: pose.q,
    inliers: quality.inliers,
    matches: quality.matches,
    reprojectionErrorPx: quality.reprojectionErrorPx,
  }
  if (!validMatch(raw)) return null
  // OpenCV camera-to-map, right/down/forward → scene right/up/backward. Never scale a camera basis.
  const camera = composeSim3(fit, asMatrix(raw))
  for (const row of camera.rotation) {
    row[1] = -row[1]!
    row[2] = -row[2]!
  }
  return { ...raw, ...asPose(camera) }
}

/** Provisional pilot cutoffs in ADR 0018. The motion check is in the older camera's axes. */
export function evaluate(frames: QueryFrame[], results: (Match | null)[]) {
  if (results.length !== frames.length || !results.every((m): m is Match => !!m && validMatch(m)))
    return { reason: 'no-match' } as const
  if (results.some((m) => m.inliers < 50 || m.reprojectionErrorPx > 4)) return { reason: 'weak-match' } as const
  let distanceM = 0,
    angleDeg = 0
  const between = (a: Pose, b: Pose) => asPose(composeSim3(invertSim3(asMatrix(a)), asMatrix(b)))
  for (let i = 1; i < results.length; i++) {
    const a = between(frames[i - 1]!.devicePose, frames[i]!.devicePose)
    const b = between(results[i - 1]!, results[i]!)
    distanceM = Math.max(
      distanceM,
      Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z),
    )
    angleDeg = Math.max(angleDeg, rotationAngleDeg(a.rotation, b.rotation))
  }
  if (!(distanceM <= 0.25 && angleDeg <= 5)) return { reason: 'disagreement' } as const
  const last = results.at(-1)!
  const tracking = composeSim3(asMatrix(last), invertSim3(asMatrix(frames.at(-1)!.devicePose)))
  return {
    reason: null,
    distanceM,
    angleDeg,
    pose: { position: last.position, rotation: last.rotation },
    trackingToReference: sim3ToColumnMajor(tracking),
    score: Math.min(...results.map((m) => m.inliers)),
    quality: results.map(({ inliers, reprojectionErrorPx, matches }, i) => ({
      timestampMs: frames[i]!.timestampMs,
      inliers,
      reprojectionErrorPx,
      matches,
    })),
  }
}

export function covariance(map: VpsMapRevision, distanceM: number, angleDeg: number) {
  const fit = map.fit
  if (
    !fit ||
    !(fit.heldOutCount > 0) ||
    ![fit.heldOutResidualM, fit.heldOutHeadingDeg].every((v) => Number.isFinite(v) && v >= 0)
  )
    return { type: 'COV_NONE' }
  const p = Math.max(fit.heldOutResidualM, distanceM) ** 2
  const r = ((Math.max(fit.heldOutHeadingDeg, angleDeg) * Math.PI) / 180) ** 2
  return {
    type: 'COV_POSE6',
    order: ['x', 'y', 'z', 'rx', 'ry', 'rz'],
    basis: 'held-out-and-agreement',
    matrix: Array.from({ length: 36 }, (_, i) => (i % 7 ? 0 : i < 21 ? p : r)),
  }
}

export function cameraEarth(place: Project, pose: Pose) {
  const g = place.georeference
  if (
    !g ||
    georeferenceFrameState(g, { frameId: frameIdOf(place.spatialFrame) }) !== 'matches' ||
    ellipsoidalHeightM(g) === null
  )
    return {}
  const scene = composeSim3(sim3FromColumnMajor(placeFrameToScene(g))!, asMatrix(pose))
  const point = enuToGeodetic(
    { lat: g.origin.lat, lng: g.origin.lng, altitudeM: ellipsoidalHeightM(g)! },
    enuFromScene(asPose(scene).position),
  )
  const { x, y, z, w } = asPose(scene).rotation
  // Conjugate the scene rotation by Rx(+90°) to express both bases as ENU.
  return {
    geopose: { position: { lat: point.lat, lon: point.lng, h: point.altitudeM }, quaternion: { x, y: -z, z: y, w } },
    geoposeMeta: { ...toGeoPoseBasicQuaternion(g).meta, objectFrame: 'Camera X right, Y forward, Z up in origin ENU' },
  }
}
