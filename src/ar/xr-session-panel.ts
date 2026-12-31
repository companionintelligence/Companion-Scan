/**
 * The in-session panel (wave 19, 0002): the scanner's controls inside a headset's immersive session.
 *
 * The page HUD can disappear when a headset session has no `dom-overlay`. PICO Browser can keep its own
 * window visible instead. This panel is drawn in the session itself, world-locked in front of where it began. It
 * shows the scanner's own status and offers its own controls, and a controller's trigger or a hand's pinch (WebXR's
 * `select`) on a button presses the matching control on the page: `#stream-btn` to start or stop the scan,
 * `#capture-btn` to capture, `#panel-export-glb-btn` to export, and the keyframe consent dialog's own answers when that
 * question is open. So consent, busy guards, streaming and the export stay exactly the scanner's (ADR 0001); the panel
 * adds no path of its own for them. A control it presses is marked as pressed from the headset while its click runs
 * (pressedByXrPanel), so the export does not stop at a confirm() the page cannot show inside the session. It reads the
 * consent question's words from the open dialog itself, so it shows what the page would, and imports none of the
 * consent modules, which only `main.ts` may (tests/unit/node/wp-15b-keyframe-controller.test.ts). A squeeze brings the
 * card back in front. When the camera HUD is available, the card mirrors the walk's timer, Things, coach and map.
 * More holds the photo and export controls. A card left behind returns automatically after a sustained turn.
 *
 * With the room the headset knows (the provider's `sceneGraph`, ./xr-scene.ts) it also:
 *  - counts its planes, meshes and objects, and says whether the camera is recording;
 *  - offers Set up room while the runtime can run its room setup, and calls `startRoomSetup()` on the press (the only
 *    way it is ever started: never on its own);
 *  - offers Add a thing, on the one tag menu (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket 0004): a grid
 *    of the things that have a name, and More for the menu's groups. One press picks what to place. A dot shows where the
 *    pointer ray meets the room, and a trigger or a pinch aimed at the room places it there, filed under its group's
 *    category. A thumbstick flick turns the groups' pages, or swaps what is being placed for the next one. The panel only says so (`dispatchAddManualTag`, src/shared/scan-events.ts); src/main.ts adds the tag to
 *    the scan, as it adds one the page's own Add a thing places.
 *
 * It shows when the session was granted no `dom-overlay`; `?xrpanel=on` or `?xrpanel=off` overrides that. Under `?mock=`
 * its state is on `window.__xrSessionPanel` for the Playwright spec (tests/mock-webxr-session-panel.spec.ts).
 */
import * as THREE from 'three'
import { paintGlass, paintKey, paintWell, ALERT_INK } from './xr-panel-glass.ts'
import { drawWalk, readWalk, walkLabels } from './xr-walk-hud.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { LUCIDE_STROKE, type LucideName } from '../ui/icons.ts'
import {
  buttonAt,
  cameraLine,
  GROUP_PAGES,
  GROUPS_PER_PAGE,
  NAMED_THINGS,
  PANEL_PX,
  PANEL_SIZE_M,
  panelButtons,
  panelLines,
  panelPlacement,
  panelPointToWorld,
  panelTextArea,
  pickName,
  rayPanelHit,
} from './xr-panel-layout.ts'
import type { PanelAction, PanelButton, PanelCameraState, PanelPlacement, PanelScene, PanelState, PanelTag, PanelWalk } from './xr-panel-layout.ts'
import type { SceneCapability, SceneMeshGeometry } from './provider.ts'
import type { SceneGraphSummary } from '../world/types.ts'
import { rotateVector } from './xr-camera-model.ts'
import { floorHit, floorMark, MIN_SYNC_DISTANCE_M, rememberFloorMark } from './floor-mark.ts'
import { XrWalkTags } from './xr-walk-tags.ts'
import { conversation, type ChatAction } from './xr-conversation.ts'
import { pinches } from './walk-focus.ts'
import { castSceneRay, type SceneRayHit } from '../spatial/scene-raycast.ts'
import { dispatchAddManualTag, type AddManualTagDetail } from '../shared/scan-events.ts'
import { OTHER_LABEL, TAG_MENU } from '../shared/thing-categories.ts'
import { parseDebugFlags } from '../shared/debug-flags.ts'
import { XR_CARD_KEY } from '../shared/xr-card.ts'
import { thingTitle } from '../ui/fp/walk-copy.ts'
import { cycleLabel, stepTagGroup, tagGroupIndexOf, thumbstickStep, type StickLatch } from '../viewer/xr-world-model.ts'

/** Whether a session gets the panel: no `dom-overlay`, unless the address says otherwise. */
export function shouldShowSessionPanel(session: Pick<XRSession, 'domOverlayState'>, search: string): boolean {
  const forced = new URLSearchParams(search).get('xrpanel')
  if (forced === 'on') return true
  if (forced === 'off') return false
  return !session.domOverlayState
}

/** The page element each page action presses. The other actions are the panel's own. */
const ACTION_TARGET: Partial<Record<PanelAction, string>> = {
  'toggle-scan': 'stream-btn',
  capture: 'capture-btn',
  'consent-allow': 'keyframe-consent-allow',
  'consent-decline': 'keyframe-consent-decline',
  export: 'panel-export-glb-btn',
}

/**
 * The mark (`data-xr-panel-press`) a page control carries while the panel presses it: from just before its click() to
 * just after, so every click handler sees it until its first await. The press was made inside the immersive session,
 * where the page is not shown, so a handler must not ask a question the page draws itself: a `window.confirm()` can be
 * neither seen nor answered there (the export's low-quality question in src/main.ts).
 */
const PANEL_PRESS_KEY = 'xrPanelPress'

/** Whether `control` is being pressed by the headset panel now, read inside one of its click handlers. */
export function pressedByXrPanel(control: Element | null | undefined): boolean {
  return (control as HTMLElement | null | undefined)?.dataset?.[PANEL_PRESS_KEY] === 'true'
}

/** How often the panel re-reads the page's state, in ms. Untuned: a status changes at most a few times a second. */
const READ_EVERY_MS = 200
/** How long a pointer ray is drawn when it misses the card, in metres. */
const RAY_LENGTH_M = 1.5
/**
 * How often the aim of Add a thing is cast into the room, in ms (a cast tests every triangle of the room mesh, so not every
 * frame), and how often the room it is cast against is read again.
 */
const AIM_EVERY_MS = 100
const SCENE_SNAPSHOT_EVERY_MS = 1_000
/** How long a note of the panel's own stays on the card, in ms. */
const NOTE_MS = 4_000
/** The dot that shows where Add a thing would place, metres. */
const AIM_DOT_RADIUS_M = 0.025

