/**
 * Openings (doors, windows) and a room name for the derived floor plan: the geometry and the policy.
 *
 * Pure, no `node:*`, no DOM (ADR 0002), as ./panoptic_lift.ts is. The file reading is server/floor_plan_openings.ts.
 *
 * ── The frame ────────────────────────────────────────────────────────────────
 *
 * The floor-plan driver (server/floor_plan.ts) fits the LingBot-Map cloud into the capture's AR session frame
 * (`fitCloudToSession`), which is the frame the keyframe poses are in, and passes that similarity to the worker as
 * `--transform` with `--up-axis y`. The worker then draws the cloud looking down: plan x = AR x, plan y = −AR z, and
 * heights are AR y (`PLAN_AXES[1]` in scripts/floor_plan_worker.py). So a ray cast from a keyframe's own AR pose meets
 * the plan's walls after the same swap, and needs no further alignment (`toPlan`). The cloud's fit has a residual, so a
 * wall can sit a few centimetres from where the cameras saw it.
 *
 * ── Openings ─────────────────────────────────────────────────────────────────
 *
 * A sighting is one door or window outline (a bounding box) on one posed keyframe. Its rays are met with the vertical
 * plane of a wall; the nearest wall along the ray through the box's centre is the one it is on. Its extent along that
 * wall and its height are those of the upright rectangle on the wall whose picture the box bounds (`fitRectangle`).
 * Sightings of one kind on one wall whose extents overlap are one opening. A cluster is kept only when at least
 * {@link MIN_SUPPORT_FRAMES} keyframes saw it, from directions {@link MIN_PARALLAX} apart, and those views put it
 * within {@link MAX_STANDOFF} of the wall (`standoffOf`): the outline of a thing standing in front of the wall, or of one
 * beyond a gap in it, slides along the wall as the camera moves, and a misread seen once is only seen once.
 *
 * Thresholds are written in metres and applied in the plan's units, as the wall fit's own are
 * (scripts/floor_plan_worker.py). None of them is a measured error rate (ADR 0005 rule 5). Every number that comes out
 * is an estimate and says so.
 */
import { cameraRay, type LiftCamera } from './panoptic_lift.ts'
import type { FloorPlanEstimatedOpening, FloorPlanRoomName, FloorPlanRoomNameValue } from '../world/manifests.ts'

// ── What an opening is ───────────────────────────────────────────────────────

export type OpeningKind = 'door' | 'window'

/** Segmenter and detector names for each kind: ADE20K's first synonym, and the scanner's own vocabulary. */
const OPENING_LABELS: Readonly<Record<string, OpeningKind>> = {
  door: 'door',
  'double door': 'door',
  'sliding door': 'door',
  'screen door': 'door',
  doorway: 'door',
  window: 'window',
  windowpane: 'window',
  'window pane': 'window',
}

/** The first of a label's comma-separated synonyms, lower case: ADE20K writes "windowpane, window" and "bed ". */
export function primaryLabel(label: string): string {
  return (label.split(',')[0] ?? '').trim().toLowerCase()
}

/** The kind of opening a label names, or null. Exact names only: "screen", "cabinet door" and "windowsill" are not. */
export function openingKindOfLabel(label: string): OpeningKind | null {
  return OPENING_LABELS[primaryLabel(label)] ?? null
}

/** Lowest sighting score used. The panoptic post-processing already drops segments under 0.5. */
export const MIN_SIGHTING_SCORE = 0.5
/** Farthest a wall may be from the camera along the centre ray. */
export const MAX_OPENING_RANGE = 8
/** Lowest cosine of the angle between a ray and the wall's normal: past 75° the extent along the wall is unreliable. */
export const MIN_INCIDENCE_COS = Math.cos((75 * Math.PI) / 180)
/** How far past a wall's end a ray may land and still be on it. */
export const WALL_END_MARGIN = 0.2
/** Wall segments within this of one line, and within this angle, are one wall face. */
export const FACE_OFFSET_TOLERANCE = 0.15
export const FACE_ANGLE_TOLERANCE_DEG = 8
/** The widest gap between two segments on one line that still makes them one face: a doorway splits a wall. */
export const FACE_MAX_GAP = 3
/** Width limits. */
export const DOOR_WIDTH = { min: 0.4, max: 2.5 } as const
export const WINDOW_WIDTH = { min: 0.25, max: 4 } as const
/** A door's foot is at most this far above the floor, and its head at least this far. */
export const DOOR_MAX_FOOT = 0.5
export const DOOR_MIN_HEAD = 1.4
/** A window's middle is at least this far above the floor. */
export const WINDOW_MIN_MIDDLE = 0.6
/** Two extents are one opening when they overlap by this share of the shorter. */
export const MIN_OVERLAP_SHARE = 0.5
/** Keyframes that must see an opening. */
export const MIN_SUPPORT_FRAMES = 2
/** Keyframes counted as full support. */
export const GOOD_SUPPORT_FRAMES = 4
/**
 * How far apart two views of one end of an opening must be, as the distance their rays move along the wall for each unit
 * out from it (about 11° head on). Closer than this, a thing on the wall and one standing out from it look the same.
 */
