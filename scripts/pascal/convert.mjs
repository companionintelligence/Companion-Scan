// Optional local worker. Accept only the server-generated IFC and a geometry audit,
// never a user-supplied URL, executable, Pascal scene or IFC path from a request.
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { convertIfcToPascalWithReport } from '@pascal-app/ifc-converter'

const [input, checks, output] = process.argv.slice(2)
const expected = JSON.parse(await readFile(checks, 'utf8'))
const wasm = dirname(createRequire(import.meta.url).resolve('web-ifc'))
const { scene, report } = await convertIfcToPascalWithReport(new Uint8Array(await readFile(input)), undefined, {
  // Default cleanup can merge parallel measured segments or add separators.
  simplify: false, locateWasmFile: name => join(wasm, name),
})
const all = Object.values(scene.nodes)
const root = scene.nodes[scene.rootNodeIds[0]]
const ofType = kind => all.filter(n => n.type === kind)
const walls = ofType('wall')
const levels = ofType('level')
if (!root || !walls.length || levels.length !== 1 || report.replaced.unitFactor || report.replaced.originOffset) {
  throw Error('Unverified level, origin or units')
}
// IFC uses Z up, plan Y = -scan Z. Pascal returns wall centre lines offset by
// half of our explicitly assumed wall thickness. Test along-axis length and
// perpendicular distance with allowance for that offset, in either direction.
const drift = [], missing = [], matched = new Set()
for (const wall of walls) {
  const number = Number(/^Wall (\d+)$/.exec(wall.name)?.[1])
  const w = expected.walls[number-1]
  if (!w || matched.has(number)) throw Error('Ambiguous source wall')
  matched.add(number)
  const [x,z] = wall.start, [u,v] = wall.end
  const delta = Math.abs(Math.hypot(u-x,v-z) - Math.hypot(w.x2-w.x1,w.y2-w.y1))
  const offset = Math.min(
    Math.max(Math.hypot(x-w.x1,z+w.y1), Math.hypot(u-w.x2,v+w.y2)),
    Math.max(Math.hypot(u-w.x1,v+w.y1), Math.hypot(x-w.x2,z+w.y2)))
  if (![delta,offset,wall.height].every(Number.isFinite)) throw Error('Invalid wall geometry')
  if (delta > .005 || offset > .055 || Math.abs(wall.height - w.height) > .005) drift.push(number)
}
for (let k=1;k<=expected.walls.length;k++) if (!matched.has(k)) missing.push(k)
// Preserve both source faces, but flag close parallel centre lines whose
// assumed wall bodies can overlap. Do not infer a pair of separate partitions.
const nearbyFaces = []
for (let i=0; i<walls.length; i++) {
  const w=walls[i], [x,z]=w.start, dx=w.end[0]-x, dz=w.end[1]-z
  const length=Math.hypot(dx,dz)
  for (const v of walls.slice(i+1)) {
    const along=([a,b])=>((a-x)*dx+(b-z)*dz)/length
    const across=([a,b])=>((a-x)*dz-(b-z)*dx)/length
    const a=along(v.start), b=along(v.end)
    if (Math.min(Math.max(a,b),length)-Math.max(Math.min(a,b),0) < .05 ||
        Math.abs(across(v.start)-across(v.end)) > .04*Math.abs(a-b) ||
        Math.min(Math.abs(across(v.start)),Math.abs(across(v.end))) >= (w.thickness+v.thickness)/2) continue
    nearbyFaces.push([w.name,v.name])
  }
}
const hosted = new Set(), restoredCentres = []
for (const item of [...ofType('door'), ...ofType('window')]) {
  const id = Number(/^(?:Door|Window) (\d+)$/.exec(item.name)?.[1])
  const o = expected.openings[id-1], host = scene.nodes[item.parentId]
  if (!o || o.kind !== item.type || host?.type !== 'wall' || host.name !== 'Wall ' + o.wall ||
      item.wallId !== host.id || drift.includes(o.wall) || Math.abs(o.width - item.width) > .005 ||
      Math.abs(o.height - item.height) > .005) continue
  // IFC placements are at the jamb. Pascal positions are wall-local *centres*.
  // Project the measured midpoint on the imported axis, including reversed walls.
  const [x,z] = host.start, dx = host.end[0]-x, dz = host.end[1]-z
  const len = Math.hypot(dx,dz), base = expected.walls[o.wall-1].base
  const along = ((o.x-x)*dx+(o.z-z)*dz)/len, up = o.y-base
  if (![along, up, base, item.width, item.height].every(Number.isFinite) ||
      along < item.width/2-.001 || along+item.width/2 > len+.001 ||
      up < item.height/2-.001 || up+item.height/2 > host.height+.001) continue
  if (Math.hypot(item.position[0]-along,item.position[1]-up) > .001) restoredCentres.push(id)
  item.position = [along,up,0]
  if (item.type === 'window') item.metadata.sillHeight = up-item.height/2
  hosted.add(id)
}
// Pascal defaults a single storey to 2.5 m even with measured walls.
if (Number.isFinite(expected.height) && expected.height > .1 && expected.height <= 100) levels[0].height = expected.height
root.metadata = { ...root.metadata, companionScan: {
  schema: 1, units: 'm', review: true, assumedWallThicknessM: .1, assumedPanelThicknessM: .04,
  sourceWalls: expected.walls.length, editableWalls: walls.length, unmatchedWalls: missing, changedWalls: drift,
  meshFallbacks: ofType('imported-mesh').length, sourceOpenings: expected.openings.length,
  hosted: hosted.size, unverifiedOpenings: expected.openings.flatMap((_,i) => hosted.has(i+1) ? [] : [i+1]),
  nearbyFaces, adjustments: expected.adjustments, restoredCentres, separators: ofType('separator').length, converter: report,
} }
await writeFile(output, JSON.stringify(scene), {flag:'wx', mode:0o600})
