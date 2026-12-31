/**
 * The in-session panel's geometry and content (wave 19, 0002), with no DOM and no Three.js, so it is tested in Node.
 *
 * The panel is a flat card fixed in the room in front of where the session began: world-locked, so it stays put while
 * the wearer aims. A squeeze or a sustained turn away brings it back. It shows the scanner's own status and buttons that
 * press the scanner's own controls (./xr-session-panel.ts). Its canvas is PANEL_PX pixels and its card PANEL_SIZE_M
 * metres; a button is a rectangle in canvas pixels, and a ray finds one through the card's (u, v).
 *
 * With a scene (the room the headset knows, ./xr-scene.ts) or an Export button on the page, a second, lower row of
 * buttons goes above the scan controls: Set up room, Export and Add a thing, as far as each applies, and the card counts the
 * room's planes, meshes and objects and says whether the camera is recording. Add a thing puts the card in `tag` mode,
 * on the one tag menu (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket 0004): first a grid of the things that
 * have a name, as the headset editor's Rename shows them, with More for the menu's groups, a page at a time. A press
 * picks one. Then a trigger or a pinch aimed at the room (not at the card) places it, filed under its group, as often as
 * it is pressed. Change goes back to the grid.
 */
import type { Pose } from './provider.ts'
import type { ChatAction, ConversationPage } from './xr-conversation-types.ts'
import { rotateVector } from './xr-camera-model.ts'
import { MIN_SYNC_DISTANCE_M } from '../shared/room-sync.ts'
import { LABEL_CHOICES, OTHER_LABEL, TAG_MENU } from '../shared/thing-categories.ts'
import { thingTitle, WALK_COPY } from '../ui/fp/walk-copy.ts'

/** The card's size in metres: readable at arm's length without filling the view. */
export const PANEL_SIZE_M = { width: 0.44, height: 0.3 } as const
/** The canvas it is drawn on, in pixels, in the card's proportions. */
export const PANEL_PX = { width: 880, height: 600 } as const
/** Where the card goes: this far in front of the viewer, and this far below the eyes. */
export const PANEL_DISTANCE_M = 0.75
export const PANEL_DROP_M = 0.245

export type PanelAction =
  | 'more'
  | 'ask'
  | 'chat' | ChatAction
  | 'find-0' | 'find-1' | 'find-2' | 'find-3'
  | 'things'
  | 'things-prev'
  | 'things-next'
  | 'back'
  | 'finish-scan'
  | 'guide'
  | 'dismiss-guide'
  | 'toggle-scan'
  | 'capture'
  | 'consent-allow'
  | 'consent-decline'
  | 'room-setup'
  | 'export'
  | 'add-tag'
  | 'tag-sync'
  | 'tag-prev'
  | 'tag-next'
  | 'tag-more'
  | `pick-${number}`
  | 'tag-back'
  | 'tag-done'

export interface PanelButton {
  action: PanelAction
  label: string
  /** Exact local tag behind the caption. Never part of the logged action. */
  find?: string
  revision?: number
  /** The rectangle in canvas pixels, from the top left. */
  x: number
  y: number
  w: number
  h: number
  /** False when a press would do nothing (the page's own control is disabled), so the button is drawn dim. */
  enabled?: boolean
}

/** The companion camera stream, for the card's REC line. */
export type PanelCameraState = 'live' | 'stalled' | 'off' | 'no-images' | 'xr-access' | 'timeout'

/** The room the session knows, as the card counts it. */
export interface PanelScene {
  planes: number
  meshes: number
  volumes: number
  /** `offered` while Set up room can be pressed, `started` once it was, `none` where the runtime has none. */
  roomSetup: 'offered' | 'started' | 'none'
}

/**
 * Tag mode: which grid is up while a thing is being chosen, the label a press places (null until one is) and its menu
 * group, and what the pointer ray is on now (its tag, or null when it is on nothing).
 */
export interface PanelTag {
  /** Set while a sync point is being placed: its first spot, then its direction. */
  sync?: 'origin' | 'heading'
  floorAim?: { ready: boolean; distanceCm: number }
  /** The things that have a name, or the menu's groups for one that has none. */
  grid: 'things' | 'groups'
  /** The page of the groups, from 0. */
  page: number
  group: string
  label: string | null
  aim: string | null
}

