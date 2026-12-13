/**
 * What people did to one scan's tags in the editor, read from the world's patch log (TAM-2,
 * src/shared/scan-object-edits.ts): what the Memory push and the world export now apply. The rules are the editor's,
 * so each case says what the editor shows for the same log.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scan_object_edits.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noObjectEdits, scanObjectEdits } from '../../../src/shared/scan-object-edits.ts'
import type { EditPatch, Thing, ThingObservation } from '../../../src/world/types.ts'

const SCAN = { scanId: 'scan-a', filename: 'scan-a.glb' }
const SOFA_ID = '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e'
let counter = 0

const patch = (over: Partial<EditPatch>): EditPatch => ({
  patchId: `patch-${++counter}`,
  worldId: 'world-a',
  scanId: 'scan-a',
  targetId: `scan-a:${SOFA_ID}:lod`,
  scope: 'object',
  createdAt: '2026-12-04T10:00:00.000Z',
  ...over,
})

const world = (editPatches: EditPatch[], things: Thing[] = [], thingObservations: ThingObservation[] = []) =>
  ({ editPatches, things, thingObservations })

test('a scan nobody edited has no edits and no revision', () => {
  assert.deepEqual(scanObjectEdits(world([]), SCAN), noObjectEdits())
  // Another scan's edits are not this one's.
  const other = scanObjectEdits(world([patch({ scanId: 'scan-b', targetId: 'scan-b:x:lod', label: 'Chair' })]), SCAN)
  assert.equal(other.byKey.size, 0)
  assert.equal(other.revision, null)
})

test('a tag\'s texts, facts and own fields are keyed by its objectId, as the editor left them', () => {
  const edits = scanObjectEdits(world([
    patch({ label: 'Couch', notes: 'by the window' }),
    patch({ facts: { brand: 'Acme' }, fields: { serial: { type: 'string', value: 'SN-1' } } }),
    patch({ label: 'Grey couch', description: 'A three-seat sofa.' }),
  ]), SCAN)
  assert.deepEqual(edits.byKey.get(SOFA_ID), {
    label: 'Grey couch',
    notes: 'by the window',
    description: 'A three-seat sofa.',
    facts: { brand: 'Acme' },
    fields: { serial: { type: 'string', value: 'SN-1' } },
  })
  assert.equal(edits.revision, 'patch-' + counter)
})

test('a scan exported before objectIds were stable is keyed by its node name, as its patches were made', () => {
  const edits = scanObjectEdits(world([patch({ targetId: 'scan-a:Sofa_003:lod', label: 'Couch' })]), SCAN)
  assert.deepEqual([...edits.byKey.keys()], ['Sofa_003'])
})

test('a hide is the editor\'s Delete, a Show takes it back, and the last move is kept whole, as the editor saved it', () => {
  const lamp = 'scan-a:lamp-1:lod'
  const chair = 'scan-a:chair-1:lod'
  const edits = scanObjectEdits(world([
    patch({ visible: false }),
    patch({ targetId: lamp, visible: false }),
    patch({ targetId: lamp, visible: true }),
    patch({ targetId: chair, transform: { position: { x: 4, y: 0, z: 5 } } }),
    patch({ targetId: chair, transform: { matrix: TURNED, position: { x: 2, y: 0, z: 3 } } }),
  ]), SCAN)
  assert.equal(edits.byKey.get(SOFA_ID)?.hidden, true)
  assert.equal(edits.byKey.has('lamp-1'), false)
  // Its turn and scale with its place: src/shared/object-move.ts places the tag from it.
  assert.deepEqual(edits.byKey.get('chair-1'), { move: { matrix: TURNED, position: { x: 2, y: 0, z: 3 } } })
})

/** A half turn about Y, twice the size, at (2, 0, 3). */
const TURNED = [-2, 0, 0, 0, 0, 2, 0, 0, 0, 0, -2, 0, 2, 0, 3, 1]

