/**
 * Scan layers in the headset world editor (src/viewer/xr-scan-layers.ts, called from src/viewer/xr-world.ts), against
 * layer files built by ./khr_glb_fixture.ts and read with GLTFLoader, and a page and a server made here.
 *
 *  - Before a fetch: a layer in another frame or unit, with no file of this server, or a splat over the headset's
 *    gaussian limit is refused from its record.
 *  - The byte limit, through the reader both editors share (readBodyWithin, tested in editor_scan_layers.test.ts):
 *    refused from the Content-Length before the body is read, and as soon as a body without one, or an encoded one, runs
 *    past the limit, in the headset's own words.
 *  - The total across layers: a press over it draws what fits and says why the rest is not drawn; switching a layer off
 *    makes room.
 *  - The points: a LiDAR file's and a splat's fallback, with their linear COLOR_0 as it is, placed by the file's node
 *    under the scan's root; a splat over the gaussian limit, a compressed one and a file that requires what the page
 *    cannot read are refused.
 *  - The panel: a row and a switch per layer, one file at a time, a refusal, a failure and its retry, the A/X and B/Y
 *    buttons in a session, what a press says on the status line and the buzz it gives, and names put in as text.
 *  - The hooks in xr-world.ts and xr-world.html, which other packages edit too.
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as THREE from 'three'
import { assert, assertAlmostEquals, assertEquals, assertMatch, assertStringIncludes, assertThrows } from './assert.ts'
import { buildGlb, loadGlb, UNSIGNED_BYTE, UNSIGNED_SHORT, type PointsNodeSpec } from './khr_glb_fixture.ts'
import {
  XR_BUDGET_WHERE,
  XR_DRAWN_BYTES_MAX,
  XR_LAYER_BUTTONS,
  XR_POINT_SIZE_M,
  XR_PRESS_PULSE,
  XrLayerRefused,
  createXrScanLayers,
  layerButtonPresses,
  newButtonsHeld,
  nextTypeVisibility,
  parseLayerGlb,
  pulseController,
  xrLayerButtonsHint,
  xrLayerPoints,
  xrLayerProblem,
  xrNoRoomProblem,
  xrPressStatus,
  type XrButtonSource,
  type XrLayerStatus,
  type XrPressOutcome,
  type XrScanLayersHost,
} from '../../../src/viewer/xr-scan-layers.ts'
import { RefusedHere, readLayerRecord, type ScanLayerRecord, type ScanLayerType } from '../../../src/viewer/scan-layers.ts'
import { SPLAT_BUDGETS } from '../../../src/viewer/splat-budget.ts'

const KHR = 'KHR_gaussian_splatting'
const SPZ_2 = 'KHR_gaussian_splatting_compression_spz_2'
const MAX_BYTES = SPLAT_BUDGETS.phone.maxBytes
const MAX_SPLATS = SPLAT_BUDGETS.phone.maxSplats
const MIB = 1024 * 1024

// ─── Layer records and files ─────────────────────────────────────────────────

function record(id: string, type: ScanLayerType, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    type,
    file: type === 'lidar-points' ? 'room.lidar.glb' : 'room.splat.glb',
    node: type,
    encoding: type === 'lidar-points' ? 'gltf-points' : KHR,
    frame: 'scan',
    units: 'm',
    producer: 'companion-scan depth-reconstruct',
    count: type === 'lidar-points' ? 3 : 2,
    createdAt: '2026-12-05T10:00:00.000Z',
    source: { job: 'depth-reconstruct' },
    ...extra,
  }
}

function read(value: Record<string, unknown>): ScanLayerRecord {
  const parsed = readLayerRecord(value)
  assert(parsed, 'a layer record')
  return parsed
}

/** The LiDAR file as the server writes it: one node at the root, no transform, COLOR_0 linear float. */
function lidarNode(overrides: Partial<PointsNodeSpec> = {}): PointsNodeSpec {
  return {
    name: 'lidar-points',
    attributes: [
      { semantic: 'POSITION', type: 'VEC3', values: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
      // Linear light: 0.2 is about 0.48 once encoded for the screen, so a conversion on the way in would show.
      { semantic: 'COLOR_0', type: 'VEC3', values: [0.2, 0.4, 0.6, 1, 0, 0, 0, 0, 1] },
      { semantic: '_CONFIDENCE', type: 'SCALAR', componentType: UNSIGNED_BYTE, normalized: true, values: [0, 128, 255] },
      { semantic: '_KEYFRAME', type: 'SCALAR', componentType: UNSIGNED_SHORT, values: [0, 1, 2] },
    ],
    extras: { layer: record('layer-lidar', 'lidar-points') },
    ...overrides,
  }
}

/**
 * The splat file as the server writes it: one KHR_gaussian_splatting primitive, a linear VEC4 COLOR_0 (opacity in
 * alpha), and the splat-to-scan alignment on the node: a half turn about Z, twice the size, and a move.
 */
function splatNode(overrides: Partial<PointsNodeSpec> = {}): PointsNodeSpec {
  return {
    name: 'gaussian-splat',
    attributes: [
      { semantic: 'POSITION', type: 'VEC3', values: [1, 2, 3, 0, 0, 0] },
      { semantic: `${KHR}:ROTATION`, type: 'VEC4', values: [0, 0, 0, 1, 0, 0, 0, 1] },
      { semantic: `${KHR}:SCALE`, type: 'VEC3', values: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1] },
      { semantic: `${KHR}:OPACITY`, type: 'SCALAR', values: [0.9, 0.05] },
      { semantic: `${KHR}:SH_DEGREE_0_COEF_0`, type: 'VEC3', values: [0, 0, 0, 0, 0, 0] },
      { semantic: 'COLOR_0', type: 'VEC4', values: [0.1, 0.2, 0.3, 0.9, 0.5, 0.5, 0.5, 0.05] },
    ],
    extensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } },
    extras: { layer: record('layer-splat', 'gaussian-splat') },
    translation: [0.5, 1, -2],
    rotation: [0, 0, 1, 0],
    scale: [2, 2, 2],
    ...overrides,
  }
}

const lidarGlb = (overrides: Partial<PointsNodeSpec> = {}) => buildGlb([lidarNode(overrides)])
const splatGlb = (overrides: Partial<PointsNodeSpec> = {}, required: string[] = []) => buildGlb([splatNode(overrides)], [KHR, ...required], required)

/** Where `points` puts its point `index` in the scene. */
function placed(points: THREE.Points, index: number): [number, number, number] {
  points.updateWorldMatrix(true, false)
  const position = points.geometry.getAttribute('position')
  const at = new THREE.Vector3(position.getX(index), position.getY(index), position.getZ(index)).applyMatrix4(points.matrixWorld)
  return [at.x, at.y, at.z]
}

function assertPoint(actual: [number, number, number], expected: [number, number, number], what: string): void {
  actual.forEach((value, axis) => assertAlmostEquals(value, expected[axis]!, 1e-6, `${what}, axis ${axis}`))
}

