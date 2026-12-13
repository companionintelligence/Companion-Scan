import { assertEquals } from './assert.ts'
import { objectKey, resolveEdits } from '../../../src/shared/thing_tags.ts'
import type { EditPatch, Thing, ThingObservation } from '../../../src/world/types.ts'
import { test } from 'node:test'

const thing: Thing = {
  thingId: 'thing-chair',
  worldId: 'world-a',
  canonicalLabel: 'chair',
  representativeTargetId: 'scan-a/chair',
  position: { x: 0, y: 0, z: 0 },
  firstSeenScanId: 'scan-a',
  lastSeenScanId: 'scan-b',
  observationIds: ['obs-a', 'obs-b'],
  createdAt: '',
  updatedAt: '',
  origin: 'matcher',
}

const observations: ThingObservation[] = [
  {
    observationId: 'obs-a',
    thingId: 'thing-chair',
    scanId: 'scan-a',
    sessionId: 'sess-a',
    targetId: 'scan-a/chair',
    label: 'chair',
    canonicalLabel: 'chair',
    confidence: 0.9,
    worldPos: { x: 0, y: 0, z: 0 },
    observedAt: null,
    origin: 'matcher',
  },
  {
    observationId: 'obs-b',
    thingId: 'thing-chair',
    scanId: 'scan-b',
    sessionId: 'sess-b',
    targetId: 'scan-b/chair',
    label: 'chair',
    canonicalLabel: 'chair',
    confidence: 0.8,
    worldPos: { x: 0.1, y: 0, z: 0 },
    observedAt: null,
    origin: 'matcher',
  },
]

function patch(input: Partial<EditPatch>): EditPatch {
  return {
    patchId: input.patchId ?? 'patch-a',
    worldId: 'world-a',
    targetId: input.targetId ?? 'thing-chair',
    scope: input.scope ?? 'thing',
    scanId: input.scanId,
    category: input.category,
    label: input.label,
    notes: input.notes,
    originTargetId: input.originTargetId,
    createdAt: input.createdAt ?? '',
  }
}

const SCANS = ['scan-a', 'scan-b'].map((scanId) => ({ scanId, filename: `${scanId}.glb` }))

/** The tags one scan's objects resolve to, by object. */
function tagsIn(scanId: string, patches: EditPatch[], things: Thing[] = [thing], rows: ThingObservation[] = observations) {
  const { objects } = resolveEdits({ things, thingObservations: rows, editPatches: patches }, SCANS)
  return new Map([...objects.values()].filter((object) => object.scanId === scanId).map((object) => [object.name, object.tag]))
}

test('thing-scoped tag resolves to a later session observation', () => {
  const result = tagsIn('scan-b', [patch({ scanId: 'scan-a', category: 'my_armchair', originTargetId: 'scan-a/chair' })])
  assertEquals(result.get('scan-b/chair')?.category, 'my_armchair')
})

test('thing-scoped tag also resolves onto its own session', () => {
  const result = tagsIn('scan-a', [patch({ scanId: 'scan-a', category: 'my_armchair', originTargetId: 'scan-a/chair' })])
  assertEquals(result.get('scan-a/chair')?.category, 'my_armchair')
})

test('broken thing falls back only to the origin scan object', () => {
  const patches = [patch({ scanId: 'scan-a', category: 'my_armchair', originTargetId: 'scan-a/chair' })]
  const ownScan = tagsIn('scan-a', patches, [], [])
  const otherScan = tagsIn('scan-b', patches, [], [])

  assertEquals(ownScan.get('scan-a/chair')?.category, 'my_armchair')
  assertEquals(otherScan.size, 0)
})

test('later thing patch wins by array order', () => {
  const result = tagsIn('scan-a', [
    patch({ patchId: 'one', scanId: 'scan-a', category: 'chair' }),
    patch({ patchId: 'two', scanId: 'scan-b', category: 'favorite' }),
  ])
  assertEquals(result.get('scan-a/chair')?.category, 'favorite')
})

test('an object patch is its scan\'s own, and follows the Thing its object is a sighting of', () => {
  const patches = [patch({ scope: 'object', scanId: 'scan-a', targetId: 'scan-a/chair', category: 'chair' })]
  assertEquals(tagsIn('scan-a', patches, [], []).size, 1)
  assertEquals(tagsIn('scan-b', patches, [], []).size, 0)
  assertEquals(tagsIn('scan-b', patches).get('scan-b/chair')?.category, 'chair')
})

