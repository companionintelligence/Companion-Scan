/**
 * A thing's page takes what its scan's checks found on it (objectDoubts), the same findings the scan page counts as
 * "things to check", so a thing opened from that pill says what to check.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped. They run here with the rest of the editor stood in for (as tests/unit/node/editor_first_view.test.ts does).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { objectKey, resolveEdits, type ResolvedEdits } from '../../../src/shared/thing_tags.ts'
import type { EditPatch, Thing, ThingObservation } from '../../../src/world/types.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.indexOf(`\nfunction ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const guessed = { code: 'object-position-guessed', severity: 'warning', evidence: {}, suggestion: 'Its place was guessed. Move it to where it stands, or scan that spot again.' }
const unlinked = { code: 'object-not-linked', severity: 'info', evidence: {}, suggestion: 'It is not linked across scans yet. Run Understand to link it.' }

/** The thing page's part of the editor, with what it reads stood in for. `calls` says what it did. */
function editor(canEditNow = true) {
  const calls = { worked: 0, redrawn: 0, timers: [] as Array<() => void>, page: 'thing' }
  const made = new Function('guessed', 'unlinked', 'calls', 'canEditNow', `
    const items = [{ id: 'sofa', scanId: 'kitchen', source: 'detection' }, { id: 'lamp', scanId: 'kitchen', source: 'detection' }]
    const inventoryItems = (scanId) => items.filter((item) => item.scanId === scanId)
    const itemTargetId = (item) => item.id
    const stableObjectId = (node) => node.id
    const canEdit = () => canEditNow
    // The checks file a Thing seen in the hall and the kitchen under the kitchen.
    const filed = [{ key: 'kitchen:sofa', scanId: 'kitchen' }, { key: 'kitchen:lamp', scanId: 'kitchen' }, { key: 'kitchen:thing-tv', scanId: 'kitchen' }]
    const found = { 'kitchen:sofa': [guessed, unlinked], 'kitchen:lamp': [], 'kitchen:thing-tv': [guessed] }
    let healthObjectList = null
    let drawnHealthObjects = null
    let healthRefreshTimer = null
    let healthRefreshedAt = -Infinity
    const HEALTH_REDRAW_MS = 250
    const performance = { now: () => 0 }
    const setTimeout = (run) => calls.timers.push(run)
    const scanHealthPanel = { refresh() {} }
    const pickedPage = () => calls.page
    const schedulePicked = () => { calls.redrawn += 1 }
    // Kept until something changes them, as the editor's own are.
    const healthObjects = () => healthObjectList ??= (calls.worked += 1, { objects: filed })
    const objectDoubts = (scanId, health) => health.objects.filter((one) => one.scanId === scanId).map((one) => ({ key: one.key, findings: found[one.key] }))
    ${viewerFunction('scheduleScanHealth')}
    ${viewerFunction('thingDoubts')}
    return { thingDoubts, scheduleScanHealth }`)(guessed, unlinked, calls, canEditNow) as {
    thingDoubts(scan: unknown, node: unknown, row: unknown): typeof guessed[]
    scheduleScanHealth(): void
  }
  return { ...made, calls }
}

const { thingDoubts } = editor()

test('a thing picked in 3D or from the list gets its own warnings but not the ones only for information', () => {
  const scan = { scanId: 'kitchen' }
  assert.deepEqual(thingDoubts(scan, { id: 'sofa' }, null), [guessed])
  assert.deepEqual(thingDoubts(scan, null, { item: { id: 'sofa', scanId: 'kitchen' } }), [guessed])
  assert.deepEqual(thingDoubts(scan, { id: 'lamp' }, null), [])
  assert.deepEqual(thingDoubts(null, { id: 'sofa' }, null), [])
  assert.deepEqual(thingDoubts(scan, { id: 'chair' }, null), [], 'one not in the list has none')
})

test('a Thing whose row or node is in another of its scans gets what the checks found under the scan they file it in', () => {
  assert.deepEqual(thingDoubts({ scanId: 'hall' }, { id: 'hall-tv' }, { item: { id: 'thing-tv', scanId: 'hall' } }), [guessed])
})

test('the thing page passes them on', () => {
  assert.match(viewerFunction('thingPage'), /doubts: thingDoubts\(scan, node, row\)/)
})

