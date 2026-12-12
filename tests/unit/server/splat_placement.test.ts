/**
 * Where a trained splat stands in the editor (src/viewer/splat-layer.ts) and where splat-detect's boxes and captions
 * stand beside it (src/viewer/splat-detect-layer.ts).
 *
 * Each splat is put under a scan root the way the editor does it (`applyLocalToWorld`, then `root.add`), and one of its
 * gaussians is followed into the world. The root is never the identity here: under an identity root a splat whose
 * transform is applied twice looks exactly right.
 */
import { test } from 'node:test'
import * as THREE from 'three'
import { assert, assertEquals } from './assert.ts'
import { fetchScanSplatLayer, formatAlignmentStatus, type ScanSplatLayer } from '../../../src/viewer/splat-layer.ts'
import { fetchScanDetectLayer } from '../../../src/viewer/splat-detect-layer.ts'
import type { LoadedSplat } from '../../../src/viewer/splat-viewer.ts'
import { applyLocalToWorld } from '../../../src/viewer/world-rules.ts'
import { placeFrameToScene } from '../../../src/world/georef.ts'
import { placeCalibratedScan } from '../../../server/world/world_origin.ts'
import type { ProjectGeoreference, ScanManifest } from '../../../src/world/types.ts'

// ─── The scan, its calibration and the fits ──────────────────────────────────

const yaw = (degrees: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(degrees))
const similarity = (degrees: number, at: [number, number, number], scale = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(...at), yaw(degrees), new THREE.Vector3(scale, scale, scale))
const columns = (m: THREE.Matrix4): number[] => [...m.elements]
const rows = (m: THREE.Matrix4): number[] => [...m.clone().transpose().elements]

/** The scan's calibration, session to Place. */
const SESSION_TO_PROJECT = similarity(30, [2, 0, -3])
/** What a camera-path fit publishes, solver to Place. Gaussian (1, 2, 3) is at (2.5, 1, 3.5). */
const PROJECT_TRANSFORM = similarity(90, [1, 0, 4], 0.5)
/** What a tape fit publishes: the solve at its true size, facing and placed wherever the solve put it. */
const SIZED = similarity(0, [0, 0, 0], 0.5)

const GAUSSIAN = new THREE.Vector3(1, 2, 3)

function scanWith(over: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId: 'scan-1',
    filename: 'home.glb',
    localToWorld: columns(SESSION_TO_PROJECT),
    calibratedLocalToWorld: columns(SESSION_TO_PROJECT),
    calibrationMethod: 'two-point-ground',
    calibrationStatus: 'verified',
    scaleKind: 'metric',
    scaleMode: 'webxr-metric',
    ...over,
  } as ScanManifest
}

const train = (over: Record<string, unknown> = {}) =>
  ({ status: 'ok', tool: 'brush', gaussianCount: 1, frameCount: 24, params: { shDegree: 0 }, ...over })

const cameraFit = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  tool: 'umeyama',
  status: 'ok',
  projectTransform: rows(PROJECT_TRANSFORM),
  scale: 0.5,
  residualM: 0.01,
  correspondenceCount: 8,
  determined: { scale: true, up: true, heading: true, origin: true },
  params: { minCorrespondences: 4, maxResidualM: 0.25 },
  ...over,
})

const tapeFit = () =>
  cameraFit({ tool: 'known-distance', projectTransform: rows(SIZED), determined: { scale: true, up: true, heading: false, origin: false } })

/** The editor's fetch of a scan's sidecars, from a table by file name. */
function sidecars(files: Record<string, unknown>, asked: string[] = []) {
  return async (url: string): Promise<Response> => {
    const name = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1))
    asked.push(name)
    return name in files ? Response.json(files[name]) : new Response('no', { status: 404 })
  }
}

// ─── The editor's steps ──────────────────────────────────────────────────────

