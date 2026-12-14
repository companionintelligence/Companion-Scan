/**
 * The file formats, the prediction adapters and the loaders of the room evaluation harness (scripts/lib/eval-rooms/format.ts,
 * adapters.ts and load.ts; docs/testing/EVALUATION_ROOMS.md): what a ground-truth room and a plain prediction file must say
 * and how a wrong one is refused, a Scan world file and scan sidecar read as predictions, and the shape of
 * `openxr_list_spatial_entities` read from a small fixture written by hand for this test (invented numbers, no one's room
 * data). Files are written to a temporary folder; nothing here touches the network or a device.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/eval_rooms_adapters.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adaptPredictions, detectShape, fromScanSidecar, fromScanWorld, fromSpatialEntities, planeFromPose } from '../../../scripts/lib/eval-rooms/adapters.ts'
import {
  FORMAT_VERSION, FormatError, PREDICTIONS_FORMAT, TRUTH_FORMAT, fileText, parsePredictionBoxes, parseTruthRoom, predictionsToJson, stringifyCompact, truthToJson,
} from '../../../scripts/lib/eval-rooms/format.ts'
import { degToRad, radToDeg } from '../../../scripts/lib/eval-rooms/geometry.ts'
import { idsFromFileName, loadPredictions, loadTruth } from '../../../scripts/lib/eval-rooms/load.ts'

function near(actual: number | null | undefined, expected: number, tolerance = 1e-6): void {
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${String(actual)} is not within ${tolerance} of ${expected}`)
}

const FRAME = { units: 'm', frame: { up: 'y', handedness: 'right' } }

const truthFile = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: TRUTH_FORMAT,
  version: FORMAT_VERSION,
  roomId: 'living',
  ...FRAME,
  boxes: [
    { id: 'sofa-1', label: 'couch', center: [0, 0.4, -2], size: [2, 0.8, 0.9], yawDeg: 90 },
    { id: 'lamp-1', label: 'lamp', center: [0.5, 1, -2], size: [0.3, 0.5, 0.3] },
  ],
  planes: [{ id: 'wall-1', kind: 'wall', center: [0, 1.3, -3], size: [4, 2.6], yawDeg: 0 }],
  relations: [{ kind: 'supported-by', subject: 'lamp-1', object: 'sofa-1' }],
  points: { a: [0, 0, 0] },
  scale: [{ name: 'north wall', a: 'a', b: 'b', distanceM: 4.02 }],
  ...extra,
})

const message = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    assert.ok(error instanceof FormatError, `a FormatError, not ${String(error)}`)
    return error.message
  }
  return assert.fail('nothing was thrown')
}

// ── The ground-truth format ─────────────────────────────────────────────────────────────────────

test('a ground-truth room is read: labels go through the capture canon, angles come in degrees and go out in radians', () => {
  const room = parseTruthRoom(truthFile(), 'living.json')
  assert.equal(room.roomId, 'living')
  assert.deepEqual(room.boxes.map((box) => box.label), ['sofa', 'lamp'], 'a couch is filed as a sofa, as Scan files it')
  near(radToDeg(room.boxes[0]!.yaw), 90)
  assert.equal(room.boxes[1]!.yaw, 0)
  assert.deepEqual(room.planes[0], { id: 'wall-1', kind: 'wall', center: [0, 1.3, -3], size: [4, 2.6], yaw: 0 })
  assert.deepEqual(room.relations, [{ kind: 'supported-by', subject: 'lamp-1', object: 'sofa-1' }])
  assert.deepEqual(room.scale, [{ name: 'north wall', a: 'a', b: 'b', distanceM: 4.02 }])
})

test('a ground-truth room needs only a header, units, a frame, an id and boxes: planes, relations, points and scale are optional', () => {
  const room = parseTruthRoom({ format: TRUTH_FORMAT, version: FORMAT_VERSION, roomId: 'tiny', ...FRAME, boxes: [] }, 'tiny.json')
  assert.deepEqual([room.boxes, room.planes, room.relations, room.scale, room.points], [[], [], [], [], {}])
})

test('a wrong file is refused with the file and the field named, so a hand-written one can be fixed from the message', () => {
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['format', { format: 'something-else' }, /living\.json: "format" must be "companion-scan\/eval-room"/],
    ['version', { version: 2 }, /"version" must be 1 \(this reader knows version 1 only\)/],
    ['units', { units: 'cm' }, /"units" must be "m"/],
    ['up', { frame: { up: 'z', handedness: 'right' } }, /living\.json\.frame: "up" must be "y"/],
    ['handedness', { frame: { up: 'y', handedness: 'left' } }, /"handedness" must be "right"/],
    ['no frame', { frame: undefined }, /living\.json\.frame: must be an object/],
    ['room id', { roomId: ' ' }, /living\.json\.roomId: must be a non-empty string/],
    ['box size', { boxes: [{ id: 'a', label: 'chair', center: [0, 0, 0], size: [1, -1, 1] }] }, /boxes\[0\]\.size\[1\]: must be greater than zero/],
    ['box centre', { boxes: [{ id: 'a', label: 'chair', center: [0, 0], size: [1, 1, 1] }] }, /boxes\[0\]\.center: must be a list of three numbers/],
    ['box centre value', { boxes: [{ id: 'a', label: 'chair', center: [0, 'x', 0], size: [1, 1, 1] }] }, /boxes\[0\]\.center\[1\]: must be a finite number/],
    ['box id twice', { boxes: [{ id: 'a', label: 'chair', center: [0, 0, 0], size: [1, 1, 1] }, { id: 'a', label: 'chair', center: [2, 0, 0], size: [1, 1, 1] }] }, /boxes\[1\]\.id: the id "a" is used twice/],
    ['plane kind', { planes: [{ id: 'p', kind: 'roof', center: [0, 0, 0], size: [1, 1] }] }, /planes\[0\]\.kind: must be one of floor, ceiling, wall, door, window/],
    ['plane size', { planes: [{ id: 'p', kind: 'wall', center: [0, 0, 0], size: [1] }] }, /planes\[0\]\.size: must be a list of two positive numbers/],
    ['plane without id', { planes: [{ kind: 'wall', center: [0, 0, 0], size: [1, 1] }] }, /planes\[0\]: needs an "id"/],
    ['relation kind', { relations: [{ kind: 'near', subject: 'lamp-1', object: 'sofa-1' }] }, /relations\[0\]\.kind: must be one of supported-by, inside/],
    ['relation to nothing', { relations: [{ kind: 'inside', subject: 'lamp-1', object: 'ghost' }] }, /relations\[0\]\.object: "ghost" is not the id of a box in this room/],
    ['relation to itself', { relations: [{ kind: 'inside', subject: 'lamp-1', object: 'lamp-1' }] }, /a box cannot relate to itself/],
    ['scale distance', { scale: [{ a: 'a', b: 'b', distanceM: 0 }] }, /scale\[0\]\.distanceM: must be greater than zero/],
    ['scale to itself', { scale: [{ a: 'a', b: 'a', distanceM: 1 }] }, /scale\[0\]: the two points of a pair must have different names/],
    ['boxes not a list', { boxes: {} }, /living\.json\.boxes: must be a list/],
  ]
  for (const [name, change, expected] of cases) {
    const file = { ...truthFile(), ...change }
    for (const key of Object.keys(file)) if (file[key] === undefined) delete file[key]
    assert.match(message(() => parseTruthRoom(file, 'living.json')), expected, name)
  }
  assert.match(message(() => parseTruthRoom([], 'living.json')), /living\.json: must be an object/)
})

test('a truth room written by the harness reads back as the room it was', () => {
  const room = parseTruthRoom(truthFile(), 'a.json')
  const text = fileText(truthToJson(room))
  const again = parseTruthRoom(JSON.parse(text), 'b.json')
  assert.deepEqual(again.boxes.map((box) => [box.id, box.label, box.center, box.size]), room.boxes.map((box) => [box.id, box.label, box.center, box.size]))
  near(again.boxes[0]!.yaw, room.boxes[0]!.yaw, 1e-6)
  assert.deepEqual(again.relations, room.relations)
  assert.equal(text.endsWith('}\n'), true)
  assert.equal(stringifyCompact({ a: [1, 2, 3], b: [{ c: 1.00000049 }], d: [] }), '{\n  "a": [1, 2, 3],\n  "b": [\n    {\n      "c": 1\n    }\n  ],\n  "d": []\n}')
})

// ── The plain prediction format ─────────────────────────────────────────────────────────────────

const predictionsFile = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: PREDICTIONS_FORMAT,
  version: FORMAT_VERSION,
  roomId: 'living',
  scanId: 'scan-b',
  capturedAt: '2026-01-01T10:00:00Z',
  pipeline: 'my pipeline',
  boxes: [
    { id: 'p1', label: 'sofa', center: [0, 0.4, -2], size: [2, 0.8, 0.9], yawDeg: 90, score: 0.8 },
    { label: 'Armchair', center: [1, 0.4, 0] },
  ],
  planes: [{ kind: 'floor', center: [0, 0, 0], size: [4, 5], score: 0.9 }],
  points: { a: [0, 0, 0], b: [4, 0, 0] },
  measurements: [{ a: 'a', b: 'b', distanceM: 3.9 }],
  ...extra,
})

test('a plain prediction file: boxes with or without a size and a score, planes, named points and measured distances', () => {
  const set = parsePredictionBoxes(predictionsFile(), 'living.scan-b.json')
  assert.deepEqual([set.roomId, set.scanId, set.pipeline, set.capturedAt], ['living', 'scan-b', 'my pipeline', '2026-01-01T10:00:00Z'])
  assert.deepEqual(set.boxes.map((box) => [box.id, box.label, box.size, box.score]), [['p1', 'sofa', [2, 0.8, 0.9], 0.8], ['box-2', 'chair', null, undefined]])
  assert.equal(set.planes[0]!.id, 'plane-1', 'a plane with no id is numbered')
  assert.deepEqual(set.measurements, [{ a: 'a', b: 'b', distanceM: 3.9 }])
})

test('units and a frame are optional in a prediction file, and when given must be metres and +Y up', () => {
  const bare = predictionsFile()
  assert.equal(parsePredictionBoxes(bare, 'p.json').boxes.length, 2)
  assert.match(message(() => parsePredictionBoxes({ ...bare, units: 'm', frame: { up: 'z', handedness: 'right' } }, 'p.json')), /"up" must be "y"/)
  assert.match(message(() => parsePredictionBoxes({ ...bare, units: 'ft', frame: FRAME.frame }, 'p.json')), /"units" must be "m"/)
  assert.match(message(() => parsePredictionBoxes({ ...bare, capturedAt: 'yesterday' }, 'p.json')), /capturedAt: must be a date and time/)
  assert.match(message(() => parsePredictionBoxes({ ...bare, roomId: undefined }, 'p.json')), /"roomId" is missing, and the file name does not give one/)
  assert.equal(parsePredictionBoxes({ ...bare, roomId: undefined, scanId: undefined }, 'p.json', { roomId: 'from-name', scanId: 'x' }).roomId, 'from-name')
})

test('a prediction set written by the harness reads back, with sizes and scores kept', () => {
  const set = parsePredictionBoxes(predictionsFile(), 'p.json')
  const back = parsePredictionBoxes(JSON.parse(fileText(predictionsToJson(set))), 'q.json')
  assert.deepEqual(back.boxes.map((box) => [box.id, box.label, box.center, box.size, box.score]), set.boxes.map((box) => [box.id, box.label, box.center, box.size, box.score]))
  assert.deepEqual(back.points, set.points)
})

// ── Scan world and sidecar ──────────────────────────────────────────────────────────────────────

test('a Scan world file reads as one box per Thing: the position is the centre, the facts give the size, the best sighting gives the score', () => {
  const world = {
    worldId: 'w1',
    things: [
      { thingId: 'thing-1', canonicalLabel: 'couch', position: { x: 1, y: 0.4, z: 2 }, facts: { lengthMm: 2000, widthMm: 900, heightMm: 850 } },
      { thingId: 'thing-2', canonicalLabel: 'plant', position: { x: 0, y: 0.5, z: 0 } },
    ],
    thingObservations: [
      { thingId: 'thing-1', confidence: 0.6 }, { thingId: 'thing-1', confidence: 0.9 }, { thingId: 'thing-2', confidence: null },
    ],
  }
  assert.equal(detectShape(world), 'scan-world')
  const set = fromScanWorld(world, 'w1.json', { roomId: 'w1' })
  assert.deepEqual(set.boxes[0], { id: 'thing-1', label: 'sofa', center: [1, 0.4, 2], size: [2, 0.85, 0.9], yaw: 0, score: 0.9 })
  assert.deepEqual(set.boxes[1], { id: 'thing-2', label: 'plant', center: [0, 0.5, 0], size: null, yaw: 0 })
  assert.match(set.notes.join('\n'), /1 Thing has no size in its facts: it has no box to overlap/)
  assert.match(set.notes.join('\n'), /a Thing has no rotation/)
  assert.match(message(() => fromScanWorld({ worldId: 'w', things: [{ thingId: 'a', canonicalLabel: 'x', position: { x: 'no' } }] }, 'w.json', { roomId: 'w' })), /things\[0\]\.position\.x: must be a finite number/)
  assert.match(message(() => fromScanWorld(world, 'w1.json')), /the room is not named/)
})

test('a Scan world file reads a Thing\'s size and turn from its representative observation\'s box, ahead of its facts', () => {
  const quarterTurn = { x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }
  const box = (size: { x: number; y: number; z: number }, center = { x: 9, y: 9, z: 9 }) => ({ center, rotation: quarterTurn, size, basis: 'bbox-at-distance' })
  const world = {
    worldId: 'w2',
    things: [
      { thingId: 'a', canonicalLabel: 'couch', representativeTargetId: 'scan-a:couch_001:lod', position: { x: 1, y: 0.4, z: 2 }, facts: { lengthMm: 1000, widthMm: 1000, heightMm: 1000 } },
      { thingId: 'b', canonicalLabel: 'chair', representativeTargetId: 'scan-a:chair_001:lod', position: { x: 0, y: 0.45, z: 0 }, facts: { lengthMm: 500, widthMm: 500, heightMm: 900 } },
      { thingId: 'c', canonicalLabel: 'plant', representativeTargetId: 'scan-a:plant_001:lod', position: { x: 3, y: 0.5, z: 0 } },
    ],
    thingObservations: [
      { thingId: 'a', targetId: 'scan-a:couch_001:lod', confidence: 0.7, box: box({ x: 2, y: 0.85, z: 0.9 }) },
      // Another sighting's box is not the Thing's: it is the representative's that gives the size.
      { thingId: 'a', targetId: 'scan-b:couch_001:lod', confidence: 0.6, box: box({ x: 9, y: 9, z: 9 }) },
      { thingId: 'b', targetId: 'scan-a:chair_001:lod', confidence: 0.8 },
      { thingId: 'c', targetId: 'scan-a:plant_001:lod', confidence: null, box: null },
    ],
  }
  const set = fromScanWorld(world, 'w2.json', { roomId: 'w2' })
  const [a, b, c] = set.boxes
  assert.deepEqual(a!.center, [1, 0.4, 2], 'the position is the centre, whatever centre the box has')
  assert.deepEqual(a!.size!.map((side) => Math.round(side * 1e9) / 1e9), [2, 0.85, 0.9])
  near(a!.yaw, Math.PI / 2)
  assert.equal(a!.score, 0.7)
  assert.deepEqual(b!.size, [0.5, 0.9, 0.5], 'a Thing whose representative has no box is sized by its facts, as before')
  assert.equal(c!.size, null)
  const notes = set.notes.join('\n')
  assert.match(notes, /1 Thing has no size in its facts: it has no box to overlap/)
  assert.match(notes, /a Thing has no rotation: the boxes made from facts are not turned/)

  // Only Things with a box: no note about missing sizes or turns.
  const onlyBoxed = fromScanWorld({ worldId: 'w3', things: [world.things[0]], thingObservations: [world.thingObservations[0]] }, 'w3.json', { roomId: 'w3' })
  assert.deepEqual(onlyBoxed.notes, [])
})

test('a Thing\'s box that leans is scored as its axis-aligned bound, and a wrong box is refused with the field named', () => {
  const lean = { x: Math.sin(Math.PI / 8), y: 0, z: 0, w: Math.cos(Math.PI / 8) }
  const file = (box: unknown): unknown => ({
    worldId: 'w',
    things: [{ thingId: 'a', canonicalLabel: 'sofa', representativeTargetId: 'x:sofa:lod', position: { x: 0, y: 1, z: 0 } }],
    thingObservations: [{ thingId: 'a', targetId: 'x:sofa:lod', confidence: 0.5, box }],
  })
  const set = fromScanWorld(file({ center: { x: 0, y: 1, z: 0 }, size: { x: 2, y: 1, z: 1 }, rotation: lean, basis: 'scene-volume' }), 'w.json', { roomId: 'w' })
  assert.match(set.notes.join('\n'), /1 Thing's box leans more than \d+ degrees and is scored as its axis-aligned bound/)
  assert.ok(set.boxes[0]!.size![1]! > 1, 'the bound is taller than the box')
  const ok = { center: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, basis: 'bbox-at-distance' }
  assert.match(message(() => fromScanWorld(file({ ...ok, size: { x: 2, y: 0, z: 1 } }), 'w.json', { roomId: 'w' })), /thingObservations\[0\]\.box\.size: must have three sides greater than zero/)
  assert.match(message(() => fromScanWorld(file({ ...ok, size: { x: 2, y: 1 } }), 'w.json', { roomId: 'w' })), /thingObservations\[0\]\.box\.size\.z: must be a finite number/)
  assert.match(message(() => fromScanWorld(file({ size: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0 } }), 'w.json', { roomId: 'w' })), /thingObservations\[0\]\.box\.rotation\.w: must be a finite number/)
  assert.match(message(() => fromScanWorld(file('big'), 'w.json', { roomId: 'w' })), /thingObservations\[0\]\.box/)
})

test('a scan sidecar reads through the server reader: an oriented box where there is one, else the facts, else a point; aiLabel names the kind', () => {
  const sidecar = {
    detections: [
      { label: "Gran's chair", aiLabel: 'chair', confidence: 0.7, worldPos: { x: 1, y: 0.5, z: 1 }, objectId: 'obj-a', obb: { center: { x: 1, y: 0.45, z: 1 }, rotation: { x: 0, y: Math.sin(degToRad(20) / 2), z: 0, w: Math.cos(degToRad(20) / 2) }, size: { x: 0.6, y: 0.9, z: 0.5 }, basis: 'scene-volume' } },
      { label: 'table', confidence: 0.5, worldPos: { x: 3, y: 0.4, z: 0 }, facts: { lengthMm: 1200, widthMm: 600, heightMm: 750 } },
      { label: 'lamp', worldPos: { x: 0, y: 1, z: 0 } },
      { label: 'ghost' },
    ],
  }
  assert.equal(detectShape(sidecar), 'scan-sidecar')
  const set = fromScanSidecar(sidecar, 's.json', { roomId: 's', scanId: 'one' })
  assert.equal(set.boxes.length, 3, 'a detection with no position is not a detection')
  assert.deepEqual([set.boxes[0]!.id, set.boxes[0]!.label, set.boxes[0]!.size, set.boxes[0]!.score], ['obj-a', 'chair', [0.6, 0.9, 0.5], 0.7])
  near(radToDeg(set.boxes[0]!.yaw), 20)
  assert.deepEqual([set.boxes[1]!.size, set.boxes[1]!.yaw], [[1.2, 0.75, 0.6], 0])
  assert.deepEqual([set.boxes[2]!.size, set.boxes[2]!.score], [null, undefined])
  assert.match(set.notes.join('\n'), /1 detection has neither an oriented box nor a size/)
  assert.equal(set.scanId, 'one')
})

// ── openxr_list_spatial_entities ────────────────────────────────────────────────────────────────

const Q = Math.SQRT1_2
const entity = (name: string, label: string | null, box2d: unknown, box3d: unknown): unknown => ({ name, semantic_label: label, bounding_box_2d: box2d, bounding_box_3d: box3d })
const pose = (position: number[], orientation: number[]): unknown => ({ position, orientation })

/** Invented for this test: a small room as the shape openxr_list_spatial_entities answers with. Not anyone's room data. */
const ENTITIES = {
  base_space: 'local_floor',
  entity_count: 12,
  entities: [
    entity('FLOOR 1', 'FLOOR', { center: pose([0, 0, -1], [-Q, 0, 0, Q]), size: { width: 4, height: 6 } }, null),
    entity('WALL_FACE 1', 'WALL_FACE', { center: pose([0, 1.3, -4], [0, 0, 0, 1]), size: { width: 4, height: 2.6 } }, null),
    entity('WALL_FACE 2', 'WALL_FACE', { center: pose([2, 1.3, -1], [0, Q, 0, Q]), size: { width: 6, height: 2.6 } }, null),
    entity('DOOR_FRAME 1', 'DOOR_FRAME', { center: pose([0.5, 1, -3.98], [0, 0, 0, 1]), size: { width: 0.9, height: 2 } }, null),
    entity('COUCH 1', 'COUCH', null, { center: pose([0.5, 0.45, -3.2], [-Q, 0, 0, Q]), size: { width: 2, height: 0.8, depth: 0.9 } }),
    entity('TABLE 1', 'TABLE', null, { center: pose([-1, 0.375, -1], [0, 0.2588190451, 0, 0.9659258263]), size: { width: 1.2, height: 0.75, depth: 0.6 } }),
    entity('OTHER 1', 'OTHER', null, { center: pose([1, 0.25, 0], [0, 0, 0, 1]), size: { width: 0.5, height: 0.5, depth: 0.5 } }),
    entity('LAMP 1', 'LAMP', null, { center: pose([-1, 1, -1], [0.3420201433, 0, 0, 0.9396926208]), size: { width: 0.3, height: 0.5, depth: 0.3 } }),
    entity('WALL_ART 1', 'WALL_ART', { center: pose([1, 1.5, -3.98], [0, 0, 0, 1]), size: { width: 0.6, height: 0.4 } }, null),
    entity('GLOBAL_MESH 1', 'GLOBAL_MESH', null, null),
    entity('SCREEN 1', 'SCREEN', null, { center: pose([0, 1, 0], [0, 0, 0, 1]), size: { width: 1, height: 0.6, depth: 0 } }),
    entity('NOTHING', null, null, null),
  ],
}

