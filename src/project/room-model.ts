/**
 * What the Room page (A18, docs/factory/29-footprint-redesign/0011-room-page.md) says about one room of a place: its
 * pill, its news, its scans, its things from the place's inventory, what the server can make from it and its notes.
 *
 * The head (name, when, how many things, lined up, building, waiting) is Home's row for the room (`homeModel`), so the
 * two never disagree. Things are the inventory's rows (`GET /worlds/:slug/inventory`, server/inventory.ts) that one of
 * the room's scans saw. Notes are the place's comments on the room's area. Make more is the server's capability report
 * (`serverStages`) beside the jobs the place's world lists.
 *
 * DOM-free and Node-API-free (ADR 0002): tests/unit/node/footprint_room.test.ts reads it as the page does.
 */
import type { ServerStages } from '../shared/server-capabilities.ts'
import { isServerSessionId } from '../shared/session-id.ts'
import { isRoomName } from '../ui/fp/room-name.ts'
import { jobProblem, type JobProblem } from './job-problem.ts'
import { isHandPlaced } from '../world/scan-hand-placement.ts'
import { invertAffine } from '../world/anchor-placement.ts'
import { identityMatrix, transformPoint } from '../world/geo.ts'
import { multiplyMat4 } from '../world/mat4.ts'
import type { EditPatch, Project, ReviewComment, ScanManifest, Vec3, WorldJob, WorldJobType, WorldProject } from '../world/types.ts'
import { fromPictures, homeModel, leadScan, NO_ROOM_ID, scanBuilding, scanBuilt, scansInRoom, sizeKnown, type HomeRoom, type WaitingScan } from './home-model.ts'

/** Under this, a find nobody named is one to check (`LOW_CONFIDENCE`, src/viewer/scan-health.ts, as the walk's Things). */
export const ROOM_UNSURE_BELOW = 0.6

/** How many things show before Show all. */
export const ROOM_THINGS_SHOWN = 3

export type RoomLineUp = 'lined-up' | 'by-hand' | 'not'

/** A keyframe that shows a thing, and the thing's pixel in it (server/inventory.ts `InventoryPhoto`). */
export interface RoomPhoto {
  url: string
  u: number
  v: number
  width: number
  height: number
}

/** How much of a photo's width a thing's crop shows round it. */
export const PHOTO_CROP_SHARE = 0.35

/** Where a photo sits in a square crop of it: its size and offset in px. */
export interface PhotoCrop {
  width: number
  height: number
  left: number
  top: number
}

/**
 * A `px` square crop of a photo round its thing: the photo scaled so `share` of its width fills the square, with the
 * thing's pixel at the middle where the photo's edges allow. The Room page's rows (0011) and the 3D view's plate (0012).
 */
export function photoCrop(photo: RoomPhoto, px: number, share: number): PhotoCrop {
  const scale = px / (photo.width * share)
  const width = photo.width * scale
  const height = photo.height * scale
  return {
    width,
    height,
    left: Math.min(0, Math.max(px - width, px / 2 - photo.u * scale)),
    top: Math.min(0, Math.max(px - height, px / 2 - photo.v * scale)),
  }
}

/** One of the inventory's rows, as the page reads it. */
export interface InventoryThing {
  /** `<scanId>:<objectId>:lod` for a scan's own object; a Thing's id or a hand-placed one otherwise. */
  id: string
  label: string
  labelSource: 'person' | 'scan'
  description: string | null
  confidence: number | null
  /** Where it stands in the place's frame, in metres. Null for a thing the capture could only guess the position of. */
  position: Vec3 | null
  /** How big the AI says it is, in metres corner to corner; 0 when it didn't say. A plan names the biggest first. */
  size: number
  scanId: string
  scanIds: string[]
  photo: RoomPhoto | null
}

export interface RoomThing extends InventoryThing {
  /** The tag's id in its scan, for the scan's tag edit; null when the row is not one scan's own object. */
  objectId: string | null
  /** The scan file the tag edit is sent to. */
  filename: string | null
}

/** A thing on the room's rough plan: where it stands on the floor, in the frame of the walk the plan is drawn from. */
export interface PlanThing {
  id: string
  label: string
  x: number
  z: number
  size: number
  confidence: number | null
  unsure: boolean
}

/**
 * Whether a person saved a name for the scan in Name and notes: a details patch that gives it one (the scope-'scan' patch
 * with no matrix that server/world/scan_details.ts writes). The row's name is then the last one saved.
 */
