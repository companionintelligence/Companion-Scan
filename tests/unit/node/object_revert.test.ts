/**
 * Undo for an object's edits (TAM-14, src/world/object-revert.ts): the patch the revert route stores to take one edit
 * back, and the edits it will not take back. Each undo is replayed through the editor's own fold
 * (resolveEdits, src/shared/thing_tags.ts) to check that the object lands where it was before the edit.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/object_revert.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { namesObjectPatch, planObjectRevert } from '../../../src/world/object-revert.ts'
import { objectKey, resolveEdits } from '../../../src/shared/thing_tags.ts'
import type { EditPatch, Thing, ThingObservation, TransformPatch } from '../../../src/world/types.ts'

const SOFA = 'scan-a:sofa-1:lod'
let counter = 0

const patch = (over: Partial<EditPatch>): EditPatch => ({
  patchId: `patch-${++counter}`,
  worldId: 'world-a',
  scanId: 'scan-a',
  targetId: SOFA,
  scope: 'object',
  createdAt: '2026-12-04T10:00:00.000Z',
  ...over,
})

const world = (editPatches: EditPatch[], things: Thing[] = [], thingObservations: ThingObservation[] = []) =>
  ({ worldId: 'world-a', editPatches, things, thingObservations })

/** What the sofa shows after `editPatches`, as the editor reads them. */
const sofaTag = (editPatches: EditPatch[], things: Thing[] = [], thingObservations: ThingObservation[] = []) =>
  resolveEdits({ things, thingObservations, editPatches }, [{ scanId: 'scan-a', filename: 'scan-a.glb' }])
    .objects.get(objectKey('scan-a', SOFA))?.tag ?? {}

/** The world after the undo is stored, folded as the editor folds it: what the sofa shows. */
function afterUndo(patches: EditPatch[], undoOf: EditPatch, transform?: TransformPatch) {
  const plan = planObjectRevert(world(patches), { patchId: undoOf.patchId, transform })
  assert.equal(plan.ok, true, plan.ok ? '' : plan.message)
  if (!plan.ok) throw new Error('unreachable')
  const stored = [...patches, { ...plan.patch, patchId: 'undo', createdAt: '2026-12-04T11:00:00.000Z' }]
  return { plan, tag: sofaTag(stored) }
}

test('only an object\'s patch is undone here: a scan placement keeps its own undo', () => {
  const rename = patch({ label: 'Couch' })
  const placement = patch({ scope: 'scan', targetId: 'scan-a', transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } })
  assert.equal(namesObjectPatch([rename, placement], rename.patchId), true)
  assert.equal(namesObjectPatch([rename, placement], placement.patchId), false)
  assert.equal(namesObjectPatch([rename, placement], null), false)
  const refused = planObjectRevert(world([rename, placement]), { patchId: 'patch-unknown' })
  assert.deepEqual(refused, { ok: false, status: 404, message: 'That edit is not in this Place.' })
})

test('a first rename is undone by clearing the label back to the scan\'s own; a second by setting the first again', () => {
  const first = patch({ label: 'Couch' })
  const second = patch({ label: 'Big couch' })
  const { plan, tag } = afterUndo([first, second], second)
  assert.equal(plan.patch.label, 'Couch')
  assert.equal(plan.patch.revertsPatchId, second.patchId)
  assert.equal(tag.label, 'Couch')
  const firstUndo = afterUndo([first], first)
  assert.equal(firstUndo.plan.patch.label, null)
  assert.equal(firstUndo.tag.label, undefined)
})

test('the editor\'s Delete, a hide, is undone by showing the object again', () => {
  const hide = patch({ visible: false })
  const { plan } = afterUndo([hide], hide)
  assert.equal(plan.patch.visible, true)
  // A Show pressed after an earlier Hide goes back to hidden.
  const earlierHide = patch({ visible: false })
  const show = patch({ visible: true })
  assert.equal(afterUndo([earlierHide, show], show).plan.patch.visible, false)
})

test('an object added by hand is removed again, the way the editor deletes one', () => {
  const add = patch({ targetId: 'scan-a:user-1', label: 'Plant', create: { kind: 'object', origin: 'user' }, transform: { position: { x: 1, y: 0, z: 2 } } })
  const plan = planObjectRevert(world([add]), { patchId: add.patchId })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  assert.deepEqual(
    { targetId: plan.patch.targetId, visible: plan.patch.visible, revertsPatchId: plan.patch.revertsPatchId, label: plan.patch.label },
    { targetId: 'scan-a:user-1', visible: false, revertsPatchId: add.patchId, label: undefined },
  )
})