test('someone who can only look gets none and costs nothing to work out', () => {
  const { thingDoubts: looking, calls } = editor(false)
  assert.deepEqual(looking({ scanId: 'kitchen' }, { id: 'sofa' }, null), [])
  assert.equal(calls.worked, 0)
})

test('a thing page drawn on every frame of a loading Place works the checks out once each time the checklists are redrawn', () => {
  const { thingDoubts: page, scheduleScanHealth, calls } = editor()
  const scan = { scanId: 'kitchen' }
  assert.deepEqual(page(scan, { id: 'sofa' }, null), [guessed])
  // Each frame something changed the checks and the page was drawn again.
  for (let frame = 0; frame < 5; frame++) {
    scheduleScanHealth()
    assert.deepEqual(page(scan, { id: 'sofa' }, null), [guessed])
  }
  assert.deepEqual([calls.worked, calls.timers.length, calls.redrawn], [1, 1, 0])
  calls.timers.shift()!()
  assert.equal(calls.redrawn, 1, 'the checklists\' redraw draws the thing page again')
  page(scan, { id: 'sofa' }, null)
  assert.equal(calls.worked, 2, 'which reads them as they are now')
  calls.page = 'scan'
  scheduleScanHealth()
  calls.timers.shift()!()
  assert.equal(calls.redrawn, 1, 'another page is left alone')
})

const movedByHand = new Function('objectKey', `${viewerFunction('movedByHand')}return movedByHand`)(objectKey) as (item: unknown, edits: ResolvedEdits) => boolean

test('a person moved a thing once the object or its Thing has a place they put it in that still stands', () => {
  const scans = [{ scanId: 'kitchen', filename: 'kitchen.glb' }]
  const put = { x: 1.2, y: 0, z: -0.4 }
  // As saveSelectedTransform saves a move.
  const move = { patchId: 'p1', worldId: 'w', scope: 'object', scanId: 'kitchen', targetId: 'kitchen:chair_1', transform: { position: put, scanPosition: put } } as EditPatch
  const chair = { source: 'detection', id: 'kitchen:chair_1', scanId: 'kitchen' }
  assert.equal(movedByHand(chair, resolveEdits({ editPatches: [] }, scans)), false)
  assert.equal(movedByHand(chair, resolveEdits({ editPatches: [{ ...move, transform: undefined, label: 'stool' }] }, scans)), false, 'a new name is no move')
  // A turn or a resize where it stands is saved with its matrix and no place in the scan (movedTo found none).
  const turned = { ...move, transform: { matrix: [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1], position: { x: 0, y: 0, z: 0 } } } as EditPatch
  assert.equal(movedByHand(chair, resolveEdits({ editPatches: [turned] }, scans)), false, 'a turn where it stands is no move')
  assert.equal(movedByHand(chair, resolveEdits({ editPatches: [move] }, scans)), true)
  const undo = { ...move, patchId: 'p2', revertsPatchId: 'p1' } as EditPatch
  assert.equal(movedByHand(chair, resolveEdits({ editPatches: [move, undo] }, scans)), false, 'one taken back stands where the capture put it again')

  const tv = { source: 'thing', id: 'thing-tv', scanId: 'kitchen' }
  const things = [{ thingId: 'thing-tv' }] as Thing[]
  const thingObservations = [{ thingId: 'thing-tv', scanId: 'kitchen', targetId: 'kitchen:tv_1', observedAt: null }] as ThingObservation[]
  const placed = { patchId: 'p3', worldId: 'w', scope: 'thing', scanId: 'kitchen', targetId: 'thing-tv', originTargetId: 'kitchen:tv_1', transform: { position: put, scanPosition: put } } as EditPatch
  assert.equal(movedByHand(tv, resolveEdits({ things, thingObservations }, scans)), false)
  assert.equal(movedByHand(tv, resolveEdits({ things, thingObservations, editPatches: [placed] }, scans)), true)
})

test('the checks read who moved what and the thing page has Move for a guessed place', () => {
  assert.match(viewerFunction('healthObjects'), /const edits = resolvedEdits\(\)\n  const items = inventoryItems\(null, edits\)/)
  assert.match(viewerFunction('healthObjects'), /healthObject\(\{ \.\.\.item, moved: movedByHand\(item, edits\) \}/)
  assert.match(viewerFunction('thingPage'), /move: node \? startMove : null/)
})
