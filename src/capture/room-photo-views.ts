import { projectToFrame } from '../shared/frame-projection.ts'
import { openingAt, rescanPatches, secondAngleHint, type PhotoLens } from './rescan-patches.ts'
import type { ScenePlane } from '../world/types.ts'
import { blockedByDepth, type CoverageDepth } from './coverage-depth.ts'
import { motionBlurLimitPx } from './frame-image.ts'
import { ViewArc, usableLens, type ArcLens, type ArcProgress } from './view-arc.ts'
import type { Pose } from '../ar/provider'
import type { ScaleMode } from '../world/scale-mode'

/** Acknowledged frame metadata only. A pose, a queued upload and a measured plane are different evidence. */
export interface AcceptedView {
  /** Zero-based saved keyframe index. The editor displays this plus one. */
  index?: number
  /** Local camera request order. Present only on a live acknowledgement. */
  requested?: number
  pose: Pose
  epoch: number
  arRunId?: string
  scaleMode?: ScaleMode
  capturedAt?: number
  intrinsics?: ArcLens
  motionBlurPx?: number
  coverageDepth?: CoverageDepth
}

type Band = 'down' | 'up' | 'level'
type Ray = { x: number, y: number, z: number }
type Sample = { ray: Ray, position: Pose['position'] }
export type PhotoStep = Band | 'side' | 'landmark' | 'steady' | 'shallow' | 'arc' | 'surface'
export interface PhotoGuide {
  next: PhotoStep | null
  arc?: ArcProgress
  object?: boolean
  /** A measured surface outside every acknowledged photo crop in this segment. */
  framingHint?: string
  turn?: 'left' | 'right'
  /** Current tracking epoch. Eight headings, plus two upward and two downward views. */
  count: Record<Band, number>
}

const STEEP = Math.sin(35 * Math.PI / 180)
const LEVEL = Math.sin(20 * Math.PI / 180)
const TURN = Math.cos(25 * Math.PI / 180)
const STEP_M = 0.30
const OVERLAP = Math.cos(20 * Math.PI / 180)
const dot = (a: Ray, b: Ray) => a.x*b.x + a.y*b.y + a.z*b.z

/** Avoid treating a camera roll, yaw at the zenith, or a repeated JPEG as a new view. */
function direction(pose: Pose): Ray | null {
  const { x, y, z, w } = pose.rotation
  const norm = x*x + y*y + z*z + w*w
  if (!Number.isFinite(norm) || norm < .25 || norm > 2.25 ||
      ![pose.position.x, pose.position.y, pose.position.z].every(Number.isFinite)) return null
  return {
    x: -2 * (x*z + w*y) / norm,
    y: 2 * (w*x - y*z) / norm,
    z: 2 * (x*x + y*y) / norm - 1,
  }
}

/** A step across a view gives parallax. A pan or a step straight towards a wall does not. */
function sideways(a: Sample, b: Sample): boolean {
  if (dot(a.ray, b.ray) < OVERLAP) return false
  const dx = b.position.x - a.position.x
  const dz = b.position.z - a.position.z
  // Keep the pair local. A similar heading across the room can see very different surfaces.
  if (Math.hypot(dx, b.position.y - a.position.y, dz) > 1) return false
  const x = a.ray.x + b.ray.x, z = a.ray.z + b.ray.z
  const lateral = Math.abs(dx*z - dz*x)
  return lateral >= STEP_M * Math.hypot(x, z) && lateral >= Math.abs(dx*x + dz*z)
}

/** The object walk's own line: the arc's first ask, and the coach's while no photo guide runs (src/capture/coach.ts). */
export const OBJECT_ARC_HINT = 'If clear, move slowly around one object. Keep it centered.'

