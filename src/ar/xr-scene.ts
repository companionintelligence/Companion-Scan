/**
 * The room as a WebXR runtime knows it: `plane-detection` and `mesh-detection`, which Quest Browser fills from the
 * headset's Space Setup (walls, floor, ceiling, doors, windows as planes; tables, couches, beds and the room mesh as
 * meshes). One SceneCapability (src/ar/provider.ts) behind ARProvider.sceneGraph, patterned on ./anchors.ts: no DOM,
 * built only when the browser granted one of the two features, handed every XR frame by src/ar/webxr.ts, and silent
 * when anything here fails, because it runs inside the render loop of an optional feature.
 *
 * What it does with a frame (only inside the frame: `detectedPlanes` and `detectedMeshes` throw InvalidStateError
 * outside one), at most every SCENE_READ_EVERY_MS:
 *  - gives each XRPlane and XRMesh a stable id by a WeakMap on the object, for as long as the browser hands back the same
 *    object;
 *  - reads its pose with `frame.getPose(planeSpace | meshSpace, refSpace)`, in the scan frame (the provider's
 *    `local-floor` space, the frame of getPose() and of every detection);
 *  - copies the polygon (plane-local x, z) or the vertices and indices only when `lastChangedTime` changes;
 *  - folds `semanticLabel` onto the editor's tags (normalizeSceneLabel), keeping the raw string;
 *  - keeps temporarily missing geometry within one tracking epoch, except for replaced structural planes.
 *    After room setup only the next populated frame's records survive. A frame shift requires fresh poses.
 * A labelled mesh that is neither the room mesh nor structure (a Space Setup table, couch, bed, screen...) is also a
 * SceneVolume: the upright box around its local bounds, with the mesh's id, so a detection adopted onto either names
 * the same scene object.
 *
 * Mesh geometry is kept up to MAX_KEPT_MESH_VERTICES in all (the GLB export's cap); a mesh past it keeps its bounds and
 * counts and gives no geometry. `samplePoints()` spreads points over the planes and meshes for the point cloud, which
 * the provider uses when the session has no `hit-test` to fill it.
 *
 * Room setup. `startRoomSetup()` calls `session.initiateRoomCapture()`, which the spec allows once per session. It is
 * called only from a person's press (the headset panel's Set up room) and never on its own: IWSDK reports that it can
 * wipe anchors, and it takes the person out of the scan.
 *
 * Never the names the anchor guard reserves (tests/unit/node/wp-17a-anchor-guard.test.ts): a plane's space is read for
 * where the plane is, which is the point of this file, and an anchor's is read only in ./anchors.ts.
 *
 * NOT RUN ON A HEADSET. What Quest Browser reports (the label strings and their casing, whether a mesh is given at all,
 * whether `lastChangedTime` moves, whether a polygon is closed) is what docs/testing/DEVICE_TESTING.md asks a run to
 * write down. tests/unit/node/xr_scene.test.ts drives this file with stand-in XR objects in the shape of the specs.
 */
import type { SceneCapability, SceneMeshGeometry } from './provider.ts'
import type { SceneGraphSummary, SceneMesh, ScenePlane, ScenePose, SceneVolume, Vec3 } from '../world/types.ts'
import { isStructuralTag, normalizeSceneLabel } from '../shared/scene-labels.ts'
import { MESH_DETECTION_FEATURE, PLANE_DETECTION_FEATURE } from './xr-session-features.ts'
import {
  boundsOf,
  cleanPolygon,
  isUsablePose,
  orientationOfNormal,
  planeNormal,
  planeOutline,
  poseApply,
  poseChange,
  polygonArea,
  samplePolygon,
  unitQuat,
  uprightBoxAround,
  type PlaneOrientation,
} from './scene-geometry.ts'

/** How often a frame is read, ms. Space Setup changes rarely; ten reads a second keep a growing plane current. */
export const SCENE_READ_EVERY_MS = 100

/** The most mesh vertices kept, in all: the cap the GLB export puts on scene meshes (DESIGN wire conventions). */
export const MAX_KEPT_MESH_VERTICES = 200_000

/** The most vertices one plane polygon keeps (an even decimation past it). */
export const MAX_POLYGON_VERTICES = 256

/** A pose change smaller than this is jitter, not news: 1 cm and 1°. Adopted, not measured. */
const MOVED_M = 0.01
const TURNED_DEG = 1