export const MIN_PARALLAX = 0.2
/** Farthest from the wall's line, in front of it or beyond it, that the views may put an opening. */
export const MAX_STANDOFF = 0.25
/** Most the supporting extents' centres may scatter (median distance from their median). */
export const MAX_CENTRE_SCATTER = 0.35
/** Confidence under which an opening is not reported. */
export const MIN_OPENING_CONFIDENCE = 0.2
/** No estimate from camera detections is reported as certain. */
export const MAX_OPENING_CONFIDENCE = 0.95

// ── Inputs ───────────────────────────────────────────────────────────────────

export interface PlanWall {
  x1: number
  y1: number
  x2: number
  y2: number
}

export type PlanPoint = [number, number]

/** What of the plan JSON the openings are derived against. */
export interface OpeningPlan {
  walls: PlanWall[]
  rooms: Array<{ polygon: PlanPoint[] }>
  /** Floor and ceiling heights along the AR frame's up axis (the plan JSON's `floorZ` / `ceilingZ`). */
  floorZ: number
  ceilingZ: number
}

/** A keyframe the detector looked at: its AR camera and the pixel size the boxes are in. */
export interface OpeningFrame {
  file: string
  camera: LiftCamera
  width: number
  height: number
}

/** One door or window outline on one keyframe. `bboxPx` is [x0, y0, x1, y1], inclusive, image order. */
export interface OpeningSighting {
  file: string
  kind: OpeningKind
  score: number
  bboxPx: readonly [number, number, number, number]
}

/** Why a sighting, or a cluster of them, was not reported. */
export type OpeningRejection =
  | 'low-score'
  | 'no-pose'
  | 'off-wall'
  | 'grazing'
  | 'too-far'
  | 'size'
  | 'height'
  | 'single-view'
  | 'no-baseline'
  | 'off-plane'
  | 'inconsistent'
  | 'low-confidence'
  | 'overlapped'

export interface OpeningsResult {
  openings: FloorPlanEstimatedOpening[]
  /** Sightings that support a reported opening. */
  used: number
  /** Sightings not used, by reason. */
  rejected: Partial<Record<OpeningRejection, number>>
}

// ── Wall faces ───────────────────────────────────────────────────────────────

