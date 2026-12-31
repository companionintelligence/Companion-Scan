/**
 * The Scan layers section of the editor's Layers tab (src/viewer/scan-layers-panel.ts), against a page and a host made
 * here: the elements viewer.html gives it, and a host whose server, loaders and scene are fakes that record what they
 * were asked. The layer files are GLBs built by ./khr_glb_fixture.ts and read with GLTFLoader, as the editor reads them.
 *
 *  - The selected scan's layer list is asked for once and each layer is a row; a row's file loads when it is switched
 *    on, and its points or splat hang under the scan's root where the file's node puts them.
 *  - A layered GLB opened as a scan: its LiDAR node is a row of its own and starts shown; its splat starts hidden and
 *    is drawn by Spark in the fallback points' place when switched on (G4).
 *  - The LiDAR controls, the bundle download, the device's splat limits (count and bytes), a Place switch mid-load, and
 *    what the section says when there is nothing to list.
 *  - On a phone: a splat's switch refused only when no SH degree fits; a 500,000-gaussian file at degree 2 drawn, one at
 *    degree 3 refused as it is read, and a file whose own degree puts it over refused once read, each with its reason.
 *  - A splat layer the server placed again (a new updatedAt) is drawn again; a mirrored embedded splat is refused; a
 *    linear-colour splat's row says it is drawn approximately.
 *  - A scan whose GLB carries the phone's LiDAR points shows those (the Depth row), not the server's LiDAR layer.
 */
import { assert, assertAlmostEquals, assertEquals } from './assert.ts'
import { buildGlb, loadGlb, UNSIGNED_BYTE, type AttributeSpec, type PointsNodeSpec } from './khr_glb_fixture.ts'
import * as THREE from 'three'
import { test } from 'node:test'
import { PHONE_POINTS_NOTE, createScanLayersPanel, type ScanLayersHost } from '../../../src/viewer/scan-layers-panel.ts'
import { LIDAR_POINT_SIZE, confidenceColor, estimateSplatLayerBytes, type ScanLayerType } from '../../../src/viewer/scan-layers.ts'
import { LINEAR_SPLAT_NOTE, shSemantic, threeAttributeName } from '../../../src/viewer/khr-splat.ts'
import { SPLAT_BUDGETS } from '../../../src/viewer/splat-budget.ts'
import { applyCompareStyle, baseMaterial, PLAIN_STYLE } from '../../../src/viewer/compare-style.ts'
import type { LoadedSplat } from '../../../src/viewer/splat-viewer.ts'

const KHR = 'KHR_gaussian_splatting'

// ─── A page ──────────────────────────────────────────────────────────────────

type Listener = (event: { target: FakeElement }) => void

/** The part of an element the panel reads and writes. */
class FakeElement {
  readonly tagName: string
  readonly id: string
  className = ''
  textContent = ''
  hidden = false
  href = ''
  type = ''
  checked = false
  disabled = false
  value = ''
  min = ''
  max = ''
  step = ''
  readonly dataset: Record<string, string> = {}
  readonly style: Record<string, string> = {}
  children: FakeElement[] = []
  private readonly attributes = new Map<string, string>()
  private readonly listeners = new Map<string, Listener[]>()

  constructor(tagName: string, id = '') {
    this.tagName = tagName
    this.id = id
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes)
  }

  appendChild(node: FakeElement): FakeElement {
    this.children.push(node)
    return node
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes]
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
    for (const listener of this.listeners.get(type) ?? []) listener({ target: this })
  }
}

/** The section's elements, as viewer.html has them, on a `document` the panel finds. */
function fakePage(): Map<string, FakeElement> {
  const ids = ['scan-layers-status', 'scan-layers-list', 'scan-layers-lidar-style', 'scan-layers-download',
    'scan-layers-point-size', 'scan-layers-point-size-value', 'scan-layers-color']
  const byId = new Map(ids.map((id) => [id, new FakeElement(id === 'scan-layers-download' ? 'a' : 'div', id)]))
  ;(globalThis as { document?: unknown }).document = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tagName: string) => new FakeElement(tagName),
  }
  return byId
}

/** The rows of the list: name, meta line and switch. */
function rows(page: Map<string, FakeElement>): Array<{ name: string; meta: string; toggle: FakeElement }> {
  return page.get('scan-layers-list')!.children.map((row) => {
    const [left, toggle] = row.children
    return { name: left!.children[0]!.textContent, meta: left!.children[1]!.textContent, toggle: toggle! }
  })
}

function switchRow(page: Map<string, FakeElement>, index: number, on: boolean): void {
  const { toggle } = rows(page)[index]!
  toggle.checked = on
  toggle.fire('change')
}

// ─── A host ──────────────────────────────────────────────────────────────────

const SCAN = { scanId: 'scan-1', filename: 'room.glb', name: 'Room' }

type FileRoute = () => Response | Promise<Response>

/**
 * A host whose server answers the layer list with `answer` and each layer file from `files` (404 for any other), and
 * reads a file's bytes with GLTFLoader as the editor does, or with `parse`. `glbs` lists the layer files asked for.
 */
