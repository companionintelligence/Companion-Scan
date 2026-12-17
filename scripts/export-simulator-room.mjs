// Convert local Meta XR Simulator scene records and calibrated images to glTF.
// Usage: node scripts/export-simulator-room.mjs INPUT_DIR OUTPUT_DIR "Room name"
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { Document, NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import {
  appendUnlabelledVolumes,
  readScene,
  readCameras,
  scanSidecar,
  facesOf,
  hash,
  check,
} from './lib/simulator-gltf.mjs'
import { bake } from './lib/simulator-texture.mjs'
import { floorPlanFromScenePlanes } from '../server/floor_plan.ts'
const [root, out, name] = process.argv.slice(2)
check(name && name.length < 100, 'Supply input, output, room name')
const load = async (p) => readFile(join(root, p), 'utf8')
const maybe = async (p) =>
  load(p).catch((e) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })
const scene = await load('bounds/scene.csv')
const anchors = readScene(name, scene, await maybe('bounds/floor.csv'), await maybe('bounds/ceiling.csv'))
const detailed = await maybe('bounds/spaces.json')
if (detailed) appendUnlabelledVolumes(anchors, JSON.parse(detailed).spaces)
const cameras = readCameras(JSON.parse(await load('transforms.json')))
const right = await maybe('transforms-right.json')
if (right) {
  const other = readCameras(JSON.parse(right), 'right')
  check(other.length === cameras.length, 'Incomplete stereo capture')
  cameras.push(...other)
}
check(new Set(cameras.map((c) => c.file)).size === cameras.length, 'Duplicate camera image path')
const sidecar = scanSidecar(name, anchors, cameras)
const nodes = anchors.map((a) => facesOf(a))
for (const [i, a] of anchors.entries()) if (a.boundary === 'contour') nodes[i][0].nonRectangular = true
const { jpeg, covered, texels } = await bake(root, nodes.flat(), cameras)
const summary = {
  name,
  simulated: true,
  source: 'Meta XR Simulator',
  units: 'm',
  axis: 'OpenXR STAGE +Y up, -Z forward',
  anchors: anchors.length,
  objects: sidecar.detectionCount,
  points: anchors.filter((a) => a.boundary === 'point').length,
  surfaces: sidecar.sceneGraph.planes.length,
  cameras: cameras.length,
  sceneSha256: hash(scene),
  projectedTexels: covered,
  atlasTexels: texels,
  geometry:
    'Recorded polygons and bounding volumes. Image projection is approximate. Unseen regions retain semantic colours.',
}
const doc = new Document(),
  buffer = doc.createBuffer('room'),
  world = doc.createScene(name).setExtras(summary)
doc.getRoot().setDefaultScene(world)
const unlit = doc.createExtension(KHRMaterialsUnlit)
const atlas = doc
  .createTexture('Projected simulator images')
  .setImage(jpeg)
  .setMimeType('image/jpeg')
  .setURI('room.jpg')
const material = doc
  .createMaterial('Simulator colour')
  .setBaseColorTexture(atlas)
  .setMetallicFactor(0)
  .setExtension('KHR_materials_unlit', unlit.createUnlit())
const objectMaterial = doc
  .createMaterial('Object colour')
  .setBaseColorTexture(atlas)
  .setMetallicFactor(0)
  .setDoubleSided(true)
  .setExtension('KHR_materials_unlit', unlit.createUnlit())
const attribute = (kind, a) => doc.createAccessor().setBuffer(buffer).setType(kind).setArray(a)
let triangles = 0
for (const [i, a] of anchors.entries()) {
  const positions = [],
    uv = [],
    normals = [],
    indices = []
  for (const f of nodes[i]) {
    const offset = positions.length / 3
    indices.push(...f.indices.map((v) => v + offset))
    triangles += f.indices.length / 3
    positions.push(...f.corners.flatMap((c) => c.map((v, j) => v - a.center[j])))
    uv.push(...f.atlasUV.flat())
    for (const _ of f.corners) normals.push(...f.normal)
  }
  const prim =
    a.boundary === 'point'
      ? doc
          .createPrimitive()
          .setMode(0)
          .setAttribute('POSITION', attribute('VEC3', new Float32Array([0, 0, 0])))
      : doc
          .createPrimitive()
          .setIndices(attribute('SCALAR', new Uint16Array(indices)))
          .setAttribute('POSITION', attribute('VEC3', new Float32Array(positions)))
          .setAttribute('NORMAL', attribute('VEC3', new Float32Array(normals)))
          .setAttribute('TEXCOORD_0', attribute('VEC2', new Float32Array(uv)))
          .setMaterial(a.role === 'surface' ? material : objectMaterial)
  const mesh = doc.createMesh(a.nodeName).addPrimitive(prim)
  world.addChild(
    doc
      .createNode(a.nodeName)
      .setMesh(mesh)
      .setTranslation(a.center)
      .setExtras({ ...a, ...(a.role === 'object' ? { objectId: a.id } : {}) }),
  )
}
const cameraRig = doc.createNode('Captured views')
world.addChild(cameraRig)
for (const [i, c] of cameras.entries()) {
  const name = c.eye + ' ' + i
  const camera = doc
    .createCamera(name)
    .setType('perspective')
    .setYFov(2 * Math.atan(c.h / (2 * c.fy)))
    .setAspectRatio(c.w / c.h)
    .setZNear(0.025)
    .setZFar(100)
  cameraRig.addChild(
    doc.createNode(name).setCamera(camera).setTranslation(c.position).setRotation(c.rotation).setExtras(c),
  )
}
const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
await mkdir(out, { recursive: true })
await io.write(join(out, 'room.gltf'), doc)
const binary = await io.writeBinary(doc)
await writeFile(join(out, 'room.glb'), binary)
for (const file of ['room.gltf', 'room.glb']) {
  const read = (await io.read(join(out, file))).getRoot()
  check(
    read.listCameras().length === cameras.length && read.listMeshes().length === anchors.length,
    'Reopened room differs',
  )
  check(read.listTextures()[0]?.getImage()?.length === jpeg.length, 'Missing projected images')
}
const json = (file, data) => writeFile(join(out, file), JSON.stringify(data, null, 2) + '\n')
await json('scan.json', sidecar)
await json('anchors.json', anchors)
await json('cameras.json', cameras)
const plan = await floorPlanFromScenePlanes({
  sidecar,
  outputJsonPath: join(out, 'plan.json'),
  outputSvgPath: join(out, 'plan.svg'),
})
check(plan.status === 'ok' || plan.manifest?.status === 'ok', 'No floor plan: ' + JSON.stringify(plan).slice(0, 270))
const saved = JSON.parse(await readFile(join(out, 'plan.json'), 'utf8'))
const result = {
  ...summary,
  triangles,
  glbSha256: hash(binary),
  areaM2: saved.areaM2,
  heightM: saved.ceilingHeightM,
  wallCount: saved.walls.length,
}
await json('summary.json', result)
console.log(result)
