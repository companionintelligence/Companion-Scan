/**
 * Headset world editor (xr-world.html): one world's Things, edited inside an immersive-vr session.
 *
 * The page opens the world the desktop editor opens: the one its link names, else where the newest scan is (startWorld,
 * ./xr-world-model.ts). It loads each scan's GLB under its localToWorld matrix, and draws each Thing as a marker at its
 * position. Headset browsers draw no page inside a session, so a card in the room says what is selected, what happened to
 * the last change and what to do next, and holds the list of Things, Rename, Move, Undo, Done and Exit VR.
 *
 * Everything can be done with WebXR's `select` alone, whether that is a controller's trigger, a hand's pinch or a look and
 * a pinch. On a marker it selects it. Held on the selected marker (or anywhere, after Move) and moved, it carries it. On a
 * card button, let go there, it presses it. A controller also keeps its shortcuts: the thumbstick relabels the selected
 * marker (up / down), and grip plus motion moves it. The trigger on the selected marker again goes to the menu's groups,
 * which the thumbstick steps, and once more opens the group named; a hand or eyes, which have no thumbstick, get the list
 * of names there instead. (Groups on the stick and the trigger is wave 27 ticket 0004's proposal, open until a headset run
 * confirms it.)
 *
 * Every committed change is POSTed to /worlds/:slug/patches, the endpoint and body the desktop editor uses:
 * a relabel is { scope: 'thing', label }, a move is { scope: 'thing', transform: { position } }. Undo sends the patch
 * that puts the Thing back as it stood before the last change made here (`label: null` where nobody had named it).
 * Each carries the revision of the world's patch log the page had drawn when the change was made (`baseRevision`,
 * TAM-7): a save someone else's change beat draws theirs, and another editor's patch is drawn as it is stored
 * or as a save's answer brings it. The saves and that following live in ./xr-world-patches.ts.
 *
 * The labels are the one tag menu's (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket 0004). A relabel files
 * nothing: a Thing patch carries a label and a move.
 *
 * What a person did on either editor is read by resolveEdits (src/shared/thing_tags.ts), as every reader of the
 * patch log reads it: a marker is labelled and placed by it, a Thing whose every box was deleted has none, and a
 * scan's hidden boxes are not drawn while its moved ones stand where they were put.
 *
 * The decisions (label order, stick steps, drags, undo, the card's words and buttons) live in ./xr-world-model.ts. The
 * rules it shares with the desktop editor (the world slug, the placement, the GLB lookup, standing a moved box) live in
 * ./world-rules.ts. Each scan's LiDAR and splat layers are listed and drawn as points by ./xr-scan-layers.ts.
 * ?mock=webxr installs the iwer emulator (src/test/webxr-emulation.ts) in a dev build only;
 * tests/mock-xr-world.spec.ts drives it.
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { accessTokenFrom, addAccessToken } from '../shared/access-token'
import { forgetFramesFromBeforeLaunch } from '../capture/held-frames'
import { sayFramesFromBeforeLaunch } from '../ui/queue-notice'
import { NO_QUEUE_HEADER } from '../shared/offline-queue'
import { latestSighting, objectKey, resolveEdits, type ResolvedEdits, type ResolvedObject, type ResolvedThing } from '../shared/thing_tags'
import { createXrMapPlane } from './map-plane-panel'
import type {
  PlaceArea,
  Project,
  ScanManifest,
  TransformPatch,
  Vec3,
  WorldProject,
} from '../world/types.ts'
import { readInventory } from '../project/room-model.ts'
import { aboutScanName, shownScanName } from '../world/scan-name.ts'
import type { Pose } from '../ar/provider.ts'
import { connectConversation, type ChatAction } from '../ar/xr-conversation.ts'
import { walkFocus } from '../ar/walk-focus.ts'
import { localReader } from '../agents/scene-orb.ts'
import type { SceneTurn } from '../agents/scene-companion.ts'
import { paintGlass, paintKey, ALERT_INK } from '../ar/xr-panel-glass.ts'
import { PANEL_PX, PANEL_SIZE_M, panelPointToWorld, rayPanelHit, type PanelPlacement } from '../ar/xr-panel-layout'
import { TAG_MENU } from '../shared/thing-categories'
import { icon, type IconName } from '../ui/icons'
import { categoryColor } from '../ui/category-color'
import {
  CARD_FOLLOW_M,
  cardPlacement,
  cycleLabel,
  dragStarted,
  draggedTo,
  editorButtonAt,
  editorButtons,
  editorText,
  hasThumbstick,
  startWorld,
  stepTagGroup,
  tagGroupIndexOf,
  thingsByName,
  thingsPage,
  thingsRange,
  thumbstickStep,
  undoFields,
  whereFrom,
  type EditorAction,
  type EditorButton,
  type EditorCardState,
  type EditorView,
  type StickLatch,
  type UndoFields,
} from './xr-world-model'
import { thingTitle } from '../ui/fp/walk-copy.ts'
import { agentsPageHref } from './agents-link'
import { createCameraGlide, fitPose, FROM_ABOVE_DEG } from './camera-glide'
import { hideDepthLayer } from './layer-rows'
import { applyLocalToWorld, isMissingFile, readScanSource, requestScanFile, standAt, type ScanAccess } from './world-rules'
import { objectNodesOf } from './object-edits'
import { createXrScanLayers, xrLayerButtonsHint } from './xr-scan-layers'
import { signedWsUrl } from '../shared/url-token'
import { HeadsetPatches } from './xr-world-patches'
import { sceneCards } from './scene-ar'
import { savedOverlays } from './scene-overlay'
import type { SceneGraph } from '../world/scene-graph.ts'

const IDLE_COLOR = 0x72ddd4
const SELECTED_COLOR = 0xffd166
/** A marker's glow, and its glow while a ray is on it. */
const IDLE_GLOW = 0x0b3b3a
const HOVER_GLOW = 0x2f9e93
const MARKER_RADIUS_M = 0.07
const NAME_ASPECT = 512 / 192
const NAME_HEIGHT = 26 // CSS pixels on the preview
const NAME_WIDTH = NAME_HEIGHT * NAME_ASPECT
const SELECTED_SCALE = 1.6
const RAY_LENGTH_M = 2
/** A grip that moves a marker less than this is a click: it moves nothing and saves nothing. */
const MIN_MOVE_M = 0.002
/** A card button still counts when let go this near it, in card pixels: a ray drifts as a pinch opens. */
const RELEASE_SLOP_PX = 48
/** Buttons above this are beside the title. */
const TITLE_ROW_PX = 90
/** The words above an answer, as on the scanner's card. */
const SAGE = '#c5e8dc'
/** How much of the talk goes with a question: the last two questions and answers, as in the editor's Ask. */
const ASK_TURNS = 4
const HISTORY_LIMIT = 100

interface Marker {
  thingId: string
  /** The scan the patches are written against: the Thing's observation scan, else its last-seen scan. */
  scanId: string
  /** The object id the Thing has in that scan, the same originTargetId the desktop editor sends. */
  originTargetId: string | undefined
  /**
   * Whether it is a Thing. Before the scans are matched, a thing is one object of one scan, `thingId` its id there: it can
   * be renamed, but a move of it is local to its GLB node (src/shared/object-move.ts), which the editor has and this page not.
   */
  matched: boolean
  /** Its name when no person has given it one. */
  ownLabel: string
  label: string
  position: Vec3
  group: THREE.Group
  sphere: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>
  sprite: THREE.Sprite
  canvas: HTMLCanvasElement
  labelTexture: THREE.CanvasTexture
}

/** A marker held by a grip, or by a trigger or pinch (`select`). */
interface Grab {
  hand: number
  marker: Marker
  via: 'grip' | 'select'
  /** Which pose carries it: the grip where the input has one, else the ray's origin. */
  point: 'grip' | 'ray'
  start: Vec3
  /** Where the hand was when the hold began; null until the first frame of a trigger or pinch hold. */
  anchor: Vec3 | null
  moving: boolean
  /** A hold on the marker already selected: let go without moving, it is a tap. */
  tap: boolean
  /** The revision drawn when the hold began: a redraw while it is held leaves this marker where the hand has it. */
  base: number | null
}

/** A change made here, and the fields that take it back. */
interface UndoEntry {
  marker: Marker
  change: 'label' | 'move'
  fields: UndoFields
}

/** The body POSTed to /worlds/:slug/patches. Field names and nesting match the desktop editor's patches. */
interface ThingPatchBody {
  scope: 'thing' | 'object'
  scanId: string
  targetId: string
  originTargetId?: string
  label?: string | null
  transform?: TransformPatch
}

/** A change handed to the saves that has not gone out yet: found again by its body when its save is sent (post). */
interface Outgoing {
  /** The body as JSON, as sent but for `baseRevision`. */
  key: string
  marker: Marker
  change: 'label' | 'move'
  /** The change this one takes back, or null when it is a change itself. */
  undoing: UndoEntry | null
}

function element(id: string): HTMLElement {
  const found = document.getElementById(id)
  if (!found) throw new Error(`xr-world.html has no #${id}`)
  return found
}

function errorMessage(error: unknown): string {
  if (error instanceof DOMException) return `${error.name}: ${error.message}`
  return error instanceof Error ? error.message : String(error)
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

/** The object boxes of one loaded scan, each by the id the edits know it by. */
function boxesOf(root: THREE.Object3D): Array<{ objectId: string; node: THREE.Object3D }> {
  return objectNodesOf(root).map((node) => ({ objectId: String(node.userData['objectId'] ?? node.name), node }))
}

/** The middle of a box, in the scene. */
function centreOf(node: THREE.Object3D): THREE.Vector3 {
  node.updateWorldMatrix(true, true)
  const box = new THREE.Box3().setFromObject(node)
  return box.isEmpty() ? node.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3())
}