function fakeHost(answer: () => Response, files: Record<string, FileRoute> = {}, parse?: (bytes: ArrayBuffer) => Promise<THREE.Object3D>) {
  const calls = { fetched: [] as string[], glbs: [] as string[], parsed: 0, splats: [] as string[], disposedScenes: 0, disposedSplats: 0, changed: 0 }
  const root = new THREE.Group()
  const state = { generation: 0, selected: true as boolean, scansRefused: false }
  let made = 0
  const host: ScanLayersHost = {
    selectedScan: () => (state.selected ? SCAN : null),
    scanRoot: () => root,
    generation: () => state.generation,
    fetchServer: async (path) => {
      calls.fetched.push(path)
      if (path.endsWith('/layers')) return answer()
      calls.glbs.push(path)
      const file = files[path]
      return file ? file() : new Response('not found', { status: 404 })
    },
    parseGlb: async (bytes) => {
      calls.parsed += 1
      return parse ? parse(bytes) : loadGlb(bytes)
    },
    loadSplat: async (source) => {
      assert(source.kind === 'file' && source.fileBytes.byteLength > 0, 'Spark is handed the PLY bytes')
      calls.splats.push(source.fileName)
      return { id: `splat-${++made}`, label: source.fileName, mesh: new THREE.Object3D() } as unknown as LoadedSplat
    },
    disposeSplat: (loaded) => {
      calls.disposedSplats += 1
      loaded.mesh.removeFromParent()
    },
    attachSpark: () => {},
    disposeScene: () => {
      calls.disposedScenes += 1
    },
    downloadHref: (path) => `https://scan.example.org:5173${path}`,
    scansRefused: () => state.scansRefused,
    changed: () => {
      calls.changed += 1
    },
  }
  return { host, calls, root, state }
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status })

/** A layer file as the server sends it: its bytes and their length. */
const glbResponse = (glb: ArrayBuffer) => new Response(glb, { headers: { 'content-length': String(glb.byteLength) } })

