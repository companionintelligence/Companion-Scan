/**
 * Scene objects: the bounded objects the AR runtime knows about the room (Quest Space Setup volumes, and the labelled
 * meshes WebXR reports, which src/ar/xr-scene.ts turns into volumes) kept in the store as detections with origin
 * 'scene', so they are pinned, listed, edited, deleted and exported like any object the camera found.
 *
 * Each volume is one detection, keyed `scene:<volume id>` in the run's slot (DetectionStore.upsert), with:
 *  - label: the volume's tag (normalizeSceneLabel's word: sofa, table, tv...), or 'object' when it has none;
 *  - origin 'scene', labelSource 'scene', placement 'scene-volume', sceneObjectId = the volume id;
 *  - obb: the volume's box, basis 'scene-volume' (measured), and worldPos / worldRot its centre and orientation;
 *  - facts: its measured length, width and height and the category its tag implies (sceneObjectFacts), source 'measured'.
 *
 * Kept in step with the scene (SceneCapability.onChange): a volume the runtime moves or resizes moves its detection and
 * updates its measured facts; a person's label, description and facts are never replaced. A volume the runtime stops
 * reporting keeps its detection (the scan keeps what was seen). A room setup is the exception: once it has finished, the
 * scene drops what it replaced (src/ar/xr-scene.ts), and the browser gives each object it keeps a new id. The record of
 * a volume the scene no longer holds then moves to the new volume of the same object (the same label, and boxes that
 * hold each other's centre), with what a person and the captures gave it; and the scene's own record of one with no
 * such successor goes, unless a person edited it, when it stays. A detection a person deletes is not added back for the
 * rest of the page's run, even when the scene changes again, or first has a volume of that object after the delete. A
 * capture's sighting of the same object merges into it by `sceneObjectId` or by its box (mergeDetections), so the room
 * setup's sofa and the photographed sofa stay one record; and where the photographed sofa came first (the room setup ran
 * later, and RoomPlan's furniture always comes after the last photo), the volume adopts that record instead of adding a
 * second: it takes the volume's id, box and measured facts and keeps its own label.
 *
 * Structure (walls, floors, doors, windows) is not an object: it is exported as scene planes (src/export/scene-gltf.ts).
 *
 * ADR 0001: a scene object is a WorldDetection with origin 'scene', not a parallel type; nothing here is stored
 * anywhere but the store's own record.
 */
import type { SceneCapability } from '../ar/provider.ts'
import type { SceneGraphSummary, SceneVolume, Vec3, Quat } from '../world/types.ts'
import type { DetectionStore, StoredDetection } from './store.ts'
import { isStructuralTag } from '../shared/scene-labels.ts'
import { isFactsEmpty, mergeFacts } from '../shared/object-facts.ts'
import {
  insideMeasuredBox, isAdoption, matchLabelOf, observationFromDetection, reviewedByUser, sceneObjectFacts,
} from '../spatial/resolver.ts'
import type { WorldDetection } from '../spatial/resolver.ts'
import { sceneTagMatchesLabel } from '../spatial/scene-raycast.ts'

/** The key a scene volume's detection is stored under (before the store's run slot). */
export const SCENE_OBJECT_KEY_PREFIX = 'scene:'

/** The label of a volume the runtime gave no usable class. */
export const UNLABELLED_SCENE_OBJECT = 'object'

/**
 * How much a volume must move or grow, in metres, before its detection follows: below this the runtime's pose is only
 * settling, and following it would rewrite the stored record on every report. Adopted, not measured.
 */
const MOVE_EPSILON_M = 0.01
/** The same for its orientation: 1 degree, as the dot product of two unit quaternions (cos(0.5°)). */
const TURN_EPSILON_DOT = Math.cos((0.5 * Math.PI) / 180)

/** How long a burst of scene changes is gathered before the store is written, in milliseconds. */
export const SCENE_SYNC_DELAY_MS = 300

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

function finiteVec3(v: Vec3 | null | undefined): v is Vec3 {
  return !!v && finite(v.x) && finite(v.y) && finite(v.z)
}

function unitQuat(q: Quat | null | undefined): Quat | null {
  if (!q || !finite(q.x) || !finite(q.y) || !finite(q.z) || !finite(q.w)) return null
  const len = Math.hypot(q.x, q.y, q.z, q.w)
  if (len < 1e-6) return null
  return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len }
}