export interface SessionPanelOptions {
  /** Offer the visible PICO window a reversible way to hide the duplicate card. */
  offerWindowControls?: boolean
  /** The session's reference space, read each time: the provider sets it after the session starts. */
  refSpace: () => XRReferenceSpace | null
  /** What a keyframe's pose is, for the panel's last line. */
  describePose: () => string
  /** The room the runtime knows, read each time, or null where there is none. Omitted: none. */
  sceneGraph?: () => SceneCapability | null
  /** The companion camera stream at an XR frame time (ms). Omitted: no camera line. */
  camera?: (timeMs: number) => PanelCameraState
  doc?: Document
}

/** What `window.__xrSessionPanel` holds under `?mock=`. */
export interface SessionPanelTestState {
  placed: boolean
  placement: PanelPlacement | null
  state: PanelState
  buttons: Array<PanelButton & { world: { x: number; y: number; z: number } | null }>
  pressed: PanelAction[]
  /** The tags Add a thing has placed, as it dispatched them. */
  tabs: ReturnType<XrWalkTags['state']>
  tags: AddManualTagDetail[]
  /** Where the Add a thing ray meets the room now, or null. */
  aim: { x: number; y: number; z: number } | null
}

declare global {
  interface Window {
    __xrSessionPanel?: SessionPanelTestState
  }
}

