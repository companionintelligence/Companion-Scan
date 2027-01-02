/** Prepare a disposable editor replay. The reference planes join the registered
 * depth points only AFTER reconstruction. Never feed this back to a solver.
 * node tests/support/simulator-fit-glb.mjs ROOMS RGBD FUSED OUTPUT Office */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { questCamera, questRoom } from '../../server/quest_room.ts'
import { scenePlanesGroup } from '../../src/export/scene-gltf.ts'

const [rooms, rgbd, fused, output, name] = process.argv.slice(2)
assert(rooms && rgbd && fused && output && /^[A-Za-z0-9-]+$/.test(name ?? ''), 'Expected 4 paths and a simulator room name')
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const rows = (await readFile(join(rgbd, name, 'first/keyframes.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
const summary = await read(join(fused, name, 'summary.json'))
assert(summary.scale === 'metric' && summary.poseSource === 'capture' && summary.cameras === rows.length)
assert(rows.every(row => row.arRunId === 'virtual-' + name + '-first' && row.epoch === summary.epoch))
const raw = await read(join(rooms, name, 'room.json'))
const room = questRoom(raw, rows.map(questCamera))
assert(typeof room === 'object', 'Room plane frame disagrees with the recorded walk')
const planes = scenePlanesGroup(room.planes, {})
const io = new NodeIO().registerExtensions([KHRMaterialsUnlit])
const replay = await io.readBinary(await readFile(join(fused, name, 'room.glb')))
const cloud = replay.getRoot().listScenes().find(scene => scene.getName() === 'Room points').listChildren()[0]
const points = cloud.getMesh().listPrimitives()[0]
assert.equal(cloud.getExtras().source, 'registered depth')
assert.equal(points.getMode(), Primitive.Mode.POINTS)
assert.equal(points.getAttribute('POSITION').getCount(), summary.points)
const doc = new Document()
const buffer = doc.createBuffer()
const scene = doc.createScene(name).setExtras({ simulation: true })
const vec = array => doc.createAccessor().setType('VEC3').setArray(array).setBuffer(buffer)
const p = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', vec(points.getAttribute('POSITION').getArray()))
if (points.getAttribute('COLOR_0')) p.setAttribute('COLOR_0', vec(points.getAttribute('COLOR_0').getArray()))
scene.addChild(doc.createNode('Room points').setMatrix(cloud.getWorldMatrix()).setMesh(doc.createMesh().addPrimitive(p))
  .setExtras({ source: 'registered depth', epoch: room.epoch }))
for (const node of planes.children) {
  if (!node.isMesh) continue
  const indices = doc.createAccessor().setType('SCALAR').setArray(node.geometry.index.array).setBuffer(buffer)
  const primitive = doc.createPrimitive().setAttribute('POSITION', vec(node.geometry.attributes.position.array)).setIndices(indices)
  scene.addChild(doc.createNode(node.name).setTranslation(node.position.toArray()).setRotation(node.quaternion.toArray())
    .setExtras({ ...node.userData, epoch: room.epoch }).setMesh(doc.createMesh().addPrimitive(primitive)))
}
await mkdir(output, { recursive: true })
await writeFile(join(output, name + '.glb'), await io.writeBinary(doc), { flag: 'wx', mode: 0o600 })
console.log(name, summary.points, 'registered depth points and', scene.listChildren().length - 1, 'reference planes')