/** Values from the same mounted walk HUD that runs on the phone. */
export interface PanelWalk {
  page: 'walk' | 'things' | 'more' | 'ask' | 'chat'
  canChat?: boolean
  conversation?: ConversationPage
  guide?: 'available' | 'active' | 'skippable' | 'done' | 'tip'
  timer: string
  sending: string
  coach: string
  hint: string
  context: string
  blocked: boolean
  ready: boolean
  /** The room walk's photo angles so far, while photos are sent. */
  views?: { done: number; total: number }
  things: number
  labels: string[]
  labelCounts?: number[]
  pageIndex: number
  pageCount: number
}

/** What the panel shows, read from the scanner's page by ./xr-session-panel.ts. */
export interface PanelState {
  /** `consent` while the scanner's "Send camera frames?" question is open; `tag` while a tag is being placed; `scan` otherwise. */
  mode: 'scan' | 'consent' | 'tag'
  walk?: PanelWalk
  /** Whether keyframes are being sent. */
  streaming: boolean
  /** Keyframes sent in this session, as the scanner counts them. */
  sent: number
  /** Whether a capture is in flight (its button is disabled). */
  captureBusy: boolean
  /** The scanner's own status line, as its HUD shows it. */
  status: string
  /** The same direction prompt shown on the page while tracking the room. */
  sweepHint?: string
  /** Current tracking frame only. Distinct from a sweep of the camera. */
  roomPlanes?: string
  /** The page was opened with `?debug=`: More adds what a tester reads, the room's counts and `pose`. */
  debug?: boolean
  /** What a keyframe's pose is (./xr-camera-model.ts describeCameraModel). */
  pose: string
  /** The consent question's paragraphs, in `consent` mode. */
  consent: string[]
  /** The consent question's two answers, as the scanner words them. */
  consentAllow: string
  consentDecline: string
  /** The room, when the session has a scene. Absent: no room line, no Set up room and no Add a thing. */
  scene?: PanelScene
  /** The current tracking frame has a measured floor. */
  syncStatus?: 'ready' | 'set'
  /** The camera stream. Absent: no camera line. */
  camera?: PanelCameraState
  /** The page's Export button (`#panel-export-glb-btn`): absent when the page has none. */
  exportButton?: { ready: boolean; busy: boolean }
  /** In `tag` mode. */
  tag?: PanelTag
  /** A line the panel adds for a few seconds after an action of its own (room setup asked for, a tag placed). */
  note?: string
}

const MARGIN = 40
const BUTTON_H = 120
/** The buttons are shorter when there are two rows, so the lines above keep their room. */
const ROW_BUTTON_H = 100
const ROW_GAP = 16

/** The things the first grid offers, in the order the headset editor's Rename has them. */
export const NAMED_THINGS: readonly string[] = LABEL_CHOICES.filter((label) => label !== OTHER_LABEL)
export const GROUPS_PER_PAGE = 8
export const GROUP_PAGES = Math.ceil(TAG_MENU.length / GROUPS_PER_PAGE)

/** What is being placed, in words: the thing's name, or its group's when it has none. */
export function pickName(label: string, group: number): string {
  return label === OTHER_LABEL ? TAG_MENU[group]!.category ?? 'Something else' : thingTitle(label)
}

/** Keys in `columns` equal columns from `y` down, a partly filled row keeping their width. */
function grid(y: number, h: number, gap: number, columns: number, keys: Array<Pick<PanelButton, 'action' | 'label'>>): PanelButton[] {
  const across = 16
  const w = (PANEL_PX.width - 2 * MARGIN - (columns - 1) * across) / columns
  return keys.map((key, i) => ({
    ...key, x: MARGIN + (i % columns) * (w + across), y: y + Math.floor(i / columns) * (h + gap), w, h,
  }))
}

