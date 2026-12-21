/**
 * A Place's physical inventory (server/inventory.ts, wave 25 ticket 0005): the rows the editor's Items list shows, with
 * the patch log replayed as the editor replays it, Memory's category spelling, and the photos that see each thing.
 */
import { assert, assertEquals } from './assert.ts'
import { buildInventory, inventoryCsv, type InventoryRow, type InventoryScan, inventoryWithout } from '../../../server/inventory.ts'
import type { SidecarDetection } from '../../../server/world/sidecar_detections.ts'
import type { EditPatch, FrameObservation, Thing, ThingObservation } from '../../../src/world/types.ts'
import { test } from 'node:test'

const SCAN = 'scan-1-desk'
const FILE = '1_desk.glb'
/** The scan sits 10 m east of the Place origin. Column-major, as `localToWorld` is. */
const MOVED_EAST = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]

/** A camera at (x, 0.5, z), level and looking down -Z, 480×640 with fx 554: a thing straight ahead is at (240, 320). */
function frame(scanId: string, index: number, at: { x: number; z: number }): FrameObservation {
  return {
    frameId: `sess-${scanId}-${String(index).padStart(5, '0')}`,
    scanId,
    rgbUrl: `/sessions/sess-${scanId}/keyframes/kf-${String(index).padStart(5, '0')}.jpg`,
    timestamp: index,
    pose: { position: { x: at.x, y: 0.5, z: at.z }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    posed: true,
    intrinsics: { width: 480, height: 640, fx: 554, fy: 554, cx: 240, cy: 320 },
    frustum: { nearM: 0.05, farM: 8, fovYDeg: 60, aspect: 0.75 },
  }
}

function detection(label: string, objectId: string, x: number, z: number, extra: Partial<SidecarDetection> = {}): SidecarDetection {
  return { label, objectId, worldPos: { x, y: 0.5, z }, confidence: 0.8, ...extra }
}

function scan(scanId: string, detections: SidecarDetection[], frames: FrameObservation[], filename = FILE): InventoryScan {
  return {
    scan: { scanId, filename, sessionId: `sess-${scanId}`, capturedAt: '2026-12-08T08:00:00Z', localToWorld: MOVED_EAST, placementSource: 'place-frame' },
    detections,
    frames,
  }
}

let patchCount = 0
function patch(fields: Partial<EditPatch> & Pick<EditPatch, 'targetId'>): EditPatch {
  patchCount += 1
  return {
    patchId: `patch-${patchCount}`,
    worldId: 'world-default',
    scope: 'object',
    scanId: SCAN,
    createdAt: `2026-12-08T09:00:${String(patchCount).padStart(2, '0')}Z`,
    ...fields,
  }
}

const CHAIR = `${SCAN}:chair_001:lod`
const MONITOR = `${SCAN}:monitor_001:lod`
const DESK = scan(SCAN, [
  detection('chair', 'chair_001', 0, -1.5),
  detection('monitor', 'monitor_001', 0.4, -2.5, { facts: { category: 'electronics' } }),
  detection('lamp', 'lamp_001', -3, 2),
], [frame(SCAN, 0, { x: 0, z: 0 }), frame(SCAN, 1, { x: 0, z: -1 })])

const byId = (rows: InventoryRow[], id: string): InventoryRow => {
  const row = rows.find((candidate) => candidate.id === id)
  assert(row, `no row ${id} in ${rows.map((candidate) => candidate.id).join(', ')}`)
  return row
}

test('before correspondence, every object of every scan is a row, in the Place frame, with the photos that see it', () => {
  const rows = buildInventory({}, [DESK])
  assertEquals(rows.length, 3)
  const chair = byId(rows, CHAIR)
  assertEquals(chair.label, 'chair')
  assertEquals(chair.labelSource, 'scan')
  assertEquals(chair.position, { x: 10, y: 0.5, z: -1.5 })
  assertEquals(chair.placement, 'place-frame')
  assertEquals(chair.scanIds, [SCAN])
  // The nearer camera first, and straight ahead is the photo's centre.
  assertEquals(chair.photos.map((photo) => photo.frameId), [`sess-${SCAN}-00001`, `sess-${SCAN}-00000`])
  assertEquals([chair.photos[0]!.u, chair.photos[0]!.v, chair.photos[0]!.depthM], [240, 320, 0.5])
  assertEquals(chair.photos[0]!.url, `/sessions/sess-${SCAN}/keyframes/kf-00001.jpg`)
  // Behind both cameras: no photo.
  assertEquals(byId(rows, `${SCAN}:lamp_001:lod`).photos, [])
})

test('an object whose position the capture only guessed is a row with no position, and a blank place in the CSV', () => {
  const guessed = scan(SCAN, [
    detection('sofa', 'sofa_001', 0, -2, { placement: 'depth' }),
    detection('chair', 'chair_001', 0, -2, { placement: 'fallback' }),
    detection('lamp', 'lamp_001', -3, 2),
  ], [])
  const rows = buildInventory({}, [guessed])
  assertEquals(rows.length, 3, 'a guess is still an object the scan saw')
  assertEquals(byId(rows, `${SCAN}:chair_001:lod`).position, null)
  assertEquals(byId(rows, `${SCAN}:sofa_001:lod`).position, { x: 10, y: 0.5, z: -2 })
  assertEquals(byId(rows, `${SCAN}:lamp_001:lod`).position, { x: 7, y: 0.5, z: 2 }, 'a detection that did not say how it was placed is not called a guess')
  const csv = inventoryCsv(rows).slice(1).split('\r\n')
  const chair = csv.find((line) => line.includes('chair_001'))!
  assert(chair.startsWith(`chair,Furniture,suggested,,,,${SCAN},,,,place-frame,`), chair)
})

test('a category is Memory\'s spelling, and the row says whether a person, the scan or the name gave it', () => {
  const rows = buildInventory({}, [DESK])
  const monitor = byId(rows, MONITOR)
  assertEquals([monitor.category, monitor.categorySource, monitor.categoryAsWritten], ['Electronics', 'scan', 'electronics'])
  const chair = byId(rows, CHAIR)
  assertEquals([chair.category, chair.categorySource, chair.categoryAsWritten], ['Furniture', 'suggested', undefined])
  // A lamp has no clear Memory category: none is suggested.
  const lamp = byId(rows, `${SCAN}:lamp_001:lod`)
  assertEquals([lamp.category, lamp.categorySource], [null, null])
  // Rows read by kind: Electronics before Furniture, uncategorised last.
  assertEquals(rows.map((row) => row.label), ['monitor', 'chair', 'lamp'])
})

test('a relabel, a category and a clear in the patch log come out as the editor shows them', () => {
  const editPatches = [
    patch({ targetId: CHAIR, label: 'armchair' }),
    patch({ targetId: CHAIR, facts: { category: 'office' }, category: 'seating', notes: 'by the window' }),
    patch({ targetId: MONITOR, facts: { category: 'appliances' } }),
    patch({ targetId: MONITOR, facts: { category: null } }),
    patch({ targetId: `${SCAN}:lamp_001:lod`, facts: { category: 'lighting' } }),
  ]
  const rows = buildInventory({ editPatches }, [DESK])
  const chair = byId(rows, CHAIR)
  assertEquals([chair.label, chair.labelSource, chair.aiLabel], ['armchair', 'person', 'chair'])
  assertEquals([chair.category, chair.categorySource], ['Office', 'person'])
  assertEquals([chair.tag, chair.notes], ['seating', 'by the window'])
  // The clear takes the person's category out: the scan's shows again.
  const monitor = byId(rows, MONITOR)
  assertEquals([monitor.category, monitor.categorySource], ['Electronics', 'scan'])
  // Text that is not one of Memory's categories is kept as written, with no category.
  const lamp = byId(rows, `${SCAN}:lamp_001:lod`)
  assertEquals([lamp.category, lamp.categorySource, lamp.categoryAsWritten], [null, 'person', 'lighting'])
})

test('an old patch naming the GLB node and a patch naming the scan by its file name are the same object\'s', () => {
  const editPatches = [
    patch({ targetId: 'chair_001', label: 'stool' }),
    patch({ targetId: MONITOR, scanId: FILE, label: 'screen' }),
    // Another scan's patch for an id that happens to match is not this scan's.
    patch({ targetId: CHAIR, scanId: 'scan-other', label: 'sofa' }),
  ]
  const rows = buildInventory({ editPatches }, [DESK])
  assertEquals(byId(rows, CHAIR).label, 'stool')
  assertEquals(byId(rows, MONITOR).label, 'screen')
})

test('a hidden object is left out until it is shown again, and a moved one says so', () => {
  const hidden = buildInventory({ editPatches: [patch({ targetId: CHAIR, visible: false })] }, [DESK])
  assertEquals(hidden.map((row) => row.id).includes(CHAIR), false)
  const shown = buildInventory({
    editPatches: [patch({ targetId: CHAIR, visible: false }), patch({ targetId: CHAIR, visible: true })],
  }, [DESK])
  assertEquals(byId(shown, CHAIR).moved, false)
  const moved = buildInventory({
    editPatches: [patch({ targetId: CHAIR, transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1] } })],
  }, [DESK])
  assertEquals([byId(moved, CHAIR).moved, byId(moved, CHAIR).position], [true, { x: 10, y: 0.5, z: -1.5 }])
})

