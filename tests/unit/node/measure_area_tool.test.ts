/**
 * Picking, the drawn outline and the page wiring of the editor's area and angle tool (src/viewer/measure-area-tool.ts):
 * real Three.js objects and the real tool, with a small stand-in for the browser's DOM, in the style of
 * stitch_tools_dom.test.ts. What is left to a real browser is layout and event order on a live page.
 *
 * Run: npm run test:measure-area
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import {
  AreaMeasureTool,
  describeHit,
  installAreaMeasure,
  isPickable,
  type Click,
  type ObjectEdits,
  type ScanLookup,
} from '../../../src/viewer/measure-area-tool.ts'
import { buildFrameLayers } from '../../../src/viewer/frame-photos.ts'
import { buildPanopticMarkers } from '../../../src/viewer/panoptic-layer.ts'
import type { EditPatch, FrameObservation } from '../../../src/world/types.ts'

const close = (actual: number, expected: number, tolerance = 1e-3): void => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected}, got ${actual}`)
}

// ─── A scene seen from straight above ────────────────────────────────────────

/** 5 units up with a 90 degree view: NDC (x, y) lands on the floor at (5x, 0, -5y). */
function overheadCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100)
  camera.position.set(0, 5, 0)
  camera.up.set(0, 0, -1)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  return camera
}

function floorMesh(name = 'floor', size = 12, y = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial())
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = y
  mesh.name = name
  return mesh
}

function scanRoot(scanId: string, ...children: THREE.Object3D[]): THREE.Group {
  const root = new THREE.Group()
  root.userData['scanId'] = scanId
  root.userData['scope'] = 'scan-root'
  root.add(...children)
  return root
}

function sceneWith(...children: THREE.Object3D[]): THREE.Scene {
  const scene = new THREE.Scene()
  scene.add(...children)
  scene.updateMatrixWorld(true)
  return scene
}

const metricScans: ScanLookup = () => ({ scaleKind: 'metric' })
const camera = overheadCamera()
const at = (x: number, z: number, extra: Partial<Click> = {}): Click => ({ ndx: x / 5, ndy: -z / 5, camera, width: 800, height: 800, ...extra })

function toolOn(scene: THREE.Scene, scanOf: ScanLookup = metricScans): AreaMeasureTool {
  const tool = new AreaMeasureTool(() => scene, scanOf)
  tool.setActive(true)
  return tool
}

const overlayOf = (scene: THREE.Scene): THREE.Object3D | undefined => scene.getObjectByName('measure-area-overlay')

// ─── Picking ─────────────────────────────────────────────────────────────────

test('off, the tool leaves the click to the editor', () => {
  const tool = new AreaMeasureTool(() => sceneWith(scanRoot('a', floorMesh())), metricScans)
  assert.equal(tool.handleClick(at(0, 0)), null)
  assert.equal(tool.points.length, 0)
})

test('clicks put points on the surface, a click on point 1 closes, and the outline measures what was picked', () => {
  const scene = sceneWith(scanRoot('a', floorMesh()))
  const tool = toolOn(scene)
  let changes = 0
  tool.onChange = () => changes++
  for (const [x, z] of [[-2, -1], [2, -1], [2, 2], [-2, 2]] as const) assert.equal(tool.handleClick(at(x, z)), 'added')
  assert.equal(tool.measurement, null, 'an open outline has no area')
  // 8 px is 0.08 units here: within reach of point 1.
  assert.equal(tool.handleClick(at(-1.92, -1)), 'closed')
  assert.equal(tool.points.length, 4, 'the closing click adds no point')
  close(tool.measurement!.area!, 12)
  close(tool.measurement!.perimeter, 14)
  assert.equal(tool.view().rows[0], 'Area: 12.00 m²')
  assert.ok(changes >= 5)
  const overlay = overlayOf(scene)!
  assert.equal(overlay.children.filter((c) => c.name === 'measure-area-marker').length, 4)
  assert.ok(overlay.children.some((c) => c instanceof THREE.LineLoop), 'the outline is drawn closed')
})

