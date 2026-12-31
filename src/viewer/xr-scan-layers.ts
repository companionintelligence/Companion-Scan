/**
 * Scan layers in the headset world editor (xr-world.html, ./xr-world.ts): each scan's LiDAR points and Gaussian splat as
 * the server lists them (GET /scans/<base>.glb/layers, ./scan-layers.ts), drawn as points under the scan's root, which
 * places the scan's frame in the Place. The layer contract's files are in that frame and in metres.
 *
 *  - LiDAR (`<base>.lidar.glb`): its POSITION and COLOR_0.
 *  - Gaussian splat (`<base>.splat.glb`): the primitive's fallback, the splat centres coloured by COLOR_0, which is what
 *    KHR_gaussian_splatting has a viewer without the extension draw. The headset page has no Spark; the desktop editor
 *    draws the splat itself (./scan-layers-panel.ts).
 *  - COLOR_0 is linear in both files, and three's vertex colours are linear: the colours are copied as they are, and the
 *    renderer encodes them for the screen, as it does for the desktop editor's LiDAR layer.
 *  - Each point keeps the transform its file's node gives it (a splat's node carries the splat-to-scan alignment), under
 *    the scan's root.
 *  - Each layer is a row in the page's panel with its own switch, and starts off. Its file is fetched the first time it
 *    is switched on, one file at a time, so two large files are never read at once. The panel is not seen in a session,
 *    so there A or X switches every LiDAR layer and B or Y every splat: buttons 4 and 5 of the xr-standard gamepad, which
 *    nothing else on the page reads (it reads the trigger, the grip and the thumbstick). A press buzzes the controller
 *    that made it, where the browser can, and the page's status line says what it did: loading, drawn, not drawn and
 *    why, or failed ({@link xrPressStatus}, through `host.report`).
 *  - The limits are the trained splat's (./splat-budget.ts) at the phone class. A standalone headset has a phone's
 *    memory, and its browser need not report a coarse pointer, which is how the desktop editor tells a phone.
 *    - Bytes, for both layer types: a file is read only up to the limit (readBodyWithin, ./scan-layers.ts). It is
 *      refused from its Content-Length before its body is read, or as soon as its body runs past the limit.
 *    - Gaussians: a splat over the limit is refused from its record before it is fetched, and from its file after.
 *    The record's count alone does not refuse on bytes, as the desktop editor's does at SH degree 0: here the file's own
 *    length is known before its body is read.
 *    - The points kept for every layer together: at most {@link XR_DRAWN_BYTES_MAX}. A layer that would take them past
 *      it is not drawn, and its row says why; switching another layer off makes room.
 *  - A refused layer's switch stays off, and its row says why. A load that fails turns its switch off again, so switching
 *    it on (or pressing its button) tries again.
 *  - A scan shows one set of LiDAR points: the phone's own when its GLB carries them (the Depth layer's nodes,
 *    ./layer-rows.ts), else the server's. The phone's are a row that starts off like the others, drawn from the scan's
 *    GLB with no fetch and outside the total below, and the server's LiDAR file for that scan is then not listed.
 *  - Only positions and colours are kept, in arrays of their own. The file's other attributes (the LiDAR confidence and
 *    keyframe, the splat's rotations, scales and SH) are freed with the file.
 *
 * Every name and message goes in as text, never as markup. Tested without a page in
 * tests/unit/server/editor_xr_scan_layers.test.ts.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { isKhrSplatPoints, khrSplatSourceOf, khrSplatSourcePlugin } from './khr-splat.ts'
import { pointsLayerOf } from './layer-rows.ts'
import {
  RefusedHere,
  SCAN_LAYER_LABELS,
  SCAN_LAYER_TYPES,
  layerPlacementProblem,
  layerPointsIn,
  layerTransformFrom,
  readBodyWithin,
  readScanLayerList,
  scanLayerFilePath,
  scanLayerMeta,
  scanLayersPath,
  splatCountProblem,
  type ScanLayerRecord,
  type ScanLayerType,
} from './scan-layers.ts'
import { SPLAT_BUDGETS, type SplatDeviceClass } from './splat-budget.ts'
import { formatBytes } from './splat-layer.ts'

/** The device class whose limits the headset editor applies (see the module comment). */
export const XR_DEVICE_CLASS: SplatDeviceClass = 'phone'

/** Where those limits hold, as a refusal says it. */
export const XR_BUDGET_WHERE = 'in the headset editor'

/**
 * The size of a drawn point, in metres at its distance. The server fuses LiDAR samples into cells of 1.5 cm by default,
 * so a point that size closes a surface. The desktop editor starts at 1 cm and has a size slider; this page has none.
 */
export const XR_POINT_SIZE_M = 0.015