/** The label a volume's detection takes: its tag, or 'object' for none and for the runtime's "other". */
export function sceneObjectLabel(volume: Pick<SceneVolume, 'semanticLabel'>): string {
  const tag = volume.semanticLabel
  return tag && tag !== 'unknown' ? tag : UNLABELLED_SCENE_OBJECT
}

/**
 * Whether a volume becomes an object: a finite box with every side above 0, whose tag is not room structure. A
 * structural tag on a volume (a door frame reported as a box) is drawn as structure, not listed as a thing.
 */
export function isSceneObjectVolume(volume: SceneVolume): boolean {
  if (!volume || typeof volume.id !== 'string' || volume.id === '') return false
  if (!finiteVec3(volume.center) || !finiteVec3(volume.size) || !unitQuat(volume.rotation)) return false
  if (!(volume.size.x > 0 && volume.size.y > 0 && volume.size.z > 0)) return false
  return !isStructuralTag(volume.semanticLabel)
}

/** The detection a volume is when it is first seen. */
export function sceneVolumeDetection(volume: SceneVolume, now: number, sessionId: string): WorldDetection {
  const rotation = unitQuat(volume.rotation) ?? { x: 0, y: 0, z: 0, w: 1 }
  const center = { ...volume.center }
  const label = sceneObjectLabel(volume)
  const measured = sceneObjectFacts(volume.size, volume.semanticLabel)
  const det = {
    label,
    // The runtime's own object: it is there. Not a model's confidence, and a capture's sighting never lowers it.
    confidence: 1,
    description: '',
    // No photo frames it: the whole view, the box describe mode answers with.
    bbox: [0, 0, 1, 1] as [number, number, number, number],
  }
  return {
    ...det,
    detectionId: `det-scene-${now}-${crypto.randomUUID().slice(0, 8)}`,
    observations: [observationFromDetection(det, center, rotation, now, sessionId)],
    lastSeenAt: now,
    worldPos: center,
    worldRot: rotation,
    captureTimestamp: now,
    foundAt: now,
    origin: 'scene',
    labelSource: 'scene',
    placement: 'scene-volume',
    sceneObjectId: volume.id,
    obb: { center: { ...center }, rotation: { ...rotation }, size: { ...volume.size }, basis: 'scene-volume' },
    ...(isFactsEmpty(measured.facts) ? {} : { facts: measured.facts, factSources: measured.sources }),
  }
}

function moved(a: Vec3, b: Vec3): boolean {
  return Math.abs(a.x - b.x) > MOVE_EPSILON_M || Math.abs(a.y - b.y) > MOVE_EPSILON_M || Math.abs(a.z - b.z) > MOVE_EPSILON_M
}

function turned(a: Quat, b: Quat): boolean {
  return Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w) < TURN_EPSILON_DOT
}

function sameFacts(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {})
}

/** The volume's box as a detection carries it: measured, basis 'scene-volume'. */
function volumeBox(volume: SceneVolume, rotation: Quat) {
  return { center: { ...volume.center }, rotation: { ...rotation }, size: { ...volume.size }, basis: 'scene-volume' as const }
}

/**
 * The volume's detection brought up to date with the volume, or null when nothing worth writing changed. The box and
 * the position follow the volume; the measured facts are replaced by the new measurement (a person's stay); the label
 * follows the volume's tag only while it is the scene's own (no person, and no capture, named it).
 */
export function followSceneVolume(det: WorldDetection, volume: SceneVolume, now: number): WorldDetection | null {
  const rotation = unitQuat(volume.rotation)
  if (!rotation) return null
  const box = det.obb
  const geometryChanged = !box || box.basis !== 'scene-volume'
    || moved(box.center, volume.center) || moved(box.size, volume.size) || turned(box.rotation, rotation)
  const measured = sceneObjectFacts(volume.size, volume.semanticLabel)
  const facts = mergeFacts({ facts: det.facts ?? {}, sources: det.factSources ?? {} }, measured, true)
  const factsChanged = !sameFacts(facts.facts, det.facts) || !sameFacts(facts.sources, det.factSources)
  const label = det.labelSource === 'scene' ? sceneObjectLabel(volume) : det.label
  const labelChanged = label !== det.label
  if (!geometryChanged && !factsChanged && !labelChanged) return null
  const next: WorldDetection = { ...det, label, lastSeenAt: now }
  if (geometryChanged) {
    next.worldPos = { ...volume.center }
    next.worldRot = rotation
    next.obb = volumeBox(volume, rotation)
  }
  if (isFactsEmpty(facts.facts)) {
    delete next.facts
    delete next.factSources
  } else {
    next.facts = facts.facts
    next.factSources = facts.sources
  }
  return next
}

