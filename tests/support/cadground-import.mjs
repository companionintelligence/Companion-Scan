/** Optional interoperability check. Point this at a trusted local CADground 0.5.0
 * npm package directory and the directory from mock-editor-cadground.spec.ts.
 * No package installation, client login, live project or remote request. */
import { readFile } from 'node:fs/promises'
import { strict as assert } from 'node:assert'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const [, , upstream, output] = process.argv
assert.ok(upstream && output, 'Pass CADground package and editor test output directories')
const version = JSON.parse(await readFile(resolve(upstream, 'package.json'), 'utf8')).version
assert.equal(version, '0.5.0')
const load = path => import(pathToFileURL(resolve(upstream, 'src', path)).href)
const { loadSceneAssetData } = await load('clouds/loadPointCloud.js')
const { parseModelFile, prepareImportedModel } = await load('import/modelImport.js')

const glb = await readFile(resolve(output, 'handoff.glb'))
const bytes = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength)
const scan = await loadSceneAssetData(bytes, 'room-surfaces.glb')
const box = scan.geometry.boundingBox
const dimensions = box.max.clone().sub(box.min).toArray()
assert.deepEqual(scan.sourceMeshStatistics, { vertexCount: 42, faceCount: 14 })
assert.ok(dimensions.every((n, i) => Math.abs(n - [4, 3, 2.5][i]) < 0.001))
const file = new File([await readFile(resolve(output, 'draft.obj'))], 'room-planes.obj')
const parsed = await parseModelFile(file)
const model = prepareImportedModel(parsed, file.name, 'files/' + file.name, { anchor: 'origin' })
assert.equal(model.source.unit, 'meters')
assert.equal(model.source.sourceUpAxis, 'Y')
assert.equal(model.parts.length, 1)
assert.equal(model.parts[0].faces.length, 2)
assert.equal(model.parts[0].name, 'Plane_1')
const extent = model.bounds.max.map((v, i) => v - model.bounds.min[i])
assert.deepEqual(extent, [4, 3, 0])
console.log(JSON.stringify({ version, scan: scan.sourceMeshStatistics, dimensions, draft: model.parts[0].name, extent }, null, 2))

// Optional recorded Meta room fixtures. Exercise the measured reference planes in
// isolation, never as an input to a reconstruction benchmark. No physical fit claim.
const [, , , , rooms, rgbd, destination] = process.argv
if (rooms || rgbd || destination) {
  assert(rooms && rgbd && destination, 'Expected ROOMS RGBD and a fresh output directory')
  const { writeFile, mkdir, readdir } = await import('node:fs/promises')
  const { Matrix4, Vector3 } = await import('three')
  const { scenePlanesGroup } = await import('../../src/export/scene-gltf.ts')
  const { questRoom, questCamera } = await import('../../server/quest_room.ts')
  const { roomGeometry, cadgroundGlb, planeDraft } = await import('../../src/viewer/cadground-mesh.ts')
  const results = []
  await mkdir(destination)
  for (const name of (await readdir(rgbd)).filter(n => /^[A-Za-z0-9-]+$/.test(n))) {
    const raw = JSON.parse(await readFile(resolve(rooms, name, 'room.json'), 'utf8'))
    const rows = (await readFile(resolve(rgbd, name, 'first/keyframes.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
    const room = questRoom(raw, rows.map(questCamera))
    assert(typeof room === 'object' && room && rows.every(row => row.epoch === room.epoch))
    const geometry = roomGeometry({
      scan: { scanId: name, calibrationMethod: 'two-point-ground', calibrationFrameId: 'fixture',
        calibrationStatus: 'provisional', scaleKind: 'metric', localToWorld: new Matrix4().toArray() },
      frame: { method: 'two-point-ground', frameId: 'fixture' }, root: scenePlanesGroup(room.planes, {}), moved: false,
    })
    const draft = planeDraft([geometry])
    const data = await cadgroundGlb([geometry])
    await mkdir(resolve(destination, name))
    await writeFile(resolve(destination, name, 'room-surfaces.glb'), data)
    await writeFile(resolve(destination, name, 'room-planes.obj'), draft)
    const visit = await loadSceneAssetData(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), 'room-surfaces.glb')
    const size = visit.geometry.boundingBox.getSize(new Vector3()).toArray()
    const planeFile = await parseModelFile(new File([draft], 'room-planes.obj'))
    const parts = prepareImportedModel(planeFile, 'room-planes.obj', 'files/room-planes.obj', { anchor: 'origin' })
    const expected = geometry.bounds.getSize(new Vector3())
    assert.equal(visit.sourceMeshStatistics.faceCount, geometry.triangles)
    assert.equal(parts.parts.length, geometry.surfaces.length)
    const drift = Math.max(...size.flatMap((v, i) => [
      Math.abs(v - parts.bounds.size[i]), Math.abs(v - [expected.x, expected.z, expected.y][i]),
    ]))
    assert(drift < 0.001, name + ' changed dimensions')
    results.push({ name, dimensions: size, triangles: geometry.triangles, planeDraftParts: parts.parts.length, maxSpanDriftM: drift })
  }
  assert.equal(results.length, 9)
  await writeFile(resolve(destination, 'rooms.json'), JSON.stringify(results, null, 2))
  console.log(results.length + ' simulator rooms imported')
}
