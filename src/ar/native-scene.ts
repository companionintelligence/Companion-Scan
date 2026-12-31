/**
 * The planes of the native apps, ARCore's on Android and ARKit's on iOS, as the SceneCapability (src/ar/provider.ts) behind
 * the native provider's `sceneGraph`. The plugin sends them as `planes` events (src/ar/native-bridge.ts NativePlanesEvent;
 * ScanARRenderer.java, ScanARPlugin.swift):
 * each tracked plane that no other plane has taken over, with its centre pose and its polygon, at most once a second
 * on change or tracking recovery. Pure: no Capacitor, so Node tests every branch.
 *
 * ARKit names some surfaces itself (floor, wall, ceiling, table, door, window), and that name is the tag. Without one,
 * and for ARCore, which has a type and no class, the tag is labelForArcorePlane()'s (src/shared/scene-labels.ts): a vertical
 * plane is a wall, a downward one the ceiling, an upward one the floor when it lies within 15 cm of the lowest upward
 * plane, and otherwise a raised surface with no tag. An explicit floor wins over the height heuristic. Each tracking frame has its own height, so the
 * tags are worked out again for every snapshot. The raw label is the runtime's class, else the type name, unchanged.
 *
 * A plane the plugin stops sending (tracking paused, or stopped) stays, as the contract says: the scan keeps what was
 * seen. A plane named in `subsumed` goes: another plane holds its area now. There are no meshes and no room setup: neither
 * plugin sends any. The room Apple's RoomPlan takes as an iPhone scan ends (setRoomPlan) joins the snapshot, and its
 * furniture gives the only volumes (./room-plan-scene.ts).
 *
 * NOT RUN ON A DEVICE. tests/unit/node/native_scene.test.ts drives it with events in the plugin's shape.
 */
import type { SceneCapability, SceneMeshGeometry } from './provider.ts'
import type { RoomPlanRoom, SceneGraphSummary, ScenePlane, ScenePose } from '../world/types.ts'
import type { NativePlanesEvent } from './native-bridge.ts'
import { sceneWithRoomPlan } from './room-plan-scene.ts'
import { FLOOR_TOLERANCE_M, labelForArcorePlane, type ArcorePlaneType } from '../shared/scene-labels.ts'
import { cleanPolygon, isUsablePose, planeNormal, planeOutline, polygonArea, poseChange, unitQuat } from './scene-geometry.ts'

/** The most vertices a plane keeps. The plugin sends at most 64; this guards the page against a plugin that does not. */
export const MAX_NATIVE_POLYGON_VERTICES = 128

/** The most planes kept, a bound against a plugin that floods; a room has tens. */
export const MAX_NATIVE_PLANES = 256

const PLANE_TYPES: readonly ArcorePlaneType[] = ['HORIZONTAL_UPWARD_FACING', 'HORIZONTAL_DOWNWARD_FACING', 'VERTICAL']

/** The runtime's own surface names this page takes; anything else is left to labelForArcorePlane(). */
const PLANE_SEMANTICS: ReadonlySet<string> = new Set(['floor', 'wall', 'ceiling', 'table', 'door', 'window'])

interface NativePlaneRecord {
  id: string
  type: ArcorePlaneType
  pose: ScenePose
  polygon: Array<[number, number]>
  areaM2: number
  semantic?: string
  epoch: number
}

function finiteNumbers(value: unknown, count: number): number[] | null {
  if (!Array.isArray(value) || value.length !== count) return null
  return value.every((v) => typeof v === 'number' && Number.isFinite(v)) ? (value as number[]) : null
}