/** The xr-standard gamepad button that switches each layer type in a session: A or X (4), and B or Y (5). */
export const XR_LAYER_BUTTONS: Readonly<Record<ScanLayerType, number>> = { 'lidar-points': 4, 'gaussian-splat': 5 }

/**
 * The most the page keeps for every drawn layer together, in bytes of the arrays it keeps for their points: positions,
 * and colours when the file has them, 12 bytes each a point. The per-file limit alone would let six LiDAR files just
 * under it ask a headset tab for about a gigabyte, since each layer's points are kept in the page and again on the GPU.
 *
 * Twice the phone class's per-file limit (./splat-budget.ts), 200 MiB. A layer keeps no more bytes than the server's
 * file for it holds (the LiDAR file stores float32 positions and colours, at least 24 bytes a point, and the splat file
 * at least 72), so any two of the server's layer files that pass the per-file limit fit, a scan's LiDAR and its splat or
 * two scans' LiDAR, and a third near the limit does not. A file stored more tightly than that can keep more than it
 * holds; the total is checked against the bytes actually kept, so it still holds. With the GPU's copy, the layers hold
 * at most about 400 MiB of the tab. Provisional, as the budgets it builds on are: not measured on a headset.
 *
 * A hidden layer's points count until another layer needs their room: then they are let go, the longest hidden first,
 * and fetched again when that layer is switched on.
 */
export const XR_DRAWN_BYTES_MAX = 2 * SPLAT_BUDGETS.phone.maxBytes

/** The buzz a press of A/X or B/Y gives the controller that made it: WebXR's pulse(intensity 0 to 1, milliseconds). */
export const XR_PRESS_PULSE = { intensity: 0.4, ms: 40 } as const

