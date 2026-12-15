/**
 * What the floor-plan job adds to a plan from the capture's detections: openings (doors, windows) and a suggested room
 * name. This file reads; the geometry and the policy are src/shared/floor_plan_openings.ts.
 *
 * Which detections can place an opening. One needs a keyframe, that keyframe's AR pose, and an outline in its pixels:
 *
 *   - panoptic-scan's `panoptic.segments.json` has all three (label, score, box, keyframe file), with the pose in
 *     `keyframes.jsonl`. It is the one source used for openings.
 *   - The live `/infer` engines (Ollama, Grounding DINO, mock) keep no record of the frame they saw. What survives of
 *     their detections is the scan sidecar's `detections`: a label, a confidence and a position, with no keyframe, pose
 *     or outline. They cannot place an opening or size one.
 *
 * A room name needs only objects with a position in the AR session frame, so it reads the scan sidecar's detections and
 * panoptic-lift's `<base>.panoptic.detections.json`.
 *
 * Nothing here fails the plan: what cannot be derived is left out, with the reason.
 */
import * as fs from 'node:fs/promises'

import {
  deriveOpenings,
  type OpeningFrame,
  openingKindOfLabel,
  type OpeningPlan,
  type OpeningSighting,
  type PlacedObject,
  type PlanPoint,
  type PlanWall,
  suggestRoomName,
} from '../src/shared/floor_plan_openings.ts'
import type { FloorPlanEstimatedOpening, FloorPlanOpeningsEvidence, FloorPlanRoomName } from '../src/world/types.ts'
import { readBytes } from './fs_util.ts'
import { type RawPanopticFrame, splitPanopticSegments } from './panoptic/panoptic_segments.ts'
import {
  deriveIntrinsics,
  type KeyframeRecord,
  poseToMatrix,
  readJpegDimensions,
  recordHasPose,
} from './splat/splat_train_dataset.ts'

/** What a plan with openings or a room name says they are. The worker draws the same sentence. */
export const ESTIMATES_NOTE = 'Openings and room names are estimates from camera detections, not measured.'

const RUN_PANOPTIC = 'Run panoptic-scan on this scan, then generate the floor plan again.'

export interface PlanEstimateInputs {
  /** The session dir: `panoptic.segments.json` and the keyframe images. */
  sessionDir: string
  /** The session's keyframe records, as the plan's fit read them. */
  records: KeyframeRecord[]
  /** The scan's metadata sidecar (`<base>.json`), for its detections' positions. */
  scanMetaPath?: string
  /** panoptic-lift's sidecar (`<base>.panoptic.detections.json`). */
  panopticDetectionsPath?: string
}

