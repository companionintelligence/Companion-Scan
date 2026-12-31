/**
 * Pure model for the headset world editor (xr-world.html).
 *
 * No DOM and no three.js of its own. The page (src/viewer/xr-world.ts) owns the scene,
 * the controllers and the card's canvas; this file owns the decisions it makes with
 * them: which label a thumbstick flick lands on, how one stick push counts, where a
 * gripped or pinched marker goes, what Undo sends, what the card in the headset says
 * and offers, where it hangs, and which world a page opens. Kept apart so those rules
 * run under node --test.
 *
 * The labels are the one tag menu's (TAG_MENU, src/shared/thing-categories.ts, wave 27
 * ticket 0004): Memory's categories as groups, each with the labels filed under it.
 * A headset steps the groups with the thumbstick and opens one with the trigger, then
 * steps that group's labels (tagGroupIndexOf, stepTagGroup, cycleLabel with a group's
 * labels). The session panel (src/ar/xr-session-panel.ts) reads the same rules.
 * LABEL_CHOICES, the short list the menu is built from, lives in that module now and is
 * re-exported here for the importers that read it from this one.
 *
 * Run: npm run test:xr-world-model
 */
import type { Vec3 } from '../world/types.ts'
import type { Pose } from '../ar/provider.ts'
import type { ChatAction, Choice, ConversationPage } from '../ar/xr-conversation-types.ts'
import type { IconName } from '../ui/icons.ts'
import { PANEL_PX, panelPlacement, type PanelPlacement } from '../ar/xr-panel-layout.ts'
import { LABEL_CHOICES, OTHER_LABEL, TAG_MENU, TAG_MENU_LABELS } from '../shared/thing-categories.ts'
import { newestPlace, unassignedWorldWithNewestScan, worldSlugFrom } from './world-rules.ts'

export { LABEL_CHOICES } from '../shared/thing-categories.ts'

function modulo(n: number, m: number): number {
  return ((n % m) + m) % m
}

/**
 * The label `step` places along `labels` (LABEL_CHOICES unless given: a TAG_MENU group's labels) from `current`,
 * wrapping at both ends. A label outside the list counts as sitting just before the first choice (a forward step lands
 * on the first) or just after the last (a backward step lands on the last).
 */
export function cycleLabel(current: string, step: number, labels: readonly string[] = LABEL_CHOICES): string {
  const count = labels.length
  const found = labels.indexOf(current)
  const from = found >= 0 ? found : step < 0 ? count : -1
  return labels[modulo(from + Math.trunc(step), count)]!
}

/**
 * The TAG_MENU group a label is filed under, as an index into the menu: where a headset's menu opens for a thing that
 * already has that label. `other`, and a label the menu does not have, open on the first group.
 */
export function tagGroupIndexOf(label: string | null | undefined): number {
  if (typeof label !== 'string' || label === OTHER_LABEL) return 0
  const found = TAG_MENU.findIndex((group) => group.labels.includes(label))
  return found >= 0 ? found : 0
}

/** The TAG_MENU group `step` places from group `group`, wrapping at both ends. */
export function stepTagGroup(group: number, step: number): number {
  return modulo(Math.trunc(group) + Math.trunc(step), TAG_MENU.length)
}

/** `position` moved by `delta`, as a new object. Neither argument is changed. */
export function moveThing(position: Vec3, delta: Vec3): Vec3 {
  return { x: position.x + delta.x, y: position.y + delta.y, z: position.z + delta.z }
}

/** Past this, a stick is pushed. Between the two thresholds the last state holds. */
export const STICK_PUSH = 0.6
/** Below this, the stick has come back to rest and may push again. */
export const STICK_RELEASE = 0.3

export type StickLatch = 'neutral' | 'up' | 'down'

export interface StickStep {
  /** -1 or 1 for one label step, 0 for none. */
  step: -1 | 0 | 1
  latch: StickLatch
}

/**
 * One thumbstick reading to at most one label step. `y` is gamepad axes[3]: negative
 * is the stick pushed up (forward), positive is pushed down. A push fires once, and
 * must come back below STICK_RELEASE before it can fire again, so holding the stick
 * does not run through the whole list.
 */
