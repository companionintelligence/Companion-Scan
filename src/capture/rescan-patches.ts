import type { ScenePlane, Vec3 } from '../world/types.ts'
import type { Pose } from '../ar/provider.ts'
import { cross, dot, isUsablePose, length, normalize, planeNormal, pointInPolygon, poseApply, poseInverseApply, rotateInverse, sub } from '../ar/scene-geometry.ts'
import { projectToFrame, type FramePixel, type ProjectableFrame } from '../shared/frame-projection.ts'
import { blockedByDepth, type CoverageDepth } from './coverage-depth.ts'

export type PhotoLens = ProjectableFrame & { grid?: CoverageDepth, requested?: number, index?: number }

export interface RescanPatch {
  key: string
  label: string
  point: Vec3
  planeId: string
  epoch: number
  run: string
  /** Last request begun before guidance, including photos awaiting upload. */
  since: number
  /** A previous clear view for parallax, or an obstructed view to look around. */
  origin?: Vec3
  need: 'frame' | 'angle' | 'obstructed'
}

export interface PatchSource {
  /** Pin an inset on the named surface as soon as the runtime maps it. */
  locate?(label: string, since: number): RescanPatch | undefined
  choose(skip: ReadonlySet<string>): RescanPatch | undefined
  check(patch: RescanPatch): { title: string, detail: string, done?: boolean, changed?: boolean, repeatedBlock?: boolean, evidence?: 'image' | 'angles' | 'depth', photo?: number }
}

// Intersect the open segment with each mapped polygon, in its local XZ
// plane. A partition between the camera and a far wall can project onto
// exactly the same pixel. Do not let two such projections clear the task.
function hidden(origin: Vec3, point: Vec3, planes: readonly ScenePlane[]) {
  for (const plane of planes) {
    const b = poseInverseApply(plane.pose, point)
    if (Math.abs(b.y) <= .05) continue // the target's own surface or a seam
    const a = poseInverseApply(plane.pose, origin)
    if (a.y*b.y >= 0 || Math.abs(a.y) <= .05) continue
    const t = a.y / (a.y-b.y)
    if (pointInPolygon(a.x+t*(b.x-a.x), a.z+t*(b.z-a.z), plane.polygon)) return true
  }
  return false
}

// A photo projection alone says nothing about depth. Never use an invalid
// registered sample to explain away a known obstruction or claim depth.
function sighting(lens: PhotoLens, target: Vec3, planes: readonly ScenePlane[], pin?: {surface: ScenePlane, key: string}) {
  const hit = projectToFrame(lens, target, { farM: 16 })
  if (!hit) return
  const x = hit.u / lens.intrinsics.width, y = hit.v / lens.intrinsics.height
  if (Math.min(x, y, 1-x, 1-y) <= .06) return
  const grid = lens.grid
  if (!grid) return hidden(lens.pose.position, target, planes) ? 'hidden' : 'image'
  if (blockedByDepth(grid, x, y, hit.depthM)) return 'blocked'
  if (pin && grid.focus) {
    if (grid.focus.key !== pin.key || Math.floor(x*grid.focus.width) !== grid.focus.x ||
        Math.floor(y*grid.focus.height) !== grid.focus.y) return 'uncertain'
    return surfaceSighting(grid.focus,grid.lens,lens.pose,hit,pin.surface)
  }
  const cell = Math.floor(y * grid.height) * grid.width + Math.floor(x * grid.width)
  if (grid.mixed[cell >> 3]! & (1 << (cell & 7))) return 'uncertain'
  const mm = grid.farthest[cell]
  if (!mm || Math.abs(mm / 1000 - hit.depthM) > Math.max(.15, .06 * hit.depthM)) return 'uncertain'
  return 'supported'
}

// A sloping wall can span a large depth range in one coarse cell. Require
// all 25 native samples to match the mapped plane along their own rays.
// No plane fitting from these pixels, hole filling or average across edges.
function surfaceSighting(focus: NonNullable<CoverageDepth['focus']>, k: CoverageDepth['lens'],
  camera: Pose, hit: FramePixel, plane: ScenePlane) {
  const normal = planeNormal(plane.pose)
  const n = rotateInverse(camera.rotation, normal)
  const distance = dot(normal, sub(plane.pose.position,camera.position))
  function expected(u: number,v: number) {
    const divisor = n.x*(u-k.cx)/k.fx + n.y*(k.cy-v)/k.fy - n.z
    return Math.abs(divisor) > .05 ? distance/divisor : NaN
  }
  const matches = (m: number, z: number) =>
    m >= .12 && m <= 16 && z >= .12 && z <= 16 && Math.abs(m-z) <= Math.max(.025, .01*z)
  if (!matches(hit.depthM,expected(hit.u,hit.v))) return 'uncertain'
  let supported = true, foreground = true
  for (let b=-2; b<=2; b++) for (let a=-2; a<=2; a++) {
    const u = (focus.x+a+.5)*k.width/focus.width, v = (focus.y+b+.5)*k.height/focus.height
    const m = focus.mm[(b+2)*5+a+2]! / 1000, z = expected(u,v)
    if (!matches(m,z)) supported = false
    // The foreground diagnosis also needs all 25 rays. A hole, edge or
    // modest calibration residual should remain "depth unclear".
    if (!(m >= .12 && z <= 16 && z-m > Math.max(.05,.02*z))) foreground = false
  }
  return supported ? 'supported' : foreground ? 'blocked' : 'uncertain'
}

