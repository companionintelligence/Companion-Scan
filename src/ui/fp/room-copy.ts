/**
 * The Room page's words (A18), copied from the footprint design's copy list. Ticket 0011
 * (docs/factory/29-footprint-redesign/0011-room-page.md) says which are ours, where the design has none.
 */
import { UPLOAD_RESULT_NOTE } from '../../capture/upload-expectation.ts'
import { MEMORY_KEEPS_COPY } from '../../shared/memory-keep.ts'
import { savedWhen } from './finish-copy.ts'
import { serverProblemText } from './problem-copy.ts'
import { isItA } from './walk-copy.ts'

export const ROOM_COPY = {
  more: 'More',
  rename: 'Rename',
  download: 'Download',
  // Ours: a Download the server answered with 404. Its 3D file isn't made yet, which is not the server being away.
  fileNotReady: 'This room\'s 3D file isn\'t ready yet.',
  removeRoom: 'Remove room',
  keepIt: 'Keep it',
  linedUp: 'Lined up',
  placedByHand: 'Placed by hand',
  notLinedUp: 'Not lined up',
  lineUp: 'Line up',
  planCaption: 'Rough plan from your walk',
  planMeasured: 'Drawn from the walls your phone measured',
  planReading: 'Drawing your map…',
  planWaiting: 'Your map comes here once this scan is on your server.',
  planNone: 'This scan has no floor to draw. Scan the room again to get a map.',
  // A room made from a video, photos or a tripod with no distance measured (A28, 0014).
  shapeOnly: 'Shape only, size not measured.',
  noThings: 'No things.',
  onlyNamedLive: UPLOAD_RESULT_NOTE,
  lookAround: 'Look around in 3D',
  scanAgain: 'Scan again',
  things: 'Things',
  checkThese: 'Check these',
  yes: 'Yes',
  remove: 'Remove',
  notFound: 'Named from a photo. Its place in the room wasn\'t found.',
  // A22b1: the row's way into the 3D view to put it where it is (0012). Add a thing ends Things (decision 20).
  placeIt: 'Place it',
  addThing: 'Add a thing',
  makeMore: 'Make more from this room',
  model: { title: '3D model', meta: 'A solid model of the room, built from the photos for 3D.' },
  photoReal: { title: 'Photo-real 3D', meta: 'Looks like the photos from every side.' },
  floorPlan: { title: 'Floor plan', meta: 'Walls drawn from the 3D model. Rough, not a survey.' },
  deeper: { title: 'Deeper analysis', meta: 'Finds every surface and object in the photos.' },
  makeIt: 'Make it',
  makeNow: 'Make it now',
  makesItself: 'Starts by itself when you finish scanning.',
  building: 'Building',
  ready: 'Ready',
  open: 'Open',
  needsModel: 'Needs the 3D model first',
  noPhotos: 'This scan didn\'t send photos for 3D. Turn on Photos for 3D, then scan the room again.',
  turnOn: 'Turn on',
  scans: 'Scans',
  deleteScan: 'Delete scan',
  notes: 'Notes',
  noNotes: 'No notes yet.',
  addNote: 'Add a note',
  // Ours: the design has no words for these.
  roomName: 'Room name',
  name: 'Name',
  save: 'Save',
  add: 'Add',
  note: 'Note',
  noName: 'Give the room a name.',
  // A thing's Rename on the room page (thing-rows.ts) asks for the thing's name, not the room's.
  noThingName: 'Give the thing a name.',
  noNote: 'Write the note first.',
  notSaved: 'Could not save this. Try again.',
  deleteScanTitle: 'Delete this scan?',
  scanDeleted: 'Scan deleted.',
  scanPending: 'Scan deletion is pending until its job stops.',
  scanChanged: 'This scan changed or moved. Check the room and try again.',
  linkedRoom: 'This room contains other areas. Move them in the editor first.',
  // Photos for 3D are on by now, so only the scan is left to do.
  noPhotosButOn: 'This scan didn\'t send photos for 3D. Scan the room again.',
  thingsLoading: 'Reading what this room holds…',
} as const

/** The meta line: "Scanned today at 21:20. 18 things." Either sentence is left out when it isn't known. */
export function roomMeta(scannedAt: number | null, things: number | null, now: number): string {
  const parts: string[] = []
  if (scannedAt !== null) parts.push(`Scanned ${savedWhen(scannedAt, now)}.`)
  if (things !== null) parts.push(`${things} ${things === 1 ? 'thing' : 'things'}.`)
  return parts.join(' ')
}