/** Lets the fetches, GLTFLoader's parse and the loads settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

// ─── Layer files ─────────────────────────────────────────────────────────────

function record(id: string, type: ScanLayerType, extra: Record<string, unknown> = {}) {
  return {
    id,
    type,
    file: type === 'lidar-points' ? 'room.lidar.glb' : 'room.splat.glb',
    node: type,
    encoding: type === 'lidar-points' ? 'points' : KHR,
    frame: 'scan',
    units: 'm',
    producer: 'depth-reconstruct',
    count: 3,
    createdAt: '2026-12-05T10:00:00.000Z',
    source: 'room.glb',
    ...extra,
  }
}

function lidarNode(overrides: Partial<PointsNodeSpec> = {}): PointsNodeSpec {
  return {
    name: 'lidar-points',
    attributes: [
      { semantic: 'POSITION', type: 'VEC3', values: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
      { semantic: 'COLOR_0', type: 'VEC3', componentType: UNSIGNED_BYTE, normalized: true, values: [255, 0, 0, 0, 255, 0, 0, 0, 255] },
      { semantic: '_CONFIDENCE', type: 'SCALAR', componentType: UNSIGNED_BYTE, normalized: true, values: [0, 128, 255] },
    ],
    extras: { layer: record('layer-lidar', 'lidar-points') },
    ...overrides,
  }
}

function splatNode(overrides: Partial<PointsNodeSpec> = {}): PointsNodeSpec {
  return {
    name: 'gaussian-splat',
    attributes: [
      { semantic: 'POSITION', type: 'VEC3', values: [0, 0, 0, 1, 1, 1] },
      { semantic: `${KHR}:ROTATION`, type: 'VEC4', values: [0, 0, 0, 1, 0, 0, 0, 1] },
      { semantic: `${KHR}:SCALE`, type: 'VEC3', values: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1] },
      { semantic: `${KHR}:OPACITY`, type: 'SCALAR', values: [0.5, 0.5] },
      { semantic: `${KHR}:SH_DEGREE_0_COEF_0`, type: 'VEC3', values: [0, 0, 0, 0, 0, 0] },
      { semantic: 'COLOR_0', type: 'VEC3', values: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5] },
    ],
    extensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } },
    extras: { layer: record('layer-splat', 'gaussian-splat', { count: 2 }) },
    ...overrides,
  }
}

const LIST = { scan: 'room.glb', layers: [record('layer-lidar', 'lidar-points'), record('layer-splat', 'gaussian-splat', { count: 2 })] }

function layerFiles(): Record<string, FileRoute> {
  return {
    // The node sits under a parent that moves it: the layer goes under the scan's root with both moves.
    '/scans/room.lidar.glb': () => glbResponse(buildGlb([lidarNode({ translation: [1, 0, 0], parent: { name: 'layers' } })])),
    '/scans/room.splat.glb': () => glbResponse(buildGlb([splatNode({ translation: [0, 2, 0] })], [KHR])),
  }
}

// ─── Tests ───────────────────────────────────────────────────────────────────

test('a page the scan routes refused lists the layers but offers no layered GLB', async () => {
  // A link's visitor with no session reads the list through the Place. The bundle comes only from /scans, which said 401.
  const page = fakePage()
  const { host, state } = fakeHost(json(LIST), layerFiles())
  state.scansRefused = true
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  assertEquals(rows(page).map((row) => row.name), ['LiDAR points', 'Gaussian splat'])
  assertEquals(page.get('scan-layers-download')!.hidden, true)
  state.scansRefused = false
  panel.render()
  await settle()
  assertEquals(page.get('scan-layers-download')!.hidden, false, 'with a session the same list offers it')
})

test('the scan\'s layers are listed once, and a row\'s file loads when it is switched on, under the scan\'s root', async () => {
  const page = fakePage()
  const { host, calls, root } = fakeHost(json(LIST), layerFiles())
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  panel.render()
  await settle()
  assertEquals(calls.fetched, ['/scans/room.glb/layers'], 'the list is asked for once')
  assertEquals(rows(page).map((row) => [row.name, row.toggle.checked]), [['LiDAR points', false], ['Gaussian splat', false]])
  assertEquals(page.get('scan-layers-status')!.textContent, 'A layer loads when you switch it on.')
  assertEquals(calls.glbs, [], 'nothing is downloaded before a row is switched on')

  // The bundle: the scan with every layer, saved under its own name.
  const download = page.get('scan-layers-download')!
  assertEquals(download.hidden, false)
  assertEquals(download.href, 'https://scan.example.org:5173/scans/room.glb/bundle.glb')
  // The name the bundle route's Content-Disposition gives, which the browser keeps over the link's own.
  assertEquals(download.getAttribute('download'), 'room.bundle.glb')
  assertEquals(page.get('scan-layers-lidar-style')!.hidden, false)

  switchRow(page, 0, true)
  await settle()
  assertEquals(calls.glbs, ['/scans/room.lidar.glb'])
  assertEquals(calls.parsed, 1, 'read with the editor\'s GLTFLoader')
  assertEquals(calls.disposedScenes, 1, 'the file\'s scene is freed once its points are taken out of it')
  const lidar = root.children[0] as THREE.Points
  assert(lidar instanceof THREE.Points, 'the LiDAR points hang under the scan\'s root')
  assertEquals(lidar.position.toArray(), [1, 0, 0])
  assert(lidar.material instanceof THREE.PointsMaterial && lidar.material.size === LIDAR_POINT_SIZE.initial)
  assertEquals(rows(page)[0]!.meta, `${(3).toLocaleString()} points · depth-reconstruct · room.lidar.glb`)
  panel.applyVisibility(true)
  assert(lidar.visible)
  // Wireframe allows no points: the LiDAR layer goes with the point cloud.
  panel.applyVisibility(false)
  assertEquals(lidar.visible, false)
  panel.applyVisibility(true)

  // Colour by confidence, then the point size.
  // Read through getX..getZ: COLOR_0 is unorm8, which three.js keeps as bytes and reads as 0 to 1.
  const colourOf = (index: number) => {
    const attribute = lidar.geometry.getAttribute('color')
    return [attribute.getX(index), attribute.getY(index), attribute.getZ(index)]
  }
  const colour = page.get('scan-layers-color')!
  colour.value = 'confidence'
  colour.fire('change')
  confidenceColor(0).forEach((want, i) => assertAlmostEquals(colourOf(0)[i]!, want, 1e-6))
  confidenceColor(1).forEach((want, i) => assertAlmostEquals(colourOf(2)[i]!, want, 1e-6))
  colour.value = 'rgb'
  colour.fire('change')
  assertEquals(colourOf(0), [1, 0, 0])
  const size = page.get('scan-layers-point-size')!
  size.value = '0.03'
  size.fire('input')
  assertEquals((lidar.material as THREE.PointsMaterial).size, 0.03)
  assertEquals(page.get('scan-layers-point-size-value')!.textContent, '30 mm')

  // A scan being compared has a tinted copy of each material (./compare-style.ts), kept while its style holds. A new size
  // goes on the material the copy was made from, the copy is dropped, and the switches are applied to make a new one.
  const tint = { tint: 0xff0000, ghost: false }
  applyCompareStyle(root, tint)
  const own = baseMaterial(lidar.material as THREE.Material)
  assert(own !== lidar.material, 'the compare tools gave the layer a copy')
  const changes = calls.changed
  size.value = '0.02'
  size.fire('input')
  assertEquals(lidar.material, own, 'the copy is dropped')
  assertEquals((own as THREE.PointsMaterial).size, 0.02)
  assert(calls.changed > changes, 'and the switches are applied again, which makes the copy again')
  applyCompareStyle(root, tint)
  assertEquals((lidar.material as THREE.PointsMaterial).size, 0.02, 'the new copy has the new size')
  assertEquals((lidar.material as THREE.PointsMaterial).color.getHex(), 0xff0000, 'and the tint')
  applyCompareStyle(root, PLAIN_STYLE)
  assertEquals(lidar.material, own)

  // The splat: Spark is handed a PLY, and the SplatMesh is placed by the file's node.
  switchRow(page, 1, true)
  await settle()
  assertEquals(calls.splats, ['room.splat.glb.ply'])
  const splat = root.children.find((child) => !(child instanceof THREE.Points))!
  assertEquals(splat.position.toArray(), [0, 2, 0])
  assertEquals((splat as unknown as { raycastable: boolean }).raycastable, false)
  assertEquals(rows(page)[1]!.meta, `2 splats · depth-reconstruct · room.splat.glb`)
  switchRow(page, 1, false)
  panel.applyVisibility(true)
  assertEquals(splat.visible, false, 'switched off, it is hidden and kept')
  assertEquals(calls.splats.length, 1)

  // Leaving the Place frees what the files drew.
  panel.reset()
  assertEquals(root.children.length, 0)
  assertEquals(calls.disposedSplats, 1)
})

test('a layered GLB opened as a scan: its LiDAR node starts shown, its splat hidden until switched on (G4)', async () => {
  const page = fakePage()
  const { host, calls } = fakeHost(() => new Response('no', { status: 404 }))
  const plain: PointsNodeSpec = { name: 'slam-points', attributes: [{ semantic: 'POSITION', type: 'VEC3', values: [0, 0, 0] }] }
  const scanRoot = await loadGlb(buildGlb([lidarNode(), splatNode(), plain], [KHR]))
  const byName = new Map<string, THREE.Points>()
  scanRoot.traverse((obj) => {
    if (obj instanceof THREE.Points) byName.set(String(obj.userData['name'] ?? obj.name), obj)
  })
  const panel = createScanLayersPanel(host)
  panel.adoptRoot('scan-1', scanRoot)
  await settle()
  assertEquals(rows(page).map((row) => [row.name, row.toggle.checked]), [['LiDAR points', true], ['Gaussian splat', false]])
  assertEquals(rows(page)[0]!.meta, `${(3).toLocaleString()} points · depth-reconstruct · in the scan's GLB`)
  assertEquals(page.get('scan-layers-download')!.hidden, true, 'no layer list on the server: no bundle to offer')
  assert(byName.get('lidar-points')!.material instanceof THREE.PointsMaterial, 'the LiDAR node takes the size control')
  panel.applyVisibility(true)
  assertEquals(byName.get('gaussian-splat')!.visible, false, 'the splat\'s fallback points are never drawn')
  assert(byName.get('lidar-points')!.visible)
  // Points without a layer record are the point cloud's: the section leaves them alone.
  assertEquals((byName.get('slam-points')!.material as THREE.Material).userData['scanLayerMaterial'], undefined)
  assertEquals((byName.get('lidar-points')!.material as THREE.Material).userData['scanLayerMaterial'], true)
  assert(byName.get('slam-points')!.visible)

  // Switched on, Spark's splat takes the fallback points' place.
  const fallback = byName.get('gaussian-splat')!
  const parent = fallback.parent!
  switchRow(page, 1, true)
  await settle()
  assertEquals(calls.splats.length, 1)
  assertEquals(fallback.parent, null)
  assert(parent.children.some((child) => !(child instanceof THREE.Points)), 'the splat is where its points were')

  // The same scan's GLB loaded again (the full-quality pass): the switches carry over to the new root's nodes.
  const again = await loadGlb(buildGlb([lidarNode(), splatNode()], [KHR]))
  panel.adoptRoot('scan-1', again)
  await settle()
  assertEquals(calls.disposedSplats, 1, 'the splat drawn from the old root is freed')
  assertEquals(calls.splats.length, 2, 'and drawn again from the new one')
  assertEquals(rows(page).map((row) => row.toggle.checked), [true, true])
})

test('where the page keeps raw LiDAR off, the LiDAR in a scan\'s GLB starts off and keeps a person\'s switch', async () => {
  const page = fakePage()
  const { host } = fakeHost(() => new Response('no', { status: 404 }))
  const panel = createScanLayersPanel(host)
  const lidarOf = (root: THREE.Object3D): THREE.Object3D => {
    let found: THREE.Object3D | null = null
    root.traverse((obj) => { if (obj instanceof THREE.Points) found = obj })
    return found!
  }
  const first = await loadGlb(buildGlb([lidarNode()], [KHR]))
  panel.adoptRoot('scan-1', first, false)
  await settle()
  panel.applyVisibility(true)
  assertEquals([rows(page)[0]!.toggle.checked, lidarOf(first).visible], [false, false])

  switchRow(page, 0, true)
  const again = await loadGlb(buildGlb([lidarNode()], [KHR]))
  panel.adoptRoot('scan-1', again, false)
  await settle()
  panel.applyVisibility(true)
  assertEquals([rows(page)[0]!.toggle.checked, lidarOf(again).visible], [true, true])
})

test('a Place switch while a layer file loads frees the file and draws nothing', async () => {
  const page = fakePage()
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  const { host, calls, root, state } = fakeHost(json(LIST), layerFiles(), async (bytes) => {
    await held
    return loadGlb(bytes)
  })
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  switchRow(page, 0, true)
  await settle()
  assertEquals(rows(page)[0]!.meta, 'Loading…')
  state.generation += 1
  release()
  await settle()
  assertEquals(root.children.length, 0)
  assertEquals(calls.disposedScenes, 1)
})

test('a splat layer over this device\'s splat limit is listed, cannot be switched on, and says why', async () => {
  const page = fakePage()
  const over = SPLAT_BUDGETS.desktop.maxSplats + 1
  const { host, calls } = fakeHost(json({ scan: 'room.glb', layers: [record('layer-splat', 'gaussian-splat', { count: over })] }), layerFiles())
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  const [row] = rows(page)
  assert(row!.toggle.disabled, 'the switch is off and stays off')
  assert(row!.meta.includes(over.toLocaleString()) && row!.meta.includes('on desktops'), row!.meta)
  switchRow(page, 0, true)
  await settle()
  assertEquals(calls.glbs, [], 'nothing is downloaded')
})

test('a layer in another frame or unit is listed and not placed', async () => {
  const page = fakePage()
  const { host, calls } = fakeHost(json({ scan: 'room.glb', layers: [record('layer-lidar', 'lidar-points', { frame: 'place' })] }), layerFiles())
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  assert(rows(page)[0]!.toggle.disabled)
  assert(rows(page)[0]!.meta.includes('"place"'), rows(page)[0]!.meta)
  switchRow(page, 0, true)
  await settle()
  assertEquals(calls.glbs, [])
})

test('what the section says with nothing selected, no layers, a list it cannot read, and after a job', async () => {
  const page = fakePage()
  const status = () => page.get('scan-layers-status')!.textContent
  let answer: () => Response = () => new Response('no', { status: 404 })
  const { host, calls, state } = fakeHost(() => answer())
  const panel = createScanLayersPanel(host)
  state.selected = false
  panel.render()
  assertEquals(status(), 'Select a scan to see its LiDAR and splat layers.')
  assertEquals([page.get('scan-layers-lidar-style')!.hidden, page.get('scan-layers-download')!.hidden], [true, true])

  state.selected = true
  panel.render()
  assertEquals(status(), 'Loading the scan\'s layers…')
  await settle()
  assertEquals(status(), 'This scan has no LiDAR or splat layer yet.')

  // A job finished for the scan: the list is asked for again.
  answer = () => new Response('busy', { status: 503 })
  panel.invalidate('scan-1')
  await settle()
  assertEquals(calls.fetched.length, 2)
  assertEquals(status(), 'Could not read the scan\'s layers: the server answered 503.')

  answer = json({ scan: 'other.glb', layers: [] })
  panel.invalidate('scan-1')
  await settle()
  assertEquals(status(), 'Could not read the scan\'s layers: the list is for other.glb.')

  answer = json({ layers: 'none' })
  panel.invalidate('scan-1')
  await settle()
  assertEquals(status(), 'Could not read the scan\'s layers: the answer is not a layer list.')

  // A server without the route answering with its page.
  answer = () => new Response('<!DOCTYPE html><html></html>', { status: 200, headers: { 'content-type': 'text/html' } })
  panel.invalidate('scan-1')
  await settle()
  assertEquals(status(), 'Could not read the scan\'s layers: the answer is not a layer list.')
})

/** Runs `body` as on a phone: the primary pointer is coarse (detectSplatDeviceClass, ./splat-budget.ts). */
async function onPhone(body: () => Promise<void>): Promise<void> {
  const scope = globalThis as { matchMedia?: unknown }
  const before = scope.matchMedia
  scope.matchMedia = (query: string) => ({ matches: query === '(pointer: coarse)' })
  try {
    await body()
  } finally {
    if (before === undefined) delete scope.matchMedia
    else scope.matchMedia = before
  }
}