test('the closing reach is in pixels: wider for touch, and a farther click is another point', () => {
  const build = (): AreaMeasureTool => {
    const tool = toolOn(sceneWith(scanRoot('a', floorMesh())))
    for (const [x, z] of [[0, 0], [2, 0], [2, 2]] as const) tool.handleClick(at(x, z))
    return tool
  }
  const mouse = build()
  assert.equal(mouse.handleClick(at(0.18, 0)), 'added')
  assert.equal(mouse.closed, false)
  const touch = build()
  assert.equal(touch.handleClick(at(0.18, 0, { closePx: 22 })), 'closed')
})

test('a point cloud can be picked, a miss adds nothing, and the same spot twice is one point', () => {
  const cloud = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([1, 0, 1], 3)),
    new THREE.PointsMaterial(),
  )
  const tool = toolOn(sceneWith(scanRoot('a', cloud)))
  assert.equal(tool.handleClick(at(1, 1)), 'added')
  assert.equal(tool.handleClick(at(1, 1)), 'repeated')
  assert.equal(tool.handleClick(at(-3, -3)), 'missed')
  assert.equal(tool.missed, true)
  let redraws = 0
  tool.onChange = () => redraws++
  assert.equal(tool.handleClick(at(1, 1)), 'repeated')
  assert.equal(tool.missed, false)
  assert.equal(redraws, 1, 'the panel drops the earlier miss')
  assert.equal(tool.points.length, 1)
})

test('undo reopens a closed outline before it takes points, and a click after closing starts a new one', () => {
  const scene = sceneWith(scanRoot('a', floorMesh()))
  const tool = toolOn(scene)
  for (const [x, z] of [[0, 0], [2, 0], [2, 2]] as const) tool.handleClick(at(x, z))
  assert.equal(tool.close(), true)
  assert.equal(tool.close(), false)
  tool.undo()
  assert.equal(tool.closed, false)
  assert.equal(tool.points.length, 3)
  tool.undo()
  assert.equal(tool.points.length, 2)
  assert.equal(tool.close(), false, 'two points do not close')
  tool.handleClick(at(2, 2))
  tool.close()
  assert.equal(tool.handleClick(at(-3, -3)), 'added')
  assert.equal(tool.points.length, 1)
  assert.equal(tool.closed, false)
  tool.setActive(false)
  assert.equal(tool.points.length, 0)
  assert.equal(overlayOf(scene), undefined, 'turning the tool off removes what it drew')
})

test('a self-crossing outline is drawn in the warning colour and has no area', () => {
  const scene = sceneWith(scanRoot('a', floorMesh()))
  const tool = toolOn(scene)
  for (const [x, z] of [[0, 0], [2, 2], [2, 0], [0, 2]] as const) tool.handleClick(at(x, z))
  tool.close()
  assert.equal(tool.measurement!.area, null)
  const marker = overlayOf(scene)!.children[0] as THREE.Mesh
  assert.equal((marker.material as THREE.MeshBasicMaterial).color.getHex(), 0xff5c5c)
})

test('a replaced scene drops the points picked in the old one', () => {
  let scene = sceneWith(scanRoot('a', floorMesh()))
  const tool = new AreaMeasureTool(() => scene, metricScans)
  tool.setActive(true)
  tool.handleClick(at(0, 0))
  scene = sceneWith(scanRoot('b', floorMesh()))
  tool.syncScene()
  assert.equal(tool.points.length, 0)
})

test('what is not drawn, overlays, the splat renderer quad and the gizmo are passed through to the surface behind', () => {
  const surface = floorMesh('surface')
  const hidden = floorMesh('hidden', 12, 1)
  hidden.visible = false
  const underHidden = new THREE.Group()
  underHidden.visible = false
  underHidden.add(floorMesh('under-hidden', 12, 1.2))
  const spark = floorMesh('spark-renderer', 2, 1.4)
  const distanceOverlay = floorMesh('measure-marker', 12, 1.6)
  const gizmo = new THREE.Group()
  Object.assign(gizmo, { isTransformControlsRoot: true })
  gizmo.add(floorMesh('handle', 12, 1.8))
  const own = new THREE.Group()
  own.userData['measureOverlay'] = true
  own.add(floorMesh('anything', 12, 2))
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-1, 2, 0), new THREE.Vector3(1, 2, 0)]))
  for (const object of [hidden, underHidden.children[0]!, spark, distanceOverlay, gizmo.children[0]!, own.children[0]!, line]) {
    assert.equal(isPickable(object), false, object.name || object.type)
  }
  assert.equal(isPickable(surface), true)

  const tool = toolOn(sceneWith(scanRoot('a', surface, hidden, underHidden), spark, distanceOverlay, gizmo, own, line))
  assert.equal(tool.handleClick(at(0, 0)), 'added')
  close(tool.points[0]!.position.y, 0)
  assert.equal(tool.points[0]!.source.scanId, 'a')
})

