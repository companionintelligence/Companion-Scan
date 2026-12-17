/**
 * Isolated Scan acceptance run: synthetic translated camera walk → real Brush
 * → SOG and compressed PLY → KHR_gaussian_splatting room GLB → reopen.
 * From Scan's root, run Node 26 with this file (its own location is arbitrary).
 * Uses the installed Scan dependencies and executables. No server or API calls.
 * The synthetic poses are known inputs. This does not measure physical accuracy.
 * By default only the JSON summary remains. Set KEEP_ROOM=1 for local inspection.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
process.umask(0o077)
const root = process.cwd()
const local = createRequire(join(root, 'package.json'))
const scan = (name) => import(pathToFileURL(join(root, 'server', name + '.ts')))
const { Jimp } = local('jimp')
const { Document, NodeIO } = await import(pathToFileURL(local.resolve('@gltf-transform/core').replace(/\.cjs$/, '.js')))
const { runSplatTrain } = await scan('splat/splat_train')
const { runSplatFinish } = await scan('splat/splat_finish')
const { splatLayerPlacement } = await scan('layers/splat_layer')
const { readScanLayers } = await scan('layers/scan_layers')
const { readScanGlb, composeWorldExport } = await scan('world_export')
const width = 320,
  height = 240,
  focal = 165,
  frameCount = 24,
  trainIters = Number(process.env.ROOM_ITERS || 1200)
assert(Number.isInteger(trainIters) && trainIters > 0 && trainIters <= 15000)
const scratch = await mkdtemp(join(tmpdir(), 'scan-room-'))
const scansDir = join(scratch, 'scans'),
  sessionId = 'sess-room-20261216',
  scanId = 'scan-a',
  scanFile = 'synthetic.glb'
const sessionDir = join(scansDir, 'sessions', sessionId)
const base = join(scansDir, 'synthetic'),
  ply = base + '.splat.ply'
const provenance = { scanId, sessionId }
const result = {
  started: new Date().toISOString(),
  fixture: {
    width,
    height,
    frameCount,
    trainIters,
    scene: '4 × 3 × 2.7 m synthetic room, translated camera orbit, supplied poses',
  },
}
function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
// A wall, shelf and desk are axis-aligned boxes. Rays hit the nearer of a
// visible face of the furniture or the inside of the room. Colour depends on
// the actual surface coordinates, not the view or the frame number.
const surfaces = [
  [
    [-2, 0, -1.5],
    [2, 2.7, 1.5],
    [210, 215, 207],
  ],
  [
    [-0.8, 0, -0.55],
    [0.4, 0.78, 0.18],
    [118, 67, 38],
  ],
  [
    [-0.45, 0.78, -0.35],
    [-0.12, 1.1, 0.02],
    [9, 126, 118],
  ],
  [
    [1.42, 0, 0.22],
    [1.99, 2.02, 1.45],
    [193, 142, 57],
  ],
  [
    [-0.9, 0.91, -1.5],
    [0.66, 2.26, -1.44],
    [64, 102, 151],
  ],
  [
    [-2, 0.72, -1.11],
    [-1.93, 1.9, 0.09],
    [128, 44, 45],
  ],
]
function trace(o, d) {
  let best = Infinity,
    m = -1,
    axis = 0
  for (let b = 0; b < surfaces.length; b++) {
    const [lo, hi] = surfaces[b]
    let near = -Infinity,
      far = Infinity,
      na = 0,
      fa = 0
    for (let j = 0; j < 3; j++) {
      const a = (lo[j] - o[j]) / d[j],
        c = (hi[j] - o[j]) / d[j]
      if (Math.min(a, c) > near) {
        near = Math.min(a, c)
        na = j
      }
      if (Math.max(a, c) < far) {
        far = Math.max(a, c)
        fa = j
      }
    }
    if (near > far || far <= 0) continue
    const t = near > 0 ? near : far
    if (t < best) {
      best = t
      m = b
      axis = near > 0 ? na : fa
    }
  }
  if (m < 0) throw Error('Uncovered ray')
  const x = o[0] + best * d[0],
    y = o[1] + best * d[1],
    z = o[2] + best * d[2]
  const u = (axis === 0 ? z : x) + 2,
    v = (axis === 1 ? z : y) + 2
  const floor = m === 0 && axis === 1 && y < 1
  const c = floor ? [167, 131, 90] : surfaces[m][2]
  const checker = (Math.floor(u * 4) + Math.floor(v * 4)) % 2
  const stripe = (Math.floor(u * 7 + 1) + Math.floor(v * 5)) % 3
  const gain = (0.86 + 0.09 * axis) * (0.78 + 0.2 * checker + 0.06 * stripe + 0.08 * Math.sin(4 * u + v))
  return c.map((k) => Math.round(Math.min(255, k * gain)))
}
async function images() {
  const lines = [],
    hash = createHash('sha256')
  for (let i = 0; i < frameCount; i++) {
    const a = (i * Math.PI * 2) / frameCount,
      si = Math.sin(a),
      co = Math.cos(a)
    const o = [1.13 * si, 1.3 + 0.18 * Math.sin(2 * a), 1.13 * co]
    const image = new Jimp({ width, height, color: 0x000000ff })
    const pixels = image.bitmap.data
    for (let j = 0; j < height; j++)
      for (let k = 0; k < width; k++) {
        const x = (k + 0.5 - width / 2) / focal,
          y = (height / 2 - j - 0.5) / focal
        const c = trace(o, [x * co - si, y, -x * si - co])
        pixels.set(c, 4 * (j * width + k))
      }
    const file = 'kf-' + String(i).padStart(5, '0') + '.jpg'
    const bytes = await image.getBuffer('image/jpeg', { quality: 92 })
    await writeFile(join(sessionDir, file), bytes)
    hash.update(bytes)
    lines.push(
      JSON.stringify({
        index: i,
        file,
        timestamp: 200 * i,
        scaleMode: 'webxr-metric',
        pose: {
          position: { x: o[0], y: o[1], z: o[2] },
          rotation: { x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) },
        },
        intrinsics: { width, height, fx: focal, fy: focal, cx: width / 2, cy: height / 2 },
      }),
    )
  }
  const rows = lines.join('\n') + '\n'
  result.fixture.sha256 = hash.update(rows).digest('hex')
  await writeFile(join(sessionDir, 'keyframes.jsonl'), rows)
  await writeFile(join(sessionDir, 'session.json'), JSON.stringify({ sessionId, frameCount }))
}
async function main() {
  await mkdir(sessionDir, { recursive: true })
  await images()
  const doc = new Document()
  const corners = new Float32Array([-2, 0, -1.5, 2, 0, -1.5, 2, 0, 1.5, -2, 0, 1.5])
  const positions = doc.createAccessor().setType('VEC3').setArray(corners).setBuffer(doc.createBuffer())
  const mesh = doc.createMesh().addPrimitive(doc.createPrimitive().setMode(0).setAttribute('POSITION', positions))
  doc.createScene().addChild(doc.createNode('Floor control points').setMesh(mesh))
  const scanBytes = await new NodeIO().writeBinary(doc)
  await writeFile(base + '.glb', scanBytes)
  let t = Date.now()
  const train = await runSplatTrain({
    sessionDir,
    outputPlyPath: ply,
    autoSolvePoses: false,
    provenance,
    trainIters,
    maxResolution: width,
    shDegree: 1,
    maxSplats: 125000,
    signal: AbortSignal.timeout(3 * 60 * 1000),
  })
  result.train = {
    status: train.status,
    ms: Date.now() - t,
    count: train.gaussianCount,
    quality: train.manifest.quality?.status,
    reasons: train.manifest.quality?.reasons,
  }
  if (train.status !== 'ok')
    throw Error(
      'Training ' + train.status + ' ' + String(train.manifest.error || train.manifest.remediation || '').slice(-1024),
    )
  assert(train.gaussianCount > 0)
  const transforms = JSON.parse(await readFile(join(sessionDir, 'brush-dataset', 'transforms.json'), 'utf8'))
  assert.equal(transforms.frames.length, frameCount)
  result.train.frames = transforms.frames.length
  t = Date.now()
  const finish = await runSplatFinish({
    splatPlyPath: ply,
    outputSogPath: base + '.sog',
    outputCompressedPlyPath: base + '.compressed.ply',
    provenance,
    clean: true,
    gpu: 'cpu',
    iterations: 4,
    signal: AbortSignal.timeout(3 * 60 * 1000),
    splatLayer: {
      scanFile,
      scansDir,
      placement: splatLayerPlacement({ trainTool: 'brush' }),
      source: { trainer: 'brush' },
    },
  })
  result.finish = {
    status: finish.status,
    ms: Date.now() - t,
    sog: finish.manifest.legs?.sog.status,
    compressed: finish.manifest.legs?.compressedPly.status,
    layer: !!finish.manifest.splatGlbPath,
  }
  if (finish.status !== 'ok' || !finish.manifest.splatGlbPath)
    throw Error('Finish ' + (finish.manifest.splatGlbError || finish.manifest.error || 'failed'))
  assert.equal(result.finish.sog, 'ok')
  assert.equal(result.finish.compressed, 'ok')
  const { layers } = await readScanLayers(scansDir, scanFile)
  const record = layers.find((s) => s.type === 'gaussian-splat')
  assert(record && record.file === 'synthetic.splat.glb')
  const layer = await readFile(join(scansDir, record.file))
  const source = { record, bytes: layer.length, read: async () => readScanGlb(layer) }
  const world = {
    worldId: 'world-test',
    name: 'QA room',
    shareSlug: 'qa-place',
    projectId: 'project-test',
    localFrame: { type: 'ENU_Y_UP', units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    scans: [
      {
        scanId,
        filename: scanFile,
        name: 'QA',
        sessionId,
        projectId: 'project-test',
        glbUrl: '/scans/' + scanFile,
        pointCount: 4,
        detectionCount: 0,
        layerIndex: [],
        status: 'ready',
        localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      },
    ],
    things: [],
    thingObservations: [],
    editPatches: [],
    jobs: [],
    members: [],
    createdAt: result.started,
    updatedAt: result.started,
  }
  const out = await composeWorldExport(world, new Map([[scanId, await readScanGlb(scanBytes)]]), {
    includeLayers: true,
    scanLayers: new Map([[scanId, [source]]]),
  })
  assert.equal(out.layerCount, 1)
  assert.equal(out.scanCount, 1)
  assert.equal(out.layersLeftOut.length, 0)
  await writeFile(base + '.world.glb', out.bytes)
  const reloaded = await readScanGlb(await readFile(base + '.world.glb'))
  const primitives = reloaded
    .getRoot()
    .listMeshes()
    .flatMap((m) => m.listPrimitives())
  const counts = primitives
    .filter((p) => p.getExtension('KHR_gaussian_splatting'))
    .map((p) => p.getAttribute('POSITION').getCount())
  assert.equal(counts.length, 1)
  assert(counts[0] > 0 && counts[0] <= train.gaussianCount)
  assert(primitives.some((p) => p.getAttribute('POSITION').getCount() === 4))
  result.export = {
    scanCount: out.scanCount,
    layerCount: out.layerCount,
    reopenedGaussians: counts[0],
    warnings: out.warnings.length,
  }
  result.files = {}
  for (const name of ['.splat.ply', '.compressed.ply', '.sog', '.splat.glb', '.world.glb']) {
    const bytes = await readFile(base + name)
    result.files[name] = { bytes: bytes.length, sha256: sha(bytes) }
  }
  assert.equal(train.manifest.quality?.status, 'ready', 'Quality gate')
}
try {
  await main()
  result.ok = true
} catch (err) {
  result.ok = false
  result.error = String(err.stack).slice(0, 1550)
  process.exitCode = 1
} finally {
  result.ended = new Date().toISOString()
  if (process.env.KEEP_ROOM === '1') result.scratch = scratch
  else await rm(scratch, { recursive: true, force: true })
  console.log(JSON.stringify(result, null, 2))
}
