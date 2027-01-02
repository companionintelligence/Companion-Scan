// A scan job runs in a private temporary directory under SCANS_DIR. Nothing
// from the capture is executable. Only the completed room is published.
import { createHash } from 'node:crypto'
import { readFile, writeFile, lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Document, NodeIO, VertexLayout } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { runTracking } from '../server/tracking/wildtrack.ts'
import sharp from 'sharp'
import { readKeyframes, poseToMatrix } from '../server/splat/splat_train_dataset.ts'
import { runWithDeadline } from '../server/run_with_deadline.ts'
import { fuseSurface } from '../server/layers/open3d_surface.ts'
import { fuseRegisteredDepth } from '../server/layers/lidar_layer.ts'
import { questRoomMesh } from '../server/quest_room.ts'
import { scenePlanSource } from '../server/floor_plan.ts'
import { atlas, projectViews, finish, colourFromPoints, depthBuffer, side } from './lib/simulator-surface.mjs'
import { phoneAtlas } from './lib/room-photo-atlas.mjs'
import { photoGaps } from './lib/room-return.mjs'
import { planePatches } from './lib/room-patches.mjs'
import { solvedRows } from './lib/room-solved.mjs'
import { withField } from './lib/embedded-field.mjs'
import {
  boundedFile,
  selectTracking,
  cameraFor,
  distributed,
  planeGeometry,
  foregroundFaces,
  asFaces,
  scanGeometry,
} from './lib/room-geometry.mjs'

const dir = resolve(process.argv[2])
const path = (name) => join(dir, name)
const capture = JSON.parse(await readFile(path('input.json'), 'utf8'))
const scan = join(dirname(dir), capture.filename)
const session = capture.sessionDir
const rgb = (bytes) =>
  sharp(bytes, { limitInputPixels: 4096 ** 2 })
    .removeAlpha()
    .toColourspace('srgb')
const hash = (b) => createHash('sha256').update(b).digest('hex')
async function reject(message) {
  await writeFile(path('problem.txt'), message)
  throw Error(message)
}

async function readCameras(rows) {
  const cameras = [],
    images = new Set(),
    poses = new Set()
  // Bound I/O even for a multi-hour capture. Distribute candidates before decoding.
  const candidates = rows.map((r) => ({
    record: r,
    position: ['x', 'y', 'z'].map((k) => r.pose.position[k]),
    transform: poseToMatrix(r.pose),
  }))
  for (const { record: r } of distributed(candidates, 300)) {
    try {
      const data = await boundedFile(join(session, r.file), 20 * 1024 ** 2)
      const cam = cameraFor(r, data)
      if (!cam) continue
      const digest = hash(data),
        pose = JSON.stringify(cam.transform)
      if (images.has(digest) || poses.has(pose)) continue
      images.add(digest)
      poses.add(pose)
      cameras.push({ ...cam, digest })
    } catch {
      /* One missing or corrupt image must not invalidate the sweep. */
    }
  }
  return cameras
}

function guides(faces, cam, depth, occlusionOnly = false) {
  const z = depthBuffer(occlusionOnly && foreground.length ? faces.concat(foreground) : faces, cam)
  const { position, transform: m, fx, fy, cx, cy, w, h } = cam
  // Only registered depth samples occlude a measured shell. Never reproject
  // an arbitrary SLAM cloud or a previous field as camera depth.
  for (let i = 0; i < depth.length; i += 3) {
    const x = depth[i] - position[0],
      y = depth[i + 1] - position[1],
      v = depth[i + 2] - position[2]
    const dot = (j) => x * m[0][j] + y * m[1][j] + v * m[2][j]
    const d = -dot(2)
    if (d < 0.05) continue
    const X = Math.floor(cx + (fx * dot(0)) / d),
      Y = Math.floor(cy - (fy * dot(1)) / d)
    if (X < 0 || X >= w || Y < 0 || Y >= h) continue
    // A 4 cm cell may span several pixels on the source image. Preserve
    // measured surfaces within depth noise and mask nearer foreground.
    const radius = occlusionOnly ? Math.min(8, Math.floor((0.02 * Math.min(fx, fy)) / d)) : 0
    for (let row = Math.max(0, Y - radius); row <= Math.min(h - 1, Y + radius); row++) {
      for (let col = Math.max(0, X - radius); col <= Math.min(w - 1, X + radius); col++) {
        const k = row * w + col
        if (d + (occlusionOnly ? 0.05 + 0.01 * d : 0) < z[k]) z[k] = d
      }
    }
  }
  return z
}