/** A stream that counts how many chunks are read from it and whether it was cancelled. Nothing is read ahead. */
function countedBody(chunk: Uint8Array, chunks: number) {
  const seen = { pulls: 0, cancelled: false }
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulls >= chunks) {
        controller.close()
        return
      }
      seen.pulls += 1
      controller.enqueue(chunk)
    },
    cancel() {
      seen.cancelled = true
    },
  }, { highWaterMark: 0 })
  return { stream, seen }
}

const glbResponse = (glb: ArrayBuffer, headers: Record<string, string> = { 'content-length': String(glb.byteLength) }) =>
  new Response(glb, { status: 200, headers })

// ─── The rules ───────────────────────────────────────────────────────────────

test('a listed layer is refused before a fetch: another frame or unit, no file here, or a splat over the gaussian limit', () => {
  const lidar = read(record('layer-lidar', 'lidar-points'))
  assertEquals(xrLayerProblem(lidar), null)
  assertStringIncludes(xrLayerProblem({ ...lidar, frame: 'world' })!, 'frame "world"')
  assertStringIncludes(xrLayerProblem({ ...lidar, units: 'cm' })!, '"cm", not metres')
  assertEquals(xrLayerProblem({ ...lidar, file: null }), 'Its record names no file on this server.')
  assertEquals(xrLayerProblem({ ...lidar, file: '../elsewhere/room.lidar.glb' }), 'Its record names no file on this server.')
  // LiDAR has no gaussian limit: its bytes are checked when its file is read.
  assertEquals(xrLayerProblem({ ...lidar, count: 50_000_000 }), null)

  const splat = read(record('layer-splat', 'gaussian-splat'))
  assertEquals(xrLayerProblem({ ...splat, count: MAX_SPLATS }), null, 'at the limit')
  assertEquals(
    xrLayerProblem({ ...splat, count: MAX_SPLATS + 1 }),
    `Not drawn here: ${(MAX_SPLATS + 1).toLocaleString()} gaussians, over the ${MAX_SPLATS.toLocaleString()} limit ${XR_BUDGET_WHERE}.`,
  )
  // A count the record does not give is checked on the file's own.
  assertEquals(xrLayerProblem({ ...splat, count: null }), null)
})

test('a LiDAR file is drawn as points with its linear COLOR_0 as it is, and only positions and colours are kept', async () => {
  const file = await parseLayerGlb(lidarGlb())
  const lidar = read(record('layer-lidar', 'lidar-points'))
  const { points, count, skipped } = xrLayerPoints(file.scene, lidar, 'phone', file.unreadRequired)
  assertEquals([count, skipped], [3, 0])
  assertEquals(points.name, 'LiDAR points (layer-lidar)')
  assertEquals(Object.keys(points.geometry.attributes).sort(), ['color', 'position'], 'confidence and keyframe stay in the file')
  const colours = [...points.geometry.getAttribute('color').array].map((value) => Math.round(value * 1e6) / 1e6)
  assertEquals(colours, [0.2, 0.4, 0.6, 1, 0, 0, 0, 0, 1], 'linear, as three\'s vertex colours are; the renderer encodes them')
  const material = points.material as THREE.PointsMaterial
  assertEquals([material.vertexColors, material.sizeAttenuation, material.size], [true, true, XR_POINT_SIZE_M])
  // Arrays of their own: nothing keeps the file's.
  const source = file.scene.getObjectByName('lidar-points') as THREE.Points
  assert(points.geometry.getAttribute('position').array !== source.geometry.getAttribute('position').array, 'a copy')
})

test('a splat is drawn as its fallback points, placed by its node\'s TRS under the scan\'s root, and opaque', async () => {
  const file = await parseLayerGlb(splatGlb())
  const splat = read(record('layer-splat', 'gaussian-splat'))
  const { points, count } = xrLayerPoints(file.scene, splat, 'phone', file.unreadRequired)
  assertEquals(count, 2)
  // RGB of the linear COLOR_0; its alpha, the opacity, is not drawn.
  assertEquals(points.geometry.getAttribute('color').itemSize, 3)
  assertEquals([...points.geometry.getAttribute('color').array].slice(0, 3).map((value) => Math.round(value * 1e6) / 1e6), [0.1, 0.2, 0.3])

  // (1, 2, 3): twice the size (2, 4, 6), a half turn about Z (-2, -4, 6), moved by (0.5, 1, -2): (-1.5, -3, 4). The scan's
  // root puts the scan frame 10 m along x in the Place.
  const root = new THREE.Group()
  root.position.set(10, 0, 0)
  root.add(points)
  assertPoint(placed(points, 0), [8.5, -3, 4], 'the splat centre in the Place')
  assertPoint(placed(points, 1), [10.5, 1, -2], 'the origin of the splat lands on the node\'s move')
})

test('every node above the points places them, and a point without a position is left out', () => {
  // A file read by hand: a parent that moves and turns, and the layer's points under it.
  const file = new THREE.Group()
  const parent = new THREE.Group()
  parent.position.set(0, 0, 5)
  parent.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([1, 0, 0, Number.NaN, 0, 0, 0, 0, 0]), 3))
  const source = new THREE.Points(geometry)
  source.position.set(0, 1, 0)
  source.userData = { layer: record('layer-lidar', 'lidar-points') }
  parent.add(source)
  file.add(parent)
  const { points, count, skipped } = xrLayerPoints(file, read(record('layer-lidar', 'lidar-points')))
  assertEquals([count, skipped], [2, 1])
  assertEquals(Object.keys(points.geometry.attributes), ['position'], 'no COLOR_0, no colours: white points')
  assertEquals((points.material as THREE.PointsMaterial).vertexColors, false)
  // (1, 0, 0) up 1, then a quarter turn about Y (to (0, 1, -1)) and 5 along z.
  assertPoint(placed(points, 0), [0, 1, 4], 'the first point')
  assertPoint(placed(points, 1), [0, 1, 5], 'the third point, now second')
})

test('a splat over the gaussian limit is refused from its file\'s own count, before anything is copied', () => {
  const file = new THREE.Group()
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array((MAX_SPLATS + 1) * 3), 3))
  const source = new THREE.Points(geometry)
  source.userData = { layer: record('layer-splat', 'gaussian-splat', { count: null }), gltfExtensions: { [KHR]: { kernel: 'ellipse' } } }
  file.add(source)
  const error = assertThrows(() => xrLayerPoints(file, read(record('layer-splat', 'gaussian-splat', { count: null }))), XrLayerRefused)
  assertEquals(error.message, `Not drawn here: ${(MAX_SPLATS + 1).toLocaleString()} gaussians, over the ${MAX_SPLATS.toLocaleString()} limit ${XR_BUDGET_WHERE}.`)
})

