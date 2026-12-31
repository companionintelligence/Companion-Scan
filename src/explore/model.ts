import type { MeasureUnit } from '../viewer/measure-area.ts'
import type { FloorPlanFile, FloorPlanOpening, FloorPlanUnits, FloorPlanWall } from '../world/manifests.ts'
import type { ScaleKind } from '../world/scale-mode.ts'
import { aboutScanName, shownScanName } from '../world/scan-name.ts'
import type { EditPatch, PlaceArea, ScanSource } from '../world/types.ts'
import { apiUrl, apiCredentials } from '../shared/api-base.ts'
import { roomSource, type RoomJob, type RoomSource } from './room-job.ts'
import type { RoomModel } from './room-model.ts'
export type Anchor = {
  id: string
  nodeName: string
  tag: string
  role: 'object' | 'surface'
  size: number[]
  center: number[]
  rotation: number[]
  boundary: string
  corners?: number[][]
}
export type Plan = Partial<Pick<FloorPlanFile, 'frame' | 'upAxis'>> & {
  openings?: FloorPlanOpening[]
  units?: FloorPlanUnits
  floorZ: number
  ceilingZ?: number
  rooms: { polygon: number[][] }[]
  walls: Pick<FloorPlanWall, 'x1' | 'y1' | 'x2' | 'y2' | 'bottomZ' | 'topZ'>[]
  objects?: { objectId: string; label: string; u: number; v: number; z: number; footprint?: number[][] }[]
  areaM2?: number
  ceilingHeightM?: number
}
type Coverage = { points: number; ceiling: number; floor: number }
export type Space = {
  key: string
  slug: string
  scanId: string
  name: string
  objects: number
  surfaces: number
  height: number
  area: number
  images?: number
  hasVideo?: boolean
  hasField?: boolean
  joint?: boolean
  viewAzimuth?: number
  rebuilt?: boolean
  missing?: number
  hasPoints?: boolean
  hasDirect?: boolean
  texture?: number
  estimated?: number
  hasArchive?: boolean
  before?: Coverage
  after?: Coverage
  detail?: Coverage
  detailTexture?: number
  guidedScore?: number
  detailScore?: number
  plan: Plan
  anchors: Anchor[]
  path?: string
  captured?: string
  scaleKind?: ScaleKind
  source?: RoomSource
  file?: File
  bundle?: RoomModel
}
export const label = (a: Anchor) => a.nodeName.replace(/^Other\b/, 'Unidentified object')
export const match = (text: string, q: string) => text.toLowerCase().includes(q.trim().toLowerCase())
export function matches(space: Space, q: string) {
  const whole = match(space.name, q)
  const hits = space.anchors.filter((a) => match(label(a), q) || match(a.tag, q))
  return { whole, hits, visible: whole || hits.length > 0 }
}
/** The line under the search list, or none. An empty list before anything is typed means nothing is saved yet, which
 *  the main column already says, so the "No matches" line waits for a search that found nothing. */
export const libraryNote = (shown: number, q: string) =>
  shown || !q.trim() ? null : 'No matches. Try a room name, wall or table.'
/** What an empty All objects or All surfaces list says: "No matches" only after a search. */
export const directoryNote = (kind: 'objects' | 'surfaces', spaces: number, q: string) =>
  q.trim()
    ? 'No matches. Try another search or choose a space.'
    : spaces
      ? 'No ' + kind + ' in these spaces.'
      : 'No saved spaces found.'

async function json<T>(url: string, server = false): Promise<T> {
  const res = await fetch(server ? apiUrl(url) : url, {
    redirect: 'error',
    cache: 'no-store',
    credentials: server ? apiCredentials() : 'same-origin',
  })
  if (!res.ok) throw Error('Cannot open ' + url + ' (' + res.status + ')')
  return res.json()
}
export function atlasPath(key: string) {
  if (!/^[A-Za-z0-9-]{1,96}$/.test(key)) throw Error('Invalid space identifier')
  return '/atlas/rooms/' + key + '/'
}
export async function readAtlas() {
  const { rooms } = await json<{ rooms: Space[] }>('/atlas/manifest.json')
  return Promise.all(
    rooms.map(async (r) => {
      const path = atlasPath(r.key)
      const [plan, anchors] = await Promise.all([
        json<Plan>(path + 'plan.json'),
        json<Anchor[]>(path + 'anchors.json'),
      ])
      return { ...r, path, plan, anchors }
    }),
  )
}