test('each point records its scan, unit, resize, reconstruction and stand-in model', () => {
  const scans: ScanLookup = (id) => id === 'webxr' ? { scaleKind: 'metric' } : id === 'old' ? {} : undefined
  const plain = floorMesh()
  sceneWith(scanRoot('webxr', plain))
  assert.deepEqual(describeHit(plain, scans), { scale: 'metric', scanId: 'webxr', standIn: false })

  const old = floorMesh()
  sceneWith(scanRoot('old', old))
  assert.equal(describeHit(old, scans).scale, 'unrecorded')

  const loose = floorMesh()
  sceneWith(loose)
  assert.deepEqual(describeHit(loose, scans), { scale: 'no-scan', scanId: null, standIn: false })

  const resized = floorMesh()
  const resizedRoot = scanRoot('webxr', resized)
  resizedRoot.scale.setScalar(1.5)
  sceneWith(resizedRoot)
  assert.equal(describeHit(resized, scans).scale, 'resized')

  const cloud = new THREE.Points()
  cloud.name = 'lingbot-map-points'
  const group = new THREE.Group()
  group.name = 'lingbot-map-points-group'
  group.add(cloud)
  sceneWith(scanRoot('webxr', group))
  assert.equal(describeHit(cloud, scans).scale, 'reconstruction')

  // The shape upgradeSemanticMeshes() builds: the captured mesh as one level, a catalogue stand-in as another.
  const lod = new THREE.LOD()
  const captured = floorMesh('bed_001')
  const proxy = new THREE.Group()
  proxy.name = 'medium-bed'
  const proxyMesh = floorMesh('medium-bed-body')
  proxy.add(proxyMesh)
  lod.addLevel(captured, 8)
  lod.addLevel(proxy, 4)
  sceneWith(scanRoot('webxr', lod))
  assert.equal(describeHit(captured, scans).standIn, false)
  assert.equal(describeHit(proxyMesh, scans).standIn, true)
})

test('an outline on a scan that records no unit never says metres', () => {
  const tool = toolOn(sceneWith(scanRoot('a', floorMesh())), () => ({}))
  for (const [x, z] of [[0, 0], [2, 0], [2, 2]] as const) tool.handleClick(at(x, z))
  tool.close()
  const view = tool.view()
  assert.equal(view.rows[0], 'Area: 2.00 units²')
  assert.ok(view.rows.every((r) => !/\d m\b|m²/.test(r)), view.rows.join('|'))
  assert.ok(view.notes.some((n) => /does not record its unit/.test(n)))
})

