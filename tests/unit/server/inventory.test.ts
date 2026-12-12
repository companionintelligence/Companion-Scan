/**
 * A Place's physical inventory (server/inventory.ts, wave 25 ticket 0005): the rows the editor's Items list shows, with
 * the patch log replayed as the editor replays it, Memory's category spelling, and the photos that see each thing.
 */
import { assert, assertEquals } from './assert.ts'
import { buildInventory, inventoryCsv, type InventoryRow, type InventoryScan } from '../../../server/inventory.ts'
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