export function nameSaved(patches: readonly EditPatch[] | null | undefined, scan: Pick<ScanManifest, 'scanId' | 'filename'>): boolean {
  return (patches ?? []).some((patch) => patch.scope === 'scan' && !Array.isArray(patch.transform?.matrix)
    && (patch.scanId === scan.scanId || patch.targetId === scan.filename)
    && typeof patch.scanDetails?.name === 'string' && patch.scanDetails.name.length > 0)
}

/**
 * The name a person gave a scan, or null when it has none of its own. One saved in Name and notes (`saved`, nameSaved) is
 * its own whatever it reads. Otherwise the name a walk's file gets ("room-scan-2026-12-16T08-44-33", or
 * "autosave-room-scan-...") is not one. Nor is the session id the server names a scan from a headset, a video or photos by
 * when it came with no name ("sess-photo-20261225-015700-1a2b3c4d", scanNameFor in server/main.ts). Nor is the name of the
 * room a video, photos or tripod scan is in (`room`): the phone's upload page and tripod sent the room's name as the
 * scan's, so a scan sent from them into a room is named after it. A scan with a name goes by it, with when it was made
 * beside it; one without goes by when it was made.
 */
export function ownScanName(scan: Pick<ScanManifest, 'name' | 'source'>, about: { room?: string | null, saved?: boolean } = {}): string | null {
  const name = scan.name
  if (!name) return null
  if (about.saved) return name
  if (/^(autosave-)?room-scan-\d{4}-\d\d-\d\dT/.test(name) || isServerSessionId(name)) return null
  return about.room && fromPictures(scan) && isRoomName(name, about.room) ? null : name
}

export interface RoomScan {
  scanId: string
  filename: string
  /** The name a person gave the scan in the editor (ownScanName), or null. */
  name: string | null
  capturedAt: number | null
  things: number | null
  /** Made from a video, photos or a tripod rather than a walk (0014), with how many pictures it gave and left out. */
  upload: { from: 'video' | 'photos', pictures: number | null, droppedBlurry: number } | null
  /** Whether there is something to look at in 3D: a scan made from pictures has nothing until the server has built it. */
  built: boolean
}

export type MakeKind = 'model' | 'photoReal' | 'floorPlan' | 'deeper'

export type MakeState = 'make' | 'building' | 'ready' | 'failed' | 'needs-model' | 'needs-photos' | 'not-here' | 'no-scan'

export interface MakeRow {
  kind: MakeKind
  state: MakeState
  /** The job Make it queues. */
  job: WorldJobType
  /** Why it didn't build, with `failed` (A33c, 0016). */
  problem?: JobProblem
}

export interface RoomNote {
  id: string
  body: string
  createdAt: string
}

export interface RoomModel {
  room: HomeRoom
  lineUp: RoomLineUp
  /** "Not lined up with Home's other rooms." with Line up: not lined up, in a place with another room. */
  lineUpNews: boolean
  scans: RoomScan[]
  /** The scan the room stands on (`leadScan`), which Look around in 3D and Make it are for. */
  lead: RoomScan | null
  /** Every scan in the room came from a video, photos or a tripod (0014): nothing in it was named and only a walk does that. */
  fromPictures: boolean
  /** Of those, no distance was measured: the room's size isn't known, so its page shows its photo in place of a plan (decision 5). */
  shapeOnly: boolean
  /** What the server is building is the shape of a scan made from pictures, not a walk's 3D model. */
  buildingShape: boolean
  /** Null while the inventory is not read (or couldn't be). */
  things: { sure: RoomThing[], unsure: RoomThing[], notFound: RoomThing[] } | null
  /** The things the room's lead scan saw, for its rough plan. Empty while the inventory is not read. */
  onPlan: PlanThing[]
  /** Null when the server's report isn't known. */
  make: MakeRow[] | null
  /** The walk the room stands on sent no photos for 3D, which a job here needs: the page says so over Make more. */
  noPhotos: boolean
  notes: RoomNote[]
}

/** The jobs that make each of them, the one that starts it first. */
export const MAKE_JOBS: Readonly<Record<MakeKind, readonly WorldJobType[]>> = {
  model: ['lingbot-map-reconstruct'],
  photoReal: ['splat-train', 'splat-align', 'splat-finish'],
  floorPlan: ['floor-plan'],
  deeper: ['panoptic-scan', 'splat-detect'],
}

/** What is made from the photos for 3D. Without them the server refuses the job (KEYFRAME_JOB_TYPES, server/main.ts). */
const FROM_PHOTOS: readonly MakeKind[] = ['model', 'photoReal']