test('a fact and an own field go back to their earlier value, or are taken back out', () => {
  const earlier = patch({ facts: { brand: 'Acme' }, fields: { serial: { type: 'string', value: 'SN-1' } } })
  const edit = patch({ facts: { brand: 'Ikea', massG: 4000 }, fields: { Serial: { type: 'string', value: 'SN-2' }, seats: { type: 'integer', value: 3 } } })
  const { plan, tag } = afterUndo([earlier, edit], edit)
  assert.deepEqual(plan.patch.facts, { brand: 'Acme', massG: null })
  assert.deepEqual(plan.patch.fields, { Serial: { type: 'string', value: 'SN-1' }, seats: null })
  assert.deepEqual(tag.facts, { brand: 'Acme' })
  assert.deepEqual(tag.fields, { Serial: { type: 'string', value: 'SN-1' } })
})

test('a move goes back to the move before it, or for a first move to the place the editor says it had in its scan', () => {
  const at = (x: number): TransformPatch => ({ position: { x, y: 0, z: 0 } })
  const first = patch({ transform: at(1) })
  const second = patch({ transform: at(2) })
  assert.deepEqual(afterUndo([first, second], second).plan.patch.transform, at(1))
  assert.deepEqual(afterUndo([first], first, at(0)).plan.patch.transform, at(0))
  // Without that place, the first move is not undone, rather than guessed; a place with no matrix and no position is none.
  const refused = planObjectRevert(world([first]), { patchId: first.patchId })
  assert.equal(refused.ok, false)
  if (!refused.ok) assert.equal(refused.status, 409)
  assert.equal(planObjectRevert(world([first]), { patchId: first.patchId, transform: {} }).ok, false)
})

test('an edit changed again later is refused, so the later change is not taken back with it; another field is no bar', () => {
  const rename = patch({ label: 'Couch' })
  const later = patch({ label: 'Sofa bed' })
  const refused = planObjectRevert(world([rename, later]), { patchId: rename.patchId })
  assert.deepEqual(refused, { ok: false, status: 409, message: 'This object was changed again after that edit. Undo the later change first.' })
  const note = patch({ notes: 'by the window' })
  const { plan, tag } = afterUndo([rename, note], rename)
  assert.deepEqual(Object.keys(plan.patch).filter((key) => key === 'label' || key === 'notes'), ['label'])
  assert.equal(tag.notes, 'by the window')
})

test('an edit is undone once: a second undo of the same edit is refused', () => {
  const rename = patch({ label: 'Couch' })
  const undo = patch({ label: null, revertsPatchId: rename.patchId })
  const refused = planObjectRevert(world([rename, undo]), { patchId: rename.patchId })
  assert.deepEqual(refused, { ok: false, status: 409, message: 'That edit was already undone.' })
})

test('Undo pressed twice: once a later edit is undone, the edit before it can be undone too', () => {
  const add = patch({ targetId: 'scan-a:user-1', label: 'Plant', create: { kind: 'object', origin: 'user' }, transform: { position: { x: 1, y: 0, z: 2 } } })
  const rename = patch({ targetId: 'scan-a:user-1', label: 'Fern' })
  const undoRename = patch({ targetId: 'scan-a:user-1', label: 'Plant', revertsPatchId: rename.patchId })
  assert.equal(planObjectRevert(world([add, rename]), { patchId: add.patchId }).ok, false)
  const plan = planObjectRevert(world([add, rename, undoRename]), { patchId: add.patchId })
  assert.equal(plan.ok, true)
  if (plan.ok) assert.equal(plan.patch.visible, false)
  // Two moves undone newest first land on the place the object had in its scan.
  const at = (x: number): TransformPatch => ({ position: { x, y: 0, z: 0 } })
  const first = patch({ transform: at(1) })
  const second = patch({ transform: at(2) })
  const undoSecond = patch({ transform: at(1), revertsPatchId: second.patchId })
  const back = planObjectRevert(world([first, second, undoSecond]), { patchId: first.patchId, transform: at(0) })
  assert.equal(back.ok, true)
  if (back.ok) assert.deepEqual(back.patch.transform, at(0))
})

