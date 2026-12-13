/**
 * Headset world editor (xr-world.html): one world's Things, edited inside an immersive-vr session.
 *
 * The page opens the world the desktop editor opens (worldSlugFrom), loads each scan's GLB under its
 * localToWorld matrix, and draws each Thing as a marker at its position. In VR a controller ray picks
 * a marker (trigger), the thumbstick relabels it (up / down), and grip plus motion moves it. Every
 * committed change is POSTed to /worlds/:slug/patches, the endpoint and body the desktop editor uses:
 * a relabel is { scope: 'thing', label }, a move is { scope: 'thing', transform: { position } }. Each
 * carries the revision of the world's patch log the page had drawn when the change was made (`baseRevision`,
 * TAM-7): a save someone else's change beat draws theirs, and another editor's patch is drawn as it is stored
 * or as a save's answer brings it. The saves and that following live in ./xr-world-patches.ts.
 *
 * The labels are the one tag menu's (TAG_MENU, src/shared/thing-categories.ts; wave 27 ticket 0004). A
 * selected marker's menu opens on the group its label is in, and the thumbstick steps that group's
 * labels. The trigger on the selected marker again goes to the groups, which the thumbstick steps, and
 * the trigger on it once more opens the group named. A relabel files nothing: a Thing patch carries a
 * label and a move. (Groups on the stick and the trigger is the ticket's proposal, open until a headset
 * run confirms it.)
 *
 * What a person did on either editor is read by resolveEdits (src/shared/thing_tags.ts), as every reader of the
 * patch log reads it: a marker is labelled and placed by it, a Thing whose every box was deleted has none, and a
 * scan's hidden boxes are not drawn while its moved ones stand where they were put.
 *
 * The decisions (label order, stick steps, the move) live in ./xr-world-model.ts. The rules it shares with
 * the desktop editor (the world slug, the placement, the GLB lookup, standing a moved box) live in ./world-rules.ts. Each
 * scan's LiDAR and splat layers are listed and drawn as points by ./xr-scan-layers.ts.
 * ?mock=webxr installs the iwer emulator (src/test/webxr-emulation.ts) in a dev build only;
 * tests/mock-xr-world.spec.ts drives it.
 */
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { accessTokenFrom, addAccessToken } from '../shared/access-token'
import { latestSighting, objectKey, resolveEdits, type ResolvedEdits, type ResolvedThing } from '../shared/thing_tags'
import { createXrMapPlane } from './map-plane-panel'
import type {
  ScanManifest,
  ThingObservation,
  TransformPatch,
  Vec3,
  WorldProject,
} from '../world/types.ts'
import { TAG_MENU } from '../shared/thing-categories'
import { cycleLabel, moveThing, stepTagGroup, tagGroupIndexOf, thumbstickStep, type StickLatch } from './xr-world-model'
import { hideDepthLayer } from './layer-rows'
import { applyLocalToWorld, fetchOptimizationManifest, fullScanGlbPath, standAt, worldSlugFrom } from './world-rules'
import { objectNodesOf } from './object-edits'
import { createXrScanLayers, xrLayerButtonsHint } from './xr-scan-layers'
import { signedWsUrl } from '../shared/url-token'
import { HeadsetPatches } from './xr-world-patches'

const IDLE_COLOR = 0x72ddd4
const SELECTED_COLOR = 0xffd166
const MARKER_RADIUS_M = 0.07
const SELECTED_SCALE = 1.6
const RAY_LENGTH_M = 2
/** A grip that moves a marker less than this is a click: it moves nothing and saves nothing. */
const MIN_MOVE_M = 0.002

interface Marker {
  thingId: string
  /** The scan the patches are written against: the Thing's observation scan, else its last-seen scan. */
  scanId: string
  /** The object id the Thing has in that scan, the same originTargetId the desktop editor sends. */
  originTargetId: string | undefined
  label: string
  position: Vec3
  group: THREE.Group
  sphere: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>
  canvas: HTMLCanvasElement
  labelTexture: THREE.CanvasTexture
}

