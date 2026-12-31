/**
 * Scan layers, in the editor's Show (viewer.html, #scan-layers-section): the selected scan's LiDAR points and
 * Gaussian splat as the server lists them (./scan-layers.ts), each a row to switch on and off.
 *
 *  - A layer kept in its own file loads the first time its row is switched on, and hangs under its scan's root, which
 *    places the scan's frame in the Place: the contract's layers are in that frame and in metres. The file is read only
 *    up to this device's byte limit (readBodyWithin, ./scan-layers.ts), as the headset reads its layer files.
 *  - A splat's switch is refused only when no SH degree would fit this device (splatRecordProblem). Its file's own count
 *    and degree are checked once read; a layer refused then is switched off with the reason, and stays off.
 *  - A layer node inside the scan's own GLB (a layered GLB opened as a scan) is the same layer, already loaded. It is
 *    filed here, not under the point cloud (G4). Its LiDAR points start shown, as they were when they counted as the
 *    scan's points, unless the page keeps raw LiDAR off (the editor's Show); its splat's fallback points stay hidden, and switching the row on puts a SplatMesh in their place
 *    (./khr-splat.ts).
 *  - The LiDAR controls (point size; colour by RGB or by confidence) set every LiDAR layer in the Place.
 *  - "Download layered GLB" is the server's bundle: the scan with every layer in one file.
 *
 * Every name and message goes in as text, never as markup.
 */
import * as THREE from 'three'
import type { LoadedSplat, SplatSource } from './splat-viewer.ts'
import {
  LINEAR_SPLAT_NOTE,
  applySplatTransform,
  khrSplatPly,
  khrSplatShDegreeOf,
  replaceWithSplat,
  splatTransformFrom,
  type KhrSplatPly,
} from './khr-splat.ts'
import {
  LIDAR_POINT_SIZE,
  RefusedHere,
  SCAN_LAYER_LABELS,
  clampPointSize,
  confidenceColors,
  layerPlacementProblem,
  layerPointsIn,
  layerTransformFrom,
  readBodyWithin,
  readScanLayerList,
  scanBundleDownloadName,
  scanBundlePath,
  scanLayerFilePath,
  scanLayerMeta,
  scanLayerOf,
  scanLayersPath,
  splatBudgetProblem,
  splatRecordProblem,
  type LidarColorMode,
  type ScanLayerList,
  type ScanLayerRecord,
  type ScanLayerType,
} from './scan-layers.ts'
import { detectSplatDeviceClass, type SplatDeviceClass } from './splat-budget.ts'
import { baseMaterial } from './compare-style.ts'
import { pointsLayerOf } from './layer-rows.ts'

/** The selected scan, as far as its layers need. */
export interface ScanLayersScan {
  scanId: string
  /** The scan's GLB, `<base>.glb`. */
  filename: string
  name: string
}

export interface ScanLayersHost {
  selectedScan(): ScanLayersScan | null
  /** The scan's root in the scene, made when its GLB never loaded; null when there is no scene. */
  scanRoot(scanId: string): THREE.Object3D | null
  /** Bumped by every Place switch: work that resolves after it changed belongs to the Place that was left. */
  generation(): number
  fetchServer(path: string): Promise<Response>
  /** Reads a GLB's bytes into its scene, with the editor's GLTFLoader, the one that notes a splat's data (./khr-splat.ts). */
  parseGlb(bytes: ArrayBuffer): Promise<THREE.Object3D>
  loadSplat(source: SplatSource): Promise<LoadedSplat>
  disposeSplat(loaded: LoadedSplat): void
  /** Readies the scene's Spark compositor before a splat goes in. */
  attachSpark(): void
  /** Frees a loaded GLB scene nothing is drawn from any more. */
  disposeScene(root: THREE.Object3D): void
  /** The href of a link to a server path that a person follows. */
  downloadHref(path: string): string
  /**
   * True once the gated scan routes have refused this page: a link's visitor with no session, whose layers load through
   * the Place. The layered GLB comes only from those routes, so it isn't offered then.
   */
  scansRefused(): boolean
  /** What is drawn changed: every visibility switch is applied again. */
  changed(): void
}