test('a file that requires what the page cannot read, a compressed splat and a file without the layer are refused', async () => {
  const splat = read(record('layer-splat', 'gaussian-splat'))
  // KHR_gaussian_splatting required: the file does not allow the fallback points, which is all this page draws.
  const required = await parseLayerGlb(splatGlb({}, [KHR]))
  assertEquals(required.unreadRequired, [KHR])
  const error = assertThrows(() => xrLayerPoints(required.scene, splat, 'phone', required.unreadRequired), XrLayerRefused)
  assertEquals(error.message, `The file requires ${KHR}, which this page cannot read.`)
  assertEquals((await parseLayerGlb(splatGlb())).unreadRequired, [], 'the server\'s files only use it')

  // SPZ_2: the positions are in the extension's payload, and GLTFLoader reads zeros.
  const spz = splatNode({
    extensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display', extensions: { [SPZ_2]: { bufferView: 0 } } } },
  })
  const compressed = await loadGlb(buildGlb([{ ...spz, attributes: spz.attributes.map((a) => (a.semantic === 'COLOR_0' ? a : { ...a, noData: true })) }], [KHR, SPZ_2]))
  assertThrows(() => xrLayerPoints(compressed, splat), XrLayerRefused, 'positions are not in the file')

  const lidar = read(record('layer-lidar', 'lidar-points', { id: 'other', node: 'other' }))
  assertThrows(() => xrLayerPoints(new THREE.Group(), lidar), XrLayerRefused, 'Its file has no other node.')
})

test('A or X switches the LiDAR layers and B or Y the splats, once per press, whichever hand presses', () => {
  assertEquals(XR_LAYER_BUTTONS, { 'lidar-points': 4, 'gaussian-splat': 5 })
  const pad = (...down: number[]): XrButtonSource => ({ gamepad: { buttons: Array.from({ length: 7 }, (_, i) => ({ pressed: down.includes(i) })) } })
  const held = newButtonsHeld()
  assertEquals(layerButtonPresses([pad(), pad()], held), [])
  // Trigger, grip and thumbstick are the page's own: they switch nothing.
  assertEquals(layerButtonPresses([pad(0, 1, 3), pad(0, 1, 3)], held), [])
  assertEquals(layerButtonPresses([pad(), pad(4)], held), ['lidar-points'], 'A, on the right')
  assertEquals(layerButtonPresses([pad(), pad(4)], held), [], 'held: not again')
  assertEquals(layerButtonPresses([pad(), pad()], held), [])
  assertEquals(layerButtonPresses([pad(5), pad()], held), ['gaussian-splat'], 'Y, on the left')
  assertEquals(layerButtonPresses([pad(), pad()], held), [])
  assertEquals(layerButtonPresses([pad(4), pad(4)], held), ['lidar-points'], 'both hands at once: once')
  // A controller that goes away lets go of its buttons.
  assertEquals(layerButtonPresses([null, { gamepad: null }], held), [])
  assertEquals(layerButtonPresses([pad(4), pad()], held), ['lidar-points'])

  assertEquals(nextTypeVisibility([{ type: 'lidar-points', visible: false }, { type: 'gaussian-splat', visible: true }], 'lidar-points'), true)
  assertEquals(nextTypeVisibility([{ type: 'lidar-points', visible: false }, { type: 'lidar-points', visible: true }], 'lidar-points'), false)
})

// ─── The panel ───────────────────────────────────────────────────────────────

type Listener = () => void

/** The part of an element the panel uses. It has no innerHTML: a name put in as markup would show here. */
class FakeElement {
  readonly tagName: string
  readonly id: string
  className = ''
  textContent = ''
  hidden = false
  type = ''
  checked = false
  disabled = false
  readonly dataset: Record<string, string> = {}
  children: FakeElement[] = []
  private parent: FakeElement | null = null
  private readonly attributes = new Map<string, string>()
  private readonly listeners = new Map<string, Listener[]>()

  constructor(tagName: string, id = '') {
    this.tagName = tagName
    this.id = id
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) node.parent = this
    this.children.push(...nodes)
  }

  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

/** The elements xr-world.html gives the panel, on a `document` the module finds. */
function fakePage(): Map<string, FakeElement> {
  const byId = new Map(['xr-layers', 'xr-layers-status', 'xr-layers-list'].map((id) => [id, new FakeElement('div', id)]))
  byId.get('xr-layers')!.hidden = true
  ;(globalThis as { document?: unknown }).document = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tagName: string) => new FakeElement(tagName),
  }
  return byId
}

function rows(page: Map<string, FakeElement>) {
  return page.get('xr-layers-list')!.children.map((row) => {
    const [text, toggle] = row.children
    return { row, name: text!.children[0]!.textContent, meta: text!.children[1]!.textContent, toggle: toggle! }
  })
}

function switchRow(page: Map<string, FakeElement>, index: number, on: boolean): void {
  const { toggle } = rows(page)[index]!
  toggle.checked = on
  toggle.fire('change')
}

const SCAN = { scanId: 'scan-1', filename: 'room.glb', name: 'Room' }
const LIST = { scan: 'room.glb', layers: [record('layer-lidar', 'lidar-points'), record('layer-splat', 'gaussian-splat')] }
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

type Route = () => Response | Promise<Response>

/** A Scan server: each path answers from `routes`, anything else 404; every path asked for is recorded. */
function fakeServer(routes: Record<string, Route>) {
  const fetched: string[] = []
  const host: XrScanLayersHost = {
    fetchServer: async (path) => {
      fetched.push(path)
      const route = routes[path]
      return route ? route() : new Response('not found', { status: 404 })
    },
  }
  return { host, fetched }
}

const FILES: Record<string, Route> = {
  '/scans/room.glb/layers': json(LIST),
  '/scans/room.lidar.glb': () => glbResponse(lidarGlb()),
  '/scans/room.splat.glb': () => glbResponse(splatGlb()),
}