function photoNumber(lens: PhotoLens) {
  return lens.index !== undefined && Number.isSafeInteger(lens.index) && lens.index >= 0 ? lens.index + 1 : undefined
}

// A real change of viewpoint around this point. A forward step, turn in
// place or long hop between rooms is insufficient even if both cameras see it.
function sideView(point: Vec3, origin: Vec3, other: Vec3) {
  const shift = sub(other, origin)
  const a = normalize(sub(point, origin)), b = normalize(sub(point, other))
  return !!a && !!b && length(shift) <= 1 && length(cross(a, shift)) >= .30 &&
    dot(a, b) > 0 && length(cross(a, b)) >= Math.sin(3 * Math.PI / 180)
}

const labels = new Set(['wall', 'floor', 'ceiling', 'table', 'desk', 'counter', 'shelf'])
function usable(p: ScenePlane, epoch: number) {
  return !!p.id && (p.epoch ?? 0) === epoch && !!p.semanticLabel && labels.has(p.semanticLabel) &&
    isUsablePose(p.pose) && Number.isFinite(p.areaM2) && p.areaM2 > .25 && p.polygon?.length >= 3
}

function contains(plane: ScenePlane, point: Vec3) {
  const local = poseInverseApply(plane.pose, point)
  return Math.abs(local.y) <= .05 && pointInPolygon(local.x, local.z, plane.polygon)
}

// The same four inset samples as RoomPhotoViews. For an L-shaped room
// interpolation may fall outside the polygon. Never ask for that spot.
function* candidates(plane: ScenePlane) {
  let cx = 0, cz = 0
  const n = plane.polygon.length
  for (const [x,z] of plane.polygon) { cx += x/n; cz += z/n }
  for (let i = 0; i < Math.min(n, 4); i++) {
    const [u,v] = plane.polygon[Math.floor(i*n/Math.min(n, 4))]
    const x = .4*cx + .6*u, z = .4*cz + .6*v
    if (pointInPolygon(x, z, plane.polygon))
      yield { key: JSON.stringify([plane.id, plane.semanticLabel, i]), point: poseApply(plane.pose, { x, y: 0, z }) }
  }
}

// Derive the live cue in camera coordinates. Only acknowledged camera
// images below can advance the goal. Aiming at the patch is never enough.
function cue(pose: Pose | null, patch: RescanPatch) {
  if (!pose || !isUsablePose(pose)) return 'Hold still to find the spot.'
  const { x, y, z } = poseInverseApply(pose, patch.point)
  if (z >= 0 && Math.abs(y) < .85 * Math.hypot(x, y, z))
    return Math.abs(x) < .12 * Math.hypot(x, y, z) ? 'Turn around slowly.' : x < 0 ? 'Turn left slowly.' : 'Turn right slowly.'
  if (Math.max(Math.abs(x), Math.abs(y)) > -.18*z)
    return Math.abs(x) > Math.abs(y) ? x < 0 ? 'Turn left slowly.' : 'Turn right slowly.'
      : y < 0 ? 'Tilt down slowly.' : 'Tilt up slowly.'
  if (patch.origin && length(sub(patch.origin, pose.position)) > 1) return 'Return near the first view if clear.'
  if (patch.origin && !sideView(patch.point, patch.origin, pose.position)) return 'If clear, step to the side.'
  return 'Hold steady on this spot.'
}