/** A body that counts how many chunks are read from it and whether it was cancelled. Nothing is read ahead. */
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

const MIB = 1024 * 1024

/** A splat layer's record, by id, with its own file: `<id>.splat.glb`. */
function splatRecord(id: string, count: number) {
  return record(id, 'gaussian-splat', { count, file: `${id}.splat.glb`, node: id })
}

test('on a phone, a splat layer\'s switch is refused only when no SH degree fits: its gaussian count, or its bytes at degree 0', async () => {
  await onPhone(async () => {
    const page = fakePage()
    const { maxSplats } = SPLAT_BUDGETS.phone
    const layers = [splatRecord('over-count', maxSplats + 1), splatRecord('over-at-degree-0', 1_460_000), splatRecord('million', 1_000_000)]
    const { host, calls } = fakeHost(json({ scan: 'room.glb', layers }), {
      // The trainer's default degree, 2: 168 bytes a gaussian, 168 MB for the million. It is refused as it is read.
      '/scans/million.splat.glb': () => new Response(countedBody(new Uint8Array(MIB), 200).stream, {
        headers: { 'content-length': String(estimateSplatLayerBytes(1_000_000, 2)) },
      }),
    })
    const panel = createScanLayersPanel(host)
    panel.render()
    await settle()
    assertEquals(rows(page).map((row) => row.toggle.disabled), [true, true, false])
    assertEquals(rows(page)[0]!.meta, `Not drawn here: ${(maxSplats + 1).toLocaleString()} gaussians, over the ${maxSplats.toLocaleString()} limit on phones and tablets.`)
    assertEquals(rows(page)[1]!.meta, `Not drawn here: ${(1_460_000).toLocaleString()} gaussians take at least 100.3 MB, over the 100.0 MB limit on phones and tablets.`)
    // A million fit at degree 0 (72 MB): the record cannot say more, so the file decides.
    assertEquals(rows(page)[2]!.meta, `${(1_000_000).toLocaleString()} splats · depth-reconstruct · million.splat.glb`)
    switchRow(page, 0, true)
    switchRow(page, 1, true)
    await settle()
    assertEquals(calls.glbs, [], 'nothing is downloaded for a layer no degree fits')

    switchRow(page, 2, true)
    await settle()
    assertEquals(calls.glbs, ['/scans/million.splat.glb'])
    assertEquals(calls.parsed, 0, 'refused from its Content-Length, before it is read')
    assertEquals(rows(page)[2]!.meta, 'Not drawn here: the file is 160.2 MB, over the 100.0 MB limit on phones and tablets.')
    assertEquals([rows(page)[2]!.toggle.checked, rows(page)[2]!.toggle.disabled], [false, true])

    // A small layer is drawn on the same phone.
    const small = fakeHost(json(LIST), layerFiles())
    const smallPage = fakePage()
    const smallPanel = createScanLayersPanel(small.host)
    smallPanel.render()
    await settle()
    assertEquals(rows(smallPage)[1]!.toggle.disabled, false)
    switchRow(smallPage, 1, true)
    await settle()
    assertEquals(small.calls.splats, ['room.splat.glb.ply'])
  })
})