test('an undone move is not a move: the row stands where the scan put it again (TAM-14)', () => {
  const at = (x: number) => ({ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1], scanPosition: { x, y: 0.5, z: 0 } })
  const move = patch({ patchId: 'move', targetId: CHAIR, transform: at(1) })
  // What planObjectRevert stores for the undo of a first move: the place the scan gave the object, which is no move.
  const undo = patch({ patchId: 'undo', targetId: CHAIR, revertsPatchId: 'move', transform: { matrix: at(0).matrix } })
  const before = byId(buildInventory({}, [DESK]), CHAIR)
  const undone = byId(buildInventory({ editPatches: [move, undo] }, [DESK]), CHAIR)
  assertEquals([undone.moved, undone.position], [false, before.position])
  // The undo of a later move goes back to the one before it.
  const later = patch({ patchId: 'later', targetId: CHAIR, transform: at(2) })
  const back = patch({ patchId: 'back', targetId: CHAIR, revertsPatchId: 'later', transform: at(1) })
  assertEquals(
    [byId(buildInventory({ editPatches: [move, later, back] }, [DESK]), CHAIR).position],
    [byId(buildInventory({ editPatches: [move] }, [DESK]), CHAIR).position],
  )
})

test('an object a person added is a row of its own, placed through its scan', () => {
  const added = `${SCAN}:user-0001`
  const editPatches = [patch({
    targetId: added,
    label: 'Bookshelf',
    transform: { position: { x: 1, y: 0.5, z: -2 } },
    create: { kind: 'object', origin: 'user', placedFrom: 'editor-3d' },
  })]
  const row = byId(buildInventory({ editPatches }, [DESK]), added)
  assertEquals([row.label, row.origin, row.category, row.categorySource], ['Bookshelf', 'user', 'Furniture', 'suggested'])
  assertEquals(row.position, { x: 11, y: 0.5, z: -2 })
})