test('spatial entities: structure becomes planes, volumes become boxes, a local z that is up and a turn about the vertical are read', () => {
  assert.equal(detectShape(ENTITIES), 'spatial-entities')
  const set = fromSpatialEntities(ENTITIES, 'living.json', { roomId: 'living' })
  const plane = (id: string) => set.planes.find((candidate) => candidate.id === id)!
  const box = (id: string) => set.boxes.find((candidate) => candidate.id === id)!
  assert.deepEqual(set.planes.map((candidate) => candidate.kind), ['floor', 'wall', 'wall', 'door'])
  assert.deepEqual(plane('FLOOR 1').size, [4, 6])
  near(plane('FLOOR 1').yaw, 0)
  assert.deepEqual(plane('WALL_FACE 1').size, [4, 2.6])
  near(plane('WALL_FACE 2').yaw, Math.PI / 2)
  assert.deepEqual(plane('WALL_FACE 2').size, [6, 2.6])
  assert.deepEqual(plane('DOOR_FRAME 1').size, [0.9, 2])

  assert.deepEqual(set.boxes.map((candidate) => [candidate.id, candidate.label]), [['COUCH 1', 'sofa'], ['TABLE 1', 'table'], ['OTHER 1', 'unknown'], ['LAMP 1', 'lamp']])
  const couch = box('COUCH 1')
  near(couch.size![0], 2)
  near(couch.size![1], 0.9, 1e-6)
  near(couch.size![2], 0.8, 1e-6)
  near(couch.yaw, 0)
  assert.equal(couch.tilted, undefined, 'the local z is up, so the box is upright')
  const table = box('TABLE 1')
  assert.deepEqual(table.size!.map((side) => Math.round(side * 1e6) / 1e6), [1.2, 0.75, 0.6])
  near(radToDeg(table.yaw), 30, 1e-6)

  const lamp = box('LAMP 1')
  assert.equal(lamp.tilted, true)
  near(lamp.size![0], 0.3, 1e-6)
  near(lamp.size![1], Math.cos(degToRad(40)) * 0.5 + Math.sin(degToRad(40)) * 0.3, 1e-6)
  near(lamp.size![2], Math.sin(degToRad(40)) * 0.5 + Math.cos(degToRad(40)) * 0.3, 1e-6)
  assert.equal(lamp.yaw, 0)
})