export interface PlanEstimates {
  openings: FloorPlanEstimatedOpening[]
  openingsSkippedReason?: string
  openingsEvidence?: FloorPlanOpeningsEvidence
  /** One entry per room of the plan, in order; null where no name is suggested. */
  roomNames: Array<FloorPlanRoomName | null>
  roomNameSkippedReason?: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The walls, outlines and heights of a plan JSON, or null when it does not hold them. */
export function openingPlanOf(plan: unknown): OpeningPlan | null {
  if (!isRecord(plan) || !Array.isArray(plan['walls']) || !Array.isArray(plan['rooms'])) return null
  const floorZ = num(plan['floorZ'])
  const ceilingZ = num(plan['ceilingZ'])
  if (floorZ === null || ceilingZ === null) return null
  // A wall with a bad number keeps its place, as a zero-length one, so `wall` indexes the plan's own list.
  const walls: PlanWall[] = plan['walls'].map((w: unknown) => {
    const r = isRecord(w) ? w : {}
    const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((k) => num(r[k]))
    return x1 == null || y1 == null || x2 == null || y2 == null ? { x1: 0, y1: 0, x2: 0, y2: 0 } : { x1, y1, x2, y2 }
  })
  const rooms = plan['rooms'].map((room: unknown) => {
    const polygon = isRecord(room) && Array.isArray(room['polygon']) ? room['polygon'] : []
    return {
      polygon: polygon.filter((p: unknown): p is PlanPoint => Array.isArray(p) && num(p[0]) !== null && num(p[1]) !== null),
    }
  })
  return { walls, rooms, floorZ, ceilingZ }
}

/** Which stretch of tracking a keyframe's pose is in. */
const frameKey = (rec: KeyframeRecord): string => `${String(rec.arRunId ?? '')}|${String(rec.epoch ?? 0)}`

/**
 * The posed keyframes that share one coordinate frame: those of the AR run and tracking stretch that holds most of them.
 * A pose from another stretch is not in the frame the others are, so a ray from it would land somewhere else.
 */
export function posedInOneFrame(records: KeyframeRecord[]): { posed: Map<string, KeyframeRecord>; left: Set<string> } {
  const all = records.filter((r) => typeof r.file === 'string' && r.file && recordHasPose(r))
  const counts = new Map<string, number>()
  for (const rec of all) counts.set(frameKey(rec), (counts.get(frameKey(rec)) ?? 0) + 1)
  let main = ''
  let most = 0
  for (const [key, n] of counts) {
    if (n > most) {
      main = key
      most = n
    }
  }
  const posed = new Map<string, KeyframeRecord>()
  const left = new Set<string>()
  for (const rec of all) {
    if (frameKey(rec) === main) posed.set(rec.file!, rec)
    else left.add(rec.file!)
  }
  return { posed, left }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

async function openingsFor(plan: OpeningPlan, inputs: PlanEstimateInputs): Promise<
  Pick<PlanEstimates, 'openings' | 'openingsSkippedReason' | 'openingsEvidence'>
> {
  const skip = (reason: string) => ({ openings: [], openingsSkippedReason: reason })
  const payload = await readJson(`${inputs.sessionDir}/panoptic.segments.json`)
  if (!isRecord(payload) || !Array.isArray(payload['frames'])) {
    return skip(
      'no pose-linked detections: the session has no panoptic segments. The live detections kept with the scan carry no ' +
        `keyframe, pose or outline, so they cannot place an opening. ${RUN_PANOPTIC}`,
    )
  }
  const rawFrames = payload['frames'] as RawPanopticFrame[]
  // The split's own validation and size floor. Both halves: a window is a room surface to some checkpoints' labels.
  const split = splitPanopticSegments(rawFrames)
  const named = [...split.things, ...split.stuff].flatMap((seg) => {
    const kind = openingKindOfLabel(seg.label)
    return kind ? [{ seg, kind }] : []
  })
  if (named.length === 0) return skip('no pose-linked detections of a door or window in the session\'s panoptic segments.')

  const { posed, left } = posedInOneFrame(inputs.records)
  const files = [...new Set(rawFrames.flatMap((f) => (typeof f?.file === 'string' ? [f.file] : [])))].sort()
  const frames: OpeningFrame[] = []
  for (const file of files) {
    const rec = posed.get(file)
    // A file name from the segments file is only ever joined to the session dir when a keyframe record names it too.
    if (!rec || /[\\/]/.test(file)) continue
    let size: { w: number; h: number } | null = null
    try {
      size = readJpegDimensions(await readBytes(`${inputs.sessionDir}/${file}`))
    } catch {
      size = null
    }
    if (!size) continue
    const intrinsics = deriveIntrinsics(rec.intrinsics ?? {}, size.w, size.h)
    frames.push({ file, camera: { cameraToWorld: poseToMatrix(rec.pose ?? {}), ...intrinsics }, width: size.w, height: size.h })
  }
  const usable = new Set(frames.map((f) => f.file))

  const extra: Record<string, number> = {}
  const count = (why: string) => {
    extra[why] = (extra[why] ?? 0) + 1
  }
  const sightings: OpeningSighting[] = []
  for (const { seg, kind } of named) {
    if (!usable.has(seg.file)) count(left.has(seg.file) ? 'other-tracking-frame' : 'no-pose')
    else if (!seg.bboxPx) count('no-outline')
    else sightings.push({ file: seg.file, kind, score: seg.score, bboxPx: seg.bboxPx })
  }
  if (sightings.length === 0) {
    return skip(
      `no pose-linked detections: none of the ${named.length} door or window segment(s) is on a keyframe with an AR ` +
        'pose, a readable image and an outline.',
    )
  }
  if (plan.walls.length === 0) return skip('the plan has no walls to put an opening on.')

  const result = deriveOpenings(plan, frames, sightings)
  const rejected: Record<string, number> = { ...extra }
  for (const [why, n] of Object.entries(result.rejected)) rejected[why] = (rejected[why] ?? 0) + n
  const openingsEvidence: FloorPlanOpeningsEvidence = {
    source: 'panoptic-segments',
    sightings: named.length,
    used: result.used,
    rejected,
  }
  if (result.openings.length === 0) {
    const why = Object.entries(rejected).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')
    return {
      ...skip(`none of the ${named.length} door or window sighting(s) was consistent enough to report (${why}).`),
      openingsEvidence,
    }
  }
  return { openings: result.openings, openingsEvidence }
}

/** Positions in the AR session frame, from a `detections` array of `{ label, confidence, worldPos }`. */
function placedObjects(detections: unknown): PlacedObject[] {
  if (!Array.isArray(detections)) return []
  return detections.flatMap((d: unknown) => {
    if (!isRecord(d) || typeof d['label'] !== 'string' || !isRecord(d['worldPos'])) return []
    const p = d['worldPos']
    const x = num(p['x']), y = num(p['y']), z = num(p['z'])
    if (x === null || y === null || z === null) return []
    return [{ label: d['label'], confidence: num(d['confidence']), position: { x, y, z } }]
  })
}

async function roomNamesFor(plan: OpeningPlan, inputs: PlanEstimateInputs): Promise<
  Pick<PlanEstimates, 'roomNames' | 'roomNameSkippedReason'>
> {
  const none = (reason: string) => ({ roomNames: plan.rooms.map(() => null), roomNameSkippedReason: reason })
  if (plan.rooms.length === 0) return none('the plan has no room outline.')
  const meta = inputs.scanMetaPath ? await readJson(inputs.scanMetaPath) : undefined
  const lifted = inputs.panopticDetectionsPath ? await readJson(inputs.panopticDetectionsPath) : undefined
  const objects = [
    ...placedObjects(isRecord(meta) ? meta['detections'] : undefined),
    // A sidecar with a `metricFrame` holds positions in the project's frame, not the AR session's.
    ...placedObjects(isRecord(lifted) && !lifted['metricFrame'] ? lifted['detections'] : undefined),
  ]
  if (objects.length === 0) return none('no pose-linked detections: the scan has no objects with a position.')
  const roomNames = plan.rooms.map((room) => suggestRoomName(room.polygon, plan, objects))
  return roomNames.some(Boolean)
    ? { roomNames }
    : none('the objects inside the room outline do not point to one kind of room.')
}

/** The openings and room names for a parsed plan JSON. Never throws: a failure is a reason with nothing added. */
export async function readPlanEstimates(parsedPlan: unknown, inputs: PlanEstimateInputs): Promise<PlanEstimates> {
  const plan = openingPlanOf(parsedPlan)
  if (!plan) {
    const reason = isRecord(parsedPlan) && (parsedPlan['floorZ'] === null || parsedPlan['ceilingZ'] === null)
      ? 'the floor and ceiling must both be visible to estimate openings and room names.'
      : 'the plan has no walls, outlines and floor and ceiling heights to work from.'
    return { openings: [], openingsSkippedReason: reason, roomNames: [], roomNameSkippedReason: reason }
  }
  const failed = (error: unknown) => `could not be derived: ${error instanceof Error ? error.message : String(error)}`
  const openings = await openingsFor(plan, inputs).catch((e) => ({ openings: [], openingsSkippedReason: failed(e) }))
  const names = await roomNamesFor(plan, inputs).catch((e) => ({ roomNames: [], roomNameSkippedReason: failed(e) }))
  return { ...openings, ...names }
}

/**
 * The plan JSON with its estimates in: `openings`, each named room's `suggestedName`, and `estimatesNote`. Null when
 * there is nothing to add, so the file the worker wrote is left byte for byte.
 */
export function planTextWithEstimates(parsedPlan: unknown, estimates: PlanEstimates): string | null {
  if (!isRecord(parsedPlan)) return null
  const named = estimates.roomNames.some(Boolean)
  if (estimates.openings.length === 0 && !named) return null
  const rooms = Array.isArray(parsedPlan['rooms']) ? parsedPlan['rooms'] : []
  return JSON.stringify({
    ...parsedPlan,
    rooms: rooms.map((room: unknown, i: number) =>
      estimates.roomNames[i] && isRecord(room) ? { ...room, suggestedName: estimates.roomNames[i] } : room
    ),
    ...(estimates.openings.length > 0 ? { openings: estimates.openings } : {}),
    estimatesNote: ESTIMATES_NOTE,
  }, null, 2) + '\n'
}