// A worker plan can be in an independent cloud frame, or lack a floor.
// Older scan sidecars omit both coordinate tags. Keep their Y-up convention.
export function planFitsScan(plan: Plan) {
  return (plan.frame === undefined || plan.frame === 'scan') &&
    (plan.upAxis === undefined || plan.upAxis === 'y') && Number.isFinite(plan.floorZ)
}

// A plan trace does not prove the wall reaches the ceiling. Outline the
// measured plane when available, otherwise draw only the segment on the floor.
export function planWall(w: Plan['walls'][number], i: number, floor: number): Anchor {
  const { x1, y1, x2, y2, bottomZ, topZ } = w
  const measured = typeof bottomZ === 'number' && typeof topZ === 'number' &&
    Number.isFinite(bottomZ) && Number.isFinite(topZ) && topZ > bottomZ
  const base = measured ? bottomZ : floor
  const size = [Math.hypot(x2 - x1, y2 - y1)]
  const corners = [[x1, base, -y1], [x2, base, -y2]]
  if (measured) {
    size.push(topZ - bottomZ)
    corners.push([x2, topZ, -y2], [x1, topZ, -y1])
  }
  return {
    id: 'wall-' + i,
    nodeName: 'Wall ' + (i + 1),
    tag: 'WALL_FACE',
    role: 'surface',
    size,
    center: [(x1 + x2) / 2, measured ? (bottomZ + topZ) / 2 : base, -(y1 + y2) / 2],
    rotation: [],
    boundary: 'plan-wall',
    corners,
  }
}

// Live installations use only the signed-in user's same-origin list. Keep each
// plan in its own scan frame. A missing plan still gets a link to the editor.
export async function listScans() {
  const worlds = await json<{ shareSlug: string; name: string; scanCount: number }[]>('/worlds', true)
  // The Places' rooms, so a scan with no name of its own is called by its room (shownScanName). Unread, none is.
  const places = await json<{ projectId: string; areas?: PlaceArea[] }[]>('/projects', true).catch(() => [])
  const areasOf = new Map((Array.isArray(places) ? places : []).map((place) => [place.projectId, place.areas ?? null]))
  const result: Space[] = []
  type Scan = { filename: string; scanId: string; capturedAt: string; name: string; scaleKind?: ScaleKind; areaId?: string | null; source?: ScanSource }
  for (const world of worlds.filter((w) => w.scanCount)) {
    const slug = world.shareSlug
    const entry = await json<{ scans: Scan[]; jobs?: RoomJob[]; projectId?: string | null; editPatches?: EditPatch[] }>(
      '/worlds/' + encodeURIComponent(slug),
      true,
    ).catch(() => null)
    if (!entry) continue
    const areas = entry.projectId ? areasOf.get(entry.projectId) ?? null : null
    for (const scan of entry.scans) {
      const plan = /^[^/\\]+\.glb$/i.test(scan.filename)
        ? await json<Plan>(
            '/scans/' + encodeURIComponent(scan.filename.replace(/\.glb$/i, '.floor-plan.json')),
            true,
          ).catch(() => null)
        : null
      const anchors: Anchor[] = (plan?.objects ?? []).map((o, i) => ({
        id: o.objectId,
        nodeName: o.label + ' ' + (i + 1),
        tag: o.label,
        role: 'object',
        center: [o.u, o.z, -o.v],
        size: [],
        rotation: [0, 0, 0, 1],
        boundary: 'point',
      }))
      if (plan) {
        for (const [i, w] of (plan.walls ?? []).entries()) anchors.push(planWall(w, i, plan.floorZ))
      }
      // Opening lines are in (x, -z). Only use an explicit scan frame.
      if (plan?.frame === 'scan' && plan.upAxis === 'y' && plan.units !== 'cloud'
          && Array.isArray(plan.openings) && plan.openings.length <= 256) {
        for (const [i, o] of plan.openings.entries()) {
          if (!o || (o.kind !== 'door' && o.kind !== 'window')) continue
          if (![o.x1, o.y1, o.x2, o.y2, o.bottomZ, o.topZ].every(Number.isFinite)) continue
          const width = Math.hypot(o.x2 - o.x1, o.y2 - o.y1)
          if (width < .01 || o.topZ <= o.bottomZ) continue
          anchors.push({
            id: 'opening-' + i, role: 'surface', tag: o.kind.toUpperCase(),
            nodeName: (o.kind === 'door' ? 'Door ' : 'Window ') + (i + 1),
            center: [(o.x1 + o.x2) / 2, (o.bottomZ + o.topZ) / 2, -(o.y1 + o.y2) / 2],
            size: [width, o.topZ - o.bottomZ], rotation: [], boundary: 'extent',
            corners: [[o.x1, o.bottomZ, -o.y1], [o.x2, o.bottomZ, -o.y2],
              [o.x2, o.topZ, -o.y2], [o.x1, o.topZ, -o.y1]],
          })
        }
      }
      result.push({
        scaleKind: scan.scaleKind,
        source: roomSource(slug, scan.scanId, scan.filename, entry.jobs),
        key: scan.scanId,
        slug,
        scanId: scan.scanId,
        // The scans in no place go by their own names: the world that holds them has only the server's name for it.
        name: [slug === 'default' ? '' : world.name,
          slug === 'default' || entry.scans.length > 1 ? shownScanName(scan, aboutScanName(scan, entry.editPatches, areas)) : '',
        ].filter(Boolean).join(' · '),
        objects: plan?.objects?.length ?? 0,
        surfaces: anchors.filter(a => a.role === 'surface').length,
        height: plan?.ceilingHeightM ?? 0,
        area: plan?.areaM2 ?? 0,
        plan: plan ?? { floorZ: 0, walls: [], rooms: [] },
        anchors,
        captured: scan.capturedAt,
      })
    }
  }
  return result
}