/** Collinear wall segments as one line: origin at the longest segment's first end, `u` along it. */
export interface WallFace {
  /** Index in the plan's `walls` of the longest segment on this line. */
  wall: number
  ox: number
  oy: number
  ux: number
  uy: number
  /** The extent along `u` from the origin. */
  lo: number
  hi: number
  /** The stretches of it, along `u`, that a wall segment covers. The rest is a gap, which hides nothing. */
  solid: Array<readonly [number, number]>
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * The plan's walls grouped by line. The worker's line fit stops at a gap of more than 0.3, so a wall with a doorway in
 * it arrives as two segments, and the door is between them: both are one face here. Where a room outline's edge lies on
 * a face's line, the face also covers that edge, so a door beside a corner is still on its wall. A gap so bridged may be
 * an open passage: it takes outlines, which the standoff test then keeps only if they are in its plane.
 */
export function wallFaces(plan: Pick<OpeningPlan, 'walls' | 'rooms'>): WallFace[] {
  const segments = plan.walls
    .map((w, index) => ({ w, index, length: Math.hypot(w.x2 - w.x1, w.y2 - w.y1) }))
    .filter((s) => finite(s.length) && s.length > 1e-6)
    .sort((a, b) => b.length - a.length || a.index - b.index)
  const sinTolerance = Math.sin((FACE_ANGLE_TOLERANCE_DEG * Math.PI) / 180)
  const faces: WallFace[] = []

  const alongOf = (f: WallFace, x: number, y: number) => (x - f.ox) * f.ux + (y - f.oy) * f.uy
  const offOf = (f: WallFace, x: number, y: number) => Math.abs((x - f.ox) * -f.uy + (y - f.oy) * f.ux)
  const onLine = (f: WallFace, x1: number, y1: number, x2: number, y2: number): boolean => {
    const len = Math.hypot(x2 - x1, y2 - y1)
    if (!(len > 1e-6)) return false
    const sin = Math.abs(((x2 - x1) * f.uy - (y2 - y1) * f.ux) / len)
    return sin <= sinTolerance && offOf(f, (x1 + x2) / 2, (y1 + y2) / 2) <= FACE_OFFSET_TOLERANCE
  }

  for (const { w, index, length } of segments) {
    const face = faces.find((f) => {
      if (!onLine(f, w.x1, w.y1, w.x2, w.y2)) return false
      const a = alongOf(f, w.x1, w.y1)
      const b = alongOf(f, w.x2, w.y2)
      return Math.max(f.lo - Math.max(a, b), Math.min(a, b) - f.hi) <= FACE_MAX_GAP
    })
    if (face) {
      const a = alongOf(face, w.x1, w.y1)
      const b = alongOf(face, w.x2, w.y2)
      face.lo = Math.min(face.lo, a, b)
      face.hi = Math.max(face.hi, a, b)
      face.solid.push([Math.min(a, b), Math.max(a, b)])
    } else {
      const ux = (w.x2 - w.x1) / length
      const uy = (w.y2 - w.y1) / length
      faces.push({ wall: index, ox: w.x1, oy: w.y1, ux, uy, lo: 0, hi: length, solid: [[0, length]] })
    }
  }

  for (const face of faces) {
    for (const room of plan.rooms) {
      for (let i = 0; i < room.polygon.length; i++) {
        const [x1, y1] = room.polygon[i]!
        const [x2, y2] = room.polygon[(i + 1) % room.polygon.length]!
        if (!onLine(face, x1, y1, x2, y2)) continue
        const a = alongOf(face, x1, y1)
        const b = alongOf(face, x2, y2)
        // Only an edge that touches what the walls already cover: not another room's wall on the same line.
        if (Math.max(face.lo - Math.max(a, b), Math.min(a, b) - face.hi) > FACE_MAX_GAP) continue
        face.lo = Math.min(face.lo, a, b)
        face.hi = Math.max(face.hi, a, b)
      }
    }
  }
  return faces
}

// ── Rays ─────────────────────────────────────────────────────────────────────

/** An AR session point in plan coordinates and height: (x, −z), y. The worker's `PLAN_AXES[1]`. */
export function toPlan(p: { x: number; y: number; z: number }): { u: number; v: number; h: number } {
  return { u: p.x, v: -p.z, h: p.y }
}

interface PlanRay {
  o: { u: number; v: number; h: number }
  d: { u: number; v: number; h: number }
}

function planRay(camera: LiftCamera, px: number, py: number): PlanRay | null {
  const ray = cameraRay(camera, px, py)
  return ray ? { o: toPlan(ray.origin), d: toPlan(ray.direction) } : null
}

interface Hit {
  /** Distance along the (unit) ray. */
  t: number
  /** Distance along the face from its origin. */
  along: number
  h: number
  /** Cosine of the angle between the ray and the face's normal. */
  cos: number
}

function hitFace(ray: PlanRay, face: WallFace): Hit | null {
  const nu = -face.uy
  const nv = face.ux
  const denom = ray.d.u * nu + ray.d.v * nv
  if (Math.abs(denom) < 1e-9) return null
  const t = ((face.ox - ray.o.u) * nu + (face.oy - ray.o.v) * nv) / denom
  if (!(t > 0)) return null
  const u = ray.o.u + ray.d.u * t
  const v = ray.o.v + ray.d.v * t
  return { t, along: (u - face.ox) * face.ux + (v - face.oy) * face.uy, h: ray.o.h + ray.d.h * t, cos: Math.abs(denom) }
}

// ── One sighting on one wall ─────────────────────────────────────────────────

/** A plan point in a camera's picture, in pixels, or null when it is behind the camera. */
function projectPlan(camera: LiftCamera, u: number, v: number, h: number): { px: number; py: number } | null {
  const m = camera.cameraToWorld
  // The AR frame again: plan (u, v, h) is AR (u, h, −v).
  const d = [u - m[0]![3]!, h - m[1]![3]!, -v - m[2]![3]!]
  const [x, y, z] = [0, 1, 2].map((c) => m[0]![c]! * d[0]! + m[1]![c]! * d[1]! + m[2]![c]! * d[2]!)
  if (!(z! < 0)) return null
  return { px: camera.cx + camera.flX * (x! / -z!), py: camera.cy - camera.flY * (y! / -z!) }
}

/** Pixels from the frame's edge within which an outline counts as cut off. */
const CUT_MARGIN_PX = 2
const FIT_STEPS = 40
/** Pixels by which the fitted rectangle's picture may miss a side of the box. */
const FIT_TOLERANCE_PX = 1

type Side = 'lo' | 'hi' | 'foot' | 'head'
/** An upright rectangle on a wall face. A side is `cut` when the box's edge that gave it was cut off by the frame. */
type Rectangle = Record<Side, number> & { cut: Record<Side, boolean> }

/**
 * The upright rectangle on a face whose picture the box bounds. A camera looking down or up sees a wall's verticals
 * converge, so the box's leftmost pixel is a top or a bottom corner and not the middle of a side: a ray through the
 * middle of the box's edge would make the opening too wide. So this starts from those rays and then, side by side,
 * moves the corner that bounds the box until its picture is on that bound. Null when no such rectangle fits.
 */
function fitRectangle(sighting: OpeningSighting, frame: OpeningFrame, face: WallFace): Rectangle | null {
  const [x0, y0, x1, y1] = sighting.bboxPx
  // The box is inclusive, so its far edges are one pixel on.
  const left = x0
  const right = x1 + 1
  const top = y0
  const bottom = y1 + 1
  const cx = (left + right) / 2
  const cy = (top + bottom) / 2
  const bounds = [
    { axis: 'px', sign: 1, value: left, cut: x0 <= CUT_MARGIN_PX },
    { axis: 'px', sign: -1, value: right, cut: x1 >= frame.width - 1 - CUT_MARGIN_PX },
    { axis: 'py', sign: 1, value: top, cut: y0 <= CUT_MARGIN_PX },
    { axis: 'py', sign: -1, value: bottom, cut: y1 >= frame.height - 1 - CUT_MARGIN_PX },
  ] as const
  const meet = (px: number, py: number): Hit | null => {
    const ray = planRay(frame.camera, px, py)
    return ray && hitFace(ray, face)
  }

  const first: Array<{ hit: Hit; cut: boolean }> = []
  for (const b of bounds) {
    const hit = b.axis === 'px' ? meet(b.value, cy) : meet(cx, b.value)
    if (!hit) return null
    first.push({ hit, cut: b.cut })
  }
  const pick = (key: 'along' | 'h', sign: 1 | -1) =>
    first.reduce((a, b) => (sign * b.hit[key] < sign * a.hit[key] ? b : a))
  const ends = { lo: pick('along', 1), hi: pick('along', -1), foot: pick('h', 1), head: pick('h', -1) }
  const rect: Rectangle = {
    lo: ends.lo.hit.along,
    hi: ends.hi.hit.along,
    foot: ends.foot.hit.h,
    head: ends.head.hit.h,
    cut: { lo: ends.lo.cut, hi: ends.hi.cut, foot: ends.foot.cut, head: ends.head.cut },
  }

  const project = (along: number, h: number) =>
    projectPlan(frame.camera, face.ox + face.ux * along, face.oy + face.uy * along, h)
  // Whether the wall's vertical runs up and down the picture; a camera on its side swaps what each bound measures.
  const low = project((rect.lo + rect.hi) / 2, rect.foot)
  const high = project((rect.lo + rect.hi) / 2, rect.head)
  if (!low || !high) return null
  const upright = Math.abs(high.py - low.py) >= Math.abs(high.px - low.px)

  for (let step = 0;; step++) {
    const corners: Array<{ along: 'lo' | 'hi'; height: 'foot' | 'head'; px: number; py: number }> = []
    for (const along of ['lo', 'hi'] as const) {
      for (const height of ['foot', 'head'] as const) {
        const p = project(rect[along], rect[height])
        if (!p) return null
        corners.push({ along, height, ...p })
      }
    }
    let miss = 0
    const moves: Array<{ side: Side; to: number; cut: boolean }> = []
    for (const b of bounds) {
      const corner = corners.reduce((a, c) => (b.sign * c[b.axis] < b.sign * a[b.axis] ? c : a))
      miss = Math.max(miss, Math.abs(corner[b.axis] - b.value))
      const hit = b.axis === 'px' ? meet(b.value, corner.py) : meet(corner.px, b.value)
      if (!hit) return null
      const horizontal = (b.axis === 'px') === upright
      moves.push({ side: horizontal ? corner.along : corner.height, to: horizontal ? hit.along : hit.h, cut: b.cut })
    }
    // Settled, or out of steps: good enough only if the rectangle's picture is on the box.
    if (miss <= 0.05 || step >= FIT_STEPS) return miss <= FIT_TOLERANCE_PX ? rect : null
    for (const move of moves) {
      rect[move.side] = move.to
      rect.cut[move.side] = move.cut
    }
  }
}

interface Placed {
  sighting: OpeningSighting
  face: number
  /** The camera along the face from its origin, and out from its line (signed: which side of the wall). */
  cameraAlong: number
  cameraOut: number
  lo: number
  hi: number
  loCut: boolean
  hiCut: boolean
  middleH: number
}

function placeSighting(
  sighting: OpeningSighting,
  frame: OpeningFrame,
  faces: WallFace[],
  plan: OpeningPlan,
): Placed | OpeningRejection {
  const [x0, y0, x1, y1] = sighting.bboxPx
  const centre = planRay(frame.camera, (x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2)
  if (!centre) return 'no-pose'

  // The nearest wall the centre ray lands on: a wall in front hides what is behind it.
  let best: { face: number; hit: Hit } | null = null
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i]!
    const hit = hitFace(centre, face)
    if (!hit || hit.along < face.lo - WALL_END_MARGIN || hit.along > face.hi + WALL_END_MARGIN) continue
    if (hit.h < plan.floorZ - 0.4 || hit.h > plan.ceilingZ + 0.6) continue
    if (!best || hit.t < best.hit.t) best = { face: i, hit }
  }
  if (!best) return 'off-wall'
  if (best.hit.cos < MIN_INCIDENCE_COS) return 'grazing'
  if (best.hit.t > MAX_OPENING_RANGE) return 'too-far'