/** A row of buttons across the card at `y`, each as wide as the row allows. */
function row(y: number, h: number, buttons: Array<Pick<PanelButton, 'action' | 'label' | 'enabled' | 'find'>>): PanelButton[] {
  if (!buttons.length) return []
  const w = (PANEL_PX.width - MARGIN * (buttons.length + 1)) / buttons.length
  return buttons.map((b, k) => ({ ...b, x: MARGIN + k * (w + MARGIN), y, w, h }))
}

function syncButton(state: PanelState): Array<Pick<PanelButton, 'action' | 'label' | 'enabled'>> {
  if (!state.syncStatus) return []
  const ready = state.syncStatus === 'ready'
  return [{ action: 'tag-sync', label: ready ? 'Sync point' : 'Sync set', enabled: ready }]
}

/** The scene and export buttons the scan mode offers above its own controls, as far as each applies. */
function extraButtons(state: PanelState): Array<Pick<PanelButton, 'action' | 'label' | 'enabled'>> {
  const extras: Array<Pick<PanelButton, 'action' | 'label' | 'enabled'>> = []
  if (state.scene?.roomSetup === 'offered') extras.push({ action: 'room-setup', label: 'Set up room' })
  if (state.exportButton) {
    extras.push({
      action: 'export',
      label: state.exportButton.busy ? 'Exporting…' : 'Export',
      enabled: state.exportButton.ready && !state.exportButton.busy,
    })
  }
  if (state.scene) extras.push({ action: 'add-tag', label: WALK_COPY.addThing })
  // In More, as on the phone: lining up two walks is not part of an ordinary one.
  extras.push(...syncButton(state))
  return extras
}

