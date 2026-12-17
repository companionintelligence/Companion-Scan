/**
 * The editor's Undo for object edits (TAM-14, src/viewer/object-undo.ts): which saves it keeps, what the button says,
 * what it asks the revert route and what it does with the answer. viewer.ts hands the request the same environment as
 * the placement undo (src/viewer/patch-revert.ts), so these tests give it ordinary replies. What the server stores for
 * an undo is in tests/unit/node/object_revert.test.ts, and the route in tests/unit/server/tag_crud_routes.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/object_undo.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QUEUED_OFFLINE_HEADER } from '../../../src/shared/offline-queue.ts'
import {
  MAX_UNDO_ENTRIES,
  ObjectUndoStack,
  requestObjectRevert,
  THING_UNDO_NOTE,
  undoActionOf,
  undoLeavesStack,
} from '../../../src/viewer/object-undo.ts'
import { OFFLINE_UNDO_SENTENCE, type RevertEnvironment } from '../../../src/viewer/patch-revert.ts'
import { plainServerError } from '../../../src/viewer/transform-tools.ts'
import type { EditPatch, WorldProject } from '../../../src/world/types.ts'

let counter = 0
const patch = (over: Partial<EditPatch>): EditPatch => ({
  patchId: `patch-${++counter}`,
  worldId: 'world-a',
  scanId: 'scan-a',
  targetId: 'scan-a:sofa-1:lod',
  scope: 'object',
  createdAt: '2026-12-04T10:00:00.000Z',
  ...over,
})

test('the button names what the edit did, in one word, and an edit of several kinds is an edit', () => {
  assert.equal(undoActionOf(patch({ visible: false })), 'delete')
  assert.equal(undoActionOf(patch({ visible: true })), 'show')
  assert.equal(undoActionOf(patch({ label: 'Couch' })), 'rename')
  assert.equal(undoActionOf(patch({ label: null })), 'rename')
  assert.equal(undoActionOf(patch({ notes: 'by the window' })), 'notes')
  assert.equal(undoActionOf(patch({ category: 'seating' })), 'category')
  assert.equal(undoActionOf(patch({ description: 'A sofa.' })), 'description')
  assert.equal(undoActionOf(patch({ facts: { brand: 'Acme' }, fields: { serial: null } })), 'details')
  assert.equal(undoActionOf(patch({ transform: { position: { x: 1, y: 0, z: 0 } } })), 'move')
  assert.equal(undoActionOf(patch({ label: 'Plant', create: { kind: 'object', origin: 'user' }, transform: { position: { x: 1, y: 0, z: 0 } } })), 'add')
  assert.equal(undoActionOf(patch({ label: 'Couch', notes: 'n' })), 'edit')
  // A text sent as '' keeps the current value: the edit was a rename only.
  assert.equal(undoActionOf(patch({ label: 'Couch', notes: '' })), 'rename')
})

test('only this editor\'s own object saves are kept, once each, and Undo takes the newest', () => {
  const stack = new ObjectUndoStack()
  const rename = patch({ label: 'Couch' })
  const hide = patch({ visible: false })
  assert.notEqual(stack.record(rename), null)
  assert.notEqual(stack.record(hide), null)
  // The server's copy of the same save, seen again (a retried save, a second answer), is not kept twice.
  assert.equal(stack.record({ ...hide }), null)
  // A scan placement has its own Undo; an undo is not itself undone; a save without an id cannot be named.
  assert.equal(stack.record(patch({ scope: 'scan', targetId: 'scan-a' })), null)
  assert.equal(stack.record(patch({ label: null, revertsPatchId: rename.patchId })), null)
  assert.equal(stack.record(patch({ patchId: '' })), null)
  assert.equal(stack.record(null), null)
  assert.equal(stack.size, 2)
  assert.deepEqual(stack.newest(), { patchId: hide.patchId, targetId: hide.targetId, scanId: 'scan-a', action: 'delete', moved: false, undoable: true })
  stack.remove(hide.patchId)
  assert.equal(stack.newest()?.patchId, rename.patchId)
  stack.clear()
  assert.equal(stack.newest(), null)
})

test('a change to a Thing stays on top as one Undo cannot take back, so no older edit is offered as the last one', () => {
  const stack = new ObjectUndoStack()
  const renameP = patch({ targetId: 'scan-a:lamp-1:lod', label: 'Reading lamp' })
  stack.record(renameP)
  // The Edit panel saves an object a Thing claims as the Thing's patch, made on that object.
  const thingRename = patch({ scope: 'thing', targetId: 'thing-1', originTargetId: 'scan-a:sofa-1:lod', label: 'Couch' })
  assert.deepEqual(stack.record(thingRename), {
    patchId: thingRename.patchId, targetId: 'scan-a:sofa-1:lod', scanId: 'scan-a', action: 'rename', moved: false, undoable: false,
  })
  assert.equal(stack.newest()?.patchId, thingRename.patchId, 'the lamp\'s rename is not offered behind it')
  assert.match(THING_UNDO_NOTE, /cannot take it back/)
  // A later object edit can be undone as usual; once it is, the Thing's change is the newest again.
  const hide = patch({ visible: false })
  assert.equal(stack.record(hide)?.undoable, true)
  stack.remove(hide.patchId)
  assert.equal(stack.newest()?.undoable, false)
  // A Thing moved on the map is a Thing's change too, and no object move to send back.
  assert.equal(stack.record(patch({ scope: 'thing', scanId: undefined, targetId: 'thing-2', transform: { position: { x: 1, y: 0, z: 0 } } }))?.moved, false)
})

test('a move is marked, so its undo sends where the object sat in its scan; an added object\'s place is not a move', () => {
  const stack = new ObjectUndoStack()
  assert.equal(stack.record(patch({ transform: { position: { x: 1, y: 0, z: 0 } } }))?.moved, true)
  assert.equal(stack.record(patch({ label: 'Plant', create: { kind: 'object', origin: 'user' }, transform: { position: { x: 1, y: 0, z: 0 } } }))?.moved, false)
})

test('the stack keeps the newest MAX_UNDO_ENTRIES edits', () => {
  const stack = new ObjectUndoStack()
  stack.record(patch({ label: 'first' }))
  const rest = Array.from({ length: MAX_UNDO_ENTRIES }, (_, i) => patch({ label: `edit ${i}` }))
  for (const edit of rest) stack.record(edit)
  assert.equal(stack.size, MAX_UNDO_ENTRIES)
  const order: string[] = []
  for (let entry = stack.newest(); entry; entry = stack.newest()) {
    order.push(entry.patchId)
    stack.remove(entry.patchId)
  }
  // Newest first, and the oldest is the one that went.
  assert.deepEqual(order, rest.map((edit) => edit.patchId).reverse())
})

const world = { worldId: 'world-a', scans: [], editPatches: [] } as unknown as WorldProject

function environment(reply: Response, over: Partial<RevertEnvironment> = {}): { env: RevertEnvironment; asked: string[]; taken: WorldProject[] } {
  const asked: string[] = []
  const taken: WorldProject[] = []
  const env: RevertEnvironment = {
    post: async (body) => {
      asked.push(body)
      // A fresh copy for each request: a reply's body can be read once.
      return reply.clone()
    },
    refused: async (response) => Object.assign(new Error(`${response.status} ${await response.text()}`), { status: response.status }),
    stillCurrent: () => true,
    take: (answered) => {
      taken.push(answered)
    },
    ...over,
  }
  return { env, asked, taken }
}

const json = (body: unknown, init: ResponseInit = {}): Response => new Response(JSON.stringify(body), { status: 200, ...init })

test('it asks for the edit by its id, with the object\'s place in its scan for a move, and keeps the world that comes back', async () => {
  const { env, asked, taken } = environment(json({ ok: true, world }))
  const transform = { position: { x: 0, y: 0, z: 0 }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }
  await requestObjectRevert(env, { patchId: 'patch-7' }, transform)
  await requestObjectRevert(env, { patchId: 'patch-8' })
  assert.deepEqual(asked.map((body) => JSON.parse(body)), [{ patchId: 'patch-7', transform }, { patchId: 'patch-8' }])
  assert.deepEqual(taken, [world, world])
})

test('a refused undo carries the server\'s sentence and leaves the stack when asking again would be refused again', async () => {
  const sentence = 'This object was changed again after that edit. Undo the later change first.'
  const { env, taken } = environment(json({ error: sentence }, { status: 409 }))
  let caught: unknown = null
  await requestObjectRevert(env, { patchId: 'patch-7' }).catch((error: unknown) => { caught = error })
  assert.equal(plainServerError(caught, 'fallback'), sentence)
  assert.equal(undoLeavesStack(caught), true)
  assert.deepEqual(taken, [])
  assert.equal(undoLeavesStack(Object.assign(new Error('404'), { status: 404 })), true)
  // A server error or a dropped connection keeps the edit for another try.
  assert.equal(undoLeavesStack(Object.assign(new Error('500'), { status: 500 })), false)
  assert.equal(undoLeavesStack(new TypeError('Failed to fetch')), false)
})

test('an undo the service worker queued offline is not shown as made: the person is told it runs when they are back', async () => {
  const { env, taken } = environment(json({ queued: true }, { status: 202, headers: { [QUEUED_OFFLINE_HEADER]: '1' } }))
  let caught: unknown = null
  await requestObjectRevert(env, { patchId: 'patch-7' }).catch((error: unknown) => { caught = error })
  assert.equal(plainServerError(caught, 'fallback'), OFFLINE_UNDO_SENTENCE)
  assert.equal(undoLeavesStack(caught), true)
  assert.deepEqual(taken, [])
})

test('an answer that arrives after the person switched Place is dropped', async () => {
  const { env, taken } = environment(json({ ok: true, world }), { stillCurrent: () => false })
  await requestObjectRevert(env, { patchId: 'patch-7' })
  assert.deepEqual(taken, [])
})

test('the Thing move saved with a moved object\'s is part of that move, so Undo still takes it back', () => {
  const stack = new ObjectUndoStack()
  const at = { position: { x: 1, y: 0, z: 0 }, scanPosition: { x: 1, y: 0, z: 0 } }
  const move = patch({ targetId: 'scan-a:chair-1:lod', transform: at })
  stack.record(move)
  const thingMove = patch({ scope: 'thing', targetId: 'thing-1', originTargetId: 'scan-a:chair-1:lod', transform: at })
  assert.equal(stack.record(thingMove)?.patchId, move.patchId)
  assert.equal(stack.size, 1)
  assert.deepEqual([stack.newest()?.undoable, stack.newest()?.thingMoved], [true, true])
  // A Thing renamed after it is a Thing's change of its own, and so is a move of another object's Thing.
  assert.equal(stack.record(patch({ scope: 'thing', targetId: 'thing-1', originTargetId: 'scan-a:chair-1:lod', label: 'Stool' }))?.undoable, false)
  stack.clear()
  stack.record(move)
  assert.equal(stack.record(patch({ scope: 'thing', targetId: 'thing-2', originTargetId: 'scan-a:sofa-1:lod', transform: at }))?.undoable, false)
})

test('a toast never undoes an earlier save or a newer edit, even after switching Places', () => {
  const stack = new ObjectUndoStack()
  const edit = patch({ visible: false })
  const entry = stack.record(edit)!
  const calls: string[] = []
  const undo = () => { calls.push('undo') }
  const stale = () => { calls.push('stale') }
  assert.equal(stack.forToast(entry, entry.targetId, entry.scanId, 'delete', undo, stale), null)
  assert.equal(stack.forToast(null, entry.targetId, entry.scanId, 'move', undo, stale), null)
  assert.equal(stack.forToast(null, 'different', entry.scanId, 'delete', undo, stale), null)
  const action = stack.forToast(null, entry.targetId, entry.scanId, 'delete', undo, stale)!
  action()
  stack.record(patch({ visible: true }))
  action()
  stack.clear()
  stack.record(edit)
  action()
  assert.deepEqual(calls, ['undo', 'stale', 'stale'])
})