  const face = faces[best.face]!
  const rect = fitRectangle(sighting, frame, face)
  if (!rect) return 'grazing'

  const limits = sighting.kind === 'door' ? DOOR_WIDTH : WINDOW_WIDTH
  const width = rect.hi - rect.lo
  // A cut-off outline is narrower than the opening, so only the upper limit says anything about it.
  if (!(width > 0) || width > limits.max || (!rect.cut.lo && !rect.cut.hi && width < limits.min)) return 'size'
  if (rect.lo < face.lo - limits.max / 2 || rect.hi > face.hi + limits.max / 2) return 'off-wall'

  const footAbove = rect.foot - plan.floorZ
  const headAbove = rect.head - plan.floorZ
  if (footAbove < -0.4 || rect.head > plan.ceilingZ + 0.6) return 'height'
  if (sighting.kind === 'door') {
    if (!rect.cut.foot && footAbove > DOOR_MAX_FOOT) return 'height'
    if (!rect.cut.head && headAbove < DOOR_MIN_HEAD) return 'height'
  } else if ((footAbove + headAbove) / 2 < WINDOW_MIN_MIDDLE) {
    return 'height'
  }

  const du = centre.o.u - face.ox
  const dv = centre.o.v - face.oy
  return {
    sighting,
    face: best.face,
    cameraAlong: du * face.ux + dv * face.uy,
    cameraOut: dv * face.ux - du * face.uy,
    lo: rect.lo,
    hi: rect.hi,
    loCut: rect.cut.lo,
    hiCut: rect.cut.hi,
    middleH: (rect.foot + rect.head) / 2,
  }
}