/** Lets the fetches, the reads and GLTFLoader's parse settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function scanRoot(): THREE.Group {
  const root = new THREE.Group()
  root.position.set(10, 0, 0)
  return root
}

const drawn = (root: THREE.Object3D) => root.children.filter((child): child is THREE.Points => child instanceof THREE.Points)

test('a scan\'s layers are rows that start off; a switched-on file is drawn under the scan\'s root, and hidden again', async () => {
  const page = fakePage()
  const { host, fetched } = fakeServer(FILES)
  const visibility: number[] = []
  const root = scanRoot()
  const layers = createXrScanLayers({ ...host, drawnChanged: () => visibility.push(drawn(root).filter(child => child.visible).length) })
  await layers.addScan(SCAN, root)
  assertEquals(fetched, ['/scans/room.glb/layers'])
  assertEquals(page.get('xr-layers')!.hidden, false, 'the section shows once a scan lists a layer')
  assertEquals(rows(page).map((row) => [row.name, row.toggle.checked, row.toggle.disabled]), [
    ['LiDAR points · Room', false, false],
    ['Gaussian splat · Room', false, false],
  ])
  assertEquals(rows(page)[0]!.toggle.getAttribute('aria-label'), 'Show LiDAR points · Room')
  assertEquals(page.get('xr-layers-status')!.textContent, 'A layer loads the first time you switch it on.')

  const { toggle } = rows(page)[0]!
  switchRow(page, 0, true)
  await layers.idle()
  await settle()
  assertEquals(fetched, ['/scans/room.glb/layers', '/scans/room.lidar.glb'])
  const [points] = drawn(root)
  assert(points, 'the LiDAR points hang under the scan\'s root')
  assertEquals(points.name, 'LiDAR points (layer-lidar)')
  assertPoint(placed(points, 1), [11, 0, 0], 'the scan root\'s move')
  assertEquals(rows(page)[0]!.meta, '3 points · companion-scan depth-reconstruct · room.lidar.glb')
  assertEquals(rows(page)[0]!.toggle.checked, true)
  assert(rows(page)[0]!.toggle === toggle, 'the switch is the same element, so it keeps its focus')

  switchRow(page, 0, false)
  assertEquals(points.visible, false)
  switchRow(page, 0, true)
  await layers.idle()
  assertEquals(points.visible, true)
  assertEquals(fetched.length, 2, 'shown again without a fetch')

  switchRow(page, 1, true)
  await layers.idle()
  await settle()
  assertEquals(drawn(root).length, 2)
  assertEquals(visibility, [1, 0, 1, 2], 'only a visible layer change needs a preview update')
  assertEquals(rows(page)[1]!.meta, '2 splats · companion-scan depth-reconstruct · room.splat.glb · drawn as points at the splat centres')
})

test('one file is fetched at a time, and a layer switched off while it waits is not fetched', async () => {
  const page = fakePage()
  const lidar = deferred<Response>()
  const { host, fetched } = fakeServer({ ...FILES, '/scans/room.lidar.glb': () => lidar.promise })
  const layers = createXrScanLayers(host)
  const root = scanRoot()
  await layers.addScan(SCAN, root)

  switchRow(page, 0, true)
  switchRow(page, 1, true)
  await settle()
  assertEquals(fetched, ['/scans/room.glb/layers', '/scans/room.lidar.glb'], 'the splat waits for the LiDAR file')
  assertEquals(rows(page)[0]!.meta, 'Loading…')
  assertEquals(rows(page)[1]!.meta, 'Waiting for the layer before it…')
  assertEquals(page.get('xr-layers-status')!.textContent, 'Loading a layer…')

  lidar.resolve(glbResponse(lidarGlb()))
  await layers.idle()
  await settle()
  assertEquals(fetched.slice(1), ['/scans/room.lidar.glb', '/scans/room.splat.glb'], 'then the splat')
  assertEquals(drawn(root).length, 2)

  // Switched off before its turn: nothing is fetched.
  const second = deferred<Response>()
  const other = fakeServer({ ...FILES, '/scans/room.lidar.glb': () => second.promise })
  const page2 = fakePage()
  const layers2 = createXrScanLayers(other.host)
  await layers2.addScan(SCAN, scanRoot())
  switchRow(page2, 0, true)
  switchRow(page2, 1, true)
  switchRow(page2, 1, false)
  second.resolve(glbResponse(lidarGlb()))
  await layers2.idle()
  await settle()
  assertEquals(other.fetched, ['/scans/room.glb/layers', '/scans/room.lidar.glb'])
  assertEquals(layers2.rows()[1]!.state, 'idle')
})

test('a refused layer\'s switch stays off with the reason; a failed load turns it off, and switching it on tries again', async () => {
  const page = fakePage()
  const list = {
    scan: 'room.glb',
    layers: [
      record('layer-lidar', 'lidar-points'),
      record('layer-splat', 'gaussian-splat', { count: MAX_SPLATS + 1 }),
      record('layer-world', 'lidar-points', { frame: 'world', file: 'room.world.glb' }),
    ],
  }
  const { host, fetched } = fakeServer({
    '/scans/room.glb/layers': json(list),
    // A file one byte over the limit, by its Content-Length.
    '/scans/room.lidar.glb': () => new Response(new Uint8Array(8), { headers: { 'content-length': String(MAX_BYTES + 1) } }),
  })
  const layers = createXrScanLayers(host)
  await layers.addScan(SCAN, scanRoot())
  // From the record: never fetched.
  assertEquals(rows(page).map((row) => row.toggle.disabled), [false, true, true])
  assertStringIncludes(rows(page)[1]!.meta, `over the ${MAX_SPLATS.toLocaleString()} limit ${XR_BUDGET_WHERE}`)
  assertStringIncludes(rows(page)[2]!.meta, 'frame "world"')
  switchRow(page, 1, true)
  layers.toggleType('gaussian-splat')
  await layers.idle()
  assertEquals(fetched, ['/scans/room.glb/layers'])
  assertEquals(rows(page)[1]!.toggle.checked, false)

  // From the file's Content-Length: refused, and its switch stays off for good.
  switchRow(page, 0, true)
  await layers.idle()
  assertEquals(rows(page)[0]!.toggle.disabled, true)
  assertEquals(rows(page)[0]!.toggle.checked, false)
  assertEquals(rows(page)[0]!.meta, `Not drawn here: the file is 100.0 MB, over the 100.0 MB limit ${XR_BUDGET_WHERE}.`)
  switchRow(page, 0, true)
  await layers.idle()
  assertEquals(fetched.length, 2, 'a refused file is not asked for again')

  // A failure is not a refusal.
  const failing = fakeServer({ ...FILES, '/scans/room.lidar.glb': () => new Response('busy', { status: 503 }) })
  const page2 = fakePage()
  const layers2 = createXrScanLayers(failing.host)
  const root = scanRoot()
  await layers2.addScan(SCAN, root)
  switchRow(page2, 0, true)
  await layers2.idle()
  assertEquals(rows(page2)[0]!.meta, 'Could not be loaded: the server answered 503. Switch it on to try again.')
  assertEquals([rows(page2)[0]!.toggle.checked, rows(page2)[0]!.toggle.disabled], [false, false])
  failing.fetched.length = 0
  switchRow(page2, 0, true)
  await layers2.idle()
  assertEquals(failing.fetched, ['/scans/room.lidar.glb'], 'switched on again: asked for again')
})

test('each file is read through the shared reader, in the headset\'s words: over the limit by its length, chunked or encoded', async () => {
  assert(new XrLayerRefused('x') instanceof RefusedHere, 'the page\'s own refusals are the shared reader\'s kind')
  const page = fakePage()
  const chunk = new Uint8Array(MIB)
  const declared = countedBody(chunk, 200)
  const chunked = countedBody(chunk, 200)
  const encoded = countedBody(chunk, 200)
  const lidar = (id: string) => ({ ...record(id, 'lidar-points'), file: `${id}.lidar.glb` })
  const { host } = fakeServer({
    '/scans/room.glb/layers': json({ scan: 'room.glb', layers: [lidar('declared'), lidar('chunked'), lidar('encoded')] }),
    '/scans/declared.lidar.glb': () => new Response(declared.stream, { headers: { 'content-length': String(MAX_BYTES + 10 * MIB) } }),
    '/scans/chunked.lidar.glb': () => new Response(chunked.stream),
    // A gzip body's Content-Length is its size on the wire: 4 KB here, and 200 MB once decoded.
    '/scans/encoded.lidar.glb': () => new Response(encoded.stream, { headers: { 'content-length': '4096', 'content-encoding': 'gzip' } }),
  })
  const layers = createXrScanLayers(host)
  await layers.addScan(SCAN, scanRoot())
  for (let i = 0; i < 3; i++) switchRow(page, i, true)
  await layers.idle()
  assertEquals(rows(page).map((row) => row.meta), [
    `Not drawn here: the file is 110.0 MB, over the 100.0 MB limit ${XR_BUDGET_WHERE}.`,
    `Not drawn here: the file runs past the 100.0 MB limit ${XR_BUDGET_WHERE}.`,
    `Not drawn here: the file runs past the 100.0 MB limit ${XR_BUDGET_WHERE}.`,
  ])
  assertEquals([declared.seen.pulls, chunked.seen.pulls, encoded.seen.pulls], [0, MAX_BYTES / MIB + 1, MAX_BYTES / MIB + 1], 'nothing past the limit is read')
  assertEquals([declared.seen.cancelled, chunked.seen.cancelled, encoded.seen.cancelled], [true, true, true])
  assertEquals(rows(page).map((row) => [row.toggle.checked, row.toggle.disabled]), [[false, true], [false, true], [false, true]])
})

const lidarPad = (...down: number[]): XrButtonSource => ({ gamepad: { buttons: Array.from({ length: 6 }, (_, i) => ({ pressed: down.includes(i) })) } })

/** Scans `names`, each with one LiDAR layer of three points in its own file (72 bytes kept once drawn, with colours). */
function lidarScans(names: readonly string[], extra: Record<string, unknown> = {}) {
  const routes: Record<string, Route> = {}
  for (const name of names) {
    routes[`/scans/${name}.glb/layers`] = json({ scan: `${name}.glb`, layers: [{ ...record('layer-lidar', 'lidar-points', extra), file: `${name}.lidar.glb` }] })
    routes[`/scans/${name}.lidar.glb`] = () => glbResponse(lidarGlb())
  }
  return routes
}