test('a point on an object moved or resized in the editor, saved or not, is not read in metres', () => {
  const patches: EditPatch[] = []
  const unsaved = new Set<THREE.Object3D>()
  const edits: ObjectEdits = { editPatches: () => patches, isUnsaved: (object) => unsaved.has(object) }
  const patch = (targetId: string, extra: Partial<EditPatch> = {}): EditPatch => ({
    patchId: 'p', worldId: 'w', scanId: 'a', scope: 'object', targetId, transform: { matrix: new THREE.Matrix4().toArray() }, createdAt: '', ...extra,
  } as EditPatch)

  // A 3x3 mesh drawn at twice its size, under a group, in a metric scan.
  const mesh = floorMesh('table', 3)
  mesh.scale.setScalar(2)
  mesh.userData['objectId'] = 'a/0.0.0-table'
  const group = new THREE.Group()
  group.name = 'furniture'
  group.add(mesh)
  const root = scanRoot('a', group)
  root.userData['filename'] = 'a.glb'
  root.userData['objectId'] = 'a'
  const scene = sceneWith(root)
  const scaleOfHit = (): string => describeHit(mesh, metricScans, edits).scale

  // A node scale alone is not an edit: an optimized GLB carries its dequantization scales on its nodes.
  assert.equal(scaleOfHit(), 'metric')
  // Patches that move nothing here: no matrix, another scan, another scope, the scan root, another object.
  patches.push(
    patch('a/0.0.0-table', { transform: undefined, visible: true }),
    patch('a/0.0.0-table', { scanId: 'b' }),
    patch('a/0.0.0-table', { scope: 'thing' }),
    patch('a'),
    patch('a/0.0.1-chair'),
  )
  assert.equal(scaleOfHit(), 'metric')

  for (const target of [patch('a/0.0.0-table'), patch('table', { scanId: 'a.glb' }), patch('furniture', { scanId: undefined })]) {
    patches.splice(0, patches.length, target)
    assert.equal(scaleOfHit(), 'edited', target.targetId)
  }
  patches.length = 0
  for (const moved of [mesh, group]) {
    unsaved.clear()
    unsaved.add(moved)
    assert.equal(scaleOfHit(), 'edited', moved.name)
  }

  unsaved.clear()
  patches.push(patch('a/0.0.0-table'))
  const tool = new AreaMeasureTool(() => scene, metricScans, edits)
  tool.setActive(true)
  for (const [x, z] of [[-2, -2], [2, -2], [2, 2], [-2, 2]] as const) assert.equal(tool.handleClick(at(x, z)), 'added')
  tool.close()
  assert.equal(tool.view().rows[0], 'Area: 16.00 units²')
  assert.ok(tool.view().notes.some((n) => /moved or resized in the editor/.test(n)), tool.view().notes.join('|'))
})

test('the placed-object markers, the alignment preview and the RGB frames are passed through to the scan', () => {
  const record = { label: 'chair', file: 'f.jpg', segmentIndex: 0, segScore: 0.9, areaPx: 100, confidence: 0.9, worldPos: { x: 0, y: 1, z: 0 } }
  const { group: markers } = buildPanopticMarkers([record], 0.5)
  assert.equal(markers.children.length, 1, 'the real builder drew its marker')
  const ghost = new THREE.Group()
  ghost.name = 'alignment check preview'
  const copy = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 1.5, 0], 3)),
    new THREE.PointsMaterial(),
  )
  ghost.add(copy)
  const frames = new THREE.Group()
  frames.userData['layerType'] = 'rgbFrames'
  const picture = floorMesh('Room RGB frame 0', 1, 2)
  frames.add(picture)
  for (const object of [markers.children[0]!, copy, picture]) assert.equal(isPickable(object), false, object.name || object.type)

  const tool = toolOn(sceneWith(scanRoot('a', floorMesh(), markers, frames), ghost))
  assert.equal(tool.handleClick(at(0, 0)), 'added')
  close(tool.points[0]!.position.y, 0)

  // The names and the layer are the ones the editor sets.
  const source = (path: string): string => readFileSync(new URL(`../../../src/viewer/${path}`, import.meta.url), 'utf8')
  assert.match(source('register-proposal.ts'), /group\.name = 'alignment check preview'/)
  // viewer.ts files each scan's frame layers (./frame-photos.ts) under these two layer types.
  assert.match(source('viewer.ts'), /\[\[frameLayers\.frustums, 'cameraFrustums'\], \[frameLayers\.photos, 'rgbFrames'\]\] as const\) \{\n\s+group\.userData\['scanId'\] = scan\.scanId\n\s+group\.userData\['layerType'\] = type/)
})