/** A layer this editor does not draw, and why, in words for its row. Not worth asking again: the file says so. */
export class XrLayerRefused extends RefusedHere {
  constructor(message: string) {
    super(message)
    this.name = 'XrLayerRefused'
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Why a listed layer is not fetched here, or null when it may be: its frame or units, no file, or too many gaussians. */
export function xrLayerProblem(record: ScanLayerRecord, deviceClass: SplatDeviceClass = XR_DEVICE_CLASS): string | null {
  return layerPlacementProblem(record)
    ?? (scanLayerFilePath(record) === null ? 'Its record names no file on this server.' : null)
    ?? (record.type === 'gaussian-splat' ? splatCountProblem(record.count, deviceClass, XR_BUDGET_WHERE) : null)
}

/** Why a layer is not drawn for want of room in {@link XR_DRAWN_BYTES_MAX} (or the total a page was made with). */
export function xrNoRoomProblem(drawnBytesMax: number = XR_DRAWN_BYTES_MAX): string {
  return `Not drawn: with the layers already shown it would pass the ${formatBytes(drawnBytesMax)} of points `
    + 'the headset editor keeps at once. Switch another layer off first.'
}

/** A layer file, read: its scene, and the extensions it requires that nothing on this page reads. */
export interface XrLayerFile {
  scene: THREE.Object3D
  unreadRequired: readonly string[]
}

let sharedLoader: GLTFLoader | null = null

/**
 * Reads a layer file with a GLTFLoader that notes what a splat's accessors hold (./khr-splat.ts). GLTFLoader only warns
 * about a required extension it does not read, so the file's are listed here. KHR_gaussian_splatting is one of them: this
 * page draws a splat's fallback points, which a file that requires the extension does not allow.
 */
export async function parseLayerGlb(bytes: ArrayBuffer): Promise<XrLayerFile> {
  sharedLoader ??= new GLTFLoader().register(khrSplatSourcePlugin)
  const gltf = await sharedLoader.parseAsync(bytes, '')
  const required = (gltf.parser.json as { extensionsRequired?: unknown }).extensionsRequired
  const names = Array.isArray(required) ? required.filter((name): name is string => typeof name === 'string') : []
  return { scene: gltf.scene, unreadRequired: names.filter((name) => gltf.parser.extensions[name] === undefined) }
}

/** The points the headset draws for one layer, and how many of the file's it left out. */
export interface XrLayerPoints {
  points: THREE.Points
  count: number
  /** Points left out because a coordinate was not a number. */
  skipped: number
}

function unit(value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0
}

/**
 * The points the headset draws for `record` from its loaded layer file: the layer's positions and the RGB of its COLOR_0
 * (linear, as three's vertex colours are), copied into arrays of their own, placed where the file's node puts them.
 * Refused when:
 *
 *  - the file requires an extension nothing here reads (`unreadRequired`, from {@link parseLayerGlb});
 *  - the file has no points for the record;
 *  - a splat's file requires an extension of the extension, or keeps its positions in such an extension's payload (SPZ_2,
 *    L-GSC), which GLTFLoader fills with zeros: ./khr-splat.ts notes both while loading;
 *  - a splat has more gaussians than `deviceClass` may draw;
 *  - nothing is left to draw.
 *
 * A point with a coordinate that is not a number is left out.
 */
export function xrLayerPoints(
  file: THREE.Object3D,
  record: ScanLayerRecord,
  deviceClass: SplatDeviceClass = XR_DEVICE_CLASS,
  unreadRequired: readonly string[] = [],
): XrLayerPoints {
  if (unreadRequired.length > 0) {
    throw new XrLayerRefused(`The file requires ${unreadRequired.join(', ')}, which this page cannot read.`)
  }
  const source = layerPointsIn(file, record)
  if (!source) throw new XrLayerRefused(`Its file has no ${record.node ?? record.type} node.`)
  const notes = isKhrSplatPoints(source) ? khrSplatSourceOf(source) : undefined
  if (notes && notes.unreadRequired.length > 0) {
    throw new XrLayerRefused(`The file requires ${notes.unreadRequired.join(', ')}, which this page cannot read.`)
  }
  if (notes?.withoutData.includes('POSITION')) {
    throw new XrLayerRefused('The splat\'s positions are not in the file: they are compressed in a form this page cannot read.')
  }
  type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute
  const position = source.geometry.getAttribute('position') as Attribute | undefined
  if (!position || position.itemSize < 3) throw new XrLayerRefused('Its points have no positions.')
  if (record.type === 'gaussian-splat') {
    const over = splatCountProblem(position.count, deviceClass, XR_BUDGET_WHERE)
    if (over) throw new XrLayerRefused(over)
  }
  const colour = source.geometry.getAttribute('color') as Attribute | undefined
  const positions = new Float32Array(position.count * 3)
  const colours = colour && colour.itemSize >= 3 ? new Float32Array(position.count * 3) : null
  let count = 0
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    positions[count * 3] = x
    positions[count * 3 + 1] = y
    positions[count * 3 + 2] = z
    if (colours && colour) {
      // RGB only: a splat's COLOR_0 carries its opacity in alpha, and points are drawn opaque, as glTF's default
      // material draws them.
      colours[count * 3] = unit(colour.getX(i))
      colours[count * 3 + 1] = unit(colour.getY(i))
      colours[count * 3 + 2] = unit(colour.getZ(i))
    }
    count += 1
  }
  if (count === 0) throw new XrLayerRefused('It holds no points to draw.')

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(count < position.count ? positions.slice(0, count * 3) : positions, 3))
  if (colours) geometry.setAttribute('color', new THREE.BufferAttribute(count < position.count ? colours.slice(0, count * 3) : colours, 3))
  geometry.computeBoundingSphere()
  // Points without COLOR_0 are white, as the desktop editor draws them.
  const material = new THREE.PointsMaterial({ size: XR_POINT_SIZE_M, sizeAttenuation: true, vertexColors: colours !== null })
  const points = new THREE.Points(geometry, material)
  points.name = `${SCAN_LAYER_LABELS[record.type]} (${record.id})`
  layerTransformFrom(source, file).decompose(points.position, points.quaternion, points.scale)
  return { points, count, skipped: position.count - count }
}

/**
 * What {@link layerButtonPresses} reads of an XRInputSource: its gamepad's buttons, by the xr-standard mapping, and the
 * haptic actuators WebXR's gamepads have where the browser gives them ({@link pulseController}).
 */
export interface XrButtonSource {
  readonly gamepad?: {
    readonly buttons: ReadonlyArray<{ readonly pressed: boolean }>
    readonly hapticActuators?: ReadonlyArray<{ pulse?(value: number, duration: number): unknown }>
  } | null
}

/**
 * Buzzes a controller once, so a press is felt in the headset. Only where its gamepad has a haptic actuator with pulse(),
 * which not every browser gives; anything that fails is let go, since a press works without it.
 */
export function pulseController(source: XrButtonSource | null): void {
  const actuator = source?.gamepad?.hapticActuators?.[0]
  if (typeof actuator?.pulse !== 'function') return
  try {
    Promise.resolve(actuator.pulse(XR_PRESS_PULSE.intensity, XR_PRESS_PULSE.ms)).catch(() => undefined)
  } catch {
    // No buzz, and nothing else to do.
  }
}

/** What the page's status line says, and whether it is an error. */
export interface XrLayerStatus {
  text: string
  tone: 'info' | 'error'
}