test('the points kept for every layer together stay within a total: a press past it draws what fits and says why the rest is not', async () => {
  // The headset's own total: twice the phone's per-file limit, so any two of the server's layer files that pass it fit.
  assertEquals(XR_DRAWN_BYTES_MAX, 2 * MAX_BYTES)
  assertEquals(xrNoRoomProblem(), 'Not drawn: with the layers already shown it would pass the 200.0 MB of points the headset editor keeps at once. Switch another layer off first.')

  // Three scans' LiDAR layers keep 72 bytes each; a page made with a total of 160 bytes holds two.
  const page = fakePage()
  const names = ['a', 'b', 'c']
  const { host, fetched } = fakeServer(lidarScans(names))
  const reports: XrLayerStatus[] = []
  host.report = (status) => reports.push(status)
  const layers = createXrScanLayers(host, 'phone', 160)
  const roots = names.map(() => scanRoot())
  for (const [i, name] of names.entries()) await layers.addScan({ scanId: name, filename: `${name}.glb`, name: name.toUpperCase() }, roots[i]!)
  const files = () => fetched.filter((path) => path.endsWith('.lidar.glb'))

  layers.readButtons([lidarPad(), lidarPad(4)])
  await layers.idle()
  await settle()
  assertEquals(roots.map((root) => drawn(root).length), [1, 1, 0])
  assertEquals(rows(page).map((row) => row.toggle.checked), [true, true, false])
  assertEquals(rows(page)[2]!.meta, xrNoRoomProblem(160))
  assertEquals(rows(page)[2]!.toggle.disabled, false, 'its switch still works')
  assertEquals(files(), ['/scans/a.lidar.glb', '/scans/b.lidar.glb'], 'the third is refused from its record, before a fetch')
  assertEquals(reports.at(-1), {
    text: '2 LiDAR layers drawn; 1 not drawn: with the layers already shown it would pass the 160 B of points the headset editor keeps at once. Switch another layer off first.',
    tone: 'error',
  })

  // Switching one off makes room: the third is drawn, and the hidden layer's points are let go for it.
  switchRow(page, 0, false)
  switchRow(page, 2, true)
  await layers.idle()
  await settle()
  assertEquals(roots.map((root) => drawn(root).length), [0, 1, 1])
  assertEquals(rows(page)[2]!.meta, '3 points · companion-scan depth-reconstruct · c.lidar.glb')
  // The first, switched on again, would pass the total beside the two shown: refused before a fetch, and said so.
  switchRow(page, 0, true)
  await layers.idle()
  assertEquals(rows(page)[0]!.meta, xrNoRoomProblem(160))
  assertEquals(files(), ['/scans/a.lidar.glb', '/scans/b.lidar.glb', '/scans/c.lidar.glb'])
})

test('a hidden layer keeps its points until another needs the room, the longest hidden first; a record without a count is measured once read', async () => {
  const page = fakePage()
  const names = ['a', 'b', 'c']
  // No count in the records: nothing is known before each file is read, and its points are measured after.
  const { host, fetched } = fakeServer(lidarScans(names, { count: null }))
  const layers = createXrScanLayers(host, 'phone', 160)
  const roots = names.map(() => scanRoot())
  for (const [i, name] of names.entries()) await layers.addScan({ scanId: name, filename: `${name}.glb`, name: name.toUpperCase() }, roots[i]!)
  const files = () => fetched.filter((path) => path.endsWith('.lidar.glb'))

  switchRow(page, 0, true)
  switchRow(page, 1, true)
  switchRow(page, 2, true)
  await layers.idle()
  await settle()
  // The third was fetched and read, then not drawn: its points are let go, not kept.
  assertEquals(roots.map((root) => drawn(root).length), [1, 1, 0])
  assertEquals(rows(page)[2]!.meta, xrNoRoomProblem(160))
  assertEquals(files().length, 3)

  // Both drawn layers hidden, a first, then b: their points stay, and showing b again needs no fetch.
  switchRow(page, 0, false)
  switchRow(page, 1, false)
  switchRow(page, 1, true)
  await layers.idle()
  assertEquals(files().length, 3)
  switchRow(page, 1, false)
  // c needs room for 72 bytes beside the 144 kept: a, hidden longest, is let go; b stays.
  switchRow(page, 2, true)
  await layers.idle()
  await settle()
  assertEquals(roots.map((root) => drawn(root).length), [0, 1, 1])
  assertEquals(layers.rows().map((row) => row.state), ['idle', 'ready', 'ready'])
  switchRow(page, 1, true)
  await layers.idle()
  assertEquals(files().length, 4, 'b is shown again from the points it kept')
  assertEquals(drawn(roots[1]!)[0]!.visible, true)
})