// ─── The card ───────────────────────────────────────────────────────────────

const CARD_FONT = 'Manrope, "Avenir Next", system-ui, sans-serif'

/** `text` in at most `width` pixels, cut short with an ellipsis. */
function fitText(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text
  let cut = text
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1)
  return `${cut}…`
}

/** `text` in lines of at most `width` pixels, no more than `lines` of them. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, width: number, lines: number): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (line && ctx.measureText(next).width > width) {
      out.push(line)
      line = word
    } else {
      line = next
    }
  }
  if (line) out.push(line)
  if (out.length > lines) out.splice(lines - 1, out.length, out.slice(lines - 1).join(' '))
  return out.map((part) => fitText(ctx, part, width))
}

/**
 * The card in the room, which stands in for the page no headset shows inside a session. Its place and its rays are the
 * scanner panel's (src/ar/xr-panel-layout.ts); its words and buttons are the model's (editorText, editorButtons).
 */
class EditorCard {
  placement: PanelPlacement | null = null
  private readonly canvas = document.createElement('canvas')
  private readonly context: CanvasRenderingContext2D | null
  private readonly texture: THREE.CanvasTexture
  private readonly mesh: THREE.Mesh
  private readonly cursor: THREE.Mesh
  private readonly images = new Map<string, HTMLImageElement>()
  private recenterAsked = false
  private drawn = ''

  constructor(scene: THREE.Scene) {
    this.canvas.width = PANEL_PX.width
    this.canvas.height = PANEL_PX.height
    this.context = this.canvas.getContext('2d')
    this.texture = new THREE.CanvasTexture(this.canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(PANEL_SIZE_M.width, PANEL_SIZE_M.height),
      // Over the scans and the markers: a card half inside a wall could not be read or pressed.
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
    )
    this.mesh.renderOrder = 1000
    this.mesh.visible = false
    this.cursor = new THREE.Mesh(
      new THREE.SphereGeometry(0.006, 12, 8),
      new THREE.MeshBasicMaterial({ color: SELECTED_COLOR, depthTest: false, depthWrite: false }),
    )
    this.cursor.renderOrder = 1002
    this.cursor.visible = false
    scene.add(this.mesh, this.cursor)
  }

  /** Where Ask measures its lines. */
  get measure(): CanvasRenderingContext2D | null {
    return this.context
  }

  /** Brings the card in front of the viewer again, on the next frame. */
  recenter(): void {
    this.recenterAsked = true
  }

  /** Each frame: hangs the card on the first, and again when asked or once the viewer has walked away from it. */
  follow(viewer: Pose): void {
    const at = this.placement?.position
    const away = at ? Math.hypot(viewer.position.x - at.x, viewer.position.z - at.z) > CARD_FOLLOW_M : true
    if (!away && !this.recenterAsked) return
    this.placement = cardPlacement(viewer)
    this.recenterAsked = false
    this.mesh.position.set(this.placement.position.x, this.placement.position.y, this.placement.position.z)
    this.mesh.rotation.set(0, this.placement.yaw, 0)
    this.mesh.visible = true
  }

  hide(): void {
    this.placement = null
    this.mesh.visible = false
    this.cursor.visible = false
  }

  /** Where a ray meets the card, in its canvas pixels, or null. */
  hit(ray: THREE.Ray): { x: number; y: number; distance: number } | null {
    if (!this.placement) return null
    const hit = rayPanelHit(ray.origin, ray.direction, this.placement)
    return hit ? { x: hit.u * PANEL_PX.width, y: hit.v * PANEL_PX.height, distance: hit.distance } : null
  }

  setCursor(at: THREE.Vector3 | null): void {
    this.cursor.visible = at !== null
    if (at) this.cursor.position.copy(at)
  }

  /** The middle of a button in the room, or null before the card hangs: for a test to aim at. */
  centreOf(button: EditorButton): Vec3 | null {
    return this.placement ? panelPointToWorld(button.x + button.w / 2, button.y + button.h / 2, this.placement) : null
  }

  draw(state: EditorCardState, buttons: readonly EditorButton[], hover: EditorAction | null): void {
    const ctx = this.context
    if (!ctx) return
    const text = editorText(state)
    const key = JSON.stringify([text, state.conversation?.title, state.status, state.tone, buttons, hover])
    if (key === this.drawn) return
    this.drawn = key
    const { width } = PANEL_PX
    // Ask and Back stand beside the title. The words end above the first row under it.
    const corner = buttons.find((button) => button.y < TITLE_ROW_PX)
    const top = Math.min(PANEL_PX.height, ...buttons.filter((button) => button !== corner).map((button) => button.y))
    paintGlass(ctx, top)
    ctx.textAlign = 'start'
    ctx.textBaseline = 'middle'
    const selected = state.label !== null
    this.icon(ctx, text.icon, selected ? '#ffd166' : '#72ddd4', 40, 26, 52)
    ctx.fillStyle = selected ? '#ffd166' : '#eff0f0'
    ctx.font = `700 48px ${CARD_FONT}`
    // A thing's name as every list shows it. The place's own name is left as it was written.
    ctx.fillText(fitText(ctx, state.view === 'item' ? thingTitle(text.title) : text.title, (corner?.x ?? width) - (corner ? 124 : 148)), 108, 54)

    // The status, then as many hint lines as the buttons leave room for. An error may take a third line: it is not cut.
    ctx.textBaseline = 'top'
    ctx.font = `600 34px ${CARD_FONT}`
    const failed = state.tone === 'error'
    if (failed) this.icon(ctx, 'warning', '#ff8a80', 40, 96, 38)
    ctx.fillStyle = failed ? ALERT_INK : '#ffffff'
    let y = 98
    if (state.view === 'ask') {
      // One line of what this is, then the page's own lines, already cut to the card (../ar/xr-conversation.ts).
      ctx.font = `600 25px ${CARD_FONT}`
      ctx.fillStyle = SAGE
      ctx.fillText(fitText(ctx, state.conversation?.title ?? '', (corner?.x ?? width) - 56), 40, 104)
      ctx.font = `600 30px ${CARD_FONT}`
      ctx.fillStyle = '#ffffff'
      text.hints.forEach((line, i) => ctx.fillText(line, 40, 150 + i * 36))
      for (const button of buttons) this.button(ctx, button, button.action === hover)
      this.texture.needsUpdate = true
      return
    }
    const room = Math.max(1, Math.floor((top - 98) / 42))
    for (const line of wrapText(ctx, state.status, (corner?.x ?? width - 24) - (failed ? 106 : 56), Math.min(room, failed ? 3 : 2))) {
      ctx.fillText(line, failed ? 90 : 40, y)
      y += 42
    }
    ctx.font = `500 30px ${CARD_FONT}`
    ctx.fillStyle = 'rgba(239, 240, 240, 0.86)'
    y += 6
    for (const hint of text.hints) {
      for (const line of wrapText(ctx, hint, width - 80, 2)) {
        if (y + 32 > top) break
        ctx.fillText(line, 40, y)
        y += 36
      }
    }
    for (const button of buttons) this.button(ctx, button, button.action === hover)
    this.texture.needsUpdate = true
  }

  private button(ctx: CanvasRenderingContext2D, button: EditorButton, hot: boolean): void {
    const { x, y, w, h } = button
    const named = button.action.startsWith('label:') || button.action.startsWith('thing:')
    const label = named ? thingTitle(button.text) : button.text
    // One filled key a card, as on the scanner's: what finishes, or on the first card what to do next.
    const primary = button.enabled && (button.action === 'done' || button.action === 'things')
    paintKey(ctx, button, hot, {
      primary,
      outline: button.current ? '#ffd166' : undefined,
    })
    const ink = primary ? '#041620' : button.enabled ? '#f3faf7' : 'rgba(239, 240, 240, 0.42)'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'start'
    // A mark before the words: a name's own colour (the colour its pins and boxes are drawn in), or the action's icon.
    const mark = named ? 20 : button.icon ? 40 : 0
    const gap = mark ? 12 : 0
    // A long word is drawn smaller before it is cut short.
    let size = named ? 36 : 40
    ctx.font = `600 ${size}px ${CARD_FONT}`
    while (size > 28 && ctx.measureText(label).width > w - 20 - mark - gap) {
      size -= 2
      ctx.font = `600 ${size}px ${CARD_FONT}`
    }
    const words = fitText(ctx, label, w - 20 - mark - gap)
    let left = x + (w - mark - gap - ctx.measureText(words).width) / 2
    if (named) {
      ctx.beginPath()
      ctx.arc(left + mark / 2, y + h / 2, mark / 2, 0, Math.PI * 2)
      ctx.fillStyle = categoryColor(button.text)
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = '#eff0f0'
      ctx.stroke()
    } else if (button.icon) {
      this.icon(ctx, button.icon, primary ? '#041620' : button.enabled ? '#f3faf7' : '#6d7c83', left, y + (h - mark) / 2, mark)
    }
    left += mark + gap
    ctx.fillStyle = ink
    ctx.fillText(words, left, y + h / 2)
  }

  /** Draws an icon of the shared set (src/ui/icons.ts). The first time, it loads and the card is drawn again. */
  private icon(ctx: CanvasRenderingContext2D, name: IconName, color: string, x: number, y: number, size: number): void {
    const key = `${name} ${color}`
    let image = this.images.get(key)
    if (!image) {
      image = new Image()
      image.onload = () => { this.drawn = '' }
      const svg = icon(name, { size: '64px' }).replace('<svg', `<svg xmlns="http://www.w3.org/2000/svg" color="${color}"`)
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      this.images.set(key, image)
    }
    if (image.complete && image.naturalWidth > 0) ctx.drawImage(image, x, y, size, size)
  }
}