export class XrSessionPanel {
  private readonly scene: THREE.Scene
  private readonly session: XRSession
  private readonly opts: SessionPanelOptions
  private readonly doc: Document
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly texture: THREE.CanvasTexture
  private readonly mesh: THREE.Mesh
  private readonly aimDot: THREE.Mesh
  private readonly syncOrigin = new THREE.Mesh(
    new THREE.RingGeometry(.055, .075, 40),
    new THREE.MeshBasicMaterial({ color: 0x69c0ff, depthTest: false, depthWrite: false, side: THREE.DoubleSide }),
  )
  private readonly syncTarget = new THREE.Mesh(this.syncOrigin.geometry, this.syncOrigin.material.clone())
  private readonly syncDirection = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ depthTest: false, depthWrite: false }),
  )
  private readonly rays = new Map<XRInputSource, THREE.Line>()
  private readonly sticks = new Map<XRInputSource, StickLatch>()
  private placement: PanelPlacement | null = null
  private recenter = false
  private windowOnly = false
  private windowSwitch: HTMLButtonElement | null = null
  private state: PanelState
  private drawnKey = ''
  private drawnButtons: PanelButton[] = []
  private hover: PanelAction | null = null
  private lastReadMs = -Infinity
  private lastFrameMs = 0
  private readonly pressed: PanelAction[] = []
  private readonly walkTags: XrWalkTags
  private readonly tagsPlaced: AddManualTagDetail[] = []
  private readonly removeListeners: Array<() => void> = []
  private readonly testHook: boolean
  /**
   * Add a thing: on, the grid it is on, the label it places (null until one is picked) and that label's TAG_MENU group,
   * the input that last aimed, and where its ray meets the room.
   */
  private walkPage: PanelWalk['page'] = 'walk'
  private chat: ReturnType<typeof conversation>
  private fromAsk = false
  private thingPage = 0
  private thingLabels: string[] = []
  private lastThingsMs = -Infinity
  private lastMap: SVGSVGElement | null = null
  private walkMap: SVGSVGElement | null = null
  private awaySince: number | null = null
  private tagging = false
  private syncing = false
  private readonly debug: boolean
  private syncedEpoch: number | null = null
  private floorAim: ReturnType<typeof floorHit> = null
  private origin: ReturnType<typeof floorHit> = null
  private leaving = false

  /** The provider must not call session.end() again when this request fires the end event. */
  get finishing(): boolean { return this.leaving }
  private tagGroup = 0
  private tagLabel: string | null = null
  private tagGrid: PanelTag['grid'] = 'things'
  private groupPage = 0
  private aimSource: XRInputSource | null = null
  private aim: SceneRayHit | null = null
  private lastAimMs = -Infinity
  /** The room as last read for aiming, and the one lookup its meshes are read through (a stable function keeps the raycast's cache). */
  private snapshot: SceneGraphSummary | null = null
  private snapshotAtMs = -Infinity
  private readonly meshLookup = (id: string): SceneMeshGeometry | null => this.opts.sceneGraph?.()?.meshGeometry(id) ?? null
  private roomSetup: 'asked' | 'started' | 'refused' | null = null
  private note: { text: string; untilMs: number } | null = null

  // Plain fields, not parameter properties: Node runs this file by stripping its types, in the unit tests that load the
  // provider, and stripping cannot express a parameter property.
  constructor(scene: THREE.Scene, session: XRSession, opts: SessionPanelOptions) {
    this.scene = scene
    this.session = session
    this.opts = opts
    this.doc = opts.doc ?? document
    this.walkTags = new XrWalkTags(scene, this.doc)
    this.canvas = this.doc.createElement('canvas')
    this.canvas.width = PANEL_PX.width
    this.canvas.height = PANEL_PX.height
    // Null where there is no 2-D canvas (a stand-in document in a unit test): the card is then blank, and the buttons work.
    this.ctx = typeof this.canvas.getContext === 'function' ? this.canvas.getContext('2d') : null
    this.texture = new THREE.CanvasTexture(this.canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    const material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      // Always readable over the passthrough and anything else the scene draws.
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_SIZE_M.width, PANEL_SIZE_M.height), material)
    this.mesh.name = 'xr session panel'
    this.mesh.renderOrder = 1000
    this.mesh.visible = false
    this.scene.add(this.mesh)
    this.aimDot = new THREE.Mesh(
      new THREE.SphereGeometry(AIM_DOT_RADIUS_M, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffc857, depthTest: false, depthWrite: false }),
    )
    this.aimDot.name = 'xr session panel aim'
    this.aimDot.renderOrder = 1002
    this.aimDot.visible = false
    this.scene.add(this.aimDot)
    this.syncOrigin.name = 'sync origin'
    this.syncDirection.name = 'sync direction'
    this.syncTarget.name = 'sync target'
    this.syncOrigin.rotation.x = this.syncTarget.rotation.x = -Math.PI / 2
    this.syncDirection.frustumCulled = false
    for (const guide of [this.syncOrigin, this.syncTarget, this.syncDirection]) {
      guide.visible = false
      guide.renderOrder = 999
      this.scene.add(guide)
    }
    this.debug = parseDebugFlags(globalThis.location?.search ?? '').length > 0
    if (this.doc.documentElement?.dataset) this.doc.documentElement.dataset[XR_CARD_KEY] = 'true'
    this.state = this.readState()
    this.testHook = new URLSearchParams(globalThis.location?.search ?? '').has('mock')

    const onSelect = (event: Event) => this.onSelect(event as XRInputSourceEvent)
    const onVisibility = () => {
      if (session.visibilityState !== 'visible') {
        conversation(this.doc.getElementById('camera-hud'))?.trackingLost()
        this.closeChat()
      }
    }
    const onSqueeze = () => {
      // Recover the card if the wearer moves or dismisses the browser window.
      this.setWindowOnly(false)
      this.recenter = true
    }
    session.addEventListener('select', onSelect)
    session.addEventListener('visibilitychange', onVisibility)
    session.addEventListener('squeeze', onSqueeze)
    this.removeListeners.push(
      () => session.removeEventListener('select', onSelect),
      () => session.removeEventListener('visibilitychange', onVisibility),
      () => session.removeEventListener('squeeze', onSqueeze),
    )
    this.publish()
  }

  private setWindowOnly(next: boolean): void {
    if (this.windowOnly === next || this.leaving) return
    if (next) this.closeChat()
    this.windowOnly = next
    this.placement = null
    this.hover = null
    this.drawnKey = ''
    this.drawnButtons = []
    this.mesh.visible = this.aimDot.visible = false
    for (const ray of this.rays.values()) ray.visible = false
    this.lastReadMs = -Infinity
    if (this.windowSwitch) this.labelWindowSwitch(this.windowSwitch)
    console.log(next ? '[webxr] window controls only' : '[webxr] restored XR panel')
  }

  private labelWindowSwitch(button: HTMLButtonElement): void {
    const name = this.windowOnly ? 'Show XR panel' : 'Hide XR panel'
    button.setAttribute('aria-label', name)
    button.title = this.windowOnly ? 'Show the XR panel here or squeeze the controller grip' : 'Use the browser controls alone'
    button.replaceChildren(iconEl(this.doc, 'layers'), h(this.doc, 'span', '', {}, [name]))
  }

  private updateWindowSwitch(hud: HTMLElement | null): void {
    if (!this.opts.offerWindowControls) return
    // A hidden window or a replacement HUD can strand a hands-only wearer.
    // Never carry the window preference into a new walk or a consent prompt.
    if (this.windowOnly && (!hud || hud.hidden || this.doc.hidden)) this.setWindowOnly(false)
    if (!this.windowSwitch?.isConnected) {
      this.setWindowOnly(false)
      const badges = hud?.querySelector('.fp-cam-badges')
      if (!badges) return
      const button = h(this.doc, 'button', 'fp-cam-btn is-glass fp-xr-switch', { type: 'button' })
      this.labelWindowSwitch(button)
      button.onclick = () => {
        if (button === this.windowSwitch && !this.tagging) this.setWindowOnly(!this.windowOnly)
      }
      badges.prepend(button)
      this.windowSwitch = button
    }
    // Finish placing a tag or sync point before switching controls.
    const hidden = !hud
    if (this.windowSwitch.hidden !== hidden) this.windowSwitch.hidden = hidden
  }

  /** Once per XR frame, before the scene is rendered. */
  onFrame(frame: XRFrame, viewerPose: XRViewerPose | null | undefined, timeMs: number): void {
    this.lastFrameMs = timeMs
    const refSpace = this.opts.refSpace()
    // A pinch-only user cannot squeeze to recover a card left behind while walking.
    // Allow a long look away before moving it, and never chase a ray during tagging.
    if (viewerPose && this.placement && !this.tagging && this.state.mode === 'scan') {
      const { position, orientation } = viewerPose.transform
      const c = this.placement.position
      const dx = c.x - position.x
      const dz = c.z - position.z
      const distance = Math.hypot(dx, dz)
      const look = rotateVector(orientation, { x: 0, y: 0, z: -1 })
      const horizontal = Math.hypot(look.x, look.z)
      const gone = distance < .35 || distance > 1.8 || (horizontal > .4 && (dx * look.x + dz * look.z) < .4 * distance * horizontal)
      if (!gone) this.awaySince = null
      else if (this.awaySince === null) this.awaySince = timeMs
      else if (timeMs - this.awaySince > 1200) this.recenter = true
    } else this.awaySince = null
    if (!this.windowOnly && viewerPose && (!this.placement || this.recenter)) {
      this.awaySince = null
      const { position: p, orientation: q } = viewerPose.transform
      this.placement = panelPlacement({ position: { x: p.x, y: p.y, z: p.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } })
      this.recenter = false
      this.mesh.position.set(this.placement.position.x, this.placement.position.y, this.placement.position.z)
      this.mesh.rotation.set(0, this.placement.yaw, 0)
      this.mesh.visible = true
    }
    if (this.note && timeMs >= this.note.untilMs) this.note = null
    if (this.tagging && !this.syncing) this.readSticks()
    if (timeMs - this.lastReadMs >= READ_EVERY_MS) {
      this.lastReadMs = timeMs
      const talk = conversation(this.doc.getElementById('camera-hud'))
      if (!viewerPose || viewerPose.emulatedPosition || !refSpace) talk?.trackingLost()
      else if (talk && this.chat && !this.doc.hidden) {
        talk.observeHands(pinches(frame, refSpace, this.session.inputSources), timeMs)
      }
      this.state = this.readState()
    }
    this.walkTags.update(viewerPose && refSpace && this.state.mode === 'scan' ? viewerPose.transform.position : null,
      timeMs, () => this.roomSnapshot(timeMs), this.meshLookup)
    // Keep geometry and highlighted tags in the world, without invisible hit targets.
    if (this.windowOnly) {
      this.publish()
      return
    }
    this.hover = refSpace ? this.updateRays(frame, refSpace, timeMs) : null
    this.updateSyncGuide(!!refSpace && !!viewerPose && this.syncing && this.state.mode === 'tag')
    this.draw()
    this.publish()
  }

  dispose(): void {
    this.closeChat()
    if (this.doc.documentElement?.dataset) delete this.doc.documentElement.dataset[XR_CARD_KEY]
    this.windowSwitch?.remove()
    this.windowSwitch = null
    for (const remove of this.removeListeners.splice(0)) remove()
    for (const line of this.rays.values()) {
      this.scene.remove(line)
      line.geometry.dispose()
      ;(line.material as THREE.Material).dispose()
    }
    this.rays.clear()
    this.walkTags.dispose()
    this.scene.remove(this.mesh)
    this.mesh.geometry.dispose()
    ;(this.mesh.material as THREE.Material).dispose()
    this.scene.remove(this.aimDot)
    this.aimDot.geometry.dispose()
    ;(this.aimDot.material as THREE.Material).dispose()
    this.scene.remove(this.syncOrigin, this.syncTarget, this.syncDirection)
    this.syncOrigin.geometry.dispose()
    this.syncDirection.geometry.dispose()
    this.syncOrigin.material.dispose()
    this.syncTarget.material.dispose()
    this.syncDirection.material.dispose()
    this.texture.dispose()
    if (this.testHook && typeof window !== 'undefined') delete window.__xrSessionPanel
  }

  /** The scanner's state, read from its page: the HUD that the headset cannot show. */
  private readState(): PanelState {
    const doc = this.doc
    const stream = doc.getElementById('stream-btn')
    const capture = doc.getElementById('capture-btn') as HTMLButtonElement | null
    const allow = doc.getElementById(ACTION_TARGET['consent-allow']!)
    const decline = doc.getElementById(ACTION_TARGET['consent-decline']!)
    const exportButton = doc.getElementById(ACTION_TARGET.export!) as HTMLButtonElement | null
    // The consent question as its dialog shows it: the heading, then every paragraph (src/ui/shell-dialog.ts).
    const dialog = allow?.isConnected ? allow.closest('dialog') : null
    const question = dialog
      ? [dialog.querySelector('h2'), ...dialog.querySelectorAll('p')]
        .map((el) => el?.textContent?.trim() ?? '')
        .filter((text) => text !== '')
      : []
    const status = (doc.getElementById('status-text')?.textContent ?? '').split('\n')[0]!.replace(/^[•\s]+/, '').trim()
    const cue = doc.getElementById('room-sweep-hint')?.textContent?.trim()
    const arc = doc.getElementById('room-arc-progress')
    const sweepHint = [cue, arc && !arc.hidden ? arc.textContent : null].filter(Boolean).join(' · ')
    const counts = doc.getElementById('room-plane-counts')
    const roomPlanes = counts && !counts.hidden ? counts.textContent : null
    const sent = Number.parseInt(doc.getElementById('stream-count')?.textContent ?? '', 10)
    const sceneGraph = this.opts.sceneGraph?.() ?? null
    const camera = this.opts.camera?.(this.lastFrameMs)
    const room = sceneGraph && this.roomSnapshot(this.lastFrameMs)
    const floor = room && Number.isFinite(room.floorY) && room.planes.find(p =>
      p.semanticLabel === 'floor' && Number.isSafeInteger(p.epoch) && p.epoch! >= 0)
    const canSync = floor && floor.epoch !== this.syncedEpoch
    const mode: PanelState['mode'] = dialog ? 'consent' : this.tagging ? 'tag' : 'scan'
    const hud = mode === 'scan' ? doc.getElementById('camera-hud') : null
    this.updateWindowSwitch(hud)
    const companion = conversation(hud)
    if (this.chat !== companion || this.walkPage !== 'chat') this.closeChat()
    const chat = this.chat?.read(this.ctx)
    if (this.walkPage === 'chat' && !chat) this.closeChat()
    this.walkMap = hud && this.walkPage === 'walk' ? hud.querySelector<SVGSVGElement>('.fp-cam-panel .fp-footprint-svg') : null
    if (hud && (this.walkPage === 'things' || this.walkPage === 'ask') && this.lastFrameMs - this.lastThingsMs >= 1000) {
      this.thingLabels = walkLabels(doc)
      this.lastThingsMs = this.lastFrameMs
    }
    const walk = hud && readWalk(hud, this.walkPage, this.thingLabels, this.thingPage, this.walkTags, camera)
    if (walk && chat) walk.conversation = chat
    if (walk && (walk.page === 'ask' || (walk.page === 'walk' && walk.guide && walk.guide !== 'available')) &&
        companion?.available()) walk.canChat = true
    return {
      ...(walk ? { walk } : {}),
      mode,
      streaming: stream?.classList.contains('active') ?? false,
      sent: Number.isFinite(sent) ? sent : 0,
      captureBusy: capture?.disabled ?? false,
      status,
      ...(sweepHint ? { sweepHint } : {}),
      ...(roomPlanes ? { roomPlanes } : {}),
      ...(this.debug ? { debug: true } : {}),
      pose: this.opts.describePose(),
      consent: question,
      consentAllow: allow?.textContent?.trim() || 'Allow',
      consentDecline: decline?.textContent?.trim() || 'Not now',
      ...(sceneGraph ? { scene: this.sceneState(sceneGraph) } : {}),
      ...(floor ? { syncStatus: canSync ? 'ready' as const : 'set' as const } : {}),
      ...(camera ? { camera } : {}),
      ...(exportButton
        ? { exportButton: { ready: !exportButton.disabled, busy: /exporting/i.test(exportButton.textContent ?? '') } }
        : {}),
      ...(this.tagging
        ? {
          tag: {
            ...(this.syncing ? { sync: this.origin ? 'heading' as const : 'origin' as const } : {}),
            grid: this.tagGrid,
            page: this.groupPage,
            group: pickName(OTHER_LABEL, this.tagGroup),
            label: this.tagLabel,
            aim: this.aim ? this.aimWords(this.aim) : null,
          },
        }
        : {}),
      ...(this.note ? { note: this.note.text } : {}),
    }
  }

  private sceneState(sceneGraph: SceneCapability): PanelScene {
    const counts = sceneGraph.counts()
    const roomSetup = this.roomSetup === 'started' ? 'started' : sceneGraph.roomSetupAvailable ? 'offered' : 'none'
    return { planes: counts.planes, meshes: counts.meshes, volumes: counts.volumes, roomSetup }
  }

  /** What the Add a thing ray is on, in the card's words. */
  private aimWords(hit: SceneRayHit): string {
    return hit.tag ?? (hit.kind === 'plane' ? 'a surface' : 'an object')
  }

  /** The ray of an input source in the reference space, or null. */
  private rayOf(frame: XRFrame, source: XRInputSource, refSpace: XRReferenceSpace): { origin: THREE.Vector3; direction: THREE.Vector3 } | null {
    const pose = frame.getPose(source.targetRaySpace, refSpace)
    if (!pose) return null
    const { position: p, orientation: q } = pose.transform
    const d = rotateVector({ x: q.x, y: q.y, z: q.z, w: q.w }, { x: 0, y: 0, z: -1 })
    return { origin: new THREE.Vector3(p.x, p.y, p.z), direction: new THREE.Vector3(d.x, d.y, d.z) }
  }

  /** The button an input points at, or null. */
  private buttonHit(origin: THREE.Vector3, direction: THREE.Vector3) {
    if (!this.placement || !this.mesh.visible) return null
    const hit = rayPanelHit(origin, direction, this.placement)
    if (!hit) return null
    const x = hit.u * PANEL_PX.width
    const y = hit.v * PANEL_PX.height
    return { button: buttonAt(x, y, panelButtons(this.state)), x, y, distance: hit.distance }
  }

  /** The room as last read, read again when it is older than SCENE_SNAPSHOT_EVERY_MS. Null without a scene. */
  private roomSnapshot(timeMs: number): SceneGraphSummary | null {
    const sceneGraph = this.opts.sceneGraph?.() ?? null
    if (!sceneGraph) return null
    if (!this.snapshot || timeMs - this.snapshotAtMs >= SCENE_SNAPSHOT_EVERY_MS) {
      this.snapshot = sceneGraph.snapshot()
      this.snapshotAtMs = timeMs
    }
    return this.snapshot
  }

  /** Where a ray meets the room, or null. */
  private castIntoRoom(origin: THREE.Vector3, direction: THREE.Vector3, timeMs: number): SceneRayHit | null {
    const room = this.roomSnapshot(timeMs)
    if (!room) return null
    return castSceneRay(room, { x: origin.x, y: origin.y, z: origin.z }, { x: direction.x, y: direction.y, z: direction.z }, this.meshLookup)
  }

  /** Draws a pointer ray per input and returns the button one of them is on. In tag mode, also aims at the room. */
  private updateRays(frame: XRFrame, refSpace: XRReferenceSpace, timeMs: number): PanelAction | null {
    let hovered: PanelAction | null = null
    const aimedTags = new Set<string>()
    const seen = new Set<XRInputSource>()
    const aimer = this.tagging ? this.aimingSource() : null
    let aimed = false
    for (const source of this.session.inputSources) {
      if (source.targetRayMode !== 'tracked-pointer') continue
      seen.add(source)
      const ray = this.rayOf(frame, source, refSpace)
      let line = this.rays.get(source)
      if (!line) {
        line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -RAY_LENGTH_M)]),
          new THREE.LineBasicMaterial({ color: 0xc5e8dc, transparent: true, opacity: 0.8, depthTest: false }),
        )
        line.renderOrder = 1001
        this.rays.set(source, line)
        this.scene.add(line)
      }
      line.visible = ray !== null && this.mesh.visible
      if (!ray) continue
      const hit = this.buttonHit(ray.origin, ray.direction)
      if (hit?.button) hovered = hit.button.action
      let length = hit ? hit.distance : RAY_LENGTH_M
      if (!hit && this.state.mode === 'scan') {
        const tab = this.walkTags.hit(ray.origin, ray.direction, this.meshLookup)
        if (tab) {
          aimedTags.add(tab.tab.tag.key)
          length = tab.distance
        }
      }
      if (source === aimer && !hit) {
        // Off the card, in tag mode: the ray goes on to the room, cast a few times a second rather than every frame.
        aimed = true
        if (timeMs - this.lastAimMs >= AIM_EVERY_MS) {
          this.lastAimMs = timeMs
          this.aim = this.castIntoRoom(ray.origin, ray.direction, timeMs)
          this.floorAim = this.syncing && this.snapshot ? floorHit(this.snapshot, this.aim) : null
        }
        if (this.aim) length = this.aim.distance
      }
      // The line's two points, moved in place: nothing is allocated for it per frame.
      const points = line.geometry.getAttribute('position') as THREE.BufferAttribute
      points.setXYZ(0, ray.origin.x, ray.origin.y, ray.origin.z)
      points.setXYZ(1, ray.origin.x + ray.direction.x * length, ray.origin.y + ray.direction.y * length, ray.origin.z + ray.direction.z * length)
      points.needsUpdate = true
    }
    for (const [source, line] of this.rays) {
      if (seen.has(source)) continue
      this.scene.remove(line)
      line.geometry.dispose()
      ;(line.material as THREE.Material).dispose()
      this.rays.delete(source)
      this.sticks.delete(source)
    }
    this.walkTags.highlight(aimedTags)
    if (!aimed) {
      this.aim = this.floorAim = null
      this.lastAimMs = -Infinity
    }
    this.aimDot.visible = this.tagging && this.aim !== null
    if (this.aim) this.aimDot.position.set(this.aim.point.x, this.aim.point.y, this.aim.point.z)
    return hovered
  }

  /** Reuse the measured hit from the throttled ray pass. The trigger rechecks it on a fresh snapshot. */
  private updateSyncGuide(active: boolean): void {
    const tag = this.state.tag
    const start = active ? this.origin : null
    const end = active && (!start || this.floorAim?.epoch === start.epoch) ? this.floorAim : null
    this.syncOrigin.visible = !!start
    this.syncTarget.visible = !!end
    this.syncDirection.visible = !!start && !!end
    if (start) this.syncOrigin.position.copy(start.position)
    if (!end || !tag) {
      if (tag) delete tag.floorAim
      return
    }
    const ready = !start || !!floorMark(start, end)
    const distance = start ? Math.hypot(end.position.x - start.position.x, end.position.z - start.position.z) : 0
    // Round ordinary measurements to the nearest cm, but never show 60 cm
    // for 59.9 cm when the save would fail on the unrounded baseline.
    const cm = Math.round(distance * 100)
    tag.floorAim = { ready, distanceCm: ready ? cm : Math.min(cm, Math.round(MIN_SYNC_DISTANCE_M * 100) - 1) }
    this.aimDot.visible = false
    this.syncTarget.position.copy(end.position)
    this.syncTarget.material.color.setHex(ready ? 0x47efba : 0xffc857)
    if (start) {
      this.syncDirection.material.color.copy(this.syncTarget.material.color)
      const vertices = this.syncDirection.geometry.getAttribute('position')
      vertices.setXYZ(0, start.position.x, start.position.y, start.position.z)
      vertices.setXYZ(1, end.position.x, end.position.y, end.position.z)
      vertices.needsUpdate = true
    }
  }

  /** The input Add a thing aims with: the one that pressed last, else the right hand's, else the first. */
  private aimingSource(): XRInputSource | null {
    const pointers = [...this.session.inputSources].filter((s) => s.targetRayMode === 'tracked-pointer')
    if (this.aimSource && pointers.includes(this.aimSource)) return this.aimSource
    return pointers.find((s) => s.handedness === 'right') ?? pointers[0] ?? null
  }

  /** A thumbstick flick up or down is one step, once per push (the headset editor's rule). */
  private readSticks(): void {
    for (const source of this.session.inputSources) {
      const axes = source.gamepad?.axes
      if (!axes || axes.length < 4) continue
      const { step, latch } = thumbstickStep(axes[3] ?? 0, this.sticks.get(source) ?? 'neutral')
      this.sticks.set(source, latch)
      if (step !== 0) this.stepTag(step)
    }
  }

  /** One step: a page of the groups while choosing there, else what is being placed becomes the next of its grid. */
  private stepTag(step: number): void {
    if (this.tagLabel === null) {
      if (this.tagGrid === 'groups') this.groupPage = Math.min(GROUP_PAGES - 1, Math.max(0, this.groupPage + step))
    } else if (this.tagLabel === OTHER_LABEL) this.tagGroup = stepTagGroup(this.tagGroup, step)
    else this.pickThing(cycleLabel(this.tagLabel, step, NAMED_THINGS))
  }

  private pickThing(label: string): void {
    this.tagLabel = label
    this.tagGroup = tagGroupIndexOf(label)
  }

  /** A trigger or a pinch: press the page control under the ray, or in tag mode place the tag where the ray meets the room. */
  private onSelect(event: XRInputSourceEvent): void {
    if (this.leaving || this.windowOnly || !this.mesh.visible) return
    const refSpace = this.opts.refSpace()
    if (!refSpace) return
    let ray
    try {
      ray = this.rayOf(event.frame, event.inputSource, refSpace)
    } catch {
      // A frame no longer active cannot be asked for a pose: there is nothing to aim with.
      return
    }
    if (!ray) return
    // A coach prompt can remove Skip and move Finish under the ray between
    // frames. Only accept a target enabled in both the drawn and live layouts.
    this.state = this.readState()
    const onCard = this.buttonHit(ray.origin, ray.direction)
    if (onCard?.button && onCard.button.enabled !== false) {
      const { action, label } = onCard.button
      const shown = buttonAt(onCard.x, onCard.y, this.drawnButtons)
      if (shown?.action !== action || shown.enabled === false || shown.find !== onCard.button.find ||
        shown.revision !== onCard.button.revision ||
        ((action === 'guide' || action.startsWith('pick-')) && shown.label !== label)) return
      this.press(action, event.inputSource)
      return
    }
    if (!onCard && this.state.mode === 'scan') {
      const hit = this.walkTags.hit(ray.origin, ray.direction, this.meshLookup)
      if (hit) {
        this.closeChat()
        this.walkPage = 'walk'
        this.say(this.walkTags.select(hit.tab.tag))
        conversation(this.doc.getElementById('camera-hud'))?.select(this.walkTags.selectedKey())
      }
      return
    }
    if (onCard || this.state.mode !== 'tag') return
    if (this.syncing) {
      const scene = this.opts.sceneGraph?.()
      if (!scene) return this.say('Room data unavailable')
      this.aimSource = event.inputSource
      const room = scene.snapshot()
      this.snapshot = room
      this.snapshotAtMs = this.lastFrameMs
      this.lastAimMs = -Infinity
      const next = floorHit(room, castSceneRay(room, ray.origin, ray.direction, this.meshLookup))
      if (!next) return // The live guide asks for a measured floor.
      if (!this.origin) {
        this.origin = next
        this.note = null
        this.state = this.readState()
        return
      }
      if (this.origin.epoch !== next.epoch || Math.abs(this.origin.position.y - next.position.y) > .1) {
        this.origin = null
        return this.say('Tracking changed. Set the corner again.')
      }
      const mark = floorMark(this.origin, next)
      if (!mark) return // The live guide shows how much farther to aim.
      rememberFloorMark(scene, mark)
      const detail: AddManualTagDetail = { label: mark.label, worldPos: { ...mark.position }, category: null }
      this.tagsPlaced.push(detail)
      dispatchAddManualTag(detail)
      this.syncedEpoch = mark.epoch
      this.syncing = this.tagging = false
      this.origin = this.floorAim = null
      this.walkPage = 'walk'
      this.say('Sync point placed')
      return
    }
    if (this.tagLabel === null) return this.say('Choose a thing first')
    this.placeTag(ray.origin, ray.direction, event.inputSource)
  }

  /** The Finish sheet lives in the browser, invisible until the immersive session has released it.
   * Do not click Save or toggle photo consent. The ordinary Finish flow owns that decision. */
  private async finish(): Promise<void> {
    const button = this.doc.getElementById('stop-scan-btn') as HTMLButtonElement | null
    this.leaving = true
    try {
      await this.session.end()
    } catch {
      this.leaving = false
      this.say('Could not leave AR. Try Finish & exit again or use the headset menu.')
      return
    }
    // Never finish a different walk whose controls replaced ours during teardown.
    if (!button?.isConnected || button.disabled || this.doc.getElementById('stop-scan-btn') !== button) return
    this.clickPageControl(button)
  }

  private clickPageControl(control: HTMLButtonElement): void {
    control.dataset[PANEL_PRESS_KEY] = 'true'
    try {
      control.click()
    } finally {
      delete control.dataset[PANEL_PRESS_KEY]
    }
  }

  /** One button press. Page actions press the page's control; the panel's own are done here. */
  private press(action: PanelAction, source: XRInputSource): void {
    const target = ACTION_TARGET[action]
    if (target) {
      const control = this.doc.getElementById(target) as HTMLButtonElement | null
      if (!control || control.disabled) return
      this.pressed.push(action)
      this.clickPageControl(control)
      console.log(`[webxr] panel: ${action}`)
      return
    }
    this.pressed.push(action)
    console.log(`[webxr] panel: ${action}`)
    if (action === 'finish-scan') {
      this.closeChat()
      void this.finish()
      return
    }
    if (action === 'chat') {
      const hud = this.doc.getElementById('camera-hud')
      this.chat = conversation(hud)
      if (!this.chat || !hud) return
      this.walkPage = 'chat'
      this.chat.open(id => {
        if (this.walkPage !== 'chat' || this.chat !== conversation(hud) || this.leaving || !hud.isConnected) return
        if (id !== 'guide' && id !== 'show-guide' && (!id.startsWith('find:') || hud.dispatchEvent(new CustomEvent('scan:xr-find',
          { detail: id.slice(5), cancelable: true })))) return
        this.walkPage = 'walk'
        this.note = null
      })
      return
    }
    if (action.startsWith('chat-')) {
      this.chat?.press(action as ChatAction)
      return
    }
    if (action === 'back' && this.walkPage === 'chat') {
      this.closeChat()
      return
    }
    if (action === 'guide' || action === 'dismiss-guide') {
      this.doc.getElementById('camera-hud')?.querySelector('.fp-guide')?.dispatchEvent(new Event('scan:xr-' + action))
      this.walkPage = 'walk'
      return
    }
    if (action.startsWith('find-')) {
      const name = this.state.walk?.labels[Number(action.slice(5))]
      const hud = this.doc.getElementById('camera-hud')
      this.lastThingsMs = -Infinity
      if (!name || !hud) return
      const request = new CustomEvent('scan:xr-find', { detail: name, cancelable: true })
      if (hud.dispatchEvent(request)) return this.say('Tag unavailable. Choose another.')
      this.walkPage = 'walk'
      this.note = null
      this.thingLabels = []
      this.state = this.readState()
      return
    }
    if (action === 'more' || action === 'things' || action === 'back' || action === 'ask') {
      const returnToAsk = this.fromAsk && this.walkPage === 'things'
      this.fromAsk = action === 'things' && this.walkPage === 'ask'
      this.walkPage = action === 'back' ? (returnToAsk ? 'ask' : 'walk') : action
      this.thingPage = 0
      this.lastThingsMs = -Infinity
      this.thingLabels = []
    } else if (action === 'things-prev' || action === 'things-next') {
      this.thingPage = (this.state.walk?.pageIndex ?? 0) + (action === 'things-prev' ? -1 : 1)
    } else if (action === 'room-setup') this.startRoomSetup()
    else if (action === 'add-tag') {
      this.tagging = true
      this.tagLabel = null
      this.note = null
      this.tagGrid = 'things'
      this.aimSource = source
    } else if (action === 'tag-sync') {
      this.note = null
      this.walkPage = 'walk'
      this.syncing = this.tagging = true
      this.aimSource = source
      this.lastAimMs = -Infinity
    } else if (action === 'tag-prev') this.stepTag(-1)
    else if (action === 'tag-next') this.stepTag(1)
    else if (action === 'tag-more') {
      this.tagGrid = 'groups'
      this.groupPage = 0
      this.note = null
    } else if (action.startsWith('pick-')) {
      const i = Number(action.slice(5))
      this.note = null
      if (this.tagGrid === 'things') this.pickThing(NAMED_THINGS[i]!)
      else {
        this.tagLabel = OTHER_LABEL
        this.tagGroup = i
      }
    } else if (action === 'tag-back') {
      if (this.syncing) this.tagging = false
      // From the groups to the named things; from placing, to the grid it was picked on.
      else if (this.tagLabel === null) this.tagGrid = 'things'
      else {
        this.tagGrid = this.tagLabel === OTHER_LABEL ? 'groups' : 'things'
        this.groupPage = Math.floor(this.tagGroup / GROUPS_PER_PAGE)
      }
      this.syncing = false
      this.note = null
      this.origin = this.floorAim = null
      this.tagLabel = null
    }
    else if (action === 'tag-done') {
      this.tagging = false
      this.walkPage = 'walk'
      this.thingLabels = []
      this.aim = null
      this.aimDot.visible = false
    }
    this.state = this.readState()
  }

  private startRoomSetup(): void {
    const sceneGraph = this.opts.sceneGraph?.() ?? null
    if (!sceneGraph?.roomSetupAvailable || this.roomSetup === 'asked') return
    this.roomSetup = 'asked'
    void sceneGraph.startRoomSetup().then((started) => {
      this.roomSetup = started ? 'started' : 'refused'
      this.say(started ? 'Room setup started: follow the headset, then come back here' : 'Room setup is not available here')
      // The room it gave is read again on the next aim, not a second later.
      this.snapshot = null
    })
  }

  /** Places the tag mode's label, filed under its group, where the ray meets the room, or says that it meets nothing. */
  private placeTag(origin: THREE.Vector3, direction: THREE.Vector3, source: XRInputSource): void {
    this.aimSource = source
    const label = this.tagLabel
    if (label === null) return
    const hit = this.castIntoRoom(origin, direction, this.lastFrameMs)
    if (!hit) {
      this.say('Nothing there to tag: aim at the floor, a wall or furniture')
      return
    }
    const detail: AddManualTagDetail = {
      worldPos: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
      label,
      category: TAG_MENU[this.tagGroup]!.category,
      sceneObjectId: hit.objectId ?? hit.targetId,
    }
    this.tagsPlaced.push(detail)
    dispatchAddManualTag(detail)
    console.log(`[webxr] panel: tag "${detail.label}" placed on ${hit.kind} ${hit.targetId}`)
    this.say(`Placed: ${pickName(label, this.tagGroup)}`)
  }

  private say(text: string): void {
    this.note = { text, untilMs: this.lastFrameMs + NOTE_MS }
    this.state = this.readState()
  }

  private closeChat(): void {
    this.chat?.close()
    this.chat = undefined
    if (this.walkPage === 'chat') {
      this.walkPage = 'ask'
      this.lastThingsMs = -Infinity
    }
  }

  private draw(): void {
    const buttons = panelButtons(this.state)
    this.drawnButtons = buttons
    const ctx = this.ctx
    if (!ctx) return
    const lines = panelLines(this.state)
    const walk = this.state.walk
    const map = this.walkMap
    const key = JSON.stringify([lines, walk, buttons.map((b) => [b.label, b.enabled !== false]), this.hover])
    if (key === this.drawnKey && map === this.lastMap) return
    this.lastMap = map
    this.drawnKey = key
    const { width: W } = PANEL_PX
    const area = panelTextArea(this.state)
    paintGlass(ctx, area.bottom)
    ctx.fillStyle = '#c5e8dc'
    ctx.font = '600 40px Manrope, system-ui, sans-serif'
    ctx.textBaseline = 'top'
    if (walk) {
      drawWalk(ctx, this.state, walk, map)
    } else if (this.state.tag?.sync === 'origin' || this.state.tag?.sync === 'heading') {
      const aim = this.state.tag.floorAim
      const accent = aim?.ready ? '#65f2c5' : '#ffcb79'
      ctx.fillText(lines[0]!, 40, 40)
      ctx.font = '600 34px Manrope, system-ui, sans-serif'
      ctx.fillStyle = '#ffffff'
      ctx.fillText(lines[1]!, 40, 128, W - 80)
      ctx.font = '400 28px Manrope, system-ui, sans-serif'
      ctx.fillStyle = '#c5d7dc'
      ctx.fillText(lines[2]!, 40, 182, W - 80)
      paintWell(ctx, 40, 288, W - 80, 110)
      ctx.font = '700 34px Manrope, system-ui, sans-serif'
      ctx.fillStyle = accent
      ctx.fillText(lines[3]!, 64, 322, W - 128)
    } else if (this.state.mode === 'tag') {
      ctx.fillText(lines[0]!, 40, 40)
      if (this.state.tag?.label == null) {
        // Over a grid: which page, or what the panel has to say, beside the title.
        ctx.font = '500 28px Manrope, system-ui, sans-serif'
        ctx.fillStyle = this.state.note ? '#ffcb79' : '#c5d7dc'
        if (lines[1]) ctx.fillText(lines[1], 320, 50, 320)
      } else {
        ctx.font = '700 52px Manrope, system-ui, sans-serif'
        ctx.fillStyle = '#ffffff'
        ctx.fillText(lines[1]!, 40, 112, W - 80)
        ctx.font = '500 30px Manrope, system-ui, sans-serif'
        ctx.fillStyle = '#c5d7dc'
        lines.slice(2).forEach((line, i) => {
          if (line === this.state.note) ctx.fillStyle = line.startsWith('Placed: ') ? '#65f2c5' : '#ffcb79'
          ctx.fillText(line, 40, 196 + i * 42 + (line === this.state.note ? 16 : 0), W - 80)
        })
      }
    } else {
      const titled = this.state.mode === 'consent'
      ctx.fillText(titled ? lines[0] ?? '' : 'Companion Scan', 40, 32)
      ctx.font = `400 ${area.fontPx}px Manrope, system-ui, sans-serif`
      let y = area.top
      const body = titled ? lines.slice(1) : lines
      for (const line of body) {
        // The REC line is red, as a recording light is.
        ctx.fillStyle = this.state.camera && line === cameraLine(this.state.camera) && this.state.camera === 'live' ? ALERT_INK : '#ffffff'
        for (const wrapped of wrap(ctx, line, W - 80)) {
          if (y + area.fontPx > area.bottom) break
          ctx.fillText(wrapped, 40, y)
          y += area.lineHeight
        }
      }
    }
    for (const button of buttons) {
      const enabled = button.enabled !== false
      const hot = enabled && this.hover === button.action
      const finish = button.action === 'finish-scan'
      const ready = !this.tagging && (!walk || walk.ready)
      const fill = finish && (hot || ready)
      const primary = fill || button.action === 'chat' || button.action === 'chat-send'
      paintKey(ctx, button, hot, { primary, outline: finish && !fill ? '#c5e8dc' : undefined })
      // Disabled primary keys use the same dark face as other disabled keys.
      ctx.fillStyle = !enabled ? '#a3babf' : primary ? '#041620' : '#f3faf7'
      ctx.font = `600 ${button.w >= 300 ? 38 : 32}px Manrope, system-ui, sans-serif`
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'center'
      let label = button.find ? thingTitle(button.label) : button.label
      if (button.find && ctx.measureText(label).width > button.w - 20) {
        // Truncate only the rendering. Ray selection uses the full, exact name.
        const suffix = '…' + label.slice(button.find.length)
        const chars = Array.from(button.find.slice(0, 64))
        while (chars.length && ctx.measureText(chars.join('') + suffix).width > button.w - 20) chars.pop()
        label = chars.join('') + suffix
      }
      if (button.action.startsWith('pick-') && this.state.tag?.grid === 'groups') {
        // One size for every group, and a second line for a long one ("Kitchenware and Cooking Equipment").
        ctx.font = '600 28px Manrope, system-ui, sans-serif'
        const rows = wrap(ctx, label, button.w - 24).slice(0, 2)
        rows.forEach((words, i) => ctx.fillText(words, button.x + button.w / 2, button.y + button.h / 2 + (i - (rows.length - 1) / 2) * 30, button.w - 24))
      } else paintKeyLabel(ctx, button, label)
      ctx.textAlign = 'start'
      ctx.textBaseline = 'top'
    }
    this.texture.needsUpdate = true
  }

  private publish(): void {
    if (!this.testHook || typeof window === 'undefined') return
    const placement = this.placement
    window.__xrSessionPanel = {
      placed: placement !== null,
      placement,
      state: this.state,
      buttons: (this.windowOnly ? [] : panelButtons(this.state)).map((b) => ({
        ...b,
        world: placement ? panelPointToWorld(b.x + b.w / 2, b.y + b.h / 2, placement) : null,
      })),
      pressed: [...this.pressed],
      tabs: this.walkTags.state(),
      tags: this.tagsPlaced.map((t) => ({ ...t, worldPos: { ...t.worldPos } })),
      aim: this.aim ? { ...this.aim.point } : null,
    }
  }
}

