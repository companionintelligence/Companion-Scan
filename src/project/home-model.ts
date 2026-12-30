/**
 * What Home (A06, A07) says about one place: its rooms with their things, when each was scanned, which are lined up,
 * which are building a 3D model and which hold a scan this phone hasn't sent (docs/factory/29-footprint-redesign/0004).
 *
 * A room is one of the place's areas, other than its whole-place `'site'` area, that holds a scan. A place's scans with
 * no room (saved before every walk named one, or into the whole place) are one row, No room set. Things are the
 * world's Things by area. A room is lined up when its newest scan's calibration is verified or provisional, or a person
 * placed it by hand (`isHandPlaced`). The tray, Not lined up yet, is drawn only with two rooms or more: one room has
 * nothing to line up with.
 *
 * DOM-free and Node-API-free (ADR 0002), so tests/unit/node/footprint_home.test.ts reads it as Home does.
 */
import type { PlaceArea, Project, ScanManifest, WorldJob, WorldJobType, WorldProject } from '../world/types.ts'
import { isHandPlaced } from '../world/scan-hand-placement.ts'
import { fromPictures } from '../world/scan-name.ts'
import { proposedMethods, readPlaceRegisterResult, registerApplyState } from '../world/register-proposal.ts'

/** The id of the row for a place's scans that have no room. */
export const NO_ROOM_ID = 'no-room'

/** The jobs that build a scan's 3D model: while one is queued or running, its room is Building 3D model. */
export const MODEL_BUILD_JOBS: ReadonlySet<WorldJobType> = new Set<WorldJobType>([
  'ingest',
  'extract-layers',
  'align-scan',
  'merge-points',
  'depth-reconstruct',
  'lingbot-map-reconstruct',
  'colmap-poses',
  'pose-refine',
  'splat-train',
  'splat-align',
  'splat-finish',
  'optimize-scan',
])

export interface HomeRoom {
  /** The area's id, or NO_ROOM_ID. */
  id: string
  /** The area's name; null for the row of scans with no room (its words are the page's). */
  name: string | null
  /** Its things, or null when they aren't known (offline). */
  things: number | null
  /** When its newest scan was captured (ms), or null when no scan says. */
  scannedAt: number | null
  /** Lined up, or with nothing to line up yet: a scan this phone holds, or a room whose size isn't known (0014). */
  linedUp: boolean
  building: boolean
  /** Scans of this room this phone hasn't sent, the one being sent among them. */
  waiting: number
  /** Of those, the ones being sent now. */
  sending: number
  /** The scan the room stands on (`leadScan`), which the 3D view opens on. */
  latestScanId: string | null
}

export interface HomeModel {
  /** The place, or null for the Home a first save will create. */
  projectId: string | null
  rooms: HomeRoom[]
  /** Every thing in the place, or null when not known. */
  things: number | null
  /** The rooms not lined up, when there are two rooms or more. */
  tray: HomeRoom[]
}

/** A scan this phone keeps and hasn't sent, by the place and room its scan entry names. */
export interface WaitingScan {
  projectId: string | null
  areaId: string | null
  /** Being sent now (the outbox row is uploading). */
  sending?: boolean
  /** A try has been made and it waits for the server, a connection or a sign-in. Not for one about to be sent. */
  waits?: boolean
}

function capturedMs(scan: Pick<ScanManifest, 'capturedAt'>): number | null {
  if (!scan.capturedAt) return null
  const ms = Date.parse(scan.capturedAt)
  return Number.isFinite(ms) ? ms : null
}

/** Newest first; a scan with no capture time last. */
function newestFirst(a: ScanManifest, b: ScanManifest): number {
  return (capturedMs(b) ?? -Infinity) - (capturedMs(a) ?? -Infinity)
}

/** The areas a room can be: not the place's whole-place `'site'` area. */
function roomAreas(place: Project | null): PlaceArea[] {
  return (place?.areas ?? []).filter((area) => area.kind !== 'site')
}

/** Whether the scan is lined up with the place, by its calibration or by a person's hand. */
export function scanLinedUp(scan: ScanManifest, world: Pick<WorldProject, 'editPatches'> | null): boolean {
  if (scan.calibrationStatus === 'verified' || scan.calibrationStatus === 'provisional') return true
  return isHandPlaced(world?.editPatches ?? [], scan)
}

/** Whether the server is building this scan's 3D now: a job that writes one is queued or running. */
export function scanBuilding(scan: ScanManifest, jobs: readonly WorldJob[]): boolean {
  return jobs.some((job) =>
    job.scanId === scan.scanId
    && MODEL_BUILD_JOBS.has(job.type)
    && (job.status === 'queued' || job.status === 'processing'))
}