test('a Thing seen in two scans is one row with both scans, its person\'s edits and the best photos of both', () => {
  const OTHER = 'scan-2-desk'
  const other = scan(OTHER, [detection('chair', 'chair_001', 0, -3)], [frame(OTHER, 0, { x: 0, z: -2.8 })], '2_desk.glb')
  const thing: Thing = {
    thingId: 'thing-chair',
    worldId: 'world-default',
    canonicalLabel: 'chair',
    representativeTargetId: CHAIR,
    position: { x: 10, y: 0.5, z: -1.5 },
    firstSeenScanId: SCAN,
    lastSeenScanId: OTHER,
    observationIds: ['obs-1', 'obs-2'],
    createdAt: '2026-12-08T08:00:00Z',
    updatedAt: '2026-12-08T08:00:00Z',
    origin: 'matcher',
    facts: { category: 'furniture' },
  }
  const observation = (id: string, scanId: string, observedAt: string, confidence: number): ThingObservation => ({
    observationId: id, thingId: 'thing-chair', scanId, sessionId: `sess-${scanId}`, targetId: `${scanId}:chair_001:lod`,
    label: 'chair', canonicalLabel: 'chair', confidence, worldPos: thing.position, observedAt, origin: 'matcher',
  })
  const world = {
    things: [thing],
    thingObservations: [observation('obs-1', SCAN, '2026-12-08T08:00:00Z', 0.7), observation('obs-2', OTHER, '2026-12-08T10:00:00Z', 0.9)],
    editPatches: [
      patch({ targetId: 'thing-chair', scope: 'thing', label: "Gran's chair", originTargetId: CHAIR }),
      // An object a person added that no Thing claims stays a row, and so do the scan's other detections: no Thing holds them.
      patch({ targetId: `${SCAN}:user-0002`, label: 'rug', transform: { position: { x: 0, y: 0, z: -1 } }, create: { kind: 'object', origin: 'user' } }),
    ],
  }
  const rows = buildInventory(world, [DESK, other])
  // A rug is Decorations and Home Décor, which reads before Electronics, which reads before Furniture; a lamp has no category.
  assertEquals(rows.map((row) => row.id), [`${SCAN}:user-0002`, MONITOR, 'thing-chair', `${SCAN}:lamp_001:lod`])
  assertEquals(rows.map((row) => row.thingId), [null, null, 'thing-chair', null])
  const chair = rows.find((row) => row.id === 'thing-chair')!
  assertEquals([chair.label, chair.labelSource, chair.aiLabel], ["Gran's chair", 'person', 'chair'])
  assertEquals([chair.category, chair.categorySource], ['Furniture', 'scan'])
  assertEquals(chair.scanIds, [SCAN, OTHER])
  assertEquals([chair.scanId, chair.confidence], [OTHER, 0.9])
  // 0.2 m away in the second scan, then 0.5 m and 1.5 m in the first.
  assertEquals(chair.photos.map((photo) => [photo.scanId, photo.depthM]), [[OTHER, 0.2], [SCAN, 0.5], [SCAN, 1.5]])
  assertEquals([chair.kind, chair.sightings, chair.facts], ['chair', 2, { category: 'furniture' }])

  // A person deletes the chair in the second scan: the Thing stands on the first sighting alone. Deleted in both, it is gone.
  const hideIn = (scanId: string) => patch({ targetId: `${scanId}:chair_001:lod`, scanId, visible: false })
  const once = buildInventory({ ...world, editPatches: [...world.editPatches, hideIn(OTHER)] }, [DESK, other])
  const left = once.find((row) => row.id === 'thing-chair')!
  assertEquals([left.sightings, left.scanId, left.scanIds], [1, SCAN, [SCAN]])
  const twice = buildInventory({ ...world, editPatches: [...world.editPatches, hideIn(OTHER), hideIn(SCAN)] }, [DESK, other])
  assertEquals(twice.map((row) => row.id), [`${SCAN}:user-0002`, MONITOR, `${SCAN}:lamp_001:lod`])
})