/** Listeners hear of changes at most this often, ms, so a growing plane does not run them at the read rate. */
const NOTIFY_EVERY_MS = 250

/** How long a refusal of initiateRoomCapture() has to arrive before the call counts as started, ms. */
export const ROOM_SETUP_REFUSAL_WINDOW_MS = 1_500

/** Spacing of the points spread over a plane for the point cloud, metres, and the most per plane and per mesh. */
const SAMPLE_SPACING_M = 0.2
const SAMPLES_PER_PLANE = 150
const SAMPLES_PER_MESH = 300

interface PlaneRecord {
  id: string
  semanticLabel: string | null
  rawSemanticLabel: string | null
  /** The browser's, or read from the pose's normal when it gives none. */
  orientation: PlaneOrientation | null
  givenOrientation: PlaneOrientation | null
  pose: ScenePose | null
  polygon: Array<[number, number]>
  areaM2: number
  /** The runtime's `lastChangedTime` when the polygon was copied; null before the first copy. */
  lastChangedTime: number | null
  /** The polygon array the copy was made from, for a runtime that reports no `lastChangedTime`. */
  copiedFrom: unknown
  epoch: number
  /** Listed in the last frame read. */
  present: boolean
  /** Its points have gone to the point cloud since it last changed. */
  sampled: boolean
}

interface MeshRecord {
  id: string
  semanticLabel: string | null
  rawSemanticLabel: string | null
  pose: ScenePose | null
  /** Vertices and indices in the mesh's own frame, or null past the vertex budget. */
  vertices: Float32Array | null
  indices: Uint32Array | null
  boundsLocal: { min: Vec3; max: Vec3 } | null
  vertexCount: number
  triangleCount: number
  /** As PlaneRecord's: when, and from which vertex array, the geometry was copied. */
  lastChangedTime: number | null
  copiedFrom: unknown
  epoch: number
  present: boolean
  sampled: boolean
  /** The geometry in the scan frame for the pose it was made with, made when asked for. */
  scanGeometry: { pose: ScenePose; geometry: SceneMeshGeometry } | null
}

export interface WebXRSceneOptions {
  /** Prefix of the ids this scene gives, so two sessions in one scan never share one. Defaults to a random one. */
  idPrefix?: string
  /** Defaults to SCENE_READ_EVERY_MS. */
  readEveryMs?: number
  /** Defaults to MAX_KEPT_MESH_VERTICES. */
  maxKeptVertices?: number
  /** Defaults to ROOM_SETUP_REFUSAL_WINDOW_MS. */
  roomSetupRefusalWindowMs?: number
  /** Defaults to NOTIFY_EVERY_MS. */
  notifyEveryMs?: number
  /** The reference space the frames are read in ('local-floor', or 'local' where the runtime has no floor). */
  referenceSpace?: () => string | undefined
  log?: (...args: unknown[]) => void
}

/** A set-like the runtime hands over (XRPlaneSet, XRMeshSet): iterable, nothing else is relied on. */
type Detected<T> = Iterable<T> & { readonly size?: number }

function randomPrefix(): string {
  try {
    const uuid = globalThis.crypto?.randomUUID?.()
    if (uuid) return uuid.slice(0, 4)
  } catch {
    // An insecure context has no randomUUID.
  }
  return Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0')
}

/** `frame[name]`, or undefined where the runtime has none, or throws (a frame that is not active). */
function detected<T>(frame: XRFrame, name: 'detectedPlanes' | 'detectedMeshes'): Detected<T> | undefined {
  try {
    const value = (frame as unknown as Record<string, unknown>)[name]
    return value && typeof (value as Iterable<T>)[Symbol.iterator] === 'function' ? (value as Detected<T>) : undefined
  } catch {
    return undefined
  }
}

function poseIn(frame: XRFrame, space: XRSpace | undefined, refSpace: XRSpace): ScenePose | null {
  if (!space) return null
  const pose = frame.getPose(space, refSpace)
  if (!pose) return null
  const { position: p, orientation: q } = pose.transform
  const scenePose = { position: { x: p.x, y: p.y, z: p.z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } }
  return isUsablePose(scenePose) ? { position: scenePose.position, rotation: unitQuat(scenePose.rotation) } : null
}

function labelOf(raw: unknown): { tag: string | null; raw: string | null } {
  return normalizeSceneLabel(typeof raw === 'string' ? raw : null)
}