/**
 * Whether the server is done with the scan and made it no 3D file. A walk or a tripod's photos has no file until its
 * camera solve (`colmap-poses`) writes one, under the name the scan has had since it was sent (`<session>.glb`), and that
 * job then lists it (`scan-glb`). A scan marked for a rescan whose solve ended without listing it has none to come: a
 * walk too short to solve is one, its solve skipped (queueWalkSolve in server/main.ts). So does one the server still
 * calls `processing`, its word for a session scan with no file on disk (readyStatusFor in server/main.ts): a solve
 * skipped on a server without COLMAP leaves a walk there, so do a solve that failed or wrote no file and a later job
 * that ran on a short walk. A scan sent with its own file, or one with no ended solve the world still lists, may have
 * its file.
 */
export function scanFileNeverMade(scan: ScanManifest, jobs: readonly WorldJob[]): boolean {
  if (scan.filename !== `${scan.sessionId}.glb`) return false
  if (scan.status !== 'needs-rescan' && scan.status !== 'processing') return false
  const own = jobs.filter((job) => job.scanId === scan.scanId)
  return !own.some((job) => job.artifacts?.some((artifact) => artifact.type === 'scan-glb'))
    && own.some((job) => job.type === 'colmap-poses' && (job.status === 'completed' || job.status === 'failed'))
}

/**
 * The jobs whose result is a shape to look at. A scan made from pictures keeps the status `processing` until a job writes
 * its 3D file and not every one of these does.
 */
const SHAPE_JOBS: ReadonlySet<WorldJobType> = new Set<WorldJobType>(['lingbot-map-reconstruct', 'colmap-poses', 'splat-train'])

/** Whether the scan came from a video, photos or a tripod (0014), as src/world/scan-name.ts tells it. */
export { fromPictures }

/** Whether the scan's true size is known: a walk's, or a tripod's sent with a distance. */
export function sizeKnown(scan: Pick<ScanManifest, 'source' | 'measured'>): boolean {
  return !fromPictures(scan) || scan.measured === true
}

/** Whether the scan has something to look at in 3D: a walk does once it is sent, pictures once the server has built them. */
export function scanBuilt(scan: ScanManifest, jobs: readonly WorldJob[]): boolean {
  return !fromPictures(scan) || scan.status !== 'processing'
    || jobs.some((job) => job.scanId === scan.scanId && SHAPE_JOBS.has(job.type) && job.status === 'completed' && job.outcome !== 'skipped')
}

/**
 * Whether the server has the scan's own 3D file, the `/scans/<filename>` a room's Download reads. The server keeps a scan
 * `processing` until that file is on disk (readyStatusFor in server/main.ts). A LingBot-Map cloud or a splat is a layer
 * beside it, so a scan made from pictures can be built (`scanBuilt`) with no file to give yet.
 */
export function scanFileReady(scan: ScanManifest, jobs: readonly WorldJob[] = []): boolean {
  if (scan.status === 'processing' || scanFileNeverMade(scan, jobs)) return false
  // A person reconstruction may finish with just a sequence of meshes.
  if (scan.source === 'person-capture') return jobs.some(job => job.scanId === scan.scanId &&
    job.artifacts?.some(artifact => artifact.type === 'scan-glb'))
  return true
}

/**
 * The scan a room stands on, from its scans newest first: the newest whose size is known, else the newest that is built,
 * else the newest. A video sent to a room that has been walked adds to it: the room stays the walk's, lined up as it was.
 */
export function leadScan(own: readonly ScanManifest[], jobs: readonly WorldJob[]): ScanManifest | undefined {
  return own.find(sizeKnown) ?? own.find((scan) => scanBuilt(scan, jobs)) ?? own[0]
}

/**
 * Home's model of a place, from the place, its world when the server answered, and the scans this phone hasn't sent.
 * With no world (offline, or not read yet) the rooms are the place's areas by name, with nothing known about them.
 *
 * `known` is the place's things as its inventory lists them, each with the room it is filed in (`homeThings`), or null
 * until they are read. They are what is counted. The world's own `things` are made by a matching job that most places have
 * never run, so a world with none says nothing about how many there are. One that has some is counted until `known` comes.
 */