/** A scan row's title: "Today at 21:20", "9 Dec at 18:05". */
export function scanWhen(at: number, now: number): string {
  const words = savedWhen(at, now)
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A scan row's lines for one made from pictures: "From 32 photos." and "3 blurry photos skipped." A video's are ours. */
export function uploadLines(from: 'video' | 'photos', pictures: number | null, droppedBlurry: number): string[] {
  const line = from === 'video' ? 'From a video.' : pictures === null ? 'From photos.' : `From ${pictures} ${pictures === 1 ? 'photo' : 'photos'}.`
  return droppedBlurry > 0 ? [line, `${droppedBlurry} blurry ${droppedBlurry === 1 ? 'photo' : 'photos'} skipped.`] : [line]
}

/** A room's photo, for a screen reader. */
export function photoOf(room: string | null): string {
  return room ? `Photo of ${room}` : 'Photo of the room'
}

/** A scan row's line: "18 things." The design's "Walk, 1 min 52 s." isn't recorded with a scan (0011's open question). */
export function scanLine(things: number | null): string {
  return things === null ? '' : `${things} ${things === 1 ? 'thing' : 'things'}.`
}

export function buildingNews(server: string): string {
  return `Building the 3D model on ${server}.`
}

/** A room the server is making from a video, photos or a tripod. */
export function buildingShape(server: string): string {
  return `Building the room's shape on ${server}.`
}

export function waitingNews(server: string): string {
  return `Saved on this phone. Waiting to send to ${server}.`
}

export function notLinedUpNews(place: string): string {
  return `Not lined up with ${place}'s other rooms.`
}

/** Check these' question on an unsure find: "Is this a toy?" */
export function isThisA(label: string): string {
  return isItA(label).replace(/^Is it /, 'Is this ')
}

export function showAllThings(count: number): string {
  return `Show all ${count} things`
}

export function notOnServer(server: string): string {
  return `Not on ${server}. Whoever set up ${server} can add it.`
}

export function notesNudge(place: string): string {
  return `Notes are for you and the people you share ${place} with.`
}

export function removeRoomTitle(name: string): string {
  return `Remove ${name}?`
}

export function removeRoomBody(place: string): string {
  return `This removes the room from ${place}. Its scans and photos stay in ${place} under “No room set”.`
}

/** The server deletes the named scan globally, independent of its current filing. */
export function deleteScanBody(filename: string, things: number | null, server: string): string {
  const thingWords = things ? ` and its ${things} ${things === 1 ? 'thing' : 'things'}` : ''
  return `This permanently deletes ${filename}${things ? ',' : ' and'} its photos${thingWords} from ${server}, even if the scan moves to another room or place. ${MEMORY_KEEPS_COPY}`
}

export function roomRemoved(name: string): string {
  return `${name} removed.`
}

/**
 * Ours: the page can't read what the room holds. With a copy from an earlier answer (`fromLastVisit`) the page still shows
 * that copy's things, so the line says where they come from; notes and what the room can make wait for the server.
 */
export function cantRead(server: string, fromLastVisit = false): string {
  return fromLastVisit
    ? `Can't reach ${server} now. What you see is from your last visit and may have changed. Notes and what it can make show when it's back.`
    : `Can't reach ${server} now. Its things, notes and what it can make show when it's back.`
}

/** Ours: cantRead, where the server asks for a sign-in first. */
export function signInToRead(server: string, fromLastVisit = false): string {
  const asks = serverProblemText({ kind: 'sign-in' }, server)
  return `${asks} ${fromLastVisit ? 'What you see is from your last visit and may have changed.' : "This room's things and notes show once you do."}`
}

/** Ours: a change a server refused. */
export function notChanged(server: string): string {
  return `${server} didn't take that change. Try again.`
}

/** What a room's plan is drawn from. Its floor's area is said only when the walls round it were measured, in metres. */
export function planCaptionOf(measured: boolean, areaM2: number | null = null): string {
  if (!measured) return ROOM_COPY.planCaption
  return areaM2 === null ? `${ROOM_COPY.planMeasured}.` : `${ROOM_COPY.planMeasured}. ${areaM2.toFixed(1)} m².`
}