test('a press says on the status line what it did: no layers, hidden, loading, drawn, not drawn with the reason, or failed', () => {
  const lidar: XrPressOutcome = { type: 'lidar-points', shown: true, listed: 2, loading: 0, drawn: 0, refused: [], failed: [] }
  const splat: XrPressOutcome = { ...lidar, type: 'gaussian-splat' }
  assertEquals(xrPressStatus({ ...lidar, listed: 0 }), { text: 'No LiDAR layers are listed for this world\'s scans.', tone: 'info' })
  assertEquals(xrPressStatus({ ...splat, listed: 0 }), { text: 'No splats are listed for this world\'s scans.', tone: 'info' })
  assertEquals(xrPressStatus({ ...lidar, shown: false }), { text: 'LiDAR layers hidden.', tone: 'info' })
  assertEquals(xrPressStatus({ ...splat, shown: false }), { text: 'Splats hidden.', tone: 'info' })
  assertEquals(xrPressStatus({ ...lidar, loading: 2 }), { text: 'Loading 2 LiDAR layers…', tone: 'info' })
  assertEquals(xrPressStatus({ ...splat, loading: 1 }), { text: 'Loading 1 splat…', tone: 'info' })
  assertEquals(xrPressStatus({ ...lidar, drawn: 2 }), { text: '2 LiDAR layers drawn.', tone: 'info' })
  assertEquals(xrPressStatus({ ...splat, drawn: 1 }), { text: '1 splat drawn.', tone: 'info' })
  // Refused: the row's reason, short.
  assertEquals(
    xrPressStatus({ ...lidar, drawn: 1, refused: [`Not drawn here: the file is 110.0 MB, over the 100.0 MB limit ${XR_BUDGET_WHERE}.`] }),
    { text: `1 LiDAR layer drawn; 1 not drawn: the file is 110.0 MB, over the 100.0 MB limit ${XR_BUDGET_WHERE}.`, tone: 'error' },
  )
  assertEquals(
    xrPressStatus({ ...splat, refused: ['The file requires KHR_gaussian_splatting, which this page cannot read.', 'It holds no points to draw.'] }),
    { text: '2 not drawn: the file requires KHR_gaussian_splatting, which this page cannot read (and 1 more).', tone: 'error' },
  )
  // Failed: the error's words.
  assertEquals(
    xrPressStatus({ ...lidar, drawn: 1, failed: ['the server answered 503'] }),
    { text: '1 LiDAR layer drawn; 1 failed: the server answered 503.', tone: 'error' },
  )
  assertEquals(
    xrPressStatus({ ...lidar, refused: ['Not drawn: with the layers already shown it would pass the 200.0 MB of points the headset editor keeps at once. Switch another layer off first.'], failed: ['the server answered 500'] }).text,
    '1 not drawn: with the layers already shown it would pass the 200.0 MB of points the headset editor keeps at once. Switch another layer off first; 1 failed: the server answered 500.',
  )
  assertEquals(xrPressStatus(lidar), { text: 'No LiDAR layers drawn.', tone: 'info' })

  // The buttons a session's first line names, for the types listed.
  assertEquals(xrLayerButtonsHint([]), '')
  assertEquals(xrLayerButtonsHint([{ type: 'lidar-points' }]), 'A or X shows or hides the LiDAR layers.')
  assertEquals(xrLayerButtonsHint([{ type: 'gaussian-splat' }]), 'B or Y shows or hides the splats.')
  assertEquals(xrLayerButtonsHint([{ type: 'gaussian-splat' }, { type: 'lidar-points' }]), 'A or X shows or hides the LiDAR layers, B or Y the splats.')
})

test('in a session each press says what it did, once it is known, and a later press is not spoken over', async () => {
  fakePage()
  const lidar = deferred<Response>()
  const { host } = fakeServer({
    '/scans/room.glb/layers': json({ scan: 'room.glb', layers: [
      record('layer-lidar', 'lidar-points'),
      { ...record('broken', 'lidar-points'), file: 'broken.lidar.glb' },
      record('layer-splat', 'gaussian-splat', { count: MAX_SPLATS + 1 }),
    ] }),
    '/scans/room.lidar.glb': () => lidar.promise,
    '/scans/broken.lidar.glb': () => new Response('busy', { status: 503 }),
  })
  const reports: XrLayerStatus[] = []
  const listed: number[] = []
  host.report = (status) => reports.push(status)
  host.listed = () => listed.push(reports.length)
  const layers = createXrScanLayers(host)
  await layers.addScan({ scanId: 'scan-0', filename: 'none.glb', name: 'None' }, scanRoot())
  assertEquals(listed, [], 'a scan without layers names no buttons')
  await layers.addScan(SCAN, scanRoot())
  assertEquals(listed, [0], 'a scan with layers lets the status line name the buttons')

  layers.readButtons([lidarPad(), lidarPad(4)])
  assertEquals(reports, [{ text: 'Loading 2 LiDAR layers…', tone: 'info' }])
  lidar.resolve(glbResponse(lidarGlb()))
  await layers.idle()
  await settle()
  assertEquals(reports.at(-1), { text: '1 LiDAR layer drawn; 1 failed: the server answered 503.', tone: 'error' })

  layers.readButtons([lidarPad(), lidarPad()])
  layers.readButtons([lidarPad(4), lidarPad()])
  assertEquals(reports.at(-1), { text: 'LiDAR layers hidden.', tone: 'info' })

  // Refused from its record: said at once, with the reason.
  layers.readButtons([lidarPad(5), lidarPad()])
  assertEquals(reports.at(-1), {
    text: `1 not drawn: ${(MAX_SPLATS + 1).toLocaleString()} gaussians, over the ${MAX_SPLATS.toLocaleString()} limit ${XR_BUDGET_WHERE}.`,
    tone: 'error',
  })

  // Shown and hidden again before the failed file is asked for again: the first press does not speak after the second.
  layers.readButtons([lidarPad(), lidarPad()])
  layers.readButtons([lidarPad(4), lidarPad()])
  layers.readButtons([lidarPad(), lidarPad()])
  layers.readButtons([lidarPad(4), lidarPad()])
  const count = reports.length
  await layers.idle()
  await settle()
  assertEquals(reports.length, count)
  assertEquals(reports.at(-1), { text: 'LiDAR layers hidden.', tone: 'info' })
})

test('a press buzzes the controller that made it, where the browser can, and a controller that cannot buzz still works', async () => {
  const pulses: Array<[string, number, number]> = []
  const buzzing = (hand: string, ...down: number[]): XrButtonSource => ({
    gamepad: {
      buttons: Array.from({ length: 6 }, (_, i) => ({ pressed: down.includes(i) })),
      hapticActuators: [{ pulse: (value: number, ms: number) => { pulses.push([hand, value, ms]); return Promise.resolve(true) } }],
    },
  })
  const page = fakePage()
  const { host } = fakeServer(FILES)
  const layers = createXrScanLayers(host)
  await layers.addScan(SCAN, scanRoot())
  layers.readButtons([buzzing('left'), buzzing('right', 4)])
  assertEquals(pulses, [['right', XR_PRESS_PULSE.intensity, XR_PRESS_PULSE.ms]], 'the right hand pressed A')
  layers.readButtons([buzzing('left'), buzzing('right', 4)])
  assertEquals(pulses.length, 1, 'held: no second buzz')
  layers.readButtons([buzzing('left', 5), buzzing('right')])
  assertEquals(pulses.at(-1), ['left', XR_PRESS_PULSE.intensity, XR_PRESS_PULSE.ms])
  await layers.idle()
  assertEquals(rows(page).map((row) => row.toggle.checked), [true, true], 'and the presses switched the layers')

  // Without haptics, with a pulse that throws, or one that fails later: no buzz, and nothing breaks.
  const rejecting = Promise.reject(new Error('no actuator'))
  for (const source of [
    null,
    { gamepad: null },
    { gamepad: { buttons: [] } },
    { gamepad: { buttons: [], hapticActuators: [] } },
    { gamepad: { buttons: [], hapticActuators: [{}] } },
    { gamepad: { buttons: [], hapticActuators: [{ pulse: () => { throw new Error('busy') } }] } },
    { gamepad: { buttons: [], hapticActuators: [{ pulse: () => rejecting }] } },
  ] satisfies Array<XrButtonSource | null>) pulseController(source)
  await settle()
})