function orientationOf(value: unknown): PlaneOrientation | null {
  return value === 'horizontal' || value === 'vertical' ? value : null
}

/**
 * Whether a record's geometry must be copied again: never copied yet, or the runtime's `lastChangedTime` moved. A
 * runtime that reports no `lastChangedTime` is read by whether it handed over another array.
 */
function geometryChanged(record: { lastChangedTime: number | null; copiedFrom: unknown }, changedAt: number | null, source: unknown): boolean {
  if (record.lastChangedTime === null) return true
  return changedAt !== null ? changedAt !== record.lastChangedTime : source !== record.copiedFrom
}

/** A pose that moved past the jitter bounds. */
function movedEnough(from: ScenePose, to: ScenePose): boolean {
  const { moveM, turnDeg } = poseChange(from, to)
  return moveM > MOVED_M || turnDeg > TURNED_DEG
}

// Runtimes can reissue a surface under a new XRPlane identity. Compare its entire boundary in scan space,
// allowing a different first vertex and winding. Equal-size patches elsewhere are separate observations.
type Boundary = ReturnType<typeof planeOutline>
function sameBoundary(left: Boundary, right: Boundary): boolean {
  const n = left.length
  if (n < 3 || right.length !== n) return false
  const near = (i: number, j: number) => {
    const [x, y, z] = left[i]!
    const [u, v, w] = right[j]!
    return Math.hypot(x - u, y - v, z - w) <= MOVED_M
  }
  return right.some((_, start) => near(0, start) && (
    left.every((_, i) => near(i, (start + i) % n)) || left.every((_, i) => near(i, (start - i + n) % n))
  ))
}

export class WebXRScene implements SceneCapability {
  private readonly session: XRSession
  private readonly prefix: string
  private readonly readEveryMs: number
  private readonly maxKeptVertices: number
  private readonly refusalWindowMs: number
  private readonly notifyEveryMs: number
  private readonly referenceSpace: () => string | undefined
  private readonly log: (...args: unknown[]) => void
  private readonly planeIds = new WeakMap<object, PlaneRecord>()
  private readonly meshIds = new WeakMap<object, MeshRecord>()
  private readonly planes = new Map<string, PlaneRecord>()
  private distinctPlanes: PlaneRecord[] = []
  private readonly meshes = new Map<string, MeshRecord>()
  private readonly listeners = new Set<() => void>()
  private readonly rawLabelsSeen = new Set<string>()
  private readonly warned = new Set<string>()
  private nextPlane = 1
  private nextMesh = 1
  private keptVertices = 0
  private epoch: number | null = null
  private lastReadMs: number | null = null
  private ended = false
  private disposed = false
  /** Frames came, and none had either set: this runtime has neither API, whatever enabledFeatures said. */
  private apiMissing = false
  private roomSetupAsked = false
  private roomSetupStarted = false
  /** A room setup finished: the next populated frame's sets are the room now. */
  private pruneMissing = false
  private notifyTimer: ReturnType<typeof setTimeout> | null = null
  private lastNotifyMs = -Infinity
  /** Points cut from the last record sampled, for the next samplePoints(). */
  private overflow: Vec3[] = []
  private lastCountsKey = ''
  /** The reference space the frames were read in, as last known: it outlives the session, as the records do. */
  private referenceSpaceName: string | undefined

  constructor(session: XRSession, options: WebXRSceneOptions = {}) {
    this.session = session
    this.prefix = options.idPrefix ?? randomPrefix()
    this.readEveryMs = options.readEveryMs ?? SCENE_READ_EVERY_MS
    this.maxKeptVertices = options.maxKeptVertices ?? MAX_KEPT_MESH_VERTICES
    this.refusalWindowMs = options.roomSetupRefusalWindowMs ?? ROOM_SETUP_REFUSAL_WINDOW_MS
    this.notifyEveryMs = options.notifyEveryMs ?? NOTIFY_EVERY_MS
    this.referenceSpace = options.referenceSpace ?? (() => undefined)
    this.log = options.log ?? ((...args: unknown[]) => console.log('[webxr]', ...args))
  }

  /** False once a frame has shown that this runtime has neither API. webxr.ts then reports no capability. */
  get usable(): boolean {
    return !this.apiMissing && !this.disposed
  }