export function viewHint(guide: PhotoGuide, headset: boolean): string | null {
  switch (guide.next) {
    case 'surface': return guide.framingHint ?? 'Check the room edges from another angle.'
    case 'down': return guide.count.down
      ? 'If clear, move to one side. Stop and look down at the same floor edge.'
      : 'Tilt down. Include the floor beside furniture.'
    case 'up': return guide.count.up
      ? 'From another spot, trace another ceiling edge.'
      : 'Tilt up. Trace the ceiling edge.'
    case 'arc':
      if (guide.arc?.retry) return 'View lost. Center the object and start a slow arc again.'
      if (guide.arc?.correction === 'slower') return 'Slow down. Pause briefly at each angle.'
      if (guide.arc?.correction === 'wider') return 'If clear, move farther sideways. Keep it centered.'
      if (guide.arc?.correction === 'center') return 'Keep the same spot centered as you move around it.'
      if (guide.arc?.resample) return 'If clear, take smaller steps around it. Keep it centered.'
      if (guide.arc?.views === 7) return 'Keep it centered. Move a little farther around it if clear.'
      return OBJECT_ARC_HINT
    case 'level': return guide.turn
      ? 'Turn ' + guide.turn + ' slowly. Overlap each view.'
      : guide.count.level
      ? 'Turn slowly along the walls. Overlap each view.'
      : headset ? 'Look straight across the furniture.' : 'Hold the phone level near waist height.'
    case 'shallow': return 'Tilt down slightly. Follow the edges of furniture.'
    case 'steady': return 'Pause on a doorway or corner, then turn slowly.'
    case 'landmark': return 'Face a side wall. Pause at a doorway or corner.'
    case 'side': return 'If clear, step sideways. Keep the same corner in view.'
    case null: return null
  }
}

// An eighth candidate may still need another angle. Do not leave the HUD at 7/8 forever.
export function arcLabel(arc: ArcProgress): string {
  if (arc.correction === 'slower') return 'Object arc · Too fast'
  if (arc.correction === 'wider') return 'Object arc · Too narrow'
  if (arc.correction === 'center') return 'Object arc · Recenter'
  return arc.resample ? 'Object arc · More angles' : `Object arc · ${arc.views}/8 views`
}

/** How far a room walk's photo angles are: 5 of 12. Null for an object walk, whose arc counts its own. */
export function viewProgress({ count, object }: PhotoGuide): { done: number, total: number } | null {
  if (object) return null
  const done = Math.min(2, count.down) + Math.min(8, count.level) + Math.min(2, count.up)
  return { done, total: 12 }
}

export function viewSummary({ count, arc, object }: PhotoGuide): string {
  const progress = arc ? arcLabel(arc) : ''
  if (object) return progress
  return `Photo angles · Down ${count.down}/2 · Level ${count.level}/8 · Up ${count.up}/2` + (progress ? ` · ${progress}` : '')
}

// Similar poses can see different surfaces. Count changes that exceed the foreground test's
// tolerance, including holes. Keep the depth penalty bounded so it cannot dominate a large turn.
function depthChange(a?: CoverageDepth, b?: CoverageDepth): number {
  if (a === b) return 0
  if (!a || !b || a.width !== b.width || a.height !== b.height) return 1
  let changed = 0
  for (let i=0; i<a.farthest.length; i++) {
    const x = a.farthest[i], y = b.farthest[i]
    if (x === y) continue
    if (!x || !y || Math.abs(x-y) > Math.max(150,.06*Math.max(x,y))) changed++
  }
  return changed / a.farthest.length
}

// Preserve the first and latest views. Compare older views both to their neighbor and to the
// incoming pose, so returning to an earlier position can replace a redundant view in one pass.
function evictionIndex(lenses: PhotoLens[], incoming: PhotoLens) {
  let best = Infinity, remove = 1
  function consider(i: number, other: PhotoLens) {
    const lens = lenses[i]
    const { position: p, rotation: r } = lens.pose
    const { position: q, rotation: s } = other.pose
    const distance = (p.x-q.x)**2+(p.y-q.y)**2+(p.z-q.z)**2
    const delta = distance + 1 - Math.min(1, Math.abs(r.x*s.x + r.y*s.y + r.z*s.z + r.w*s.w))
    if (delta >= best) return
    // A completely different depth grid counts as up to half a metre of lateral displacement.
    const score = delta + .25 * depthChange(lens.grid, other.grid)
    if (score < best) { best = score; remove = i }
  }
  for (let i=1; i<lenses.length && best>0; i++) {
    consider(i, lenses[i-1])
    consider(i, incoming)
  }
  return remove
}