test('spatial entities: what is set aside is counted and named, never dropped silently', () => {
  const notes = fromSpatialEntities(ENTITIES, 'living.json', { roomId: 'living' }).notes.join('\n')
  assert.match(notes, /1 entity set aside: objects with a 2D box only/)
  assert.match(notes, /1 entity set aside: a label that is no object or structure \(a room mesh\)/)
  assert.match(notes, /1 entity set aside: a box with a side of zero or less/)
  assert.match(notes, /1 entity set aside: no semantic label/)
  assert.match(notes, /1 3D box leans more than 10 degrees and is scored as its axis-aligned bound/)
})

test('spatial entities: a wall that leans, a wrong shape and an unnamed room are refused or set aside as said', () => {
  const lean = Math.sin(degToRad(40) / 2)
  const leaning = { base_space: 'local_floor', entity_count: 1, entities: [entity('WALL_FACE 9', 'WALL_FACE', { center: pose([0, 1, 0], [lean, 0, 0, Math.cos(degToRad(40) / 2)]), size: { width: 3, height: 2 } }, null)] }
  const set = fromSpatialEntities(leaning, 'x.json', { roomId: 'x' })
  assert.equal(set.planes.length, 0)
  assert.match(set.notes.join('\n'), /wall that leans more than 10 degrees/)
  assert.equal(planeFromPose('p', 'wall', { position: [0, 1, 0], orientation: [0, 0, 0, 1] }, 3, 2)!.size[1], 2)
  assert.match(message(() => fromSpatialEntities({ base_space: 'x', entities: [{ name: 'A', semantic_label: 'COUCH', bounding_box_3d: { center: { position: [0, 0], orientation: [0, 0, 0, 1] }, size: { width: 1, height: 1, depth: 1 } } }] }, 'x.json', { roomId: 'x' })), /entities\[0\]\.bounding_box_3d\.center\.position: must be a list of three numbers/)
  assert.match(message(() => fromSpatialEntities(ENTITIES, 'x.json')), /the room is not named/)
  const twice = fromSpatialEntities({ base_space: 'x', entities: [entity('A', 'COUCH', null, { center: pose([0, 0.4, 0], [0, 0, 0, 1]), size: { width: 1, height: 1, depth: 1 } }), entity('A', 'COUCH', null, { center: pose([3, 0.4, 0], [0, 0, 0, 1]), size: { width: 1, height: 1, depth: 1 } })] }, 'x.json', { roomId: 'x' })
  assert.deepEqual(twice.boxes.map((candidate) => candidate.id), ['A', 'A#2'], 'two entities with one name keep distinct ids')
})