// ── Clusters ─────────────────────────────────────────────────────────────────

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

interface Extent {
  lo: number
  hi: number
}

function overlapShare(a: Extent, b: Extent): number {
  const shorter = Math.min(a.hi - a.lo, b.hi - b.lo)
  return shorter > 0 ? (Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo)) / shorter : 0
}

/** The cluster's extent: each end from the outlines that show it, else the farthest any cut-off one reached. */
function extentOf(members: Placed[]): Extent & { loSeen: boolean; hiSeen: boolean } {
  const los = members.filter((m) => !m.loCut).map((m) => m.lo)
  const his = members.filter((m) => !m.hiCut).map((m) => m.hi)
  return {
    lo: los.length ? median(los) : Math.min(...members.map((m) => m.lo)),
    hi: his.length ? median(his) : Math.max(...members.map((m) => m.hi)),
    loSeen: los.length > 0,
    hiSeen: his.length > 0,
  }
}

function cluster(placed: Placed[]): Placed[][] {
  // Whole outlines first, so a cluster's extent is set by outlines that show it.
  const ordered = [...placed].sort((a, b) =>
    Number(a.loCut || a.hiCut) - Number(b.loCut || b.hiCut) ||
    b.sighting.score - a.sighting.score ||
    a.sighting.file.localeCompare(b.sighting.file) ||
    a.lo - b.lo
  )
  const clusters: Placed[][] = []
  for (const p of ordered) {
    const home = clusters.find((c) => overlapShare(extentOf(c), p) >= MIN_OVERLAP_SHARE)
    if (home) home.push(p)
    else clusters.push([p])
  }
  for (let i = 0; i < clusters.length; i++) {
    for (let j = clusters.length - 1; j > i; j--) {
      if (overlapShare(extentOf(clusters[i]!), extentOf(clusters[j]!)) >= MIN_OVERLAP_SHARE) {
        clusters[i]!.push(...clusters.splice(j, 1)[0]!)
      }
    }
  }
  return clusters
}