/** A Place whose first scan was matched: the desk's three objects are Things, and a later walk has not been. */
function matchedDesk(): { things: Thing[]; thingObservations: ThingObservation[] } {
  const things: Thing[] = []
  const thingObservations: ThingObservation[] = []
  for (const [i, [name, label, x, z]] of ([['chair_001', 'chair', 0, -1.5], ['monitor_001', 'monitor', 0.4, -2.5], ['lamp_001', 'lamp', -3, 2]] as const).entries()) {
    const thingId = `thing-${label}`
    const position = { x: x + 10, y: 0.5, z }
    things.push({
      thingId, worldId: 'world-default', canonicalLabel: label, representativeTargetId: `${SCAN}:${name}:lod`, position, firstSeenScanId: SCAN,
      lastSeenScanId: SCAN, observationIds: [`obs-${i}`], createdAt: '2026-12-08T08:00:00Z', updatedAt: '2026-12-08T08:00:00Z', origin: 'matcher',
    })
    thingObservations.push({
      observationId: `obs-${i}`, thingId, scanId: SCAN, sessionId: `sess-${SCAN}`, targetId: `${SCAN}:${name}:lod`, label, canonicalLabel: label,
      confidence: 0.8, worldPos: position, observedAt: '2026-12-08T08:00:00Z', origin: 'matcher',
    })
  }
  return { things, thingObservations }
}

