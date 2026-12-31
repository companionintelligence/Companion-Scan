/**
 * The hook sites of Scan layers and of the external splat loader in the hub files (src/viewer/viewer.ts, viewer.html).
 *
 * viewer.ts runs its DOM code when it is imported, so a test cannot load it. What each hook does is tested where it
 * lives (editor_scan_layers.test.ts, editor_khr_splat.test.ts). What those cannot see is a hook lost when the hub files
 * are merged from several packages: every module test stays green and the editor files a LiDAR layer as the point
 * cloud again. These checks read the source and pin each call to the function it sits in, in the style of
 * tests/unit/node/stitch_wiring.test.ts, and not how the lines around it are laid out.
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assert, assertEquals, assertMatch } from './assert.ts'
import { LIDAR_POINT_SIZE } from '../../../src/viewer/scan-layers.ts'

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const viewer = read('src/viewer/viewer.ts')
const html = read('viewer.html')

/** One top-level function of viewer.ts, from its declaration to the closing brace at column 0. */
function fn(name: string): string {
  const start = viewer.search(new RegExp(`(?:async )?function ${name}\\(`))
  assert(start !== -1, `${name} is declared`)
  const end = viewer.indexOf('\n}\n', start)
  assert(end !== -1, `${name} closes at column 0`)
  return viewer.slice(start, end)
}

/** Where `needle` first appears in `text`, failing the test if it does not. */
function at(text: string, needle: string | RegExp, what: string): number {
  const index = typeof needle === 'string' ? text.indexOf(needle) : text.search(needle)
  assert(index !== -1, what)
  return index
}

/** `before` appears, and `after` appears later in the same text. */
function inOrder(text: string, before: string | RegExp, after: string | RegExp, what: string): void {
  assert(at(text, before, `${what}: the first is there`) < at(text, after, `${what}: the second is there`), what)
}

test('G4: a scan layer\'s points are neither in the point cloud layer nor among the point cloud\'s points', () => {
  // The phone's LiDAR depth nodes go to the Depth row by their own tag (./lidar_layer_editor.test.ts), so the point
  // cloud rule is asked of what is left.
  assertMatch(fn('collectLayerNodes'), /if \(!scanLayerOf\(obj, root\)\) addLayerNode\(layers, pointsLayerOf\(obj\.userData\), obj\)/)
  assertMatch(fn('collectPoints'), /obj instanceof THREE\.Points && pointsLayerOf\(obj\.userData\) === 'points' && !scanLayerOf\(obj, root\)/)
})

test('a new scan root takes over the scan\'s layers before the scan is registered and the view applied', () => {
  const integrate = fn('integrateScanRoot')
  inOrder(integrate, 'collectPoints(root)', 'scanLayers.adoptRoot(scan.scanId, root, lidarStartsOn)', 'the layers are read after the point cloud is')
  inOrder(integrate, 'scanLayers.adoptRoot(scan.scanId, root, lidarStartsOn)', 'loadedScans.set(scan.scanId', 'and before the root is the scan\'s')
  inOrder(integrate, 'scanLayers.adoptRoot(scan.scanId, root, lidarStartsOn)', 'applyLayerVisibility()', 'and before the switches are applied')
  // The editor's raw LiDAR starts off, unless it is all the scan has.
  assertMatch(integrate, /const lidarStartsOn = !DESK_ON \|\| !\(\['points', 'mesh', 'detections'\] as const\)\.some\(\(type\) => layerNodes\.get\(type\)\?\.size\)/)
  // The outlines hide the point cloud. A scan layer follows its own switch over them.
  assertMatch(fn('applyLayerVisibility'), /scanLayers\.applyVisibility\(true\)/)
})

test('a layer for a scan with no root in the scene gets one, and the scan\'s row keeps what it said', () => {
  // With nothing named for the row to say, ensureScanRootInWorld leaves the row's line as it is (editor_scan_glb.test.ts).
  assertMatch(fn('scanLayerRoot'), /return ensureScanRootInWorld\(scan\)$/)
  assertMatch(viewer, /scanRoot: \(scanId\) => scanLayerRoot\(scanId\)/)
})

test('a Place switch frees the scan layers and the external splats, and a loaded Place lists the splats it keeps', () => {
  const scene = fn('initWorldScene')
  inOrder(scene, 'selectedScanId = null', 'scanLayers.reset()', 'reset once nothing is selected, so the section asks for a scan')
  for (const cleared of ['externalSplatOrigins.clear()', 'keptSplatRows.clear()', 'loadingSplatKeys.clear()']) {
    assert(scene.includes(cleared), cleared)
  }
  inOrder(fn('loadWorldProject'), 'world = scopedWorld', 'placeSplatLayers(scopedWorld.editPatches)', 'the kept splats come from the Place just loaded')
})

test('the section follows the selection, and a finished job asks for the scan\'s layer list again', () => {
  for (const name of ['selectScan', 'selectEditableObject', 'clearSelection']) assert(fn(name).includes('scanLayers.render()'), name)
  assertMatch(viewer, /if \(wj\.status === 'completed' && wj\.scanId\) scanLayers\.invalidate\(wj\.scanId\)/)
})