const device = process.env.ROOM_FIELD_DEVICE ?? 'auto'
const python = process.env.ROOM_FIELD_PYTHON || 'python3'
const trainer = fileURLToPath(new URL('./room-field.py', import.meta.url))
async function fit(cameras, faces, depth, masks) {
  if (device === 'off') return { note: 'NeRF is disabled on this server.' }
  const span = cameras.length
    ? Math.max(
        ...[0, 1, 2].map((k) => {
          const v = cameras.map((c) => c.position[k])
          return Math.max(...v) - Math.min(...v)
        }),
      )
    : 0
  if (cameras.length < 8 || span < 0.2)
    return { note: 'For NeRF, walk sideways and save at least eight different views.' }
  const invoke = async (args, timeout) =>
    runWithDeadline(
      python,
      { args: [trainer, ...args], stdout: 'piped', stderr: 'piped', processGroup: false },
      timeout,
    )
  const probe = await invoke(['--probe'], 30000).catch(() => null)
  if (!probe?.success) return { note: 'NeRF training is unavailable on this server.' }
  const views = []
  for (const c of distributed(cameras, 80)) {
    const w = 176,
      h = Math.round((c.h * w) / c.w),
      sx = w / c.w,
      sy = h / c.h
    const small = { ...c, w, h, fx: c.fx * sx, fy: c.fy * sy, cx: c.cx * sx, cy: c.cy * sy }
    const z = guides(faces, small, depth)
    // Reject moving foreground even in pixels without a surface depth.
    const mask = masks.get(c.file)
    if (mask) {
      for (let i = 0; i < mask.length; i++) {
        if (mask[i]) z[Math.floor(Math.floor(i / c.w) * sy) * w + Math.floor((i % c.w) * sx)] = -1
      }
    }
    const bytes = await boundedFile(join(session, c.file), 20 * 1024 ** 2)
    if (hash(bytes) !== c.digest) throw Error('Camera image changed')
    await writeFile(
      path(views.length + '.rgb'),
      await rgb(bytes).resize(w, h, { fit: 'fill' }).raw().toBuffer(),
    )
    await writeFile(path(views.length + '.z'), Buffer.from(z.buffer))
    views.push({ K: [small.fx, small.fy, small.cx, small.cy, w, h], T: c.transform })
  }
  await writeFile(path('views.json'), JSON.stringify(views))
  const result = await invoke([dir], 38 * 60_000)
  if (!result.success) throw Error('Trainer unavailable')
  const stats = JSON.parse(await readFile(path('fit.json'), 'utf8'))
  const weights = await boundedFile(path('field.npz'), 12 * 1024 ** 2)
  const frames = distributed(cameras, 4).map(({ w, h, fx, fy, cx, cy, transform }) => ({
    w,
    h,
    fl_x: fx,
    fl_y: fy,
    cx,
    cy,
    transform_matrix: transform,
  }))
  if (frames.length !== 4) throw Error('Camera spread is too small')
  const samples = await boundedFile(path('cloud.bin'), 120000 * 24)
  const data = new Float32Array(samples.buffer, samples.byteOffset, samples.length / 4)
  const cloud = [],
    colors = []
  for (let i = 0; i < data.length; i += 6) {
    cloud.push(...data.subarray(i, i + 3))
    colors.push(...data.subarray(i + 3, i + 6))
  }
  return { weights, frames, stats, cloud, colors, note: 'Includes a trained NeRF.' }
}