/** The buttons for a state, laid out along the bottom of the card. */
export function panelButtons(state: PanelState): PanelButton[] {
  const y = PANEL_PX.height - MARGIN - BUTTON_H
  if (state.mode === 'consent') {
    return row(y, BUTTON_H, [
      { action: 'consent-allow', label: state.consentAllow },
      { action: 'consent-decline', label: state.consentDecline },
    ])
  }
  const finish = { action: 'finish-scan', label: 'Finish & exit' } as const
  const bottom = PANEL_PX.height - MARGIN - ROW_BUTTON_H
  const top = bottom - ROW_GAP - ROW_BUTTON_H
  if (state.mode === 'tag') {
    if (state.tag?.sync === 'origin' || state.tag?.sync === 'heading') {
      return row(bottom, ROW_BUTTON_H, [{ action: 'tag-back', label: 'Cancel sync' }, finish])
    }
    if (state.tag && state.tag.label !== null) {
      return row(bottom, ROW_BUTTON_H, [{ action: 'tag-back', label: 'Change' }, { action: 'tag-done', label: 'Done' }, finish])
    }
    if (state.tag?.grid === 'groups') {
      const from = state.tag.page * GROUPS_PER_PAGE
      return [
        { action: 'tag-back', label: 'Back', x: 664, y: 24, w: 176, h: 76 },
        ...grid(116, 74, 10, 2, TAG_MENU.slice(from, from + GROUPS_PER_PAGE)
          .map((_, i) => ({ action: `pick-${from + i}` as const, label: pickName(OTHER_LABEL, from + i) }))),
        ...row(bottom, ROW_BUTTON_H, [
          { action: 'tag-prev', label: 'Previous', enabled: state.tag.page > 0 },
          { action: 'tag-next', label: 'Next', enabled: state.tag.page + 1 < GROUP_PAGES },
          finish,
        ]),
      ]
    }
    return [
      ...grid(116, 96, 14, 4, [
        ...NAMED_THINGS.map((label, i) => ({ action: `pick-${i}` as const, label: thingTitle(label) })),
        { action: 'tag-more', label: 'More' },
      ]),
      ...row(bottom, ROW_BUTTON_H, [{ action: 'tag-done', label: 'Done' }, finish]),
    ]
  }
  // When the scanner has mounted the camera HUD, give the wearer the same control
  // hierarchy. Keep the smaller standalone panel for hosts without that HUD.
  const walk = state.walk
  const nav: PanelButton[] = walk ? [{
    action: walk.page === 'walk' ? 'more' : 'back',
    label: walk.page === 'walk' ? 'More' : 'Back',
    x: 664, y: 24, w: 176, h: 76,
  }] : []
  if (walk?.page === 'chat' && walk.conversation) {
    const { choices, tools, revision } = walk.conversation
    return [...nav, ...row(top, ROW_BUTTON_H, choices), ...row(bottom, ROW_BUTTON_H, [...tools, finish])]
      .map(button => ({ ...button, revision }))
  }
  if (walk?.guide && (walk.page === 'ask' || walk.page === 'things')) {
    const actions = ['find-0', 'find-1', 'find-2', 'find-3'] as const
    const tags = walk.labels.slice(0, walk.page === 'ask' ? 2 : 4).map((find, i) => {
      const count = walk.labelCounts?.[i] ?? 1
      return { action: actions[i]!, find, label: find + (count > 1 ? ' × ' + count : '') }
    })
    if (walk.page === 'ask') nav.push(...row(185, 86, tags))
    else tags.forEach((tag, i) => {
      nav.push({ ...tag, x: 40 + (i % 2) * 410, y: 136 + Math.floor(i / 2) * 100, w: 390, h: 86 })
    })
  }
  if (walk?.page === 'ask') {
    const choices: Array<Pick<PanelButton, 'action' | 'label'>> = []
    if (walk.labels.length) choices.push({ action: 'things', label: 'All things' })
    else if (state.scene) choices.push({ action: 'add-tag', label: WALK_COPY.addThing })
    if (walk.guide === 'available') choices.push({ action: 'guide', label: 'Guide rescan' })
    else if (walk.guide) choices.push({ action: 'dismiss-guide', label: 'End guide' })
    return [...nav, ...row(top, ROW_BUTTON_H, choices), ...row(bottom, ROW_BUTTON_H, walk.canChat
      ? [{ action: 'chat', label: 'Ask a question' }, finish] : [finish])]
  }
  if (walk && walk.page !== 'more') {
    const things = walk.page === 'things'
    if (walk.guide && !things) {
      nav.push({
        ...(walk.guide === 'available' ? { action: 'ask' as const, label: 'Ask' }
          : { action: 'dismiss-guide' as const, label: 'End guide' }),
        x: 472, y: 24, w: 176, h: 76,
      })
      if (walk.canChat && walk.guide !== 'available') {
        nav.push({ action: 'ask', label: 'Ask', x: 664, y: 350, w: 176, h: 76 })
      }
    }
    const pageButtons: Array<Pick<PanelButton, 'action' | 'label' | 'enabled'>> = []
    if (things && walk.pageCount > 1) {
      pageButtons.push({ action: 'things-prev', label: 'Previous', enabled: walk.pageIndex > 0 },
        { action: 'things-next', label: 'Next', enabled: walk.pageIndex + 1 < walk.pageCount })
    }
    if (things && state.scene) pageButtons.push({ action: 'add-tag', label: WALK_COPY.addThing })
    return [
      ...nav,
      ...row(top, ROW_BUTTON_H, pageButtons),
      ...row(bottom, ROW_BUTTON_H, [
        things ? { action: 'more', label: 'More' } : { action: 'things', label: `Things   ${walk.things}` },
        ...(!things && (walk.guide === 'done' || walk.guide === 'skippable' || walk.guide === 'tip')
          ? [{ action: 'guide' as const, label: walk.guide === 'skippable' ? 'Skip' : 'Next' }] : []),
        finish,
      ]),
    ]
  }
  if ((state.camera === 'no-images' || state.camera === 'timeout') && !state.streaming) {
    const available = extraButtons(state).filter(button => button.enabled !== false)
    return available.length
      ? [...nav, ...row(top, ROW_BUTTON_H, available), ...row(bottom, ROW_BUTTON_H, [finish])]
      : [...nav, ...row(y, BUTTON_H, [finish])]
  }
  const scan: Array<Pick<PanelButton, 'action' | 'label' | 'enabled'>> = [
    { action: 'toggle-scan', label: state.streaming ? 'Stop photos' : 'Start photos' },
    ...(state.camera === 'timeout' ? [] : [{ action: 'capture' as const, label: state.captureBusy ? 'Capturing…' : 'Capture' }]),
    finish,
  ]
  const extras = extraButtons(state)
  if (extras.length === 0) return [...nav, ...row(y, BUTTON_H, scan)]
  return [...nav, ...row(top, ROW_BUTTON_H, extras), ...row(bottom, ROW_BUTTON_H, scan)]
}