test('once Things exist, what a scan the matching has not met saw is still listed, as rows no Thing holds', () => {
  const NEXT = 'scan-2-study'
  const study = scan(NEXT, [detection('desk', 'desk_001', 1, -2), detection('lamp', 'lamp_001', 2, -2)], [], '2_study.glb')
  const world = matchedDesk()
  const rows = buildInventory(world, [DESK, study])
  // The desk's three Things, and the study's two objects, which no Thing holds yet.
  assertEquals(rows.map((row) => [row.label, row.thingId === null ? 'object' : 'thing']).sort(), [
    ['chair', 'thing'], ['desk', 'object'], ['lamp', 'object'], ['lamp', 'thing'], ['monitor', 'thing'],
  ])
  const desk = rows.find((row) => row.label === 'desk')!
  assertEquals([desk.scanId, desk.scanIds, desk.sightings, desk.position], [NEXT, [NEXT], 1, { x: 11, y: 0.5, z: -2 }])
  // Its photos and facts are read as any object's.
  assertEquals(rows.find((row) => row.id === `${NEXT}:lamp_001:lod`)!.origin, 'vision')

  // A hidden one is not listed, as before.
  const hidden = buildInventory({ ...world, editPatches: [patch({ targetId: `${NEXT}:desk_001:lod`, scanId: NEXT, visible: false })] }, [DESK, study])
  assertEquals(hidden.some((row) => row.label === 'desk'), false)

  // The Agent MCP matched the scans itself, and counts Things: what no Thing holds is not an object to it.
  assertEquals(buildInventory(world, [DESK, study], { byThing: true }).map((row) => row.thingId).filter((id) => id === null), [])
})

test('a guessed object of a scan the matching has met is a row with no position, not a hole in the list', () => {
  const guessed = scan(SCAN, [
    detection('chair', 'chair_001', 0, -1.5),
    detection('monitor', 'monitor_001', 0.4, -2.5),
    detection('lamp', 'lamp_001', -3, 2),
    detection('rug', 'rug_001', 0, -2, { placement: 'fallback' }),
  ], [])
  const rows = buildInventory(matchedDesk(), [guessed])
  const rug = rows.find((row) => row.label === 'rug')!
  assertEquals([rug.thingId, rug.position, rug.sightings], [null, null, 1])
  assertEquals(rows.length, 4)
})