test('an explicit null clears a label an earlier patch set', () => {
  const patches = [
    patch({ patchId: 'one', scanId: 'scan-a', label: 'armchair', originTargetId: 'scan-a/chair' }),
    patch({ patchId: 'two', scanId: 'scan-a', label: null, originTargetId: 'scan-a/chair' }),
  ]
  const result = tagsIn('scan-a', patches)
  assertEquals(result.get('scan-a/chair')?.label, undefined)
  assertEquals(result.get('scan-a/chair'), {})
})

test('a clear removes only the field it names', () => {
  const patches = [
    patch({ patchId: 'one', scanId: 'scan-a', label: 'armchair', category: 'seating', originTargetId: 'scan-a/chair' }),
    patch({ patchId: 'two', scanId: 'scan-a', label: null, originTargetId: 'scan-a/chair' }),
  ]
  const result = tagsIn('scan-a', patches)
  assertEquals(result.get('scan-a/chair'), { category: 'seating' })
})

test('a clear reaches every session the thing was seen in', () => {
  const setLabel = patch({ patchId: 'one', scanId: 'scan-a', label: 'armchair', originTargetId: 'scan-a/chair' })
  const clear = patch({ patchId: 'two', scanId: 'scan-a', label: null, originTargetId: 'scan-a/chair' })
  assertEquals(tagsIn('scan-b', [setLabel]).get('scan-b/chair')?.label, 'armchair')
  assertEquals(tagsIn('scan-b', [setLabel, clear]).get('scan-b/chair')?.label, undefined)
})

test('a clear on an object removes its label', () => {
  const patches = [
    patch({ scope: 'object', scanId: 'scan-a', targetId: 'scan-a/chair', label: 'armchair' }),
    patch({ scope: 'object', patchId: 'clear', scanId: 'scan-a', targetId: 'scan-a/chair', label: null }),
  ]
  const result = tagsIn('scan-a', patches)
  assertEquals(result.get('scan-a/chair')?.label, undefined)
})

test('an undefined field keeps the label an earlier patch set', () => {
  // A category-only patch says nothing about the label, so the label survives it.
  const patches = [
    patch({ patchId: 'one', scanId: 'scan-a', label: 'armchair', originTargetId: 'scan-a/chair' }),
    patch({ patchId: 'two', scanId: 'scan-a', category: 'seating', originTargetId: 'scan-a/chair' }),
  ]
  const result = tagsIn('scan-a', patches)
  assertEquals(result.get('scan-a/chair'), { label: 'armchair', category: 'seating' })
})

test('an empty string is not a clear and keeps the current label', () => {
  const patches = [
    patch({ patchId: 'one', scanId: 'scan-a', label: 'armchair', originTargetId: 'scan-a/chair' }),
    patch({ patchId: 'two', scanId: 'scan-a', label: '', originTargetId: 'scan-a/chair' }),
  ]
  const result = tagsIn('scan-a', patches)
  assertEquals(result.get('scan-a/chair')?.label, 'armchair')
})

// ── Two walks ───────────────────────────────────────────────────────────────

/** The same two sightings, a day apart and filed newest first; walk b stands 10 m east. */
const walked = [{ ...observations[1]!, observedAt: '2026-12-09T08:00:00.000Z' }, { ...observations[0]!, observedAt: '2026-12-08T08:00:00.000Z' }]
const placed = [SCANS[0]!, { ...SCANS[1]!, localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1] }]
const onWalk = (scanId: 'scan-a' | 'scan-b', fields: Partial<EditPatch>): EditPatch =>
  ({ ...patch({ scope: 'object', scanId, targetId: `${scanId}/chair` }), ...fields })
const chairAfter = (editPatches: EditPatch[]) =>
  resolveEdits({ things: [thing], thingObservations: walked, editPatches }, placed).things.get('thing-chair')!

test('a Thing folds the object edits of its sightings oldest scan first, then its own edits', () => {
  // Log order says otherwise on purpose: the newer walk's edit was made first.
  const newer = onWalk('scan-b', { patchId: 'b', label: 'recliner' })
  const older = onWalk('scan-a', { patchId: 'a', label: 'armchair', notes: 'a present' })
  assertEquals(chairAfter([newer, older]).tag, { label: 'recliner', notes: 'a present' })
  assertEquals(chairAfter([older, onWalk('scan-b', { patchId: 'c', label: null })]).tag, { notes: 'a present' })
  assertEquals(chairAfter([patch({ patchId: 't', label: 'Grandad\'s chair' }), newer, older]).tag.label, 'Grandad\'s chair')
})