test('an undone move is no move: the first one\'s undo leaves the tag where its scan put it, a later one\'s goes back a move (TAM-14)', () => {
  const first = patch({ transform: { matrix: TURNED } })
  // planObjectRevert sends the place the scan gave it back, which is not a move of the person's.
  const captured = { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 2, 1] }
  let edits = scanObjectEdits(world([first, patch({ transform: captured, revertsPatchId: first.patchId })]), SCAN)
  assert.equal(edits.byKey.has(SOFA_ID), false, 'not moved: the export and Memory send it where the capture put it')

  const second = patch({ transform: { position: { x: 5, y: 0, z: 5 } } })
  edits = scanObjectEdits(world([first, second, patch({ transform: { matrix: TURNED }, revertsPatchId: second.patchId })]), SCAN)
  assert.deepEqual(edits.byKey.get(SOFA_ID), { move: { matrix: TURNED } })

  // Undo twice, newest first: back where the scan put it.
  const undoSecond = patch({ transform: { matrix: TURNED }, revertsPatchId: second.patchId })
  edits = scanObjectEdits(world([first, second, undoSecond, patch({ transform: captured, revertsPatchId: first.patchId })]), SCAN)
  assert.equal(edits.byKey.has(SOFA_ID), false)

  // An undo of the undo puts the move back.
  const undoFirst = patch({ transform: captured, revertsPatchId: first.patchId })
  edits = scanObjectEdits(world([first, undoFirst, patch({ transform: { matrix: TURNED }, revertsPatchId: undoFirst.patchId })]), SCAN)
  assert.deepEqual(edits.byKey.get(SOFA_ID), { move: { matrix: TURNED } })

  // A rename's undo leaves a move alone.
  const rename = patch({ label: 'Couch' })
  edits = scanObjectEdits(world([first, rename, patch({ label: null, revertsPatchId: rename.patchId })]), SCAN)
  assert.deepEqual(edits.byKey.get(SOFA_ID), { move: { matrix: TURNED } })
})

test('an object added by hand is sent with its latest name and place, and one deleted again is not', () => {
  const edits = scanObjectEdits(world([
    patch({ targetId: 'scan-a:user-plant', label: 'Plant', create: { kind: 'object', origin: 'user', placedFrom: 'editor-3d' }, transform: { position: { x: 1, y: 0, z: 2 } } }),
    patch({ targetId: 'scan-a:user-plant', label: 'Fern' }),
    patch({ targetId: 'scan-a:user-plant', transform: { position: { x: 1.5, y: 0, z: 2 } } }),
    patch({ targetId: 'scan-a:user-box', label: 'Box', create: { kind: 'object', origin: 'user' }, transform: { position: { x: 0, y: 0, z: 0 } } }),
    patch({ targetId: 'scan-a:user-box', visible: false }),
    patch({ targetId: 'scan-a:user-lamp', label: 'Lamp', create: { kind: 'object', origin: 'user' }, transform: { matrix: TURNED, position: { x: 2, y: 0, z: 3 } } }),
  ]), SCAN)
  assert.equal(edits.byKey.size, 0)
  assert.deepEqual(edits.added.map(({ objectId, label, position, matrix, placedFrom }) => ({ objectId, label, position, matrix, placedFrom })), [
    { objectId: 'plant', label: 'Fern', position: { x: 1.5, y: 0, z: 2 }, matrix: undefined, placedFrom: 'editor-3d' },
    // Placed turned and scaled: the export keeps both (the marker sits directly under its scan).
    { objectId: 'lamp', label: 'Lamp', position: { x: 2, y: 0, z: 3 }, matrix: TURNED, placedFrom: undefined },
  ])
})

test('a Things-tab relabel reaches the scan\'s object, and a patch naming the scan by its file name counts', () => {
  const thing = { thingId: 'thing-1' } as Thing
  const observation = { thingId: 'thing-1', scanId: 'scan-a', targetId: `scan-a:${SOFA_ID}:lod` } as ThingObservation
  const edits = scanObjectEdits(world([
    patch({ scope: 'thing', scanId: undefined, targetId: 'thing-1', label: 'Living-room sofa' }),
    patch({ scanId: 'scan-a.glb', notes: 'from an older editor' }),
  ], [thing], [observation]), SCAN)
  assert.deepEqual(edits.byKey.get(SOFA_ID), { label: 'Living-room sofa', notes: 'from an older editor' })
})

test('an undo is replayed like any patch: a rename and its undo leave nothing to send', () => {
  const rename = patch({ label: 'Couch' })
  const edits = scanObjectEdits(world([rename, patch({ label: null, revertsPatchId: rename.patchId })]), SCAN)
  assert.equal(edits.byKey.has(SOFA_ID), false)
  // The revision still moves, so the Memory push sends the scan again and Memory drops the rename.
  assert.notEqual(edits.revision, null)
})