test('in a session A or X shows or hides every LiDAR layer and B or Y every splat, loading each the first time', async () => {
  const page = fakePage()
  const { host, fetched } = fakeServer({
    ...FILES,
    '/scans/hall.glb/layers': json({ scan: 'hall.glb', layers: [{ ...record('layer-lidar', 'lidar-points'), file: 'hall.lidar.glb' }] }),
    '/scans/hall.lidar.glb': () => glbResponse(lidarGlb()),
  })
  const layers = createXrScanLayers(host)
  const room = scanRoot()
  const hall = new THREE.Group()
  await layers.addScan(SCAN, room)
  await layers.addScan({ scanId: 'scan-2', filename: 'hall.glb', name: 'Hall' }, hall)
  const pad = (...down: number[]): XrButtonSource => ({ gamepad: { buttons: Array.from({ length: 6 }, (_, i) => ({ pressed: down.includes(i) })) } })

  layers.readButtons([pad(), pad(4)])
  layers.readButtons([pad(), pad(4)])
  await layers.idle()
  await settle()
  assertEquals(fetched.filter((path) => path.endsWith('.lidar.glb')), ['/scans/room.lidar.glb', '/scans/hall.lidar.glb'], 'once each, one after the other')
  assertEquals([drawn(room).length, drawn(hall).length], [1, 1])
  assertEquals(rows(page).map((row) => row.toggle.checked), [true, false, true])

  layers.readButtons([pad(), pad()])
  layers.readButtons([pad(4), pad()])
  assertEquals([...drawn(room), ...drawn(hall)].map((points) => points.visible), [false, false], 'X hides them all')

  layers.readButtons([pad(), pad(5)])
  await layers.idle()
  await settle()
  assertEquals(drawn(room).length, 2, 'B drew the splat')
  assertEquals(rows(page).map((row) => row.toggle.checked), [false, true, false])
})

test('names and messages go in as text, and what a server answers instead of a list is said, not drawn', async () => {
  const page = fakePage()
  const name = '<img src=x onerror="alert(1)">'
  const { host } = fakeServer({
    '/scans/room.glb/layers': json(LIST),
    '/scans/a.glb/layers': () => new Response('<!doctype html><title>Scan</title>', { headers: { 'content-type': 'text/html' } }),
    '/scans/b.glb/layers': json({ scan: 'other.glb', layers: [] }),
    '/scans/c.glb/layers': () => new Response('down', { status: 500 }),
  })
  const layers = createXrScanLayers(host)
  // A server without the route, or without the scan, answers 404: nothing to list, nothing said.
  await layers.addScan({ scanId: 'scan-0', filename: 'none.glb', name: 'None' }, scanRoot())
  assertEquals(page.get('xr-layers')!.hidden, true)
  assertEquals(page.get('xr-layers-list')!.children.length, 0)

  await layers.addScan({ ...SCAN, name }, scanRoot())
  assertEquals(rows(page)[0]!.name, `LiDAR points · ${name}`)
  for (const element of [...page.values(), ...page.get('xr-layers-list')!.children]) {
    assert(!('innerHTML' in element), 'nothing is written as markup')
  }

  await layers.addScan({ scanId: 'scan-a', filename: 'a.glb', name: 'A' }, scanRoot())
  await layers.addScan({ scanId: 'scan-b', filename: 'b.glb', name: 'B' }, scanRoot())
  await layers.addScan({ scanId: 'scan-c', filename: 'c.glb', name: name }, scanRoot())
  assertEquals(
    page.get('xr-layers-status')!.textContent,
    `Could not read the layers of A (the answer is not a layer list); B (the list is for other.glb); ${name} (the server answered 500).`,
  )
  assertEquals(layers.rows().length, 2, 'only the room\'s layers are rows')
})

// ─── The hooks in the hub files ──────────────────────────────────────────────

const source = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

/** One method of the HeadsetWorldEditor class, from its declaration to its closing brace at two spaces. */
function method(text: string, name: string): string {
  const start = text.search(new RegExp(`\\n  (?:private )?(?:async )?${name}\\(`))
  assert(start !== -1, `${name} is declared`)
  const end = text.indexOf('\n  }\n', start)
  assert(end !== -1, `${name} closes`)
  return text.slice(start, end)
}