export function thumbstickStep(y: number, latch: StickLatch): StickStep {
  if (y <= -STICK_PUSH) return latch === 'up' ? { step: 0, latch } : { step: 1, latch: 'up' }
  if (y >= STICK_PUSH) return latch === 'down' ? { step: 0, latch } : { step: -1, latch: 'down' }
  if (Math.abs(y) < STICK_RELEASE) return { step: 0, latch: 'neutral' }
  return { step: 0, latch }
}

// ─── Which world a page opens ────────────────────────────────────────────────

/**
 * The slug rule both editors share, kept in ./world-rules.ts and re-exported here for the importers that already read it
 * from this module.
 */
export { worldSlugFrom } from './world-rules.ts'

/** What the page reads to find the newest scan. Both answer with an empty list when the server cannot be asked. */
export interface WorldReads {
  /** `GET /project-locations`: the Places, each with how many scans it holds and when its newest was captured. */
  places(): Promise<ReadonlyArray<{ projectId: string; scanCount: number; capturedAt: string | null }>>
  /** The scans of the world `slug`. */
  scansOf(slug: string): Promise<ReadonlyArray<{ capturedAt?: string | null }>>
}

/**
 * The world the headset page opens, and the path it is read from: the rule of the desktop editor (./viewer.ts). A link
 * that names a world or a Place opens it. A bare link opens where the newest scan is, so that a scan filed under a Place
 * or under "Unassigned" is not missed by landing on `default`.
 */
export async function startWorld(search: string, reads: WorldReads): Promise<{ slug: string; path: string }> {
  const bySlug = (slug: string) => ({ slug, path: `/worlds/${encodeURIComponent(slug)}` })
  const query = new URLSearchParams(search)
  if (query.get('world') || query.get('project')) return bySlug(worldSlugFrom(search))
  const place = newestPlace(await reads.places())
  if (!place) return bySlug(worldSlugFrom(search))
  if (place !== 'proj-default') return { slug: `project-${place}`, path: `/projects/${encodeURIComponent(place)}/world` }
  const [placeScans, looseScans] = await Promise.all([reads.scansOf('project-proj-default'), reads.scansOf('default')])
  return bySlug(unassignedWorldWithNewestScan(placeScans, looseScans))
}

// ─── Pinch and trigger moves ─────────────────────────────────────────────────

/**
 * A trigger or a pinch held on the selected marker moves it once the hand has travelled this far, in metres. Less is a
 * tap: a hand shifts a little as its fingers close.
 */
export const DRAG_START_M = 0.04

export function dragStarted(anchor: Vec3, now: Vec3): boolean {
  return Math.hypot(now.x - anchor.x, now.y - anchor.y, now.z - anchor.z) >= DRAG_START_M
}

/** Where a marker that stood at `start` is once the hand has gone from `anchor` to `now`: as far as the hand went. */
export function draggedTo(start: Vec3, anchor: Vec3, now: Vec3): Vec3 {
  return moveThing(start, { x: now.x - anchor.x, y: now.y - anchor.y, z: now.z - anchor.z })
}

/** A controller has a thumbstick (gamepad axes 2 and 3); a hand, and eyes with a pinch, have none. */
export function hasThumbstick(source: { hand?: unknown; gamepad?: { axes: ArrayLike<number> } | null }): boolean {
  return !source.hand && (source.gamepad?.axes.length ?? 0) >= 4
}

// ─── Undo ────────────────────────────────────────────────────────────────────

/** The patch fields that put a thing back. */
export type UndoFields = { label: string | null } | { transform: { position: Vec3 } }

/**
 * The fields that put a thing back as it stood before a change. `before.label` is the name a person had given it
 * (resolveEdits' `tag.label`): without one, `null` clears the change's name, so the thing shows its own label again
 * rather than gaining a person's copy of it. A move has no clear, so it goes back to the position it stood at.
 */
export function undoFields(change: 'label' | 'move', before: { label?: string; position: Vec3 }): UndoFields {
  return change === 'label'
    ? { label: before.label ?? null }
    : { transform: { position: { x: before.position.x, y: before.position.y, z: before.position.z } } }
}

// ─── The card in the headset ─────────────────────────────────────────────────