/** One plane of an event, checked, or null when any part of it is not what the plugin promises. */
function parsePlane(raw: unknown): Omit<NativePlaneRecord, 'epoch'> | null {
  if (!raw || typeof raw !== 'object') return null
  const { id, type, position, rotation, polygon, semantic } = raw as Record<string, unknown>
  if (typeof id !== 'string' || id === '' || id.length > 64) return null
  if (typeof type !== 'string' || !PLANE_TYPES.includes(type as ArcorePlaneType)) return null
  const p = finiteNumbers(position, 3)
  const q = finiteNumbers(rotation, 4)
  if (!p || !q || !Array.isArray(polygon) || polygon.length < 6 || polygon.length % 2 !== 0) return null
  const pose = { position: { x: p[0]!, y: p[1]!, z: p[2]! }, rotation: { x: q[0]!, y: q[1]!, z: q[2]!, w: q[3]! } }
  if (!isUsablePose(pose)) return null
  const pairs: Array<[number, number]> = []
  for (let i = 0; i + 1 < polygon.length; i += 2) pairs.push([Number(polygon[i]), Number(polygon[i + 1])])
  const outline = cleanPolygon(pairs, MAX_NATIVE_POLYGON_VERTICES)
  if (outline.length < 3) return null
  return {
    id,
    type: type as ArcorePlaneType,
    pose: { position: pose.position, rotation: unitQuat(pose.rotation) },
    polygon: outline,
    areaM2: polygonArea(outline),
    ...(typeof semantic === 'string' && PLANE_SEMANTICS.has(semantic) ? { semantic } : {}),
  }
}

/** Whether a plane changed enough to be news: 1 cm or 1° of pose, or another outline. */
function changed(before: NativePlaneRecord, after: Omit<NativePlaneRecord, 'epoch'>): boolean {
  if (before.type !== after.type || before.semantic !== after.semantic || before.polygon.length !== after.polygon.length) return true
  const { moveM, turnDeg } = poseChange(before.pose, after.pose)
  if (moveM > 0.01 || turnDeg > 1) return true
  return before.polygon.some(([x, z], i) => Math.abs(x - after.polygon[i]![0]) > 0.01 || Math.abs(z - after.polygon[i]![1]) > 0.01)
}

export class NativeScene implements SceneCapability {
  private readonly planes = new Map<string, NativePlaneRecord>()
  private readonly listeners = new Set<() => void>()
  private warnedMalformed = false
  private latestEpoch = 0
  private room: { plan: RoomPlanRoom; epoch: number } | null = null

  /** Whose planes these are: ARCore on Android, ARKit on iOS. */
  private readonly source: 'arcore' | 'arkit'

  constructor(source: 'arcore' | 'arkit' = 'arcore') {
    this.source = source
  }

  /** A `planes` event from the plugin, recorded in `epoch` (the provider's epoch at the event's frame time). */
  onPlanes(event: NativePlanesEvent | null | undefined, epoch: number): void {
    // A delayed batch must not replace a newer plane or retire its id via subsumed.
    if (!event || typeof event !== 'object' || !Number.isSafeInteger(epoch) || epoch < this.latestEpoch) return
    let dirty = epoch !== this.latestEpoch && this.planes.size > 0
    this.latestEpoch = epoch
    if (Array.isArray(event.subsumed)) {
      for (const id of event.subsumed) if (typeof id === 'string' && this.planes.delete(id)) dirty = true
    }
    for (const raw of Array.isArray(event.planes) ? event.planes : []) {
      const plane = parsePlane(raw)
      if (!plane) {
        if (!this.warnedMalformed) {
          this.warnedMalformed = true
          console.warn('[native-ar] dropped a plane that is not in the plugin\'s shape:', JSON.stringify(raw)?.slice(0, 200))
        }
        continue
      }
      const before = this.planes.get(plane.id)
      // Reobserving an identical floor after relocalization is a fresh
      // measurement. Apply the jitter filter only within one tracking frame.
      if (before?.epoch === epoch && !changed(before, plane)) continue
      if (!before && this.planes.size >= MAX_NATIVE_PLANES) {
        // A retained scan must never exhaust the live plane budget after a reset.
        const retired = [...this.planes.values()].find(p => p.epoch < epoch)
        if (!retired) continue
        this.planes.delete(retired.id)
      }
      this.planes.set(plane.id, { ...plane, epoch })
      dirty = true
    }
    if (dirty) this.notify()
  }