/**
 * A splat file of `count` gaussians at SH degree `degree`, as the server writes one: every attribute float32 and a VEC4
 * COLOR_0, so 168 bytes a gaussian at degree 2 (estimateSplatLayerBytes). Zeros throughout, which the extension allows (a
 * quaternion of length zero reads as no turn).
 */
function sizedSplatGlb(id: string, count: number, degree: number): ArrayBuffer {
  const zeros = (components: number) => new Float32Array(count * components)
  const attributes: AttributeSpec[] = [
    { semantic: 'POSITION', type: 'VEC3', values: zeros(3) },
    { semantic: `${KHR}:ROTATION`, type: 'VEC4', values: zeros(4) },
    { semantic: `${KHR}:SCALE`, type: 'VEC3', values: zeros(3) },
    { semantic: `${KHR}:OPACITY`, type: 'SCALAR', values: zeros(1) },
    { semantic: `${KHR}:SH_DEGREE_0_COEF_0`, type: 'VEC3', values: zeros(3) },
  ]
  for (let l = 1; l <= degree; l++) {
    for (let c = 0; c < 2 * l + 1; c++) attributes.push({ semantic: shSemantic(l, c), type: 'VEC3', values: zeros(3) })
  }
  attributes.push({ semantic: 'COLOR_0', type: 'VEC4', values: zeros(4) })
  return buildGlb([{
    name: id,
    attributes,
    extensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } },
    extras: { layer: splatRecord(id, count) },
  }], [KHR])
}