interface Grab {
  hand: number
  marker: Marker
  start: Vec3
  last: Vec3
  /** The revision drawn when the grip began: a redraw while it is held leaves this marker where the hand has it. */
  base: number | null
}

/** The body POSTed to /worlds/:slug/patches. Field names and nesting match the desktop editor's patches. */
interface ThingPatchBody {
  scope: 'thing'
  scanId: string
  targetId: string
  originTargetId?: string
  label?: string
  transform?: TransformPatch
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

class HeadsetWorldEditor {
  private readonly token = accessTokenFrom(location.search)
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true })
  private readonly scene = new THREE.Scene()
  /** Scans and markers, in the Place frame. */
  private readonly content = new THREE.Group()
  private readonly scanRoots = new THREE.Group()
  private readonly markerRoot = new THREE.Group()
  private readonly preview = new THREE.PerspectiveCamera(60, 1, 0.05, 500)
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
  private readonly inputSources: Array<XRInputSource | null> = [null, null]
  private readonly latches: StickLatch[] = ['neutral', 'neutral']
  private readonly markers = new Map<string, Marker>()
  private readonly enterButton = element('enter-vr') as HTMLButtonElement
  private readonly statusEl = element('xr-status')
  private readonly worldNameEl = element('world-name')
  /**
   * Each scan's LiDAR points and splat as points, a switch each, and A/X and B/Y in a session (./xr-scan-layers.ts). The
   * panel is not seen in a session, so a press says what it did on the status line.
   */
  private readonly layers = createXrScanLayers({
    fetchServer: (path) => fetch(addAccessToken(path, this.token)),
    report: ({ text, tone }) => this.setStatus(text, tone),
    listed: () => this.showLayerButtons(),
  })
  private edits: ResolvedEdits = { things: new Map(), objects: new Map() }
  /** The loaded scans' roots, by scanId. */
  private readonly roots = new Map<string, THREE.Group>()
  private world: WorldProject | null = null
  private selectedId: string | null = null
  /** The selected marker's place in TAG_MENU: the group, and whether the thumbstick steps its labels or the groups. */
  private menuGroup = 0
  private menuOpen = true
  private grab: Grab | null = null
  /**
   * Sends each change with the revision of the world drawn when it was made, and draws other editors' patches (TAM-7,
   * ./xr-world-patches.ts).
   */
  private readonly patches = new HeadsetPatches({
    world: () => this.world,
    post: (slug, body) => fetch(addAccessToken(`/worlds/${encodeURIComponent(slug)}/patches`, this.token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }),
    load: (slug) => this.loadWorld(slug),
    connect: async (path) => new WebSocket(await signedWsUrl(path)),
    // Held, not drawn: the markers show the change already. The scans' boxes stand where its Thing now is.
    keep: (world) => {
      this.world = world
      this.showEdits()
    },
    redraw: (world) => this.redraw(world),
    status: (text, tone) => this.setStatus(text, tone),
  })

  constructor() {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.xr.enabled = true
    element('stage').appendChild(this.renderer.domElement)

    this.scene.background = new THREE.Color(0x061c28)
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x243a44, 1.8))
    const sun = new THREE.DirectionalLight(0xffffff, 1.1)
    sun.position.set(2, 4, 3)
    this.scene.add(sun)
    this.scene.add(new THREE.GridHelper(20, 20, IDLE_COLOR, 0x1d3a44))
    this.content.add(this.scanRoots, this.markerRoot)
    this.scene.add(this.content)

    this.preview.position.set(0, 1.6, 3)
    this.controls = new OrbitControls(this.preview, this.renderer.domElement)
    this.controls.target.set(0, 1, -1.5)
    this.controls.enableDamping = true
    this.controls.update()
    this.resize()
    window.addEventListener('resize', () => this.resize())

    const draco = new DRACOLoader()
    draco.setDecoderPath('/draco/')
    this.loader.setDRACOLoader(draco)

    this.controllers = [0, 1].map(index => this.renderer.xr.getController(index))
    this.controllers.forEach((controller, hand) => {
      controller.add(new THREE.Line(this.rayGeometry, new THREE.LineBasicMaterial({ color: IDLE_COLOR })))
      this.scene.add(controller)
      controller.addEventListener('connected', (event) => { this.inputSources[hand] = event.data })
      controller.addEventListener('disconnected', () => {
        this.inputSources[hand] = null
        this.endGrab(hand, false)
      })
      controller.addEventListener('selectstart', () => this.pick(hand))
      controller.addEventListener('squeezestart', () => this.beginGrab(hand))
      controller.addEventListener('squeezeend', () => this.endGrab(hand, true))
    })

    this.enterButton.addEventListener('click', () => { void this.enterVr() })
  }

  async start(): Promise<void> {
    this.renderer.setAnimationLoop(() => this.frame())

    const slug = worldSlugFrom(location.search)
    const blocked = await this.vrBlocker()
    try {
      this.world = await this.loadWorld(slug)
    } catch (error) {
      this.setStatus(`Could not load the world "${slug}": ${errorMessage(error)}.`, 'error')
      return
    }

    const world = this.world
    this.worldNameEl.textContent = world.name
    this.mapPlane.setWorld(world)
    this.edits = resolveEdits(world, world.scans ?? [])
    for (const thing of world.things ?? []) {
      const edit = this.edits.things.get(thing.thingId)!
      // A Thing whose every box a person hid or deleted has no marker.
      if (!edit.gone) this.addThingMarker(edit, world)
    }

    const scans = world.scans ?? []
    this.setStatus(`Loading ${scans.length} scan${scans.length === 1 ? '' : 's'}…`)
    const results = await Promise.allSettled(scans.map(scan => this.loadScan(scan)))
    results.forEach((result, index) => {
      if (result.status === 'rejected') console.warn(`[xr-world] scan ${scans[index].filename}: ${errorMessage(result.reason)}`)
    })
    const failed = results.filter(result => result.status === 'rejected').length
    this.fitPreview()

    const things = `${this.markers.size} thing${this.markers.size === 1 ? '' : 's'} in "${world.name}"`
    const noGeometry = failed ? `; ${failed} scan${failed === 1 ? '' : 's'} without geometry` : ''
    if (blocked) {
      this.setStatus(`${things}${noGeometry}. ${blocked} This 2D view is read-only.`, 'error')
    } else {
      this.enterButton.disabled = false
      this.setStatus(`${things}${noGeometry}. Enter VR to edit.`)
    }
    this.patches.follow(world.shareSlug)
  }

  /** Why a headset session cannot start here, or null when it can. */
  private async vrBlocker(): Promise<string | null> {
    const xr = navigator.xr
    if (!xr) return 'WebXR is not available in this browser. Open this page in a VR headset browser to edit.'
    try {
      if (await xr.isSessionSupported('immersive-vr')) return null
    } catch (error) {
      return `Checking for immersive VR failed (${errorMessage(error)}).`
    }
    return 'This browser cannot start an immersive VR session. Open this page in a VR headset browser to edit.'
  }

  private async enterVr(): Promise<void> {
    const xr = navigator.xr
    if (!xr) return
    this.enterButton.disabled = true
    this.setStatus('Starting the VR session…')
    let session: XRSession | null = null
    try {
      session = await xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] })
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

  /** The status line a session starts with: the trigger, and A/X and B/Y once a scan lists layers. */
  private vrIntro(): string {
    const buttons = xrLayerButtonsHint(this.layers.rows())
    return `In VR. Point the ray at a marker and pull the trigger to select it.${buttons ? ` ${buttons}` : ''}`
  }

  /** A layer list that arrives once a session has started: the opening line names the buttons, if it still shows. */
  private showLayerButtons(): void {
    if (this.renderer.xr.isPresenting && this.statusEl.textContent?.startsWith('In VR.')) this.setStatus(this.vrIntro())
  }

  private onSessionEnd(): void {
    if (document.body.dataset['mode'] !== 'vr') return
    const grab = this.grab
    if (grab) this.endGrab(grab.hand, false)
    this.latches.fill('neutral')
    this.inputSources.fill(null)
    document.body.dataset['mode'] = 'preview'
    this.enterButton.disabled = false
    this.setStatus('Left VR. Back to the read-only 2D view.')
  }

  private frame(): void {
    if (this.renderer.xr.isPresenting) {
      for (let hand = 0; hand < this.controllers.length; hand++) this.readThumbstick(hand)
      this.layers.readButtons(this.inputSources)
      this.trackGrab()
    } else {
      this.controls.update()
    }
    this.mapPlane.frame(this.inputSources)
    this.renderer.render(this.scene, this.preview)
  }

  private readThumbstick(hand: number): void {
    const axes = this.inputSources[hand]?.gamepad?.axes
    // gamepad axes[3] is the thumbstick's y: negative pushed up, positive pushed down.
    const { step, latch } = thumbstickStep(axes?.[3] ?? 0, this.latches[hand])
    this.latches[hand] = latch
    if (step !== 0) this.cycleSelected(step)
  }

  private pick(hand: number): void {
    const controller = this.controllers[hand]
    controller.updateMatrixWorld(true)
    this.raycaster.setFromXRController(controller)
    const spheres = [...this.markers.values()].map(marker => marker.sphere)
    const hit = this.raycaster.intersectObjects(spheres, false)[0]
    const thingId = hit ? String(hit.object.userData['thingId']) : null
    // The trigger on the marker already selected moves between its group's labels and the groups.
    if (thingId !== null && thingId === this.selectedId) this.toggleMenu()
    else this.select(thingId)
  }

  private select(thingId: string | null): void {
    this.selectedId = thingId
    document.body.dataset['selected'] = thingId ?? ''
    for (const marker of this.markers.values()) this.paint(marker)
    const marker = this.selectedMarker()
    if (marker) {
      this.menuGroup = tagGroupIndexOf(marker.label)
      this.menuOpen = true
    }
    this.setStatus(marker
      ? `Selected ${marker.label} (${TAG_MENU[this.menuGroup]!.name}). Thumbstick up or down changes its label; trigger on it again for the other groups; hold grip to move it.`
      : 'Nothing selected. Point the ray at a marker and pull the trigger.')
  }

  /** Between the open group's labels and the groups: the thumbstick then steps the other. */
  private toggleMenu(): void {
    const marker = this.selectedMarker()
    if (!marker) return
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
    const previous = marker.label
    const next = cycleLabel(previous, step, TAG_MENU[this.menuGroup]!.labels)
    if (next === previous) return
    this.paintLabel(marker, next)
    this.commit(
      { ...this.patchBase(marker), label: next },
      () => this.paintLabel(marker, previous),
      `Saved label ${next}.`,
    )
    this.setStatus(`Label ${next}. Saving…`)
  }

  private beginGrab(hand: number): void {
    const marker = this.selectedMarker()
    if (this.grab || !marker) return
    this.grab = { hand, marker, start: { ...marker.position }, last: this.handPosition(hand), base: this.patches.revision() }
    document.body.dataset['drag'] = 'active'
    this.setStatus(`Moving ${marker.label}. Release grip to save.`)
  }

  /** Carries the gripped marker by however far the controller moved since the last frame. */
  private trackGrab(): void {
    const grab = this.grab
    if (!grab) return
    const now = this.handPosition(grab.hand)
    const delta = { x: now.x - grab.last.x, y: now.y - grab.last.y, z: now.z - grab.last.z }
    grab.last = now
    this.placeMarker(grab.marker, moveThing(grab.marker.position, delta))
  }

  /** Ends a grip and saves the move as one patch. `sample` takes the controller's pose at this release. */
  private endGrab(hand: number, sample: boolean): void {
    const grab = this.grab
    if (!grab || grab.hand !== hand) return
    if (sample) this.trackGrab()
    this.grab = null
    delete document.body.dataset['drag']
    const { marker, start, base } = grab
    if (distance(start, marker.position) < MIN_MOVE_M) {
      this.placeMarker(marker, start)
      return
    }
    this.commit(
      { ...this.patchBase(marker), transform: { position: { ...marker.position } } },
      () => this.placeMarker(marker, start),
      `Saved position of ${marker.label}.`,
      base,
    )
  }

  /**
   * Sends one patch. Patches go out one at a time, in order, each with the revision of the world this page had drawn when
   * the change was made (./xr-world-patches.ts): `base` for a grip, the revision drawn when it began. One someone else's
   * change beat draws their change; any other failed one reverts its own.
   */
  private commit(body: ThingPatchBody, revert: () => void, doneText: string, base?: number | null): void {
    this.patches.save({ body, revert, doneText, base })
  }

  /**
   * Holds and draws `world`: another editor's patch, or the change a refused save lost to (TAM-7). The boxes are drawn as
   * showEdits draws them, and each marker takes its Thing's label and position from the world's patches, as addMarker
   * does, but for what this page's saves change and have not had answered, and the marker a grip is moving. A Thing whose
   * every box a person hid or deleted loses its marker, and one shown again gets it back.
   */
  private redraw(world: WorldProject): void {
    this.world = world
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
  }

  private patchBase(marker: Marker): Pick<ThingPatchBody, 'scope' | 'scanId' | 'targetId' | 'originTargetId'> {
    return {
      scope: 'thing',
      scanId: marker.scanId,
      targetId: marker.thingId,
      originTargetId: marker.originTargetId,
    }
  }

  private async loadWorld(slug: string): Promise<WorldProject> {
    const response = await fetch(addAccessToken(`/worlds/${encodeURIComponent(slug)}`, this.token))
    if (!response.ok) throw new Error(`the Scan server answered ${response.status}`)
    return await response.json() as WorldProject
  }

  private async loadScan(scan: ScanManifest): Promise<void> {
    const root = new THREE.Group()
    root.name = scan.name || scan.filename
    applyLocalToWorld(root, scan.localToWorld)
    // In the scene before its GLB arrives: the scan's layers hang under the same root, and are drawn without the GLB.
    this.scanRoots.add(root)
    void this.layers.addScan(scan, root)
    // The GLB the desktop editor shows at full quality, by the same rule (./world-rules.ts), and with the token on both
    // requests like every other this page makes.
    const manifest = await fetchOptimizationManifest(scan.filename, (path) => fetch(addAccessToken(path, this.token)))
    const gltf = await this.loader.loadAsync(addAccessToken(fullScanGlbPath(scan, manifest), this.token))
    // The scan's LiDAR depth layer (up to a million camera-coloured points) starts hidden everywhere: so it is left out of the
    // room here, as the editor leaves it out until someone turns it on.
    hideDepthLayer(gltf.scene)
    root.add(gltf.scene)
    // Its switch, when the scan has one, is among the scan layers' (./xr-scan-layers.ts).
    this.layers.addPhonePoints(scan, gltf.scene)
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

  /** What tests/mock-xr-world.spec.ts reads: the markers, and each scan's boxes as they are drawn. */
  testHook() {
    return {
      markers: () => [...this.markers.values()].map(({ thingId, label, position, scanId, originTargetId }) =>
        ({ thingId, label, position: { ...position }, scanId, originTargetId: originTargetId ?? null })),
      boxes: () => (this.world?.scans ?? []).flatMap((scan) => {
        const root = this.roots.get(scan.scanId)
        return root ? boxesOf(root).map(({ objectId, node }) => ({ scan: root.name, objectId, visible: node.visible, at: centreOf(node).toArray() })) : []
      }),
    }
  }

  /** A Thing's marker, written against its latest sighting's scan. */
  private addThingMarker(edit: ResolvedThing, world: WorldProject): void {
    const observations = world.thingObservations ?? []
    this.addMarker(edit, latestSighting(edit.sightings) ?? observations.find((observation) => observation.thingId === edit.thing.thingId))
  }

  private removeMarker(marker: Marker): void {
    this.markerRoot.remove(marker.group)
    marker.sphere.geometry.dispose()
    marker.sphere.material.dispose()
    marker.labelTexture.dispose()
    this.markers.delete(marker.thingId)
    if (this.selectedId === marker.thingId) this.select(null)
  }

  private addMarker(edit: ResolvedThing, observation: ThingObservation | undefined): void {
    const { thing } = edit
    const group = new THREE.Group()
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(MARKER_RADIUS_M, 20, 14),
      new THREE.MeshStandardMaterial({ color: IDLE_COLOR, emissive: 0x0b3b3a, roughness: 0.5 }),
    )
    sphere.userData['thingId'] = thing.thingId
    group.add(sphere)

    // Drawn at twice the on-screen size, so the text stays sharp when the sprite is seen up close in VR.
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 192
    const labelTexture = new THREE.CanvasTexture(canvas)
    labelTexture.colorSpace = THREE.SRGBColorSpace
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture, transparent: true, depthWrite: false }))
    sprite.scale.set(0.5, 0.1875, 1)
    sprite.position.set(0, 0.17, 0)
    group.add(sprite)
    this.markerRoot.add(group)

    const marker: Marker = {
      thingId: thing.thingId,
      scanId: observation?.scanId ?? thing.lastSeenScanId,
      originTargetId: observation?.targetId,
      label: '',
      position: { x: 0, y: 0, z: 0 },
      group,
      sphere,
      canvas,
      labelTexture,
    }
    this.markers.set(thing.thingId, marker)
    this.placeMarker(marker, edit.position ?? thing.position)
    this.paintLabel(marker, edit.tag.label ?? thing.canonicalLabel)
    this.paint(marker)
  }

  private placeMarker(marker: Marker, position: Vec3): void {
    marker.position = { x: position.x, y: position.y, z: position.z }
    marker.group.position.set(position.x, position.y, position.z)
  }

  private paintLabel(marker: Marker, label: string): void {
    marker.label = label
    const context = marker.canvas.getContext('2d')
    if (context) {
      const { width, height } = marker.canvas
      context.clearRect(0, 0, width, height)
      context.fillStyle = 'rgba(4, 22, 32, 0.86)'
      context.fillRect(0, 0, width, height)
      context.fillStyle = '#eff0f0'
      context.font = '600 88px "Avenir Next", "Helvetica Neue", Arial, sans-serif'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(label, width / 2, height / 2)
    }
    marker.labelTexture.needsUpdate = true
  }

  private paint(marker: Marker): void {
    const selected = marker.thingId === this.selectedId
    marker.sphere.material.color.setHex(selected ? SELECTED_COLOR : IDLE_COLOR)
    marker.sphere.scale.setScalar(selected ? SELECTED_SCALE : 1)
  }

  private selectedMarker(): Marker | null {
    return this.selectedId ? this.markers.get(this.selectedId) ?? null : null
  }

  /** The controller's position in the scene, which is the Place frame the markers use. */
  private handPosition(hand: number): Vec3 {
    const controller = this.controllers[hand]
    controller.updateMatrixWorld(true)
    const position = new THREE.Vector3().setFromMatrixPosition(controller.matrixWorld)
    return { x: position.x, y: position.y, z: position.z }
  }

  private fitPreview(): void {
    const box = new THREE.Box3().setFromObject(this.content)
    if (box.isEmpty()) return
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    this.controls.target.copy(center)
    this.preview.position.copy(center).add(new THREE.Vector3(0, Math.max(1.5, size.y), Math.max(2.5, size.length())))
    this.controls.update()
  }

  private resize(): void {
    if (this.renderer.xr.isPresenting) return
    const width = window.innerWidth
    const height = window.innerHeight
    this.renderer.setSize(width, height)
    this.preview.aspect = width / height
    this.preview.updateProjectionMatrix()
  }

  private setStatus(text: string, tone: 'info' | 'error' = 'info'): void {
    this.statusEl.textContent = text
    this.statusEl.dataset['tone'] = tone
  }
}

function reportFailure(message: string): void {
  const statusEl = document.getElementById('xr-status')
  if (!statusEl) return
  statusEl.textContent = message
  statusEl.dataset['tone'] = 'error'
}

async function boot(): Promise<void> {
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

boot().catch((error: unknown) => {
  reportFailure(`This browser cannot run the headset editor (${errorMessage(error)}).`)
})