/**
 * How far out from the wall's line the cluster's views put the thing they outline (signed), or null when the views are
 * too alike to say. A view's ray meets the wall at `along` and runs `slope` along it for each unit it runs back towards
 * the camera, so a point `out` from the wall is at `along + slope * out`, the same for every view of one point. Each
 * pair of views of one end of the outline, far enough apart, solves that for `out`; the median of the pairs is taken.
 */
function standoffOf(members: Placed[]): number | null {
  const solved: number[] = []
  let spread = 0
  for (const end of ['lo', 'hi'] as const) {
    const views = members
      .filter((m) => !m[`${end}Cut`])
      .map((m) => ({ along: m[end], slope: (m.cameraAlong - m[end]) / m.cameraOut }))
    for (let i = 0; i < views.length; i++) {
      for (let j = i + 1; j < views.length; j++) {
        const apart = views[j]!.slope - views[i]!.slope
        spread = Math.max(spread, Math.abs(apart))
        if (Math.abs(apart) >= MIN_PARALLAX / 2) solved.push((views[i]!.along - views[j]!.along) / apart)
      }
    }
  }
  return spread >= MIN_PARALLAX ? median(solved) : null
}

/** Whether a camera has the middle of an opening in its picture, in range, near enough head on, with no wall between. */
function sees(frame: OpeningFrame, faces: WallFace[], faceIndex: number, along: number, h: number): boolean {
  const face = faces[faceIndex]!
  const target = { u: face.ox + face.ux * along, v: face.oy + face.uy * along, h }
  const pixel = projectPlan(frame.camera, target.u, target.v, target.h)
  if (!pixel) return false
  const { px, py } = pixel
  // Well inside the picture: a detector is not expected to name what is at its very edge.
  if (px < frame.width * 0.05 || px > frame.width * 0.95 || py < frame.height * 0.05 || py > frame.height * 0.95) return false
  const ray = planRay(frame.camera, px, py)
  if (!ray) return false
  const distance = Math.hypot(target.u - ray.o.u, target.v - ray.o.v, target.h - ray.o.h)
  if (distance > MAX_OPENING_RANGE) return false
  for (let i = 0; i < faces.length; i++) {
    const other = faces[i]!
    const hit = hitFace(ray, other)
    if (!hit) continue
    if (i === faceIndex) {
      if (hit.cos < MIN_INCIDENCE_COS) return false
    } else if (hit.t < distance - 0.1 && other.solid.some(([lo, hi]) => hit.along >= lo && hit.along <= hi)) {
      return false
    }
  }
  return true
}

const round2 = (v: number): number => Math.round(v * 100) / 100 + 0

/**
 * The openings that the sightings support, against the plan's walls. `frames` is every keyframe the detector looked at
 * that has an AR pose, with or without a door or window on it: the ones that had an opening in view and did not name it
 * count against it. Deterministic.
 */