/**
 * Which of `records` is the object in each of `volumes`, by the volume's id: one that names the volume (namesVolume) and
 * lies inside its box. The volume's own word goes first, so the oven under a stove is the oven, and then the shortest way
 * to the centre. A record is the object of one volume only.
 */
function recordsInVolumes(
  records: Iterable<[string, WorldDetection]>,
  volumes: readonly SceneVolume[],
): Map<string, [string, WorldDetection]> {
  const list = [...records]
  const pairs: Array<{ volume: string; record: [string, WorldDetection]; sameWord: boolean; distance: number }> = []
  for (const volume of volumes) {
    const rotation = unitQuat(volume.rotation)
    if (!rotation) continue
    const box = volumeBox(volume, rotation)
    for (const record of list) {
      const [, det] = record
      if (!namesVolume(det, volume) || !insideMeasuredBox(det.worldPos, box)) continue
      pairs.push({
        volume: volume.id,
        record,
        // The name on the list: where a person put it right, theirs and not the model's.
        sameWord: det.label === sceneObjectLabel(volume),
        distance: Math.hypot(det.worldPos.x - box.center.x, det.worldPos.y - box.center.y, det.worldPos.z - box.center.z),
      })
    }
  }
  pairs.sort((a, b) => Number(b.sameWord) - Number(a.sameWord) || a.distance - b.distance)
  const found = new Map<string, [string, WorldDetection]>()
  const taken = new Set<string>()
  for (const { volume, record } of pairs) {
    if (found.has(volume) || taken.has(record[0])) continue
    found.set(volume, record)
    taken.add(record[0])
  }
  return found
}

/** Whether a record is a capture's own sighting, which a volume may adopt. A tag a person placed stays where they put it. */
function isSighting(det: WorldDetection): boolean {
  return det.origin !== 'scene' && det.origin !== 'user' && !isAdoption(det)
}

/** A capture's record of the volume's object, adopted onto the volume: its id, box and measured facts; its own label. */
function adoptSighting(det: WorldDetection, volume: SceneVolume, now: number): WorldDetection {
  const rotation = unitQuat(volume.rotation) ?? { x: 0, y: 0, z: 0, w: 1 }
  const facts = mergeFacts({ facts: det.facts ?? {}, sources: det.factSources ?? {} }, sceneObjectFacts(volume.size, volume.semanticLabel))
  const next: WorldDetection = {
    ...det,
    worldPos: { ...volume.center },
    worldRot: rotation,
    placement: 'scene-volume',
    sceneObjectId: volume.id,
    obb: volumeBox(volume, rotation),
    lastSeenAt: now,
  }
  delete next.seenFrom
  if (!isFactsEmpty(facts.facts)) {
    next.facts = facts.facts
    next.factSources = facts.sources
  }
  return next
}

/**
 * Whether a record names the object a volume is: the scene's own record by the label the scene gave it, any other by its
 * match label (matchLabelOf) or by the name a person gave it (a chair renamed to sofa is the sofa); either the volume's
 * label, or one of its tag's kind (couch and sofa, table and desk), as a capture is adopted onto a volume
 * (sceneTagMatchesLabel).
 */
function namesVolume(det: WorldDetection, volume: SceneVolume): boolean {
  const labels = det.origin === 'scene' && det.labelSource === 'scene' ? [det.label] : [matchLabelOf(det), det.label]
  return labels.some((label) => label === sceneObjectLabel(volume) || sceneTagMatchesLabel(volume.semanticLabel, label))
}

/**
 * The record of the object a room setup has given a new volume: one of `replaced` (records whose own volume the scene
 * no longer holds) that names the volume (namesVolume), its box holding the volume's centre or the volume's box holding
 * its own; the nearest to the volume's centre. Null when there is none.
 */
function recordReplacedBy(
  volume: SceneVolume,
  replaced: ReadonlyArray<[string, WorldDetection]>,
  taken: ReadonlySet<string>,
): [string, WorldDetection] | null {
  const rotation = unitQuat(volume.rotation)
  if (!rotation) return null
  const box = volumeBox(volume, rotation)
  let best: [string, WorldDetection] | null = null
  let bestDist = Infinity
  for (const [key, det] of replaced) {
    if (taken.has(key) || !namesVolume(det, volume)) continue
    if (!insideMeasuredBox(det.worldPos, box) && !insideMeasuredBox(box.center, det.obb)) continue
    const d = Math.hypot(det.worldPos.x - box.center.x, det.worldPos.y - box.center.y, det.worldPos.z - box.center.z)
    if (d < bestDist) {
      bestDist = d
      best = [key, det]
    }
  }
  return best
}