/**
 * A small, bounded walk guide, independent of room planes and the quality verdict.
 * The directions are a prompt to get useful overlap, never an estimate
 * of how much of a surface the photos actually see.
 */
export class RoomPhotoViews {
  private lenses: PhotoLens[] = []
  private freshLens = false
  // Once a sampled target was actually in a usable view, thinning the camera
  // history must not make it disappear. A changed target must earn its own hit.
  private readonly seenTargets = new Set<string>()
  private readonly missedTargets = new Map<string,boolean>()
  private epoch = -1
  private run: string | null = null
  private samples: Record<'down' | 'up', Sample[]> = { down: [], up: [] }
  private headings = new Set<number>()
  private firstHeading = 0
  private lastSector = 0
  private arc = new ViewArc()
  private shallow = false
  private recent: Sample[] = []
  private metric = false
  private shifted = false
  private blurred = false
  private acceptedPhotos = 0
  private lastAcceptedAt = 0

  reset(): void {
    this.acceptedPhotos = 0
    this.lastAcceptedAt = 0
    this.lenses = []
    this.freshLens = false
    this.seenTargets.clear()
    this.missedTargets.clear()
    this.epoch = -1
    this.run = null
    this.samples = { down: [], up: [] }
    this.headings.clear()
    this.arc = new ViewArc()
    this.shallow = false
    this.recent = []
    this.metric = this.shifted = this.blurred = false
  }

  /** Acknowledgements on the local clock. A blurry upload counts as saved,
   * though it cannot provide evidence for a particular surface. */
  receipts(epoch: number, run: string | null, now = performance.now()) {
    const acceptedPhotos = epoch === this.epoch && run === this.run ? this.acceptedPhotos : 0
    return { acceptedPhotos, lastAcceptedAgeMs: acceptedPhotos ? Math.max(0, Math.round(now - this.lastAcceptedAt)) : null }
  }

  accept(frame: AcceptedView, currentEpoch: number, run: string | null, now = performance.now()): void {
    if (!Number.isSafeInteger(frame.epoch) || frame.epoch < 0 || frame.epoch !== currentEpoch ||
        (frame.arRunId ?? null) !== run) return
    if (this.epoch !== currentEpoch || this.run !== run) {
      this.reset()
      this.epoch = currentEpoch
      this.run = run
    }
    this.freshLens = false
    this.acceptedPhotos++
    this.lastAcceptedAt = now
    const ray = direction(frame.pose)
    const edge = frame.intrinsics && Math.max(frame.intrinsics.width, frame.intrinsics.height)
    // After retries the uploader may have sent a blurry fallback. Never credit it as a sharp view.
    this.blurred = !!(ray && frame.motionBlurPx !== undefined && edge &&
      !(frame.motionBlurPx >= 0 && frame.motionBlurPx <= motionBlurLimitPx(edge)))
    if (!ray || this.blurred) {
      this.arc.interrupt()
      return
    }
    const sample = { ray, position: { ...frame.pose.position } }
    // Headings describe camera angles only. Arbitrary 8th Wall units cannot confirm a step.
    const metric = frame.scaleMode === 'native-metric' || frame.scaleMode === 'webxr-metric'
    if (metric && frame.intrinsics && usableLens(frame.intrinsics)) {
      const grid = frame.coverageDepth
      const registered = grid && grid.lens.width === frame.intrinsics.width && grid.lens.height === frame.intrinsics.height
      const lens: PhotoLens = {
        pose: { position: sample.position, rotation: { ...frame.pose.rotation } },
        intrinsics: { ...frame.intrinsics, ...(registered ? grid.lens : {}) },
        requested: frame.requested,
        index: frame.index,
        ...(registered ? { grid } : {}),
      }
      if (this.lenses.length >= 128) this.lenses.splice(evictionIndex(this.lenses, lens), 1)
      this.missedTargets.clear()
      this.lenses.push(lens)
      this.freshLens = true
    }
    this.arc.accept(frame.pose, ray, metric, frame.capturedAt, frame.intrinsics)
    if (Math.abs(ray.y) >= STEEP) {
      const bucket = ray.y < 0 ? this.samples.down : this.samples.up
      const first = bucket[0]
      if (!first) bucket.push(sample)
      else if (bucket.length === 1) {
        const moved = Math.hypot(sample.position.x - first.position.x, sample.position.z - first.position.z)
        if (metric ? moved >= STEP_M : dot(first.ray, ray) <= TURN) bucket.push(sample)
      }
    }
    if (Math.abs(ray.y) <= LEVEL) {
      const heading = Math.atan2(ray.x, -ray.z)
      if (!this.headings.size) this.firstHeading = heading
      this.lastSector = Math.round((heading - this.firstHeading) * 4 / Math.PI) & 7
      this.headings.add(this.lastSector)
    }
    // Furniture edges are often occluded in both the level and steep floor passes.
    if (ray.y >= -0.5 && ray.y <= -0.20) this.shallow = true
    if (metric) {
      this.metric = true
      // A steep floor pass cannot supply the second angle on furniture.
      if (!this.shifted && Math.abs(ray.y) <= .5) {
        this.shifted = this.recent.some(previous => sideways(previous, sample))
        if (this.shifted) this.recent = []
        else {
          this.recent.push(sample)
          if (this.recent.length > 16) this.recent.shift()
        }
      }
    }
  }