test('a hidden sighting gives nothing, and a Thing with every sighting hidden is gone', () => {
  const hidden = [onWalk('scan-b', { patchId: 'b', label: 'recliner' }), onWalk('scan-b', { patchId: 'h', visible: false })]
  const one = chairAfter(hidden)
  assertEquals([one.tag, one.sightings.map((s) => s.scanId), one.hidden.map((s) => s.scanId), one.gone], [{}, ['scan-a'], ['scan-b'], false])
  const none = chairAfter([...hidden, onWalk('scan-a', { patchId: 'i', visible: false })])
  assertEquals([none.sightings, none.gone], [[], true])
  // Shown again, it counts again.
  assertEquals(chairAfter([...hidden, onWalk('scan-b', { patchId: 'j', visible: true })]).tag, { label: 'recliner' })
})

test('a move is where the latest edit put the object: in its scan\'s frame on the object, in the Place\'s on the Thing', () => {
  const to = (x: number) => ({ transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1], scanPosition: { x, y: 0, z: 0 } } })
  const older = onWalk('scan-a', { patchId: 'a', ...to(1) })
  const newer = onWalk('scan-b', { patchId: 'b', ...to(2) })
  assertEquals(chairAfter([newer, older]).position, { x: 12, y: 0, z: 0 })
  assertEquals(chairAfter([older]).position, { x: 1, y: 0, z: 0 })
  assertEquals(chairAfter([older, { ...patch({ patchId: 't' }), transform: { position: { x: 5, y: 1, z: 5 } } }]).position, { x: 5, y: 1, z: 5 })
  // The desktop editor moves the Thing with the object, and keeps the spot in the scan's frame too: placed again, the
  // scan takes the Thing with it. A patch that names no scan any more (its scan was deleted) keeps the Place's spot.
  const followed = { ...patch({ patchId: 'u', scanId: 'scan-b.glb' }), transform: { position: { x: 2, y: 0, z: 0 }, scanPosition: { x: 2, y: 0, z: 0 } } }
  assertEquals(chairAfter([followed]).position, { x: 12, y: 0, z: 0 })
  assertEquals(chairAfter([{ ...followed, scanId: undefined }]).position, { x: 2, y: 0, z: 0 })
  // A move saved before the editor recorded where it put the object says only that it moved.
  const unrecorded = chairAfter([onWalk('scan-a', { patchId: 'm', transform: { matrix: to(1).transform.matrix } })])
  assertEquals([unrecorded.moved, unrecorded.position], [true, undefined])
  assertEquals(chairAfter([]).moved, false)
})

test('an object is one object by its node\'s name and by its LOD id', () => {
  assertEquals(objectKey('scan-a', 'chair_001'), objectKey('scan-a', 'scan-a:chair_001:lod'))
  assertEquals(objectKey('scan-a', 'scan-a:user-1') === objectKey('scan-a', 'user-1'), false)
})

test('a Thing\'s move saved with an object\'s is taken back with that object\'s undo', () => {
  const at = (x: number) => ({ position: { x, y: 0, z: 0 }, scanPosition: { x, y: 0, z: 0 } })
  const move = (patchId: string, x: number) => onWalk('scan-a', { patchId, transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1], ...at(x) } })
  const thingMove = (patchId: string, x: number): EditPatch => ({ ...patch({ patchId, scanId: 'scan-a', originTargetId: 'scan-a/chair' }), transform: at(x) })
  const undo = (patchId: string, revertsPatchId: string, x: number) => onWalk('scan-a', { patchId, revertsPatchId, transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1] } })
  const two = [move('a', 1), thingMove('ta', 1), move('b', 3), thingMove('tb', 3)]
  assertEquals(chairAfter(two).position, { x: 3, y: 0, z: 0 })
  const once = [...two, undo('r', 'b', 1)]
  assertEquals(chairAfter(once).position, { x: 1, y: 0, z: 0 })
  const twice = [...once, undo('s', 'a', 0)]
  assertEquals([chairAfter(twice).moved, chairAfter(twice).position], [false, undefined])
  // An undo that was undone takes nothing back.
  assertEquals(chairAfter([...once, undo('u', 'r', 3)]).position, { x: 3, y: 0, z: 0 })
  // A Thing moved on its own afterwards, from the headset, stays.
  const headset: EditPatch = { ...patch({ patchId: 'h' }), transform: { position: { x: 7, y: 1, z: 2 } } }
  assertEquals(chairAfter([...twice, headset]).position, { x: 7, y: 1, z: 2 })
})