test('the CSV is a spreadsheet\'s: a byte-order mark, quoted text, formulas kept as text, CRLF', () => {
  const editPatches = [
    patch({ targetId: CHAIR, label: '=HYPERLINK("x")', notes: 'left, by the "window"' }),
  ]
  const csv = inventoryCsv(buildInventory({ editPatches }, [DESK]), 'https://scan.example.ts.net')
  assert(csv.startsWith('﻿label,category,category_source,tag,notes,description,scan_id,x,y,z,placement,photo_url,'))
  assert(csv.endsWith('\r\n'))
  const lines = csv.slice(1).split('\r\n')
  assertEquals(lines.length, 5)
  const chair = lines.find((line) => line.includes('HYPERLINK'))!
  assert(chair.startsWith(`"'=HYPERLINK(""x"")",Furniture,suggested,,"left, by the ""window""",,${SCAN},10,0.5,-1.5,place-frame,`), chair)
  assert(chair.includes(`,https://scan.example.ts.net/sessions/sess-${SCAN}/keyframes/kf-00001.jpg,240,320,0.8,${CHAIR}`), chair)
})

// ─── Two walks of one room ──────────────────────────────────────────────────
//
// What a person set on a walk's object has to hold when a later walk sees the same object: the Thing is read with the
// edits of every sighting of it, oldest first, then its own (resolveThings, src/shared/thing_tags.ts).

const WALK_A = 'scan-1-walk'
const WALK_B = 'scan-2-walk'
/** Walk B's frame sits 5 m south of the Place's. */
const MOVED_SOUTH = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1]
/** Where each thing stands in the Place frame. Both walks saw all of them. */
const STANDS = { chair: { x: 10, z: -1.5 }, lamp: { x: 7, z: 2 }, dog: { x: 11, z: -1 }, tv: { x: 10.4, z: -2.5 } }
type Item = keyof typeof STANDS
const ITEMS = Object.keys(STANDS) as Item[]
const on = (scanId: string, item: Item) => `${scanId}:${item}_001:lod`

function walk(scanId: string, capturedAt: string, localToWorld: number[], filename: string): InventoryScan {
  return {
    scan: { scanId, filename, sessionId: `sess-${scanId}`, capturedAt, localToWorld, placementSource: 'place-frame' },
    detections: ITEMS.map((item) => detection(item, `${item}_001`, STANDS[item].x - localToWorld[12]!, STANDS[item].z - localToWorld[14]!)),
    frames: [],
  }
}

const WALKS = [
  walk(WALK_A, '2026-12-08T08:00:00Z', MOVED_EAST, '1_walk.glb'),
  walk(WALK_B, '2026-12-09T08:00:00Z', MOVED_SOUTH, '2_walk.glb'),
]

/** One Thing per item, seen by both walks. The later walk's sighting is filed first: only the capture times order them. */
function matchedWalks(): { things: Thing[]; thingObservations: ThingObservation[] } {
  const things: Thing[] = []
  const thingObservations: ThingObservation[] = []
  for (const item of ITEMS) {
    const position = { x: STANDS[item].x, y: 0.5, z: STANDS[item].z }
    things.push({
      thingId: `thing-${item}`, worldId: 'world-default', canonicalLabel: item, representativeTargetId: on(WALK_A, item), position,
      firstSeenScanId: WALK_A, lastSeenScanId: WALK_B, observationIds: [`obs-${item}-b`, `obs-${item}-a`],
      createdAt: '2026-12-08T08:00:00Z', updatedAt: '2026-12-09T08:00:00Z', origin: 'matcher',
    })
    for (const [scanId, observedAt, tag] of [[WALK_B, '2026-12-09T08:00:00Z', 'b'], [WALK_A, '2026-12-08T08:00:00Z', 'a']] as const) {
      thingObservations.push({
        observationId: `obs-${item}-${tag}`, thingId: `thing-${item}`, scanId, sessionId: `sess-${scanId}`, targetId: on(scanId, item),
        label: item, canonicalLabel: item, confidence: 0.8, worldPos: position, observedAt, origin: 'matcher',
      })
    }
  }
  return { things, thingObservations }
}

const thingRowOf = (rows: InventoryRow[], item: Item): InventoryRow => byId(rows, `thing-${item}`)