/** The layers of one type after a press of its button, counted for {@link xrPressStatus}. */
export interface XrPressOutcome {
  type: ScanLayerType
  /** The press switched the type's layers on (true) or off (false). */
  shown: boolean
  /** Listed, whether or not they can be drawn here. */
  listed: number
  /** Waiting for their file or reading it. */
  loading: number
  drawn: number
  /** Why each layer not drawn here was refused, as its row says it. */
  refused: readonly string[]
  /** Why each failed load failed: the error's own words. */
  failed: readonly string[]
}

const PRESS_NOUNS: Readonly<Record<ScanLayerType, readonly [string, string]>> = {
  'lidar-points': ['LiDAR layer', 'LiDAR layers'],
  'gaussian-splat': ['splat', 'splats'],
}

function counted(count: number, type: ScanLayerType): string {
  return `${count.toLocaleString()} ${PRESS_NOUNS[type][count === 1 ? 0 : 1]}`
}

/** A row's reason as one clause of the status line: without "Not drawn here:" or a full stop, lower case first. */
function clause(reason: string): string {
  const bare = reason.replace(/^Not drawn(?: here)?: /, '').replace(/\.$/, '')
  return /^[A-Z][a-z]/.test(bare) ? bare[0]!.toLowerCase() + bare.slice(1) : bare
}

/** The first reason, and how many more there are. */
function reasons(list: readonly string[]): string {
  return `${clause(list[0]!)}${list.length > 1 ? ` (and ${list.length - 1} more)` : ''}`
}

/**
 * What a press of A/X or B/Y says on the page's status line, the one sign of it in a session besides the buzz: no layers
 * of the type, hidden, loading, and once the files are read, how many are drawn, not drawn with the first reason, and
 * failed with the first error. A refusal or a failure is said as an error.
 */
export function xrPressStatus(outcome: XrPressOutcome): XrLayerStatus {
  const plural = PRESS_NOUNS[outcome.type][1]
  if (outcome.listed === 0) return { text: `No ${plural} are listed for this world's scans.`, tone: 'info' }
  if (!outcome.shown) return { text: `${plural[0]!.toUpperCase()}${plural.slice(1)} hidden.`, tone: 'info' }
  if (outcome.loading > 0) return { text: `Loading ${counted(outcome.loading, outcome.type)}…`, tone: 'info' }
  const parts: string[] = []
  if (outcome.drawn > 0) parts.push(`${counted(outcome.drawn, outcome.type)} drawn`)
  if (outcome.refused.length > 0) parts.push(`${outcome.refused.length.toLocaleString()} not drawn: ${reasons(outcome.refused)}`)
  if (outcome.failed.length > 0) parts.push(`${outcome.failed.length.toLocaleString()} failed: ${reasons(outcome.failed)}`)
  if (parts.length === 0) return { text: `No ${plural} drawn.`, tone: 'info' }
  const trouble = outcome.refused.length > 0 || outcome.failed.length > 0
  return { text: `${parts.join('; ')}.`, tone: trouble ? 'error' : 'info' }
}

/** The buttons a session's status line names once a scan lists layers of their type; '' when none is listed. */
export function xrLayerButtonsHint(rows: ReadonlyArray<{ type: ScanLayerType }>): string {
  const lidar = rows.some((row) => row.type === 'lidar-points')
  const splat = rows.some((row) => row.type === 'gaussian-splat')
  if (lidar && splat) return 'A or X shows or hides the LiDAR layers, B or Y the splats.'
  if (lidar) return 'A or X shows or hides the LiDAR layers.'
  if (splat) return 'B or Y shows or hides the splats.'
  return ''
}

/** Which buttons were down at the last frame, by layer type and hand. */
export type XrButtonsHeld = Record<ScanLayerType, boolean[]>

export function newButtonsHeld(): XrButtonsHeld {
  return { 'lidar-points': [], 'gaussian-splat': [] }
}

/**
 * The layer types a frame's controllers switch. A button counts once, on the frame it goes down, so holding it does not
 * switch its layers on every frame; `held` keeps what was down, and is updated here. Both hands pressing at once count once.
 */
export function layerButtonPresses(sources: ReadonlyArray<XrButtonSource | null>, held: XrButtonsHeld): ScanLayerType[] {
  const pressed: ScanLayerType[] = []
  for (const type of SCAN_LAYER_TYPES) {
    let fired = false
    sources.forEach((source, hand) => {
      const down = source?.gamepad?.buttons[XR_LAYER_BUTTONS[type]]?.pressed === true
      if (down && !held[type][hand]) fired = true
      held[type][hand] = down
    })
    if (fired) pressed.push(type)
  }
  return pressed
}

/** What every row of `type` is switched to when its button is pressed: off when any of them is on, else on. */
export function nextTypeVisibility(rows: ReadonlyArray<{ type: ScanLayerType; visible: boolean }>, type: ScanLayerType): boolean {
  return !rows.some((row) => row.type === type && row.visible)
}

