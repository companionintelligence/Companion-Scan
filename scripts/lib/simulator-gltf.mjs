// Local Meta XR Simulator replay. Right-handed OpenXR stage, Y up, camera along -Z.
// Keep the actual room contours and per-anchor frames. Furniture bounds are proxies.
import { createHash } from 'node:crypto'
import { Matrix4, Quaternion, Vector3, Vector2, ShapeUtils } from 'three'
import { questRoom, openContour } from '../../server/quest_room.ts'

const labels = {
  FLOOR: 'Floor',
  CEILING: 'Ceiling',
  WALL_FACE: 'Wall',
  DOOR_FRAME: 'Door frame',
  WINDOW_FRAME: 'Window frame',
}
const colour = {
  FLOOR: 0xa58c70,
  CEILING: 0xe9e4dc,
  WALL_FACE: 0xe7ded0,
  DOOR_FRAME: 0xa4714d,
  WINDOW_FRAME: 0x96cdeb,
  LAMP: 0xe6c677,
  STORAGE: 0xaa775a,
  COUCH: 0x588a87,
  TABLE: 0xad875e,
  BED: 0xc8dacf,
  SCREEN: 0x343f48,
  WALL_ART: 0xb79063,
}
export function check(ok, message) {
  if (!ok) throw new Error(message)
}
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
function numbers(row, n) {
  const v = row.split(',').map((s) => (s.trim() ? Number(s) : NaN))
  check(v.length === n && v.every((k) => Number.isFinite(k) && Math.abs(k) < 1000), 'Invalid OpenXR anchor values')
  return v
}
const xyz = (v) => ({ x: v[0], y: v[1], z: v[2] })
function contour(text) {
  if (!text?.trim()) return null
  const points = openContour(
    text
      .trim()
      .split(/\r?\n/)
      .map((row) => numbers(row, 2)),
  )
  check(points, 'Invalid plane boundary')
  return points
}
export function readScene(name, scene, floor, ceiling) {
  check(scene?.trim() && scene.length < 2e6, 'Missing OpenXR anchors')
  const rows = scene.trim().split(/\r?\n/)
  const counts = new Map()
  return rows.map((row, index) => {
    const [tag, data, ...extra] = row.split(';')
    check(!extra.length && /^[A-Z][A-Z0-9_., -]{0,120}$/.test(tag), 'Invalid semantic label')
    check(data, 'Missing OpenXR pose')
    const a = numbers(data, 13),
      size = a.slice(10)
    const rot = new Quaternion().fromArray(a, 3)
    check(Math.abs(rot.length() - 1) < 0.001 && size.every((v) => v >= 0), 'Invalid pose or extent')
    rot.normalize()
    const origin = a.slice(0, 3),
      offset = a.slice(7, 10)
    const stage = (p) =>
      new Vector3(...p)
        .applyQuaternion(rot)
        .add(new Vector3(...origin))
        .toArray()
    const center = stage(offset.map((v, k) => v + size[k] / 2))
    const id = hash(name + '\n' + row + '\n' + index)
      .slice(0, 32)
      .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5')
    check((size[0] > 0 && size[1] > 0) || (!labels[tag] && size.every((x) => x === 0)), 'Invalid anchor dimensions')
    const label =
      labels[tag] ??
      tag
        .replaceAll('_', ' ')
        .toLowerCase()
        .replace(/^./, (s) => s.toUpperCase())
    counts.set(tag, (counts.get(tag) || 0) + 1)
    const nodeName = label + ' ' + counts.get(tag)
    const bound = tag === 'FLOOR' ? contour(floor) : tag === 'CEILING' ? contour(ceiling) : null
    const corners = (
      bound ??
      [
        [0, 0],
        [size[0], 0],
        [size[0], size[1]],
        [0, size[1]],
      ].map(([u, v]) => [offset[0] + u, offset[1] + v])
    ).map(([u, v]) => stage([u, v, offset[2]]))
    return {
      id,
      index,
      nodeName,
      label,
      tag,
      origin,
      offset,
      rotation: rot.toArray(),
      size,
      center,
      role: labels[tag] ? 'surface' : 'object',
      boundary: size.every((x) => x === 0) ? 'point' : bound ? 'contour' : 'extent',
      corners: size.every((x) => x === 0) ? [] : corners,
      colour: colour[tag] ?? 0x789699,
    }
  })
}
// The label-only scene CSV omits some otherwise valid native object volumes.
// Keep their actual identity without assigning them a semantic class.
export function appendUnlabelledVolumes(anchors, spaces) {
  const known = new Set(anchors.map((a) => a.nativeUuid).filter(Boolean))
  for (const item of spaces) {
    if (item.label || item.layout || !item.box3 || known.has(item.uuid)) continue
    check(/^[a-f0-9]{32}$/i.test(item.uuid), 'Invalid OpenXR volume id')
    const row = [...item.origin, ...item.rotation, ...item.box3]
    check(row.every(Number.isFinite) && item.box3.slice(3).every((v) => v > 0), 'Invalid native volume')
    const [anchor] = readScene('Supplement', 'UNLABELLED;' + row.join(','))
    const label = 'Unlabelled volume'
    anchors.push({
      ...anchor,
      id: item.uuid,
      nativeUuid: item.uuid,
      label,
      nodeName: label + ' ' + (1 + anchors.filter((a) => a.tag === 'UNLABELLED').length),
      index: anchors.length,
    })
    known.add(item.uuid)
  }
}
export function scanSidecar(name, anchors, cameras) {
  const surfaces = anchors.filter((a) => a.role === 'surface')
  const planes = surfaces.map(({ label, boundary, corners }) => ({ label, boundary, corners }))
  const room = questRoom(
    {
      schema: 'companion-scan-room-v1',
      source: 'quest-space-setup',
      units: 'm',
      coordinates: 'local-stage-right-handed-y-up',
      alignedToScan: true,
      epoch: 0,
      planes,
    },
    cameras.map((cam) => ({ epoch: 0, position: xyz(cam.position) })),
  )
  check(typeof room !== 'string', 'Scene rejected by Quest plane validation: ' + room)
  const detections = anchors
    .filter((a) => a.role === 'object')
    .map((a) => {
      const rotation = { ...xyz(a.rotation), w: a.rotation[3] },
        center = xyz(a.center)
      return {
        label: a.label,
        confidence: 1,
        worldPos: center,
        worldRot: rotation,
        objectId: a.id,
        labelSource: 'scene',
        description: 'Meta XR Simulator · ' + a.tag + ' · supplied anchor',
        ...(a.size.every((x) => x > 0) ? { obb: { center, rotation, size: xyz(a.size), basis: 'scene-volume' } } : {}),
      }
    })
  return {
    scanName: name,
    simulated: true,
    scaleKind: 'estimated-metric',
    sceneGraph: room,
    labels: detections.map((d) => d.label),
    detectionCount: detections.length,
    detections,
  }
}

