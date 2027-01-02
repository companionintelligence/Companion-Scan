import type { ScenePlane, Vec3 } from '../world/types.ts'
import type { Pose } from '../ar/provider.ts'
import { add, scale, rotate, cross, dot, isUsablePose, length, normalize, planeNormal, pointInPolygon, poseApply, poseInverseApply, rotateInverse, sub } from '../ar/scene-geometry.ts'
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
  /** A user-selected camera ray requires focused samples for depth evidence. */
  aimed?: true
  /** A coherent disagreement in the previous depth grid. Only fresh focused depth can clear it. */
  fitReview?: true
  /** A distinct wall spot requires new focused depth after an explicit skip. */
  nearby?: true
  otherWall?: true
  need: 'frame' | 'angle' | 'obstructed'
}

export interface PatchSource {
  /** Explicit "this wall" requests use the camera axis and never a nearby inset. */
  aim?(label: string, since: number): RescanPatch | undefined
  /** Pin an inset on the named surface as soon as the runtime maps it. */
  locate?(label: string, since: number): RescanPatch | undefined
  nearby?(previous: RescanPatch, skip: ReadonlySet<string>): RescanPatch | 'check-map' | 'nearer-depth' | undefined
  choose(skip: ReadonlySet<string>): RescanPatch | undefined
  check(patch: RescanPatch): { title: string, detail: string, done?: boolean, changed?: boolean, canRetarget?: boolean, repeatedBlock?: boolean, evidence?: 'image' | 'angles' | 'depth', photo?: number }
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
function sighting(lens: PhotoLens, target: Vec3, planes: readonly ScenePlane[], pin?: {surface: ScenePlane, key: string, fitReview?: true}) {
  const hit = projectToFrame(lens, target, { farM: 16 })
  if (!hit) return
  const x = hit.u / lens.intrinsics.width, y = hit.v / lens.intrinsics.height
  if (Math.min(x, y, 1-x, 1-y) <= .06) return
  const grid = lens.grid
  if (!grid) return hidden(lens.pose.position, target, planes) ? 'hidden' : 'image'
  if (blockedByDepth(grid, x, y, hit.depthM)) return 'blocked'
  if (pin && grid.focus) {
    return focusedSighting(grid, lens.pose, hit, x, y, pin)
  }
  const cell = Math.floor(y * grid.height) * grid.width + Math.floor(x * grid.width)
  if (grid.mixed[cell >> 3]! & (1 << (cell & 7))) return 'uncertain'
  const mm = grid.farthest[cell]
  if (!mm || Math.abs(mm / 1000 - hit.depthM) > Math.max(.15, .06 * hit.depthM)) return 'uncertain'
  return 'supported'
}

function focusedSighting(grid: CoverageDepth, camera: Pose, hit: FramePixel, x: number, y: number,
  pin: {surface: ScenePlane, key: string, fitReview?: true}) {
  const focus = grid.focus
  if (!focus || focus.key !== pin.key || Math.floor(x*focus.width) !== focus.x ||
      Math.floor(y*focus.height) !== focus.y) return 'uncertain'
  return surfaceSighting(focus, grid.lens, camera, hit, pin.surface, pin.fitReview)
}

// A sloping wall can span a large depth range in one coarse cell. Require
// all 25 native samples to match the mapped plane along their own rays.
// No plane fitting from these pixels, hole filling or average across edges.
function surfaceSighting(focus: NonNullable<CoverageDepth['focus']>, k: CoverageDepth['lens'],
  camera: Pose, hit: FramePixel, plane: ScenePlane, fitReview = false) {
  const normal = planeNormal(plane.pose)
  const n = rotateInverse(camera.rotation, normal)
  const distance = dot(normal, sub(plane.pose.position,camera.position))
  function expected(u: number,v: number) {
    const divisor = n.x*(u-k.cx)/k.fx + n.y*(k.cy-v)/k.fy - n.z
    return Math.abs(divisor) > .05 ? distance/divisor : NaN
  }
  const matches = (m: number, z: number) =>
    m >= .12 && m <= 16 && z >= .12 && z <= 16 && Math.abs(m-z) <= (fitReview ? .03 : Math.max(.025, .01*z))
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

// Some room providers deliver a single rectangle across all doors and
// windows. The frame polygon may be a few centimetres in front of that wall.
export function openingAt(planes: readonly ScenePlane[], epoch: number, wall: ScenePlane, point: Vec3) {
  if (wall.semanticLabel !== 'wall' || !isUsablePose(wall.pose)) return
  const normal = planeNormal(wall.pose)
  for (const frame of planes) {
    if ((frame.epoch ?? 0) !== epoch || (frame.semanticLabel !== 'door' && frame.semanticLabel !== 'window') ||
        !isUsablePose(frame.pose) || !frame.polygon || frame.polygon.length < 3 ||
        Math.abs(dot(normal, planeNormal(frame.pose))) < .95) continue
    const local = poseInverseApply(frame.pose, point)
    if (Math.abs(local.y) <= .15 && pointInPolygon(local.x,local.z,frame.polygon)) return frame.semanticLabel
  }
}

/**
 * Offer a second angle on a surface that is still near the live camera axis.
 * Limit the search to the nearest mapped hit and one point per tick. The newest
 * acknowledged photo provides the point. A shutter press alone cannot move it.
 */
export function secondAngleHint(
  planes: readonly ScenePlane[], lenses: readonly PhotoLens[], epoch: number, pose: Pose,
): string | undefined {
  const recent = lenses.at(-1)
  if (!recent || !isUsablePose(pose) || !isUsablePose(recent.pose) || !planes.length ||
      planes.length > 128 || length(sub(pose.position, recent.pose.position)) > 1) return
  const solids = planes.filter(p => (p.epoch ?? 0) === epoch && isUsablePose(p.pose) && p.polygon?.length >= 3)
  // Avoid partial occlusion checks on very large provider maps.
  if (solids.reduce((n,p) => n + p.polygon.length, 0) > 2048) return
  const forward = rotate(recent.pose.rotation, { x:0, y:0, z:-1 })
  let nearest: ScenePlane | undefined, point: Vec3 | undefined, distance = 5
  for (const plane of solids) {
    const normal = planeNormal(plane.pose)
    const cosine = dot(forward, normal)
    if (Math.abs(cosine) < 1e-6) continue
    const t = dot(normal, sub(plane.pose.position, recent.pose.position)) / cosine
    if (!(t > 0 && t < distance)) continue
    const hit = add(recent.pose.position, scale(forward,t))
    if (contains(plane, hit)) {
      nearest = plane
      point = hit
      distance = t
    }
  }
  if (!nearest || !point || distance < .6 || !usable(nearest,epoch) ||
      !['wall','counter','table','shelf','desk'].includes(nearest.semanticLabel!) ||
      openingAt(planes,epoch,nearest,point) || hidden(pose.position,point,solids)) return
  const local = poseInverseApply(pose, point)
  if (local.z >= 0 || Math.max(Math.abs(local.x),Math.abs(local.y)) > -.55*local.z) return
  const seen = sighting(recent,point,solids)
  if (seen !== 'image' && seen !== 'supported') return
  // Check all local pairs. The newest view can sit midway between two
  // others that already have enough parallax between them.
  const clear = [recent.pose.position]
  const requests = new Set([recent.requested])
  for (const frame of lenses) {
    if (requests.has(frame.requested) || !Number.isSafeInteger(frame.requested) || !isUsablePose(frame.pose) ||
        length(sub(frame.pose.position,recent.pose.position)) > 1) continue
    const prior = sighting(frame,point,solids)
    if (prior !== 'image' && prior !== 'supported') continue
    if (prior === 'supported' && hidden(frame.pose.position,point,solids)) continue
    if (clear.some(position => sideView(point!, position, frame.pose.position))) return
    clear.push(frame.pose.position)
    requests.add(frame.requested)
  }
  const name = nearest.semanticLabel!
  if (Math.max(Math.abs(local.x),Math.abs(local.y)) > -.23*local.z) {
    const aim = Math.abs(local.x) > Math.abs(local.y)
      ? local.x < 0 ? 'Turn left' : 'Turn right'
      : local.y < 0 ? 'Tilt down' : 'Tilt up'
    return aim + ' slowly. Keep the same ' + name + ' in view.'
  }
  return clear.some(position => sideView(point!, position, pose.position))
    ? 'Pause here for another angle on the ' + name + '.'
    : 'If clear, step sideways. Keep the ' + name + ' in view.'
}

// A closer return could be furniture, a misaligned map or both. Describe
// only the measurement. Never infer drift or refit the wall from the pin.
function nearerDepth(wall: ScenePlane, patch: RescanPatch, recent: readonly PhotoLens[]) {
  const closer = recent.filter(lens => {
    const grid = lens.grid
    if (!grid?.focus || !Number.isSafeInteger(lens.requested)) return false
    const hit = projectToFrame(lens, patch.point, { farM: 16 })
    if (!hit) return false
    const x = hit.u / lens.intrinsics.width, y = hit.v / lens.intrinsics.height
    return Math.min(x, y, 1-x, 1-y) > .06 &&
      focusedSighting(grid, lens.pose, hit, x, y, {surface:wall, key:patch.key}) === 'blocked'
  })
  return closer.some(a => closer.some(b => a.requested !== b.requested &&
    sideView(patch.point, a.pose.position, b.pose.position)))
}

// Run only on an explicit skip. Farthest depth per thumbnail cell is a
// planning hint. A cluster of similar depths suggests where to try a
// new photo, and can never count as that photo or verify either patch.
function nearbyWall(plane: ScenePlane, previous: RescanPatch, lens: PhotoLens,
  skip: ReadonlySet<string>, planes: readonly ScenePlane[], solids: readonly ScenePlane[]) {
  const g = lens.grid
  if (!g || (g.focus && g.focus.key !== previous.key)) return
  const n = planeNormal(plane.pose)
  const origin = lens.pose.position
  const height = dot(n,sub(plane.pose.position,origin))
  const k = g.lens
  const support = new Uint8Array(g.width*g.height)
  const incidence = new Float32Array(g.width*g.height)
  const points = new Map<number, Vec3>()
  for (let y=0;y<g.height;y++) for (let x=0;x<g.width;x++) {
    const i = y*g.width+x
    if (!g.farthest[i] || g.mixed[i>>3]! & (1<<(i&7))) continue
    const ray = rotate(lens.pose.rotation, {
      x: ((x+.5)*k.width/g.width-k.cx)/k.fx,
      y: (k.cy-(y+.5)*k.height/g.height)/k.fy, z:-1,
    })
    const cosine = dot(n,ray)
    const angle = Math.abs(cosine)/length(ray)
    if (angle<.70) continue
    incidence[i]=angle
    const z = height/cosine
    if (!(z>=.12 && z<=16) || Math.abs(g.farthest[i]!*.001-z)>Math.max(.06,.03*z)) continue
    const point = add(origin,scale(ray,z))
    if (!contains(plane,point) || openingAt(planes,previous.epoch,plane,point)) continue
    support[i] = 1
    points.set(i,point)
  }
  let best: {key:string, point:Vec3} | undefined, bestScore = Infinity
  for (const [i,point] of points) {
    const x=i%g.width,y=Math.floor(i/g.width)
    if (x<2 || y<2 || x>=g.width-2 || y>=g.height-2) continue
    let count = 0
    for (let b=-1;b<=1;b++) for (let a=-1;a<=1;a++) count+=support[i+b*g.width+a]!
    if (count<7) {
      // A pan beside a shelf may expose a tall, narrow strip. Require
      // seven contiguous cells, with at least two on either side. The
      // farthest sample must actually reach the centre ray's plane.
      const run = (step:number) => {
        let n = 0
        while (n < 4 && support[i+(n+1)*step]) n++
        return n
      }
      const above = run(-g.width), below = run(g.width)
      if (above<2 || below<2 || above+below<6) continue
      const z = -poseInverseApply(lens.pose,point).z
      const excess = g.farthest[i]!/1000 - z
      if (excess < -1e-6 || excess > Math.max(.025,.01*z)) continue
    }
    const distance=length(sub(point,previous.point))
    const score = distance + .4*(9-count) + 2*(1-incidence[i]!)
    if (distance<.3 || score>=bestScore || hidden(origin,point,solids)) continue
    const key = JSON.stringify([plane.id,'wall','near', ...[point.x,point.y,point.z].map(v=>Math.round(v*100))])
    if (skip.has(key)) continue
    bestScore=score
    best={key,point}
  }
  return best && {...best, score:bestScore}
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

// The thumbnail keeps the farthest of several returns, not raw pixels. Treat
// a coherent offset as a reason to inspect, never as proof of a bad plane.
// Near-normal incidence limits bias from using a cell centre on a slope.
function suspectPatch(plane: ScenePlane, point: Vec3, lens: PhotoLens) {
  const g = lens.grid
  if (!g) return false
  const hit = projectToFrame(lens,point,{farM: 6})
  if (!hit) return false
  const normal = rotateInverse(lens.pose.rotation,planeNormal(plane.pose))
  if (Math.abs(normal.z) < .985) return false
  const k = g.lens
  const x = Math.floor(hit.u / lens.intrinsics.width * g.width)
  const y = Math.floor(hit.v / lens.intrinsics.height * g.height)
  if (x < 2 || x >= g.width - 2 || y < 2 || y >= g.height - 2) return false
  const constant = dot(normal, poseInverseApply(lens.pose, plane.pose.position))
  let low = Infinity, high = -Infinity
  for (let j=y-1;j<=y+1;j++) for (let i=x-1;i<=x+1;i++) {
    const cell = j*g.width+i
    const z = g.farthest[cell]! / 1000
    if (!z || (g.mixed[cell>>3]! & (1 << (cell&7)))) return false
    const dx = ((i+.5)*k.width/g.width - k.cx)/k.fx
    const dy = (k.cy - (j+.5)*k.height/g.height)/k.fy
    const offset = z*(normal.x*dx + normal.y*dy - normal.z) - constant
    low = Math.min(low,offset)
    high = Math.max(high,offset)
  }
  return high-low <= .02 && (low > .04 || high < -.04) && Math.max(Math.abs(low),Math.abs(high)) <= .12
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
    aim(label, since) {
      if (!pose || !isUsablePose(pose) || !Number.isSafeInteger(since) || since < 0) return
      const forward = rotate(pose.rotation, { x:0, y:0, z:-1 })
      let hit: { plane:ScenePlane, point:Vec3, distance:number } | undefined
      // Resolve the nearest intersection before filtering by label. A small
      // or unclassified foreground plane must not send us through a shelf.
      for (const plane of planes) {
        if ((plane.epoch ?? 0) !== epoch || !isUsablePose(plane.pose) || !plane.polygon?.length) continue
        const normal = planeNormal(plane.pose)
        const facing = dot(normal, forward)
        if (Math.abs(facing) < 1e-6) continue
        const distance = dot(normal, sub(plane.pose.position,pose.position)) / facing
        if (!(distance > 0 && distance <= 16) || (hit && distance >= hit.distance)) continue
        const point = add(pose.position,scale(forward,distance))
        if (contains(plane,point)) hit = { plane, point, distance }
      }
      if (!hit || hit.distance < .12 || hit.plane.semanticLabel !== label || !usable(hit.plane,epoch) ||
          openingAt(planes,epoch,hit.plane,hit.point)) return
      const { plane, point } = hit
      const key = JSON.stringify([plane.id,label,'aim',...[point.x,point.y,point.z].map(v=>Math.round(v*100))])
      return { key, point, planeId:plane.id, label, epoch, run, since:Math.max(requested,since), need:'frame', aimed:true }
    },
    nearby(previous,skip) {
      if (previous.run !== run || previous.epoch !== epoch || previous.label !== 'wall' || previous.nearby) return
      const wall = surfaces().find(p=>p.id===previous.planeId)
      if (!wall || wall.semanticLabel !== 'wall' || !contains(wall,previous.point)) return
      // Same wall first. If the whole face is hidden, offer a clearly
      // separate, visible wall. Never rewrite a target without Skip.
      const recent = lenses.slice(-6).filter(lens => lens.grid && (lens.requested ?? 0)>previous.since &&
        (!lens.grid.focus || lens.grid.focus.key===previous.key))
      const others = surfaces().filter(p => p!==wall && p.semanticLabel==='wall').slice(0,12)
      for (const group of [[wall],others]) {
        let best: RescanPatch | undefined
        let score = Infinity
        for (const plane of group) for (const lens of recent) {
          const spot=nearbyWall(plane,previous,lens,skip,planes,surfaces())
          if (!spot || spot.score>=score) continue
          score=spot.score
          best={key:spot.key, point:spot.point, label:'wall', planeId:plane.id,
            epoch, run, since:requested, need:'frame', nearby:true, ...(plane!==wall ? {otherWall:true} : {})}
        }
        if (best) return best
      }
      // Multiple headings with registered returns, but no plausible
      // replacement. This warrants a map check, never a claim of drift.
      const headings = recent.filter(lens => lens.grid!.farthest.some(mm=>mm>0))
        .map(lens => rotate(lens.pose.rotation,{x:0,y:0,z:-1}))
      if (headings.some(a => headings.some(b => dot(a,b)<.5))) {
        if (!openingAt(planes, epoch, wall, previous.point) && nearerDepth(wall, previous, recent)) return 'nearer-depth'
        return 'check-map'
      }
    },
    locate(label, since) {
      // Pin once. Prefer a recently photographed inset, then the one
      // nearest the camera axis. Camera motion must never move the goal.
      let best: RescanPatch | undefined
      let score = -Infinity
      const recent = lenses.slice(-4).filter(lens => (lens.requested ?? 0) > since)
      for (const plane of planes.slice(0, 64)) {
        if (!usable(plane, epoch) || plane.semanticLabel !== label) continue
        for (const { key, point } of candidates(plane)) {
          if (openingAt(planes,epoch,plane,point)) continue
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
      // Select on demand when the guide needs a new goal, never each render.
      // An upload can still be in flight, or an older photo can arrive last.
      // Only consider the latest accepted exposure, at most one shutter behind.
      const last = lenses.reduce<PhotoLens | undefined>((recent, lens) =>
        Number.isSafeInteger(lens.requested) && (lens.requested ?? -1) > (recent?.requested ?? -1) ? lens : recent, undefined)
      if (last?.grid && !last.grid.focus && last.requested !== undefined &&
          last.requested >= requested - 1 && last.requested <= requested) {
        for (const plane of surfaces()) {
          if (!['wall','ceiling','floor'].includes(plane.semanticLabel!)) continue
          for (const { key, point } of candidates(plane)) {
            if (skip.has(key) || !suspectPatch(plane,point,last) || openingAt(planes,epoch,plane,point) ||
                hidden(last.pose.position,point,surfaces())) continue
            return { key, point, epoch, run, label:plane.semanticLabel!, planeId:plane.id, since: requested,
              fitReview:true, need:'angle', origin:last.pose.position }
          }
        }
      }
      let angle: RescanPatch | undefined
      for (const plane of planes.slice(0, 64)) {
        if (!usable(plane, epoch)) continue
        for (const { key, point } of candidates(plane)) {
          if (openingAt(planes,epoch,plane,point)) continue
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
      if (target.fitReview && Math.abs(poseInverseApply(plane.pose,target.point).y) > .03)
        return {title:'Room map changed',detail:'Skip to pick a new spot.',changed:true}
      const opening = openingAt(planes,epoch,plane,target.point)
      if (opening) return {
        title:'Pan both ways, then skip.',
        detail:'Mapped ' + opening + ' · Wall unverified', canRetarget:true,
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
        if ((target.nearby || target.fitReview) && !lens.grid?.focus) continue
        if (target.fitReview && target.origin && !sideView(target.point,target.origin,lens.pose.position)) continue
        if (target.aimed && lens.grid && !lens.grid.focus) continue
        if (lens.grid?.focus && lens.grid.focus.key !== target.key) continue
        const seen = sighting(lens, target.point, surfaces(), {surface:plane, key:target.key, fitReview:target.fitReview})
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
        title: !repeatedBlock && first ? 'If clear, retry the first view or skip.' : 'Try another angle or skip.',
        canRetarget: true,
        detail: target.label + (repeatedBlock ? ' · View blocked twice · Pan to a clear edge or tilt up' : ' · Depth unclear'),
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
      if (target.fitReview) return {
        title: cue(pose,target),
        detail: target.label + (unsure || blocked ? ' · Depth still differs' : ' · Check depth from the side'),
      }
      const reason = unsure ? 'Depth unclear' : blocked || obstructed ? 'View blocked' : anchor ? 'Need side view' : 'Need photo'
      return { title: cue(pose, blocked ? { ...target, origin: blocked } : target), detail: target.label + ' · ' + reason }
    },
  }
}
