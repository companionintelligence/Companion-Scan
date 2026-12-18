// The adapters below operate in the source capture's coordinates, never a world placement.
// Only runtime-labelled native geometry is eligible. Detection boxes, floor grids,
// trajectories, helpers and measurement marks must not occlude the photographs.
import { Matrix4, Quaternion, ShapeUtils, Vector2, Vector3 } from 'three'
import { readFile, lstat } from 'node:fs/promises'
import { markedPhoneSegment } from '../../server/world/phone_sync.ts'
import { readSidecarDetections } from '../../server/world/sidecar_detections.ts'
import { asScaleMode, scaleKindOfMode, asScaleKind } from '../../src/world/scale-mode.ts'
import { isUsablePose } from '../../src/ar/scene-geometry.ts'
import { majorityEpoch, recordEpoch } from '../../src/shared/keyframe-epoch.ts'
import { deriveIntrinsics, poseToMatrix, readJpegDimensions } from '../../server/splat/splat_train_dataset.ts'
import { getGltfReadIO } from '../../server/pipeline.ts'
import { nativeFaces } from './simulator-surface.mjs'

const vec = (p) => new Vector3(p.x, p.y, p.z)
const quat = (q) => new Quaternion(q.x, q.y, q.z, q.w).normalize()
export async function boundedFile(path, max) {
  const st = await lstat(path)
  if (!st.isFile() || st.size > max) throw Error('Unexpected input size or file type')
  return readFile(path)
}
export function selectTracking(records, sidecar) {
  const segment = markedPhoneSegment(sidecar)
  const metadata = segment ?? sidecar
  const posed = records.filter((r) => isUsablePose(r?.pose))
  const valid = posed.filter((r) => /^kf-\d{5}\.jpg$/.test(r.file))
  // A phone can lose tracking after most of the photos. Only a measured,
  // confirmed mark can choose a different segment. Epochs restart on every
  // run, so every posed record (including the excluded ones) must agree.
  const epoch = segment ? segment.frameEpochs.currentEpoch : majorityEpoch(valid.map(recordEpoch))
  const rows = valid.filter((r) => (segment ? r.epoch : recordEpoch(r)) === epoch)
  if (segment) {
    const run = rows[0]?.arRunId
    if (
      typeof run !== 'string' || !run.trim() ||
      [sidecar.arRunId, sidecar.walk?.arRunId].some((id) => id != null && id !== run) ||
      posed.some((r) => r.arRunId !== run || !Number.isSafeInteger(r.epoch) || r.epoch < 0 || r.epoch > epoch) ||
      rows.some((r) => r.poseSource != null && r.poseSource !== 'device')
    ) return null
    // A repeated filename with incompatible stamps cannot prove which
    // coordinates the JPEG (or its paired depth image) belongs to.
    const images = new Set()
    for (const r of records) {
      if (!r?.file) continue
      if (images.has(r.file)) return null
      images.add(r.file)
    }
    for (const r of rows) {
      const stem = r.file.slice(0, -4)
      const depth = r.depth?.file
      if (depth != null && depth !== stem + '.depth' && depth !== stem + '.sensor-depth.png') return null
    }
  }
  const ids = new Set(rows.map((r) => r.arRunId ?? null))
  const modes = new Set(rows.map((r) => asScaleMode(r.scaleMode)).filter(Boolean))
  if (modes.size > 1) return null
  const [mode] = modes
  const graph = metadata.sceneGraph
  const frame = metadata.frameEpochs
  const run = metadata.arRunId ?? metadata.walk?.arRunId
  const expected = epoch ?? graph?.epoch ?? frame?.currentEpoch
  if (
    expected != null &&
    [frame?.currentEpoch, frame?.floorEpoch, graph?.epoch].some((e) => e != null && e !== expected)
  )
    return null
  if (run != null && rows.some((r) => r.arRunId !== run)) return null
  if (
    ids.size > 1 ||
    (graph?.epoch != null && epoch != null && graph.epoch !== epoch) ||
    metadata.frameEpochs?.mixedEpochs === true ||
    (metadata.qualitySummary?.frameShifts > 0 && graph?.epoch == null) ||
    [
      ...(Array.isArray(graph?.planes) ? graph.planes : []),
      ...(Array.isArray(graph?.meshes) ? graph.meshes : []),
      ...(Array.isArray(graph?.volumes) ? graph.volumes : []),
    ].some((p) => p?.epoch != null && expected != null && p.epoch !== expected)
  )
    return null
  // An untagged mesh or cloud from another tracking interval cannot be registered by guessing.
  const multiple = valid.length !== rows.length
  if (multiple && graph?.epoch == null) return null
  const scale =
    asScaleKind(metadata.scaleKind) ??
    (mode ? scaleKindOfMode(mode) : graph?.source === 'meta-openxr' ? 'estimated-metric' : 'unspecified')
  return {
    epoch: expected ?? null, rows, multiple, scale,
    ...(segment ? { segment, excludedPhotos: records.length - rows.length } : {}),
  }
}