test('a name, a brand and a value typed on an earlier walk are kept once a later walk sees the object', () => {
  const editPatches = [
    patch({ targetId: on(WALK_A, 'chair'), scanId: WALK_A, label: 'Reading chair', facts: { brand: 'Ercol', estimatedValue: 120 } }),
    patch({ targetId: on(WALK_A, 'chair'), scanId: WALK_A, notes: 'a wedding present', category: 'seating' }),
  ]
  const rows = buildInventory({ ...matchedWalks(), editPatches }, WALKS)
  const chair = thingRowOf(rows, 'chair')
  assertEquals([chair.label, chair.labelSource, chair.aiLabel], ['Reading chair', 'person', 'chair'])
  assertEquals([chair.facts?.brand, chair.facts?.estimatedValue], ['Ercol', 120])
  assertEquals([chair.factSources?.brand, chair.factSources?.estimatedValue], ['user', 'user'])
  assertEquals([chair.notes, chair.tag], ['a wedding present', 'seating'])
  assertEquals([chair.sightings, chair.scanId, [...chair.scanIds].sort()], [2, WALK_B, [WALK_A, WALK_B]])
  const line = inventoryCsv(rows).split('\r\n').find((candidate) => candidate.includes('thing-chair'))!
  assert(line.startsWith('Reading chair,Furniture,suggested,seating,a wedding present,'), line)
})

test('a later walk\'s clear takes an earlier value out, a hidden sighting gives nothing, and the Thing\'s own edits come last', () => {
  const editPatches = [
    patch({ targetId: on(WALK_A, 'chair'), scanId: WALK_A, label: 'Reading chair', facts: { brand: 'Ercol' } }),
    patch({ targetId: on(WALK_B, 'chair'), scanId: WALK_B, label: null }),
    patch({ targetId: on(WALK_A, 'dog'), scanId: WALK_A, label: 'Rex' }),
    patch({ targetId: on(WALK_A, 'lamp'), scanId: WALK_A, label: 'Desk lamp' }),
    patch({ targetId: on(WALK_B, 'lamp'), scanId: WALK_B, label: 'Wrong lamp', facts: { brand: 'Nobody' } }),
    patch({ targetId: on(WALK_B, 'lamp'), scanId: WALK_B, visible: false }),
    patch({ targetId: 'thing-tv', scope: 'thing', scanId: WALK_B, originTargetId: on(WALK_B, 'tv'), label: 'Telly' }),
    patch({ targetId: on(WALK_B, 'tv'), scanId: WALK_B, label: 'Screen', facts: { brand: 'Sony' } }),
  ]
  const rows = buildInventory({ ...matchedWalks(), editPatches }, WALKS)
  const chair = thingRowOf(rows, 'chair')
  assertEquals([chair.label, chair.labelSource, chair.facts?.brand], ['chair', 'scan', 'Ercol'])
  assertEquals(thingRowOf(rows, 'dog').label, 'Rex')
  const lamp = thingRowOf(rows, 'lamp')
  assertEquals([lamp.label, lamp.facts, lamp.sightings, lamp.scanId, lamp.scanIds], ['Desk lamp', null, 1, WALK_A, [WALK_A]])
  const tv = thingRowOf(rows, 'tv')
  assertEquals([tv.label, tv.facts?.brand], ['Telly', 'Sony'])
})

