/**
 * Headset world editor: the pure model (src/viewer/xr-world-model.ts) and the thing-edit reader it
 * relies on (src/shared/thing_tags.ts). No DOM, no WebGL. The page's scene and controllers are
 * covered end to end by tests/mock-xr-world.spec.ts.
 *
 * Run: npm run test:xr-world-model
 */
import type { ConversationPage } from '../../../src/ar/xr-conversation-types.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  CARD_LABELS,
  DRAG_START_M,
  LABEL_CHOICES,
  STICK_PUSH,
  STICK_RELEASE,
  cardPlacement,
  cycleLabel,
  dragStarted,
  draggedTo,
  editorButtonAt,
  editorButtons,
  editorText,
  thingsByName,
  thingsRange,
  whereFrom,
  hasThumbstick,
  moveThing,
  startWorld,
  stepTagGroup,
  tagGroupIndexOf,
  thumbstickStep,
  undoFields,
  worldSlugFrom,
  type EditorCardState,
  type EditorView,
  type StickLatch,
  type WorldReads,
} from '../../../src/viewer/xr-world-model.ts'
import { PANEL_PX } from '../../../src/ar/xr-panel-layout.ts'
import { NO_CATEGORY_GROUP, TAG_MENU, TAG_MENU_LABELS } from '../../../src/shared/thing-categories.ts'
import { resolveEdits } from '../../../src/shared/thing_tags.ts'
import type { EditPatch, Thing } from '../../../src/world/types.ts'

const ROOT = resolve(import.meta.dirname, '../../..')

// ── labels ───────────────────────────────────────────────────────────────────

test('the label list is the fixed headset set, in order, ending with the fallback', () => {
  assert.deepEqual(LABEL_CHOICES, [
    'chair', 'table', 'sofa', 'bed', 'lamp', 'tv', 'shelf', 'desk', 'plant', 'door', 'window', 'other',
  ])
})

