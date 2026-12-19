/**
 * Remove horizontal plane annotations BEFORE validating a Quest room. Run the
 * production scene-plan path, then compare with the withheld single-floor contour.
 * The point-only baseline remains separate, including when this path abstains.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { questCamera, questRoom } from '../server/quest_room.ts'
import { floorPlanFromScenePlanes } from '../server/floor_plan.ts'

const [suite, points, output] = process.argv.slice(2)
if (!suite || !points || !output) {
  throw new Error('Usage: node scripts/compare-simulator-walls.mjs SUITE POINT_RESULTS NEW_OUTPUT')
}
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const tags = readdirSync(suite).filter(t => existsSync(join(suite, t, 'replay.json'))).sort()
if (!tags.length) throw new Error('Expected a converted simulator suite')
mkdirSync(output, { mode: 0o700 })

async function fit(folder, destination) {
  const room = read(join(folder, 'room.json'))
  const { schema, source, units, coordinates, alignedToScan, epoch } = room
  const planes = room.planes.filter(plane => plane.label === 'Wall')
  const cameras = readFileSync(join(folder, 'sess-meta-posed', 'keyframes.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse).map(questCamera)
  if (!planes.length) return null
  const sceneGraph = questRoom({ schema, source, units, coordinates, alignedToScan, epoch, planes }, cameras)
  if (typeof sceneGraph === 'string') throw new Error(`${folder}: ${sceneGraph}`)
  const outputJsonPath = join(destination, 'room.floor-plan.json')
  const result = await floorPlanFromScenePlanes({
    sidecar: { sceneGraph, roomMesh: room.mesh },
    outputJsonPath, outputSvgPath: join(destination, 'room.floor-plan.svg'),
  })
  if (result.status !== 'ok') throw new Error(`${folder}: scene plan failed`)
  return read(outputJsonPath)
}

const directed = (a, b) => Math.max(...a.map(([x, y]) =>
  Math.min(...b.map(([u, v]) => Math.hypot(x - u, y - v)))))

function compare(plan, corners, area) {
  if (!plan || plan.areaM2 === null || plan.rooms.length !== 1) return null
  if (plan.units !== 'm' || plan.frame !== 'scan' || plan.upAxis !== 'y') throw new Error('Incompatible plan frame')
  const outline = plan.rooms[0].polygon
  return {
    areaM2: plan.areaM2,
    absoluteErrorPct: +(100 * Math.abs(plan.areaM2 / area - 1)).toFixed(2),
    cornerWorstM: +Math.max(directed(outline, corners), directed(corners, outline)).toFixed(3),
  }
}

const results = []
for (const tag of tags) {
  const folder = join(suite, tag)
  const destination = join(output, tag)
  mkdirSync(destination)
  const plan = await fit(folder, destination)
  const baseline = read(join(points, tag, 'plan.json'))
  if (baseline.tool !== 'floor-plan-worker') throw new Error('Expected a point-only baseline')
  // Score after solving. Use unrounded reference coordinates for both area and corner errors.
  const floors = read(join(folder, 'room.json')).planes.filter(plane => plane.label === 'Floor')
  if (floors.length !== 1 || floors[0].boundary !== 'contour') throw new Error(`${folder}: expected one floor contour`)
  const corners = floors[0].corners.map(([x, , z]) => [x, -z])
  const area = Math.abs(corners.reduce((sum, [x, y], i) => {
    const [u, v] = corners[(i + 1) % corners.length]
    return sum + x * v - y * u
  }, 0)) / 2
  const pointOnly = compare(baseline, corners, area)
  const meshAndWalls = compare(plan, corners, area)
  results.push({ tag, referenceM2: +area.toFixed(3), pointOnly, meshAndWalls })
}
writeFileSync(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n')
console.table(results.map(({ tag, pointOnly, meshAndWalls }) => ({
  tag,
  pointErrorPct: pointOnly?.absoluteErrorPct ?? null,
  wallErrorPct: meshAndWalls?.absoluteErrorPct ?? null,
  pointWorstM: pointOnly?.cornerWorstM ?? null,
  wallWorstM: meshAndWalls?.cornerWorstM ?? null,
})))
