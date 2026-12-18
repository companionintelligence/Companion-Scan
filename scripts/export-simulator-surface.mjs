// Usage: node scripts/export-simulator-surface.mjs CAPTURE_DIR EXPORTED_ROOM_DIR [TRAINED_FIELD_DIR [CORRECTED_DIR]] [--supplement DIR] [--photos-only|--complete]
// Requires a completed export-simulator-room pass and the original global mesh.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NodeIO, Document } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import sharp from 'sharp'
import { check, hash, readCameras } from './lib/simulator-gltf.mjs'
import {
  colourFromPoints,
  nativeFaces,
  atlas,
  projectViews,
  finish,
  minIncidence,
  side,
} from './lib/simulator-surface.mjs'

const args = process.argv.slice(2)
const flag = args.indexOf('--supplement')
const extraDir = flag < 0 ? null : args.splice(flag, 2)[1]
check(flag < 0 || (extraDir && !extraDir.startsWith('--')), 'Supply a directory for extra views')
const photosOnly = args.at(-1) === '--photos-only'
const complete = args.at(-1) === '--complete'
if (photosOnly || complete) args.pop()
const [src, out, field, corrected] = args
check(
  args.every((arg) => !arg.startsWith('--')),
  'Unknown or conflicting colour options',
)
check(!complete || field, 'Complete colour requires a trained field')
check(args.length <= 4 && (!corrected || field), 'A corrected mesh requires its field directory')
check(src && out, 'Supply a simulator capture and the output directory from export-simulator-room')
const load = async (...names) => JSON.parse(await readFile(join(...names), 'utf8'))
const mesh = (await load(src, 'bounds', 'spaces.json')).spaces.find((m) => m.label === 'GLOBAL_MESH')
check(mesh && /^mesh-\d+\.bin$/.test(mesh.meshFile), 'Missing global mesh')
const bytes = await readFile(join(src, 'bounds', mesh.meshFile))
let geometryMesh = mesh,
  geometryBytes = bytes
const rawHash = hash(bytes)
if (corrected) {
  geometryMesh = await load(corrected, 'corrected.json')
  check(geometryMesh.meshSha256 === rawHash, 'Corrected mesh belongs to a different source mesh')
  check(
    geometryMesh.fieldSha256 === hash(await readFile(join(field, 'field.npz'))),
    'Corrected mesh belongs to a different field',
  )
  geometryBytes = await readFile(join(corrected, 'corrected.bin'))
  check(geometryMesh.correctedMeshSha256 === hash(geometryBytes), 'Rebuilt mesh changed after fusion')
}
const faces = nativeFaces(geometryMesh, geometryBytes),
  s = atlas(faces)
const logged = await load(out, 'cameras.json')
const cameras = readCameras(await load(src, 'transforms.json'))
if (logged.some((c) => c.eye === 'right'))
  cameras.push(...readCameras(await load(src, 'transforms-right.json'), 'right'))
check(cameras.length > 0 && cameras.length === logged.length && cameras.length < 65535, 'Incomplete cameras')
let estimate
if (field) {
  const [metrics, guidance, geometry] = await Promise.all(
    ['metrics', 'guidance', 'geometry'].map((k) => load(field, k + '.json')),
  )
  const inventory = new Map(metrics.manifest.map((c) => [c.source, c.sha256]))
  check(
    guidance.mesh_sha256 === rawHash &&
      inventory.size === logged.length &&
      logged.every((c) => inventory.get(c.file) === c.sha256),
    'Field belongs to a different capture',
  )
  if (!photosOnly) {
    const data = await readFile(join(field, 'field-points.glb'))
    const model = await new NodeIO().registerExtensions([KHRMaterialsUnlit]).readBinary(data)
    const mesh = model.getRoot().listMeshes()[0]
    const prim = mesh.listPrimitives()[0]
    check(
      prim.getMode() === 0 &&
        mesh.getExtras().frame === 'OpenXR STAGE' &&
        prim.getAttribute('POSITION').getCount() === geometry.points,
      'Expected registered field points',
    )
    estimate = colourFromPoints(
      prim.getAttribute('POSITION').getArray(),
      prim.getAttribute('COLOR_0').getArray(),
    )
  }
}
const { name } = await load(out, 'summary.json')
const textureCameras = []
if (extraDir) {
  const proof = await load(extraDir, 'verified.json')
  check(
    proof.room === name.replaceAll(' ', '') &&
      proof.meshMatches &&
      proof.spacesMatch &&
      proof.calibrationMatches &&
      proof.meshSHA256?.includes(rawHash),
    'Supplement belongs to another room',
  )
  const left = readCameras(await load(extraDir, 'transforms.json'))
  const right = readCameras(await load(extraDir, 'transforms-right.json'), 'right')
  check(
    left.length === right.length && left.length === proof.stereoPairs && left.length * 2 === proof.eyes,
    'Incomplete supplemental stereo',
  )
  const seen = new Set(logged.map((c) => c.sha256))
  for (const c of [...left, ...right]) {
    const ref = cameras.find((v) => v.eye === c.eye)
    check(
      ref && ['w', 'h', 'fx', 'fy', 'cx', 'cy'].every((k) => Math.abs(ref[k] - c[k]) < 1e-4),
      'Supplemental calibration mismatch',
    )
    check(!seen.has(c.sha256), 'Duplicate supplemental photograph')
    seen.add(c.sha256)
    textureCameras.push({ ...c, file: 'supplement/' + c.file, role: 'texture-only' })
    cameras.push(c)
  }
}
await projectViews(faces, s, cameras, async (c, id) => {
  const base = id < logged.length
  const raw = await readFile(join(base ? src : extraDir, c.file))
  const expected = base ? logged[id] : c
  check(c.file === expected.file && hash(raw) === expected.sha256, 'Source changed, re-export first')
  const { data, info } = await sharp(raw, { limitInputPixels: 8192 ** 2 })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  check(info.width === c.w && info.height === c.h && info.channels === 3, 'Source dimensions changed')
  return { pixels: data }
})
const coverage = finish(faces, s, cameras, estimate, !!corrected, complete)

