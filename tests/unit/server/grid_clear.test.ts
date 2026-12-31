/**
 * Scans nothing can place stand clear of each other (server/world/grid_clear.ts): the rule by itself, and the server doing it to a
 * world on disk. Rooms here are made up.
 */
import { assert, assertEquals } from './assert.ts'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import type { EditPatch, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { clearMove, type FloorSpan, GRID_CLEAR_GAP_M, standGridScansClear } from '../../../server/world/grid_clear.ts'
import { gridMatrix } from '../../../server/world/world_origin.ts'
import { type RunningServer, readWorld, startServer, writeScan } from './georef_server_support.ts'

/** A room 5 m by 4 m, the scan begun in its middle. */
const ROOM: FloorSpan = [-2.5, 2.5, -2, 2]

const scan = (name: string, index: number, more: Partial<ScanManifest> = {}): ScanManifest =>
  ({
    scanId: name, filename: `${name}.glb`, name, localToWorld: gridMatrix(index), calibratedLocalToWorld: gridMatrix(index),
    placementSource: 'grid', placementUncertaintyM: null, ...more,
  }) as ScanManifest

const worldOf = (scans: ScanManifest[], more: Partial<WorldProject> = {}): WorldProject =>
  ({ worldId: 'w', scans, things: [], thingObservations: [], editPatches: [], ...more }) as unknown as WorldProject

const sized = (spans: Record<string, FloorSpan | null | undefined> = {}, unseen = false) => ({
  unseen: () => unseen,
  spanOf: (row: ScanManifest) => Promise.resolve(row.scanId in spans ? spans[row.scanId] : ROOM),
})

const at = (row: ScanManifest): [number, number] => [row.localToWorld[12]!, row.localToWorld[14]!]
const floorOf = (row: ScanManifest, span: FloorSpan = ROOM): FloorSpan => {
  const [x, z] = at(row)
  return [span[0] + x, span[1] + x, span[2] + z, span[3] + z]
}
const gapOf = (a: FloorSpan, b: FloorSpan): number => Math.max(a[0] - b[1], b[0] - a[1], a[2] - b[3], b[2] - a[3])

function assertClear(scans: ScanManifest[], span: (row: ScanManifest) => FloorSpan = () => ROOM): void {
  for (const [i, a] of scans.entries()) {
    for (const b of scans.slice(i + 1)) {
      assert(gapOf(floorOf(a, span(a)), floorOf(b, span(b))) >= GRID_CLEAR_GAP_M - 1e-6, `${a.name} at ${at(a)} runs into ${b.name} at ${at(b)}`)
    }
  }
}

test('a room that is clear where it stands does not move, and one that is not takes the shortest way out', () => {
  assertEquals(clearMove(ROOM, []), { x: 0, z: 0 })
  assertEquals(clearMove(ROOM, [[10, 12, -2, 2]]), { x: 0, z: 0 })
  // 3 m to the right of a 5 m room: 3 m more to the right, not 5 m down.
  assertEquals(clearMove([0.5, 5.5, -2, 2], [ROOM]), { x: 3, z: 0 })
})

test('rooms wider than the grid stand clear of each other, and a second read moves nothing', async () => {
  const world = worldOf(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name, i) => scan(name, i)))
  assertEquals(await standGridScansClear(world, sized()), true)
  assertClear(world.scans)
  assertEquals(at(world.scans[0]!), [0, 0], 'the first stays')
  // A block, not a line: seven rooms of 5 m by 4 m side by side would be 41 m long.
  const floors = world.scans.map((row) => floorOf(row))
  const [wide, deep] = [[1, 0], [3, 2]].map(([far, near]) => Math.max(...floors.map((floor) => floor[far!]!)) - Math.min(...floors.map((floor) => floor[near!]!)))
  assert(wide! < 20 && deep! < 20, `${wide} m by ${deep} m`)
  for (const row of world.scans) assertEquals(row.calibratedLocalToWorld, row.localToWorld, 'a reset goes back to where it was stood')
  const stood = structuredClone(world)
  assertEquals(await standGridScansClear(world, sized()), false)
  assertEquals(world, stood)
})