const MAKE_ORDER: readonly MakeKind[] = ['model', 'photoReal', 'floorPlan', 'deeper']

function uploadOf(scan: ScanManifest): RoomScan['upload'] {
  if (!fromPictures(scan)) return null
  return { from: scan.source === 'video-ingest' ? 'video' : 'photos', pictures: scan.keyframeCount ?? null, droppedBlurry: scan.droppedBlurry ?? 0 }
}

/** Whether these scans give a room's shape and not its size: there is one and each was made from pictures with no distance measured. */
export function shapeOnly(scans: readonly ScanManifest[]): boolean {
  return scans.length > 0 && !scans.some(sizeKnown)
}

/**
 * Whether a walk sent no photos for 3D: it has no photo session on the server (the sidecar's `sessionId` is null when
 * streaming never started, src/export/gltf.ts) and counts no photo sent.
 */
export function walkWithoutPhotos(scan: ScanManifest): boolean {
  return !fromPictures(scan) && !scan.sessionId && !(scan.qualitySummary?.keyframeCount)
}

function capturedMs(scan: ScanManifest): number | null {
  if (!scan.capturedAt) return null
  const ms = Date.parse(scan.capturedAt)
  return Number.isFinite(ms) ? ms : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readPhoto(value: unknown): RoomPhoto | null {
  if (!value || typeof value !== 'object') return null
  const photo = value as Record<string, unknown>
  const url = text(photo['url'])
  const u = num(photo['u'])
  const v = num(photo['v'])
  const width = num(photo['width'])
  const height = num(photo['height'])
  if (!url || u === null || v === null || !width || !height) return null
  return { url, u, v, width, height }
}

/** The inventory's rows, as `GET /worlds/:slug/inventory` answers them; null for an answer that isn't a list of rows. */
export function readInventory(value: unknown): InventoryThing[] | null {
  const rows = Array.isArray(value) ? value : (value && typeof value === 'object' && Array.isArray((value as { rows?: unknown }).rows) ? (value as { rows: unknown[] }).rows : null)
  if (!rows) return null
  const things: InventoryThing[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const id = text(row['id'])
    const label = text(row['label'])
    const scanId = text(row['scanId'])
    if (!id || !label || !scanId) continue
    const scanIds = Array.isArray(row['scanIds']) ? row['scanIds'].filter((item): item is string => typeof item === 'string') : [scanId]
    const photos = Array.isArray(row['photos']) ? row['photos'] : []
    things.push({
      id,
      label,
      labelSource: row['labelSource'] === 'person' ? 'person' : 'scan',
      description: text(row['description']),
      confidence: num(row['confidence']),
      position: readVec(row['position']),
      size: sizeOf(row['facts']),
      scanId,
      scanIds,
      photo: readPhoto(photos[0]),
    })
  }
  return things
}

function readVec(value: unknown): Vec3 | null {
  if (value === null || typeof value !== 'object') return null
  const [x, y, z] = ['x', 'y', 'z'].map((axis) => num((value as Record<string, unknown>)[axis]))
  return x === null || y === null || z === null ? null : { x: x!, y: y!, z: z! }
}

function sizeOf(facts: unknown): number {
  if (facts === null || typeof facts !== 'object') return 0
  return Math.hypot(...['lengthMm', 'widthMm', 'heightMm'].map((side) => num((facts as Record<string, unknown>)[side]) ?? 0)) / 1000
}

/**
 * The things `scan` saw, where they stand in its own frame: a place's positions taken back through where the scan stands.
 * With `placement`, where they stand once the scan is put there, which is how Home's plan draws it.
 */
export function thingsOnPlan(scan: ScanManifest | undefined, things: readonly InventoryThing[], placement: readonly number[] | null = null): PlanThing[] {
  const back = scan ? invertAffine(scan.localToWorld?.length === 16 ? scan.localToWorld : identityMatrix()) : null
  if (!scan || !back) return []
  const onto = placement ? multiplyMat4(placement, back) : back
  return things.flatMap((thing) => {
    if (!thing.position || !thing.scanIds.includes(scan.scanId)) return []
    const { x, z } = transformPoint(onto, thing.position)
    return [{ id: thing.id, label: thing.label, x, z, size: thing.size, confidence: thing.confidence, unsure: thingIsUnsure(thing) }]
  })
}

/** The tag id in a scan object's row id, `<scanId>:<objectId>:lod`, or null for another kind of row. */
export function rowObjectId(id: string, scanId: string): string | null {
  const prefix = `${scanId}:`
  if (!id.startsWith(prefix) || !id.endsWith(':lod')) return null
  const objectId = id.slice(prefix.length, -':lod'.length)
  return objectId && !objectId.startsWith('user-') ? objectId : null
}

/** Whether a find is one to check: under ROOM_UNSURE_BELOW and named by the scan, not a person. */
export function thingIsUnsure(thing: Pick<InventoryThing, 'confidence' | 'labelSource'>): boolean {
  return thing.labelSource === 'scan' && thing.confidence !== null && thing.confidence < ROOM_UNSURE_BELOW
}

function lineUpOf(scan: ScanManifest | undefined, world: WorldProject): RoomLineUp {
  if (!scan) return 'not'
  if (scan.calibrationStatus === 'verified' || scan.calibrationStatus === 'provisional') return 'lined-up'
  return isHandPlaced(world.editPatches ?? [], scan) ? 'by-hand' : 'not'
}

function jobsFor(kind: MakeKind, jobs: readonly WorldJob[], scanId: string): WorldJob[] {
  return jobs.filter((job) => job.scanId === scanId && MAKE_JOBS[kind].includes(job.type))
}

const running = (job: WorldJob): boolean => job.status === 'queued' || job.status === 'processing'
const made = (job: WorldJob): boolean => job.status === 'completed' && job.outcome !== 'skipped'

/**
 * How a scan's jobs of one kind stand: one is running or waits (the running one), one made it (the newest that did), or
 * the newest of them failed. Null with none of these. A Make more row and the editor's jobs line both go by it.
 */
export function madeState(kind: MakeKind, jobs: readonly WorldJob[], scanId: string): { state: 'building' | 'ready' | 'failed', job: WorldJob } | null {
  const own = jobsFor(kind, jobs, scanId).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  const run = own.find((job) => job.status === 'processing') ?? own.find(running)
  if (run) return { state: 'building', job: run }
  const done = own.find(made)
  if (done) return { state: 'ready', job: done }
  // The newest of the scan's own jobs says how the last try went.
  return own[0]?.status === 'failed' ? { state: 'failed', job: own[0] } : null
}

/** One Make more row: what the server can make, whether it is making it, has made it or needs the model first. */
function makeRow(kind: MakeKind, stages: ServerStages, jobs: readonly WorldJob[], lead: RoomScan | null, modelReady: boolean, noPhotos: boolean): MakeRow {
  const available = kind === 'model' ? stages.models : kind === 'photoReal' ? stages.photoReal : kind === 'floorPlan' ? stages.floorPlans : stages.deeper
  const job = MAKE_JOBS[kind][0]!
  // What the scan has, or is making, is said first: the stages say only what can be asked for. An upload with the phone's
  // planes is drawn its floor plan without the floor-plan stage (queueFloorPlanOnUpload in server/main.ts).
  const now = lead ? madeState(kind, jobs, lead.scanId) : null
  if (now?.state === 'building' || now?.state === 'ready') return { kind, state: now.state, job }
  if (!available) return { kind, state: 'not-here', job }
  if (!lead) return { kind, state: 'no-scan', job }
  if (kind === 'floorPlan' && !modelReady) return { kind, state: 'needs-model', job }
  if (now?.state === 'failed') return { kind, state: 'failed', job, problem: jobProblem(now.job.error) }
  if (noPhotos && FROM_PHOTOS.includes(kind)) return { kind, state: 'needs-photos', job }
  return { kind, state: 'make', job }
}

/** The four Make more rows for one scan: the room's newest on the phone, the picked one in the editor. */
export function makeRows(stages: ServerStages, jobs: readonly WorldJob[], scan: RoomScan | null, noPhotos: boolean): MakeRow[] {
  const modelReady = scan !== null && jobsFor('model', jobs, scan.scanId).some(made)
  return MAKE_ORDER.map((kind) => makeRow(kind, stages, jobs, scan, modelReady, noPhotos))
    // Deeper analysis is queued as whichever of its jobs the server has: panoptic-scan where it runs, else splat-detect.
    .map((row) => (row.kind === 'deeper' && stages.deeperJob ? { ...row, job: stages.deeperJob } : row))
}

/** When the newest finished job that made one of them ended, or null. */
export function madeAt(kind: MakeKind, jobs: readonly WorldJob[], scanId: string): number | null {
  const ends = jobsFor(kind, jobs, scanId).filter(made).map((job) => Date.parse(job.updatedAt ?? job.createdAt)).filter(Number.isFinite)
  return ends.length > 0 ? Math.max(...ends) : null
}

/**
 * The room `roomId` of `place`, from its world (null offline), the scans this phone hasn't sent, the inventory (null
 * while it isn't read) and the server's report (null when not known).
 */
export function roomModel(input: {
  place: Project
  world: WorldProject | null
  roomId: string
  waiting?: readonly WaitingScan[]
  inventory?: readonly InventoryThing[] | null
  /** The place's things with the room each is filed in, which Home counts too (`homeModel`'s `known`). */
  filed?: readonly { roomId: string }[] | null
  stages?: ServerStages | null
}): RoomModel | null {
  const { place, world, roomId } = input
  const home = homeModel(place, world, input.waiting ?? [], input.filed ?? null)
  const room = home.rooms.find((candidate) => candidate.id === roomId)
    ?? (place.areas ?? []).filter((area) => area.areaId === roomId && area.kind !== 'site').map((area): HomeRoom => ({
      id: area.areaId, name: area.name, things: null, scannedAt: null, linedUp: true, building: false, waiting: 0, sending: 0, latestScanId: null,
    }))[0]
  if (!room) return null
  if (!world) {
    return { room, lineUp: 'lined-up', lineUpNews: false, scans: [], lead: null, fromPictures: false, shapeOnly: false, buildingShape: false, things: null, onPlan: [], make: null, noPhotos: false, notes: [] }
  }
  const own = scansInRoom(place, world, roomId)
  const scans = own.map((scan): RoomScan => ({
    scanId: scan.scanId,
    filename: scan.filename,
    name: ownScanName(scan, { room: room.name, saved: nameSaved(world.editPatches, scan) }),
    capturedAt: capturedMs(scan),
    things: scan.detectionCount ?? null,
    upload: uploadOf(scan),
    built: scanBuilt(scan, world.jobs),
  }))
  const leading = leadScan(own, world.jobs)
  const lead = scans.find((scan) => scan.scanId === leading?.scanId) ?? null
  const lineUp = lineUpOf(leading, world)
  const lineUpNews = lineUp === 'not' && own.length > 0 && home.rooms.length >= 2

  let things: RoomModel['things'] = null
  if (input.inventory) {
    const byScan = new Map(own.map((scan) => [scan.scanId, scan.filename]))
    const mine = input.inventory
      .filter((row) => row.scanIds.some((id) => byScan.has(id)))
      .map((row): RoomThing => {
        const objectId = rowObjectId(row.id, row.scanId)
        return { ...row, objectId, filename: objectId ? byScan.get(row.scanId) ?? null : null }
      })
    things = {
      sure: mine.filter((row) => row.position && !thingIsUnsure(row)),
      unsure: mine.filter((row) => row.position && thingIsUnsure(row)),
      notFound: mine.filter((row) => !row.position),
    }
  }

  const make = input.stages ? makeRows(input.stages, world.jobs, lead, leading !== undefined && walkWithoutPhotos(leading)) : null

  // A note on one of the room's walks is the room's, as the editor lists it with the room picked (panelNotes in
  // src/viewer/viewer.ts): one written with a walk picked names the walk and no room. Keep the removed areas' notes
  // alongside their scans in No room set, with the notes that name no room, unless their walk is in a room.
  const walks = new Set(own.map((scan) => scan.scanId))
  const formerAreas = roomId === NO_ROOM_ID ? new Set(own.map((scan) => scan.areaId)) : null
  const inARoom = (scanId: string | null | undefined): boolean =>
    !!scanId && !walks.has(scanId) && world.scans.some((scan) => scan.scanId === scanId)
  const notes = (world.comments ?? [])
    .filter((comment: ReviewComment) => (!!comment.scanId && walks.has(comment.scanId)) || (formerAreas
      ? (comment.areaId ? formerAreas.has(comment.areaId) : !inARoom(comment.scanId))
      : comment.areaId === roomId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((comment) => ({ id: comment.commentId, body: comment.body, createdAt: comment.createdAt }))

  const underWay = own.filter((scan) => scanBuilding(scan, world.jobs))
  return {
    room, lineUp, lineUpNews, scans, lead,
    fromPictures: own.length > 0 && own.every(fromPictures),
    shapeOnly: shapeOnly(own),
    buildingShape: underWay.length > 0 && underWay.every(fromPictures),
    things,
    onPlan: thingsOnPlan(leading, input.inventory ?? []),
    make, noPhotos: make?.some((row) => row.state === 'needs-photos') ?? false, notes,
  }
}