test('on a phone, 500,000 gaussians at SH degree 2, the trainer\'s default, are switched on and drawn', async () => {
  await onPhone(async () => {
    const page = fakePage()
    const count = 500_000
    const glb = sizedSplatGlb('sh2', count, 2)
    // 84 MB of attributes: under the phone's 100 MiB, where degree 3 would be 126 MB.
    assertEquals(estimateSplatLayerBytes(count, 2), 84_000_000)
    assert(glb.byteLength > 84_000_000 && glb.byteLength <= SPLAT_BUDGETS.phone.maxBytes, String(glb.byteLength))
    const { host, calls, root } = fakeHost(json({ scan: 'room.glb', layers: [splatRecord('sh2', count)] }), {
      '/scans/sh2.splat.glb': () => glbResponse(glb),
    })
    const panel = createScanLayersPanel(host)
    panel.render()
    await settle()
    assertEquals(rows(page)[0]!.toggle.disabled, false, 'the switch can be turned on')
    switchRow(page, 0, true)
    for (let i = 0; i < 10 && calls.splats.length === 0; i++) await settle()
    assertEquals(calls.splats, ['sh2.splat.glb.ply'], 'Spark is handed the PLY')
    assertEquals(rows(page)[0]!.meta, `${count.toLocaleString()} splats · depth-reconstruct · sh2.splat.glb`)
    assertEquals(rows(page)[0]!.toggle.checked, true)
    assert(root.children.some((child) => !(child instanceof THREE.Points)), 'the splat hangs under the scan\'s root')
  })
})

test('on a phone, 500,000 gaussians at SH degree 3 are refused as their file is read, with the reason, and not asked for again', async () => {
  await onPhone(async () => {
    const count = 500_000
    // The file says its size (126 MB): nothing of it is read. A chunked one is read to the limit and no further.
    const declared = countedBody(new Uint8Array(MIB), 200)
    const chunked = countedBody(new Uint8Array(MIB), 200)
    const bodies: Record<string, FileRoute> = {
      '/scans/declared.splat.glb': () => new Response(declared.stream, { headers: { 'content-length': String(estimateSplatLayerBytes(count, 3)) } }),
      '/scans/chunked.splat.glb': () => new Response(chunked.stream),
    }
    const page = fakePage()
    const { host, calls } = fakeHost(json({ scan: 'room.glb', layers: [splatRecord('declared', count), splatRecord('chunked', count)] }), bodies)
    const panel = createScanLayersPanel(host)
    panel.render()
    await settle()
    assertEquals(rows(page).map((row) => row.toggle.disabled), [false, false], 'the record fits at a lower degree')
    switchRow(page, 0, true)
    switchRow(page, 1, true)
    await settle()
    assertEquals(rows(page)[0]!.meta, 'Not drawn here: the file is 120.2 MB, over the 100.0 MB limit on phones and tablets.')
    assertEquals([declared.seen.pulls, declared.seen.cancelled], [0, true])
    assertEquals(rows(page)[1]!.meta, 'Not drawn here: the file runs past the 100.0 MB limit on phones and tablets.')
    assertEquals([chunked.seen.pulls, chunked.seen.cancelled], [SPLAT_BUDGETS.phone.maxBytes / MIB + 1, true])
    assertEquals(calls.parsed, 0)
    assertEquals(calls.splats, [])
    // Refused for good: off, and its switch cannot be turned on; switched on anyway, nothing is asked for.
    assertEquals(rows(page).map((row) => [row.toggle.checked, row.toggle.disabled]), [[false, true], [false, true]])
    switchRow(page, 0, true)
    await settle()
    assertEquals(calls.glbs, ['/scans/declared.splat.glb', '/scans/chunked.splat.glb'])
  })
})

