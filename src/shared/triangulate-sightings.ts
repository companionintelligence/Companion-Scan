/**
 * Tentative centres from saved, calibrated JPEG observations. A detection's box
 * centre can shift with viewpoint. These are proposals for a person's review,
 * never object counts, physical extents or measurements for clearance.
 */
import { framePosed, frameRay, projectToFrame, type ProjectableFrame } from './frame-projection.ts'
import type { Vec3Like } from './pose-math.ts'
import type { QuestFrameTags } from './quest-frame-tags.ts'

export interface RegisteredPhotoFrame extends ProjectableFrame {
  index: number
  epoch: number
}
export interface PhotoCandidate {
  label: string
  position: Vec3Like
  /** Heuristic depth sensitivity to centroid error. This is not a confidence interval. */
  uncertaintyM: number
  /** Worst distance to a supporting box centre in the JPEG's own pixels. */
  reprojectionErrorPx: number
  observations: { frameIndex: number; detectionIndex: number }[]
}
interface Ray {
  frame: RegisteredPhotoFrame
  detectionIndex: number
  u: number
  v: number
  tolerance: number
  direction: Vec3Like
  origin: Vec3Like
}

const dot = (a: Vec3Like, b: Vec3Like) => a.x * b.x + a.y * b.y + a.z * b.z
const distance = (a: Vec3Like, b: Vec3Like) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const sinAngle = (a: Ray, b: Ray) => Math.sqrt(Math.max(0, 1 - dot(a.direction, b.direction) ** 2))

/** Solve sum(I - d dᵀ) p = sum((I - d dᵀ) origin) for the point
 * with least squared perpendicular distance to the supporting lines. */
function intersection(rays: Ray[]): Vec3Like | null {
  let a = 0,
    b = 0,
    c = 0,
    d = 0,
    e = 0,
    f = 0,
    u = 0,
    v = 0,
    w = 0
  for (const {
    direction: { x, y, z },
    origin: o,
  } of rays) {
    a += 1 - x * x
    b -= x * y
    c -= x * z
    d += 1 - y * y
    e -= y * z
    f += 1 - z * z
    const t = x * o.x + y * o.y + z * o.z
    u += o.x - x * t
    v += o.y - y * t
    w += o.z - z * t
  }
  const A = d * f - e * e,
    B = c * e - b * f,
    C = b * e - c * d
  const det = a * A + b * B + c * C
  if (!(det > 1e-8)) return null
  return {
    x: (A * u + B * v + C * w) / det,
    y: (B * u + (a * f - c * c) * v + (c * b - a * e) * w) / det,
    z: (C * u + (c * b - a * e) * v + (a * d - b * b) * w) / det,
  }
}

function errorPx(ray: Ray, point: Vec3Like) {
  const p = projectToFrame(ray.frame, point, { nearM: 0.2, farM: 6 })
  return p ? Math.hypot(p.u - ray.u, p.v - ray.v) : Infinity
}

/** One observation per photo, or abstain when two boxes could be the match. */
function supports(rays: Ray[], point: Vec3Like): Ray[] {
  const result: Ray[] = []
  const seen = new Set<number>()
  for (const r of rays) {
    if (errorPx(r, point) > r.tolerance) continue
    if (seen.has(r.frame.index)) return []
    seen.add(r.frame.index)
    result.push(r)
  }
  return result
}

function candidate(label: string, rays: Ray[], support: Ray[]): PhotoCandidate | null {
  const p = intersection(support)
  if (!p) return null
  const final = supports(rays, p)
  if (support.length !== final.length || !support.every((r, i) => r === final[i])) return null
  let spread = 0
  let lateralError = 0
  let reprojectionErrorPx = 0
  const positions: Vec3Like[] = []
  for (const r of support) {
    // Three actual viewpoints. A rotation or burst at one end adds no baseline.
    if (positions.every((o) => distance(o, r.origin) >= 0.08)) positions.push(r.origin)
    for (const s of support) spread = Math.max(spread, sinAngle(r, s))
    const residual = errorPx(r, p)
    reprojectionErrorPx = Math.max(reprojectionErrorPx, residual)
    const { fx, fy } = r.frame.intrinsics
    lateralError = Math.max(lateralError, (distance(r.origin, p) * Math.max(2, residual, r.tolerance / 2)) / Math.min(fx!, fy!))
  }
  if (positions.length < 3 || spread < 0.1) return null
  const uncertaintyM = 0.03 + (2 * lateralError) / spread
  if (!(uncertaintyM <= 0.45)) return null
  return {
    label,
    position: p,
    reprojectionErrorPx,
    uncertaintyM,
    observations: support.map((r) => ({ frameIndex: r.frame.index, detectionIndex: r.detectionIndex })),
  }
}