test('a later Things-tab relabel of the object is a later change too, and is not taken back by undoing a rename', () => {
  const thing = { thingId: 'thing-1' } as Thing
  const observation = { thingId: 'thing-1', scanId: 'scan-a', targetId: SOFA } as ThingObservation
  const rename = patch({ label: 'Couch' })
  const relabel = patch({ scope: 'thing', targetId: 'thing-1', label: 'Living-room sofa', transform: { position: { x: 0, y: 0, z: 3 } } })
  const refused = planObjectRevert(world([rename, relabel], [thing], [observation]), { patchId: rename.patchId })
  assert.equal(refused.ok, false)
  // The Thing's move is in the Place frame, not the object's: it is no bar to undoing a move of the object.
  const move = patch({ transform: { position: { x: 1, y: 0, z: 0 } } })
  const moved = planObjectRevert(world([move, relabel], [thing], [observation]), { patchId: move.patchId, transform: { position: { x: 0, y: 0, z: 0 } } })
  assert.equal(moved.ok, true)
  // A relabel of another Thing, or of this one in another scan, is not.
  const elsewhere = { thingId: 'thing-1', scanId: 'scan-b', targetId: SOFA } as ThingObservation
  assert.equal(planObjectRevert(world([rename, relabel], [thing], [elsewhere]), { patchId: rename.patchId }).ok, true)
})

test('a text field sent as \'\' changed nothing, so it is not set back over a later change', () => {
  const edit = patch({ label: 'Couch', notes: '' })
  const later = patch({ notes: 'by the window' })
  const { plan, tag } = afterUndo([edit, later], edit)
  assert.equal(plan.patch.notes, undefined)
  assert.equal(tag.notes, 'by the window')
  assert.equal(tag.label, undefined)
})

test('the label before the edit includes a Things-tab relabel that reached this scan\'s object', () => {
  const thing = { thingId: 'thing-1' } as Thing
  const observation = { thingId: 'thing-1', scanId: 'scan-a', targetId: SOFA } as ThingObservation
  const relabel = patch({ scope: 'thing', targetId: 'thing-1', label: 'Living-room sofa' })
  const rename = patch({ label: 'Couch' })
  const plan = planObjectRevert(world([relabel, rename], [thing], [observation]), { patchId: rename.patchId })
  assert.equal(plan.ok, true)
  if (plan.ok) assert.equal(plan.patch.label, 'Living-room sofa')
  // The fold the editor runs agrees.
  assert.equal(sofaTag([relabel], [thing], [observation]).label, 'Living-room sofa')
})

test('a Thing takes another walk\'s edits too: the value before counts them, and a later one of them refuses the undo', () => {
  const thing = { thingId: 'thing-1' } as Thing
  const sightings = [
    { thingId: 'thing-1', scanId: 'scan-a', targetId: SOFA, observedAt: '2026-12-02T10:00:00.000Z' },
    { thingId: 'thing-1', scanId: 'scan-b', targetId: 'scan-b:sofa-2:lod', observedAt: '2026-12-01T10:00:00.000Z' },
  ] as ThingObservation[]
  const scans = ['scan-a', 'scan-b'].map((scanId) => ({ scanId, filename: `${scanId}.glb` }))
  const planOf = (patches: EditPatch[], patchId: string) => planObjectRevert({ ...world(patches, [thing], sightings), scans }, { patchId })
  const earlierWalk = patch({ scanId: 'scan-b', targetId: 'scan-b:sofa-2:lod', label: 'Couch' })
  const here = patch({ label: 'Grey couch' })
  const undo = planOf([earlierWalk, here], here.patchId)
  assert.equal(undo.ok, true)
  if (undo.ok) assert.equal(undo.patch.label, 'Couch')
  const later = patch({ scanId: 'scan-b', targetId: 'scan-b:sofa-2:lod', label: 'Settee' })
  const refused = planOf([here, later], here.patchId)
  assert.deepEqual([refused.ok, !refused.ok && refused.status], [false, 409])
  // Its move there is its own, not this object's: a move here is still undone.
  const moved = patch({ transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1] } })
  const theirs = patch({ scanId: 'scan-b', targetId: 'scan-b:sofa-2:lod', transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1] } })
  assert.equal(planObjectRevert({ ...world([moved, theirs], [thing], sightings), scans }, { patchId: moved.patchId, transform: { position: { x: 0, y: 0, z: 0 } } }).ok, true)
})