test('the adapter for a file is chosen by its shape, and a ground-truth file or an unknown shape is no prediction', () => {
  assert.equal(detectShape(predictionsFile()), 'boxes')
  assert.equal(detectShape(truthFile()), null)
  assert.equal(detectShape({ hello: 'world' }), null)
  assert.equal(detectShape([]), null)
  assert.equal(adaptPredictions(predictionsFile(), 'p.json').scanId, 'scan-b')
  assert.match(message(() => adaptPredictions({ hello: 'world' }, 'other.json', { roomId: 'r' })), /other\.json: not a prediction file; the readers know a plain prediction file/)
  assert.match(message(() => adaptPredictions(truthFile(), 'truth.json', { roomId: 'r' })), /not a prediction file/)
})

// ── Loading from the disk ───────────────────────────────────────────────────────────────────────

function inTemporaryFolder(run: (folder: string) => void): void {
  const folder = mkdtempSync(join(tmpdir(), 'eval-rooms-adapters-'))
  try {
    run(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

test('a room id and a scan id come from the file name when the file does not say: living.scan-b.json is room living, scan scan-b', () => {
  assert.deepEqual(idsFromFileName('/some/folder/living.scan-b.json'), { roomId: 'living', scanId: 'scan-b' })
  assert.deepEqual(idsFromFileName('living.json'), { roomId: 'living' })
  assert.deepEqual(idsFromFileName('a.b.c.json'), { roomId: 'a', scanId: 'b.c' })
})

test('a folder of truth rooms and a folder of predictions load, in name order, and other files in it are skipped and named', () => {
  inTemporaryFolder((folder) => {
    mkdirSync(join(folder, 'truth'))
    mkdirSync(join(folder, 'pred'))
    writeFileSync(join(folder, 'truth', 'b.json'), JSON.stringify({ ...truthFile(), roomId: 'b' }))
    writeFileSync(join(folder, 'truth', 'a.json'), JSON.stringify({ ...truthFile(), roomId: 'a' }))
    writeFileSync(join(folder, 'truth', 'notes.json'), JSON.stringify({ todo: 'label the kitchen' }))
    writeFileSync(join(folder, 'truth', 'readme.txt'), 'not json at all')
    const truth = loadTruth(join(folder, 'truth'))
    assert.deepEqual(truth.rooms.map((room) => room.roomId), ['a', 'b'])
    assert.deepEqual(truth.skipped.map((item) => item.file), ['notes.json'])

    const { roomId: _unused, scanId: _alsoUnused, ...nameless } = predictionsFile() as Record<string, unknown>
    writeFileSync(join(folder, 'pred', 'a.scan-1.json'), JSON.stringify(nameless))
    writeFileSync(join(folder, 'pred', 'a.scan-2.json'), JSON.stringify({ ...nameless, boxes: [] }))
    writeFileSync(join(folder, 'pred', 'b.json'), JSON.stringify({ ...ENTITIES }))
    writeFileSync(join(folder, 'pred', 'settings.json'), JSON.stringify({ theme: 'dark' }))
    const predictions = loadPredictions(join(folder, 'pred'))
    assert.deepEqual(predictions.sets.map((set) => [set.roomId, set.scanId]), [['a', 'scan-1'], ['a', 'scan-2'], ['b', 'scan-1']])
    assert.equal(predictions.sets[2]!.planes.length, 4, 'the spatial entities file was read by its shape')
    assert.deepEqual(predictions.skipped.map((item) => item.file), ['settings.json'])
  })
})

test('a single file loads whatever its shape, with --room naming it; a file of a known kind that is wrong is an error, not a skip', () => {
  inTemporaryFolder((folder) => {
    writeFileSync(join(folder, 'sim-room.json'), JSON.stringify(ENTITIES))
    const named = loadPredictions(join(folder, 'sim-room.json'), { roomId: 'living' })
    assert.deepEqual(named.sets.map((set) => [set.roomId, set.scanId]), [['living', 'scan-1']])
    assert.equal(loadPredictions(join(folder, 'sim-room.json')).sets[0]!.roomId, 'sim-room', 'the file name gives the room when --room does not')

    writeFileSync(join(folder, 'broken.json'), JSON.stringify({ ...truthFile(), boxes: [{ id: 'a', label: 'chair', center: [0, 0, 0], size: [0, 1, 1] }] }))
    assert.match(message(() => loadTruth(join(folder, 'broken.json'))), /broken\.json\.boxes\[0\]\.size\[0\]: must be greater than zero/)
    writeFileSync(join(folder, 'invalid.json'), '{ not json')
    assert.match(message(() => loadTruth(join(folder, 'invalid.json'))), /invalid\.json: not valid JSON/)
    assert.match(message(() => loadTruth(join(folder, 'missing.json'))), /missing\.json: no such file or folder/)
    mkdirSync(join(folder, 'empty'))
    assert.match(message(() => loadTruth(join(folder, 'empty'))), /no ground-truth room files found/)
    assert.match(message(() => loadPredictions(join(folder, 'empty'))), /no prediction files found/)
  })
})

test('two files that say the same room, or the same scan of a room, are an error and not a silent overwrite', () => {
  inTemporaryFolder((folder) => {
    mkdirSync(join(folder, 'truth'))
    writeFileSync(join(folder, 'truth', 'one.json'), JSON.stringify(truthFile()))
    writeFileSync(join(folder, 'truth', 'two.json'), JSON.stringify(truthFile()))
    assert.match(message(() => loadTruth(join(folder, 'truth'))), /two\.json: the room "living" is already given by another file/)
    mkdirSync(join(folder, 'pred'))
    writeFileSync(join(folder, 'pred', 'one.json'), JSON.stringify(predictionsFile()))
    writeFileSync(join(folder, 'pred', 'two.json'), JSON.stringify(predictionsFile()))
    assert.match(message(() => loadPredictions(join(folder, 'pred'))), /two\.json: room "living" scan "scan-b" is already given by another file/)
  })
})