// Reuse the phone's Lucide shapes. Convert only these static path/circle
// glyphs once, never process user labels or load image data into the panel.
const KEY_ICONS: Partial<Record<PanelAction, LucideName>> = {
  more: 'ellipsis', 'tag-more': 'ellipsis', back: 'chevron-left', things: 'box', ask: 'message-circle-question',
  'tag-sync': 'map-pin', 'finish-scan': 'check', capture: 'camera', 'chat-send': 'send',
}
const glyphs = new Map<LucideName, Path2D>()

function keyGlyph(doc: Document, name: LucideName): Path2D {
  const cached = glyphs.get(name)
  if (cached) return cached
  const glyph = new Path2D()
  for (const node of iconEl(doc, name).children) {
    if (node.localName === 'path') glyph.addPath(new Path2D(node.getAttribute('d')!))
    if (node.localName === 'circle') {
      const x = Number(node.getAttribute('cx')), y = Number(node.getAttribute('cy')), r = Number(node.getAttribute('r'))
      glyph.moveTo(x + r, y)
      glyph.arc(x, y, r, 0, Math.PI * 2)
    }
  }
  glyphs.set(name, glyph)
  return glyph
}

function paintKeyLabel(ctx: CanvasRenderingContext2D, button: PanelButton, label: string): void {
  const x = button.x + button.w / 2, y = button.y + button.h / 2
  const name = KEY_ICONS[button.label === 'Back' ? 'back' : button.action]
  const size = 36, space = size + 10
  // Keep labels at their existing size. In tighter rows, drop just the icon.
  const width = name && ctx.measureText(label).width
  if (name && width && width + space <= button.w - 24) {
    ctx.save()
    ctx.translate(x - (width + space) / 2, y - size / 2)
    ctx.scale(size / 24, size / 24)
    ctx.strokeStyle = ctx.fillStyle
    ctx.lineWidth = LUCIDE_STROKE
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.stroke(keyGlyph(ctx.canvas.ownerDocument, name))
    ctx.restore()
    ctx.fillText(label, x + space / 2, y)
  } else {
    ctx.fillText(label, x, y, button.w - 20)
  }
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (line && ctx.measureText(next).width > maxWidth) {
      out.push(line)
      line = word
    } else {
      line = next
    }
  }
  if (line) out.push(line)
  return out
}