/** The caller supplies only sharp, acknowledged metric lenses in this tracking frame. */
export function rescanPatches(
  planes: readonly ScenePlane[], lenses: readonly PhotoLens[], epoch: number, run: string,
  requested: number, pose: Pose | null,
): PatchSource {
  // Evaluate occlusion lazily. Most ticks have no active guide.
  let solids: ScenePlane[] | undefined
  const surfaces = () => solids ??= planes.slice(0, 64).filter(p => usable(p, epoch))
  return {
    locate(label, since) {
      // Pin once. Prefer a recently photographed inset, then the one
      // nearest the camera axis. Camera motion must never move the goal.
      let best: RescanPatch | undefined
      let score = -Infinity
      const recent = lenses.slice(-4).filter(lens => (lens.requested ?? 0) > since)
      for (const plane of planes.slice(0, 64)) {
        if (!usable(plane, epoch) || plane.semanticLabel !== label) continue
        for (const { key, point } of candidates(plane)) {
          const local = pose && isUsablePose(pose) ? poseInverseApply(pose, point) : null
          const facing = local ? -local.z / Math.max(length(local), .001) : 0
          const views = recent.map(lens => sighting(lens, point, surfaces()))
          const rank = facing + (views.includes('supported') ? 6 : views.includes('blocked') || views.includes('hidden') ? -3 :
            views.includes('image') ? 3 : 0)
          if (rank <= score) continue
          best = { key, point, epoch, run, label, planeId: plane.id, since, need: 'frame' }
          score = rank
        }
      }
      return best
    },
    choose(skip) {
      let angle: RescanPatch | undefined
      for (const plane of planes.slice(0, 64)) {
        if (!usable(plane, epoch)) continue
        for (const { key, point } of candidates(plane)) {
          if (skip.has(key)) continue
          let first: Vec3 | undefined, blocked: Vec3 | undefined, enough = false
          for (const lens of lenses) {
            const seen = sighting(lens, point, surfaces())
            if (!seen || seen === 'hidden') continue
            if (seen === 'blocked') { blocked = lens.pose.position; continue }
            if (seen === 'uncertain') continue
            if (seen === 'supported' || (first && sideView(point, first, lens.pose.position))) {
              enough = true
              break
            }
            first ??= lens.pose.position
          }
          if (enough) continue
          const base = { key, point, epoch, run, label: plane.semanticLabel!, planeId: plane.id, since: requested }
          if (!first) return { ...base, need: blocked ? 'obstructed' : 'frame', origin: blocked }
          angle ??= { ...base, need: 'angle', origin: first }
        }
      }
      return angle
    },
    check(target) {
      const plane = planes.find(p => p.id === target.planeId)
      if (target.run !== run || target.epoch !== epoch || !plane || !usable(plane, epoch) ||
          plane.semanticLabel !== target.label || !contains(plane, target.point)) {
        return { title: 'Room map changed', detail: 'Skip to pick a new spot.', changed: true }
      }
      let blocked = target.need === 'obstructed' ? target.origin : undefined
      let unsure = false, obstructed = false
      let obstruction: PhotoLens | undefined, failed: PhotoLens | undefined
      let repeatedBlock = false, repeatedFailure = false
      let first: PhotoLens | undefined, second: PhotoLens | undefined
      // The anchor view can itself become occluded as the room map grows.
      const anchor = target.need === 'angle' && target.origin && !hidden(target.origin, target.point, surfaces())
        ? target.origin : undefined
      for (const lens of lenses) {
        if (lens.requested === undefined || !Number.isSafeInteger(lens.requested) || lens.requested <= target.since) continue
        if (lens.grid?.focus && lens.grid.focus.key !== target.key) continue
        const seen = sighting(lens, target.point, surfaces(), {surface:plane, key:target.key})
        if (!seen) continue
        if (seen === 'hidden' || seen === 'blocked' || seen === 'uncertain') {
          const separate = (prior: PhotoLens) => prior.requested !== lens.requested &&
            sideView(target.point, prior.pose.position, lens.pose.position)
          failed ??= lens
          if (separate(failed)) repeatedFailure = true
          if (seen !== 'uncertain') {
            obstruction ??= lens
            if (separate(obstruction)) repeatedBlock = true
          }
        }
        if (seen === 'hidden') { obstructed = true; continue }
        if (seen === 'blocked') { blocked ??= lens.pose.position; continue }
        if (seen === 'uncertain' || (blocked && seen !== 'supported')) { unsure = true; continue }
        if (blocked && !sideView(target.point, blocked, lens.pose.position)) continue
        if (anchor && !sideView(target.point, anchor, lens.pose.position)) continue
        // A registered sample outweighs projections, even if its upload
        // arrived later. Do not lose a new occlusion behind an old photo.
        if (seen === 'supported') return {
          title: target.need === 'angle' ? 'Second angle saved' : 'Photo saved',
          detail: target.label + ' · Photo and depth agree', done: true, evidence: 'depth', photo: photoNumber(lens),
        }
        if (anchor || (first && first.requested !== lens.requested && sideView(target.point, first.pose.position, lens.pose.position)))
          second ??= lens
        first ??= lens
      }
      if (repeatedBlock || (repeatedFailure && (!second || blocked))) return {
        title: 'Try another angle or skip.',
        detail: target.label + (repeatedBlock ? ' · View blocked twice' : ' · Depth unclear'),
        ...(repeatedBlock ? { repeatedBlock: true } : {}),
      }
      if (second && !blocked) return {
        title: 'Second angle saved',
        detail: target.label + ' · In frame, depth unverified',
        done: true, evidence: 'angles', photo: photoNumber(second),
      }
      if (first && !blocked) return {
        title: cue(pose, { ...target, origin: first.pose.position }),
        detail: target.label + ' · Need side view',
        evidence: 'image', photo: photoNumber(first),
      }
      const reason = unsure ? 'Depth unclear' : blocked || obstructed ? 'View blocked' : anchor ? 'Need side view' : 'Need photo'
      return { title: cue(pose, blocked ? { ...target, origin: blocked } : target), detail: target.label + ' · ' + reason }
    },
  }
}