/** The scan a layer list is asked for. */
export interface XrLayerScan {
  scanId: string
  /** The scan's GLB, `<base>.glb`. */
  filename: string
  name?: string | null
}

export interface XrScanLayersHost {
  /** Fetches a path on the Scan server, with the access token the page's other requests carry. */
  fetchServer(path: string): Promise<Response>
  /** Reads a layer file. By default {@link parseLayerGlb}. */
  parseGlb?(bytes: ArrayBuffer): Promise<XrLayerFile>
  /** What a press of A/X or B/Y did, as it happens: for the page's status line ({@link xrPressStatus}). */
  report?(status: XrLayerStatus): void
  /** A scan's list added layers: the status line can name the buttons now ({@link xrLayerButtonsHint}). */
  listed?(): void
  /** Layer visibility or loading changed; update the preview only when what is drawn changes. */
  drawnChanged?(): void
}

/** One row as the panel shows it. */
export interface XrLayerRowView {
  key: string
  type: ScanLayerType
  name: string
  meta: string
  visible: boolean
  /** The switch cannot be turned on: the layer is refused here. */
  disabled: boolean
  state: 'idle' | 'queued' | 'loading' | 'ready' | 'failed'
}

export interface XrScanLayers {
  /** Asks for a scan's layer list and adds a row for each layer. `root` places the scan's frame in the Place. */
  addScan(scan: XrLayerScan, root: THREE.Object3D): Promise<void>
  /**
   * The LiDAR points the phone recorded, when the scan's loaded GLB carries them: one row that shows and hides those
   * nodes, in place of the server's LiDAR file for this scan. A GLB without them changes nothing.
   */
  addPhonePoints(scan: XrLayerScan, glb: THREE.Object3D): void
  setVisible(key: string, visible: boolean): void
  /** Switches every layer of `type`: off when any is on, else every one that may be drawn. Says what it did (`host.report`). */
  toggleType(type: ScanLayerType): void
  /** Reads A/X and B/Y on each controller, once a frame in a session, and buzzes the one that pressed. */
  readButtons(sources: ReadonlyArray<XrButtonSource | null>): void
  rows(): XrLayerRowView[]
  /** Resolves once every file asked for so far is loaded or refused. */
  idle(): Promise<void>
}

interface Row {
  key: string
  scanId: string
  /** The nodes of the scan's GLB this row shows and hides: the phone's LiDAR points. Null for a layer file's row. */
  nodes: THREE.Points[] | null
  scanName: string
  record: ScanLayerRecord
  root: THREE.Object3D
  /** Why it is not drawn here, from its record or its file; its switch stays off. */
  problem: string | null
  /** Why the last switch-on drew nothing: no room left under the page's total. Switching it on tries again. */
  noRoom: string | null
  /** Why the last load failed, in the error's words (state 'failed'). Switching it on tries again. */
  failure: string | null
  visible: boolean
  state: XrLayerRowView['state']
  points: THREE.Points | null
  /** The bytes {@link keptBytes} counts for `points`. */
  bytes: number
  /** When it was last switched off, as a count of switches: the longest hidden is let go first. */
  hiddenAt: number
  count: number | null
  skipped: number
}

/** A row's elements, made once and then updated, so a switch in use keeps its focus. */
interface ShownRow {
  name: HTMLElement
  meta: HTMLElement
  toggle: HTMLInputElement
  row: HTMLElement
}

/** Frees a loaded layer file once its points are copied: nothing is drawn from it. */
function disposeFile(root: THREE.Object3D): void {
  root.traverse((node) => {
    const drawn = node as THREE.Mesh
    drawn.geometry?.dispose()
    const materials = Array.isArray(drawn.material) ? drawn.material : drawn.material ? [drawn.material] : []
    for (const material of materials) material.dispose()
  })
}

/** What the page keeps for drawn points: the bytes of their arrays (positions, and colours when there are any). */
function keptBytes(points: THREE.Points): number {
  let bytes = 0
  for (const attribute of Object.values(points.geometry.attributes)) bytes += (attribute as THREE.BufferAttribute).array.byteLength
  return bytes
}

/** The phone's LiDAR points of a scan as a row's record: no file of its own, in the scan's frame and in metres. */
function phoneRecord(count: number): ScanLayerRecord {
  return {
    id: 'phone-lidar', type: 'lidar-points', file: null, node: null, encoding: null, frame: 'scan', units: 'm',
    producer: 'recorded on the phone', count, createdAt: null, updatedAt: null, source: null,
  }
}

/** What a drawn point with a colour keeps, 12 bytes of position and 12 of colour: a record's count is read by it. */
const KEPT_BYTES_PER_POINT = 24

function disposePoints(points: THREE.Points): void {
  points.removeFromParent()
  points.geometry.dispose()
  ;(points.material as THREE.Material).dispose()
}