/**
 * Headset browsers draw no page inside an immersive session, so the editor draws a card in the room: the scanner's panel
 * geometry (src/ar/xr-panel-layout.ts: 880 x 600 pixels on 0.44 x 0.30 m), hung to the right of where the viewer looked,
 * so it does not cover what is straight ahead. 1 pixel is half a millimetre, so the smallest button is 46 mm tall.
 */
const CARD_DISTANCE_M = 0.7
const CARD_DROP_M = 0.25
/** How far the card is turned from straight ahead about the viewer: negative is to the right. */
const CARD_TURN_RAD = (-28 * Math.PI) / 180
/** The viewer this far from the card, along the floor, has walked away from it: it is brought to them again. */
export const CARD_FOLLOW_M = 2

export function cardPlacement(viewer: Pose): PanelPlacement {
  const ahead = panelPlacement(viewer, CARD_DISTANCE_M, CARD_DROP_M)
  const dx = ahead.position.x - viewer.position.x
  const dz = ahead.position.z - viewer.position.z
  const cos = Math.cos(CARD_TURN_RAD)
  const sin = Math.sin(CARD_TURN_RAD)
  return {
    position: { x: viewer.position.x + dx * cos + dz * sin, y: ahead.position.y, z: viewer.position.z - dx * sin + dz * cos },
    yaw: ahead.yaw + CARD_TURN_RAD,
  }
}

/**
 * What the card shows: `home` with nothing selected, `ask` the questions about the Place, `things` the Place's things by name, `item` for the selected thing,
 * `rename` its list of names, `move` while a held pinch or trigger carries it from anywhere.
 */
export type EditorView = 'home' | 'ask' | 'things' | 'item' | 'rename' | 'move'

export type EditorAction = 'ask' | ChatAction | 'marks' | 'things' | 'prev' | 'next' | 'rename' | 'move' | 'undo' | 'done' | 'back' | 'exit' | `label:${string}` | `thing:${string}`

/** A thing the card lists: a press selects it. */
export interface ListedThing {
  id: string
  label: string
}

/** How many things one page of the card's list has. */
export const THINGS_PER_PAGE = 6

/** The things by name, those of one name in a steady order. */
export function thingsByName(things: readonly ListedThing[]): ListedThing[] {
  return [...things].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1))
}

/** The page of the list a wish for `page` shows: the first and the last hold. */
export function thingsPage(page: number, count: number): number {
  return Math.max(0, Math.min(Math.trunc(page), Math.ceil(count / THINGS_PER_PAGE) - 1))
}

/** What part of the list a page shows: 7 to 12 of 23. */
export function thingsRange(page: number, count: number): string {
  if (count === 0) return 'No things found here yet.'
  const from = thingsPage(page, count) * THINGS_PER_PAGE
  return `${from + 1} to ${Math.min(count, from + THINGS_PER_PAGE)} of ${count}`
}

/**
 * Where a thing is from the viewer, along the floor, for one picked from the list and out of sight: "2.3 m to your left".
 * The viewer's rotation is WebXR's, which looks along -Z.
 */
export function whereFrom(viewer: Pose, at: Vec3): string {
  const { x, y, z, w } = viewer.rotation
  const ahead = { x: -2 * (x * z + w * y), z: -(1 - 2 * (x * x + y * y)) }
  const to = { x: at.x - viewer.position.x, z: at.z - viewer.position.z }
  const away = Math.hypot(to.x, to.z)
  if (away < 0.5) return 'right next to you'
  // Clockwise from straight ahead, seen from above.
  const turn = Math.atan2(ahead.x * to.z - ahead.z * to.x, ahead.x * to.x + ahead.z * to.z)
  const quarter = Math.PI / 4
  const side = Math.abs(turn) <= quarter ? 'in front of you' : Math.abs(turn) >= 3 * quarter ? 'behind you' : turn > 0 ? 'to your right' : 'to your left'
  return `${away.toFixed(1)} m ${side}`
}