test('a photo frustum over the floor is passed through: its pick targets are on their own layer, the selected photo is an overlay', () => {
  // One photo taken 1 m up, looking straight down: its frustum's far plane, and the selected photo on it, are 0.75 m up.
  const frame: FrameObservation = {
    frameId: 'kf-00000',
    scanId: 'a',
    rgbUrl: '/sessions/s/keyframes/kf-00000.jpg',
    timestamp: 0,
    pose: { position: { x: 0, y: 1, z: 0 }, rotation: (() => { const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)); return { x: q.x, y: q.y, z: q.z, w: q.w } })() },
    intrinsics: { width: 720, height: 1280, fovYDeg: 67.7, fx: 956.9, fy: 953.9, cx: 363.7, cy: 654.9 },
    frustum: { nearM: 0.05, farM: 10, fovYDeg: 67.7, aspect: 720 / 1280 },
  }
  const layers = buildFrameLayers('a', [frame], async (rgbUrl) => rgbUrl)
  assert.ok(layers, 'the frame is drawable')
  // As viewer.ts files them.
  layers.frustums.userData['layerType'] = 'cameraFrustums'
  layers.photos.userData['layerType'] = 'rgbFrames'
  layers.select(frame.frameId)
  assert.ok(layers.selectedPhoto(), 'the selected photo is drawn')
  const scene = sceneWith(scanRoot('a', floorMesh(), layers.frustums, layers.photos))

  // Any raycaster tests layer 0 only, so the editor's other picks never meet the invisible targets; the photo pick does.
  const raycaster = new THREE.Raycaster()
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera)
  const names = raycaster.intersectObjects(scene.children, true).map((hit) => hit.object.name)
  assert.ok(!names.includes('frame pick targets'), names.join('|'))
  assert.equal(layers.pick(raycaster)?.frame.frameId, frame.frameId)
  assert.equal(raycaster.layers.mask, new THREE.Layers().mask, 'the pick leaves the raycaster on its own layers')

  const tool = toolOn(scene)
  assert.equal(tool.handleClick(at(0, 0)), 'added')
  close(tool.points[0]!.position.y, 0)
  layers.dispose()
})

// ─── The page ────────────────────────────────────────────────────────────────

interface FakeEvent {
  type: string
  target: StubElement | null
  stopped: boolean
  defaultPrevented: boolean
  stopPropagation(): void
  preventDefault(): void
  [key: string]: unknown
}

type Listener = (event: FakeEvent) => void

function fakeEvent(type: string, target: StubElement | null, extra: Record<string, unknown> = {}): FakeEvent {
  return {
    type,
    target,
    stopped: false,
    defaultPrevented: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    stopPropagation() {
      this.stopped = true
    },
    preventDefault() {
      this.defaultPrevented = true
    },
    ...extra,
  }
}

class StubElement {
  id = ''
  tagName: string
  className = ''
  textContent = ''
  hidden = false
  disabled = false
  href = ''
  clientWidth = 800
  clientHeight = 800
  readonly style: Record<string, string> & { setProperty(name: string, value: string): void } = {
    setProperty(name: string, value: string): void { this[name] = value },
  }
  readonly attributes = new Map<string, string>()
  readonly classes = new Set<string>()
  children: StubElement[] = []
  parent: StubElement | null = null
  readonly listeners: Array<{ type: string; fn: Listener; capture: boolean }> = []
  readonly classList = {
    toggle: (name: string, on: boolean): void => void (on ? this.classes.add(name) : this.classes.delete(name)),
    contains: (name: string): boolean => this.classes.has(name),
  }
  constructor(tagName = 'div') {
    this.tagName = tagName
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }
  append(...nodes: StubElement[]): void {
    for (const node of nodes) this.appendChild(node)
  }
  appendChild(node: StubElement): StubElement {
    node.parent = this
    this.children.push(node)
    return node
  }
  replaceChildren(): void {
    this.children = []
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this)
  }
  addEventListener(type: string, fn: Listener, options?: { capture?: boolean }): void {
    this.listeners.push({ type, fn, capture: options?.capture === true })
  }
  emit(event: FakeEvent, capture?: boolean): void {
    for (const l of this.listeners) {
      if (l.type === event.type && (capture === undefined || l.capture === capture)) l.fn(event)
    }
  }
  click(): void {
    this.emit(fakeEvent('click', this))
  }
  closest(selector: string): StubElement | null {
    const tags = selector.split(',').map((s) => s.trim())
    return tags.includes(this.tagName) ? this : null
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 800, height: 800 }
  }
  /** The text of the children, one per line. */
  text(): string {
    return this.children.map((c) => c.textContent).join('\n')
  }
}

