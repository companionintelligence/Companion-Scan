/**
 * Revisions of a world's patch log and the check that keeps one editor from writing over an edit it never saw (TAM-7,
 * src/world/patch-revision.ts). The routes that use it are in tests/unit/server/tag_crud_routes.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/patch_revision.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  baseRevisionOf,
  changedFields,
  conflictingFields,
  currentPatchRevision,
  expectedVersionOf,
  newerConflicts,
  nextPatchRevision,
  nextUpdatedAt,
  stampPatchRevision,
} from '../../../src/world/patch-revision.ts'
import type { EditPatch } from '../../../src/world/types.ts'

const patch = (over: Partial<EditPatch>): EditPatch => ({
  patchId: `patch-${Math.random().toString(36).slice(2)}`,
  worldId: 'world-a',
  scanId: 'scan-a',
  targetId: 'scan-a:sofa:lod',
  scope: 'object',
  createdAt: '2026-12-04T10:00:00.000Z',
  ...over,
})

test('a world no revised patch was stored in is at revision 0, and its first patch is stored at 1', () => {
  const world = { editPatches: [patch({}), patch({})] }
  assert.equal(currentPatchRevision(world), 0)
  const first = patch({ label: 'Couch' })
  assert.equal(stampPatchRevision(world, first), 1)
  assert.equal(first.revision, 1)
})

test('the revision only grows: past the highest the world gave, also once the patches that held it are gone', () => {
  const world: { patchRevision?: number; editPatches: EditPatch[] } = { editPatches: [] }
  const a = patch({ label: 'A' })
  stampPatchRevision(world, a)
  world.editPatches.push(a)
  const b = patch({ label: 'B' })
  stampPatchRevision(world, b)
  world.editPatches.push(b)
  assert.equal(world.patchRevision, 2)
  // A scan's patches go with it when the scan is deleted.
  world.editPatches = []
  assert.equal(nextPatchRevision(world), 3)
  // A world file an older build wrote with revised patches but no patchRevision.
  assert.equal(nextPatchRevision({ editPatches: [patch({ revision: 7 }), patch({ revision: 4 })] }), 8)
})

test('what a patch changes is named field by field, a fact and an own field by key', () => {
  // A text sent as '' keeps the current value (applyPatch in src/shared/thing_tags.ts): it changes nothing.
  assert.deepEqual(
    [...changedFields(patch({ label: null, notes: '', facts: { brand: 'Acme', massG: null }, fields: { Serial: null }, visible: false }))].sort(),
    ['facts.brand', 'facts.massG', 'fields.serial', 'label', 'visible'],
  )
  assert.deepEqual([...changedFields(patch({ transform: { position: { x: 1, y: 0, z: 0 } } }))], ['transform'])
  assert.deepEqual([...changedFields(patch({}))], [])
})

test('a patch stored after the revision the writer saw conflicts only when it changed the same field of the same object', () => {
  const stored = [
    patch({ label: 'Old', revision: 1 }),
    patch({ label: 'Couch', revision: 2 }),
    patch({ notes: 'by the window', revision: 3 }),
    patch({ targetId: 'scan-a:lamp:lod', label: 'Lamp', revision: 4 }),
    patch({ targetId: 'scan-a:sofa:lod', scope: 'thing', label: 'Thing', revision: 5 }),
    // A patch an older build stored, with no revision, is older than any revision.
    patch({ label: 'Legacy' }),
  ]
  const rename = { targetId: 'scan-a:sofa:lod', scope: 'object' as const, label: 'Sofa' }
  assert.deepEqual(newerConflicts(stored, rename, 1).map((p) => p.label), ['Couch'])
  assert.deepEqual(newerConflicts(stored, rename, 2), [])
  // Someone renamed the sofa while this editor moved it: no conflict, both stand.
  assert.deepEqual(newerConflicts(stored, { targetId: 'scan-a:sofa:lod', scope: 'object', transform: { position: { x: 0, y: 0, z: 1 } } }, 0), [])
  // An edit that changes nothing conflicts with nothing.
  assert.deepEqual(newerConflicts(stored, { targetId: 'scan-a:sofa:lod', scope: 'object' }, 0), [])
})

test('the fields a refused write would have written over are the ones both it and a newer patch change, by name', () => {
  const incoming = { targetId: 'scan-a:sofa:lod', scope: 'object' as const, label: 'Sofa', notes: 'by the window', facts: { brand: 'Ikea' } }
  const newer = [patch({ label: 'Couch', revision: 2 }), patch({ facts: { brand: null, massG: 1200 }, revision: 3 }), patch({ visible: false, revision: 4 })]
  assert.deepEqual(conflictingFields(incoming, newer), ['facts.brand', 'label'])
  assert.deepEqual(conflictingFields(incoming, []), [])
  assert.deepEqual(conflictingFields({ ...incoming, label: '' }, [patch({ label: 'Couch' })]), [], 'a \'\' keeps the label: no change of it')
})

test('the revision a write saw comes from the body or If-Match, and one that is not a whole number is refused', () => {
  assert.equal(baseRevisionOf({ baseRevision: 4 }, null), 4)
  assert.equal(baseRevisionOf({}, '"12"'), 12)
  assert.equal(baseRevisionOf({}, 'W/"12"'), 12)
  assert.equal(baseRevisionOf({}, '12'), 12)
  // The body wins over the header: it is what the editor's save sent.
  assert.equal(baseRevisionOf({ baseRevision: 3 }, '"9"'), 3)
  assert.equal(baseRevisionOf({}, null), undefined)
  assert.equal(baseRevisionOf({}, '  '), undefined)
  assert.equal(baseRevisionOf({ baseRevision: -1 }, null), null)
  assert.equal(baseRevisionOf({ baseRevision: 1.5 }, null), null)
  assert.equal(baseRevisionOf({ baseRevision: '4' }, null), null)
  assert.equal(baseRevisionOf({}, '"abc"'), null)
  assert.equal(expectedVersionOf(undefined, '"1733300000000"'), 1733300000000)
})

test('a Place write stamps now, and always a later updatedAt than the one it replaces: it is the version the next writer names', () => {
  assert.equal(nextUpdatedAt(1_000, 5_000), 5_000)
  // Two writes in one millisecond, or a clock that went back: still later, so a writer holding the first is refused.
  assert.equal(nextUpdatedAt(5_000, 5_000), 5_001)
  assert.equal(nextUpdatedAt(9_000, 5_000), 9_001)
  // A record with no usable updatedAt takes the time.
  for (const previous of [undefined, null, 'yesterday', Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(nextUpdatedAt(previous, 5_000), 5_000)
})
