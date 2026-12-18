import { pointInPolygon } from '../ar/scene-geometry.ts'
import { fitRooms, placePoint, readSyncAnchor, type RoomFit } from '../shared/room-sync.ts'
import type { FloorPlanFile, ScanManifest } from '../world/types.ts'
import type { Walk } from './walk-model.ts'

/** Plan coordinates are x, −z. Keep the sign change out of the fit, which operates in scan space. */
export type UV = [number, number]
export type Wall = [UV, UV]
type Plan = FloorPlanFile
export interface WalkSource {
  scan: Pick<ScanManifest, 'scanId' | 'sessionId' | 'name'>
  walk: Walk
  plan: unknown
  jobId?: string
  modelEpoch?: number
}

const bounded = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1000
const epoch = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0

// Bound both rendering and the all-pairs wall check. Never plot a worker's cloud-space
// hull or its inferred edges as a metric floor in the camera's coordinate system.
function measured(raw: unknown): Plan | undefined {
  const p = raw as Plan | null
  if (
    p?.schemaVersion !== 1 ||
    p.tool !== 'scene-planes' ||
    p.frame !== 'scan' ||
    p.upAxis !== 'y' ||
    p.units !== 'm' ||
    !bounded(p.floorZ) ||
    !Array.isArray(p.rooms) ||
    !p.rooms.length ||
    p.rooms.length > 16 ||
    !Array.isArray(p.walls) ||
    p.walls.length > 96 ||
    (p.ceilingHeightM != null && (!bounded(p.ceilingHeightM) || p.ceilingHeightM <= 0)) ||
    !Number.isFinite(p.areaM2) ||
    !(p.areaM2! > 0)
  )
    return
  for (const r of p.rooms) {
    const ring = r?.polygon
    if (
      !Array.isArray(ring) ||
      ring.length < 3 ||
      ring.length > 128 ||
      !ring.every((v) => Array.isArray(v) && v.length === 2 && v.every(bounded))
    )
      return
    const twiceArea = ring.reduce((n, [x, y], i) => {
      const [a, b] = ring[(i + 1) % ring.length]!
      return n + x * b - y * a
    }, 0)
    if (Math.abs(twiceArea) < 0.001) return
  }
  if (!p.walls.every((w) => w && [w.x1, w.y1, w.x2, w.y2].every(bounded))) return
  return p
}

function distance([x, y]: UV, [a, b]: UV, [c, d]: UV) {
  const u = c - a,
    v = d - b
  const t = Math.min(1, Math.max(0, ((x - a) * u + (y - b) * v) / (u * u + v * v || 1)))
  return Math.hypot(x - a - t * u, y - b - t * v)
}

function contains(ring: UV[], p: UV) {
  // Count points on the boundary consistently for every direction of a wall.
  return (
    pointInPolygon(...p, ring) || ring.some((a, i) => distance(p, a, ring[(i + 1) % ring.length]!) < 1e-6)
  )
}

export function surveyWalk(source: WalkSource) {
  const plan = measured(source.plan)
  const rings = plan?.rooms.map((r) => r.polygon) ?? []
  const walls: Wall[] =
    plan?.walls.map((w) => [
      [w.x1, w.y1],
      [w.x2, w.y2],
    ]) ?? []
  // Native phone graphs can keep planes from earlier coordinate systems.
  // A current mark proves where it was placed, not which planes made the plan.
  const phone = plan?.source === 'arkit' || plan?.source === 'arcore'
  const segment = !phone && plan?.measuredEpoch === undefined ? plan?.syncAnchor?.epoch : plan?.measuredEpoch
  const anchor =
    plan && epoch(segment)
      ? readSyncAnchor(
          plan.syncAnchor,
          segment,
          plan.floorZ,
          rings.map((r) => r.map(([x, y]) => [x, -y])),
        )
      : undefined
  const positions = source.walk.frames.flatMap((f, index) => {
    if (!epoch(segment) || !f.device || !f.epochKnown || f.epoch !== segment) return []
    const { x, z } = f.pose.position
    if (!bounded(x) || !bounded(z)) return []
    const uv: UV = [x, -z]
    return [{ uv, frame: f, index, inside: rings.some((r) => contains(r, uv)) }]
  })
  const outside = positions.filter((p) => !p.inside)
  let issue = ''
  if (!plan) issue = 'No measured floor. Scan the floor edges and two adjoining walls with room access on.'
  else if (phone && !epoch(segment))
    issue = 'This phone plan has no verified tracking segment. Rebuild it from the marked part of the walk.'
  else if (!anchor)
    issue = plan.syncAnchor
      ? 'The mark does not match this floor or tracking segment. Set A and the direction again.'
      : 'No sync point. Set A on the same floor spot and aim toward B on both devices.'
  else if (!positions.length)
    issue = 'No recorded camera positions match this floor. Revisit A after tracking stabilizes.'
  else if (walls.length < 2) issue = 'Scan two adjoining walls from floor to ceiling.'
  return { source, plan, rings, walls, segment, anchor, positions, outside, issue }
}
export type Survey = ReturnType<typeof surveyWalk>