test('xr-world.ts asks for each scan\'s layers under its root, reads the buttons in a session, and reads no other button', () => {
  const world = source('src/viewer/xr-world.ts')
  assertMatch(world, /import \{ createXrScanLayers, xrLayerButtonsHint \} from '\.\/xr-scan-layers(\.ts)?'/)
  // The layer files carry the page's access token, as every other request it makes, and go through the Place for a link
  // holder that /scans refuses (editor_share_scans.test.ts).
  assertMatch(world, /createXrScanLayers\(\{\s*fetchServer: \(path\) => this\.fetchScanFile\(path\),/)
  assertMatch(method(world, 'fetchScanFile'), /requestScanFile\(path, \(through\) => fetch\(addAccessToken\(through, this\.token\)\), \(\) => this\.scanAccess\(\), \(\) => \{ this\.scansRefused = true \}\)/)
  // The panel is not seen in a session: a press says what it did on the status line, and a scan's layers, once listed,
  // put A/X and B/Y in the line a session starts with.
  assertMatch(world, /report: \(\{ text, tone \}\) => this\.setStatus\(text, tone\),/)
  assertMatch(world, /listed: \(\) => this\.showLayerButtons\(\),/)
  assertStringIncludes(method(world, 'enterVr'), 'this.setStatus(this.vrIntro())')
  assertMatch(method(world, 'vrIntro'), /xrLayerButtonsHint\(this\.layers\.rows\(\)\)/)
  const showButtons = method(world, 'showLayerButtons')
  assertStringIncludes(showButtons, 'this.renderer.xr.isPresenting')
  assertStringIncludes(showButtons, 'this.setStatus(this.vrIntro())')

  const frame = method(world, 'frame')
  const presenting = frame.slice(0, frame.indexOf('} else {'))
  assertStringIncludes(presenting, 'this.layers.readButtons(this.inputSources)')

  const loadScan = method(world, 'loadScan')
  const added = loadScan.indexOf('this.scanRoots.add(root)')
  // Listed by the name the scan goes by (shownScanName), so the call hands in a copy of the scan with that name.
  const asked = loadScan.indexOf('this.layers.addScan({ ...scan, name }, root)')
  const glb = loadScan.indexOf('await readScanSource(')
  assert(added !== -1 && asked !== -1 && glb !== -1, 'the root, the layer list and the GLB')
  assert(added < asked && asked < glb, 'the root is in the scene and its layers are asked for before the GLB is awaited')
  assertEquals(loadScan.match(/this\.scanRoots\.add\(root\)/g)?.length, 1, 'the root is added once')
  assertMatch(loadScan, /root\.add\(gltf\.scene\)\s*(?:\/\/[^\n]*\n\s*)?this\.layers\.addPhonePoints\(\{ \.\.\.scan, name \}, gltf\.scene\)/, 'the phone\'s points, once the GLB is in, under the name the scan\'s other layers have')

  // A/X and B/Y are the layers' (XR_LAYER_BUTTONS): the page itself reads the trigger and grip as events and the
  // thumbstick's axes, and no button by index. A binding added here would clash.
  assertEquals(/\.buttons\s*\[|buttons\.at\(/.test(world), false, 'xr-world.ts reads no gamepad button of its own')
})

/**
 * The headset page's part of the one stylesheet (public/styles/app.css), its rules without the page class they are
 * scoped under.
 */
function xrStyles(): string {
  const css = source('public/styles/app.css')
  const start = css.indexOf('/* ===== PAGE: xr-world ===== */')
  const end = css.indexOf('/* ===== PAGE: 404 ===== */', start)
  assert(start !== -1 && end !== -1, 'app.css has the headset page\'s section')
  return css.slice(start, end).split('.page-xr-world ').join('')
}

test('xr-world.html has the panel the module fills, with targets of 48 px and text of 14 px or more', () => {
  const html = source('xr-world.html')
  const css = xrStyles()
  assertMatch(html, /<details id="xr-layers" class="layers" hidden>/)
  assertMatch(html, /<p id="xr-layers-status" class="layers-status" role="status" aria-live="polite"><\/p>/)
  assertMatch(html, /<div id="xr-layers-list" class="layers-list"><\/div>/)
  assertMatch(html, /<strong>A or X<\/strong>[^<]*LiDAR[^<]*<strong>B or Y<\/strong>[^<]*splat/)
  // The help a person reads before entering VR names the layer buttons beside the trigger, grip and thumbstick.
  const help = html.slice(html.indexOf('<ul class="help">'), html.indexOf('</ul>'))
  assertMatch(help, /<li><strong>A or X<\/strong>[^<]*LiDAR[^<]*<\/li>/)
  assertMatch(help, /<li><strong>B or Y<\/strong>[^<]*splats?[^<]*<\/li>/)
  assertMatch(css, /\.layer-row \{[^}]*min-height: 48px;/)
  assertMatch(css, /\.layers > summary \{[^}]*padding: 13px 0;[^}]*line-height: 22px;/)
  for (const rule of ['.layers > summary', '.layers-status, .layers-help', '.layer-name', '.layer-meta', '.help', '#xr-status']) {
    const body = css.slice(css.indexOf(`${rule} {`)).split('}')[0]!
    const size = Number(/font-size: (\d+)px/.exec(body)?.[1])
    assert(size >= 14, `${rule} is ${size}px`)
  }
})

// ─── The phone's LiDAR points ────────────────────────────────────────────────

/** A scan's GLB as the headset loads it: the phone's LiDAR points, hidden (hideDepthLayer), and another cloud. */
function phoneGlb(): { glb: THREE.Group; depth: THREE.Points; cloud: THREE.Points } {
  const points = (values: number[]) => new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(values), 3)))
  const depth = points([0, 0, 0, 1, 0, 0])
  depth.userData['type'] = 'lidar_depth_points'
  depth.visible = false
  const cloud = points([0, 0, 0])
  const glb = new THREE.Group()
  glb.add(depth, cloud)
  return { glb, depth, cloud }
}

test('a scan whose GLB carries the phone\'s LiDAR points shows those alone: one row, off, and no server LiDAR file', async () => {
  const page = fakePage()
  const { host, fetched } = fakeServer(FILES)
  let listed = 0
  const layers = createXrScanLayers({ ...host, listed: () => { listed += 1 } })
  const root = scanRoot()
  await layers.addScan(SCAN, root)
  const { glb, depth, cloud } = phoneGlb()
  root.add(glb)
  layers.addPhonePoints(SCAN, glb)

  assertEquals(rows(page).map((row) => [row.name, row.toggle.checked]), [['Gaussian splat · Room', false], ['LiDAR points · Room', false]])
  assertEquals(rows(page)[1]!.meta, `2 points · recorded on the phone · in the scan's GLB`)
  assertEquals(listed, 2, 'the status line can name the buttons')
  assertEquals(depth.visible, false, 'it starts off, as everywhere')

  layers.toggleType('lidar-points')
  assert(depth.visible, 'A or X shows the phone\'s points')
  assert(cloud.visible, 'the point cloud is not this switch\'s')
  assert(depth.material instanceof THREE.PointsMaterial && depth.material.size === XR_POINT_SIZE_M)
  switchRow(page, 1, false)
  assertEquals(depth.visible, false)
  await layers.idle()
  assertEquals(fetched, ['/scans/room.glb/layers'], 'no LiDAR file is asked for')
})

test('the phone\'s points take the place of a server LiDAR layer already shown, and of one listed after them', async () => {
  const page = fakePage()
  const { host } = fakeServer(FILES)
  const layers = createXrScanLayers(host)
  const root = scanRoot()
  await layers.addScan(SCAN, root)
  switchRow(page, 0, true)
  await layers.idle()
  await settle()
  assertEquals(drawn(root).length, 1, 'the server\'s LiDAR is drawn')
  const { glb, depth } = phoneGlb()
  root.add(glb)
  layers.addPhonePoints(SCAN, glb)
  assertEquals(drawn(root).length, 0, 'and gone once the phone\'s points are there')
  assert(depth.visible, 'which the switch now shows')
  assertEquals(rows(page).map((row) => [row.name, row.toggle.checked]), [['Gaussian splat · Room', false], ['LiDAR points · Room', true]])

  // A GLB that arrives before the list: the server's LiDAR record is never a row.
  const other = fakePage()
  const second = createXrScanLayers(fakeServer(FILES).host)
  const early = phoneGlb()
  second.addPhonePoints(SCAN, early.glb)
  await second.addScan(SCAN, scanRoot())
  assertEquals(rows(other).map((row) => row.name), ['LiDAR points · Room', 'Gaussian splat · Room'])
  assertEquals(rows(other)[0]!.meta, `2 points · recorded on the phone · in the scan's GLB`)

  // A GLB without them changes nothing.
  const plain = fakePage()
  const third = createXrScanLayers(fakeServer(FILES).host)
  await third.addScan(SCAN, scanRoot())
  third.addPhonePoints(SCAN, new THREE.Group())
  assertEquals(rows(plain).map((row) => row.name), ['LiDAR points · Room', 'Gaussian splat · Room'])
})