/** The button under a canvas point, or null. */
export function buttonAt(px: number, py: number, buttons: readonly PanelButton[]): PanelButton | null {
  return buttons.find((b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) ?? null
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** The camera line: the REC light the person is owed while frames can be taken. */
export function cameraLine(camera: PanelCameraState): string {
  if (camera === 'xr-access') return 'XR camera access granted'
  if (camera === 'live') return 'Camera on'
  if (camera === 'timeout') return 'Camera timed out. Restart to retry.'
  if (camera === 'stalled') return 'Camera: stalled, restart the scan'
  return 'Camera: off, so nothing can be captured'
}

/** The room line: what the runtime knows of the room. */
export function sceneLine(scene: PanelScene): string {
  const counts = `${plural(scene.planes, 'plane', 'planes')}, ${plural(scene.meshes, 'mesh', 'meshes')}, ${plural(scene.volumes, 'object', 'objects')}`
  return `Room: ${counts}${scene.roomSetup === 'started' ? ' (room setup started)' : ''}`
}

/** The room as the walk's pages say it, in the phone's words ("Floor 1 · Walls 4 · Ceiling 1"). '' before any of it is known. */
export function roomLine(state: Pick<PanelState, 'roomPlanes' | 'scene'>): string {
  if (state.roomPlanes) return state.roomPlanes.replace(/^Planes · /, '')
  return state.scene?.roomSetup === 'started' ? 'Room setup started' : ''
}

/** The lines of text above the buttons. In tag mode the first is the title and the second the thing being placed. */
export function panelLines(state: PanelState): string[] {
  if (state.mode === 'consent') return state.consent
  const note = state.note ? [state.note] : []
  if (state.mode === 'tag') {
    const tag: PanelTag = state.tag ?? { grid: 'things', page: 0, group: '', label: null, aim: null }
    if (tag.sync === 'origin' || tag.sync === 'heading') {
      const min = Math.round(MIN_SYNC_DISTANCE_M * 100)
      const origin = tag.sync === 'origin'
      const cm = tag.floorAim?.distanceCm ?? 0
      const cue = state.note || (!tag.floorAim ? 'Aim at the measured floor'
        : origin ? 'Floor found · Pinch or press the trigger'
        : tag.floorAim.ready ? `${cm} cm · Pinch or press the trigger to save`
        : `${cm} cm · Move ${min - cm} cm farther`)
      return [
        origin ? '1 / 2 · Sync point' : '2 / 2 · Direction',
        origin ? 'Aim at a floor corner you can find again.' : `Aim along the floor, ${min} cm or more from the blue ring.`,
        'Use the same corner and direction on each walk.',
        cue,
      ]
    }
    if (tag.label === null) {
      return [WALK_COPY.addThing, ...(note.length ? note : tag.grid === 'groups' ? [`${tag.page + 1} of ${GROUP_PAGES}`] : [])]
    }
    return [
      WALK_COPY.addThing,
      tag.label === OTHER_LABEL ? tag.group : thingTitle(tag.label),
      tag.aim ? `Aiming at: ${tag.aim}` : 'Aim at the floor, a wall or a piece of furniture',
      'Pinch or pull the trigger to place it there',
      ...note,
    ]
  }
  if (state.camera === 'no-images' && !state.streaming) {
    return [
      'Headset preview',
      'Camera images unavailable',
      ...(state.roomPlanes ? [state.roomPlanes] : []),
      ...(state.scene ? [sceneLine(state.scene)] : []),
      'Finish & exit returns to the browser to review your scan.',
      ...note,
    ]
  }
  return [
    state.streaming ? `Photos for 3D: ${state.sent} sent` : 'Photos for 3D off',
    // Slot the plane labels into the routine Tracking line. Keep warnings and the
    // camera indicator legible, even when the room controls take a second row.
    ...(state.status && !(state.roomPlanes && state.status === 'Tracking') ? [state.status] : []),
    ...(state.sweepHint ? [state.sweepHint] : []),
    ...(state.roomPlanes ? [state.roomPlanes] : []),
    state.pose,
    ...(state.camera ? [cameraLine(state.camera)] : []),
    ...(state.scene ? [sceneLine(state.scene)] : []),
    ...note,
  ]
}

/** Where the lines go: from `top` down to `bottom` (the top of the highest button, less a gap), at `lineHeight` apart. */
export function panelTextArea(state: PanelState): { top: number; bottom: number; lineHeight: number; fontPx: number } {
  const buttons = panelButtons(state).filter(b => b.y > 100)
  const highest = buttons.length > 0 ? Math.min(...buttons.map((b) => b.y)) : PANEL_PX.height - MARGIN
  const twoRows = new Set(buttons.map((b) => b.y)).size > 1
  return { top: 96, bottom: highest - 12, lineHeight: twoRows ? 32 : 36, fontPx: twoRows ? 26 : 28 }
}

/** Where the card sits: its centre, and its turn about the vertical (the card's normal is (sin yaw, 0, cos yaw)). */
export interface PanelPlacement {
  position: { x: number; y: number; z: number }
  yaw: number
}

/**
 * In front of the viewer along its level forward direction, a little below the eyes, facing back at it. A viewer
 * looking straight up or down has no level forward, so the card goes where -Z is.
 */
export function panelPlacement(viewer: Pose, distanceM = PANEL_DISTANCE_M, dropM = PANEL_DROP_M): PanelPlacement {
  const forward = rotateVector(viewer.rotation, { x: 0, y: 0, z: -1 })
  let fx = forward.x
  let fz = forward.z
  const level = Math.hypot(fx, fz)
  if (level < 1e-3) {
    fx = 0
    fz = -1
  } else {
    fx /= level
    fz /= level
  }
  return {
    position: {
      x: viewer.position.x + fx * distanceM,
      y: viewer.position.y - dropM,
      z: viewer.position.z + fz * distanceM,
    },
    // The normal points back along -forward.
    yaw: Math.atan2(-fx, -fz),
  }
}

/** The card's right and normal directions in the world. Up is +Y. */
function axes(yaw: number): { right: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } } {
  return {
    right: { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) },
    normal: { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) },
  }
}

