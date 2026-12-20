/**
 * Remove horizontal plane annotations BEFORE validating a Quest room. Run the
 * production scene-plan path, then compare with the withheld single-floor contour.
 * The point-only baseline remains separate, including when this path abstains.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { distance, edges, pointSegmentDistance } from '../server/agent_mcp/spatial_geometry.ts'
import { questCamera, questRoom } from '../server/quest_room.ts'
import { floorPlanFromScenePlanes } from '../server/floor_plan.ts'
import { trimSimulatorPadding } from './lib/simulator-wall-padding.mjs'

const [suite, points, output, trial, ...rest] = process.argv.slice(2)
if (!suite || !points || !output || (trial && trial !== '--check-padding') || rest.length) {
  throw new Error('Usage: node scripts/compare-simulator-walls.mjs SUITE POINT_RESULTS NEW_OUTPUT [--check-padding]')
}
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const tags = readdirSync(suite).filter(t => existsSync(join(suite, t, 'replay.json'))).sort()
if (!tags.length) throw new Error('Expected a converted simulator suite')
mkdirSync(output, { mode: 0o700 })

async function fit(folder, destination, trim = false) {
  const room = read(join(folder, 'room.json'))
  const { schema, source, units, coordinates, alignedToScan, epoch } = room
  const walls = room.planes.filter(plane => plane.label === 'Wall')
  const planes = trim ? trimSimulatorPadding(walls, room.mesh, epoch) : walls
  const cameras = readFileSync(join(folder, 'sess-meta-posed', 'keyframes.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse).map(questCamera)
  if (!planes?.length) return null
  const sceneGraph = questRoom({ schema, source, units, coordinates, alignedToScan, epoch, planes }, cameras)
  if (typeof sceneGraph === 'string') throw new Error(`${folder}: ${sceneGraph}`)
  const prefix = trim ? 'padding-trial' : 'room'
  const outputJsonPath = join(destination, prefix + '.floor-plan.json')
  const result = await floorPlanFromScenePlanes({
    sidecar: { sceneGraph, roomMesh: room.mesh },
    outputJsonPath, outputSvgPath: join(destination, prefix + '.floor-plan.svg'),
  })
  if (result.status !== 'ok') throw new Error(`${folder}: scene plan failed`)
  return read(outputJsonPath)
}

const directed = (a, b) => Math.max(...a.map(([x, y]) =>
  Math.min(...b.map(([u, v]) => Math.hypot(x - u, y - v)))))

// Extra corners can inflate vertex-to-vertex distances. Keep that metric
// and also sample the actual outline in both directions at 2 cm or less.
function boundaryWorst(a, b) {
  let worst = 0
  const lines = edges(b)
  for (const [from, to] of edges(a)) {
    const samples = Math.max(1, Math.ceil(distance(from, to) / .02))
    for (let j = 0; j < samples; ++j) {
      const p = from.map((v, k) => v + (to[k] - v) * j / samples)
      worst = Math.max(worst, Math.min(...lines.map(line => pointSegmentDistance(p, line))))
    }
  }
  return worst
}

function compare(plan, corners, area) {
  if (!plan || plan.areaM2 === null || plan.rooms.length !== 1) return null
  if (plan.units !== 'm' || plan.frame !== 'scan' || plan.upAxis !== 'y') throw new Error('Incompatible plan frame')
  const outline = plan.rooms[0].polygon
  return {
    areaM2: plan.areaM2,
    ...(plan.rooms[0].meshFit ? { meshFit: plan.rooms[0].meshFit } : {}),
    boundaryWorstM: +Math.max(boundaryWorst(outline, corners), boundaryWorst(corners, outline)).toFixed(3),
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
  let clipped = null
  if (trial && !plan?.rooms?.length) {
    const replay = read(join(folder, 'replay.json'))
    if (!replay.simulated || replay.source !== 'Meta XR Simulator') throw new Error('Expected a simulator replay')
    clipped = await fit(folder, destination, true)
  }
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
  results.push({ tag, referenceM2: +area.toFixed(3), pointOnly, meshAndWalls,
    ...(trial ? { paddingTrial: compare(clipped, corners, area) } : {}) })
}
writeFileSync(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n')
console.table(results.map(({ tag, pointOnly, meshAndWalls, paddingTrial }) => ({
  tag,
  pointErrorPct: pointOnly?.absoluteErrorPct ?? null,
  wallErrorPct: meshAndWalls?.absoluteErrorPct ?? null,
  pointWorstM: pointOnly?.cornerWorstM ?? null,
  wallWorstM: meshAndWalls?.cornerWorstM ?? null,
  boundaryWorstM: meshAndWalls?.boundaryWorstM ?? null,
  rescanEdge: meshAndWalls?.meshFit?.rescanEdge ?? null,
  ...(trial ? { trialErrorPct: paddingTrial?.absoluteErrorPct ?? null, trialWorstM: paddingTrial?.cornerWorstM ?? null } : {}),
})))