export function cameraFor(rec, bytes) {
  const lens = rec.intrinsics
  if (!isUsablePose(rec.pose) || !lens || !(lens.fy > 0 || (lens.fovYDeg > 0 && lens.fovYDeg < 179)))
    return null
  const image = readJpegDimensions(bytes)
  if (
    !image ||
    Math.max(image.w, image.h) > 4096 ||
    Math.min(image.w, image.h) < 12 ||
    image.w / image.h > 3 ||
    image.h / image.w > 3
  )
    return null
  const { w, h } = image
  const { flX: fx, flY: fy, cx, cy } = deriveIntrinsics(lens, w, h)
  if (![fx, fy, cx, cy].every(Number.isFinite) || fx < 1 || fy < 1 || cx < 0 || cy < 0 || cx > w || cy > h)
    return null
  const transform = poseToMatrix(rec.pose)
  const position = vec(rec.pose.position)
  if (position.length() > 500) return null
  return {
    file: rec.file,
    w,
    h,
    fx,
    fy,
    cx,
    cy,
    transform,
    position: position.toArray(),
    rotation: quat(rec.pose.rotation).toArray(),
  }
}

// Keep the best spread in both origin and direction so a long level sweep
// cannot use every slot before the floor, upper walls and ceiling are seen.
export function distributed(cameras, limit = 96) {
  if (cameras.length <= limit) return cameras
  const points = cameras.map((c) => [...c.position, ...c.transform.slice(0, 3).map((r) => r[2])])
  const best = new Float64Array(points.length).fill(Infinity)
  const chosen = []
  let next = 0
  for (let j = 0; j < limit; j++) {
    chosen.push(next)
    const origin = points[next]
    let far = -1
    for (let i = 0; i < points.length; i++) {
      let d = 0
      for (let k = 0; k < 6; k++) d += (points[i][k] - origin[k]) ** 2
      best[i] = Math.min(best[i], d)
      if (best[i] > far) {
        far = best[i]
        next = i
      }
    }
    if (far <= 1e-9) break
  }
  return chosen.sort((a, b) => a - b).map((i) => cameras[i])
}

export function planeGeometry(scene, objects = []) {
  const positions = [],
    indices = [],
    anchors = []
  for (const plane of scene?.planes ?? []) {
    if (plane.outline.length < 3) continue
    const q = quat(plane.rotation),
      inv = q.clone().invert(),
      o = vec(plane.position)
    const corners = plane.outline.map(vec)
    const points = corners.map((p) => p.clone().sub(o).applyQuaternion(inv))
    if (points.some((p) => Math.abs(p.y) > 0.08)) continue
    const poly = points.map((p) => new Vector2(p.x, p.z))
    const ix = ShapeUtils.triangulateShape(poly, []).flat()
    if (!ix.length) continue
    const attr = (k) => points.map((p) => p[k])
    const size = ['x', 'y', 'z'].map((k) => Math.max(...attr(k)) - Math.min(...attr(k)))
    const center = new Vector3(
      ...['x', 'y', 'z'].map((k) => (Math.max(...attr(k)) + Math.min(...attr(k))) / 2),
    )
      .applyQuaternion(q)
      .add(o)
    const tag = plane.label ?? 'surface'
    anchors.push({
      role: 'surface',
      tag: tag.toUpperCase(),
      id: plane.id,
      nodeName: tag + ' ' + (anchors.length + 1),
      center: center.toArray(),
      rotation: q.toArray(),
      size,
      corners: corners.map((p) => p.toArray()),
      boundary: 'contour',
    })
    if (['door', 'window', 'opening'].includes(tag)) continue
    const offset = positions.length / 3
    for (const p of corners) positions.push(...p.toArray())
    for (const i of ix) indices.push(offset + i)
  }
  // An adopted scene volume and the detection referring to it are one
  // selectable object. A tag without a measured box stays a point.
  const adopted = new Set()
  for (const item of scene?.detections ??
    readSidecarDetections(Array.isArray(objects) ? objects.slice(0, 1000) : [])) {
    const id = (item.objectId || item.sceneObjectId || 'tag-' + anchors.length).slice(0, 256)
    const tag = (item.facts?.name || item.label || 'object').trim().slice(0, 200) || 'object'
    const box = item.obb,
      center = vec(box?.center ?? item.worldPos)
    if (center.length() > 500) continue
    if (item.sceneObjectId) adopted.add(item.sceneObjectId)
    anchors.push({
      role: 'object',
      id,
      nodeName: tag + ' ' + (anchors.length + 1),
      tag,
      center: center.toArray(),
      measuredVolume: box?.basis === 'scene-volume',
      rotation: box ? quat(box.rotation).toArray() : [0, 0, 0, 1],
      size: box ? vec(box.size).toArray() : [0, 0, 0],
      boundary: box ? 'box' : 'point',
    })
  }
  for (const item of scene?.volumes ?? []) {
    if (adopted.has(item.id)) continue
    const tag = item.label ?? 'object'
    anchors.push({
      role: 'object',
      measuredVolume: true,
      id: item.id,
      nodeName: tag + ' ' + (anchors.length + 1),
      tag,
      center: vec(item.center).toArray(),
      rotation: quat(item.rotation).toArray(),
      size: vec(item.size).toArray(),
      boundary: 'box',
    })
  }
  return { positions, indices, anchors }
}
// Use only native volume interiors as a conservative foreground mask
// when no finer geometry exists. Detector boxes are never used as surfaces.
export function foregroundFaces(anchors) {
  const positions = [],
    indices = []
  for (const a of anchors) {
    if (!a.measuredVolume || !a.size.every((n) => n > 0.1 && n < 20)) continue
    const q = new Quaternion().fromArray(a.rotation),
      o = new Vector3(...a.center)
    const first = positions.length / 3
    for (let k = 0; k < 8; k++) {
      const p = new Vector3(...a.size.map((v, i) => v * (k & (1 << i) ? 0.43 : -0.43)))
        .applyQuaternion(q)
        .add(o)
      positions.push(...p.toArray())
    }
    for (const j of [
      0, 1, 2, 2, 1, 3, 4, 5, 6, 6, 5, 7, 0, 1, 4, 4, 1, 5, 2, 3, 6, 6, 3, 7, 0, 2, 4, 4, 2, 6, 1, 3, 5, 5, 3,
      7,
    ])
      indices.push(first + j)
  }
  return asFaces({ positions, indices })
}