  /** Live only. Stale receipts, retries out of order and unknown scale cannot direct a step. */
  secondAngle(planes: readonly ScenePlane[] | undefined, epoch: number, run: string | null, pose: Pose, now = performance.now()) {
    if (!planes || !run || this.epoch !== epoch || this.run !== run || !this.freshLens || this.blurred ||
        !(now >= this.lastAcceptedAt && now-this.lastAcceptedAt <= 5000)) return
    const latest = this.lenses.at(-1)?.requested
    if (latest === undefined || !Number.isSafeInteger(latest) || latest < 0 ||
        this.lenses.some(l => (l.requested ?? -1) > latest)) return
    return secondAngleHint(planes, this.lenses, epoch, pose)
  }

  /** Only this walk's metric, accepted images may support a specific patch. */
  patches(planes: readonly ScenePlane[] | undefined, epoch: number, run: string | null, requested: number, pose: Pose | null) {
    if (!planes || !run || this.epoch !== epoch || this.run !== run || !this.lenses.length) return
    return rescanPatches(planes, this.lenses, epoch, run, requested, pose)
  }

  /** Framing hint. Registered depth can veto an occluded view, but cannot prove completeness. */
  missingSurface(planes: readonly ScenePlane[] | undefined, epoch: number, run: string | null) {
    if (this.epoch !== epoch || this.run !== run || !this.lenses.length || !planes) return
    let hint: string | undefined
    let wall = 0
    for (const p of planes.slice(0, 64)) {
      if ((p.epoch ?? 0) !== epoch || !Number.isFinite(p.areaM2) || !(p.areaM2 > .25) || p.outline.length < 3 || !p.semanticLabel) continue
      const label = p.semanticLabel
      if (!['floor','ceiling','wall','table','desk','counter','shelf'].includes(label)) continue
      if (label === 'wall') wall++
      const center = { x:0, y:0, z:0 }
      const n = p.outline.length
      for (const [x,y,z] of p.outline) {
        center.x += x/n
        center.y += y/n
        center.z += z/n
      }
      if (!Object.values(center).every(Number.isFinite)) continue
      for (let i=0; i<4; i++) {
        const corner = p.outline[Math.floor(n*i/4)]
        const target = { x:.4*center.x+.6*corner[0], y:.4*center.y+.6*corner[1], z:.4*center.z+.6*corner[2] }
        if (openingAt(planes,epoch,p,target)) continue
        const key = [label,target.x,target.y,target.z].join('/')
        if (this.seenTargets.has(key)) continue
        let obstructed = this.missedTargets.get(key) ?? false
        if (!this.missedTargets.has(key) && this.lenses.some(lens => {
          const hit = projectToFrame(lens,target,{ farM: 16 })
          if (!hit) return false
          const x = hit.u/lens.intrinsics.width, y = hit.v/lens.intrinsics.height
          if (Math.min(x,y,1-x,1-y) <= .06) return false
          if (lens.grid && blockedByDepth(lens.grid, x, y, hit.depthM)) {
            obstructed = true
            return false
          }
          return true
        })) {
          if (this.seenTargets.size >= 1024) this.seenTargets.delete(this.seenTargets.values().next().value!)
          this.seenTargets.add(key)
          continue
        }
        if (this.missedTargets.size < 1024) this.missedTargets.set(key,obstructed)
        if (hint) continue
        const pos = this.lenses.at(-1)!.pose.position
        const high = target.y > pos.y+.55, low = target.y < pos.y-.55
        const name = label === 'wall' ? 'wall '+wall : 'the '+label
        hint = obstructed ? 'Part of '+name+' is hidden. If clear, try a side view.'
          : 'Aim ' + (high ? 'up ' : low ? 'down ' : '') + 'at '+name+'. Overlap the edge.'
      }
    }
    return hint
  }