test('every choice but the fallback is a semantic tag the desktop editor already uses', () => {
  const source = readFileSync(resolve(ROOT, 'src/viewer/editor.ts'), 'utf8')
  const block = /export const SEMANTIC_TAGS = \[([\s\S]*?)\] as const/.exec(source)
  assert.ok(block, 'SEMANTIC_TAGS not found in src/viewer/editor.ts')
  const tags = new Set([...block[1].matchAll(/'([^']+)'/g)].map(match => match[1]))
  for (const label of LABEL_CHOICES.filter(label => label !== 'other')) {
    assert.ok(tags.has(label), `${label} is not in SEMANTIC_TAGS (src/viewer/editor.ts)`)
  }
})

test('cycleLabel steps forward and back, and wraps at both ends', () => {
  assert.equal(cycleLabel('chair', 1), 'table')
  assert.equal(cycleLabel('table', -1), 'chair')
  assert.equal(cycleLabel('other', 1), 'chair')
  assert.equal(cycleLabel('chair', -1), 'other')
})

test('cycleLabel takes multi-step jumps, modulo the list length', () => {
  assert.equal(cycleLabel('chair', LABEL_CHOICES.length), 'chair')
  assert.equal(cycleLabel('chair', 2), 'sofa')
  assert.equal(cycleLabel('chair', -13), 'other')
})

test('a label outside the list starts before the first choice, or after the last', () => {
  assert.equal(cycleLabel('armchair', 1), 'chair')
  assert.equal(cycleLabel('armchair', -1), 'other')
})

test('cycleLabel always lands on a choice', () => {
  const starts = [...LABEL_CHOICES, 'armchair', '']
  for (const start of starts) {
    for (let step = -13; step <= 13; step++) {
      assert.ok(LABEL_CHOICES.includes(cycleLabel(start, step)), `${start} ${step}`)
    }
  }
})

// ── the tag menu, on a headset (wave 27, ticket 0004) ─────────────────────────

test('a headset\'s menu opens on the group a label is filed under; other and an unknown label open on the first', () => {
  assert.equal(TAG_MENU[tagGroupIndexOf('sofa')]!.name, 'Furniture')
  assert.equal(TAG_MENU[tagGroupIndexOf('tv')]!.name, 'Electronics')
  assert.equal(TAG_MENU[tagGroupIndexOf('lamp')]!.name, NO_CATEGORY_GROUP)
  assert.equal(tagGroupIndexOf('other'), 0)
  assert.equal(tagGroupIndexOf('armchair'), 0)
  assert.equal(tagGroupIndexOf(null), 0)
})

test('stepTagGroup steps the menu\'s groups and wraps at both ends', () => {
  assert.equal(stepTagGroup(0, 1), 1)
  assert.equal(stepTagGroup(0, -1), TAG_MENU.length - 1)
  assert.equal(stepTagGroup(TAG_MENU.length - 1, 1), 0)
  assert.equal(stepTagGroup(3, TAG_MENU.length), 3)
})

test('cycleLabel steps an open group\'s labels, and a label from another group starts at its ends', () => {
  const furniture = TAG_MENU[0]!.labels
  assert.equal(cycleLabel('chair', 1, furniture), 'table')
  assert.equal(cycleLabel('chair', -1, furniture), 'other')
  const electronics = TAG_MENU[tagGroupIndexOf('tv')]!.labels
  assert.equal(cycleLabel('chair', 1, electronics), 'tv', 'a forward step into another group lands on its first label')
  assert.equal(cycleLabel('chair', -1, electronics), 'other', 'a backward one on its last')
  assert.equal(cycleLabel('tv', 1, electronics), 'other')
})

// ── moves ────────────────────────────────────────────────────────────────────

test('moveThing returns the moved position and leaves its inputs alone', () => {
  const position = { x: 1, y: 1.2, z: -2 }
  const delta = { x: 0.25, y: 0, z: -0.5 }
  const moved = moveThing(position, delta)
  assert.deepEqual(moved, { x: 1.25, y: 1.2, z: -2.5 })
  assert.notEqual(moved, position)
  assert.deepEqual(position, { x: 1, y: 1.2, z: -2 })
  assert.deepEqual(delta, { x: 0.25, y: 0, z: -0.5 })
})

// ── thumbstick ───────────────────────────────────────────────────────────────

test('a push up fires one forward step and does not repeat while held', () => {
  let latch: StickLatch = 'neutral'
  const fired: number[] = []
  for (const y of [0, -0.9, -0.95, -1, -0.9, 0]) {
    const result = thumbstickStep(y, latch)
    latch = result.latch
    fired.push(result.step)
  }
  assert.deepEqual(fired, [0, 1, 0, 0, 0, 0])
})

test('a push down fires one backward step', () => {
  assert.deepEqual(thumbstickStep(0.8, 'neutral'), { step: -1, latch: 'down' })
})

test('the stick must come back to rest before it can fire again', () => {
  let result = thumbstickStep(-0.8, 'neutral')
  assert.equal(result.step, 1)
  result = thumbstickStep(-0.45, result.latch)
  assert.deepEqual(result, { step: 0, latch: 'up' })
  result = thumbstickStep(-0.8, result.latch)
  assert.equal(result.step, 0)
  result = thumbstickStep(0.1, result.latch)
  assert.deepEqual(result, { step: 0, latch: 'neutral' })
  assert.equal(thumbstickStep(-0.8, result.latch).step, 1)
})

test('a push from up straight down fires the other way', () => {
  assert.deepEqual(thumbstickStep(0.8, 'up'), { step: -1, latch: 'down' })
})

test('the dead zone and the push and release thresholds', () => {
  assert.deepEqual(thumbstickStep(0.2, 'neutral'), { step: 0, latch: 'neutral' })
  assert.deepEqual(thumbstickStep(STICK_PUSH, 'neutral'), { step: -1, latch: 'down' })
  assert.deepEqual(thumbstickStep(-STICK_PUSH, 'neutral'), { step: 1, latch: 'up' })
  assert.deepEqual(thumbstickStep(STICK_RELEASE - 0.01, 'down'), { step: 0, latch: 'neutral' })
  assert.deepEqual(thumbstickStep(STICK_RELEASE + 0.1, 'down'), { step: 0, latch: 'down' })
})

// ── which world a page opens ─────────────────────────────────────────────────

test('the world slug follows the desktop viewer: ?world=, then the Place, then default', () => {
  assert.equal(worldSlugFrom(''), 'default')
  assert.equal(worldSlugFrom('?world='), 'default')
  assert.equal(worldSlugFrom('?world=office-2'), 'office-2')
  assert.equal(worldSlugFrom('?project=proj-7'), 'project-proj-7')
  assert.equal(worldSlugFrom('?project='), 'default')
  assert.equal(worldSlugFrom('?project=proj-7&world=custom'), 'custom')
})

// ── thing edits read back from the patch log ─────────────────────────────────

const chair: Thing = {
  thingId: 'thing-chair',
  worldId: 'world-a',
  canonicalLabel: 'chair',
  representativeTargetId: 'scan-a/chair',
  position: { x: 0, y: 1.2, z: -1.5 },
  firstSeenScanId: 'scan-a',
  lastSeenScanId: 'scan-a',
  observationIds: [],
  createdAt: '',
  updatedAt: '',
  origin: 'matcher',
}

function patch(input: Partial<EditPatch>): EditPatch {
  return {
    patchId: input.patchId ?? 'patch-a',
    worldId: 'world-a',
    targetId: input.targetId ?? 'thing-chair',
    scope: input.scope ?? 'thing',
    createdAt: input.createdAt ?? '',
    ...input,
  }
}

const chairEdit = (patches: EditPatch[]) => resolveEdits({ things: [chair], editPatches: patches }, []).things.get('thing-chair')!

test('thing edits keep the latest label and the latest position', () => {
  const edit = chairEdit([
    patch({ patchId: 'one', label: 'table' }),
    patch({ patchId: 'two', transform: { position: { x: 1, y: 1.2, z: -1.5 } } }),
    patch({ patchId: 'three', label: 'sofa' }),
  ])
  assert.deepEqual([edit.tag.label, edit.position], ['sofa', { x: 1, y: 1.2, z: -1.5 }])
})

test('thing edits skip other scopes and things the world does not hold', () => {
  const edit = chairEdit([
    patch({ scope: 'object', label: 'desk' }),
    patch({ targetId: 'thing-ghost', label: 'desk' }),
    patch({ category: 'my_armchair' }),
  ])
  assert.deepEqual([edit.tag, edit.position, edit.moved], [{ category: 'my_armchair' }, undefined, false])
})

test('a resolved position is a copy, not the patch’s own object', () => {
  const position = { x: 1, y: 2, z: 3 }
  const edit = chairEdit([patch({ transform: { position } })])
  position.x = 99
  assert.equal(edit.position?.x, 1)
})

// ── a bare link opens where the newest scan is, as the desktop editor does ───

function reads(places: Awaited<ReturnType<WorldReads['places']>>, scans: Record<string, Array<{ capturedAt: string }>> = {}) {
  const asked: string[] = []
  const from: WorldReads = {
    places: async () => { asked.push('places'); return places },
    scansOf: async (slug) => { asked.push(slug); return scans[slug] ?? [] },
  }
  return { asked, from }
}

const place = (projectId: string, scanCount: number, capturedAt: string | null) => ({ projectId, scanCount, capturedAt })

test('a link that names a world or a Place opens it without looking for the newest scan', async () => {
  const { asked, from } = reads([place('proj-new', 1, '2026-11-01T00:00:00Z')])
  assert.deepEqual(await startWorld('?world=office-2&token=t', from), { slug: 'office-2', path: '/worlds/office-2' })
  assert.deepEqual(await startWorld('?project=p 1', from), { slug: 'project-p 1', path: '/worlds/project-p%201' })
  assert.deepEqual(asked, [])
})

test('a bare link opens the Place with the newest scan, and default when no Place has one', async () => {
  const newest = reads([place('proj-old', 4, '2026-10-01T00:00:00Z'), place('proj-new', 1, '2026-11-01T00:00:00Z'), place('proj-none', 0, null)])
  assert.deepEqual(await startWorld('', newest.from), { slug: 'project-proj-new', path: '/projects/proj-new/world' })
  assert.deepEqual(await startWorld('?mock=webxr', reads([]).from), { slug: 'default', path: '/worlds/default' })
})

test('newest in Unassigned: whichever of its two worlds holds the newer scan', async () => {
  const places = [place('proj-default', 2, '2026-11-02T00:00:00Z')]
  const loose = reads(places, { 'project-proj-default': [{ capturedAt: '2026-11-01T00:00:00Z' }], default: [{ capturedAt: '2026-11-02T00:00:00Z' }] })
  assert.deepEqual(await startWorld('', loose.from), { slug: 'default', path: '/worlds/default' })
  assert.deepEqual(loose.asked, ['places', 'project-proj-default', 'default'])
  const filed = reads(places, { 'project-proj-default': [{ capturedAt: '2026-11-02T00:00:00Z' }] })
  assert.deepEqual(await startWorld('', filed.from), { slug: 'project-proj-default', path: '/worlds/project-proj-default' })
})

// ── pinch and trigger ────────────────────────────────────────────────────────

test('a held pinch is a tap until the hand has gone DRAG_START_M, then the marker goes as far as the hand', () => {
  const anchor = { x: 0, y: 1, z: -0.5 }
  assert.equal(dragStarted(anchor, { x: DRAG_START_M - 0.001, y: 1, z: -0.5 }), false)
  assert.equal(dragStarted(anchor, { x: DRAG_START_M, y: 1, z: -0.5 }), true)
  assert.equal(dragStarted(anchor, { x: 0.025, y: 1.025, z: -0.475 }), true, 'along the straight line, not one axis')
  assert.deepEqual(draggedTo({ x: 1, y: 1.2, z: -2 }, anchor, { x: 0.25, y: 1.5, z: -0.5 }), { x: 1.25, y: 1.7, z: -2 })
})

test('only a controller has a thumbstick: a hand, and eyes with a pinch, do not', () => {
  assert.equal(hasThumbstick({ gamepad: { axes: [0, 0, 0, 0] } }), true)
  assert.equal(hasThumbstick({ hand: {}, gamepad: { axes: [0, 0, 0, 0] } }), false)
  assert.equal(hasThumbstick({ gamepad: { axes: [] } }), false)
  assert.equal(hasThumbstick({}), false)
})

// ── undo ─────────────────────────────────────────────────────────────────────

test('undo of a first rename clears the name, and of a later one restores it', () => {
  assert.deepEqual(undoFields('label', { position: chair.position }), { label: null })
  assert.deepEqual(undoFields('label', { label: 'sofa', position: chair.position }), { label: 'sofa' })
  const renamed = [patch({ patchId: 'one', label: 'sofa' })]
  const undone = chairEdit([...renamed, patch({ patchId: 'two', ...undoFields('label', { position: chair.position }) })])
  assert.equal(undone.tag.label, undefined, 'nobody has named it, as before the change')
})

test('undo of a move goes back to where the thing stood, as a copy', () => {
  const position = { x: 0, y: 1.2, z: -1.5 }
  const fields = undoFields('move', { position })
  position.x = 9
  assert.deepEqual(fields, { transform: { position: { x: 0, y: 1.2, z: -1.5 } } })
  const moved = patch({ patchId: 'one', transform: { position: { x: 2, y: 1.2, z: -1.5 } } })
  assert.deepEqual(chairEdit([moved, patch({ patchId: 'two', ...fields })]).position, { x: 0, y: 1.2, z: -1.5 })
})

// ── the card in the headset ──────────────────────────────────────────────────

const LIST = thingsByName([
  { id: 't-table', label: 'table' }, { id: 't-chair-2', label: 'chair' }, { id: 't-bed', label: 'Bed' }, { id: 't-lamp', label: 'lamp' },
  { id: 't-chair-1', label: 'chair' }, { id: 't-sofa', label: 'sofa' }, { id: 't-desk', label: 'Desk' }, { id: 't-shelf', label: 'Shelf' },
])
const card = (over: Partial<EditorCardState> = {}): EditorCardState => ({
  view: 'home', place: 'Kitchen', things: 2, loadNote: '', label: null, canMove: true, group: null, choosingGroup: false,
  status: '', tone: 'info', canUndo: false, thumbstick: false, list: [], page: 0, ...over,
})

test('the card hangs to the right of where the viewer looks, below the eyes, facing them', () => {
  // Facing -Z, then turned a quarter turn to the left, facing -X.
  for (const [rotation, forward, right] of [
    [{ x: 0, y: 0, z: 0, w: 1 }, { x: 0, z: -1 }, { x: 1, z: 0 }],
    [{ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, { x: -1, z: 0 }, { x: 0, z: -1 }],
  ] as const) {
    const viewer = { position: { x: 1, y: 1.6, z: 2 }, rotation }
    const { position, yaw } = cardPlacement(viewer)
    const to = { x: position.x - 1, z: position.z - 2 }
    assert.ok(to.x * forward.x + to.z * forward.z > 0.5, 'in front')
    assert.ok(to.x * right.x + to.z * right.z > 0.25, 'to the right')
    assert.ok(Math.abs(Math.hypot(to.x, to.z) - 0.7) < 1e-9 && position.y < 1.6)
    // The card's face (+Z turned by yaw) points back at the viewer.
    assert.ok(-to.x * Math.sin(yaw) - to.z * Math.cos(yaw) > 0.69)
  }
})

test('only a Place with geometry offers to hide or restore its marks', () => {
  const button = (state: EditorCardState) => editorButtons(state).find(b => b.action === 'marks')
  assert.equal(button(card()), undefined)
  assert.equal(button(card({ marksVisible: true }))?.text, 'Hide marks')
  const hidden = card({ marksVisible: false })
  assert.equal(button(hidden)?.text, 'Show marks')
  assert.match(editorText(hidden).hints[0], /Show marks/)
})

test('every button of every view is large, on the card, and apart from the others', () => {
  const conversation: ConversationPage = {
    title: '', lines: [], revision: 0,
    choices: (['chat-overview', 'chat-things', 'chat-scan-next', 'chat-next'] as const).map((action) => ({ action, label: action })),
    tools: (['chat-mic', 'chat-clear'] as const).map((action) => ({ action, label: action })),
  }
  for (const view of ['home', 'ask', 'things', 'item', 'rename', 'move'] as EditorView[]) {
    const buttons = editorButtons(card({ view, conversation, marksVisible: true, label: ['home', 'ask', 'things'].includes(view) ? null : 'chair', list: LIST }))
    for (const [k, a] of buttons.entries()) {
      // 1 px is half a millimetre: 92 px is 46 mm, seen from 0.7 m as more than 48 CSS px at arm's length.
      assert.ok(a.w >= 92 && a.h >= 92, `${view} ${a.action} is ${a.w} x ${a.h}`)
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= PANEL_PX.width && a.y + a.h <= PANEL_PX.height, `${view} ${a.action} is off the card`)
      for (const b of buttons.slice(k + 1)) {
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${view}: ${a.action} over ${b.action}`)
      }
    }
  }
})

test('the views offer their actions; Undo only when there is something to take back', () => {
  const actions = (over: Partial<EditorCardState>) => editorButtons(card(over)).map((button) => button.action)
  assert.deepEqual(actions({}), ['ask', 'things', 'undo', 'exit'])
  assert.deepEqual(actions({ view: 'ask', conversation: { title: '', lines: [], choices: [{ action: 'chat-overview', label: 'Overview' }], tools: [], revision: 0 } }), ['back', 'chat-overview'])
  assert.deepEqual(actions({ view: 'item', label: 'chair' }), ['rename', 'move', 'undo', 'done'])
  assert.equal(editorButtons(card({ view: 'item', label: 'chair', canMove: false })).find((button) => button.action === 'move')!.enabled, false)
  assert.deepEqual(actions({ view: 'move', label: 'chair' }), ['back', 'undo', 'done'])
  assert.deepEqual(actions({ view: 'rename', label: 'chair' }), [...CARD_LABELS.map((label) => `label:${label}`), 'back', 'undo'])
  assert.deepEqual(CARD_LABELS, [...TAG_MENU_LABELS, 'other'])
  assert.deepEqual(editorButtons(card({ view: 'rename', label: 'sofa' })).filter((button) => button.current).map((button) => button.text), ['sofa'])
  assert.equal(editorButtons(card()).find((button) => button.action === 'undo')!.enabled, false)
  assert.equal(editorButtons(card({ canUndo: true })).find((button) => button.action === 'undo')!.enabled, true)
})

test('a point finds its button, or with slop the one it is near', () => {
  const buttons = editorButtons(card())
  const exit = buttons.at(-1)!
  assert.equal(editorButtonAt(exit.x + 1, exit.y + 1, buttons)?.action, 'exit')
  assert.equal(editorButtonAt(exit.x + 1, exit.y - 20, buttons), null)
  // Let go after a press: the page asks only whether the ray is still near the button pressed.
  assert.equal(editorButtonAt(exit.x + 1, exit.y - 20, [exit], 48)?.action, 'exit')
  assert.equal(editorButtonAt(1, 1, buttons, 48), null)
})

test('the list has the things by name, a page at a time, and a press names the one it is on', () => {
  const page = (at: number) => editorButtons(card({ view: 'things', list: LIST, page: at, things: LIST.length }))
  assert.deepEqual(page(0).map((button) => button.text), ['Bed', 'chair', 'chair', 'Desk', 'lamp', 'Shelf', 'Back', 'Previous', 'Next'])
  assert.deepEqual(page(0).slice(-2).map((button) => button.enabled), [false, true])
  assert.deepEqual(page(1).map((button) => button.action), ['thing:t-sofa', 'thing:t-table', 'back', 'prev', 'next'])
  assert.deepEqual(page(1).slice(-2).map((button) => button.enabled), [true, false])
  assert.deepEqual([thingsRange(0, 8), thingsRange(1, 8), thingsRange(9, 8), thingsRange(0, 0)], ['1 to 6 of 8', '7 to 8 of 8', '7 to 8 of 8', 'No things found here yet.'])
  assert.equal(editorButtons(card({ things: 0 })).find((button) => button.action === 'things')!.enabled, false, 'nothing to list')
})

test('a thing picked from the list is said to be where it is from the viewer', () => {
  const at = { x: 1, y: 1.6, z: 2 }
  const north = { position: at, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  assert.equal(whereFrom(north, { x: 1, y: 0, z: 0 }), '2.0 m in front of you')
  assert.equal(whereFrom(north, { x: 3, y: 0, z: 2 }), '2.0 m to your right')
  assert.equal(whereFrom(north, { x: -1, y: 0, z: 2 }), '2.0 m to your left')
  assert.equal(whereFrom(north, { x: 1, y: 0, z: 5 }), '3.0 m behind you')
  assert.equal(whereFrom(north, { x: 1.2, y: 0, z: 2.1 }), 'right next to you')
  // Turned a quarter turn to the left, what was on the left is ahead.
  const west = { position: at, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } }
  assert.equal(whereFrom(west, { x: -1, y: 0, z: 2 }), '2.0 m in front of you')
})

test('the card says what is selected and what to do next', () => {
  const home = editorText(card({ loadNote: '1 scan has no 3D model yet.' }))
  assert.equal(home.title, 'Kitchen')
  assert.match(home.hints.join(' '), /Point at a thing.*1 scan has no 3D model/)
  assert.match(editorText(card({ things: 0 })).hints[0]!, /No things found here yet/)
  const item = editorText(card({ view: 'item', label: 'sofa', group: 'Furniture' }))
  assert.deepEqual([item.title, item.hints], ['sofa', []], 'the card names the thing and leaves the rest to its buttons')
  assert.doesNotMatch(item.hints.join(' '), /thumbstick/, 'no controller, no stick to name')
  assert.match(editorText(card({ view: 'item', label: 'sofa', group: 'Furniture', choosingGroup: true, thumbstick: true })).hints.join(' '), /Choosing a group.*thumbstick/)
  assert.equal(editorText(card({ view: 'rename', label: 'sofa' })).title, 'Rename sofa')
  assert.equal(editorText(card({ view: 'move', label: 'sofa' })).title, 'Move sofa')
})