async function loadSplatOf(
  scan: ScanManifest,
  files: Record<string, unknown>,
  georeference?: ProjectGeoreference,
  asked?: string[],
): Promise<ScanSplatLayer> {
  const mesh = Object.assign(new THREE.Object3D(), { raycastable: true, numSplats: 1 })
  const layer = await fetchScanSplatLayer(scan, sidecars(files, asked), (path) => path, {
    deviceClass: 'desktop',
    load: async () => ({ id: 'splat', label: 'splat', mesh }) as unknown as LoadedSplat,
    ...(georeference ? { place: { georeference } } : {}),
  })
  assert(layer?.loaded, 'the splat loaded')
  return layer
}

/** The scan's root as `ensureScanRootInWorld` makes it, with `child` added under it. */
function underScanRoot(scan: ScanManifest, child: THREE.Object3D): void {
  const root = new THREE.Group()
  applyLocalToWorld(root, scan.localToWorld)
  root.add(child)
  root.updateMatrixWorld(true)
}

async function gaussianInWorld(
  scan: ScanManifest,
  files: Record<string, unknown>,
  georeference?: ProjectGeoreference,
  asked?: string[],
): Promise<THREE.Vector3> {
  const layer = await loadSplatOf(scan, files, georeference, asked)
  const mesh = layer.loaded!.mesh as unknown as THREE.Object3D
  underScanRoot(scan, mesh)
  return mesh.localToWorld(GAUSSIAN.clone())
}

function assertAt(got: THREE.Vector3, want: THREE.Vector3, what: string): void {
  assert(got.distanceTo(want) < 1e-6, `${what}: at (${got.toArray().map((n) => n.toFixed(3))}), want (${want.toArray().map((n) => n.toFixed(3))})`)
}

const HOME = (over: { train?: Record<string, unknown>; align?: unknown } = {}) => ({
  'home.splat-train.manifest.json': over.train ?? train({ poseFrame: 'solver' }),
  ...(over.align === undefined ? {} : { 'home.splat-align.manifest.json': over.align }),
})

// ─── A splat the fit is for ──────────────────────────────────────────────────

test('a fitted splat stands where the fit says, under a scan root that already carries the calibration', async () => {
  const world = await gaussianInWorld(scanWith(), HOME({ align: cameraFit() }))
  assertAt(world, new THREE.Vector3(2.5, 1, 3.5), 'the gaussian')
})

test('in a georeferenced Place the fitted splat keeps the bearing turn', async () => {
  const georeference = { origin: { lat: 35, lng: -116 }, bearingDeg: 250 } as ProjectGeoreference
  const placement = placeCalibratedScan(georeference, georeference.origin, columns(SESSION_TO_PROJECT))
  const scan = scanWith({ localToWorld: placement, calibratedLocalToWorld: placement })
  const world = await gaussianInWorld(scan, HOME({ align: cameraFit() }), georeference)
  const turn = new THREE.Matrix4().fromArray(placeFrameToScene(georeference))
  assertAt(world, GAUSSIAN.clone().applyMatrix4(PROJECT_TRANSFORM).applyMatrix4(turn), 'the gaussian')
})

test('a fitted splat follows a scan that was moved by hand', async () => {
  const move = similarity(-15, [0.5, 0.25, 1])
  const scan = scanWith({ localToWorld: columns(move.clone().multiply(SESSION_TO_PROJECT)) })
  const world = await gaussianInWorld(scan, HOME({ align: cameraFit() }))
  assertAt(world, GAUSSIAN.clone().applyMatrix4(PROJECT_TRANSFORM).applyMatrix4(move), 'the gaussian')
})

test('a fit of a scan left outside the Place frame is still a fit of that scan: its calibration is not applied twice', async () => {
  const outside = cameraFit({ determined: { scale: true, up: true, heading: false, origin: false } })
  const world = await gaussianInWorld(scanWith({ calibrationOutsidePlaceFrame: true }), HOME({ align: outside }))
  assertAt(world, new THREE.Vector3(2.5, 1, 3.5), 'the gaussian')
})

// ─── A splat already in the phone's frame ────────────────────────────────────

const CAPTURED = GAUSSIAN.clone().applyMatrix4(SESSION_TO_PROJECT)