export function transformUV([u, v]: UV, fit?: RoomFit): UV {
  if (!fit) return [u, v]
  const p = placePoint(fit, { x: u, y: 0, z: -v })
  return [p.x, -p.z]
}

const direction = ([[x, y], [u, v]]: Wall) => Math.atan2(v - y, u - x)
const length = ([[x, y], [u, v]]: Wall) => Math.hypot(u - x, v - y)
const degrees = (n: number) => (Math.abs(n) * 180) / Math.PI
function wallChecks(a: Survey, b: Survey, fit: RoomFit) {
  const moved: Wall[] = b.walls.map(([p, q]) => [transformUV(p, fit), transformUV(q, fit)])
  // Check the shorter measured span against the longer. A phone may only see a
  // patch of the same wall. A nearest corner or two parallel runs are insufficient.
  const options = a.walls.flatMap((wall, first) =>
    moved.flatMap((other, second) => {
      const [short, long] = length(wall) < length(other) ? [wall, other] : [other, wall]
      if (length(short) < 0.5) return []
      const error = Math.max(distance(short[0], ...long), distance(short[1], ...long))
      const turn = Math.asin(Math.abs(Math.sin(direction(wall) - direction(other))))
      return [
        {
          first,
          second,
          error,
          angle: degrees(turn),
          heading: direction(wall),
          ok: error <= 0.12 && Math.sin(turn) <= 0.1,
        },
      ]
    }),
  )
  const matches: typeof options = []
  for (const item of options.sort((x, y) => Number(y.ok) - Number(x.ok) || x.error - y.error)) {
    if (!matches.some((m) => m.first === item.first || m.second === item.second)) matches.push(item)
  }
  const shared = matches.filter((m) => m.ok)
  const independent = shared.some((m) => shared.some((n) => Math.abs(Math.sin(m.heading - n.heading)) >= 0.7))
  return { shared, independent, matches }
}

/** A mark-only transform is useful to diagnose a failed check. It is never an overlay or a merge. */
export function reviewPair(a: Survey, b: Survey) {
  const issue = a.issue || b.issue
  if (issue || !a.anchor || !b.anchor || !a.plan || !b.plan)
    return { issue: issue || 'Check both sync points.', ready: false }
  const first = a.anchor,
    second = b.anchor
  const yaw = Math.atan2(-first.forward.z, first.forward.x) - Math.atan2(-second.forward.z, second.forward.x)
  const proposed = fitRooms(a.plan, b.plan)
  const x = first.position.x - Math.cos(yaw) * second.position.x - Math.sin(yaw) * second.position.z
  const y = first.position.y - second.position.y
  const z = first.position.z + Math.sin(yaw) * second.position.x - Math.cos(yaw) * second.position.z
  const fit: RoomFit = proposed ?? { x, y, z, yaw, method: 'sync point', errorM: Infinity }
  const walls = wallChecks(a, b, fit)
  const height =
    a.plan.ceilingHeightM != null && b.plan.ceilingHeightM != null
      ? Math.abs(a.plan.ceilingHeightM - b.plan.ceilingHeightM)
      : undefined
  const mismatch =
    height !== undefined && height > 0.15
      ? 'Ceiling heights disagree. Look up and rescan the ceiling where it meets the wall.'
      : !walls.independent
        ? 'Check A → B in both walks. Rescan the highlighted walls, including the corner where they meet.'
        : !proposed
          ? 'Floor outlines or walls disagree. Check the room, floor edges and the order of A → B.'
          : ''
  const verified = mismatch ? undefined : (proposed ?? undefined)
  const sameModels = [a, b].every((s) => s.source.jobId && s.segment === s.source.modelEpoch)
  return {
    issue: mismatch,
    fit: verified,
    ready: !!verified && sameModels,
    walls,
    floorShift: Math.abs(y),
    height,
    headingChange: degrees(Math.atan2(Math.sin(fit.yaw - yaw), Math.cos(fit.yaw - yaw))),
  }
}
export type PairReview = ReturnType<typeof reviewPair>

/** No photo bytes, coordinates, or copied text edits. A tag link remains resolvable
 * against its own original walk, even when two objects share a local id. */
export function sourceLinks(s: Survey) {
  return {
    scanId: s.source.scan.scanId,
    epoch: s.segment,
    roomJob: s.source.jobId,
    photoTags: s.positions.flatMap(({ frame }) =>
      frame.tags.length ? [{ frame: frame.index, detections: frame.tags }] : [],
    ),
    objects: Array.isArray(s.plan?.objects)
      ? s.plan.objects
          .slice(0, 2000)
          .flatMap((o) =>
            typeof o?.objectId === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(o.objectId)
              ? [o.objectId]
              : [],
          )
      : [],
  }
}

/** Reopening a tab's comparison is a request to re-check the same inputs. Never
 * apply stored transforms or trust a previously successful check. */
export async function pairRevision(a: Survey, b: Survey): Promise<string> {
  const data = [a, b].map((s) => [sourceLinks(s), s.plan, s.positions.map((p) => [p.frame.index, p.uv])])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)))
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('')
}