  /**
   * The XR frame callback's turn, after the viewer pose and the anchors. `refSpace` is the scan frame; `epoch` the
   * provider's frame epoch now, which a record that changes is stamped with.
   */
  onFrame(frame: XRFrame, refSpace: XRSpace | null, timeMs: number, epoch: number): void {
    if (this.ended || this.disposed || this.apiMissing) return
    if (epoch !== this.epoch) this.resample(epoch)
    if (!refSpace) return
    if (this.lastReadMs !== null && timeMs - this.lastReadMs < this.readEveryMs) return
    this.lastReadMs = timeMs
    this.referenceSpaceName = this.referenceSpace() ?? this.referenceSpaceName
    const planes = detected<XRPlane>(frame, 'detectedPlanes')
    const meshes = detected<XRMesh>(frame, 'detectedMeshes')
    if (!planes && !meshes) {
      // Planes and meshes may arrive later than the first frames, but a runtime with the API always has the sets.
      if (this.nextPlane === 1 && this.nextMesh === 1) {
        this.apiMissing = true
        this.log('scene: the frames have neither detectedPlanes nor detectedMeshes, so this runtime gives no room structure')
      }
      return
    }
    let changed = false
    const seenPlanes = new Set<PlaneRecord>()
    const seenMeshes = new Set<MeshRecord>()
    if (planes) {
      for (const plane of planes) {
        try {
          const record = this.readPlane(frame, plane, refSpace, epoch)
          if (record.changed) changed = true
          seenPlanes.add(record.record)
        } catch (e) {
          this.warnOnce('plane', 'scene: a plane could not be read:', e)
        }
      }
    }
    if (meshes) {
      for (const mesh of meshes) {
        try {
          const record = this.readMesh(frame, mesh, refSpace, epoch)
          if (record.changed) changed = true
          seenMeshes.add(record.record)
        } catch (e) {
          this.warnOnce('mesh', 'scene: a mesh could not be read:', e)
        }
      }
    }
    for (const record of this.planes.values()) {
      const present = seenPlanes.has(record)
      if (present !== record.present) changed = true
      record.present = present
    }
    for (const record of this.meshes.values()) record.present = seenMeshes.has(record)
    if (this.pruneMissing && (seenPlanes.size > 0 || seenMeshes.size > 0)) {
      this.pruneMissing = false
      if (this.prune()) changed = true
    }
    if (changed) {
      this.refreshPlanes()
      this.logCounts()
      this.scheduleNotify(timeMs)
    }
  }

  // Prefer current observations to missing ones. During a handover both identities can be live:
  // track each until it disappears or moves, but expose the structure only once, even on that frame.
  private refreshPlanes(): void {
    const boundaries = new Map<string, Boundary[]>()
    const duplicates = new Set<PlaneRecord>()
    for (const present of [true, false]) {
      for (const plane of this.planes.values()) {
        if (plane.present !== present) continue
        const label = plane.semanticLabel
        if (plane.pose && label && isStructuralTag(label)) {
          const outline = planeOutline(plane.pose, plane.polygon)
          const prior = boundaries.get(label) ?? []
          if (prior.some(other => sameBoundary(other, outline))) {
            if (present) duplicates.add(plane)
            else this.planes.delete(plane.id)
            continue
          }
          prior.push(outline)
          boundaries.set(label, prior)
        }
      }
    }
    // Preserve discovery order for selections and snapshots.
    this.distinctPlanes = Array.from(this.planes.values()).filter(plane => !duplicates.has(plane))
  }