  /** A new native session: its planes are another session's frame, so the old ones go. */
  clear(): void {
    this.latestEpoch = 0
    if (this.planes.size === 0 && !this.room) return
    this.planes.clear()
    this.room = null
    this.notify()
  }

  /** The room RoomPlan took on this session, in the frame of `epoch`. One in no known frame changes nothing. */
  setRoomPlan(plan: RoomPlanRoom, epoch: number): void {
    if (plan.frame !== 'scan') return
    this.room = { plan, epoch }
    this.notify()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch (e) {
        console.warn('[native-ar] a scene listener failed:', e)
      }
    }
  }

  // A lower plane in a retired coordinate frame cannot define this room's
  // floor. Use the largest classified floor in each frame, or the lowest
  // unclassified upward surface where the runtime supplies no floor class.
  private floors() {
    const levels = new Map<number, NativePlaneRecord>()
    for (const p of this.planes.values()) {
      if (p.type !== 'HORIZONTAL_UPWARD_FACING' || (p.semantic && p.semantic !== 'floor') || planeNormal(p.pose).y < 0.95) continue
      const current = levels.get(p.epoch)
      if (!current || (p.semantic === 'floor'
        ? current.semantic !== 'floor' || p.areaM2 > current.areaM2
        : !current.semantic && p.pose.position.y < current.pose.position.y)) levels.set(p.epoch, p)
    }
    return levels
  }

  classifiedFloorY(epoch: number): number | null {
    if (epoch !== this.latestEpoch || this.source !== 'arkit') return null
    const p = this.floors().get(epoch)
    // A patch smaller than a 50 cm square is too little to open calibration.
    return p?.semantic === 'floor' && p.areaM2 >= 0.25 ? p.pose.position.y : null
  }

  snapshot(): SceneGraphSummary {
    const levels = this.floors()
    const floorY = levels.get(this.latestEpoch)?.pose.position.y ?? null
    const planes: ScenePlane[] = []
    let ceiling: ScenePlane | null = null
    for (const record of this.planes.values()) {
      const level = levels.get(record.epoch)?.pose.position.y
      const inferred = record.type === 'HORIZONTAL_UPWARD_FACING'
        ? level !== undefined && Math.abs(record.pose.position.y - level) <= FLOOR_TOLERANCE_M && planeNormal(record.pose).y >= 0.95 ? 'floor' : null
        : labelForArcorePlane(record.type, record.pose.position.y, level ?? null)
      const plane: ScenePlane = {
        id: record.id,
        semanticLabel: record.semantic ?? inferred,
        rawSemanticLabel: record.semantic ?? record.type,
        orientation: record.type === 'VERTICAL' ? 'vertical' : 'horizontal',
        pose: { position: { ...record.pose.position }, rotation: { ...record.pose.rotation } },
        polygon: record.polygon.map(([x, z]) => [x, z]),
        outline: planeOutline(record.pose, record.polygon),
        areaM2: record.areaM2,
        source: this.source,
        epoch: record.epoch,
      }
      if (record.epoch === this.latestEpoch && plane.semanticLabel === 'ceiling' && (!ceiling || plane.areaM2 > ceiling.areaM2)) ceiling = plane
      planes.push(plane)
    }
    const scene: SceneGraphSummary = {
      version: 1,
      source: this.source,
      referenceSpace: `${this.source}-world`,
      floorY,
      ceilingY: ceiling ? ceiling.pose.position.y : null,
      planes,
      meshes: [],
      volumes: [],
      roomSetup: { offered: false, started: false },
    }
    return this.room ? sceneWithRoomPlan(scene, this.room.plan, this.room.epoch) : scene
  }

  meshGeometry(_id: string): SceneMeshGeometry | null {
    return null
  }

  counts(): { planes: number; meshes: number; volumes: number } {
    if (!this.room) return { planes: this.planes.size, meshes: 0, volumes: 0 }
    const { planes, volumes } = this.snapshot()
    return { planes: planes.length, meshes: 0, volumes: volumes.length }
  }

  /** ARCore has no room setup. */
  get roomSetupAvailable(): boolean {
    return false
  }

  async startRoomSetup(): Promise<boolean> {
    return false
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
