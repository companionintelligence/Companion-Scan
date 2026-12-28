/**
 * What a scan is called. The name a scan is stored under is not always one a person gave it. A walk's file is named by
 * when it was made. The server names a scan from a headset, a video or photos by its session id when it came with no
 * name. The phone's upload page and tripod send the name of the room a scan goes into as the scan's. `ownScanName` is the
 * name a person gave the scan, or null. `shownScanName` is the name it goes by wherever it is named to a person or to
 * another tool (a download's file name, the title of its Companion Memory event, the agent tools' answers): its own, else
 * its room's, else what it is stored under.
 *
 * Node-API-free on purpose (ADR 0002): the editor, the phone's pages and the server all read it.
 */
import { isWalkFileName } from '../shared/scan-name.ts'
import { isServerSessionId } from '../shared/session-id.ts'
import type { EditPatch, PlaceArea, ScanManifest, ScanSource } from './types.ts'

/** The sources a room's shape comes from without a walk. */
const PICTURE_SOURCES: ReadonlySet<ScanSource> = new Set<ScanSource>(['video-ingest', 'photo-ingest', 'station-dome'])

/** Whether the scan came from a video, photos or a tripod (0014): the server builds its shape and names nothing in it. */
export function fromPictures(scan: Pick<ScanManifest, 'source'>): boolean {
  return scan.source !== undefined && PICTURE_SOURCES.has(scan.source)
}

const fold = (name: string): string => name.trim().toLocaleLowerCase()

/** Whether a name is a room's, as the phone matches a typed name to its room (roomNamed, src/ui/fp/room-name.ts): trimmed, case ignored. */
export function isRoomName(name: string, room: string): boolean {
  const wanted = fold(name)
  return wanted !== '' && wanted === fold(room)
}

/** What tells a scan's own name from one it was given: the name of the room it is in and whether a person saved its name. */
export interface ScanNameAbout {
  room?: string | null
  saved?: boolean
}

/**
 * Whether a person saved a name for the scan in Name and notes: a details patch that gives it one (the scope-'scan' patch
 * with no matrix that server/world/scan_details.ts writes). The row's name is then the last one saved. The last of them
 * decides: Undo of the scan's first name puts back the name it was stored under with `own: false`, so it has none saved again.
 */
export function nameSaved(patches: readonly EditPatch[] | null | undefined, scan: Pick<ScanManifest, 'scanId' | 'filename'>): boolean {
  let saved = false
  for (const patch of patches ?? []) {
    if (patch.scope === 'scan' && !Array.isArray(patch.transform?.matrix)
      && (patch.scanId === scan.scanId || patch.targetId === scan.filename)
      && typeof patch.scanDetails?.name === 'string' && patch.scanDetails.name.length > 0) saved = patch.scanDetails.own !== false
  }
  return saved
}

/**
 * The name of the room the scan is filed in, as its Place's areas have it, or null when it is in none. The Place's own
 * area (its site) is no room, as Home lists none for it (src/project/home-model.ts).
 */
export function scanRoomName(scan: Pick<ScanManifest, 'areaId'>, areas: readonly PlaceArea[] | null | undefined): string | null {
  const area = scan.areaId ? areas?.find((candidate) => candidate.areaId === scan.areaId && candidate.kind !== 'site') : undefined
  return typeof area?.name === 'string' && area.name.trim() ? area.name.trim() : null
}

/** What `ownScanName` needs to know about a scan, from its world's edit patches and its Place's areas. */
export function aboutScanName(scan: Pick<ScanManifest, 'scanId' | 'filename' | 'areaId'>, patches: readonly EditPatch[] | null | undefined,
  areas: readonly PlaceArea[] | null | undefined): ScanNameAbout {
  return { room: scanRoomName(scan, areas), saved: nameSaved(patches, scan) }
}

/**
 * The name a person gave a scan, or null when it has none of its own. The name a walk's file gets
 * ("room-scan-2026-12-16T08-44-33", or "autosave-room-scan-...") is not one. Nor is the session id the server names a scan
 * from a headset, a video or photos by when it came with no name ("sess-photo-20261225-015700-1a2b3c4d", scanNameFor in
 * server/main.ts). Those two stay what the scan is stored under even when a details patch holds them: Undo of a rename in
 * Name and notes saves the name the scan had before, and one sent to a server that takes no `own: false` (nameSaved) is a
 * plain save. Nor is the name of the room a video, photos or tripod scan is in
 * (`room`): the phone's upload page and tripod send the room's name as the scan's, so a scan sent from them into a room is
 * named after it. Moved to no room or to another room, it goes by that name again. One saved in Name and notes (`saved`,
 * nameSaved) is its own even when it reads as its room's. A scan with a name goes by it, with when it was made beside it;
 * one without goes by when it was made.
 */
export function ownScanName(scan: Pick<ScanManifest, 'name' | 'source'>, about: ScanNameAbout = {}): string | null {
  const name = scan.name
  if (!name) return null
  if (isWalkFileName(name) || isServerSessionId(name)) return null
  if (about.saved) return name
  return about.room && fromPictures(scan) && isRoomName(name, about.room) ? null : name
}

/**
 * The name a scan goes by when it is named to a person or another tool: its own (ownScanName), else the name of the room
 * it is in, else `otherwise` (what a page calls a scan with neither, such as when it was made), else what it is stored
 * under (its session id, a walk's file name), else its id. A file, a Memory event and an agent's answer give no
 * `otherwise`: in no room they go by what the scan is stored under.
 */
export function shownScanName(scan: Pick<ScanManifest, 'name' | 'source' | 'scanId'>, about: ScanNameAbout = {}, otherwise: string | null = null): string {
  return ownScanName(scan, about) ?? (about.room || otherwise || scan.name || scan.scanId)
}