export function readCameras(doc, eye = 'left') {
  check(
    Array.isArray(doc?.frames) && doc.frames.length > 0 && doc.frames.length <= 5000,
    'Expected 1–5000 posed images',
  )
  return doc.frames.map((f) => {
    const mat = f.transform_matrix
    check(mat?.length === 4 && mat.every((r) => r.length === 4 && r.every(Number.isFinite)), 'Bad camera matrix')
    const pose = new Matrix4().set(...mat.flat())
    const cols = [0, 1, 2].map((i) => new Vector3().setFromMatrixColumn(pose, i))
    check(
      mat[3].every((v, i) => v === Number(i === 3)) &&
        Math.abs(pose.determinant() - 1) < 0.0001 &&
        cols.every((c) => Math.abs(c.length() - 1) < 0.0001) &&
        cols.every((c, i) => Math.abs(c.dot(cols[(i + 1) % 3])) < 0.0001),
      'Expected a rigid camera-to-world pose',
    )
    const { w, h, fl_x, fl_y, cx, cy } = { ...doc, ...f }
    check(
      [w, h, fl_x, fl_y, cx, cy].every(Number.isFinite) &&
        [w, h].every((d) => Number.isInteger(d) && d > 0 && d <= 8192) &&
        fl_x > 0 &&
        fl_y > 0,
      'Invalid calibrated image',
    )
    const file = f.file_path?.replace(/^\.\//, '')
    check(/^(frames|right)\/[\w.-]+\.(jpg|jpeg|png)$/i.test(file), 'Expected image in frames/ or right/')
    check(eye === 'left' ? file.startsWith('frames/') : file.startsWith('right/'), 'Unexpected eye directory')
    const meta = {}
    for (const k of [
      'sha256',
      'openxrFrame',
      'openxrFov',
      'xrPoseSampleTimeNs',
      'headPosition',
      'headOrientation',
      'session',
    ])
      if (f[k] != null) meta[k] = f[k]
    return {
      file,
      eye,
      ...meta,
      position: new Vector3().setFromMatrixPosition(pose).toArray(),
      rotation: new Quaternion().setFromRotationMatrix(pose).normalize().toArray(),
      w,
      h,
      fx: fl_x,
      fy: fl_y,
      cx,
      cy,
      transform: mat,
    }
  })
}

export function facesOf(a) {
  if (a.boundary === 'point') return []
  const q = new Quaternion(...a.rotation)
  const extent = a.size
  const vectors = [0, 1, 2].map((i) => new Vector3().setComponent(i, 1).applyQuaternion(q))
  const out = []
  function face(corners, u, v, normal) {
    const local = corners.map((p) => new Vector3(...p))
    const contour = local.map((p) => new Vector2(p.dot(u), p.dot(v)))
    const lo = contour.reduce((l, p) => l.min(p), new Vector2(Infinity, Infinity))
    const size = contour.reduce((h, p) => h.max(p), new Vector2(-Infinity, -Infinity)).sub(lo)
    check(size.x > 0 && size.y > 0, 'Zero area anchor ' + a.nodeName)
    const uv = contour.map((p) => p.clone().sub(lo).divide(size).toArray())
    const indices = ShapeUtils.triangulateShape(contour, []).flat()
    check(indices.length > 0, 'Could not triangulate ' + a.nodeName)
    const [i, j, k] = indices
    if (local[j].clone().sub(local[i]).cross(local[k].clone().sub(local[i])).dot(normal) < 0) indices.reverse()
    const min = local[0]
      .clone()
      .addScaledVector(u, -uv[0][0] * size.x)
      .addScaledVector(v, -uv[0][1] * size.y)
    out.push({
      corners,
      normal: normal.toArray(),
      indices,
      uv,
      width: size.x,
      height: size.y,
      origin: min.toArray(),
      du: u.clone().multiplyScalar(size.x).toArray(),
      dv: v.clone().multiplyScalar(size.y).toArray(),
      colour: a.colour,
    })
  }
  if (a.role === 'surface' || !extent[2]) {
    face(a.corners, vectors[0], vectors[1], vectors[2])
  } else {
    for (let n = 0; n < 3; n++)
      for (const sign of [-1, 1]) {
        const u = (n + 1) % 3,
          v = (n + 2) % 3
        const center = new Vector3(...a.center).addScaledVector(vectors[n], (sign * extent[n]) / 2)
        face(
          [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ].map(([x, y]) =>
            center
              .clone()
              .addScaledVector(vectors[u], (x * extent[u]) / 2)
              .addScaledVector(vectors[v], (y * extent[v]) / 2)
              .toArray(),
          ),
          vectors[u],
          vectors[v],
          vectors[n].clone().multiplyScalar(sign),
        )
      }
  }
  return out
}