interface Page {
  get(id: string): StubElement
  tool: AreaMeasureTool
  /** Press and release on the canvas, as the browser delivers it. True when the editor's own canvas handler ran. */
  clickFloor(x: number, z: number, options?: { dragPx?: number; pointerType?: string }): boolean
  key(key: string, target?: StubElement): FakeEvent
  /** The Floor plan section shows or hides its JSON download, as viewer.ts does it. */
  setPlan(url: string | null, filename?: string): Promise<void>
  fetched: string[]
}

const PAGE_IDS = [
  'viewport', 'viewer-canvas', 'btn-measure-area', 'btn-measure', 'measure-area-panel', 'measure-area-status',
  'measure-area-results', 'measure-area-close', 'measure-area-undo', 'measure-area-clear', 'measure-area-floor-plan',
  'floor-plan-download-json',
]

async function withPage(
  run: (page: Page) => Promise<void> | void,
  options: { plans?: Record<string, { status: number; body: unknown }>; gizmoAxis?: () => string | null; extra?: THREE.Object3D[] } = {},
): Promise<void> {
  const elements = new Map(PAGE_IDS.map((id) => {
    const el = new StubElement(id.startsWith('btn-') || /-(close|undo|clear)$/.test(id) ? 'button' : 'div')
    el.id = id
    return [id, el]
  }))
  const get = (id: string): StubElement => elements.get(id)!
  get('measure-area-panel').hidden = true
  get('floor-plan-download-json').hidden = true
  const viewport = get('viewport')
  const canvas = get('viewer-canvas')

  const documentListeners: Listener[] = []
  const observers: Array<() => void> = []
  const fetched: string[] = []
  const globals = globalThis as unknown as Record<string, unknown>
  const before = ['document', 'window', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'fetch']
    .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  globals['document'] = {
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tag: string) => new StubElement(tag),
    addEventListener: (_type: string, fn: Listener) => documentListeners.push(fn),
  }
  globals['window'] = {}
  globals['MutationObserver'] = class {
    private readonly changed: () => void
    constructor(changed: () => void) {
      this.changed = changed
    }
    observe(): void {
      observers.push(this.changed)
    }
  }
  globals['requestAnimationFrame'] = () => 1
  globals['cancelAnimationFrame'] = () => {}
  globals['fetch'] = async (url: string) => {
    fetched.push(url)
    const plan = options.plans?.[url] ?? { status: 404, body: { error: 'Artifact not found' } }
    return new Response(JSON.stringify(plan.body), { status: plan.status, headers: { 'content-type': 'application/json' } })
  }

  try {
    const scene = sceneWith(scanRoot('a', floorMesh(), ...(options.extra ?? [])))
    const tool = installAreaMeasure({
      getScene: () => scene,
      getCamera: () => camera,
      getGizmo: () => ({ axis: options.gizmoAxis?.() ?? null }),
      scanOf: metricScans,
      editPatches: () => [],
      isUnsaved: () => false,
      testHooks: true,
    })
    // The editor's own handlers: viewer.ts's click on the canvas, and the distance button's toggle.
    let editorClicks = 0
    canvas.addEventListener('click', () => editorClicks++)
    get('btn-measure').addEventListener('click', () => {
      const button = get('btn-measure')
      button.classList.toggle('active', !button.classes.has('active'))
    })
    await run({
      get,
      tool,
      fetched,
      clickFloor: (x, z, { dragPx = 0, pointerType = 'mouse' } = {}) => {
        const clientX = (x / 5 + 1) * 400
        const clientY = (z / 5 + 1) * 400
        viewport.emit(fakeEvent('pointerdown', canvas, { clientX: clientX - dragPx, clientY, pointerType }))
        const event = fakeEvent('click', canvas, { clientX, clientY })
        const ran = editorClicks
        viewport.emit(event, true)
        if (!event.stopped) canvas.emit(event)
        return editorClicks > ran
      },
      key: (key, target = viewport) => {
        const event = fakeEvent('keydown', target, { key })
        for (const fn of documentListeners) fn(event)
        return event
      },
      setPlan: async (url, filename = 'Room.floor-plan.json') => {
        const link = get('floor-plan-download-json')
        link.hidden = url === null
        if (url !== null) {
          link.href = url
          link.setAttribute('download', filename)
        }
        for (const changed of observers) changed()
        await new Promise((resolve) => setTimeout(resolve, 5))
      },
    })
  } finally {
    for (const [name, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globals[name]
    }
  }
}