test('a moved object stands where a person put it, whichever editor moved it and whichever walk saw it', () => {
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0.5, -3, 1]
  const editPatches = [
    // Moved on the desktop: the move says where in walk A's frame it put the object.
    patch({ targetId: on(WALK_A, 'chair'), scanId: WALK_A, transform: { matrix, scanPosition: { x: 2, y: 0.5, z: -3 } } }),
    // Moved on the desktop, then in the headset: the Thing's own edit comes last.
    patch({ targetId: on(WALK_B, 'lamp'), scanId: WALK_B, transform: { matrix, scanPosition: { x: 1, y: 1, z: 1 } } }),
    patch({ targetId: 'thing-lamp', scope: 'thing', scanId: WALK_B, transform: { position: { x: 3, y: 1, z: 4 } } }),
    // A move saved before patches said where: the row says it moved and stays where the scan put it.
    patch({ targetId: on(WALK_A, 'tv'), scanId: WALK_A, transform: { matrix } }),
  ]
  const rows = buildInventory({ ...matchedWalks(), editPatches }, WALKS)
  assertEquals([thingRowOf(rows, 'chair').position, thingRowOf(rows, 'chair').moved], [{ x: 12, y: 0.5, z: -3 }, true])
  assertEquals([thingRowOf(rows, 'lamp').position, thingRowOf(rows, 'lamp').moved], [{ x: 3, y: 1, z: 4 }, true])
  assertEquals([thingRowOf(rows, 'tv').position, thingRowOf(rows, 'tv').moved], [{ x: 10.4, y: 0.5, z: -2.5 }, true])
  assertEquals([thingRowOf(rows, 'dog').position, thingRowOf(rows, 'dog').moved], [{ x: 11, y: 0.5, z: -1 }, false])

  // Before the Understand step, the same moves place the walk's own object, and an added one moves too.
  const added = `${WALK_B}:user-0001`
  const before = buildInventory({
    editPatches: [
      editPatches[0]!,
      patch({ targetId: added, scanId: WALK_B, label: 'Bookshelf', create: { kind: 'object', origin: 'user' }, transform: { position: { x: 1, y: 0.5, z: -2 } } }),
      patch({ targetId: added, scanId: WALK_B, transform: { matrix, position: { x: 4, y: 0.5, z: -2 } } }),
    ],
  }, WALKS)
  assertEquals([byId(before, on(WALK_A, 'chair')).position, byId(before, on(WALK_A, 'chair')).moved], [{ x: 12, y: 0.5, z: -3 }, true])
  assertEquals([byId(before, added).position, byId(before, added).moved], [{ x: 4, y: 0.5, z: 3 }, true])
})

// What a legacy agent key reads of the inventory under the agent MCP server's switches (server/main.ts agentKeyWithholds):
// the rows without their photos unless AGENT_MCP_PHOTOS=1 and without values unless AGENT_MCP_VALUES=1.
test('inventoryWithout takes the photos or the values with their currency and leaves the rest of each row', () => {
  const valued = scan(SCAN, [
    detection('chair', 'chair_001', 0, -1.5, {
      facts: { brand: 'Herman Miller', estimatedValue: 900, currency: 'USD' },
      factSources: { brand: 'vision', estimatedValue: 'user', currency: 'user' },
    }),
  ], [frame(SCAN, 0, { x: 0, z: 0 })])
  const rows = buildInventory({}, [valued])
  assertEquals(byId(rows, CHAIR).photos.length, 1, 'a photo sees it')
  assertEquals(byId(rows, CHAIR).facts?.estimatedValue, 900)
  assertEquals(inventoryWithout(rows, { photos: false, values: false }), rows, 'nothing withheld: the rows as they are')

  const noPhotos = byId(inventoryWithout(rows, { photos: true, values: false }), CHAIR)
  assertEquals(noPhotos.photos, [])
  assertEquals(noPhotos.facts?.estimatedValue, 900)

  const noValues = byId(inventoryWithout(rows, { photos: false, values: true }), CHAIR)
  assertEquals(noValues.facts, { brand: 'Herman Miller' })
  assertEquals(noValues.factSources, { brand: 'vision' })
  assertEquals(noValues.photos.length, 1)
  assertEquals(byId(rows, CHAIR).facts?.estimatedValue, 900, 'the rows given are not changed')
  // The spreadsheet has no value column; its photo column is empty once the photos are withheld.
  const csv = inventoryCsv(inventoryWithout(rows, { photos: true, values: true })).slice(1).split('\r\n')[1]!
  assert(!csv.includes('/keyframes/'), csv)
})