test('an edit of a Thing is undone for all its copies: back to what it held, or to each scan\'s own', () => {
  const thing = { thingId: 'thing-1' } as Thing
  const other = 'scan-b:sofa-2:lod'
  const sightings = [
    { thingId: 'thing-1', scanId: 'scan-a', targetId: SOFA, observedAt: '2026-12-02T10:00:00.000Z' },
    { thingId: 'thing-1', scanId: 'scan-b', targetId: other, observedAt: '2026-12-01T10:00:00.000Z' },
  ] as ThingObservation[]
  const scans = ['scan-a', 'scan-b'].map((scanId) => ({ scanId, filename: `${scanId}.glb` }))
  const ofThing = (over: Partial<EditPatch>): EditPatch => patch({ scope: 'thing', targetId: 'thing-1', originTargetId: SOFA, ...over })
  const whole = (patches: EditPatch[]) => ({ ...world(patches, [thing], sightings), scans })
  const undone = (patches: EditPatch[], of: EditPatch) => {
    const plan = planObjectRevert(whole(patches), { patchId: of.patchId })
    assert.equal(plan.ok, true, plan.ok ? '' : plan.message)
    if (!plan.ok) throw new Error('unreachable')
    const stored = { ...plan.patch, patchId: 'undo', createdAt: '2026-12-04T11:00:00.000Z' } as EditPatch
    const edits = resolveEdits(whole([...patches, stored]), scans)
    return { patch: plan.patch, log: [...patches, stored], tags: [[`scan-a`, SOFA], ['scan-b', other]].map(([scan, id]) => edits.objects.get(objectKey(scan!, id!))?.tag ?? {}) }
  }
  const first = ofThing({ label: 'Couch', notes: 'by the window' })
  const second = ofThing({ label: 'Grey couch', facts: { brand: 'IKEA' } })
  assert.equal(namesObjectPatch([first], first.patchId), true)

  const back = undone([first, second], second)
  assert.deepEqual([back.patch.scope, back.patch.targetId, back.patch.originTargetId, back.patch.revertsPatchId], ['thing', 'thing-1', SOFA, second.patchId])
  assert.deepEqual([back.patch.label, back.patch.facts, back.patch.notes], ['Couch', { brand: null }, undefined])
  assert.deepEqual(back.tags.map((tag) => [tag.label, tag.notes, tag.facts?.brand]), [['Couch', 'by the window', undefined], ['Couch', 'by the window', undefined]])
  // Pressed twice, the first goes too.
  const again = undone(back.log, first)
  assert.deepEqual(again.tags.map((tag) => [tag.label, tag.notes]), [[undefined, undefined], [undefined, undefined]])

  // The name one copy had before counts. A later edit of the Thing refuses it. So does a later edit of the same field of
  // one of its copies, which the undo would clear. So does a Thing that is gone.
  const walk = patch({ scanId: 'scan-b', targetId: other, label: 'Settee' })
  assert.equal(undone([walk, first], first).patch.label, 'Settee')
  const refused = planObjectRevert(whole([first, second]), { patchId: first.patchId })
  assert.deepEqual([refused.ok, !refused.ok && refused.status], [false, 409])
  const copyLater = planObjectRevert(whole([first, walk]), { patchId: first.patchId })
  assert.deepEqual([copyLater.ok, !copyLater.ok && copyLater.status], [false, 409])
  assert.equal(undone([first, patch({ scanId: 'scan-b', targetId: other, category: 'seating' })], first).patch.label, null, 'another field of a copy leaves it be')
  const gone = planObjectRevert(world([first]), { patchId: first.patchId })
  assert.deepEqual([gone.ok, !gone.ok && gone.status], [false, 404])
})

test('a Thing\'s move is not undone by itself: it goes with the move it was saved beside', () => {
  const thing = { thingId: 'thing-1' } as Thing
  const move = patch({ scope: 'thing', targetId: 'thing-1', originTargetId: SOFA, transform: { position: { x: 1, y: 0, z: 0 } } })
  const refused = planObjectRevert(world([move], [thing]), { patchId: move.patchId })
  assert.deepEqual(refused, { ok: false, status: 409, message: 'That edit changed nothing that can be undone.' })
  const both = patch({ scope: 'thing', targetId: 'thing-1', originTargetId: SOFA, label: 'Couch', transform: { position: { x: 1, y: 0, z: 0 } } })
  const plan = planObjectRevert(world([both], [thing]), { patchId: both.patchId })
  assert.deepEqual([plan.ok && plan.patch.label, plan.ok && plan.patch.transform], [null, undefined])
})

test('a patch an older client stored without a scan id is undone from the object\'s own earlier patches', () => {
  const first = patch({ scanId: undefined, label: 'Couch' })
  const second = patch({ scanId: undefined, label: 'Big couch' })
  const plan = planObjectRevert(world([first, second]), { patchId: second.patchId })
  assert.equal(plan.ok, true)
  if (plan.ok) {
    assert.equal(plan.patch.label, 'Couch')
    assert.equal(plan.patch.scanId, undefined)
  }
})