export interface EditorCardState {
  view: EditorView
  /** The world's name. */
  place: string
  things: number
  /** Omitted for marker-only Places where hiding the markers would leave an empty view. */
  marksVisible?: boolean
  /** The things by name (thingsByName), and the page of them the list is on. */
  list: readonly ListedThing[]
  page: number
  /** A line kept from loading (scans without geometry), or ''. */
  loadNote: string
  /** The selected thing's label, or null when nothing is selected. */
  label: string | null
  /** Whether the selected thing can be moved here. */
  canMove: boolean
  /** The tag menu group its menu is on, and whether the thumbstick is stepping the groups rather than the labels. */
  group: string | null
  choosingGroup: boolean
  /** What Ask shows, in the `ask` view (../ar/xr-conversation.ts). */
  conversation?: ConversationPage
  /** The latest message: saved, saving, or why not. */
  status: string
  tone: 'info' | 'error'
  canUndo: boolean
  /** A controller with a thumbstick is connected, so its shortcuts are named. */
  thumbstick: boolean
}

export interface EditorButton {
  action: EditorAction
  text: string
  icon: IconName | null
  /** The rectangle in canvas pixels, from the top left. */
  x: number
  y: number
  w: number
  h: number
  enabled: boolean
  /** The label the selected thing has now. */
  current: boolean
}

/** The names the card offers: every label of the one tag menu, and its catch-all. */
export const CARD_LABELS: readonly string[] = [...TAG_MENU_LABELS, OTHER_LABEL]

const CARD_MARGIN = 40
const CARD_GAP = 16
const CARD_BUTTON_H = 104
const LABEL_COLUMNS = 4
const THING_COLUMNS = 2
const LABEL_BUTTON_H = 92
const LABEL_GAP = 14

type ButtonSpec = { action: EditorAction; text: string; icon?: IconName; enabled?: boolean; current?: boolean }

/** A row of buttons across the card at `y`, each as wide as the row allows. */
function buttonRow(y: number, h: number, specs: readonly ButtonSpec[], columns = specs.length): EditorButton[] {
  const w = (PANEL_PX.width - CARD_MARGIN * 2 - CARD_GAP * (columns - 1)) / columns
  return specs.map((spec, k) => ({
    action: spec.action,
    text: spec.text,
    icon: spec.icon ?? null,
    x: CARD_MARGIN + k * (w + CARD_GAP),
    y,
    w,
    h,
    enabled: spec.enabled ?? true,
    current: spec.current ?? false,
  }))
}

/** Ask, and Back from it: at the top right, where the scanner's card has them. */
function cornerButton(spec: ButtonSpec): EditorButton {
  return { ...buttonRow(14, LABEL_BUTTON_H, [spec])[0]!, x: 664, w: 176 }
}