export interface ScanLayersPanel {
  /** Draws the section for the selected scan, asking for its layer list the first time. */
  render(): void
  /** A scan's GLB root was attached or replaced: the layers drawn from files move to it, the ones in the GLB are read from it. `lidarStartsOn` is
   *  whether LiDAR points in the GLB are drawn until somebody switches them. */
  adoptRoot(scanId: string, root: THREE.Object3D, lidarStartsOn?: boolean): void
  /** Puts each layer's visibility back (a view-mode switch shows every point). `pointsAllowed` is the view mode's say on points. */
  applyVisibility(pointsAllowed: boolean): void
  /** The splat one of the scan's rows draws now, or null. The scan's trained splat is not drawn with it (./viewer.ts). */
  drawnSplat(scanId: string): THREE.Object3D | null
  /** Switches the scan's splat rows off, for a person who asks for its trained splat instead. */
  hideSplats(scanId: string): void
  /** A job finished for the scan: its layer list may have changed, and is asked for again. */
  invalidate(scanId: string): void
  /** Read an available layer for a temporary solo view without changing its switch. */
  preview(scanId: string, type: ScanLayerType): (() => Promise<THREE.Object3D | null>) | null
  /** The Place was left: everything is freed. */
  reset(): void
}

type ListState =
  | { state: 'loading' }
  | { state: 'ready'; list: ScanLayerList }
  | { state: 'none' }
  | { state: 'failed'; message: string }

interface Layer {
  key: string
  type: ScanLayerType
  record: ScanLayerRecord | null
  /** 'file': the record's own file. 'glb': a node in the scan's GLB. */
  origin: 'file' | 'glb'
  visible: boolean
  state: 'idle' | 'loading' | 'ready' | 'failed'
  message: string | null
  /** Why this device does not draw it, found once its file or node was read: its switch stays off. */
  refused: string | null
  /** What is drawn under the scan's root: the LiDAR points, or the splat's mesh. */
  object: THREE.Object3D | null
  /** A layer in the scan's GLB: the points GLTFLoader made of its node. */
  node: THREE.Points | null
  splat: LoadedSplat | null
  /** A LiDAR layer's two colourings: its COLOR_0 and its confidence colours. */
  colours: { rgb: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null; confidence: THREE.BufferAttribute | null } | null
  count: number | null
  /** A drawn splat's colour space: a linear one is drawn approximately, and its row says so. */
  colorSpace: KhrSplatPly['colorSpace'] | null
}

interface ScanState {
  list: ListState | null
  layers: Map<string, Layer>
  /** The scan's GLB carries the LiDAR points the phone recorded ({@link superseded}). */
  phonePoints: boolean
}

const IDLE_STATUS = 'Select a scan to see its LiDAR and splat layers.'

/** What the section says of a scan whose phone recorded its own LiDAR points: where their switch is. */
export const PHONE_POINTS_NOTE = 'The LiDAR points the phone recorded are LiDAR points (iPhone) in Show, under More layers.'

/** Whether a scan's GLB carries the LiDAR points the phone recorded: the Depth layer's nodes (./layer-rows.ts). */
function hasPhonePoints(root: THREE.Object3D): boolean {
  let found = false
  root.traverse((obj) => {
    if (obj instanceof THREE.Points && pointsLayerOf(obj.userData) === 'depth') found = true
  })
  return found
}

/**
 * A scan shows one set of LiDAR points: the phone's own when its GLB carries them (the Depth row), else the server's.
 * The server still makes its file for every scan; for a scan with the phone's points it is neither listed nor drawn.
 */