  private readPlane(frame: XRFrame, plane: XRPlane, refSpace: XRSpace, epoch: number): { record: PlaneRecord; changed: boolean } {
    let record = this.planeIds.get(plane)
    let changed = false
    if (!record || !this.planes.has(record.id)) {
      record = {
        id: `plane-${this.prefix}-${this.nextPlane++}`,
        semanticLabel: null,
        rawSemanticLabel: null,
        orientation: null,
        givenOrientation: null,
        pose: null,
        polygon: [],
        areaM2: 0,
        lastChangedTime: null,
        copiedFrom: null,
        epoch,
        present: true,
        sampled: false,
      }
      this.planeIds.set(plane, record)
      this.planes.set(record.id, record)
      changed = true
    }
    const raw = typeof plane.semanticLabel === 'string' ? plane.semanticLabel : null
    if (raw !== record.rawSemanticLabel) {
      const label = labelOf(raw)
      record.semanticLabel = label.tag
      record.rawSemanticLabel = label.raw
      this.noteRawLabel(label.raw, label.tag)
      changed = true
    }
    const changedAt = typeof plane.lastChangedTime === 'number' ? plane.lastChangedTime : null
    if (geometryChanged(record, changedAt, plane.polygon)) {
      const polygon = cleanPolygon(
        Array.from(plane.polygon ?? [], (p) => [p.x, p.z] as [number, number]),
        MAX_POLYGON_VERTICES,
      )
      record.polygon = polygon
      record.areaM2 = polygonArea(polygon)
      record.lastChangedTime = changedAt ?? -1
      record.copiedFrom = plane.polygon
      record.givenOrientation = orientationOf((plane as { orientation?: unknown }).orientation)
      record.epoch = epoch
      record.sampled = false
      changed = true
    }
    const pose = poseIn(frame, plane.planeSpace, refSpace)
    if (pose && (!record.pose || movedEnough(record.pose, pose))) {
      record.pose = pose
      record.epoch = epoch
      record.sampled = false
      changed = true
    }
    record.orientation = record.givenOrientation ?? (record.pose ? orientationOfNormal(planeNormal(record.pose)) : null)
    return { record, changed }
  }

  private readMesh(frame: XRFrame, mesh: XRMesh, refSpace: XRSpace, epoch: number): { record: MeshRecord; changed: boolean } {
    let record = this.meshIds.get(mesh)
    let changed = false
    if (!record || !this.meshes.has(record.id)) {
      record = {
        id: `mesh-${this.prefix}-${this.nextMesh++}`,
        semanticLabel: null,
        rawSemanticLabel: null,
        pose: null,
        vertices: null,
        indices: null,
        boundsLocal: null,
        vertexCount: 0,
        triangleCount: 0,
        lastChangedTime: null,
        copiedFrom: null,
        epoch,
        present: true,
        sampled: false,
        scanGeometry: null,
      }
      this.meshIds.set(mesh, record)
      this.meshes.set(record.id, record)
      changed = true
    }
    const raw = typeof mesh.semanticLabel === 'string' ? mesh.semanticLabel : null
    if (raw !== record.rawSemanticLabel) {
      const label = labelOf(raw)
      record.semanticLabel = label.tag
      record.rawSemanticLabel = label.raw
      this.noteRawLabel(label.raw, label.tag)
      changed = true
    }
    const changedAt = typeof mesh.lastChangedTime === 'number' ? mesh.lastChangedTime : null
    if (geometryChanged(record, changedAt, mesh.vertices)) {
      this.copyGeometry(record, mesh)
      record.lastChangedTime = changedAt ?? -1
      record.copiedFrom = mesh.vertices
      record.epoch = epoch
      record.sampled = false
      changed = true
    }
    const pose = poseIn(frame, mesh.meshSpace, refSpace)
    if (pose && (!record.pose || movedEnough(record.pose, pose))) {
      record.pose = pose
      record.epoch = epoch
      record.sampled = false
      record.scanGeometry = null
      changed = true
    }
    return { record, changed }
  }

  /** Copies a mesh's vertices and indices if the budget allows, and its bounds and counts whatever it says. */
  private copyGeometry(record: MeshRecord, mesh: XRMesh): void {
    const vertices = mesh.vertices instanceof Float32Array ? mesh.vertices : new Float32Array(0)
    const indices = mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(0)
    const vertexCount = Math.floor(vertices.length / 3)
    // An index past the vertices would read garbage in a raycast or the export; such a mesh keeps its bounds only.
    let indicesValid = indices.length % 3 === 0
    for (let i = 0; indicesValid && i < indices.length; i++) if (indices[i]! >= vertexCount) indicesValid = false
    record.boundsLocal = boundsOf(vertices)
    record.vertexCount = vertexCount
    record.triangleCount = indicesValid ? indices.length / 3 : 0
    record.scanGeometry = null
    const kept = record.vertices ? Math.floor(record.vertices.length / 3) : 0
    const fits = this.keptVertices - kept + vertexCount <= this.maxKeptVertices
    this.keptVertices -= kept
    if (fits && indicesValid && vertexCount > 0) {
      record.vertices = vertices.slice()
      record.indices = indices.slice()
      this.keptVertices += vertexCount
    } else {
      record.vertices = null
      record.indices = null
      if (!fits) this.warnOnce(`budget-${record.id}`, `scene: mesh ${record.id} (${vertexCount} vertices) is past the ${this.maxKeptVertices}-vertex budget, so it keeps its bounds only`)
      else if (!indicesValid) this.warnOnce(`indices-${record.id}`, `scene: mesh ${record.id} has indices past its vertices, so it keeps its bounds only`)
    }
  }