test('a splat trained on the phone\'s poses is not moved by a fit, and none is read', async () => {
  const asked: string[] = []
  const world = await gaussianInWorld(scanWith(), HOME({ train: train({ poseFrame: 'capture' }), align: cameraFit() }), undefined, asked)
  assertAt(world, CAPTURED, 'the gaussian')
  assert(!asked.includes('home.splat-align.manifest.json'), 'no fit is read for it')
})

test('an older train manifest says the same through its quality verdict', async () => {
  const older = train({ quality: { scaleFrame: 'metric' } })
  const world = await gaussianInWorld(scanWith(), HOME({ train: older, align: cameraFit() }))
  assertAt(world, CAPTURED, 'the gaussian')
})

test('an older manifest with no verdict: the camera-path fit itself shows the capture had poses', async () => {
  const world = await gaussianInWorld(scanWith(), HOME({ train: train(), align: cameraFit() }))
  assertAt(world, CAPTURED, 'the gaussian')
})

test('a tape fit sizes a solver-frame splat once, whether or not the world has placed the scan by it yet', async () => {
  // Placed on the grid, before the measurement existed: the root holds none of the fit.
  const grid = similarity(0, [10, 0, 0])
  const onGrid = scanWith({ localToWorld: columns(grid), calibratedLocalToWorld: columns(grid), calibrationMethod: undefined })
  const before = await gaussianInWorld(onGrid, HOME({ align: tapeFit() }))
  assertAt(before, GAUSSIAN.clone().applyMatrix4(SIZED).applyMatrix4(grid), 'the gaussian, on the grid')
  // Placed by the calibration the tape run wrote, which is the fit itself: applying it again would size the splat twice.
  const placed = scanWith({ localToWorld: columns(SIZED), calibratedLocalToWorld: columns(SIZED), calibrationMethod: 'known-distance' })
  const after = await gaussianInWorld(placed, HOME({ align: tapeFit() }))
  assertAt(after, GAUSSIAN.clone().applyMatrix4(SIZED), 'the gaussian, placed by the tape')
})

test('a tape fit never moves a phone-framed splat', async () => {
  const captured = await gaussianInWorld(scanWith(), HOME({ train: train({ poseFrame: 'capture' }), align: tapeFit() }))
  assertAt(captured, CAPTURED, 'the phone-framed gaussian')
})

test('a splat trained on both kinds of pose is not moved, and says parts may be out of place', async () => {
  const mixed = train({ quality: { scaleFrame: 'sfm-relative' }, poseCoverage: { needed: 6, posed: 6, source: 'colmap.poses.json' } })
  const layer = await loadSplatOf(scanWith(), HOME({ train: mixed, align: cameraFit() }))
  assertEquals(layer.alignment?.state, 'capture')
  assert(formatAlignmentStatus(layer.alignment).includes('parts of it may be out of place'), formatAlignmentStatus(layer.alignment))
  const mesh = layer.loaded!.mesh as unknown as THREE.Object3D
  underScanRoot(scanWith(), mesh)
  assertAt(mesh.localToWorld(GAUSSIAN.clone()), CAPTURED, 'the gaussian')
})

// ─── Metres ──────────────────────────────────────────────────────────────────

async function statusFor(scan: ScanManifest, files: Record<string, unknown>): Promise<string> {
  return formatAlignmentStatus((await loadSplatOf(scan, files)).alignment)
}

test('a splat of a scan in arbitrary units is never called metres', async () => {
  const arbitrary = scanWith({ scaleKind: 'arbitrary', scaleMode: 'responsive-unconfigured' })
  const captured = await statusFor(arbitrary, HOME({ train: train({ poseFrame: 'capture' }) }))
  assert(captured.startsWith('Placed by the phone\'s tracking.'), captured)
  assert(captured.includes('not metres'), captured)
  // A fit written before splat-align read the unit: it still places the splat against the scan.
  const fitted = await loadSplatOf(arbitrary, HOME({ align: cameraFit() }))
  const sentence = formatAlignmentStatus(fitted.alignment)
  assert(!/metric|real-world|\bcm\b|\d m\b/.test(sentence), sentence)
  assert(sentence.includes('not metres'), sentence)
})