test('G23: the scan\'s own patches move the version the Memory push names, and leave the tags\' version alone', () => {
  const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]
  const tag = patch({ label: 'Couch' })
  const move = patch({ scope: 'scan', targetId: SCAN.filename, transform: { matrix: MOVED } })
  // The geo-map package's scan details patch: scope 'scan', no matrix, `scanDetails` (not in this tree's EditPatch yet).
  const details = { ...patch({ scope: 'scan', targetId: SCAN.filename }), scanDetails: { name: 'Front room' } } as EditPatch
  const elsewhere = patch({ scope: 'scan', scanId: 'scan-b', targetId: 'scan-b.glb', transform: { matrix: MOVED } })
  let edits = scanObjectEdits(world([tag, move, details, elsewhere]), SCAN)
  assert.equal(edits.revision, tag.patchId, 'the export\'s version is the tags\'')
  assert.equal(edits.scanRevision, details.patchId)
  assert.deepEqual([...edits.byKey.keys()], [SOFA_ID])

  // Only the scan's own patch: no tag edited and nothing for the export to lay, but a new version to send.
  edits = scanObjectEdits(world([move]), SCAN)
  assert.deepEqual([edits.byKey.size, edits.added.length, edits.revision, edits.scanRevision], [0, 0, null, move.patchId])
  // A tag's patch after the scan's names the version again.
  assert.equal(scanObjectEdits(world([move, tag]), SCAN).scanRevision, tag.patchId)

  // Named by its file name alone, or with the file name as its scanId, it is the scan's (patchTargetsScan); another's is not.
  const byFile = patch({ scope: 'scan', scanId: undefined, targetId: SCAN.filename })
  const fileAsId = patch({ scope: 'scan', scanId: SCAN.filename, targetId: 'scan-a' })
  assert.equal(scanObjectEdits(world([byFile]), SCAN).scanRevision, byFile.patchId)
  assert.equal(scanObjectEdits(world([fileAsId]), SCAN).scanRevision, fileAsId.patchId)
  assert.equal(scanObjectEdits(world([elsewhere]), SCAN).scanRevision, null)
  assert.equal(noObjectEdits().scanRevision, null)
})

test('a Thing takes the edits of all its sightings (resolveEdits): a walk\'s scan gets the name typed and the place set on another', () => {
  const thing = { thingId: 'thing-1' } as Thing
  const sightings = [
    { thingId: 'thing-1', scanId: 'scan-a', targetId: `scan-a:${SOFA_ID}:lod`, observedAt: '2026-12-01T10:00:00.000Z' },
    { thingId: 'thing-1', scanId: 'scan-b', targetId: 'scan-b:other:lod', observedAt: '2026-12-02T10:00:00.000Z' },
  ] as ThingObservation[]
  // Walk A sits 10 m along X from walk B's frame.
  const scans = [
    { scanId: 'scan-a', filename: 'scan-a.glb', localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1] },
    { scanId: 'scan-b', filename: 'scan-b.glb', localToWorld: null },
  ]
  // The desktop editor's move of an object of a Thing: the object's own patch, then the Thing's.
  const named = patch({ scanId: 'scan-b', targetId: 'scan-b:other:lod', label: 'Couch' })
  const move = patch({ scanId: 'scan-b', targetId: 'scan-b:other:lod', transform: { matrix: TURNED, scanPosition: { x: 12, y: 0, z: 3 } } })
  const placed = patch({ scope: 'thing', scanId: 'scan-b', targetId: 'thing-1', transform: { position: { x: 12, y: 0, z: 3 }, scanPosition: { x: 12, y: 0, z: 3 } } })
  const moved = { ...world([named, move, placed], [thing], sightings), scans } as unknown as Parameters<typeof scanObjectEdits>[0]
  const edits = scanObjectEdits(moved, scans[0]!)
  // The place the person set, in walk A's frame; walk B's own turn and scale stay walk B's.
  assert.deepEqual(edits.byKey.get(SOFA_ID), { label: 'Couch', movedByThing: true, position: { x: 2, y: 0, z: 3 } })
  // Those patches are a new version of walk A too, so Memory is sent it again.
  assert.equal(edits.revision, placed.patchId)
  const renamed = scanObjectEdits({ ...moved, editPatches: [named] }, scans[0]!)
  assert.equal(renamed.revision, named.patchId)
  assert.equal(renamed.byKey.get(SOFA_ID)?.label, 'Couch')
})