test('a room that joins later is stood clear of the rest, and the rest stay', async () => {
  const world = worldOf([scan('a', 0), scan('b', 1)])
  await standGridScansClear(world, sized())
  const before = world.scans.map(at)
  const hall: FloorSpan = [-6, 1, -1, 1]
  world.scans.push(scan('c', 2))
  await standGridScansClear(world, sized({ c: hall }))
  assertEquals(world.scans.slice(0, 2).map(at), before)
  assertClear(world.scans, (row) => row.scanId === 'c' ? hall : ROOM)
})

test('a scan with a position that means something is stood clear of, and never moved', async () => {
  const placed = scan('placed', 0, { placementSource: 'place-frame' })
  const world = worldOf([placed, scan('b', 1)])
  await standGridScansClear(world, sized())
  assertEquals(at(placed), [0, 0])
  assertClear(world.scans)
})

test('a scan turned in the scene is measured as it lies', async () => {
  const quarter = gridMatrix(0)
  ;[quarter[0], quarter[2], quarter[8], quarter[10]] = [0, -1, 1, 0]
  const long: FloorSpan = [-1, 1, -5, 5]
  const world = worldOf([scan('turned', 0, { placementSource: 'gps-compass', localToWorld: quarter }), scan('b', 1)])
  await standGridScansClear(world, sized({ turned: long }))
  assertEquals(gapOf([-5, 5, -1, 1], floorOf(world.scans[1]!)) >= GRID_CLEAR_GAP_M - 1e-6, true)
})

test('a second scan of the same room stands with the first', async () => {
  const world = worldOf([scan('a', 0, { areaId: 'kitchen' }), scan('b', 1, { areaId: 'hall' }), scan('again', 2, { areaId: 'kitchen' })])
  await standGridScansClear(world, sized())
  assertEquals(at(world.scans[2]!), at(world.scans[0]!))
  assertClear(world.scans.slice(0, 2))
})

test('what a scan saw goes with it', async () => {
  const lamp = { x: 3.5, y: 1, z: 0.5 }
  const world = worldOf([scan('a', 0), scan('b', 1)], {
    things: [{ thingId: 't', firstSeenScanId: 'b', position: { ...lamp } }],
    thingObservations: [{ thingId: 't', scanId: 'b', worldPos: { ...lamp } }],
  } as unknown as Partial<WorldProject>)
  await standGridScansClear(world, sized())
  const [x, z] = at(world.scans[1]!)
  const moved = { x: lamp.x + x - 3, y: 1, z: lamp.z + z }
  assert(x !== 3 || z !== 0)
  assertEquals(world.things[0]!.position, moved)
  assertEquals(world.thingObservations[0]!.worldPos, moved)
})

test('a world a person arranged is left as it is, and a room that joins it is still stood clear', async () => {
  const beside = gridMatrix(0)
  beside[12] = 4
  const patch = { patchId: 'p', worldId: 'w', scanId: 'b', targetId: 'b.glb', scope: 'scan', transform: { matrix: beside } } as unknown as EditPatch
  const pinned = { sceneGraph: { annotations: [{}] } } as unknown as Partial<WorldProject>
  const thing = { patchId: 'q', worldId: 'w', targetId: 't', scope: 'thing', transform: { position: { x: 1, y: 0, z: 1 } } } as unknown as EditPatch
  for (const more of [{ editPatches: [patch] }, pinned, { editPatches: [thing] }]) {
    const world = worldOf([scan('a', 0), scan('b', 1, more.editPatches?.[0] === patch ? { localToWorld: beside } : {}), scan('c', 2)], more)
    const before = world.scans.map(at)
    await standGridScansClear(world, sized())
    assertEquals(world.scans.map(at), before)
    world.scans.push(scan('new', 3))
    await standGridScansClear(world, sized())
    assertEquals(world.scans.slice(0, 3).map(at), before)
    for (const row of world.scans.slice(0, 3)) assert(gapOf(floorOf(row), floorOf(world.scans[3]!)) >= GRID_CLEAR_GAP_M - 1e-6)
  }
})