test('a typed address is the one the Place keeps, and a .glb goes through the KHR_gaussian_splatting reader', () => {
  assertMatch(viewer, /addSplat\(\{ kind: 'url', url: apiUrl\(url\) \}, \{ typed: url \}\)/)
  const add = fn('addSplat')
  inOrder(add, 'isGlbSource(', 'loadGlbSplats(source, label)', 'a GLB is told apart by its name')
  assert(add.includes('keepSplatInPlace(key, keep.url, label)'), 'a drawn splat from an address is kept')
  assertMatch(fn('loadGlbSplats'), /splatsFromGltf\(root, label,/)
  // A kept splat is drawn when a person asks: the list's Show button is the one place that loads it.
  assertMatch(fn('renderSplatList'), /addSplat\(\{ kind: 'url', url: apiUrl\(kept\.url\) \}, \{ kept \}\)/)
})

test('the editor\'s GLTFLoader notes each splat primitive\'s data, so a compressed splat is refused, not drawn as zeros', () => {
  inOrder(viewer, 'const loader = new GLTFLoader()', 'loader.register(khrSplatSourcePlugin)', 'the plugin is on the editor\'s one loader')
  // Every GLB a splat is read from goes through that loader: a scan's (its embedded splat), a layer file's and an
  // external splat's. The layer files and the external splat are read by the shared reader first, then parsed.
  assertMatch(fn('loadGlbRoot'), /\bloader\.load\(/)
  assertMatch(fn('parseGlbScene'), /\bloader\.parse\(bytes, /)
  assertMatch(fn('loadGlbSplats'), /\bparseGlbScene\(bytes\)/)
  assertMatch(viewer, /parseGlb: \(bytes\) => parseGlbScene\(bytes\)/)
  assert(!/loadGlb: /.test(viewer), 'the panel no longer loads a layer file by its address, which read it whole')
})

test('an external .glb is checked against this device\'s limits before it is read, parsed and converted', () => {
  const load = fn('loadGlbSplats')
  // Read by the shared reader (readBodyWithin, editor_scan_layers.test.ts): with or without a Content-Length, and
  // encoded or not, a body over the byte limit is cancelled at the limit. Nothing reads the body whole.
  inOrder(load, 'readBodyWithin(response, deviceClass)', 'parseGlbScene(bytes)', 'a body is read only up to the limit, then parsed')
  assert(!load.includes('arrayBuffer()'), 'no body is read whole')
  assertMatch(viewer, /import \{ RefusedHere, gltfSplatBudgetProblem, readBodyWithin, scanLayerOf, splatBytesProblem \} from '\.\/scan-layers\.ts'/)
  inOrder(load, 'splatBytesProblem(bytes.byteLength, deviceClass)', 'parseGlbScene(bytes)', 'a file too big is not parsed')
  inOrder(load, 'gltfSplatBudgetProblem(root, deviceClass)', 'splatsFromGltf(root, label,', 'the splats are counted before any is converted')
  // A refusal is said as it is, and a linear-colour splat's row says it is drawn approximately. The reader's refusals
  // and this function's are one class, so both are said as they are.
  assertMatch(fn('addSplat'), /e instanceof RefusedHere/)
  assert(!viewer.includes('class SplatRefusedHere'), 'no second refusal class that the reader\'s would not be')
  assertMatch(load, /colorSpace === 'lin_rec709_display' \? LINEAR_SPLAT_NOTE : null/)
  assertMatch(fn('renderSplatList'), /origin\?\.note/)
})

test('Hide takes a kept splat off this screen only; ✕ asks before it takes one out of the Place', () => {
  const hide = fn('hideSplat')
  assert(!hide.includes('postEditPatch') && !hide.includes('forgetKeptSplat'), 'Hide writes nothing')
  inOrder(hide, 'disposeSplatLoad(id)', 'keptSplatRows.set(kept.targetId, { kept, loading: false, message: null })', 'its kept row comes back, with Show')
  inOrder(fn('removeSplat'), 'window.confirm(takeOutOfPlaceQuestion(kept.label, true))', 'forgetKeptSplat(kept)', 'the drawn splat\'s ✕ asks first')
  const list = fn('renderSplatList')
  assertMatch(list, /hideSplat\(loaded\.id\)/)
  inOrder(list, 'window.confirm(takeOutOfPlaceQuestion(kept.label, false))', 'forgetKeptSplat(kept)', 'the kept row\'s ✕ asks first')
})

test('viewer.html has every control the Scan layers panel binds, and the splat file picker takes a .glb', () => {
  const start = at(html, 'id="scan-layers-section"', 'the Scan layers section is in the page')
  const section = html.slice(start, html.indexOf('</details>', start))
  for (const id of ['scan-layers-status', 'scan-layers-list', 'scan-layers-lidar-style', 'scan-layers-point-size', 'scan-layers-point-size-value', 'scan-layers-color']) {
    assert(section.includes(`id="${id}"`), id)
  }
  const range = /id="scan-layers-point-size" min="([^"]+)" max="([^"]+)" step="([^"]+)" value="([^"]+)"/.exec(section)
  assertEquals(range?.slice(1).map(Number), [LIDAR_POINT_SIZE.min, LIDAR_POINT_SIZE.max, LIDAR_POINT_SIZE.step, LIDAR_POINT_SIZE.initial])
  assertMatch(section, /<option value="rgb">[^<]+<\/option>\s*<option value="confidence">/)
  // Hidden until the server lists a layer: the link goes nowhere before then.
  const files = html.slice(html.indexOf('id="scan-download"'), html.indexOf('id="scan-advanced"'))
  assertMatch(files, /<a id="scan-layers-download" class="ed-btn is-line is-small" href="#" download hidden/)
  inOrder(html, 'id="show-layers"', 'id="scan-layers-section"', 'the switches come first in More layers')
  const accept = /<input [^>]*type="file" id="splat-file-input" accept="([^"]*)"/.exec(html)?.[1]
  assert(accept?.split(',').includes('.glb'), `the picker takes ${accept}`)
})