export function deriveOpenings(
  plan: OpeningPlan,
  frames: readonly OpeningFrame[],
  sightings: readonly OpeningSighting[],
): OpeningsResult {
  const rejected: Partial<Record<OpeningRejection, number>> = {}
  const reject = (why: OpeningRejection, n = 1) => {
    rejected[why] = (rejected[why] ?? 0) + n
  }
  const faces = wallFaces(plan)
  const byFile = new Map(frames.map((f) => [f.file, f]))

  const placed: Placed[] = []
  for (const sighting of sightings) {
    if (!(sighting.score >= MIN_SIGHTING_SCORE)) {
      reject('low-score')
      continue
    }
    const frame = byFile.get(sighting.file)
    if (!frame) {
      reject('no-pose')
      continue
    }
    const result = placeSighting(sighting, frame, faces, plan)
    if (typeof result === 'string') reject(result)
    else placed.push(result)
  }

  const candidates: Array<{ opening: FloorPlanEstimatedOpening; face: number; extent: Extent; sightings: number }> = []
  for (let faceIndex = 0; faceIndex < faces.length; faceIndex++) {
    const face = faces[faceIndex]!
    for (const kind of ['door', 'window'] as const) {
      for (const members of cluster(placed.filter((p) => p.face === faceIndex && p.sighting.kind === kind))) {
        const files = [...new Set(members.map((m) => m.sighting.file))].sort()
        if (files.length < MIN_SUPPORT_FRAMES) {
          reject('single-view', members.length)
          continue
        }
        const standoff = standoffOf(members)
        if (standoff === null) {
          reject('no-baseline', members.length)
          continue
        }
        if (Math.abs(standoff) > MAX_STANDOFF) {
          reject('off-plane', members.length)
          continue
        }
        const extent = extentOf(members)
        const whole = members.filter((m) => !m.loCut && !m.hiCut)
        const centres = (whole.length ? whole : members).map((m) => (m.lo + m.hi) / 2)
        const scatter = median(centres.map((c) => Math.abs(c - median(centres))))
        const limits = kind === 'door' ? DOOR_WIDTH : WINDOW_WIDTH
        const width = extent.hi - extent.lo
        if (scatter > MAX_CENTRE_SCATTER) {
          reject('inconsistent', members.length)
          continue
        }
        if (width < limits.min || width > limits.max) {
          reject('size', members.length)
          continue
        }

        const along = (extent.lo + extent.hi) / 2
        const middleH = median(members.map((m) => m.middleH))
        const supporting = new Set(files)
        const inView = new Set(files)
        for (const frame of frames) {
          if (!inView.has(frame.file) && sees(frame, faces, faceIndex, along, middleH)) inView.add(frame.file)
        }
        // One score per keyframe, its best: two outlines on one frame are not two views.
        const scores = files.map((f) => Math.max(...members.filter((m) => m.sighting.file === f).map((m) => m.sighting.score)))
        const confidence = Math.min(
          MAX_OPENING_CONFIDENCE,
          (scores.reduce((a, b) => a + b, 0) / scores.length) *
            Math.min(1, supporting.size / GOOD_SUPPORT_FRAMES) *
            (1 - 0.5 * (scatter / MAX_CENTRE_SCATTER)) *
            (0.4 + 0.6 * (supporting.size / inView.size)) *
            (extent.loSeen && extent.hiSeen ? 1 : 0.7),
        )
        if (confidence < MIN_OPENING_CONFIDENCE) {
          reject('low-confidence', members.length)
          continue
        }
        const point = (s: number): PlanPoint => [round2(face.ox + face.ux * s), round2(face.oy + face.uy * s)]
        const [px1, py1] = point(extent.lo)
        const [px2, py2] = point(extent.hi)
        candidates.push({
          face: faceIndex,
          extent,
          sightings: members.length,
          opening: {
            kind,
            wall: face.wall,
            offset: round2(extent.lo),
            width: round2(width),
            x1: px1,
            y1: py1,
            x2: px2,
            y2: py2,
            confidence: round2(confidence),
            supportingFrames: files,
            ...(extent.loSeen && extent.hiSeen ? {} : { widthTruncated: true }),
            estimate: true,
          },
        })
      }
    }
  }

  // One stretch of wall is one opening: a glazed door named both ways keeps the better supported name.
  candidates.sort((a, b) => b.opening.confidence - a.opening.confidence || a.face - b.face || a.extent.lo - b.extent.lo)
  const kept: typeof candidates = []
  for (const candidate of candidates) {
    if (kept.some((k) => k.face === candidate.face && overlapShare(k.extent, candidate.extent) >= MIN_OVERLAP_SHARE)) {
      reject('overlapped', candidate.sightings)
    } else {
      kept.push(candidate)
    }
  }
  kept.sort((a, b) => a.opening.wall - b.opening.wall || a.opening.offset - b.opening.offset)
  return { openings: kept.map((k) => k.opening), used: kept.reduce((n, k) => n + k.sightings, 0), rejected }
}

// ── A room name ──────────────────────────────────────────────────────────────

/** An object with a position in the AR session frame. */
export interface PlacedObject {
  label: string
  /** Null when its producer recorded none. */
  confidence: number | null
  position: { x: number; y: number; z: number }
}