test('on a phone, a splat file under the byte limit whose own SH degree puts it over is refused once read, naming its degree', async () => {
  await onPhone(async () => {
    // 420,000 gaussians at degree 3 with an RGB COLOR_0 take 248 bytes each in the file, 104,160,000 bytes, under the
    // limit of 104,857,600; read for Spark at 252 bytes each, they are 105,840,000, over it. The file's own count and
    // degree are read from the scene GLTFLoader makes of it (made here).
    const count = 420_000
    const scene = () => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
      for (let l = 1; l <= 3; l++) geometry.setAttribute(threeAttributeName(shSemantic(l, 0)), new THREE.BufferAttribute(new Float32Array(3), 3))
      const points = new THREE.Points(geometry)
      points.userData = { name: 'band', layer: splatRecord('band', count), gltfExtensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } } }
      return Promise.resolve(new THREE.Group().add(points))
    }
    const page = fakePage()
    const { host, calls } = fakeHost(json({ scan: 'room.glb', layers: [splatRecord('band', count)] }), {
      '/scans/band.splat.glb': () => glbResponse(new Uint8Array(64).buffer),
    }, scene)
    const panel = createScanLayersPanel(host)
    panel.render()
    await settle()
    switchRow(page, 0, true)
    await settle()
    assertEquals(calls.parsed, 1)
    assertEquals(calls.splats, [], 'nothing is converted for Spark')
    assertEquals(rows(page)[0]!.meta, `Not drawn here: about 100.9 MB for ${count.toLocaleString()} gaussians at SH degree 3, over the 100.0 MB limit on phones and tablets.`)
    assertEquals([rows(page)[0]!.toggle.checked, rows(page)[0]!.toggle.disabled], [false, true])
    assertEquals(calls.disposedScenes, 1, 'the file\'s scene is freed')
  })
})

test('on a phone, a LiDAR file is read only up to the byte limit too', async () => {
  await onPhone(async () => {
    const page = fakePage()
    const body = countedBody(new Uint8Array(MIB), 200)
    const { host, calls } = fakeHost(json(LIST), {
      '/scans/room.lidar.glb': () => new Response(body.stream, { headers: { 'content-length': String(SPLAT_BUDGETS.phone.maxBytes + 1) } }),
    })
    const panel = createScanLayersPanel(host)
    panel.render()
    await settle()
    switchRow(page, 0, true)
    await settle()
    assertEquals([body.seen.pulls, body.seen.cancelled, calls.parsed], [0, true, 0])
    assertEquals(rows(page)[0]!.meta, 'Not drawn here: the file is 100.0 MB, over the 100.0 MB limit on phones and tablets.')
    assertEquals(rows(page)[0]!.toggle.disabled, true)
  })
})

test('a splat layer the server placed again is drawn again; the same record is not read twice (C9)', async () => {
  const page = fakePage()
  const splatRecord = record('layer-splat', 'gaussian-splat', { count: 2 })
  let list: unknown = { scan: 'room.glb', layers: [splatRecord] }
  const { host, calls } = fakeHost(() => json(list)(), layerFiles())
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  switchRow(page, 0, true)
  await settle()
  assertEquals(calls.splats.length, 1)

  // A job finished and the list is read again, the layer unchanged: what is drawn stays.
  panel.invalidate('scan-1')
  await settle()
  assertEquals([calls.glbs.length, calls.splats.length, calls.disposedSplats], [1, 1, 0])

  // splat-align placed it again: same id and createdAt, a new updatedAt. The old splat goes and the file is read again.
  list = { scan: 'room.glb', layers: [{ ...splatRecord, updatedAt: '2026-12-05T11:00:00.000Z' }] }
  panel.invalidate('scan-1')
  await settle()
  assertEquals([calls.glbs.length, calls.splats.length, calls.disposedSplats], [2, 2, 1])
  assertEquals(rows(page)[0]!.toggle.checked, true, 'and it stays switched on')

  // Listed again with that updatedAt: nothing more to do.
  panel.invalidate('scan-1')
  await settle()
  assertEquals([calls.glbs.length, calls.splats.length], [2, 2])
})