function measuredSamples(s, observed) {
  const cloud = [],
    colors = []
  const step = Math.max(1, Math.ceil(observed / 90000))
  let n = 0
  for (let i = 0; i < s.source.length; i++) {
    if (!s.source[i] || n++ % step) continue
    cloud.push(...s.pos.subarray(i * 3, i * 3 + 3))
    for (let j = 0; j < 3; j++) {
      const v = s.rgb[i * 3 + j] / 255
      colors.push(v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    }
  }
  return { cloud, colors }
}
function addPoints(doc, attr, points, kind) {
  const m = doc.createMaterial().setMetallicFactor(0).setRoughnessFactor(1)
  const prim = doc
    .createPrimitive()
    .setMode(0)
    .setMaterial(m)
    .setAttribute('POSITION', attr('VEC3', points.cloud))
    .setAttribute('COLOR_0', attr('VEC3', points.colors))
  const node = doc
    .createNode('Room points')
    .setMesh(doc.createMesh().addPrimitive(prim))
    .setExtras({ source: kind })
  return doc.createScene('Room points').addChild(node)
}
function addSurface(doc, attr, faces, image) {
  const xyz = [],
    uv = []
  for (const f of faces) {
    const v = [f.a, f.b, f.c]
    for (const i of f.reverse ? [0, 2, 1] : [0, 1, 2]) {
      xyz.push(...v[i].toArray())
      if (image) uv.push(...f.uv[i])
    }
  }
  const material = doc.createMaterial().setDoubleSided(true).setMetallicFactor(0).setRoughnessFactor(1)
  const prim = doc.createPrimitive().setAttribute('POSITION', attr('VEC3', xyz)).setMaterial(material)
  if (image) {
    const ext = doc.createExtension(KHRMaterialsUnlit)
    material
      .setBaseColorTexture(doc.createTexture().setImage(image).setMimeType('image/jpeg'))
      .setExtension('KHR_materials_unlit', ext.createUnlit())
    material.getBaseColorTextureInfo().setMinFilter(9729)
    prim.setAttribute('TEXCOORD_0', attr('VEC2', uv))
  }
  const node = doc.createNode('Room surface').setMesh(doc.createMesh().addPrimitive(prim))
  return doc.createScene('Room surface').addChild(node)
}

const records = session ? await readKeyframes(session) : []
const tracking = selectTracking(records, capture)
if (!tracking)
  await reject('Tracking changed between the photos and the room. Capture them again in a continuous walk.')
// Everything downstream, including temporal prompts and masks, must see
// only the isolated evidence. A whole-walk GLB has no per-vertex run proof,
// even when every available photograph belongs to the marked epoch.
const input = tracking.segment ?? capture
const scene = scenePlanSource(input)
if (tracking.segment && (scene?.syncAnchor?.epoch !== tracking.epoch || scene.measuredEpoch !== tracking.epoch))
  await reject('The sync point does not match the measured floor in this segment.')
const planes = planeGeometry(scene, input.detections)
const mesh = tracking.segment ? null : await scanGeometry(scan, tracking.epoch).catch(() => null)
const stage = input.sceneGraph?.source === 'meta-openxr' && input.sceneGraph.referenceSpace === 'stage'
const shared = stage && tracking.epoch != null ? questRoomMesh(input.roomMesh, tracking.epoch) : null
const native =
  shared && typeof shared !== 'string'
    ? asFaces(shared)
    : mesh?.indices.length && !tracking.multiple
      ? asFaces(mesh)
      : []
let fused = null
let depthFallback
let depth = null
if (session && tracking.rows.length) {
  const { cloud } = await fuseRegisteredDepth({ sessionDir: session }, tracking.rows, {
    voxelM: 0.04,
    minRangeM: 0.1,
    maxRangeM: 6,
  })
  if (cloud.positions.length) {
    // Keep both the original points and the measured shell. The optional
    // derived surface has no role in matching, guidance, or area estimates.
    const python = process.env.SCAN_TSDF_PYTHON
    if (python && tracking.scale === 'metric') {
      fused = await fuseSurface(python, session, tracking.rows, cloud, dir).catch(() => undefined)
      if (fused?.checkpoint) depthFallback = 'checkpoint'
      else if (!fused) depthFallback = 'samples'
      if (!fused) console.warn('[room] No fused surface. Retaining the original depth samples.')
    }
    const step = Math.ceil(cloud.positions.length / (3 * 120000))
    depth = { cloud: [], colors: [], allColoured: cloud.coloured === cloud.positions.length / 3 }
    for (let i = 0; i < cloud.positions.length; i += 3 * step) {
      depth.cloud.push(...cloud.positions.subarray(i, i + 3))
      depth.colors.push(...cloud.colors.subarray(i, i + 3))
    }
  }
}
// A solver has its own coordinate system. Never align it by guessing
// against measured surfaces, object anchors or an existing scan.
const foreground = native.length || depth ? [] : foregroundFaces(planes.anchors)
const imported =
  !tracking.rows.length &&
  !input.sceneGraph &&
  !planes.anchors.length &&
  (mesh?.solver ||
    (!mesh &&
      !(await lstat(scan).then(
        () => true,
        (err) => {
          if (err.code === 'ENOENT') return false
          throw err
        },
      ))))
let solved = imported ? await solvedRows(session, records) : []
if (mesh?.solver && solved[0]?.poseSource !== mesh.solver + '.poses.json') solved = []
const rows = solved.length ? solved : tracking.rows
const allCameras = await readCameras(rows)
// Track on the ordered sequence. Sampling for spatial coverage can skip frames
// or jump between lenses, which invalidates a temporal prompt.
const temporal = await runTracking({
  sessionDir: session,
  metadata: input,
  workspace: dir,
  rows,
  cameras: allCameras,
})
const selected = distributed(allCameras, native.length ? 192 : 144)
const patches =
  shared && typeof shared !== 'string' && !tracking.multiple
    ? planePatches(native, planes.anchors, selected)
    : []
const faces = native.length ? native.concat(patches) : asFaces(planes)
const s = faces.length && selected.length ? atlas(faces) : null
if (s && tracking.rows.length) s.checkPairs = true
async function readPhoto(c) {
  const bytes = await boundedFile(join(session, c.file), 20 * 1024 ** 2)
  if (hash(bytes) !== c.digest) return null
  const pixels = await rgb(bytes)
    .raw()
    .toBuffer()
    .catch(() => null)
  if (!pixels || pixels.length !== 3 * c.w * c.h) return null
  return { pixels, mask: temporal.masks.get(c.file) }
}
const cameras = await projectViews(faces, s, selected, async (c) => {
  const photo = await readPhoto(c)
  if (photo && s && (depth || foreground.length)) photo.depth = guides(faces, c, depth?.cloud ?? [], true)
  return photo
})
const field = await fit(cameras, faces, depth?.cloud ?? [], temporal.masks).catch(() => ({
  note: 'NeRF fitting failed. Try again with more overlapping photos.',
}))
let points = depth?.cloud.length
  ? depth
  : field.cloud?.length
    ? field
    : mesh?.cloud.length && !tracking.multiple
      ? mesh
      : null
let kind =
  points === depth && depth ? 'registered depth' : points === field ? 'NeRF' : points ? 'scan' : 'none'
let photo = 0,
  pairArea = 0,
  estimated = 0,
  image = null
if (s && cameras.length) {
  let estimate = () => false
  if ((kind === 'registered depth' && depth.allColoured) || kind === 'NeRF') {
    const rgba = Uint8Array.from({ length: (points.cloud.length / 3) * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : Math.round(255 * points.colors[3 * Math.floor(i / 4) + (i % 4)]),
    )
    estimate = colourFromPoints(Float32Array.from(points.cloud), rgba)
  }
  const coverage = finish(faces, s, cameras, estimate, false, true)
  pairArea = coverage.pairArea
  photo = Math.min(1, coverage.projectedAreaFraction)
  estimated = Math.min(1 - photo, coverage.estimatedAreaFraction)
  if (coverage.observed) {
    image = await sharp(s.rgb, { raw: { width: side, height: side, channels: 3 } })
      .jpeg({ quality: 97, chromaSubsampling: '4:4:4' })
      .toBuffer()
    if (!points) {
      points = measuredSamples(s, coverage.observed)
      kind = 'photographed surface samples'
    }
  }
}
if (imported && records.length && !solved.length && !points)
  await reject(
    'No camera positions were saved. Solve the camera path for these photos or video before building a room.',
  )
if (!faces.length && !points?.cloud.length && mesh?.tooLarge)
  await reject('The native mesh is too large. Scan a smaller area or include room planes.')
if (!faces.length && !points?.cloud.length)
  await reject(
    'No registered surface or point cloud. Save a measured floor or mesh, or capture registered depth. ' +
      field.note,
  )
const kept = tracking.excludedPhotos
const segmentNote = tracking.segment
  ? 'Used the segment with the sync point. ' +
    (kept ? `Kept ${kept} other ${kept === 1 ? 'photo' : 'photos'} in the original walk. ` : '')
  : ''
const summary = {
  version: 1,
  // An existing COLMAP GLB is in solver coordinates. It cannot change the
  // metric frame of a measured surface registered to tracked photographs.
  poseSource: solved[0]?.poseSource ?? (points === mesh && mesh?.solver ? mesh.solver : 'capture'),
  scale: solved.length || (points === mesh && mesh?.solver) ? 'relative' : tracking.scale,
  source: native.length ? 'mesh' : faces.length ? 'planes' : points === field ? 'field' : 'points',
  cameras: cameras.length,
  epoch: tracking.epoch,
  ...(tracking.segment ? { excludedPhotos: tracking.excludedPhotos } : {}),
  triangles: faces.length,
  surfaceAreaM2:
    ['metric', 'estimated-metric'].includes(tracking.scale) && !solved.length
      ? faces.reduce((sum, f) => sum + f.area, 0)
      : undefined,
  photoGaps: !solved.length && ['metric', 'estimated-metric'].includes(tracking.scale)
    ? photoGaps(faces, planes.anchors, cameras) : undefined,
  planePatchTriangles: patches.length,
  planePatchAreaM2: patches.reduce((sum, f) => sum + f.area, 0),
  pairedEstimateFraction: pairArea / (faces.reduce((sum, f) => sum + f.area, 0) || 1),
  points: (points?.cloud.length ?? 0) / 3,
  ...(depthFallback ? { depthFallback } : {}),
  ...(fused?.checkpoint ? { checkpointStage: fused.checkpoint } : {}),
  ...(fused ? { fusedDepth: { frames: fused.frames, ...(fused.followupFrames ? { followupFrames: fused.followupFrames } : {}),
    ...(fused.floorFrames ? { floorFrames: fused.floorFrames } : {}),
    ...(fused.parallaxFrames ? { parallaxFrames: fused.parallaxFrames } : {}),
    ...(fused.sweepFrames ? { sweepFrames: fused.sweepFrames } : {}),
    ...(fused.floorFrames || fused.sweepFrames ? { uncolored: fused.uncolored } : {}), triangles: fused.faces.length / 3, voxelM: fused.voxelM, truncationM: fused.truncationM } } : {}),
  pointSource: solved.length ? kind + ' (relative scale)' : kind,
  photo,
  estimated,
  missing: Math.max(0, 1 - photo - estimated),
  field: !!field.weights,
  fieldNote: segmentNote + (mesh?.tooLarge && !native.length ? 'Large native mesh skipped. ' : '') + field.note,
  training: field.stats,
  tracking: {
    status: temporal.summary.status,
    prompts: temporal.summary.prompts,
    tracks: temporal.summary.tracks.length,
    maskedFrames: temporal.summary.maskedFrames,
  },
}
// Keep the original indexed geometry, colours and evidence untouched. The
// photo layer reuses the exact triangles, with independent UVs at the seams.
let appearance = process.env.SCAN_TSDF_PHOTOS === '1' && fused && !solved.length
  ? await phoneAtlas(fused, session, tracking.rows, cameras, readPhoto).catch(() => undefined)
  : null
const baseFieldNote = summary.fieldNote
async function encodeRoom() {
  summary.fieldNote = baseFieldNote
  if (summary.depthFallback) {
    summary.fieldNote = (summary.depthFallback === 'checkpoint'
      ? (summary.checkpointStage === 'detail'
        ? 'Depth refinement timed out. Showing the last detailed preview. '
        : 'Depth refinement timed out. Showing the initial measured mesh. ')
      : 'Depth fusion unavailable. Showing depth samples. ') + summary.fieldNote
  }

  const doc = new Document(),
    buffer = doc.createBuffer()
  const attr = (type, a) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(Float32Array.from(a))
  const surface = faces.length ? addSurface(doc, attr, faces, image) : null
  const cloud = points ? addPoints(doc, attr, points, kind) : null
  doc
    .getRoot()
    .setDefaultScene(surface ?? cloud)
    .setExtras({ roomReconstruction: { ...summary, tracking: temporal.summary } })
  if (fused) {
    const material = doc.createMaterial().setDoubleSided(true)
      .setExtension('KHR_materials_unlit', doc.createExtension(KHRMaterialsUnlit).createUnlit())
    const primitive = doc.createPrimitive().setMaterial(material)
      .setAttribute('POSITION', attr('VEC3', fused.positions))
      .setAttribute('COLOR_0', attr('VEC3', fused.colors))
      .setIndices(doc.createAccessor().setBuffer(buffer).setType('SCALAR').setArray(fused.faces))
    const node = doc.createNode('Fused depth').setMesh(doc.createMesh().addPrimitive(primitive))
    doc.createScene('Fused depth').setExtras({ derived: 'open3d-tsdf-v1' }).addChild(node)
  }
  if (appearance) {
    const material = doc.createMaterial().setDoubleSided(true)
      .setExtension('KHR_materials_unlit', doc.createExtension(KHRMaterialsUnlit).createUnlit())
      .setBaseColorTexture(doc.createTexture().setImage(appearance.image).setMimeType('image/png'))
    material.getBaseColorTextureInfo().setMinFilter(9729)
    const primitive = doc.createPrimitive().setMaterial(material)
      .setAttribute('POSITION', attr('VEC3', appearance.positions))
      .setAttribute('TEXCOORD_0', attr('VEC2', appearance.uv))
    const node = doc.createNode('Depth photos').setMesh(doc.createMesh().addPrimitive(primitive))
    doc.createScene('Depth photos').setExtras({ derived: 'phone-projected-v1', ...appearance.stats }).addChild(node)
  }
  if (planes.anchors.length) {
    const anchors = doc.createScene('Measurements')
    for (const a of planes.anchors)
      anchors.addChild(doc.createNode(a.nodeName).setTranslation(a.center).setRotation(a.rotation).setExtras(a))
  }
  const io = new NodeIO().registerExtensions([KHRMaterialsUnlit]).setVertexLayout(VertexLayout.SEPARATE)
  const glb = await io.writeBinary(doc)
  return field.weights ? withField(glb, field.weights, { frames: field.frames }) : glb
}
// An optional review layer must never displace the measured geometry or
// make an otherwise publishable room exceed the server and viewer limit.
let bytes = await encodeRoom()
if (appearance && bytes.byteLength > 96 * 1024 * 1024) {
  appearance = null
  bytes = await encodeRoom()
}
if (fused && bytes.byteLength > 96 * 1024 * 1024) {
  fused = null
  summary.depthFallback = 'samples'
  delete summary.fusedDepth
  delete summary.checkpointStage
  bytes = await encodeRoom()
}
await writeFile(path('room.glb'), bytes)
await writeFile(path('summary.json'), JSON.stringify(summary))
