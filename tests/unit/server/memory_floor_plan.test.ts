/** The floor plan in what Companion Memory gets of a scan (server/memory_floor_plan.ts). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { floorPlanLine, memoryFloorPlan } from '../../../server/memory_floor_plan.ts'
import { configFromEnv, pushScanToMemory } from '../../../server/memory_push.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import type { ScanManifest } from '../../../src/world/types.ts'
import { serveFetch } from './http_server.ts'

const plan = (fields: Record<string, unknown> = {}) => JSON.stringify({
  schemaVersion: 1, tool: 'scene-planes', units: 'm', frame: 'scan', upAxis: 'y', areaM2: 12.004, ceilingHeightM: 2.5,
  walls: [{}, {}, {}, {}], rooms: [{ areaM2: 12.004, method: 'scene-plane', polygon: [[0, 0], [4, 0], [4, 3], [0, 3]] }],
  openings: [{ kind: 'door' }, { kind: 'window' }, { kind: 'window' }], ...fields,
})

test('a plan in metres goes with its sizes, and its outline in the frame of the things', () => {
  const sent = memoryFloorPlan(plan())
  assert.deepEqual(sent, {
    unit: 'metric', area_m2: 12, ceiling_height_m: 2.5, wall_count: 4, doors: 1, windows: 2,
    // Plan v is -z of the scan.
    rooms: [{ area_m2: 12, outline_xz: [[0, 0], [4, 0], [4, -3], [0, -3]] }],
  })
  assert.equal(floorPlanLine(sent), 'Floor plan: 12.0 m² of floor, ceiling 2.50 m high, 1 door, 2 windows.')
  assert.match(floorPlanLine(memoryFloorPlan(plan({ units: 'm-estimated' })))!, /^Floor plan \(estimated sizes\)/)
})

test('numbers that are not metres never go, nor a size the scan did not see', () => {
  for (const units of ['session', 'cloud', undefined]) assert.equal(memoryFloorPlan(plan({ units })), null)
  for (const text of [null, 'no plan', '[]', '{"units":"m"}']) assert.equal(memoryFloorPlan(text), null)
  const partial = memoryFloorPlan(plan({ missingCoverage: ['ceiling', 'walls'] }))!
  assert.equal(partial.area_m2, undefined)
  assert.equal(partial.ceiling_height_m, undefined)
  assert.deepEqual(partial.missing_coverage, ['ceiling', 'walls'])
  // Drawn in another frame, or with a broken point, the outline would put a room in the wrong place.
  assert.equal(memoryFloorPlan(plan({ frame: 'cloud' }))!.rooms[0]!.outline_xz, undefined)
  assert.equal(memoryFloorPlan(plan({ rooms: [{ areaM2: 3, polygon: [[0, 0], [1, null], [1, 1]] }] }))!.rooms[0]!.outline_xz, undefined)
})

test('a plan made after the first push reaches Memory as a new event, and the same plan twice does not', async () => {
  const events: { source_id: string; description: string; payload: Record<string, unknown> }[] = []
  const memory = await serveFetch(async (request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith('/files/upload')) return Response.json([{ id: 'file' }])
    if (path.endsWith('/v1/events')) events.push(...(await request.json() as { events: typeof events }).events)
    return Response.json({ ingested: 1, duplicate: 0, failed: 0, results: [] })
  })
  const dir = await makeTempDir()
  try {
    const scan = { scanId: 'scan-1', filename: 'room.glb' } as ScanManifest
    const cfg = configFromEnv((name) => ({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'k' } as Record<string, string>)[name])
    await fs.writeFile(`${dir}/room.glb`, 'glTF')
    await pushScanToMemory(cfg, scan, { scansDir: dir })
    assert.equal('floor_plan' in events[0]!.payload, false)
    await fs.writeFile(`${dir}/room.floor-plan.json`, plan())
    await pushScanToMemory(cfg, scan, { scansDir: dir })
    await pushScanToMemory(cfg, scan, { scansDir: dir })
    const [before, after, again] = events
    assert.notEqual(after!.source_id, before!.source_id)
    assert.equal(again!.source_id, after!.source_id)
    assert.match(after!.description, /12\.0 m² of floor/)
    assert.equal((after!.payload['floor_plan'] as { area_m2: number }).area_m2, 12)
  } finally {
    await memory.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})
