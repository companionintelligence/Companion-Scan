/** Exercise every joint of each generated simulator-fit-glb.mjs fixture.
 * Optional: check every adjustment and the actual browser downloads against
 * a trusted local CADground 0.5.0 Model importer. Never feeds a solver. */
import { NodeIO } from '@gltf-transform/core'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Vector3, Matrix4 } from 'three'
import assert from 'node:assert/strict'
import { roomDraft, roomSurfaces, moveRoom } from '../../src/viewer/room-draft.ts'
import { draftObj, designSurfaces } from '../../src/viewer/fit-design.ts'

const [, , fixtures, upstream, browser] = process.argv
assert(fixtures && (!browser || upstream), 'Pass the fixture directory [CADground package [browser output directory]]')
let importer
if (upstream) {
  const pkg = JSON.parse(await readFile(resolve(upstream, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '0.5.0')
  importer = await import(pathToFileURL(resolve(upstream, 'src/import/modelImport.js')).href)
}
const exports = browser ? await readdir(browser, { recursive:true }) : []
async function verify(text, draft) {
  const surfaces = designSurfaces(text, new Matrix4())
  // Shared OBJ indices are necessary even where the coordinates coincide.
  assert.equal(text.match(/^v /gm)?.length, (draft.length - 2) * 2)
  assert.deepEqual(surfaces.map(s => s.triangles), draft.map(s => s.triangles))
  const edges = new Set()
  for (const surface of surfaces) for (const triangle of surface.triangles) {
    for (const [i, a] of triangle.entries()) {
      const k = JSON.stringify([a, triangle[(i+1)%3]])
      assert(!edges.has(k))
      edges.add(k)
    }
  }
  for (const k of edges) assert(edges.has(JSON.stringify(JSON.parse(k).reverse())))
  if (!importer) return
  const file = new File([text], 'draft-scan.obj')
  const parsed = await importer.parseModelFile(file)
  const model = importer.prepareImportedModel(parsed, file.name, 'files/' + file.name, {anchor:'origin'})
  assert.equal(model.source.unit, 'meters')
  assert.equal(model.source.sourceUpAxis, 'Y')
  assert.deepEqual(model.parts.map(p => p.faces.length), draft.map(s => s.triangles.length))
  for (const [to, from] of [0,2,1].entries()) {
    const values = draft.flatMap(s => s.triangles.flat().map(p => p[from]))
    assert(Math.abs(model.bounds.size[to] - (Math.max(...values) - Math.min(...values))) < .001)
  }
}
const results = []
for (const name of ['Bedroom','Corridor','Furniture-filledRoom','GameRoom','High-ceilingRoom','L-shapeRoom','LivingRoom','Office','TrapezoidalRoom']) {
  const doc = await new NodeIO().read(resolve(fixtures, name + '.glb'))
  const nodes = doc.getRoot().listNodes().filter(n => ['floor','ceiling'].includes(n.getExtras().semanticLabel))
  const surfaces = nodes.map((node, i) => {
    const primitive = node.getMesh().listPrimitives()[0]
    const position = primitive.getAttribute('POSITION').getArray()
    const index = primitive.getIndices().getArray()
    const matrix = new Matrix4().fromArray(node.getWorldMatrix())
    const triangles = []
    for (let j=0; j<index.length; j+=3) {
      triangles.push([...index.slice(j,j+3)].map(v => new Vector3().fromArray(position,3*v).applyMatrix4(matrix).toArray()))
    }
    return {id:String(i), label:node.getExtras().semanticLabel, triangles}
  })
  const room = roomDraft(surfaces)
  let adjustments = 0
  for (let i=0; i<room.outline.length+2; i++) for (const mm of [-50,50]) {
    const draft = roomSurfaces(moveRoom(room,i,mm))
    await verify(draftObj(draft, new Matrix4()), draft)
    adjustments++
    if (browser && i === 0 && mm === 50) {
      const paths = exports.filter(path => path.endsWith('/' + name + '-joined.obj'))
      assert.equal(paths.length, 1, name + ' needs one browser export')
      const text = await readFile(resolve(browser, paths[0]), 'utf8')
      // Three's GLB loader may round the scene transform to float precision.
      const actual = designSurfaces(text, new Matrix4())
      const vertices = planes => planes.flatMap(s => s.triangles.flat(2))
      const expected = vertices(draft)
      assert.equal(vertices(actual).length, expected.length)
      assert(vertices(actual).every((v,j) => Math.abs(v - expected[j]) < .001))
      await verify(text, actual)
    }
  }
  results.push({ name, walls:room.outline.length, adjustments, cadground:!!upstream, browser:!!browser })
}
console.log(JSON.stringify(results, null, 2))