test('a linear-colour splat layer is drawn, and its row says Spark blends it as sRGB', async () => {
  const page = fakePage()
  const linear = splatNode({ extensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'lin_rec709_display' } } })
  const { host, calls } = fakeHost(json(LIST), { ...layerFiles(), '/scans/room.splat.glb': () => glbResponse(buildGlb([linear], [KHR])) })
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  switchRow(page, 1, true)
  await settle()
  assertEquals(calls.splats.length, 1)
  assertEquals(rows(page)[1]!.meta, `2 splats · depth-reconstruct · room.splat.glb · ${LINEAR_SPLAT_NOTE}`)
})

test('a splat in the scan\'s GLB under a mirrored node is refused before anything is converted, as a file\'s is', async () => {
  const page = fakePage()
  const { host, calls } = fakeHost(() => new Response('no', { status: 404 }))
  const scanRoot = await loadGlb(buildGlb([splatNode({ parent: { name: 'mirrored' } })], [KHR]))
  const fallback = scanRoot.getObjectByProperty('type', 'Points') as THREE.Points
  fallback.parent!.scale.set(-1, 1, 1)
  const panel = createScanLayersPanel(host)
  panel.adoptRoot('scan-1', scanRoot)
  await settle()
  switchRow(page, 0, true)
  await settle()
  assertEquals(calls.splats, [], 'Spark is handed nothing')
  assert(rows(page)[0]!.meta.includes('mirrors or flattens'), rows(page)[0]!.meta)
  assert(fallback.parent !== null, 'the fallback points stay where they were')
})

test('a scan whose GLB carries the phone\'s LiDAR points shows those alone: the server\'s LiDAR layer is neither listed nor drawn', async () => {
  const page = fakePage()
  const { host, root } = fakeHost(json(LIST), layerFiles())
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  switchRow(page, 0, true)
  await settle()
  assertEquals(root.children.filter((child) => child instanceof THREE.Points).length, 1, 'the server\'s points, before the scan has loaded')

  // The scan's GLB arrives with the phone's points (tagged by the exporter, src/shared/lidar-glb.ts).
  const phone: PointsNodeSpec = { name: 'phone-depth', attributes: [{ semantic: 'POSITION', type: 'VEC3', values: [0, 0, 0] }], extras: { type: 'lidar_depth_points' } }
  root.add(await loadGlb(buildGlb([phone])))
  panel.adoptRoot('scan-1', root)
  panel.applyVisibility(true)
  assertEquals(rows(page).map((row) => row.name), ['Gaussian splat'])
  assertEquals(page.get('scan-layers-status')!.textContent, `${PHONE_POINTS_NOTE} A layer loads when you switch it on.`)
  assertEquals(page.get('scan-layers-lidar-style')!.hidden, true, 'no LiDAR look to set')
  const serverPoints: THREE.Object3D[] = []
  root.traverse((obj) => {
    if (obj instanceof THREE.Points && obj.userData['type'] !== 'lidar_depth_points') serverPoints.push(obj)
  })
  assertEquals(serverPoints, [], 'the server\'s points are off the screen and freed')

  // A LiDAR node of the server's inside such a GLB is left out too.
  const embedded = createScanLayersPanel(fakeHost(() => new Response('no', { status: 404 })).host)
  const bundle = await loadGlb(buildGlb([lidarNode(), phone]))
  embedded.adoptRoot('scan-1', bundle)
  embedded.applyVisibility(true)
  const lidar: boolean[] = []
  bundle.traverse((obj) => {
    if (obj instanceof THREE.Points && obj.userData['layer']) lidar.push(obj.visible)
  })
  assertEquals(lidar, [false])
})

test('the panel says which splat it draws, and switches its splat rows off when asked', async () => {
  const page = fakePage()
  const { host, calls, root } = fakeHost(json(LIST), layerFiles())
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  assertEquals(panel.drawnSplat('scan-1'), null, 'nothing is drawn before a row is on')
  switchRow(page, 1, true)
  assertEquals(panel.drawnSplat('scan-1'), null, 'nor while its file loads')
  await settle()
  const splat = root.children.find((child) => !(child instanceof THREE.Points))!
  assertEquals(panel.drawnSplat('scan-1'), splat)
  assertEquals(panel.drawnSplat('scan-2'), null)

  const changes = calls.changed
  panel.hideSplats('scan-1')
  assertEquals(rows(page)[1]!.toggle.checked, false)
  assertEquals(panel.drawnSplat('scan-1'), null)
  panel.applyVisibility(true)
  assertEquals(splat.visible, false)
  assert(calls.changed > changes, 'the editor is told')
})

test('temporary layer previews use the normal loader without changing layer switches', async () => {
  const page = fakePage()
  const { host, calls } = fakeHost(json(LIST), layerFiles())
  const panel = createScanLayersPanel(host)
  panel.render()
  await settle()
  assertEquals(panel.preview('other', 'lidar-points'), null)
  const load = panel.preview('scan-1', 'lidar-points')
  assert(load)
  assertEquals(calls.glbs, [])
  const object = await load()
  assert(object instanceof THREE.Points)
  panel.applyVisibility(true)
  assertEquals(rows(page)[0]!.toggle.checked, false)
  assertEquals(object.visible, false)
  assertEquals(await load(), object)
  assertEquals(calls.glbs, ['/scans/room.lidar.glb'])
  panel.reset()
  assertEquals(await load(), null)
})