/** Whether a record holds nothing but what its volume says: the scene's own, unedited, and with no capture merged into it. */
function onlyTheVolume(det: WorldDetection): boolean {
  return det.origin === 'scene' && det.labelSource === 'scene' && !reviewedByUser(det) && (det.observations?.length ?? 0) <= 1
}

/** What sceneObjectChanges reads of the scene's snapshot: its volumes, and its meshes and room setup where it has them. */
export type SceneObjectRoom = Pick<SceneGraphSummary, 'volumes'> & Partial<Pick<SceneGraphSummary, 'meshes' | 'roomSetup'>>

/**
 * What the store needs written for the scene to be in it, keyed by the key to upsert under, or null for a record to
 * drop. For each object volume not deleted by a person (`dismissed`):
 *  - the update of the record that is it (one with its `sceneObjectId`: the scene's own, or a sighting adopted onto it)
 *    when the volume changed;
 *  - else, after a room setup, the record of the object the volume replaced (recordReplacedBy), moved onto it: its
 *    `sceneObjectId`, box and measured facts; a person's label, description and facts stay. A record the sync made of
 *    the new volume before the old one was gone (onlyTheVolume) gives way to it, and is dropped;
 *  - else the adoption of a capture's earlier record of its object (recordsInVolumes);
 *  - else nothing, when it is the object of a record a person deleted (`removed`, by the same rule);
 *  - else a new detection.
 * Once a room setup has been started (`room.roomSetup.started`), the scene's own record of a volume the scene no longer
 * holds, that went to no new volume and that no person edited, is dropped: only a room setup takes a volume out of the
 * scene, so the room no longer has that object there. One a person edited stays, as does a capture's record.
 * Empty when the store already matches, so a sync that follows a sync writes nothing.
 */
export function sceneObjectChanges(
  current: ReadonlyMap<string, WorldDetection>,
  room: SceneObjectRoom,
  dismissed: ReadonlySet<string>,
  now: number,
  sessionId: string,
  removed: ReadonlyMap<string, WorldDetection> = new Map(),
): Map<string, WorldDetection | null> {
  const volumes = room.volumes ?? []
  // A volume and its mesh share an id (src/ar/xr-scene.ts): an object whose mesh lost its tag is still in the scene.
  const inScene = new Set<string>([...volumes.map((v) => v.id), ...(room.meshes ?? []).map((m) => m.id)])
  const held = new Map<string, [string, WorldDetection]>()
  const replaced: Array<[string, WorldDetection]> = []
  for (const [key, det] of current) {
    if (!det.sceneObjectId || !(det.origin === 'scene' || isAdoption(det))) continue
    held.set(det.sceneObjectId, [key, det])
    if (!inScene.has(det.sceneObjectId)) replaced.push([key, det])
  }
  const changes = new Map<string, WorldDetection | null>()
  const taken = new Set<string>()
  const unheld: SceneVolume[] = []
  for (const volume of volumes) {
    if (!isSceneObjectVolume(volume) || dismissed.has(volume.id)) continue
    const mine = held.get(volume.id)
    const before = !mine || onlyTheVolume(mine[1]) ? recordReplacedBy(volume, replaced, taken) : null
    if (before) {
      taken.add(before[0])
      const moved = { ...before[1], sceneObjectId: volume.id }
      changes.set(before[0], followSceneVolume(moved, volume, now) ?? { ...moved, lastSeenAt: now })
      if (mine) changes.set(mine[0], null)
      continue
    }
    if (mine) {
      const updated = followSceneVolume(mine[1], volume, now)
      if (updated) changes.set(mine[0], updated)
      continue
    }
    unheld.push(volume)
  }
  const seen = recordsInVolumes([...current].filter(([, det]) => isSighting(det)), unheld)
  const gone = recordsInVolumes(removed, unheld.filter((volume) => !seen.has(volume.id)))
  for (const volume of unheld) {
    const sighting = seen.get(volume.id)
    if (sighting) changes.set(sighting[0], adoptSighting(sighting[1], volume, now))
    else if (!gone.has(volume.id)) changes.set(SCENE_OBJECT_KEY_PREFIX + volume.id, sceneVolumeDetection(volume, now, sessionId))
  }
  if (room.roomSetup?.started) {
    for (const [key, det] of replaced) {
      if (taken.has(key) || det.origin !== 'scene' || det.labelSource !== 'scene' || reviewedByUser(det)) continue
      changes.set(key, null)
    }
  }
  return changes
}