  /** Drops the records the frame did not list. True when any went. */
  private prune(): boolean {
    let dropped = 0
    for (const [id, record] of this.planes) {
      if (!record.present) {
        this.planes.delete(id)
        dropped++
      }
    }
    for (const [id, record] of this.meshes) {
      if (!record.present) {
        if (record.vertices) this.keptVertices -= Math.floor(record.vertices.length / 3)
        this.meshes.delete(id)
        dropped++
      }
    }
    if (dropped > 0) this.log(`scene: room setup replaced ${dropped} record${dropped === 1 ? '' : 's'}`)
    return dropped > 0
  }

  private noteRawLabel(raw: string | null, tag: string | null): void {
    if (raw === null || this.rawLabelsSeen.has(raw)) return
    this.rawLabelsSeen.add(raw)
    // What a real Quest calls things is not recorded anywhere yet; a device run reads it here.
    this.log(`scene label "${raw}" → ${tag ?? 'no tag'}`)
  }

  private logCounts(): void {
    const { planes, meshes, volumes } = this.counts()
    const key = `${planes}/${meshes}/${volumes}`
    if (key === this.lastCountsKey) return
    this.lastCountsKey = key
    this.log(`scene: ${planes} plane${planes === 1 ? '' : 's'}, ${meshes} mesh${meshes === 1 ? '' : 'es'}, ${volumes} volume${volumes === 1 ? '' : 's'}`)
  }