/**
 * Where a ray meets the card, as (u, v) from its top left in 0..1, and how far along the ray; null when it misses, runs
 * parallel or points away. Only the front face counts: a ray from behind the card does not press it.
 */
export function rayPanelHit(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  placement: PanelPlacement,
): { u: number; v: number; distance: number } | null {
  const { right, normal } = axes(placement.yaw)
  const denom = direction.x * normal.x + direction.y * normal.y + direction.z * normal.z
  // The ray must travel against the normal, into the card's front face.
  if (denom > -1e-6) return null
  const c = placement.position
  const t = ((c.x - origin.x) * normal.x + (c.y - origin.y) * normal.y + (c.z - origin.z) * normal.z) / denom
  if (t < 0) return null
  const hit = { x: origin.x + direction.x * t - c.x, y: origin.y + direction.y * t - c.y, z: origin.z + direction.z * t - c.z }
  const u = (hit.x * right.x + hit.y * right.y + hit.z * right.z) / PANEL_SIZE_M.width + 0.5
  const v = 0.5 - hit.y / PANEL_SIZE_M.height
  if (u < 0 || u > 1 || v < 0 || v > 1) return null
  return { u, v, distance: t }
}

/** A canvas point on the card, in the world: for a test aiming a controller at a button. */
export function panelPointToWorld(px: number, py: number, placement: PanelPlacement): { x: number; y: number; z: number } {
  const { right } = axes(placement.yaw)
  const across = (px / PANEL_PX.width - 0.5) * PANEL_SIZE_M.width
  const up = (0.5 - py / PANEL_PX.height) * PANEL_SIZE_M.height
  return {
    x: placement.position.x + right.x * across,
    y: placement.position.y + up,
    z: placement.position.z + right.z * across,
  }
}