// OpenXR stage +Y up, -Z forward. Plan +v runs up on screen.
const xy = (v: number[]) => [v[0], v[2]]
export function outline(r: Space) {
  return (
    r.plan.rooms[0]?.polygon?.map(([u, v]) => [u, -v]) ??
    r.anchors.find((a) => a.tag === 'FLOOR')?.corners?.map(xy) ??
    []
  )
}
export function footprint(r: Space, a: Anchor) {
  const p = r.plan.objects?.find((o) => o.objectId === a.id)?.footprint
  if (p?.length) return p.map(([x, y]) => [x, -y])
  if (a.corners?.length) return a.corners.map(xy)
  return [xy(a.center)]
}
export function spaceUnit(s: Pick<Space, 'bundle' | 'scaleKind' | 'plan'>): MeasureUnit {
  const scale = s.bundle?.scale ?? s.scaleKind
  if (scale === 'metric') return 'm'
  if (scale === 'estimated-metric') return 'm-estimated'
  if (scale === 'relative' || scale === 'arbitrary' || scale === 'unspecified') return 'units'
  const unit = s.plan.units
  if (unit === 'session' || unit === 'cloud') return 'units'
  return unit ?? 'm'
}
export function dimensions(a: Anchor, unit: MeasureUnit = 'm') {
  if (a.boundary === 'point') return 'Position only'
  const lengths = a.size.filter((v) => v > 0)
  // The plan always reads length × height, even in high-ceiling rooms.
  if (a.boundary !== 'plan-wall') lengths.sort((a, b) => b - a)
  const dims = lengths.map((v) => v.toFixed(2))
  if (!dims.length) return 'Size unavailable'
  return (unit === 'm-estimated' ? '≈ ' : '') + dims.join(' × ') + (unit === 'units' ? ' units' : ' m')
}

// A world can contain multiple rooms. Offer dated scans without claiming
// that the recordings are aligned or that object IDs persist between them.
export function datedScans(scans: Space[], current: Space) {
  return scans
    .filter((s) => s.slug === current.slug && s.captured && Number.isFinite(Date.parse(s.captured)))
    .sort((a, b) => Date.parse(b.captured!) - Date.parse(a.captured!))
}