// ─── The editor ─────────────────────────────────────────────────────────────

class HeadsetWorldEditor {
  private readonly token = accessTokenFrom(location.search)
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true })
  private readonly scene = new THREE.Scene()
  /** Scans and markers, in the Place frame. */
  private readonly content = new THREE.Group()
  private readonly scanRoots = new THREE.Group()
  private readonly markerRoot = new THREE.Group()
  private readonly grid = new THREE.GridHelper(20, 20, IDLE_COLOR, 0x1d3a44)
  private readonly preview = new THREE.PerspectiveCamera(60, 1, 0.05, 500)
  private readonly glide = createCameraGlide({
    position: () => this.preview.position,
    target: () => this.controls.target,
    reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  })
  private framing: 'fit' | 'top' | 'manual' = 'fit'
  private previewReady = false
  private readonly stage = element('stage')
  private readonly viewBar = element('xr-views')
  private readonly marksButton = element('xr-marks')
  /** The map at true scale under the scans, its switch in the panel, and the thumbstick press in a session (./map-plane-panel.ts). */
  private readonly mapPlane = createXrMapPlane({
    scene: this.scene,
    renderer: this.renderer,
    camera: this.preview,
    container: document.getElementById('xr-map'),
  })
  private readonly controls: OrbitControls
  private readonly loader = new GLTFLoader()
  private readonly raycaster = new THREE.Raycaster()
  private readonly rayGeometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -RAY_LENGTH_M),
  ])
  private readonly controllers: THREE.XRTargetRaySpace[]
  private readonly grips: THREE.XRGripSpace[]
  private readonly rays: THREE.Line[]
  private readonly card: EditorCard
  private readonly inputSources: Array<XRInputSource | null> = [null, null]
  private readonly latches: StickLatch[] = ['neutral', 'neutral']
  /** The card button each input's trigger or pinch went down on. */
  private readonly presses: Array<EditorAction | null> = [null, null]
  private readonly markers = new Map<string, Marker>()
  /** Every marker's dot and name, for the rays. */
  private readonly pickables: THREE.Object3D[] = []
  private readonly history: UndoEntry[] = []
  private readonly enterButton = element('enter-vr') as HTMLButtonElement
  private readonly statusEl = element('xr-status')
  private readonly worldNameEl = element('world-name')
  /**
   * Each scan's LiDAR points and splat as points, a switch each, and A/X and B/Y in a session (./xr-scan-layers.ts). The
   * panel is not seen in a session, so a press says what it did on the status line.
   */
  private readonly layers = createXrScanLayers({
    fetchServer: (path) => this.fetchScanFile(path),
    report: ({ text, tone }) => this.setStatus(text, tone),
    listed: () => this.showLayerButtons(),
    drawnChanged: () => this.sceneChanged(),
  })
  private edits: ResolvedEdits = { things: new Map(), objects: new Map() }
  /** The loaded scans' roots, by scanId. */
  private readonly roots = new Map<string, THREE.Group>()
  private world: WorldProject | null = null
  /** The Place's areas, read once the world is: what names the room a scan with no name of its own goes by. */
  private placeAreas: readonly PlaceArea[] | null = null
  private overlayGeneration = 0
  private overlays: ReturnType<typeof sceneCards> | null = null
  /** A `/scans` request of this page answered 401: it has no session, and with a link's token reads scans through the Place. */
  private scansRefused = false
  private selectedId: string | null = null
  private hoveredId: string | null = null
  /** What the card shows for the selected marker; `home` while nothing is selected. */
  private view: EditorView = 'home'
  /** Ask, in a session: the scanner's own conversation, about the saved Place. */
  private readonly asked: SceneTurn[] = []
  private asking: AbortController | null = null
  private readonly talk = connectConversation(document.body, {
    saved: true,
    available: () => this.world !== null && this.renderer.xr.isPresenting,
    ask: (question) => this.ask(question),
    stop: () => this.asking?.abort(),
    clear: () => {
      this.asked.length = 0
      this.talk.reset()
      this.openAsk()
    },
    guide: () => {},
    labels: () => [...this.markers.values()].map(({ label }) => label.trim().toLowerCase()),
    reader: localReader(document.createElement('span')),
    focus: walkFocus(() => undefined, () => [], () => null),
  })
  /** The questions as they stood when each input's trigger or pinch went down: a page that has changed takes no press. */
  private readonly askedAt: number[] = [0, 0]
  /** The page of the card's list of things. */
  private listPage = 0
  /** Where the viewer is, in a session. */
  private viewer: Pose | null = null
  /** The selected marker's place in TAG_MENU: the group, and whether the thumbstick steps its labels or the groups. */
  private menuGroup = 0
  private menuOpen = true
  private status: { text: string; tone: 'info' | 'error' } = { text: 'Loading the world…', tone: 'info' }
  private loadNote = ''
  private grab: Grab | null = null
  private pendingSaves = 0
  private readonly outgoing: Outgoing[] = []
  /**
   * Sends each change with the revision of the world drawn when it was made, and draws other editors' patches (TAM-7,
   * ./xr-world-patches.ts).
   */
  private readonly patches = new HeadsetPatches({
    world: () => this.world,
    post: (slug, body) => this.post(slug, body),
    load: (slug) => this.loadWorld(`/worlds/${encodeURIComponent(slug)}`),
    connect: async (path) => new WebSocket(await signedWsUrl(path)),
    sceneChanged: (world, revision) => {
      if (revision > (world.sceneGraphSummary?.revision ?? -1)) void this.refreshOverlays(world, true)
    },
    // Held, not drawn: the markers show the change already. The scans' boxes stand where its Thing now is.
    keep: (world) => {
      this.world = world
      void this.refreshOverlays(world)
      this.showEdits()
    },
    redraw: (world) => this.redraw(world),
    status: (text, tone) => this.setStatus(text, tone),
  })

  constructor() {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.xr.enabled = true
    this.stage.appendChild(this.renderer.domElement)

    this.scene.background = new THREE.Color(0x061c28)
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x243a44, 1.8))
    const sun = new THREE.DirectionalLight(0xffffff, 1.1)
    sun.position.set(2, 4, 3)
    this.scene.add(sun)
    this.scene.add(this.grid)
    this.content.add(this.scanRoots, this.markerRoot)
    this.scene.add(this.content)

    this.preview.position.set(0, 1.6, 3)
    this.controls = new OrbitControls(this.preview, this.renderer.domElement)
    this.controls.target.set(0, 1, -1.5)
    this.controls.enableDamping = true
    this.controls.update()
    this.controls.addEventListener('change', () => this.layoutPreviewNames())
    this.controls.addEventListener('start', () => {
      this.glide.stop()
      this.framing = 'manual'
    })
    element('xr-fit').addEventListener('click', () => this.fitPreview('fit'))
    element('xr-top').addEventListener('click', () => this.fitPreview('top'))
    this.marksButton.addEventListener('click', () => this.showMarks(!this.markerRoot.visible))
    this.resize()
    new ResizeObserver(() => this.resize()).observe(this.stage)
    // WebXR writes the tracked head pose into the render camera. Restore the user's
    // orbit only after three has put the preview framebuffer back.
    this.renderer.xr.addEventListener('sessionstart', () => {
      this.glide.finish()
      this.sizeNamesForView()
      this.controls.saveState()
      this.controls.enabled = false
    })
    this.renderer.xr.addEventListener('sessionend', () => {
      this.controls.enabled = true
      this.controls.reset()
      this.preview.fov = 60
      this.resize()
    })

    const draco = new DRACOLoader()
    draco.setDecoderPath('/draco/')
    this.loader.setDRACOLoader(draco)

    this.controllers = [0, 1].map(index => this.renderer.xr.getController(index))
    this.grips = [0, 1].map(index => this.renderer.xr.getControllerGrip(index))
    this.rays = this.controllers.map((controller) => {
      const line = new THREE.Line(this.rayGeometry, new THREE.LineBasicMaterial({ color: IDLE_COLOR }))
      controller.add(line)
      return line
    })
    this.scene.add(...this.controllers, ...this.grips)
    this.card = new EditorCard(this.scene)
    this.controllers.forEach((controller, hand) => {
      controller.addEventListener('connected', (event) => { this.inputSources[hand] = event.data })
      controller.addEventListener('disconnected', () => {
        this.inputSources[hand] = null
        this.presses[hand] = null
        this.endGrab(hand, false)
      })
      // selectstart and selectend, never `select`: a hold has to be followed from its start to its end.
      controller.addEventListener('selectstart', () => this.selectStart(hand))
      controller.addEventListener('selectend', () => this.selectEnd(hand))
      controller.addEventListener('squeezestart', () => this.beginGrab(hand))
      controller.addEventListener('squeezeend', () => this.endGrab(hand, true, 'grip'))
    })

    this.enterButton.addEventListener('click', () => { void this.enterVr() })
  }

  async start(): Promise<void> {
    this.renderer.setAnimationLoop((_time, frame) => this.frame(frame))

    const blocked = await this.vrBlocker()
    let named = 'default'
    try {
      const start = await startWorld(location.search, {
        places: async () => {
          const places = await this.readJson<Array<{ projectId: string; scanCount: number; capturedAt: string | null }>>('/project-locations')
          return Array.isArray(places) ? places : []
        },
        scansOf: async (slug) => (await this.readJson<WorldProject>(`/worlds/${slug}`))?.scans ?? [],
      })
      named = start.slug
      this.world = await this.loadWorld(start.path)
    } catch (error) {
      this.setStatus(`Could not load the world "${named}": ${errorMessage(error)}.`, 'error')
      return
    }

    const world = this.world
    void this.refreshOverlays(world)
    this.worldNameEl.textContent = world.name
    this.worldNameEl.title = world.name
    // Its assistant is set up on a page of its own: no headset browser draws one inside a session.
    const ask = element('ask-ai') as HTMLAnchorElement
    ask.href = agentsPageHref({ editor: `/viewer.html?world=${encodeURIComponent(world.shareSlug)}` })
    ask.hidden = false
    this.mapPlane.setWorld(world)
    this.edits = resolveEdits(world, world.scans ?? [])
    for (const thing of world.things ?? []) {
      const edit = this.edits.things.get(thing.thingId)!
      // A Thing whose every box a person hid or deleted has no marker.
      if (!edit.gone) this.addThingMarker(edit, world)
    }
    await this.addUnmatched(world)

    const scans = world.scans ?? []
    this.setStatus(`Loading ${scans.length} scan${scans.length === 1 ? '' : 's'}…`)
    // The Place's rooms, for the names its scans' layers are listed by. A Place that can't be read names no room.
    if (world.projectId) this.placeAreas = (await this.readJson<Project>(`/projects/${encodeURIComponent(world.projectId)}`))?.areas ?? null
    const results = await Promise.allSettled(scans.map(scan => this.loadScan(scan)))
    results.forEach((result, index) => {
      if (result.status === 'rejected') console.warn(`[xr-world] scan ${scans[index].filename}: ${errorMessage(result.reason)}`)
    })
    const failed = results.filter(result => result.status === 'rejected').length
    this.previewReady = true
    this.sceneChanged()

    const things = `${this.markers.size} thing${this.markers.size === 1 ? '' : 's'} here`
    // "No geometry" only where the server has none: a refused or broken load must not read as never built.
    const onlyMissing = results.every(result => result.status === 'fulfilled' || isMissingFile(errorMessage(result.reason)))
    const noGeometry = failed ? `; ${failed} scan${failed === 1 ? '' : 's'} ${onlyMissing ? 'without geometry' : 'not loaded'}` : ''
    if (failed) {
      this.loadNote = onlyMissing
        ? `${failed} scan${failed === 1 ? ' has' : 's have'} no 3D model yet.`
        : `${failed} scan${failed === 1 ? '' : 's'} could not be loaded.`
    }
    if (blocked) {
      this.setStatus(`${things}${noGeometry}. ${blocked}`, 'error')
    } else {
      this.enterButton.disabled = false
      this.setStatus(`${things}${noGeometry}. Enter VR to edit.`)
    }
    this.patches.follow(world.shareSlug)
  }

  /** Why a headset session cannot start here, or null when it can. */
  private async vrBlocker(): Promise<string | null> {
    const xr = navigator.xr
    if (!xr) return 'To edit here, open this page in a headset’s browser.'
    try {
      if (await xr.isSessionSupported('immersive-vr')) return null
    } catch (error) {
      return `Checking for immersive VR failed (${errorMessage(error)}).`
    }
    return 'To edit here, open this page in a headset’s browser.'
  }

  private async enterVr(): Promise<void> {
    const xr = navigator.xr
    if (!xr) return
    this.enterButton.disabled = true
    this.setStatus('Starting the VR session…')
    let session: XRSession | null = null
    try {
      // Hands are asked for, not required: without them the controllers and the browser's own pinch still select.
      session = await xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] })
      session.addEventListener('end', () => this.onSessionEnd())
      await this.renderer.xr.setSession(session)
      document.body.dataset['mode'] = 'vr'
      this.setStatus(this.vrIntro())
    } catch (error) {
      if (session) await session.end().catch(() => undefined)
      this.enterButton.disabled = false
      this.setStatus(`Could not start the VR session: ${errorMessage(error)}.`, 'error')
    }
  }

  private thingsHere(): string {
    return `${this.markers.size} thing${this.markers.size === 1 ? '' : 's'} here.`
  }

  /** The status line a session starts with: how many things there are, and A/X and B/Y once a scan lists layers. */
  private vrIntro(): string {
    const buttons = xrLayerButtonsHint(this.layers.rows())
    return `${this.thingsHere()}${buttons ? ` ${buttons}` : ''}`
  }

  /** A layer list that arrives once a session has started: the opening line names the buttons, if it still shows. */
  private showLayerButtons(): void {
    if (this.renderer.xr.isPresenting && this.statusEl.textContent?.startsWith(this.thingsHere())) this.setStatus(this.vrIntro())
  }

  private onSessionEnd(): void {
    if (document.body.dataset['mode'] !== 'vr') return
    const grab = this.grab
    if (grab) this.endGrab(grab.hand, false)
    this.latches.fill('neutral')
    this.inputSources.fill(null)
    this.presses.fill(null)
    this.talk.close()
    this.card.hide()
    this.setHover(null)
    this.view = this.selectedId ? 'item' : 'home'
    document.body.dataset['mode'] = 'preview'
    this.enterButton.disabled = false
    this.setStatus('You left VR. Enter VR to edit.')
  }

  private frame(frame?: XRFrame): void {
    if (this.renderer.xr.isPresenting) {
      if (frame) this.followViewer(frame)
      for (let hand = 0; hand < this.controllers.length; hand++) this.readThumbstick(hand)
      this.layers.readButtons(this.inputSources)
      this.trackGrab()
      this.point()
    } else {
      this.glide.frame(performance.now())
      this.controls.update()
    }
    this.mapPlane.frame(this.inputSources)
    this.renderer.render(this.scene, this.preview)
  }

  private followViewer(frame: XRFrame): void {
    const space = this.renderer.xr.getReferenceSpace()
    const pose = space ? frame.getViewerPose(space) : null
    if (!pose) return
    const { position: p, orientation: q } = pose.transform
    this.viewer = { position: { x: p.x, y: p.y, z: p.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } }
    this.card.follow(this.viewer)
  }

  /** Each frame in VR: how far each ray reaches, what a select would press or pick, and the card. */
  private point(): void {
    const state = this.cardState()
    const buttons = editorButtons(state)
    let hover: EditorAction | null = null
    let cursor: THREE.Vector3 | null = null
    let marked: string | null = null
    this.controllers.forEach((controller, hand) => {
      // three hides a controller it has no pose for.
      if (!controller.visible) return
      const ray = this.aim(hand)
      const hit = this.card.hit(ray)
      this.rays[hand].scale.z = hit ? hit.distance / RAY_LENGTH_M : 1
      if (!hit) {
        marked = this.pickMarker()?.thingId ?? marked
        return
      }
      cursor = ray.at(hit.distance, new THREE.Vector3())
      const button = editorButtonAt(hit.x, hit.y, buttons)
      if (button?.enabled) hover = button.action
    })
    this.setHover(marked)
    this.card.setCursor(cursor)
    this.card.draw(state, buttons, hover)
  }

  /** Points the raycaster along one input's ray. */
  private aim(hand: number): THREE.Ray {
    const controller = this.controllers[hand]
    controller.updateMatrixWorld(true)
    this.raycaster.setFromXRController(controller)
    // A marker's name is a sprite, which is hit as the viewer sees it.
    this.raycaster.camera = this.renderer.xr.getCamera()
    return this.raycaster.ray
  }

  /** The marker the aimed ray is on, by its dot or its name. */
  private pickMarker(): Marker | null {
    // Raycaster.intersectObjects does not check a pickable's parent visibility.
    if (!this.markerRoot.visible) return null
    const hit = this.raycaster.intersectObjects(this.pickables, false)[0]
    return hit ? this.markers.get(String(hit.object.userData['thingId'])) ?? null : null
  }

  /** A trigger or a pinch went down: on a card button, on a marker, or on neither. */
  private selectStart(hand: number): void {
    const hit = this.card.hit(this.aim(hand))
    if (hit) {
      const button = editorButtonAt(hit.x, hit.y, editorButtons(this.cardState()))
      this.presses[hand] = button?.enabled ? button.action : null
      this.askedAt[hand] = this.askPage?.revision ?? 0
      return
    }
    // A move under way takes no other pick; a hold that has not moved gives way to this one.
    if (this.grab?.moving) return
    if (this.grab) this.endGrab(this.grab.hand, false)
    const marker = this.pickMarker()
    if (this.view === 'move') {
      if (marker && marker.thingId !== this.selectedId) {
        this.select(marker.thingId)
        if (marker.matched) this.view = 'move'
      }
      this.holdSelected(hand, false)
      return
    }
    if (marker && marker.thingId === this.selectedId) this.holdSelected(hand, true)
    else if (marker) this.select(marker.thingId)
    else if (this.selectedId !== null) this.select(null)
    // Nothing selected and nothing hit: the person is asking where the card went.
    else this.card.recenter()
  }

  private selectEnd(hand: number): void {
    const pressed = this.presses[hand]
    this.presses[hand] = null
    if (!pressed) {
      this.endGrab(hand, true, 'select')
      return
    }
    // Let go on the button, or near it: let go elsewhere takes the press back.
    const hit = this.card.hit(this.aim(hand))
    const button = editorButtons(this.cardState()).filter((candidate) => candidate.action === pressed && candidate.enabled)
    if (pressed.startsWith('chat-') && this.askPage?.revision !== this.askedAt[hand]) return
    if (hit && editorButtonAt(hit.x, hit.y, button, RELEASE_SLOP_PX)) this.press(pressed)
  }

  /** Opens Ask on the card. It never listens or sends anything by itself. */
  private openAsk(): void {
    this.view = 'ask'
    this.talk.open((id) => {
      const label = id.startsWith('find:') ? id.slice('find:'.length) : null
      const near = [...this.markers.values()].filter((marker) => marker.label.trim().toLowerCase() === label)
        .sort((a, b) => this.awayFrom(a) - this.awayFrom(b))[0]
      if (near) this.pickThing(near.thingId)
    })
  }

  private awayFrom(marker: Marker): number {
    return this.viewer ? distance(this.viewer.position, marker.position) : 0
  }

  /** One question about the saved Place, answered as the editor's Ask answers it (./viewer.ts). */
  private async ask(question: string): Promise<void> {
    const world = this.world
    if (!world) return
    this.asking?.abort()
    const asking = this.asking = new AbortController()
    try {
      const [{ askScene }, { urgentReply }, { honestReply }] = await Promise.all([
        import('../agents/scene-client.ts'), import('./guide/urgentReply.ts'), import('./guide/honestReply.ts'),
      ])
      if (asking.signal.aborted) return
      // The app's own words for somebody in danger, and for whether this is a person, come before any model's.
      const plain = urgentReply(question)?.response ?? honestReply(question)
      const reply = plain ? { answer: plain, local: true, source: 'On this device' }
        : await askScene({ slug: world.shareSlug, scanIds: null, token: this.token }, question, this.asked.slice(-ASK_TURNS), asking.signal)
      if (asking.signal.aborted) return
      if (!reply.local) this.asked.push({ role: 'user', content: question }, {
        role: 'assistant', content: reply.savedEvidence ? 'Saved sightings shown in the editor.' : reply.answer.slice(0, 1000),
      })
      this.talk.show(reply)
    } catch (error) {
      if (asking.signal.aborted) return
      const { SceneRequestError } = await import('../agents/scene-client.ts')
      this.talk.error(error instanceof SceneRequestError ? error.message : 'Companion can’t be reached. Check the connection and try again.')
    } finally {
      if (this.asking === asking) this.asking = null
    }
  }

  /** One card button. */
  private press(action: EditorAction): void {
    if (action === 'ask') {
      this.openAsk()
      return
    }
    if (action.startsWith('chat-')) {
      this.talk.press(action as ChatAction)
      return
    }
    if (action === 'exit') {
      void this.renderer.xr.getSession()?.end()
      return
    }
    if (action === 'marks') {
      this.showMarks(!this.markerRoot.visible)
      return
    }
    if (action === 'undo') {
      this.undo()
      return
    }
    if (action === 'things' || action === 'prev' || action === 'next') {
      this.view = 'things'
      this.listPage = action === 'things' ? 0 : thingsPage(this.listPage + (action === 'next' ? 1 : -1), this.markers.size)
      this.setStatus(thingsRange(this.listPage, this.markers.size))
      return
    }
    if (action.startsWith('thing:')) {
      this.pickThing(action.slice('thing:'.length))
      return
    }
    const marker = this.selectedMarker()
    if (!marker) {
      // Back from the list or from Ask, with nothing selected.
      this.talk.close()
      this.view = 'home'
      this.setStatus(this.thingsHere())
      return
    }
    if (action === 'done') {
      this.select(null)
    } else if (action === 'back') {
      this.view = 'item'
      this.setStatus(`Selected ${marker.label}.`)
    } else if (action === 'move') {
      this.view = 'move'
      this.setStatus('Hold a pinch or the trigger, move your hand, then let go.')
    } else if (action === 'rename') {
      this.openNames(marker)
    } else {
      const label = action.slice('label:'.length)
      this.view = 'item'
      this.menuGroup = tagGroupIndexOf(label)
      this.menuOpen = true
      if (label === marker.label) this.setStatus(`${label} is already its name.`)
      else this.relabel(marker, label)
    }
  }

  /** One thing of the card's list: selected, and where it is said, since it may be out of sight. */
  private pickThing(thingId: string): void {
    const marker = this.markers.get(thingId)
    if (!marker) return
    this.showMarks(true)
    this.select(thingId)
    if (this.viewer) this.setStatus(`${thingTitle(whereFrom(this.viewer, marker.position))}.`)
  }

  /** The list of names for the selected marker. */
  private openNames(marker: Marker): void {
    this.view = 'rename'
    this.menuGroup = tagGroupIndexOf(marker.label)
    this.menuOpen = true
    this.setStatus('Pick a name.')
  }

  private readThumbstick(hand: number): void {
    const axes = this.inputSources[hand]?.gamepad?.axes
    // gamepad axes[3] is the thumbstick's y: negative pushed up, positive pushed down.
    const { step, latch } = thumbstickStep(axes?.[3] ?? 0, this.latches[hand])
    this.latches[hand] = latch
    if (step !== 0) this.cycleSelected(step)
  }

  private select(thingId: string | null): void {
    this.talk.close()
    const before = this.selectedMarker()
    this.selectedId = thingId
    document.body.dataset['selected'] = thingId ?? ''
    if (before) this.paint(before)
    const marker = this.selectedMarker()
    if (marker) {
      this.paint(marker)
      this.menuGroup = tagGroupIndexOf(marker.label)
      this.menuOpen = true
    }
    this.view = marker ? 'item' : 'home'
    this.setStatus(marker ? `Selected ${marker.label}.` : 'Nothing selected.')
  }

  /** Between the open group's labels and the groups: the thumbstick then steps the other. */
  private toggleMenu(): void {
    const marker = this.selectedMarker()
    if (!marker) return
    this.view = 'item'
    this.menuOpen = !this.menuOpen
    const group = TAG_MENU[this.menuGroup]!.name
    this.setStatus(this.menuOpen
      ? `${group}: thumbstick up or down picks its label for ${marker.label}.`
      : `Group ${group}. Thumbstick up or down for another group; trigger on the marker to open it.`)
  }

  private cycleSelected(step: -1 | 1): void {
    const marker = this.selectedMarker()
    if (!marker) return
    if (!this.menuOpen) {
      this.menuGroup = stepTagGroup(this.menuGroup, step)
      this.setStatus(`Group ${TAG_MENU[this.menuGroup]!.name}. Trigger on the marker to open it.`)
      return
    }
    const next = cycleLabel(marker.label, step, TAG_MENU[this.menuGroup]!.labels)
    if (next !== marker.label) this.relabel(marker, next)
  }

  private relabel(marker: Marker, label: string): void {
    this.paintLabel(marker, label)
    this.commit(marker, 'label', { label }, `Renamed to ${label}.`)
    this.setStatus('Saving…')
  }

  /** A trigger or pinch held on the selected marker, or anywhere after Move: it moves once the hand does. */
  private holdSelected(hand: number, tap: boolean): void {
    const marker = this.selectedMarker()
    if (!marker) return
    const point = this.inputSources[hand]?.gripSpace && this.grips[hand].visible ? 'grip' : 'ray'
    this.grab = { hand, marker, via: 'select', point, start: { ...marker.position }, anchor: null, moving: false, tap, base: this.patches.revision() }
  }

  private beginGrab(hand: number): void {
    const marker = this.selectedMarker()
    // Nothing to move: a squeeze brings the card in front again, as it does the scanner's panel.
    if (!marker) {
      this.card.recenter()
      return
    }
    if (this.grab?.moving) return
    if (!marker.matched) {
      this.setStatus(`Move ${marker.label} in the editor.`)
      return
    }
    const anchor = this.handPosition(hand, 'ray')
    this.grab = { hand, marker, via: 'grip', point: 'ray', start: { ...marker.position }, anchor, moving: true, tap: false, base: this.patches.revision() }
    document.body.dataset['drag'] = 'active'
    this.setStatus(`Moving ${marker.label}. Release grip to save.`)
  }

  /** Carries the held marker as far as the hand has gone since the hold began. */
  private trackGrab(): void {
    const grab = this.grab
    if (!grab) return
    const now = this.handPosition(grab.hand, grab.point)
    if (!grab.anchor) {
      grab.anchor = now
      document.body.dataset['drag'] = 'held'
      return
    }
    if (!grab.marker.matched) return
    if (!grab.moving) {
      if (!dragStarted(grab.anchor, now)) return
      grab.moving = true
      document.body.dataset['drag'] = 'active'
      this.setStatus(`Moving ${grab.marker.label}. Let go to save.`)
    }
    this.placeMarker(grab.marker, draggedTo(grab.start, grab.anchor, now))
  }

  /**
   * Ends a grip or a hold and saves the move as one patch. `sample` takes the hand's pose at this release; `via` ends
   * only a hold of that kind.
   */
  private endGrab(hand: number, sample: boolean, via?: Grab['via']): void {
    const grab = this.grab
    if (!grab || grab.hand !== hand || (via && grab.via !== via)) return
    if (sample) this.trackGrab()
    this.grab = null
    delete document.body.dataset['drag']
    const { marker, start, base } = grab
    if (!grab.moving || distance(start, marker.position) < MIN_MOVE_M) {
      this.placeMarker(marker, start)
      // A save that failed while this marker was held could not draw it then.
      if (this.pendingSaves === 0) this.syncMarkers()
      if (sample && grab.tap && !grab.moving) this.tapSelected(hand)
      return
    }
    this.commit(
      marker, 'move', { transform: { position: { ...marker.position } } },
      `Saved position of ${marker.label}.`,
      base,
    )
    this.setStatus(`Saving the position of ${marker.label}…`)
  }

  /** The trigger or a pinch, let go in place, on the marker already selected. */
  private tapSelected(hand: number): void {
    const marker = this.selectedMarker()
    const source = this.inputSources[hand]
    if (!marker) return
    if (source && hasThumbstick(source)) this.toggleMenu()
    else this.openNames(marker)
  }

  /**
   * Sends one change already drawn on its marker. Changes go out one at a time, in order, each with the revision of the
   * world this page had drawn when it was made (./xr-world-patches.ts): `base` for a hold, the revision drawn when it
   * began. One someone else's change beat draws their change; any other refused one is taken back (takeBack).
   */
  private commit(marker: Marker, change: 'label' | 'move', fields: Pick<ThingPatchBody, 'label' | 'transform'>, doneText: string, base?: number | null): void {
    this.send({ marker, change, undoing: null }, fields, doneText, base)
  }

  /** Takes back the newest change made here. It waits for the saves before it, so it takes back a change that was made. */
  private undo(): void {
    const entry = this.history.at(-1)
    if (!entry || this.pendingSaves > 0) return
    const { marker, change, fields } = entry
    // A cleared name (`label: null`) shows the Thing's own.
    const name = 'label' in fields ? fields.label ?? marker.ownLabel : marker.label
    this.setStatus('Undoing…')
    this.send(
      { marker, change, undoing: entry },
      fields,
      change === 'label' ? `Undone: the name is ${name} again.` : `Undone: ${marker.label} is back where it was.`,
    )
  }

  /**
   * Hands one patch to the saves, which send them one at a time, in order, so each response's world is the state after
   * every earlier edit. Once all are answered the markers are drawn as that world has them (settled), which shows an undo
   * and takes back what was refused.
   */
  private send(sent: Omit<Outgoing, 'key'>, fields: Pick<ThingPatchBody, 'label' | 'transform'>, doneText: string, base?: number | null): void {
    const body: ThingPatchBody = { ...this.patchBase(sent.marker), ...fields }
    const revert = () => this.takeBack(sent.marker)
    this.outgoing.push({ ...sent, key: JSON.stringify(body) })
    this.pendingSaves += 1
    this.patches.save({ body, revert, doneText, base })
    void this.patches.idle().then(() => this.settled())
  }

  private settled(): void {
    this.pendingSaves -= 1
    if (this.pendingSaves > 0) return
    this.outgoing.length = 0
    this.syncMarkers()
  }

  /**
   * Holds and draws `world`: another editor's patch, or the change a refused save lost to (TAM-7). The boxes are drawn as
   * showEdits draws them, and each marker takes its Thing's label and position from the world's patches, as addMarker
   * does, but for what this page's saves change and have not had answered, and the marker a grip is moving. A Thing whose
   * every box a person hid or deleted loses its marker, and one shown again gets it back.
   */
  private redraw(world: WorldProject): void {
    this.world = world
    void this.refreshOverlays(world)
    // The map under the scans follows a world whose Place was placed or moved; it does nothing when neither changed.
    this.mapPlane.setWorld(world)
    this.showEdits()
    for (const thing of world.things ?? []) {
      const marker = this.markers.get(thing.thingId)
      const edit = this.edits.things.get(thing.thingId)!
      if (edit.gone) {
        if (marker && this.grab?.marker !== marker) this.removeMarker(marker)
        continue
      }
      if (!marker) {
        this.addThingMarker(edit, world)
        continue
      }
      const unsaved = this.patches.unsaved(thing.thingId)
      const label = edit.tag.label ?? thing.canonicalLabel
      if (!unsaved.has('label') && label !== marker.label) this.paintLabel(marker, label)
      if (!unsaved.has('transform') && this.grab?.marker !== marker) this.placeMarker(marker, edit.position ?? thing.position)
    }
    this.redrawUnmatched(world)
    this.sceneChanged()
  }

  /**
   * One patch to the world, as the saves send it, whose answer is the world as it then is. Never queued while offline: the
   * markers are drawn from that answer, and a queued write has none, so it is said not to be saved and is taken back. What
   * Undo would put back is read here, before the patch goes out.
   */
  private async post(slug: string, body: string): Promise<Response> {
    const sent = this.takeOutgoing(body)
    const before = sent && { label: this.editOf(sent.marker)?.tag.label, position: this.asSaved(sent.marker)?.position ?? sent.marker.position }
    const response = await fetch(addAccessToken(`/worlds/${encodeURIComponent(slug)}/patches`, this.token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [NO_QUEUE_HEADER]: '1' },
      body,
    })
    if (response.status === 401 || response.status === 403) {
      throw new Error(response.status === 403 ? 'this link can only view' : 'sign in again to edit')
    }
    if (sent && before && response.ok) this.saved(sent, before)
    return response
  }

  /** The change a patch being sent is, found by its content: a save dropped for a conflict never goes out. */
  private takeOutgoing(text: string): Outgoing | null {
    const fields = JSON.parse(text) as Record<string, unknown>
    delete fields['baseRevision']
    const key = JSON.stringify(fields)
    const at = this.outgoing.findIndex((candidate) => candidate.key === key)
    return at === -1 ? null : this.outgoing.splice(at, 1)[0]!
  }

  /** A patch the server stored: a change joins the history, and an undo takes the change it undid out of it. */
  private saved(sent: Outgoing, before: { label: string | undefined; position: Vec3 }): void {
    if (sent.undoing) {
      if (this.history.at(-1) === sent.undoing) this.history.pop()
      return
    }
    this.history.push({ marker: sent.marker, change: sent.change, fields: undoFields(sent.change, before) })
    if (this.history.length > HISTORY_LIMIT) this.history.shift()
  }

  private patchBase(marker: Marker): Pick<ThingPatchBody, 'scope' | 'scanId' | 'targetId' | 'originTargetId'> {
    if (!marker.matched) return { scope: 'object', scanId: marker.scanId, targetId: marker.thingId }
    return {
      scope: 'thing',
      scanId: marker.scanId,
      targetId: marker.thingId,
      originTargetId: marker.originTargetId,
    }
  }

  private async loadWorld(path: string): Promise<WorldProject> {
    const response = await fetch(addAccessToken(path, this.token))
    if (!response.ok) throw new Error(`the Scan server answered ${response.status}`)
    return await response.json() as WorldProject
  }

  /** A read that may fail: null when the server cannot be asked. */
  private async readJson<T>(path: string): Promise<T | null> {
    try {
      const response = await fetch(addAccessToken(path, this.token))
      return response.ok ? await response.json() as T : null
    } catch {
      return null
    }
  }

  /** A Place or patch reload may have moved, hidden or detached the anchor. */
  private async refreshOverlays(world: WorldProject, force = false) {
    const generation = ++this.overlayGeneration
    this.overlays?.dispose()
    this.overlays = null
    if (!force && !world.sceneGraphSummary?.annotations) return
    const graph = await this.readJson<SceneGraph>(`/worlds/${encodeURIComponent(world.shareSlug)}/scene-graph`)
    if (generation !== this.overlayGeneration || graph?.frame !== 'scene') return
    world.sceneGraphSummary = { revision: graph.revision, annotations: graph.annotations.length }
    this.overlays = sceneCards(savedOverlays(graph))
    this.scene.add(this.overlays.group)
  }

  /** How this page may read scans, as it knows it (./world-rules.ts). */
  private scanAccess(): ScanAccess {
    return { worldSlug: this.world?.shareSlug ?? '', linkToken: this.token !== '', scansRefused: this.scansRefused }
  }

  /** GET a scan's file with the page's token: through the Place for a link holder that `/scans` refuses (./world-rules.ts). */
  private fetchScanFile(path: string): Promise<Response> {
    return requestScanFile(path, (through) => fetch(addAccessToken(through, this.token)), () => this.scanAccess(), () => { this.scansRefused = true })
  }

  private async loadScan(scan: ScanManifest): Promise<void> {
    const root = new THREE.Group()
    root.name = scan.name || scan.filename
    applyLocalToWorld(root, scan.localToWorld)
    // In the scene before its GLB arrives: the scan's layers hang under the same root, and are drawn without the GLB. Its
    // layers are listed by the name it goes by (shownScanName): one with no name of its own by its room, not its session id.
    this.scanRoots.add(root)
    const name = shownScanName(scan, aboutScanName(scan, this.world?.editPatches, this.placeAreas), scan.name ? null : scan.filename)
    void this.layers.addScan({ ...scan, name }, root)
    // The GLB the desktop editor shows at full quality, by the same rule (./world-rules.ts), and with the token on both
    // requests like every other this page makes.
    // A link holder with no session is refused by /scans/*: the link's token reads the scan's files through the Place instead.
    const source = await readScanSource(
      scan,
      (path) => fetch(addAccessToken(path, this.token)),
      () => this.scanAccess(),
    )
    if (source.scansRefused) this.scansRefused = true
    const gltf = await this.loader.loadAsync(addAccessToken(source.glbPath, this.token))
    // The scan's LiDAR depth layer (up to a million camera-coloured points) starts hidden everywhere: so it is left out of the
    // room here, as the editor leaves it out until someone turns it on.
    hideDepthLayer(gltf.scene)
    root.add(gltf.scene)
    // Its switch, when the scan has one, is among the scan layers' (./xr-scan-layers.ts), under the same name as its others.
    this.layers.addPhonePoints({ ...scan, name }, gltf.scene)
    this.roots.set(scan.scanId, root)
    this.editBoxes(scan.scanId, root)
  }

  /** What a person did, as the world now has it, on the boxes of every loaded scan. */
  private showEdits(): void {
    if (!this.world) return
    this.edits = resolveEdits(this.world, this.world.scans ?? [])
    for (const [scanId, root] of this.roots) this.editBoxes(scanId, root)
  }

  /** Hides the boxes of one scan a person hid or deleted, and stands the moved ones where they were put. */
  private editBoxes(scanId: string, root: THREE.Object3D): void {
    for (const { objectId, node } of boxesOf(root)) {
      const edit = this.edits.objects.get(objectKey(scanId, objectId))
      node.visible = !edit?.hidden
      if (edit?.position) standAt(node, centreOf(node), edit.position)
    }
  }

  /** What a person did to a marker's thing. */
  private editOf(marker: Marker): ResolvedThing | ResolvedObject | undefined {
    return marker.matched ? this.edits.things.get(marker.thingId) : this.edits.objects.get(objectKey(marker.scanId, marker.thingId))
  }

  /** A marker's Thing as the world the server last answered with has it. */
  private asSaved(marker: Marker): { label: string; position: Vec3 } | null {
    if (!marker.matched) return { label: this.editOf(marker)?.tag.label ?? marker.ownLabel, position: marker.position }
    const edit = this.edits.things.get(marker.thingId)
    return edit ? { label: edit.tag.label ?? edit.thing.canonicalLabel, position: edit.position ?? edit.thing.position } : null
  }

  /** One marker as saved, unless a hand holds it. */
  private syncMarker(marker: Marker): void {
    const saved = this.asSaved(marker)
    if (!saved || this.grab?.marker === marker) return
    this.placeMarker(marker, saved.position)
    if (saved.label !== marker.label) this.paintLabel(marker, saved.label)
  }

  /** Every marker as saved, but the one in a hand. */
  private syncMarkers(): void {
    for (const marker of this.markers.values()) this.syncMarker(marker)
  }

  /** A change the server refused comes off its marker; while later changes wait, that is left to settled, which keeps one that did save. */
  private takeBack(marker: Marker): void {
    if (this.pendingSaves <= 1) this.syncMarker(marker)
  }

  /** The page of questions or answers the card shows, or undefined outside Ask. */
  private get askPage() {
    return this.view === 'ask' ? this.talk.read(this.card.measure) : undefined
  }

  private cardState(): EditorCardState {
    const marker = this.selectedMarker()
    return {
      view: marker || this.view === 'things' || this.view === 'ask' ? this.view : 'home',
      conversation: this.askPage,
      place: this.world?.name ?? 'Headset editor',
      things: this.markers.size,
      marksVisible: this.marksButton.hidden ? undefined : this.markerRoot.visible,
      list: this.view === 'things' ? thingsByName([...this.markers.values()].map(({ thingId, label }) => ({ id: thingId, label }))) : [],
      page: this.listPage,
      loadNote: this.loadNote,
      label: marker?.label ?? null,
      canMove: marker?.matched ?? false,
      group: marker ? TAG_MENU[this.menuGroup]!.name : null,
      choosingGroup: marker !== null && !this.menuOpen,
      status: this.status.text,
      tone: this.status.tone,
      canUndo: this.history.length > 0 && this.pendingSaves === 0,
      thumbstick: this.inputSources.some((source) => source !== null && hasThumbstick(source)),
    }
  }

  /** What tests/mock-xr-world.spec.ts reads: the markers, each scan's boxes as they are drawn, and the card. */
  testHook() {
    return {
      preview: (points: [number, number, number][]) => ({
        camera: this.preview.position.toArray(),
        target: this.controls.target.toArray(),
        marks: this.markerRoot.visible,
        grid: this.grid.visible,
        names: [...this.markers.values()].map(({ sprite }) => ({
          visible: sprite.visible, physical: sprite.material.sizeAttenuation, width: sprite.scale.x,
        })),
        projected: points.map(point => new THREE.Vector3(...point).project(this.preview).toArray()),
      }),
      overlays: () => this.overlays?.group.children.map(child => child.position.toArray()) ?? [],
      markers: () => [...this.markers.values()].map(({ thingId, label, position, scanId, originTargetId }) =>
        ({ thingId, label, position: { ...position }, scanId, originTargetId: originTargetId ?? null })),
      boxes: () => (this.world?.scans ?? []).flatMap((scan) => {
        const root = this.roots.get(scan.scanId)
        return root ? boxesOf(root).map(({ objectId, node }) => ({ scan: root.name, objectId, visible: node.visible, at: centreOf(node).toArray() })) : []
      }),
      card: () => {
        const state = this.cardState()
        return {
          view: state.view,
          title: editorText(state).title,
          says: editorText(state).hints,
          status: state.status,
          tone: state.tone,
          buttons: editorButtons(state).map((button) => ({
            action: button.action,
            enabled: button.enabled,
            current: button.current,
            at: this.card.centreOf(button),
          })),
        }
      },
    }
  }

  /**
   * The things no Thing stands for, as Home and the Room page list them: matching has not run in most Places, and without
   * these the page would say there is nothing in them.
   */
  private async addUnmatched(world: WorldProject): Promise<void> {
    const rows = readInventory(await this.readJson(`/worlds/${encodeURIComponent(world.shareSlug)}/inventory`)) ?? []
    const things = new Set((world.things ?? []).map((thing) => thing.thingId))
    for (const { id, label, position, scanId } of rows) {
      if (position && !things.has(id)) this.addMarker({ thingId: id, scanId, originTargetId: undefined, matched: false, ownLabel: label, position }, label)
    }
  }

  /** After another editor's change: an unmatched thing hidden, or a Thing by now, loses its marker; a renamed one shows its name. */
  private redrawUnmatched(world: WorldProject): void {
    const claimed = new Set((world.thingObservations ?? []).map((seen) => objectKey(seen.scanId, seen.targetId)))
    for (const marker of [...this.markers.values()].filter((each) => !each.matched)) {
      const key = objectKey(marker.scanId, marker.thingId)
      if (this.edits.objects.get(key)?.hidden || claimed.has(key)) this.removeMarker(marker)
      else if (!this.patches.unsaved(marker.thingId).has('label')) this.syncMarker(marker)
    }
  }

  /** A Thing's marker, written against its latest sighting's scan. */
  private addThingMarker(edit: ResolvedThing, world: WorldProject): void {
    const observations = world.thingObservations ?? []
    const { thing } = edit
    const seen = latestSighting(edit.sightings) ?? observations.find((observation) => observation.thingId === thing.thingId)
    this.addMarker({
      thingId: thing.thingId,
      scanId: seen?.scanId ?? thing.lastSeenScanId,
      originTargetId: seen?.targetId,
      matched: true,
      ownLabel: thing.canonicalLabel,
      position: edit.position ?? thing.position,
    }, edit.tag.label ?? thing.canonicalLabel)
  }

  private removeMarker(marker: Marker): void {
    this.markerRoot.remove(marker.group)
    marker.sphere.geometry.dispose()
    marker.sphere.material.dispose()
    marker.sprite.material.dispose()
    marker.labelTexture.dispose()
    this.markers.delete(marker.thingId)
    this.pickables.splice(0, this.pickables.length, ...this.pickables.filter((object) => object !== marker.sphere && object !== marker.sprite))
    this.history.splice(0, this.history.length, ...this.history.filter((entry) => entry.marker !== marker))
    if (this.hoveredId === marker.thingId) this.hoveredId = null
    if (this.selectedId === marker.thingId) this.select(null)
  }

  private addMarker(of: Pick<Marker, 'thingId' | 'scanId' | 'originTargetId' | 'matched' | 'ownLabel' | 'position'>, label: string): void {
    const group = new THREE.Group()
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(MARKER_RADIUS_M, 20, 14),
      new THREE.MeshStandardMaterial({ color: IDLE_COLOR, emissive: IDLE_GLOW, roughness: 0.5 }),
    )
    sphere.userData['thingId'] = of.thingId
    group.add(sphere)

    // Drawn at twice the on-screen size, so the text stays sharp when the sprite is seen up close in VR.
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 192
    const labelTexture = new THREE.CanvasTexture(canvas)
    labelTexture.colorSpace = THREE.SRGBColorSpace
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture, transparent: true, depthWrite: false }))
    sprite.scale.set(0.5, 0.5 / NAME_ASPECT, 1)
    sprite.position.set(0, 0.17, 0)
    sprite.userData['thingId'] = of.thingId
    group.add(sprite)
    this.markerRoot.add(group)

    const marker: Marker = {
      ...of,
      label,
      group,
      sphere,
      sprite,
      canvas,
      labelTexture,
    }
    this.markers.set(of.thingId, marker)
    this.pickables.push(sphere, sprite)
    this.placeMarker(marker, of.position)
    this.paint(marker)
  }

  private placeMarker(marker: Marker, position: Vec3): void {
    marker.position = { x: position.x, y: position.y, z: position.z }
    marker.group.position.set(position.x, position.y, position.z)
  }

  private paintLabel(marker: Marker, label: string): void {
    marker.label = label
    this.drawName(marker)
  }

  /** A marker's name, on a stripe of its label's colour, framed while it is selected. */
  private drawName(marker: Marker): void {
    const context = marker.canvas.getContext('2d')
    if (context) {
      const { width, height } = marker.canvas
      context.clearRect(0, 0, width, height)
      context.fillStyle = 'rgba(4, 22, 32, 0.9)'
      context.fillRect(0, 0, width, height)
      context.fillStyle = categoryColor(marker.label)
      context.fillRect(0, height - 24, width, 24)
      if (marker.thingId === this.selectedId) {
        context.lineWidth = 16
        context.strokeStyle = '#ffd166'
        context.strokeRect(8, 8, width - 16, height - 16)
      }
      context.fillStyle = '#eff0f0'
      const font = (px: number) => `600 ${px}px "Avenir Next", "Helvetica Neue", Arial, sans-serif`
      context.font = font(88)
      // A long name is drawn smaller rather than cut off at the sides.
      const name = thingTitle(marker.label)
      const wide = context.measureText(name).width
      if (wide > width - 56) context.font = font(Math.floor((88 * (width - 56)) / wide))
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(name, width / 2, height / 2 - 8)
    }
    marker.labelTexture.needsUpdate = true
  }

  private paint(marker: Marker): void {
    const selected = marker.thingId === this.selectedId
    marker.sphere.material.color.setHex(selected ? SELECTED_COLOR : IDLE_COLOR)
    marker.sphere.scale.setScalar(selected ? SELECTED_SCALE : 1)
    this.drawName(marker)
  }

  /** Lights the marker a ray is on, so a person can see what a select will take. */
  private setHover(thingId: string | null): void {
    if (thingId === this.hoveredId) return
    this.markers.get(this.hoveredId ?? '')?.sphere.material.emissive.setHex(IDLE_GLOW)
    this.markers.get(thingId ?? '')?.sphere.material.emissive.setHex(HOVER_GLOW)
    this.hoveredId = thingId
  }

  private selectedMarker(): Marker | null {
    return this.selectedId ? this.markers.get(this.selectedId) ?? null : null
  }

  /** Where the hand is in the scene, which is the Place frame the markers use: its grip, or its ray's origin. */
  private handPosition(hand: number, point: Grab['point']): Vec3 {
    const space = point === 'grip' ? this.grips[hand] : this.controllers[hand]
    space.updateMatrixWorld(true)
    const position = new THREE.Vector3().setFromMatrixPosition(space.matrixWorld)
    return { x: position.x, y: position.y, z: position.z }
  }

  /** Visibility is local display state. The scene frame, layers, patches and exports do not change. */
  private showMarks(visible: boolean): void {
    if (!visible && (this.marksButton.hidden || this.grab)) return
    if (!visible && this.selectedId) this.select(null)
    this.grid.visible = this.markerRoot.visible = visible
    this.marksButton.textContent = visible ? 'Hide marks' : 'Show marks'
    if (!visible) this.setHover(null)
  }

  /** Do not frame geometry hidden by edits or an inactive LiDAR/splat layer. */
  private scanBounds(): THREE.Box3 {
    this.scanRoots.updateWorldMatrix(true, true)
    const box = new THREE.Box3()
    const part = new THREE.Box3()
    this.scanRoots.traverseVisible(node => {
      if (!(node instanceof THREE.Mesh || node instanceof THREE.Points || node instanceof THREE.Line)) return
      const source = node instanceof THREE.InstancedMesh ? node : node.geometry
      if (!source.boundingBox) source.computeBoundingBox()
      if (!source.boundingBox || source.boundingBox.isEmpty()) return
      part.copy(source.boundingBox).applyMatrix4(node.matrixWorld)
      if ([...part.min.toArray(), ...part.max.toArray()].every(Number.isFinite)) box.union(part)
    })
    return box
  }

  /** Nameplates should still be legible across a room on a phone. Keep physical sizes in the headset. */
  private sizeNamesForView(previewHeight?: number): void {
    const immersive = !previewHeight
    const height = previewHeight ? 2 * Math.tan(this.preview.fov * Math.PI / 360) * NAME_HEIGHT / previewHeight : 0.5 / NAME_ASPECT
    for (const { sprite } of this.markers.values()) {
      if (sprite.material.sizeAttenuation !== immersive) {
        sprite.material.sizeAttenuation = immersive
        sprite.material.depthTest = immersive
        sprite.material.needsUpdate = true
      }
      sprite.scale.set(height * NAME_ASPECT, height, 1)
      sprite.center.set(0.5, immersive ? 0.5 : 0)
      sprite.visible = true
    }
  }

  /** Prefer a name above its dot. If two labels overlap, try below, then leave just the dot. */
  private layoutPreviewNames(): void {
    if (this.renderer.xr.isPresenting || !this.markers.size) return
    const { x: width, y: height } = this.renderer.getSize(new THREE.Vector2())
    this.preview.updateMatrixWorld()
    const point = new THREE.Vector3()
    const occupied = new Map<number, { x: number; top: number }>()
    // Each cell holds at most one name. Only its eight neighbours can overlap it.
    const cellWidth = Math.ceil(NAME_WIDTH) + 2
    const cellHeight = NAME_HEIGHT + 2
    const stride = Math.ceil(width / cellWidth) + 2
    for (const { sprite } of this.markers.values()) {
      sprite.getWorldPosition(point).project(this.preview)
      sprite.visible = false
      if (Math.abs(point.z) > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1) continue
      const anchor = (1 + point.x) * width / 2
      const x = Math.max(NAME_WIDTH / 2, Math.min(width - NAME_WIDTH / 2, anchor))
      const y = (1 - point.y) * height / 2
      for (const offset of [-NAME_HEIGHT, 10]) {
        const top = y + offset
        if (top < 0 || top + NAME_HEIGHT > height) continue
        const cell = Math.floor(top / cellHeight) * stride + Math.floor(x / cellWidth)
        let overlap = false
        for (let row = -1; row <= 1; row++) {
          for (let col = -1; col <= 1; col++) {
            const other = occupied.get(cell + row * stride + col)
            if (other && Math.abs(x - other.x) < cellWidth && Math.abs(top - other.top) < cellHeight) overlap = true
          }
        }
        if (overlap) continue
        occupied.set(cell, { x, top })
        sprite.center.set(0.5 + (anchor - x) / NAME_WIDTH, 1 + offset / NAME_HEIGHT)
        sprite.visible = true
        break
      }
    }
  }

  private sceneChanged(): void {
    if (!this.previewReady) return
    const bounds = this.scanBounds()
    const empty = bounds.isEmpty()
    this.marksButton.hidden = empty
    if (empty) this.showMarks(true)
    this.viewBar.hidden = empty && !this.markers.size
    this.resize(bounds)
  }

  private fitPreview(view: 'fit' | 'top', animate = true, bounds = this.scanBounds()): void {
    if (this.renderer.xr.isPresenting) return
    if (this.markerRoot.visible) bounds.expandByObject(this.markerRoot)
    if (bounds.isEmpty()) return
    this.framing = view
    // Drain the last orbit delta so a pinch just before Fit cannot pull the new view away.
    this.controls.enableDamping = false
    this.controls.update()
    this.controls.enableDamping = true
    const box = { min: bounds.min.toArray(), max: bounds.max.toArray() }
    const lens = { fovDeg: this.preview.fov, aspect: this.preview.aspect }
    this.glide.to(view === 'top' ? fitPose(box, lens, { x: 0, z: -1 }, FROM_ABOVE_DEG) : fitPose(box, lens))
    if (!animate) this.glide.finish()
    this.controls.update()
  }

  private resize(bounds?: THREE.Box3): void {
    if (this.renderer.xr.isPresenting) return
    const { clientWidth: width, clientHeight: height } = this.stage
    if (!width || !height) return
    const size = this.renderer.getSize(new THREE.Vector2())
    if (width !== size.x || height !== size.y) this.renderer.setSize(width, height, false)
    this.sizeNamesForView(height)
    this.preview.aspect = width / height
    this.preview.updateProjectionMatrix()
    if (this.previewReady && this.framing !== 'manual') this.fitPreview(this.framing, false, bounds)
    this.layoutPreviewNames()
  }

  private setStatus(text: string, tone: 'info' | 'error' = 'info'): void {
    this.status = { text, tone }
    this.statusEl.textContent = text
    this.statusEl.dataset['tone'] = tone
  }
}