const meta = {
  name,
  stage: 'OpenXR STAGE',
  source: corrected ? 'field-derived' : 'XR_META_spatial_entity_mesh',
  meshSha256: rawHash,
  ...(corrected ? { correctedMeshSha256: hash(geometryBytes), fieldSha256: geometryMesh.fieldSha256 } : {}),
  triangles: faces.length,
  vertices: geometryMesh.vertices,
  cameras: cameras.length,
  additionalViews: textureCameras.length,
  minIncidence,
  texelsPerMetre: s.scale,
  ...coverage,
  colourMode: estimate ? 'photos-and-estimates' : 'photos-only',
  notes:
    'World-space projection with per-tap depth validation. Compatible camera samples may blend. ' +
    (estimate
      ? 'Estimates include local interpolation of compatible photos on the same triangle within 8 cm, or field points within 14 cm and 4.5 cm of the face plane. '
      : '') +
    (complete
      ? 'Colour estimates also include connected surface interpolation along paths up to 1 m. '
      : '') +
    'Slate denotes missing colour. ' +
    (corrected
      ? 'Derived positions, face order and winding retained.'
      : 'Original positions and face order retained. Winding is consistent across smooth patches.'),
}
const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
const doc = new Document(),
  buf = doc.createBuffer(),
  unlit = doc.createExtension(KHRMaterialsUnlit)
const jpeg = await sharp(s.rgb, { raw: { width: side, height: side, channels: 3 } })
  .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
  .toBuffer()
const mat = doc
  .createMaterial('Visible stereo samples')
  .setMetallicFactor(0)
  .setBaseColorTexture(doc.createTexture().setImage(jpeg).setMimeType('image/jpeg'))
  .setExtension('KHR_materials_unlit', unlit.createUnlit())
mat.getBaseColorTextureInfo().setMinFilter(9729)
const xyz = [],
  uv = []
for (const f of faces) {
  const vertices = [f.a, f.b, f.c]
  for (const i of f.reverse ? [0, 2, 1] : [0, 1, 2]) {
    const j = (i + 3 - f.start) % 3
    xyz.push(...vertices[j].toArray())
    uv.push(...f.uv[j])
  }
}
const accessor = (t, a) => doc.createAccessor().setBuffer(buf).setType(t).setArray(new Float32Array(a))
const prim = doc
  .createPrimitive()
  .setAttribute('POSITION', accessor('VEC3', xyz))
  .setAttribute('TEXCOORD_0', accessor('VEC2', uv))
  .setMaterial(mat)
const model = doc.createMesh('Global mesh').addPrimitive(prim)
const scene = doc
  .createScene(name + ' · Surface')
  .addChild(doc.createNode('GLOBAL_MESH').setMesh(model).setExtras(meta))
doc.getRoot().setDefaultScene(scene)
await io.write(join(out, 'surface.glb'), doc)
await writeFile(
  join(out, 'surface.json'),
  JSON.stringify({
    ...meta,
    textureCameras,
    dominantCameraByTriangle: faces.map((f) => f.primary),
    coverageByTriangle: faces.map((f) => +f.coverage.toFixed(4)),
    interpolatedByTriangle: faces.map((f) => +f.interpolated.toFixed(4)),
    estimatedByTriangle: faces.map((f) => +f.estimated.toFixed(4)),
    continuedByTriangle: faces.map((f) => +(f.completed || 0).toFixed(4)),
    windingReversed: faces.map((f) => Number(f.reverse)),
  }),
)
console.log(name, faces.length, coverage.projectedAreaFraction)