test('the button turns the mode on and off, and the editor does not select while it is on', async () => {
  await withPage((page) => {
    assert.equal(page.clickFloor(0, 0), true, 'off: the editor gets the click')
    page.get('btn-measure-area').click()
    assert.equal(page.tool.active, true)
    assert.equal(page.get('btn-measure-area').classes.has('active'), true)
    assert.equal(page.get('btn-measure-area').getAttribute('aria-pressed'), 'true')
    assert.equal(page.get('measure-area-panel').hidden, false)
    assert.match(page.get('measure-area-status').textContent, /Click points/)
    assert.equal(page.clickFloor(0, 0), false, 'on: the area tool takes it')
    assert.equal(page.tool.points.length, 1)
    page.get('btn-measure-area').click()
    assert.equal(page.get('measure-area-panel').hidden, true)
    assert.equal(page.tool.points.length, 0)
    assert.equal(page.clickFloor(0, 0), true)
  })
})

test('the two measuring tools are never on together', async () => {
  await withPage((page) => {
    page.get('btn-measure').click()
    page.get('btn-measure-area').click()
    assert.equal(page.get('btn-measure').classes.has('active'), false, 'turning area on turns distance off')
    assert.equal(page.tool.active, true)
    page.get('btn-measure').click()
    assert.equal(page.tool.active, false, 'turning distance on turns area off')
    assert.equal(page.get('btn-measure').classes.has('active'), true)
  })
})

test('a drag and a press on a gizmo handle pick nothing; the panel buttons and results follow the picks', async () => {
  let axis: string | null = null
  await withPage((page) => {
    page.get('btn-measure-area').click()
    page.clickFloor(0, 0, { dragPx: 40 })
    axis = 'X'
    page.clickFloor(0, 0)
    axis = null
    assert.equal(page.tool.points.length, 0)

    assert.equal(page.get('measure-area-close').disabled, true)
    for (const [x, z] of [[-2, -1], [2, -1], [2, 2], [-2, 2]] as const) page.clickFloor(x, z)
    assert.equal(page.get('measure-area-close').disabled, false)
    page.get('measure-area-close').click()
    const results = page.get('measure-area-results').text()
    assert.match(results, /Area: 12\.00 m²/)
    assert.match(results, /Perimeter: 14\.00 m/)
    assert.match(results, /Angle at 1: 90\.0°/)
    const labels = page.get('viewport').children.map((c) => c.textContent)
    assert.deepEqual(labels, ['1 · 90.0°', '2 · 90.0°', '3 · 90.0°', '4 · 90.0°', '12.00 m²'])
    page.get('measure-area-undo').click()
    assert.equal(page.tool.closed, false)
    page.get('measure-area-clear').click()
    assert.equal(page.tool.points.length, 0)
    assert.deepEqual(page.get('viewport').children, [], 'no label is left behind')
  }, { gizmoAxis: () => axis })
})

test('the area pill of a shape that is not flat says it is the projected one', async () => {
  // A one-unit step under the fourth click: from straight above, that click lands on it.
  const step = floorMesh('step', 1, 1)
  step.position.set(-1.6, 1, 1.6)
  await withPage((page) => {
    page.get('btn-measure-area').click()
    for (const [x, z] of [[-2, -1], [2, -1], [2, 2], [-2, 2]] as const) page.clickFloor(x, z)
    page.get('measure-area-close').click()
    assert.equal(page.tool.measurement!.nonPlanar, true)
    assert.match(page.get('viewport').children.at(-1)!.textContent, /^\d+\.\d\d m² \(projected\)$/)
  }, { extra: [step] })
})