function matchLabel(label: string, rays: Ray[]): PhotoCandidate[] {
  // Work per label is bounded. Dropping just some of a crowded frame's
  // same-label boxes would remove evidence of ambiguity.
  if (rays.length < 3 || rays.length > 64) return []
  const tested = new Set<string>()
  const proposals: PhotoCandidate[] = []
  for (let i = 0; i < rays.length; i++) {
    const first = rays[i]!
    for (const second of rays.slice(i + 1)) {
      if (distance(first.origin, second.origin) < 0.3 || sinAngle(first, second) < 0.1) continue
      const p = intersection([first, second])
      if (!p || errorPx(first, p) > first.tolerance || errorPx(second, p) > second.tolerance) continue
      const found = supports(rays, p)
      if (found.length < 3) continue
      const key = found.map((r) => `${r.frame.index}.${r.detectionIndex}`).join('/')
      if (tested.has(key)) continue
      tested.add(key)
      const result = candidate(label, rays, found)
      if (result) proposals.push(result)
    }
  }

  // A subset that converged on the same centre adds no second object. Other
  // competing assignments are unresolved, even when one has more evidence.
  const proposalsBySupport = proposals.sort((a, b) => b.observations.length - a.observations.length)
  const subset = (a: PhotoCandidate, b: PhotoCandidate) =>
    a.observations.every((o) => b.observations.some((t) => t.frameIndex === o.frameIndex && t.detectionIndex === o.detectionIndex))
  const candidates = proposalsBySupport.filter(
    (a, i) =>
      !proposalsBySupport
        .slice(0, i)
        .some((b) => subset(a, b) && distance(a.position, b.position) <= Math.min(a.uncertaintyM, b.uncertaintyM)),
  )
  return candidates.filter(
    (a) =>
      !candidates.some(
        (b) =>
          a !== b &&
          (distance(a.position, b.position) <= a.uncertaintyM + b.uncertaintyM ||
            a.observations.some((o) =>
              b.observations.some((t) => o.frameIndex === t.frameIndex && o.detectionIndex === t.detectionIndex),
            )),
      ),
  )
}

function calibrated(frame: RegisteredPhotoFrame) {
  const k = frame.intrinsics
  if (!k || !frame.pose?.position || !frame.pose.rotation || !framePosed(frame)) return false
  const { fx, fy, cx, cy, width, height } = k
  const { x, y, z, w } = frame.pose.rotation
  return (
    Math.abs(Math.hypot(x, y, z, w) - 1) < 0.01 &&
    [fx, fy, cx, cy, width, height].every(Number.isFinite) &&
    fx! > 0 &&
    fy! > 0 &&
    cx! > 0 &&
    cy! > 0 &&
    cx! < width &&
    cy! < height
  )
}

/** One scan's registered device poses and validated savedFrameTags, in original
 * index order. Never mix epochs or resurrect a missing index by array position. */
export function triangulateSightings(frames: readonly RegisteredPhotoFrame[], tags: readonly QuestFrameTags[]): PhotoCandidate[] {
  const byIndex = new Map<number, RegisteredPhotoFrame>()
  const groups = new Map<string, Ray[]>()
  for (const f of frames) {
    if (
      !Number.isSafeInteger(f.index) ||
      f.index < 0 ||
      byIndex.has(f.index) ||
      !Number.isSafeInteger(f.epoch) ||
      f.epoch < 0 ||
      f.epoch !== frames[0]!.epoch
    )
      return []
    byIndex.set(f.index, f)
  }
  const used = new Set<number>()
  for (const tag of [...tags].sort((a, b) => a.index - b.index)) {
    if (used.has(tag.index)) return []
    used.add(tag.index)
    const frame = byIndex.get(tag.index)
    if (!frame || !calibrated(frame)) continue
    const { width, height } = frame.intrinsics
    tag.detections.forEach(({ label, bbox: [l, t, r, b], confidence }, detectionIndex) => {
      // Truncation at a photo edge pulls the centre inwards.
      if (confidence < 0.4 || l <= 0 || t <= 0 || r >= 1 || b >= 1) return
      const u = ((l + r) * width) / 2,
        v = ((t + b) * height) / 2
      const tolerance = Math.min(14, 0.15 * Math.min((r - l) * width, (b - t) * height))
      if (tolerance < 2) return
      const ray = frameRay(frame, u, v)
      if (!ray) return
      const group = groups.get(label) ?? []
      group.push({ ...ray, frame, u, v, tolerance, detectionIndex })
      groups.set(label, group)
    })
  }
  return Array.from(groups).flatMap(([label, rays]) => matchLabel(label, rays))
}