  private turn(): PhotoGuide['turn'] {
    if (!this.metric || !this.headings.size) return undefined
    for (let i = 1; i <= 4; i++) {
      if (!this.headings.has((this.lastSector + i) & 7)) return 'right'
      if (!this.headings.has((this.lastSector - i) & 7)) return 'left'
    }
    return undefined
  }

  guide(epoch: number, run: string | null, object = false, planes?: readonly ScenePlane[]): PhotoGuide | null {
    if (this.epoch < 0 || this.epoch !== epoch || this.run !== run) return null
    const count = { down: this.samples.down.length, level: this.headings.size, up: this.samples.up.length }
    const arc = this.arc.progress()
    if (!object && this.blurred) return { next: 'steady', count, ...(arc ? { arc } : {}) }
    if (!arc && (object || !(count.level || count.up || count.down || this.shallow))) return null
    const framingHint = object ? undefined : this.missingSurface(planes, epoch, run)
    const status = { count, ...(arc ? { arc } : {}), ...(framingHint ? { framingHint } : {}) }
    const next = arc && !arc.complete ? 'arc' : null
    if (object) return { ...status, next, object }
    // Get one of each before asking for a second angle, so a short walk still sees both ends of the room.
    if (!count.down) return { next: 'down', ...status }
    if (!count.up) return { next: 'up', ...status }
    // A straight pass can collect many frames but no parallax. Facing a side
    // wall makes the next step useful even in a narrow passage. After turning,
    // suggest an overlapping side view before continuing the wall sweep.
    if (this.recent.length >= 4 && count.level > 0 && count.level <= 4) {
      const start = this.recent[this.recent.length - 4], end = this.recent[this.recent.length - 1]
      const dx = end.position.x - start.position.x, dz = end.position.z - start.position.z
      if (dot(start.ray, end.ray) >= OVERLAP && Math.abs(dx * end.ray.x + dz * end.ray.z) >= STEP_M)
        return { next: 'landmark', ...status }
      return { next: 'side', ...status }
    }
    if (count.level < 8) return { next: 'level', turn: this.turn(), ...status }
    if (this.metric && !this.shifted) return { next: 'side', ...status }
    if (count.down < 2) return { next: 'down', ...status }
    if (count.up < 2) return { next: 'up', ...status }
    if (!this.shallow) return { next: 'shallow', ...status }
    // A full sweep of camera directions can still miss a measured surface.
    // Give it priority over an optional object arc, even after a completed arc.
    return { next: framingHint ? 'surface' : next, ...status }
  }
}