export interface SceneObjectSync {
  /** Write what the scene says now, at once. Resolves when the store has been written (or there was nothing to write). */
  syncNow(): Promise<void>
  /** Stop following the scene and the store. */
  stop(): void
}

export interface SceneObjectSyncOptions {
  /** Defers a sync after a change: `setTimeout(fn, SCENE_SYNC_DELAY_MS)` unless a test gives its own. */
  schedule?: (fn: () => void) => void
  now?: () => number
}

/**
 * Follow `scene` into `store` for as long as the page's run lasts. Call it once the AR run has started (there is a frame
 * for the volumes to be in). A burst of scene changes is written once, SCENE_SYNC_DELAY_MS after the first of it; a
 * change to the store (a Clear, a load) is answered the same way, so a cleared scan gets the room's objects back. A
 * detection a person deletes (DetectionStore.onDetectionRemoved) is remembered and not added back: by its volume, or
 * where it had none by what and where it was, which holds for the run whose frame it was in. A tag they placed themselves
 * is not: undoing one says that the tag was wrong, not that nothing stands there.
 */
export function startSceneObjectSync(
  store: Pick<DetectionStore, 'arRunId' | 'sessionId' | 'currentRunDetections' | 'upsert' | 'dropDetection' | 'subscribe' | 'onDetectionRemoved'>,
  scene: SceneCapability,
  options: SceneObjectSyncOptions = {},
): SceneObjectSync {
  const schedule = options.schedule ?? ((fn: () => void) => { setTimeout(fn, SCENE_SYNC_DELAY_MS) })
  const now = options.now ?? (() => Date.now())
  const dismissed = new Set<string>()
  const removed = new Map<string, StoredDetection>()
  let stopped = false
  let scheduled = false
  let writing: Promise<void> | null = null
  let again = false

  const run = (): Promise<void> => {
    if (stopped || store.arRunId === null) return Promise.resolve()
    if (writing) {
      again = true
      return writing
    }
    let room: SceneObjectRoom
    try {
      room = scene.snapshot()
    } catch (err) {
      console.warn('[scene-objects] the scene could not be read:', err)
      return Promise.resolve()
    }
    const removedHere = new Map([...removed].filter(([, det]) => det.arRunId === store.arRunId))
    const changes = sceneObjectChanges(store.currentRunDetections(), room, dismissed, now(), store.sessionId || 'local', removedHere)
    if (changes.size === 0) return Promise.resolve()
    const writes = new Map<string, WorldDetection>()
    const drops: string[] = []
    for (const [key, det] of changes) {
      if (det) writes.set(key, det)
      else drops.push(key)
    }
    if (drops.length > 0) console.log(`[scene-objects] room setup: dropping ${drops.length} object record${drops.length === 1 ? '' : 's'} it made redundant`)
    // The writes first: a record that takes over a new volume is in the store before the one it replaces goes. A drop is
    // not a person's Delete (DetectionStore.dropDetection), so the dismissed list below never hears of it.
    writing = (async () => {
      if (writes.size > 0) await store.upsert(writes, new Map())
      for (const key of drops) await store.dropDetection(key)
    })()
      .then(() => undefined, (err: unknown) => { console.warn('[scene-objects] the scene objects were not saved:', err) })
      .finally(() => {
        writing = null
        if (again) {
          again = false
          later()
        }
      })
    return writing
  }

  const later = (): void => {
    if (stopped || scheduled) return
    scheduled = true
    schedule(() => {
      scheduled = false
      void run()
    })
  }

  const offScene = scene.onChange(later)
  // The store's own writes notify too; those find nothing to change, so they end there.
  const offStore = store.subscribe(() => later())
  // Deleting the record that is a volume (the scene's own, or a sighting adopted onto it) deletes the object.
  const offRemoved = store.onDetectionRemoved((_key, det) => {
    if (det.sceneObjectId && (det.origin === 'scene' || isAdoption(det))) dismissed.add(det.sceneObjectId)
    else if (isSighting(det)) removed.set(det.detectionId, det)
  })

  return {
    syncNow: () => run(),
    stop: () => {
      stopped = true
      offScene()
      offStore()
      offRemoved()
    },
  }
}