function superseded(state: ScanState, layer: Layer): boolean {
  return state.phonePoints && layer.type === 'lidar-points'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function newLayer(key: string, type: ScanLayerType, record: ScanLayerRecord | null, origin: Layer['origin'], visible: boolean): Layer {
  return { key, type, record, origin, visible, state: 'idle', message: null, refused: null, object: null, node: null, splat: null, colours: null, count: null, colorSpace: null }
}

/**
 * Whether a listed record is the layer already drawn, by the contract's test: id, createdAt and updatedAt. A layer the
 * server placed again (a splat-align that finishes after splat-finish) keeps its id and createdAt, gets a new updatedAt,
 * and only its file's node says where it now goes, so it is read again. Which file and node, how many and in what frame
 * are compared too: a change to any of them changes what is drawn.
 */
function sameRecord(a: ScanLayerRecord | null, b: ScanLayerRecord): boolean {
  return !!a && a.id === b.id && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt
    && a.type === b.type && a.file === b.file && a.node === b.node && a.count === b.count && a.frame === b.frame && a.units === b.units
}

function positionCount(points: THREE.Points): number | null {
  const position = points.geometry.attributes['position'] as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
  return position ? position.count : null
}

/**
 * The PLY Spark reads for a splat layer's points, once they pass this device's limits at their own count and SH degree:
 * else {@link RefusedHere}, whose reason names the degree. A record does not say its degree, so this is where a layer
 * that fits at a lower degree than its own is refused. Nothing here holds the points once it returns, so a layer file's
 * arrays can go before Spark makes its own copy.
 */
function splatPlyOf(points: THREE.Points, deviceClass: SplatDeviceClass): KhrSplatPly {
  const over = splatBudgetProblem(positionCount(points), deviceClass, khrSplatShDegreeOf(points))
  if (over) throw new RefusedHere(over)
  return khrSplatPly(points)
}

/** The file's splat for `record`, read for Spark: its PLY and the transform its node places it with (./khr-splat.ts). */
function splatLayerFrom(file: THREE.Object3D, record: ScanLayerRecord, deviceClass: SplatDeviceClass): KhrSplatPly & { matrix: THREE.Matrix4 } {
  const points = layerPointsIn(file, record)
  if (!points) throw new Error(`Its file has no ${record.node ?? record.type} node.`)
  // A mirrored or flattened node is refused before anything is converted.
  const matrix = splatTransformFrom(points, file)
  return { ...splatPlyOf(points, deviceClass), matrix }
}

export function createScanLayersPanel(host: ScanLayersHost): ScanLayersPanel {
  const scans = new Map<string, ScanState>()
  let pointSize: number = LIDAR_POINT_SIZE.initial
  let colorMode: LidarColorMode = 'rgb'
  const deviceClass = detectSplatDeviceClass()

  const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null

  function stateOf(scanId: string): ScanState {
    let state = scans.get(scanId)
    if (!state) {
      state = { list: null, layers: new Map(), phonePoints: false }
      scans.set(scanId, state)
    }
    return state
  }

  function current(scanId: string, layer: Layer): boolean {
    return scans.get(scanId)?.layers.get(layer.key) === layer
  }

  /**
   * Why a listed layer is not loaded at all: not in the scan's frame or metres, or a splat this device cannot draw at any
   * SH degree (splatRecordProblem). One that may fit is read, and its file decides (splatPlyOf).
   */
  function recordProblem(layer: Layer): string | null {
    if (!layer.record) return null
    return layerPlacementProblem(layer.record)
      ?? (layer.type === 'gaussian-splat' ? splatRecordProblem(layer.record.count, deviceClass) : null)
  }

  // ─── The LiDAR look ────────────────────────────────────────────────────────

  function styleLidar(points: THREE.Points, layer: Layer): void {
    if (!layer.colours) {
      const attributes = points.geometry.attributes as Record<string, THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined>
      const confidence = attributes['_confidence']
      layer.colours = {
        rgb: attributes['color'] ?? null,
        confidence: confidence ? new THREE.BufferAttribute(confidenceColors(confidence), 3) : null,
      }
    }
    // The scan-compare tools tint a scan by giving each node a copy of its material (./compare-style.ts), and keep a copy
    // as it is while its style holds. The look is set on the material the copy was made from; the copy is dropped, and
    // made again from that one when the switches are applied (host.changed()).
    const current = points.material as THREE.Material
    const base = baseMaterial(current)
    if (base !== current) {
      current.dispose()
      points.material = base
    }
    if (!(base instanceof THREE.PointsMaterial) || base.userData['scanLayerMaterial'] !== true) {
      // GLTFLoader's points are one pixel across; the layer's own material takes the size control. GLTFLoader's is not
      // freed: it hands one material to every primitive of a file that names the same one.
      const own = new THREE.PointsMaterial({ sizeAttenuation: true })
      own.userData['scanLayerMaterial'] = true
      points.material = own
    }
    const material = points.material as THREE.PointsMaterial
    const colours = colorMode === 'confidence' ? layer.colours.confidence : layer.colours.rgb
    if (colours) points.geometry.setAttribute('color', colours)
    else points.geometry.deleteAttribute('color')
    // No colours to draw by: white for points without COLOR_0, grey for points without confidence values.
    const tone = colours || colorMode === 'rgb' ? 1 : 0.5
    material.color.setRGB(tone, tone, tone, THREE.SRGBColorSpace)
    if (material.vertexColors !== (colours !== null)) {
      material.vertexColors = colours !== null
      material.needsUpdate = true
    }
    material.size = pointSize
  }

  function restyleLidar(): void {
    for (const state of scans.values()) {
      for (const layer of state.layers.values()) {
        if (layer.type === 'lidar-points' && layer.object instanceof THREE.Points) styleLidar(layer.object, layer)
      }
    }
    // A scan being compared gets its tinted copies back.
    host.changed()
  }

  // ─── Loading ───────────────────────────────────────────────────────────────

  function fail(scanId: string, layer: Layer, message: string): void {
    if (!current(scanId, layer)) return
    layer.state = 'failed'
    layer.message = message
  }

  /** Refused once its file or node was read ({@link RefusedHere}): off, with the reason, and not asked for again. */
  function refuse(scanId: string, layer: Layer, message: string): void {
    if (!current(scanId, layer)) return
    layer.refused = message
    layer.visible = false
    layer.state = 'idle'
    layer.message = null
  }

  /** A failed load, or a refusal, said on the layer's row. */
  function failOrRefuse(scanId: string, layer: Layer, error: unknown): void {
    if (error instanceof RefusedHere) refuse(scanId, layer, error.message)
    else fail(scanId, layer, errorText(error))
  }

  async function loadFileLayer(scanId: string, layer: Layer): Promise<void> {
    const record = layer.record!
    const gen = host.generation()
    const problem = recordProblem(layer)
    const path = scanLayerFilePath(record)
    if (problem || !path) {
      fail(scanId, layer, problem ?? 'Its record names no file on this server.')
      render()
      return
    }
    layer.state = 'loading'
    layer.message = null
    render()
    let file: THREE.Object3D | null = null
    try {
      const response = await host.fetchServer(path)
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined)
        throw new Error(`the server answered ${response.status}`)
      }
      // Read only up to this device's byte limit: a body over it is cancelled, not downloaded, and the layer refused.
      const bytes = await readBodyWithin(response, deviceClass)
      if (gen !== host.generation() || !current(scanId, layer)) return
      file = await host.parseGlb(bytes)
      if (gen !== host.generation() || !current(scanId, layer)) {
        host.disposeScene(file)
        return
      }
      if (layer.type === 'lidar-points') {
        const points = layerPointsIn(file, record)
        if (!points) throw new Error(`Its file has no ${record.node ?? record.type} node.`)
        const matrix = layerTransformFrom(points, file)
        points.removeFromParent()
        matrix.decompose(points.position, points.quaternion, points.scale)
        points.name = `${SCAN_LAYER_LABELS[layer.type]} (${record.id})`
        styleLidar(points, layer)
        const root = host.scanRoot(scanId)
        if (!root) throw new Error('The scan is not in the scene.')
        root.add(points)
        layer.object = points
        layer.count = positionCount(points)
        host.disposeScene(file)
        file = null
      } else {
        // The record may not say how many there are, nor its SH degree: the file does, and they are checked against this
        // device's limits before anything is read from it. Only the PLY and what the row needs are kept from here on.
        const splat = splatLayerFrom(file, record, deviceClass)
        host.disposeScene(file)
        file = null
        const loaded = await host.loadSplat({ kind: 'file', fileBytes: splat.bytes, fileName: `${record.file ?? record.id}.ply` })
        const root = gen === host.generation() && current(scanId, layer) ? host.scanRoot(scanId) : null
        if (!root) {
          host.disposeSplat(loaded)
          return
        }
        applySplatTransform(loaded.mesh, splat.matrix)
        // Spark's ray test runs over every splat; the editor's picks discard splat hits anyway (as for the trained splat).
        loaded.mesh.raycastable = false
        loaded.label = SCAN_LAYER_LABELS[layer.type]
        host.attachSpark()
        root.add(loaded.mesh)
        layer.splat = loaded
        layer.object = loaded.mesh
        layer.count = splat.count
        layer.colorSpace = splat.colorSpace
      }
      layer.state = 'ready'
    } catch (error) {
      if (file) host.disposeScene(file)
      if (gen !== host.generation()) return
      failOrRefuse(scanId, layer, error)
    }
    host.changed()
    render()
  }

  async function drawEmbeddedSplat(scanId: string, layer: Layer): Promise<void> {
    const points = layer.node
    if (!points) return
    const gen = host.generation()
    let splat: KhrSplatPly
    try {
      // The splat is drawn with every transform above its node, as a file's is with its node's: a mirror is refused
      // (./khr-splat.ts, splatTransformFrom). Then this device's limits, at the splat's own count and SH degree.
      splatTransformFrom(points)
      splat = splatPlyOf(points, deviceClass)
    } catch (error) {
      failOrRefuse(scanId, layer, error)
      render()
      return
    }
    layer.state = 'loading'
    layer.message = null
    render()
    try {
      const loaded = await host.loadSplat({ kind: 'file', fileBytes: splat.bytes, fileName: `${points.name || 'gaussian-splat'}.ply` })
      // The scan's GLB was replaced, or the Place left, while Spark read it: its points are no longer drawn.
      if (gen !== host.generation() || !current(scanId, layer) || !points.parent) {
        host.disposeSplat(loaded)
        return
      }
      loaded.mesh.raycastable = false
      loaded.label = SCAN_LAYER_LABELS[layer.type]
      host.attachSpark()
      replaceWithSplat(points, loaded.mesh)
      layer.splat = loaded
      layer.object = loaded.mesh
      layer.count = splat.count
      layer.colorSpace = splat.colorSpace
      layer.state = 'ready'
    } catch (error) {
      if (gen !== host.generation()) return
      fail(scanId, layer, errorText(error))
    }
    host.changed()
    render()
  }

  function disposeLayer(layer: Layer): void {
    if (layer.splat) host.disposeSplat(layer.splat)
    else if (layer.origin === 'file' && layer.object instanceof THREE.Points) {
      layer.object.removeFromParent()
      layer.object.geometry.dispose()
      ;(layer.object.material as THREE.Material).dispose()
    }
    layer.splat = null
    layer.object = null
    layer.colorSpace = null
    layer.state = 'idle'
  }

  function setVisible(scanId: string, layer: Layer, visible: boolean): void {
    // Refused once read: its switch cannot be turned on (render), and its file is not asked for again.
    if (visible && layer.refused) {
      render()
      return
    }
    layer.visible = visible
    if (visible && layer.state === 'failed') layer.state = 'idle'
    if (visible && layer.state === 'idle') {
      if (layer.origin === 'file') void loadFileLayer(scanId, layer)
      else if (layer.type === 'gaussian-splat') void drawEmbeddedSplat(scanId, layer)
    }
    host.changed()
    render()
  }

  // ─── The layer list ────────────────────────────────────────────────────────

  function mergeRecords(scanId: string, records: readonly ScanLayerRecord[]): void {
    const state = stateOf(scanId)
    const keys = new Set<string>()
    for (const record of records) {
      const key = `file:${record.id}`
      keys.add(key)
      const existing = state.layers.get(key)
      if (existing && sameRecord(existing.record, record)) {
        existing.record = record
        continue
      }
      // A new record, or one whose file was made again: what was drawn from the old file goes, and a layer that was on
      // screen loads the new one.
      if (existing) disposeLayer(existing)
      const layer = newLayer(key, record.type, record, 'file', existing?.visible ?? false)
      state.layers.set(key, layer)
      if (layer.visible) void loadFileLayer(scanId, layer)
    }
    for (const [key, layer] of state.layers) {
      if (layer.origin !== 'file' || keys.has(key)) continue
      disposeLayer(layer)
      state.layers.delete(key)
    }
  }

  async function fetchList(scan: ScanLayersScan): Promise<void> {
    const state = stateOf(scan.scanId)
    const gen = host.generation()
    state.list = { state: 'loading' }
    let next: ListState
    try {
      const response = await host.fetchServer(scanLayersPath(scan.filename))
      if (gen !== host.generation()) return
      if (response.status === 404) {
        next = { state: 'none' }
      } else if (!response.ok) {
        next = { state: 'failed', message: `the server answered ${response.status}` }
      } else {
        // A server without the route may answer with a page, not JSON: that is no layer list either.
        const body: unknown = await response.json().catch(() => null)
        if (gen !== host.generation()) return
        const list = readScanLayerList(body)
        if (!list) next = { state: 'failed', message: 'the answer is not a layer list' }
        else if (list.scan !== null && list.scan !== scan.filename) next = { state: 'failed', message: `the list is for ${list.scan}` }
        else next = { state: 'ready', list }
      }
    } catch (error) {
      if (gen !== host.generation()) return
      next = { state: 'failed', message: errorText(error) }
    }
    if (scans.get(scan.scanId) !== state) return
    state.list = next
    if (next.state === 'ready') {
      mergeRecords(scan.scanId, next.list.layers)
      // A layer the server no longer lists was freed: what stands in its place is drawn again.
      host.changed()
    }
    render()
  }

  // ─── Drawing the section ───────────────────────────────────────────────────

  function rowMeta(layer: Layer): string {
    if (layer.state === 'failed') return layer.message ?? 'Could not be loaded.'
    if (layer.state === 'loading') return 'Loading…'
    if (layer.refused) return layer.refused
    const problem = recordProblem(layer)
    if (problem) return problem
    const line = scanLayerMeta({
      type: layer.type,
      count: layer.count ?? layer.record?.count ?? null,
      producer: layer.record?.producer ?? null,
      file: layer.record?.file ?? null,
    }, layer.origin === 'glb')
    const noConfidence = layer.type === 'lidar-points' && colorMode === 'confidence' && layer.colours && !layer.colours.confidence
    if (noConfidence) return `${line} · no confidence values`
    return layer.colorSpace === 'lin_rec709_display' ? `${line} · ${LINEAR_SPLAT_NOTE}` : line
  }

  function render(): void {
    const status = element<HTMLElement>('scan-layers-status')
    const list = element<HTMLElement>('scan-layers-list')
    const style = element<HTMLElement>('scan-layers-lidar-style')
    const download = element<HTMLAnchorElement>('scan-layers-download')
    if (!status || !list) return
    list.replaceChildren()
    const scan = host.selectedScan()
    if (!scan) {
      status.textContent = IDLE_STATUS
      if (style) style.hidden = true
      if (download) download.hidden = true
      return
    }
    const state = stateOf(scan.scanId)
    if (!state.list) void fetchList(scan)
    const listState = state.list ?? { state: 'loading' as const }
    const layers = [...state.layers.values()].filter((layer) => !superseded(state, layer))
    const phone = state.phonePoints ? PHONE_POINTS_NOTE : ''

    if (listState.state === 'loading' && layers.length === 0) status.textContent = 'Loading the scan\'s layers…'
    else if (listState.state === 'failed') status.textContent = `Could not read the scan's layers: ${listState.message}.`
    else if (layers.length === 0) status.textContent = phone || 'This scan has no LiDAR or splat layer yet.'
    else {
      const loads = layers.some((layer) => layer.origin === 'file' && layer.state === 'idle') ? 'A layer loads when you switch it on.' : ''
      status.textContent = [phone, loads].filter(Boolean).join(' ')
    }

    for (const layer of layers) {
      const row = document.createElement('label')
      row.className = 'layer-item'
      row.dataset['scanLayer'] = layer.key
      const left = document.createElement('div')
      const name = document.createElement('div')
      name.className = 'layer-name'
      name.textContent = SCAN_LAYER_LABELS[layer.type]
      const meta = document.createElement('div')
      meta.className = 'ed-say'
      meta.textContent = rowMeta(layer)
      left.append(name, meta)
      const toggle = document.createElement('input')
      toggle.type = 'checkbox'
      toggle.className = 'layer-toggle'
      toggle.checked = layer.visible
      toggle.disabled = recordProblem(layer) !== null || layer.refused !== null
      toggle.setAttribute('aria-label', `Show ${SCAN_LAYER_LABELS[layer.type]}`)
      toggle.addEventListener('change', () => setVisible(scan.scanId, layer, toggle.checked))
      row.append(left, toggle)
      list.appendChild(row)
    }

    if (style) style.hidden = !layers.some((layer) => layer.type === 'lidar-points')
    if (download) {
      const bundled = listState.state === 'ready' && listState.list.layers.length > 0 && !host.scansRefused()
      download.hidden = !bundled
      if (bundled) {
        download.href = host.downloadHref(scanBundlePath(scan.filename))
        download.setAttribute('download', scanBundleDownloadName(scan.filename))
      }
    }
  }

  // ─── Controls ──────────────────────────────────────────────────────────────

  const sizeInput = element<HTMLInputElement>('scan-layers-point-size')
  const sizeOutput = element<HTMLElement>('scan-layers-point-size-value')
  const showSize = () => {
    if (sizeOutput) sizeOutput.textContent = `${Math.round(pointSize * 1000)} mm`
  }
  if (sizeInput) {
    sizeInput.min = String(LIDAR_POINT_SIZE.min)
    sizeInput.max = String(LIDAR_POINT_SIZE.max)
    sizeInput.step = String(LIDAR_POINT_SIZE.step)
    sizeInput.value = String(pointSize)
    sizeInput.addEventListener('input', () => {
      pointSize = clampPointSize(Number(sizeInput.value))
      showSize()
      restyleLidar()
    })
  }
  showSize()
  element<HTMLSelectElement>('scan-layers-color')?.addEventListener('change', (event) => {
    colorMode = (event.target as HTMLSelectElement).value === 'confidence' ? 'confidence' : 'rgb'
    restyleLidar()
    render()
  })

  return {
    render,

    preview(scanId, type) {
      const state = scans.get(scanId)
      if (!state) return null
      const layer = [...state.layers.values()].find(item => item.type === type && !superseded(state, item)
        && !recordProblem(item) && !item.refused)
      if (!layer) return null
      return async () => {
        if (!current(scanId, layer) || layer.state === 'loading') return null
        if (!layer.object) {
          if (layer.origin === 'file') await loadFileLayer(scanId, layer)
          else if (type === 'gaussian-splat') await drawEmbeddedSplat(scanId, layer)
        }
        return current(scanId, layer) && layer.state === 'ready' ? layer.object : null
      }
    },

    adoptRoot(scanId, root, lidarStartsOn = true) {
      const state = stateOf(scanId)
      state.phonePoints = hasPhonePoints(root)
      for (const layer of state.layers.values()) {
        if (layer.origin === 'file' && layer.object && layer.object.parent !== root) root.add(layer.object)
      }
      // The layers in the scan's GLB, read again from this root: the nodes of the one it replaces left with it.
      const found = new Map<string, { points: THREE.Points; type: ScanLayerType; record: ScanLayerRecord | null }>()
      root.traverse((obj) => {
        const filed = scanLayerOf(obj, root)
        if (!filed) return
        const nodeName = (obj.userData as { name?: unknown }).name
        const key = `glb:${filed.record?.id ?? (typeof nodeName === 'string' ? nodeName : obj.name || obj.uuid)}`
        if (!found.has(key)) found.set(key, { points: obj as THREE.Points, ...filed })
      })
      const switches = new Map<string, boolean>()
      for (const [key, layer] of state.layers) {
        if (layer.origin !== 'glb') continue
        if (found.get(key)?.points === layer.node) continue
        switches.set(key, layer.visible)
        disposeLayer(layer)
        state.layers.delete(key)
      }
      for (const [key, next] of found) {
        if (state.layers.has(key)) continue
        // A LiDAR node starts as the page says; a splat starts hidden, its fallback points never drawn.
        const layer = newLayer(key, next.type, next.record, 'glb', switches.get(key) ?? (next.type === 'lidar-points' && lidarStartsOn))
        layer.node = next.points
        layer.count = positionCount(next.points)
        if (next.type === 'lidar-points') {
          styleLidar(next.points, layer)
          layer.object = next.points
          layer.state = 'ready'
        } else {
          next.points.visible = false
        }
        state.layers.set(key, layer)
        if (layer.type === 'gaussian-splat' && layer.visible) void drawEmbeddedSplat(scanId, layer)
      }
      // The server's LiDAR layers go, when this GLB has the phone's: off the screen, and what a file of theirs held freed.
      for (const layer of state.layers.values()) {
        if (!superseded(state, layer)) continue
        layer.visible = false
        if (layer.origin === 'file') disposeLayer(layer)
        else if (layer.node) layer.node.visible = false
      }
      if (host.selectedScan()?.scanId === scanId) render()
    },

    applyVisibility(pointsAllowed) {
      for (const state of scans.values()) {
        for (const layer of state.layers.values()) {
          if (layer.object) layer.object.visible = layer.visible && !superseded(state, layer) && (layer.type !== 'lidar-points' || pointsAllowed)
          // A splat's fallback points are never drawn: the splat is, once its row is on.
          if (layer.type === 'gaussian-splat' && layer.node && layer.node !== layer.object) layer.node.visible = false
        }
      }
    },

    drawnSplat(scanId) {
      for (const layer of scans.get(scanId)?.layers.values() ?? []) {
        if (layer.type === 'gaussian-splat' && layer.visible && layer.state === 'ready') return layer.object
      }
      return null
    },

    hideSplats(scanId) {
      for (const layer of scans.get(scanId)?.layers.values() ?? []) {
        if (layer.type === 'gaussian-splat' && layer.visible) setVisible(scanId, layer, false)
      }
    },

    invalidate(scanId) {
      const state = scans.get(scanId)
      if (!state) return
      state.list = null
      if (host.selectedScan()?.scanId === scanId) render()
    },

    reset() {
      for (const state of scans.values()) {
        for (const layer of state.layers.values()) disposeLayer(layer)
      }
      scans.clear()
      render()
    },
  }
}