test('a fit or a capture whose unit nobody recorded is not called metres, and an estimate says so', async () => {
  const unrecorded = scanWith({ scaleKind: undefined, scaleMode: undefined })
  const fit = await statusFor(unrecorded, HOME({ align: cameraFit() }))
  assert(fit.includes('not known to be metres') && !fit.includes('metric'), fit)
  const captured = await statusFor(unrecorded, HOME({ train: train({ poseFrame: 'capture' }) }))
  assert(captured.includes('not known to be metres'), captured)

  const estimated = scanWith({ scaleKind: 'estimated-metric', scaleMode: 'absolute-ready' })
  assert((await statusFor(estimated, HOME({ align: cameraFit() }))).startsWith('Aligned to project space at about metric scale'))
  assert((await statusFor(estimated, HOME({ train: train({ poseFrame: 'capture' }) }))).includes('about real size'))
  // What the fit itself recorded counts before the scan's row.
  const recorded = await statusFor(estimated, HOME({ align: cameraFit({ scaleKind: 'metric' }) }))
  assert(recorded.startsWith('Aligned to project space at metric scale'), recorded)
})

// ─── Detection boxes and captions ────────────────────────────────────────────

const BOX = {
  objects: [{
    label: 'chair',
    position: { x: 1, y: 2, z: 3 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    scale: { x: 0.5, y: 0.9, z: 0.5 },
  }],
}

const detectRun = (over: Record<string, unknown> = {}) => ({ status: 'ok', tool: 'splat-analyzer', prompt: 'chair', objectCount: 1, ...over })

/** Where the box and its caption land, once the group is under the scan root as the editor puts it. */
async function boxInWorld(scan: ScanManifest, files: Record<string, unknown>): Promise<{ box: THREE.Vector3; caption: THREE.Vector3 }> {
  const layer = await fetchScanDetectLayer(scan, sidecars({ 'home.interactions.json': BOX, ...files }))
  assert(layer && layer.labels.length === 1, 'one object')
  underScanRoot(scan, layer.boxesGroup)
  return {
    box: layer.boxesGroup.children[0]!.getWorldPosition(new THREE.Vector3()),
    caption: layer.labels[0]!.object.getWorldPosition(new THREE.Vector3()),
  }
}

test('boxes and captions follow a SplatKit splat, which is turned half a turn about Z', async () => {
  const scan = scanWith()
  const { box, caption } = await boxInWorld(scan, {
    'home.splat-detect.manifest.json': detectRun({ input: 'splat' }),
    ...HOME({ train: train({ tool: 'splatkit' }) }),
  })
  const want = new THREE.Vector3(-1, -2, 3).applyMatrix4(SESSION_TO_PROJECT)
  assertAt(box, want, 'the box')
  assertAt(caption, want, 'its caption')
})

test('boxes and captions follow a fitted splat, and boxes found in the LingBot cloud stay with the cloud', async () => {
  const fitted = await boxInWorld(scanWith(), { 'home.splat-detect.manifest.json': detectRun({ input: 'splat' }), ...HOME({ align: cameraFit() }) })
  assertAt(fitted.box, GAUSSIAN.clone().applyMatrix4(PROJECT_TRANSFORM), 'the box')
  assertAt(fitted.caption, fitted.box, 'its caption')
  // A detect run from before the input was recorded analysed the splat when the scan had a trained one.
  const older = await boxInWorld(scanWith(), { 'home.splat-detect.manifest.json': detectRun(), ...HOME({ align: cameraFit() }) })
  assertAt(older.box, fitted.box, 'an older run')
  const cloud = await boxInWorld(scanWith(), {
    'home.splat-detect.manifest.json': detectRun({ input: 'lingbot-point-cloud' }),
    ...HOME({ align: cameraFit() }),
  })
  assertAt(cloud.box, CAPTURED, 'the box from the point cloud')
  assertAt(cloud.caption, CAPTURED, 'its caption')
})