test('the first room nothing can place, joining rooms a person arranged, is stood clear', async () => {
  const thing = { patchId: 'q', worldId: 'w', targetId: 't', scope: 'thing', transform: { position: { x: 1, y: 0, z: 1 } } } as unknown as EditPatch
  const world = worldOf([scan('a', 0, { placementSource: 'place-frame' }), scan('new', 1)], { editPatches: [thing] })
  await standGridScansClear(world, sized({}, true))
  assertClear(world.scans)
})

test('a scan with no file waits, one with no points keeps its slot, and one that is gone is forgotten', async () => {
  const world = worldOf([scan('a', 0), scan('waits', 1), scan('empty', 2)])
  await standGridScansClear(world, sized({ waits: undefined, empty: null }))
  assertEquals(world.scans.map(at), [[0, 0], [3, 0], [6, 0]])
  assertEquals(world.gridLayout!.settled, ['a.glb', 'empty.glb'])
  await standGridScansClear(world, sized())
  assertClear(world.scans.slice(0, 2))
  world.scans.splice(0, 1)
  assertEquals(await standGridScansClear(world, sized()), true)
  assertEquals([world.gridLayout!.settled.includes('a.glb'), 'a.glb' in world.gridLayout!.spans], [false, false])
})

/** What the server measures of the file below: its points without the outer 2% on each side. */
const MEASURED: FloorSpan = [-2.35, 2.35, -1.9, 1.9]

/** The floor of a made-up room as a scan's file holds it: its points, 5 m by 4 m. */
async function roomFile(): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const dots: number[] = []
  for (let x = -2.5; x <= 2.5; x += 0.1) for (let z = -2; z <= 2; z += 0.1) dots.push(x, 0, z)
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array(dots)).setBuffer(buffer)
  const cloud = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', position)
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(cloud)))
  return await new NodeIO().writeBinary(doc)
}

test('the server stands the rooms of a Place clear, keeps them there, and does it once to a Place from before', async () => {
  const room = await roomFile()
  const add = async (server: RunningServer, name: string, second: number): Promise<void> => {
    await writeScan(server.scansDir, name, { scanName: name, projectId: 'proj-1' }, Date.parse('2026-11-01T10:00:00Z') + second * 1000)
    await fs.writeFile(`${server.scansDir}/${name}.glb`, room)
  }
  const server = await startServer({}, { seed: [{ projectId: 'proj-1', name: 'Test home', floors: [], areas: [], createdAt: 1, updatedAt: 1, revision: 1 }] as never })
  try {
    for (const [i, name] of ['one', 'two', 'three'].entries()) await add(server, name, i)
    const first = await readWorld(server, '/worlds/project-proj-1')
    assertEquals(first.scans.map((row) => row.placementSource), ['grid', 'grid', 'grid'])
    assertClear(first.scans, () => MEASURED)
    assertEquals((await readWorld(server, '/worlds/project-proj-1')).scans.map(at), first.scans.map(at))

    await add(server, 'four', 9)
    const joined = await readWorld(server, '/worlds/project-proj-1')
    assertEquals(joined.scans.length, 4)
    assertClear(joined.scans, () => MEASURED)
    for (const row of first.scans) assertEquals(at(joined.scans.find((other) => other.scanId === row.scanId)!), at(row))

    // The file as a server from before this wrote it: every room 3 m from the last, and nothing said of it.
    const file = `${server.worldsDir}/project-proj-1.json`
    const old = JSON.parse(await fs.readFile(file, 'utf8')) as WorldProject
    delete old.gridLayout
    old.scans.forEach((row, i) => { row.localToWorld = gridMatrix(i); row.calibratedLocalToWorld = gridMatrix(i) })
    await fs.writeFile(file, JSON.stringify(old))
    assertClear((await readWorld(server, '/worlds/project-proj-1')).scans, () => MEASURED)
  } finally {
    await server.stop()
  }
})