export function homeModel(
  place: Project | null, world: WorldProject | null, waiting: readonly WaitingScan[] = [], known: readonly { roomId: string }[] | null = null,
): HomeModel {
  const projectId = place?.projectId ?? null
  const areas = roomAreas(place)
  const areaIds = new Set(areas.map((area) => area.areaId))
  const mine = waiting.filter((scan) => projectId !== null && scan.projectId === projectId)
  const inRoom = (id: string): WaitingScan[] =>
    mine.filter((scan) => (id === NO_ROOM_ID ? !scan.areaId || !areaIds.has(scan.areaId) : scan.areaId === id))
  const waitingIn = (id: string): number => inRoom(id).length
  const sendingIn = (id: string): number => inRoom(id).filter((scan) => scan.sending === true).length

  if (!world) {
    const rooms = areas.map((area): HomeRoom => ({
      id: area.areaId,
      name: area.name,
      things: null,
      scannedAt: null,
      linedUp: true,
      building: false,
      waiting: waitingIn(area.areaId),
      sending: sendingIn(area.areaId),
      latestScanId: null,
    }))
    return { projectId, rooms, things: null, tray: [] }
  }

  const scans = [...world.scans].sort(newestFirst)
  const roomOf = (scan: ScanManifest): string => (scan.areaId && areaIds.has(scan.areaId) ? scan.areaId : NO_ROOM_ID)
  const matched = world.things.length > 0
  const thingsIn = (id: string): number | null => {
    if (known) return known.filter((thing) => thing.roomId === id).length
    if (!matched) return null
    return world.things.filter((thing) => (id === NO_ROOM_ID ? !thing.areaId || !areaIds.has(thing.areaId) : thing.areaId === id)).length
  }
  const row = (id: string, name: string | null): HomeRoom | null => {
    const own = scans.filter((scan) => roomOf(scan) === id)
    const newest = own[0]
    const lead = leadScan(own, world.jobs)
    if (!newest || !lead) {
      // A room whose only scan is still on this phone: the server knows nothing of it yet.
      const unsent = waitingIn(id)
      if (!unsent) return null
      return { id, name, things: null, scannedAt: null, linedUp: true, building: false, waiting: unsent, sending: sendingIn(id), latestScanId: null }
    }
    return {
      id,
      name,
      things: thingsIn(id),
      scannedAt: capturedMs(newest),
      linedUp: !sizeKnown(lead) || scanLinedUp(lead, world),
      building: own.some((scan) => scanBuilding(scan, world.jobs)),
      waiting: waitingIn(id),
      sending: sendingIn(id),
      latestScanId: lead.scanId,
    }
  }

  const rooms = [
    ...areas.map((area) => row(area.areaId, area.name)),
    row(NO_ROOM_ID, null),
  ].filter((room): room is HomeRoom => room !== null)
  const tray = rooms.length >= 2 ? rooms.filter((room) => !room.linedUp) : []
  return { projectId, rooms, things: known ? known.length : matched ? world.things.length : null, tray }
}

/** A room's scans as Home files them, newest first: the place's scans in its area, or those in none for NO_ROOM_ID. */
export function scansInRoom(place: Project | null, world: Pick<WorldProject, 'scans'>, roomId: string): ScanManifest[] {
  const areaIds = new Set(roomAreas(place).map((area) => area.areaId))
  const roomOf = (scan: ScanManifest): string => (scan.areaId && areaIds.has(scan.areaId) ? scan.areaId : NO_ROOM_ID)
  return [...world.scans].sort(newestFirst).filter((scan) => roomOf(scan) === roomId)
}

/** Whether a place with this model has rooms: what decides between A06 and A07. */
export function hasRooms(model: HomeModel): boolean {
  return model.rooms.length > 0
}

/**
 * The marks a place is lined up with (Place settings > Lining up, A31): how many there are and the room they were left
 * in. A two-point frame has its two marks and any check points; the one-point tier has one. The frame records no room,
 * so the room is the one the first scan lined up against this frame was filed in: the walk that left the marks. A frame
 * from before frame ids, or a scan with no room, gives the count alone. Null with no frame.
 */
export function placeMarks(place: Project, world: Pick<WorldProject, 'scans'> | null): { count: number, room: string | null } | null {
  const frame = place.spatialFrame
  if (!frame) return null
  if (frame.method !== 'two-point-ground') return { count: 1, room: null }
  const count = 2 + (frame.checkPoints?.length ?? 0)
  const frameId = frame.frameId
  if (!frameId || !world) return { count, room: null }
  const first = world.scans
    .filter((scan) => scan.calibrationFrameId === frameId)
    .sort((a, b) => (capturedMs(a) ?? Infinity) - (capturedMs(b) ?? Infinity))[0]
  const area = first?.areaId ? roomAreas(place).find((candidate) => candidate.areaId === first.areaId) : undefined
  return { count, room: area?.name ?? null }
}

/**
 * Suggested fixes (A31): the alignment checks the editor lists (the newest readable `place-register` job for each scan,
 * src/viewer/register-proposal.ts) whose proposal can still be applied: nothing has moved since and it isn't applied.
 */
export function suggestedFixes(world: Pick<WorldProject, 'jobs' | 'scans' | 'editPatches'>): number {
  const seen = new Set<string>()
  let ready = 0
  // Jobs are newest first.
  for (const job of world.jobs) {
    if (job.type !== 'place-register' || !job.scanId || seen.has(job.scanId)) continue
    const result = readPlaceRegisterResult(job)
    if (!result) continue
    seen.add(job.scanId)
    if (proposedMethods(result).some((method) => registerApplyState(result, job.jobId, world.scans, world.editPatches, method) === 'ready')) {
      ready += 1
    }
  }
  return ready
}