/** What each object says about each kind of room. A weight of 2 or more can name a room by itself. */
export const ROOM_INDICATORS: Readonly<Record<FloorPlanRoomNameValue, Readonly<Record<string, number>>>> = {
  bedroom: { bed: 3, wardrobe: 1, nightstand: 1, pillow: 0.5 },
  kitchen: {
    stove: 3, oven: 2.5, 'kitchen island': 3, refrigerator: 2, dishwasher: 2, microwave: 1.5, counter: 1,
    countertop: 1, sink: 1, cabinet: 0.25,
  },
  bathroom: { toilet: 3, bathtub: 3, shower: 2.5, sink: 1 },
  'living room': { sofa: 2.5, fireplace: 1.5, 'coffee table': 1.5, tv: 1, armchair: 1 },
  'dining room': { 'dining table': 3, table: 0.5, chair: 0.25 },
  office: { desk: 2, computer: 1.5, monitor: 1, 'office chair': 1, 'swivel chair': 1 },
}

export const ROOM_NAMES = Object.keys(ROOM_INDICATORS) as FloorPlanRoomNameValue[]

/** Other names for an indicator: ADE20K's first synonym and common detector words. */
const OBJECT_ALIASES: Readonly<Record<string, string>> = {
  'kitchen stove': 'stove',
  couch: 'sofa',
  'television receiver': 'tv',
  television: 'tv',
  fridge: 'refrigerator',
  'bathing tub': 'bathtub',
}

/** Two sightings of one label closer than this are one object, as thing matching's radius has it. */
export const SAME_OBJECT_RADIUS = 0.75
/** Objects of one label counted towards a name: six chairs are not six times the evidence. */
export const MAX_COUNTED_PER_LABEL = 2
export const MIN_ROOM_NAME_CONFIDENCE = 0.2
export const MAX_ROOM_NAME_CONFIDENCE = 0.9

function insidePolygon(u: number, v: number, polygon: readonly PlanPoint[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!
    const [xj, yj] = polygon[j]!
    if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/**
 * A name suggested by the objects inside one room outline, or null when they name none: nothing inside that points
 * anywhere, no object strong enough on its own, or two kinds of room equally. A suggestion with a confidence, never a
 * statement of what the room is.
 */
export function suggestRoomName(
  polygon: readonly PlanPoint[],
  heights: { floorZ: number; ceilingZ: number },
  objects: readonly PlacedObject[],
): FloorPlanRoomName | null {
  const known = new Set(Object.values(ROOM_INDICATORS).flatMap((w) => Object.keys(w)))
  const distinct: Array<PlacedObject & { name: string; score: number }> = []
  const ordered = objects
    .map((o) => {
      const label = primaryLabel(o.label)
      return { ...o, name: OBJECT_ALIASES[label] ?? label, score: o.confidence ?? 0.5 }
    })
    .filter((o) => {
      if (!known.has(o.name)) return false
      const p = toPlan(o.position)
      if (![p.u, p.v, p.h].every(finite) || p.h < heights.floorZ - 0.3 || p.h > heights.ceilingZ + 0.3) return false
      return insidePolygon(p.u, p.v, polygon)
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.position.x - b.position.x)
  for (const o of ordered) {
    const same = distinct.some((d) =>
      d.name === o.name &&
      Math.hypot(d.position.x - o.position.x, d.position.y - o.position.y, d.position.z - o.position.z) <= SAME_OBJECT_RADIUS
    )
    if (!same) distinct.push(o)
  }

  const counted = new Map<string, number>()
  const used = distinct.filter((o) => {
    const n = (counted.get(o.name) ?? 0) + 1
    counted.set(o.name, n)
    return n <= MAX_COUNTED_PER_LABEL
  })

  const scored = ROOM_NAMES.map((name) => {
    const weights = ROOM_INDICATORS[name]
    const matches = used.filter((o) => weights[o.name] !== undefined)
    return {
      name,
      matches,
      total: matches.reduce((sum, o) => sum + weights[o.name]! * Math.max(0, Math.min(1, o.score)), 0),
      strong: matches.some((o) => weights[o.name]! >= 2),
    }
  }).sort((a, b) => b.total - a.total)

  const best = scored[0]!
  const all = scored.reduce((sum, s) => sum + s.total, 0)
  if (!best.strong || !(best.total > (scored[1]?.total ?? 0))) return null
  const confidence = Math.min(MAX_ROOM_NAME_CONFIDENCE, (best.total / all) * Math.min(1, best.total / 4))
  if (confidence < MIN_ROOM_NAME_CONFIDENCE) return null
  return {
    name: best.name,
    confidence: round2(confidence),
    objects: [...new Set(best.matches.map((o) => o.name))].sort(),
    estimate: true,
  }
}