  private warnOnce(key: string, ...args: unknown[]): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    console.warn('[webxr]', ...args)
  }

  private scheduleNotify(nowMs: number): void {
    if (this.notifyTimer !== null || this.disposed) return
    // Out of the XR frame, and no more often than notifyEveryMs: a listener may update the store.
    const wait = Math.max(0, this.notifyEveryMs - (nowMs - this.lastNotifyMs))
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null
      this.lastNotifyMs = nowMs + wait
      for (const listener of [...this.listeners]) {
        try {
          listener()
        } catch (e) {
          console.warn('[webxr] a scene listener failed:', e)
        }
      }
    }, wait)
  }

  // ── SceneCapability ─────────────────────────────────────────────────────────────────────────────

  snapshot(): SceneGraphSummary {
    const planes = this.scenePlanes()
    const volumes = this.sceneVolumes()
    const enabled = this.session.enabledFeatures
    const referenceSpace = this.referenceSpace() ?? this.referenceSpaceName
    return {
      version: 1,
      source: 'webxr',
      ...(referenceSpace ? { referenceSpace } : {}),
      ...(Array.isArray(enabled) ? { enabledFeatures: [...enabled] } : {}),
      floorY: floorYOf(planes),
      ceilingY: ceilingYOf(planes),
      planes,
      meshes: this.sceneMeshes(),
      volumes,
      roomSetup: { offered: typeof this.session.initiateRoomCapture === 'function', started: this.roomSetupStarted },
    }
  }

  meshGeometry(id: string): SceneMeshGeometry | null {
    const record = this.meshes.get(id)
    if (!record || !record.vertices || !record.indices || !record.pose) return null
    if (record.scanGeometry && record.scanGeometry.pose === record.pose) return record.scanGeometry.geometry
    const local = record.vertices
    const positions = new Float32Array(local.length)
    for (let i = 0; i + 2 < local.length; i += 3) {
      const p = poseApply(record.pose, { x: local[i]!, y: local[i + 1]!, z: local[i + 2]! })
      positions[i] = p.x
      positions[i + 1] = p.y
      positions[i + 2] = p.z
    }
    const geometry = { positions, indices: record.indices }
    record.scanGeometry = { pose: record.pose, geometry }
    return geometry
  }

  counts(): { planes: number; meshes: number; volumes: number } {
    let planes = 0
    let meshes = 0
    let volumes = 0
    for (const record of this.distinctPlanes) if (record.pose && record.polygon.length >= 3) planes++
    for (const record of this.meshes.values()) {
      if (!record.pose || !record.boundsLocal) continue
      meshes++
      if (isVolumeTag(record.semanticLabel)) volumes++
    }
    return { planes, meshes, volumes }
  }

  get roomSetupAvailable(): boolean {
    return this.usable && !this.ended && !this.roomSetupAsked && typeof this.session.initiateRoomCapture === 'function'
  }

  /**
   * Asks the browser for its room setup (Quest: Space Setup). Once per session, whatever the answer. True when the
   * request was not refused within ROOM_SETUP_REFUSAL_WINDOW_MS: the browser's promise may only settle once the person
   * has finished, which is when the planes it replaced are dropped.
   */
  async startRoomSetup(): Promise<boolean> {
    if (!this.roomSetupAvailable) return false
    this.roomSetupAsked = true
    let asked: Promise<unknown>
    try {
      asked = Promise.resolve(this.session.initiateRoomCapture!.call(this.session))
    } catch (e) {
      console.warn('[webxr] room setup was refused:', e)
      return false
    }
    let refused = false
    const settled = asked.then(
      () => {
        this.pruneMissing = true
        this.log('scene: room setup finished')
      },
      (e) => {
        refused = true
        console.warn('[webxr] room setup was refused:', e)
      },
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([settled, new Promise<void>((resolve) => { timer = setTimeout(resolve, this.refusalWindowMs) })])
    clearTimeout(timer)
    if (refused) return false
    this.roomSetupStarted = true
    this.log('scene: room setup started')
    return true
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // ── For the provider ────────────────────────────────────────────────────────────────────────────

  /**
   * Up to `max` points over the planes and meshes that changed since their points were last given, for the point cloud
   * of a session with no hit-test. A record's points are given once per change; a frame shift asks for all again.
   */
  samplePoints(max: number): Vec3[] {
    if (max <= 0) return []
    const out = this.overflow.splice(0, max)
    if (out.length >= max) return out
    for (const record of this.distinctPlanes) {
      if (out.length >= max) break
      if (record.sampled || !record.pose || record.polygon.length < 3) continue
      record.sampled = true
      this.take(out, samplePolygon(record.pose, record.polygon, SAMPLE_SPACING_M, SAMPLES_PER_PLANE), max)
    }
    for (const record of this.meshes.values()) {
      if (out.length >= max) break
      if (record.sampled || !record.pose || !record.vertices) continue
      record.sampled = true
      const local = record.vertices
      const count = Math.floor(local.length / 3)
      const step = Math.max(1, Math.ceil(count / SAMPLES_PER_MESH))
      const points: Vec3[] = []
      for (let i = 0; i < count; i += step) points.push(poseApply(record.pose, { x: local[i * 3]!, y: local[i * 3 + 1]!, z: local[i * 3 + 2]! }))
      this.take(out, points, max)
    }
    return out
  }

  private take(out: Vec3[], points: Vec3[], max: number): void {
    const room = max - out.length
    out.push(...points.slice(0, room))
    if (points.length > room) this.overflow.push(...points.slice(room))
  }

  /** Resampling within a frame can reuse poses. A new origin invalidates them before even the next XR frame. */
  resample(epoch = this.epoch): void {
    this.overflow = []
    if (epoch !== this.epoch) {
      this.epoch = epoch
      if (this.planes.size || this.meshes.size) this.scheduleNotify(this.lastReadMs ?? 0)
      this.lastReadMs = null
      this.planes.clear()
      this.distinctPlanes = []
      this.meshes.clear()
      this.keptVertices = 0
      return
    }
    for (const record of this.planes.values()) record.sampled = false
    for (const record of this.meshes.values()) record.sampled = false
  }

  /** The session ended. Nothing more is read and room setup is gone; what was seen stays, for an export after AR. */
  end(): void {
    this.ended = true
  }

  /** The scene is no longer anyone's: listeners and the pending notice go. */
  dispose(): void {
    this.ended = true
    this.disposed = true
    if (this.notifyTimer !== null) clearTimeout(this.notifyTimer)
    this.notifyTimer = null
    this.listeners.clear()
  }

  // ── The records as the contract's types ─────────────────────────────────────────────────────────

  private scenePlanes(): ScenePlane[] {
    const out: ScenePlane[] = []
    for (const record of this.distinctPlanes) {
      if (!record.pose || record.polygon.length < 3) continue
      out.push({
        id: record.id,
        semanticLabel: record.semanticLabel,
        rawSemanticLabel: record.rawSemanticLabel,
        orientation: record.orientation,
        pose: copyPose(record.pose),
        polygon: record.polygon.map(([x, z]) => [x, z]),
        outline: planeOutline(record.pose, record.polygon),
        areaM2: record.areaM2,
        source: 'webxr',
        ...(record.lastChangedTime !== null && record.lastChangedTime >= 0 ? { lastChangedTime: record.lastChangedTime } : {}),
        epoch: record.epoch,
      })
    }
    return out
  }

  private sceneMeshes(): SceneMesh[] {
    const out: SceneMesh[] = []
    for (const record of this.meshes.values()) {
      if (!record.pose || !record.boundsLocal) continue
      out.push({
        id: record.id,
        semanticLabel: record.semanticLabel,
        rawSemanticLabel: record.rawSemanticLabel,
        pose: copyPose(record.pose),
        boundsLocal: { min: { ...record.boundsLocal.min }, max: { ...record.boundsLocal.max } },
        vertexCount: record.vertexCount,
        triangleCount: record.triangleCount,
        source: 'webxr',
        epoch: record.epoch,
      })
    }
    return out
  }

  private sceneVolumes(): SceneVolume[] {
    const out: SceneVolume[] = []
    for (const record of this.meshes.values()) {
      if (!record.pose || !record.boundsLocal || !isVolumeTag(record.semanticLabel)) continue
      const box = uprightBoxAround(record.pose, record.boundsLocal.min, record.boundsLocal.max)
      if (!box) continue
      out.push({
        id: record.id,
        semanticLabel: record.semanticLabel,
        rawSemanticLabel: record.rawSemanticLabel,
        center: box.center,
        rotation: box.rotation,
        size: box.size,
        source: 'webxr',
        epoch: record.epoch,
      })
    }
    return out
  }
}

/** A labelled object that is neither the room mesh (no tag) nor room structure. */
function isVolumeTag(tag: string | null): boolean {
  return tag !== null && !isStructuralTag(tag)
}

function copyPose(pose: ScenePose): ScenePose {
  return { position: { ...pose.position }, rotation: { ...pose.rotation } }
}

/**
 * The floor's height: the largest plane tagged floor; with no tags, the lowest plane that faces up (the rule ARCore's
 * labels use, src/shared/scene-labels.ts). Null when there is neither.
 */
export function floorYOf(planes: readonly ScenePlane[]): number | null {
  const floors = planes.filter((p) => p.semanticLabel === 'floor')
  if (floors.length > 0) return floors.reduce((a, b) => (b.areaM2 > a.areaM2 ? b : a)).pose.position.y
  const up = planes.filter((p) => p.orientation === 'horizontal' && planeNormal(p.pose).y > 0 && p.semanticLabel === null)
  return up.length > 0 ? Math.min(...up.map((p) => p.pose.position.y)) : null
}

/** The ceiling's height: the largest plane tagged ceiling; with no tags, the highest plane that faces down. Null otherwise. */
export function ceilingYOf(planes: readonly ScenePlane[]): number | null {
  const ceilings = planes.filter((p) => p.semanticLabel === 'ceiling')
  if (ceilings.length > 0) return ceilings.reduce((a, b) => (b.areaM2 > a.areaM2 ? b : a)).pose.position.y
  const down = planes.filter((p) => p.orientation === 'horizontal' && planeNormal(p.pose).y < 0 && p.semanticLabel === null)
  return down.length > 0 ? Math.max(...down.map((p) => p.pose.position.y)) : null
}

/**
 * The scene of `session`, or null when the browser says it granted neither `plane-detection` nor `mesh-detection`. A
 * browser that cannot say (no enabledFeatures) gets an instance, which turns itself off at the first frame that shows
 * the API is missing. The session itself was never refused over either: they are only ever asked for as optional.
 */
export function createWebXRScene(session: XRSession, options: WebXRSceneOptions = {}): WebXRScene | null {
  const granted = session.enabledFeatures
  if (Array.isArray(granted) && !granted.includes(PLANE_DETECTION_FEATURE) && !granted.includes(MESH_DETECTION_FEATURE)) return null
  return new WebXRScene(session, options)
}