export function asFaces({ positions, indices }) {
  if (!indices.length) return []
  const v = new Float32Array(positions),
    i = new Uint32Array(indices)
  const bytes = Buffer.concat([Buffer.from(v.buffer), Buffer.from(i.buffer)])
  return nativeFaces(
    { vertices: v.length / 3, indices: i.length, origin: [0, 0, 0], rotation: [0, 0, 0, 1] },
    bytes,
  ).filter((f) => f.area > 1e-8 && f.width > 1e-5)
}

/** @param {string} path @param {number|null} epoch */
export async function scanGeometry(path, epoch = null) {
  const result = { positions: [], indices: [], cloud: [], colors: [] }
  const bytes = await boundedFile(path, 96 * 1024 ** 2)
  const doc = await (await getGltfReadIO()).readBinary(bytes)
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0]
  const source = scene?.getExtras().source
  if (source === 'colmap' || source === 'lingbot-map') result.solver = source
  let tooLarge = false
  const p = new Vector3(),
    coords = [],
    rgb = []
  scene?.traverse((node) => {
    const mesh = node.getMesh()
    if (!mesh) return
    const world = new Matrix4().fromArray(node.getWorldMatrix())
    for (const prim of mesh.listPrimitives()) {
      const points = prim.getMode() === 0
      const extra = node.getExtras()
      if (points && result.solver && epoch != null) continue
      if (points && !['slam_feature_points', 'lidar_depth_points'].includes(extra.type)) continue
      const global =
        extra.source === 'XR_META_spatial_entity_mesh' &&
        extra.stageTransformApplied === true &&
        extra.coordinateSystem === 'STAGE +Y up -Z forward metres'
      if (!points && (prim.getMode() !== 4 || (extra.type !== 'xr_mesh' && !global))) continue
      if (extra.epoch != null && epoch != null && extra.epoch !== epoch) throw Error('Mixed mesh epochs')
      const xyz = prim.getAttribute('POSITION')
      if (!xyz || xyz.getType() !== 'VEC3') continue
      const col = prim.getAttribute('COLOR_0')
      const index = prim.getIndices()
      const count = index?.getCount() ?? xyz.getCount()
      const offset = result.positions.length / 3
      if (!points && count % 3 !== 0) continue
      if (!points && (offset + xyz.getCount() > 120000 || result.indices.length + count > 240000)) {
        tooLarge = true
        continue
      }
      const step = points ? Math.max(1, Math.ceil(xyz.getCount() / 120000)) : 1
      for (let j = 0; j < xyz.getCount(); j += step) {
        if (points && result.cloud.length >= 360000) break
        p.fromArray(xyz.getElement(j, coords)).applyMatrix4(world)
        if (!Number.isFinite(p.lengthSq()) || p.length() > 500) throw Error('Invalid spatial coordinates')
        if (points) {
          result.cloud.push(p.x, p.y, p.z)
          const color = col?.getElement(j, rgb)
          for (let c = 0; c < 3; c++)
            result.colors.push(Number.isFinite(color?.[c]) ? Math.max(0, Math.min(1, color[c])) : 0.6)
        } else result.positions.push(p.x, p.y, p.z)
      }
      if (!points)
        for (let j = 0; j < count; j++) {
          const k = index ? index.getScalar(j) : j
          if (k < 0 || k >= xyz.getCount()) throw Error('Invalid mesh index')
          result.indices.push(k + offset)
        }
    }
  })
  if (tooLarge) {
    result.positions = []
    result.indices = []
    result.tooLarge = true
  }
  return result
}