/**
 * The headset's scan layers. `drawnBytesMax` is the page's total ({@link XR_DRAWN_BYTES_MAX}); a test gives a smaller
 * one so that a few small files reach it.
 */
export function createXrScanLayers(
  host: XrScanLayersHost,
  deviceClass: SplatDeviceClass = XR_DEVICE_CLASS,
  drawnBytesMax: number = XR_DRAWN_BYTES_MAX,
): XrScanLayers {
  const rows = new Map<string, Row>()
  const shown = new Map<string, ShownRow>()
  /** Scans whose list could not be read, by scan id: what the status line says. */
  const listFailures = new Map<string, string>()
  /** Scans whose GLB carries the phone's LiDAR points: the server's LiDAR file for them is not listed. */
  const phoneScans = new Set<string>()
  const held = newButtonsHeld()
  const parseGlb = host.parseGlb ?? parseLayerGlb
  let queue: Promise<void> = Promise.resolve()
  /** Switches counted, for {@link Row.hiddenAt}. */
  let switches = 0
  /** Presses counted: only the last one says how its loads ended, so an earlier one cannot speak over it. */
  let presses = 0

  function rowMeta(row: Row): string {
    if (row.problem) return row.problem
    if (row.state === 'failed') return `Could not be loaded: ${row.failure ?? 'it failed'}. Switch it on to try again.`
    if (row.state === 'queued') return 'Waiting for the layer before it…'
    if (row.state === 'loading') return 'Loading…'
    if (row.noRoom) return row.noRoom
    const parts = [scanLayerMeta({
      type: row.record.type,
      count: row.count ?? row.record.count,
      producer: row.record.producer,
      file: row.record.file,
    }, row.nodes !== null)]
    if (row.skipped > 0) parts.push(`${row.skipped.toLocaleString()} without a position left out`)
    if (row.record.type === 'gaussian-splat') parts.push('drawn as points at the splat centres')
    return parts.filter(Boolean).join(' · ')
  }

  function view(row: Row): XrLayerRowView {
    return {
      key: row.key,
      type: row.record.type,
      name: `${SCAN_LAYER_LABELS[row.record.type]} · ${row.scanName}`,
      meta: rowMeta(row),
      visible: row.visible,
      disabled: row.problem !== null,
      state: row.state,
    }
  }

  function statusText(views: readonly XrLayerRowView[]): string {
    if (listFailures.size > 0) return `Could not read the layers of ${[...listFailures.values()].join('; ')}.`
    if (views.some((row) => row.state === 'queued' || row.state === 'loading')) return 'Loading a layer…'
    if (views.some((row) => row.state === 'idle' && !row.disabled)) return 'A layer loads the first time you switch it on.'
    return ''
  }

  function rowElement(key: string): ShownRow {
    const row = document.createElement('label')
    row.className = 'layer-row'
    row.dataset['layer'] = key
    const text = document.createElement('span')
    text.className = 'layer-text'
    const name = document.createElement('span')
    name.className = 'layer-name'
    const meta = document.createElement('span')
    meta.className = 'layer-meta'
    text.append(name, meta)
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.className = 'layer-toggle'
    toggle.addEventListener('change', () => setVisible(key, toggle.checked))
    row.append(text, toggle)
    return { name, meta, toggle, row }
  }

  let drawn = '[]'

  /**
   * Brings the panel up to date. A row's elements are made once and then changed in place; a row that goes (the server's
   * LiDAR, once the phone's points are there) takes its elements with it.
   */
  function render(): void {
    if (host.drawnChanged) {
      const next = JSON.stringify([...rows.values()].filter(row => row.visible && row.state === 'ready').map(row => row.key))
      if (drawn !== next) {
        drawn = next
        host.drawnChanged()
      }
    }
    if (typeof document === 'undefined') return
    const section = document.getElementById('xr-layers')
    const list = document.getElementById('xr-layers-list')
    const status = document.getElementById('xr-layers-status')
    if (!section || !list) return
    for (const [key, elements] of shown) {
      if (rows.has(key)) continue
      elements.row.remove()
      shown.delete(key)
    }
    const views = [...rows.values()].map(view)
    section.hidden = views.length === 0 && listFailures.size === 0
    for (const row of views) {
      let elements = shown.get(row.key)
      if (!elements) {
        elements = rowElement(row.key)
        shown.set(row.key, elements)
        list.append(elements.row)
      }
      elements.row.dataset['state'] = row.state
      elements.name.textContent = row.name
      elements.meta.textContent = row.meta
      elements.toggle.checked = row.visible
      elements.toggle.disabled = row.disabled
      elements.toggle.setAttribute('aria-label', `Show ${row.name}`)
    }
    if (status) status.textContent = statusText(views)
  }

  /** The bytes the shown layers keep, other than `except`'s: what a new layer must fit beside. */
  function shownBytes(except: Row): number {
    let total = 0
    for (const row of rows.values()) if (row !== except && row.points && row.visible) total += row.bytes
    return total
  }

  /** Lets go of a hidden layer's points: it is fetched again when switched on. */
  function unload(row: Row): void {
    if (!row.points) return
    disposePoints(row.points)
    row.points = null
    row.bytes = 0
    row.count = null
    row.skipped = 0
    row.state = 'idle'
  }

  /**
   * Makes room for `bytes` more beside what is kept, by letting go of hidden layers, the longest hidden first; false,
   * with nothing let go, when the shown layers alone leave too little.
   */
  function makeRoom(row: Row, bytes: number): boolean {
    if (shownBytes(row) + bytes > drawnBytesMax) return false
    const hidden = [...rows.values()].filter((other) => other !== row && other.points && !other.visible)
    hidden.sort((a, b) => a.hiddenAt - b.hiddenAt)
    let kept = [...rows.values()].reduce((total, other) => total + (other !== row && other.points ? other.bytes : 0), 0)
    for (const other of hidden) {
      if (kept + bytes <= drawnBytesMax) break
      kept -= other.bytes
      unload(other)
    }
    return true
  }

  /** The check before a fetch: false when the record's count already says the shown layers leave too little room. */
  function fitsBeforeFetch(row: Row): boolean {
    if (row.record.count === null) return true
    return shownBytes(row) + row.record.count * KEPT_BYTES_PER_POINT <= drawnBytesMax
  }

  /** Not drawn for want of room: off, with the reason, and its switch still works. */
  function noRoom(row: Row): void {
    row.state = 'idle'
    row.visible = false
    row.noRoom = xrNoRoomProblem(drawnBytesMax)
  }

  async function load(row: Row): Promise<void> {
    // Switched off while it waited: nothing is fetched.
    if (!row.visible) {
      row.state = 'idle'
      render()
      return
    }
    // A record that says how many points it holds says about the room they take, before anything is fetched.
    if (!fitsBeforeFetch(row)) {
      noRoom(row)
      render()
      return
    }
    row.state = 'loading'
    render()
    try {
      const response = await host.fetchServer(scanLayerFilePath(row.record)!)
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(`the server answered ${response.status}`)
      }
      // Read only up to the byte limit, and handed straight to the parser, so nothing here holds the bytes after.
      const file = await parseGlb(await readBodyWithin(response, deviceClass, XR_BUDGET_WHERE))
      let made: XrLayerPoints
      try {
        made = xrLayerPoints(file.scene, row.record, deviceClass, file.unreadRequired)
      } finally {
        disposeFile(file.scene)
      }
      // The row went while its file was read: nothing of it is drawn.
      if (rows.get(row.key) !== row) {
        disposePoints(made.points)
        return
      }
      const bytes = keptBytes(made.points)
      if (!makeRoom(row, bytes)) {
        disposePoints(made.points)
        noRoom(row)
        render()
        return
      }
      made.points.visible = row.visible
      row.root.add(made.points)
      row.points = made.points
      row.bytes = bytes
      row.count = made.count
      row.skipped = made.skipped
      row.state = 'ready'
    } catch (error) {
      if (error instanceof RefusedHere) {
        // The file itself refuses it: the row says why and its switch stays off.
        row.problem = error.message
        row.state = 'idle'
      } else {
        // Its switch goes off with nothing drawn, so switching it on again, or its button, tries again.
        row.state = 'failed'
        row.failure = errorText(error)
      }
      row.visible = false
    }
    render()
  }

  function switchRow(row: Row, visible: boolean): void {
    if (visible && row.problem) return
    if (!visible && row.visible) row.hiddenAt = ++switches
    row.visible = visible
    if (row.points) row.points.visible = visible
    for (const node of row.nodes ?? []) node.visible = visible
    if (visible && (row.state === 'idle' || row.state === 'failed')) {
      row.state = 'queued'
      row.failure = null
      row.noRoom = null
      // One file at a time. A load that throws past its own handling still lets the next one run.
      queue = queue.then(() => load(row)).catch(() => undefined)
    }
  }

  function setVisible(key: string, visible: boolean): void {
    const row = rows.get(key)
    if (!row) return
    switchRow(row, visible)
    render()
  }

  /** The layers of `type`, counted for the status line. */
  function outcomeOf(type: ScanLayerType, shownNow: boolean): XrPressOutcome {
    const ofType = [...rows.values()].filter((row) => row.record.type === type)
    return {
      type,
      shown: shownNow,
      listed: ofType.length,
      loading: ofType.filter((row) => row.state === 'queued' || row.state === 'loading').length,
      drawn: ofType.filter((row) => row.state === 'ready' && row.visible && (row.points !== null || row.nodes !== null)).length,
      refused: ofType.flatMap((row) => (row.problem ? [row.problem] : row.noRoom ? [row.noRoom] : [])),
      failed: ofType.flatMap((row) => (row.state === 'failed' ? [row.failure ?? 'it failed'] : [])),
    }
  }

  function toggleType(type: ScanLayerType): void {
    const all = [...rows.values()]
    const visible = nextTypeVisibility(all.map((row) => ({ type: row.record.type, visible: row.visible })), type)
    for (const row of all) if (row.record.type === type) switchRow(row, visible)
    render()
    const press = ++presses
    host.report?.(xrPressStatus(outcomeOf(type, visible)))
    // Once the files this press asked for are read, refused or failed, the status line says so, unless another press
    // has spoken since.
    if (visible && all.some((row) => row.record.type === type && (row.state === 'queued' || row.state === 'loading'))) {
      void queue.then(() => {
        if (press === presses) host.report?.(xrPressStatus(outcomeOf(type, visible)))
      })
    }
  }

  async function addScan(scan: XrLayerScan, root: THREE.Object3D): Promise<void> {
    const name = scan.name || scan.filename
    let added = 0
    try {
      const response = await host.fetchServer(scanLayersPath(scan.filename))
      // A server without the route, or without the scan, has no layers to list.
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined)
        return
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(`the server answered ${response.status}`)
      }
      const list = readScanLayerList(await response.json().catch(() => null))
      if (!list) throw new Error('the answer is not a layer list')
      if (list.scan !== null && list.scan !== scan.filename) throw new Error(`the list is for ${list.scan}`)
      for (const record of list.layers) {
        const key = `${scan.scanId}:${record.id}`
        if (rows.has(key) || (record.type === 'lidar-points' && phoneScans.has(scan.scanId))) continue
        rows.set(key, {
          key,
          scanId: scan.scanId,
          nodes: null,
          scanName: name,
          record,
          root,
          problem: xrLayerProblem(record, deviceClass),
          noRoom: null,
          failure: null,
          visible: false,
          state: 'idle',
          points: null,
          bytes: 0,
          hiddenAt: 0,
          count: null,
          skipped: 0,
        })
        added += 1
      }
      listFailures.delete(scan.scanId)
    } catch (error) {
      listFailures.set(scan.scanId, `${name} (${errorText(error)})`)
    }
    render()
    if (added > 0) host.listed?.()
  }

  function addPhonePoints(scan: XrLayerScan, glb: THREE.Object3D): void {
    const nodes: THREE.Points[] = []
    glb.traverse((node) => {
      if (node instanceof THREE.Points && pointsLayerOf(node.userData) === 'depth') nodes.push(node)
    })
    if (nodes.length === 0) return
    phoneScans.add(scan.scanId)
    // The server's LiDAR rows of this scan go, their points with them; one that was switched on passes its switch on.
    let visible = false
    for (const [key, row] of rows) {
      if (row.scanId !== scan.scanId || row.record.type !== 'lidar-points') continue
      visible ||= row.visible
      row.visible = false
      unload(row)
      rows.delete(key)
    }
    let count = 0
    for (const node of nodes) {
      count += node.geometry.getAttribute('position')?.count ?? 0
      // Drawn as the server's LiDAR is: GLTFLoader's points are one pixel across, too small to see in a headset.
      node.material = new THREE.PointsMaterial({ size: XR_POINT_SIZE_M, sizeAttenuation: true, vertexColors: Boolean(node.geometry.getAttribute('color')) })
      node.visible = visible
    }
    const key = `${scan.scanId}:phone-lidar`
    rows.set(key, {
      key,
      scanId: scan.scanId,
      nodes,
      scanName: scan.name || scan.filename,
      record: phoneRecord(count),
      root: glb,
      problem: null,
      noRoom: null,
      failure: null,
      visible,
      state: 'ready',
      points: null,
      bytes: 0,
      hiddenAt: 0,
      count,
      skipped: 0,
    })
    render()
    host.listed?.()
  }

  return {
    addScan,
    addPhonePoints,
    setVisible,
    toggleType,
    readButtons(sources) {
      for (const type of layerButtonPresses(sources, held)) {
        // The controller that pressed buzzes: the press is felt even when its layers take a while to load.
        for (const source of sources) {
          if (source?.gamepad?.buttons[XR_LAYER_BUTTONS[type]]?.pressed === true) pulseController(source)
        }
        toggleType(type)
      }
    },
    rows: () => [...rows.values()].map(view),
    idle: () => queue,
  }
}
