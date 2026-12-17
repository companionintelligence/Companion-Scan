// Pair a measured OpenXR room with a radiance-field extraction of the same capture.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { mergeDocuments, unpartition } from '@gltf-transform/functions'
import { check, hash } from './lib/simulator-gltf.mjs'

const [out, nerf] = process.argv.slice(2)
check(out && nerf, 'Specify room export and field directories')
const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
const bytes = await readFile(join(out, 'room.glb'))
const doc = await io.readBinary(bytes)
const scene = doc.getRoot().getDefaultScene()
const photos = doc
  .getRoot()
  .listNodes()
  .filter((n) => n.getCamera())
  .map((n) => n.getExtras())
const metrics = JSON.parse(await readFile(join(nerf, 'metrics.json'), 'utf8'))
const stats = JSON.parse(await readFile(join(nerf, 'geometry.json'), 'utf8'))
const learned = await readFile(join(nerf, 'field-points.glb'))
const points = await io.readBinary(learned)
const fieldMesh = points.getRoot().listMeshes()[0]
const prim = fieldMesh?.listPrimitives()[0]
check(
  prim?.getMode() === 0 &&
    prim.getAttribute('POSITION')?.getCount() === stats.points &&
    prim.getAttribute('COLOR_0')?.getCount() === stats.points,
  'Invalid density samples',
)
const extras = fieldMesh.getExtras()
check(extras.frame === 'OpenXR STAGE' && extras.up === '+Y' && extras.units === 'metre', 'Coordinate system mismatch')
const byImage = new Map(metrics.manifest.map((m) => [m.source, m.sha256]))
check(
  photos.length && photos.length === byImage.size && photos.every((c) => c.sha256 && byImage.get(c.file) === c.sha256),
  'Field was trained on different images',
)
const info = {
  imageCount: photos.length,
  points: stats.points,
  units: 'm',
  frame: extras.frame,
  heldOutPSNRdB: metrics.heldout_pre_refit.psnr_db,
  roomSha256: hash(bytes),
  pointsSha256: hash(learned),
  checkpointSha256: hash(await readFile(join(nerf, 'field.pt'))),
  note: 'OpenXR anchors and camera poses are in the default scene. The second scene is a learned point estimate. The neural network is a separate checkpoint.',
}
const merged = mergeDocuments(doc, points)
const field = merged.get(points.getRoot().listScenes()[0])
field.setName(scene.getName() + ' · NeRF points').setExtras(info)
scene.setExtras({ ...scene.getExtras(), field: info })
doc.getRoot().setDefaultScene(scene)
await doc.transform(unpartition())
const binary = await io.writeBinary(doc)
const verify = (await io.readBinary(binary)).getRoot()
check(
  verify.listScenes().length === 2 &&
    verify.listCameras().length === photos.length &&
    verify.listMeshes().length === scene.getExtras().anchors + 1,
  'Combined scene lost data',
)
await writeFile(join(out, 'combined.glb'), binary)
await writeFile(join(out, 'combined.json'), JSON.stringify({ ...info, sha256: hash(binary) }, null, 2) + '\n')
console.log(scene.getName(), photos.length, stats.points)