test('Enter closes, Backspace takes a point back, Escape clears and then leaves; typing in a field is left alone', async () => {
  await withPage((page) => {
    page.get('btn-measure-area').click()
    for (const [x, z] of [[0, 0], [2, 0], [2, 2], [0, 2]] as const) page.clickFloor(x, z)
    const field = new StubElement('input')
    page.key('Backspace', field)
    page.key('Escape', field)
    assert.equal(page.tool.points.length, 4)
    page.key('Enter', new StubElement('button'))
    assert.equal(page.tool.closed, false, 'Enter on a button presses that button')
    assert.equal(page.key('Enter').defaultPrevented, true)
    assert.equal(page.tool.closed, true)
    page.key('Backspace')
    page.key('Backspace')
    assert.equal(page.tool.points.length, 3)
    page.key('Escape')
    assert.equal(page.tool.points.length, 0)
    assert.equal(page.tool.active, true)
    page.key('Escape')
    assert.equal(page.tool.active, false)
  })
})

test('a loaded floor plan\'s room areas are shown read only, and go when the plan does', async () => {
  const plans = {
    '/scans/room.floor-plan.json?v=1': { status: 200, body: { units: 'm', rooms: [{ areaM2: 14.2, method: 'rectilinear' }] } },
    '/scans/broken.floor-plan.json?v=1': { status: 500, body: {} },
  }
  await withPage(async (page) => {
    const section = page.get('measure-area-floor-plan')
    await page.setPlan('/scans/room.floor-plan.json?v=1')
    assert.deepEqual(page.fetched, [], 'nothing is read while the tool is off')
    page.get('btn-measure-area').click()
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(section.hidden, false)
    assert.match(section.text(), /Floor plan rooms: Room\n/)
    assert.match(section.text(), /Room 1: 14\.2 m² \(rectangle fitted to the walls\)/)
    assert.match(section.text(), /read only; derived, not surveyed/)
    assert.deepEqual(section.children.map((c) => c.tagName), section.children.map(() => 'div'), 'text only, no controls')

    await page.setPlan(null)
    assert.equal(section.hidden, true)
    assert.equal(section.children.length, 0)

    await page.setPlan('/scans/broken.floor-plan.json?v=1')
    assert.match(section.text(), /Could not read the floor plan: the server answered 500/)
    await page.setPlan(null)
    assert.equal(section.hidden, true, 'the error goes with the plan it was about')
    await page.setPlan('/scans/broken.floor-plan.json?v=1')
    assert.equal(page.fetched.length, 3, 'a plan that could not be read is read again')
  }, { plans })
})

test('viewer.html has every element the tool looks up, and viewer.ts installs it once with the editor\'s own scene', () => {
  const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
  const html = read('viewer.html')
  const tool = read('src/viewer/measure-area-tool.ts')
  const looked = [...tool.matchAll(/element(?:<[^>]+>)?\('([^']+)'\)/g)].map((m) => m[1]!)
  assert.deepEqual([...new Set(looked)].sort(), [...PAGE_IDS].sort(), 'the stand-in has what the tool looks up')
  for (const id of looked) assert.equal(html.split(`id="${id}"`).length, 2, `#${id} is in viewer.html once`)
  assert.match(html, /id="btn-measure-area" class="hud-icon-btn" type="button"[^>]*aria-label="Measure area and angles"/)

  const viewer = read('src/viewer/viewer.ts')
  assert.equal(viewer.split('installAreaMeasure({').length, 2)
  const hook = viewer.slice(viewer.indexOf('installAreaMeasure({'), viewer.indexOf('\n})\n', viewer.indexOf('installAreaMeasure({')))
  assert.match(hook, /getScene: \(\) => scene,/)
  assert.match(hook, /getCamera: \(\) => camera,/)
  assert.match(hook, /scanOf: \(scanId\) => world\?\.scans\.find\(\(scan\) => scan\.scanId === scanId\),/)
  assert.match(hook, /editPatches: \(\) => world\?\.editPatches \?\? \[\],/)
  assert.match(hook, /isUnsaved: \(object\) => stitch\?\.isUnsaved\(object\) \?\? false,/)
  assert.match(hook, /testHooks: TEST_HOOKS_ENABLED,/)
})