/** The card's buttons for a state: at least 92 pixels (46 mm) tall, at the bottom of the card. */
export function editorButtons(state: EditorCardState): EditorButton[] {
  const bottom = PANEL_PX.height - CARD_MARGIN - CARD_BUTTON_H
  const undo: ButtonSpec = { action: 'undo', text: 'Undo', icon: 'undo', enabled: state.canUndo }
  const done: ButtonSpec = { action: 'done', text: 'Done', icon: 'check' }
  const back: ButtonSpec = { action: 'back', text: 'Back' }
  if (state.view === 'home') {
    const inspection: ButtonSpec[] = state.marksVisible === undefined ? [] : [
      { action: 'marks', text: state.marksVisible ? 'Hide marks' : 'Show marks' },
    ]
    return [cornerButton({ action: 'ask', text: 'Ask', icon: 'help' }), ...buttonRow(bottom, CARD_BUTTON_H, [
      ...inspection,
      { action: 'things', text: 'Things', icon: 'list', enabled: state.things > 0 }, undo, { action: 'exit', text: 'Exit VR', icon: 'headset' },
    ])]
  }
  if (state.view === 'ask') {
    const { choices, tools } = state.conversation ?? { choices: [], tools: [] }
    const row = (y: number, of: readonly Choice[]) => buttonRow(y, CARD_BUTTON_H, of.map(({ action, label }) => ({ action, text: label })))
    return [
      cornerButton(back),
      // One row sits at the foot of the card, where the other pages have theirs.
      ...row(tools.length ? bottom - CARD_GAP - CARD_BUTTON_H : bottom, choices),
      ...row(bottom, tools),
    ]
  }
  if (state.view === 'move') return buttonRow(bottom, CARD_BUTTON_H, [back, undo, done])
  if (state.view === 'item') {
    return [
      ...buttonRow(bottom - CARD_GAP - CARD_BUTTON_H, CARD_BUTTON_H, [
        { action: 'rename', text: 'Rename', icon: 'pencil' },
        { action: 'move', text: 'Move', icon: 'move', enabled: state.canMove },
      ]),
      ...buttonRow(bottom, CARD_BUTTON_H, [undo, done]),
    ]
  }
  const last = PANEL_PX.height - 32 - LABEL_BUTTON_H
  if (state.view === 'things') {
    const page = thingsPage(state.page, state.list.length)
    const shown = state.list.slice(page * THINGS_PER_PAGE, (page + 1) * THINGS_PER_PAGE)
    const rows = THINGS_PER_PAGE / THING_COLUMNS
    const top = last - 18 - rows * LABEL_BUTTON_H - (rows - 1) * LABEL_GAP
    return [
      ...Array.from({ length: rows }, (_, r) => buttonRow(
        top + r * (LABEL_BUTTON_H + LABEL_GAP),
        LABEL_BUTTON_H,
        shown.slice(r * THING_COLUMNS, (r + 1) * THING_COLUMNS).map((thing): ButtonSpec => ({ action: `thing:${thing.id}`, text: thing.label })),
        THING_COLUMNS,
      )).flat(),
      ...buttonRow(last, LABEL_BUTTON_H, [
        back,
        { action: 'prev', text: 'Previous', enabled: page > 0 },
        { action: 'next', text: 'Next', enabled: (page + 1) * THINGS_PER_PAGE < state.list.length },
      ]),
    ]
  }
  // rename: the labels in rows above Back and Undo.
  const rows = Math.ceil(CARD_LABELS.length / LABEL_COLUMNS)
  const top = last - 18 - rows * LABEL_BUTTON_H - (rows - 1) * LABEL_GAP
  const labels = Array.from({ length: rows }, (_, r) => buttonRow(
    top + r * (LABEL_BUTTON_H + LABEL_GAP),
    LABEL_BUTTON_H,
    CARD_LABELS.slice(r * LABEL_COLUMNS, (r + 1) * LABEL_COLUMNS)
      .map((label): ButtonSpec => ({ action: `label:${label}`, text: label, current: label === state.label })),
    LABEL_COLUMNS,
  )).flat()
  return [...labels, ...buttonRow(last, LABEL_BUTTON_H, [back, undo])]
}

/** The first button under a canvas point, each grown by `slop` pixels on every side, or null. */
export function editorButtonAt(px: number, py: number, buttons: readonly EditorButton[], slop = 0): EditorButton | null {
  return buttons.find((b) => px >= b.x - slop && px <= b.x + b.w + slop && py >= b.y - slop && py <= b.y + b.h + slop) ?? null
}

/** The words above the buttons: what is selected, and what to do next. The status line is the state's own. */
export function editorText(state: EditorCardState): { icon: IconName; title: string; hints: string[] } {
  const label = state.label ?? ''
  if (state.view === 'ask') return { icon: 'help', title: 'Ask Companion', hints: state.conversation?.lines ?? [] }
  if (state.view === 'things') return { icon: 'list', title: 'Things', hints: [] }
  if (state.view === 'rename') return { icon: 'pencil', title: `Rename ${label}`, hints: [] }
  if (state.view === 'move') {
    return { icon: 'move', title: `Move ${label}`, hints: [] }
  }
  if (state.view === 'item') {
    return {
      icon: 'tag',
      title: label,
      hints: [
        ...(state.group && state.choosingGroup ? [`Choosing a group: ${state.group}`] : []),
        ...(state.canMove ? [] : ['To move it, use the editor.']),
        ...(state.thumbstick ? [state.canMove ? 'Controller: thumbstick renames, grip moves.' : 'Controller: thumbstick renames.'] : []),
      ],
    }
  }
  const selectHint = state.things > 0
    ? 'Point at a thing, then pinch or pull the trigger.'
    : 'No things found here yet.'
  return {
    icon: 'target',
    title: state.place,
    hints: [
      state.marksVisible === false
        ? 'Grid and markers hidden. Choose Show marks to edit.'
        : selectHint,
      ...(state.loadNote ? [state.loadNote] : []),
      'Pinch at empty space to bring this card to you.',
    ],
  }
}