// ─── The page ───────────────────────────────────────────────────────────────

/** The page's own parts, which do not need WebGL: the help's icons and the way to the flat editor. */
function dressPage(): void {
  for (const slot of document.querySelectorAll<HTMLElement>('[data-icon]')) {
    // The icon set's own markup (src/ui/icons.ts), named by this page: no data.
    slot.innerHTML = icon(slot.dataset['icon'] as IconName)
  }
  const flat = document.getElementById('flat-editor') as HTMLAnchorElement | null
  if (!flat) return
  // The same world and the same access as this page, on the editor that works with a mouse or a finger.
  const query = new URLSearchParams(location.search)
  query.delete('mock')
  const search = query.toString()
  flat.href = `/viewer.html${search ? `?${search}` : ''}`
}

function reportFailure(message: string): void {
  const statusEl = document.getElementById('xr-status')
  if (!statusEl) return
  statusEl.textContent = message
  statusEl.dataset['tone'] = 'error'
}

async function boot(): Promise<void> {
  dressPage()
  // The emulator goes in before the renderer is built: three reads the XRWebGLBinding global when a
  // WebXR manager is constructed, and the emulator changes that global. src/main.ts does the same.
  // Dev builds only, like the desktop editor's ?mock=editor hooks: import.meta.env.DEV is a build-time
  // constant, so a production bundle drops this branch and the emulator with it (FN-095).
  const mocked = import.meta.env.DEV && new URLSearchParams(location.search).get('mock') === 'webxr'
  if (mocked) {
    const emulation = await import('../test/webxr-emulation')
    await emulation.installWebXREmulation()
  }
  const editor = new HeadsetWorldEditor()
  if (mocked) (window as unknown as { __xrWorldTest: unknown }).__xrWorldTest = editor.testHook()
  await editor.start()
}

// A page of the app: it holds the run open, and deletes the camera frames an earlier run kept (../capture/held-frames.ts).
void forgetFramesFromBeforeLaunch().then(sayFramesFromBeforeLaunch)
boot().catch((error: unknown) => {
  reportFailure(`This browser cannot run the headset editor (${errorMessage(error)}).`)
})
