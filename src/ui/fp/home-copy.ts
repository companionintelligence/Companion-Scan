/**
 * The words of Home (A06, A07) and the place switcher with New place and Move (A08), from the wave's design, word for
 * word (docs/factory/29-footprint-redesign/0004). DOM-free, so tests/unit/node/footprint_home.test.ts and the startup
 * word budget (tests/support/startup-budget.ts) read them as the pages do. The words of what arrives later (Share and
 * Nearby) come with their tickets.
 */
import type { LucideName } from '../icons.ts'
import type { MemberRole } from '../../world/types.ts'
import { PERSON_CAPTURE_ENABLED } from '../../capture/person-capture-feature.ts'

/** Home's fixed words. */
export const HOME_COPY = {
  settings: 'Settings',
  noServer: 'No server yet. Scans stay on this phone and nothing gets named.',
  connect: 'Connect',
  noRooms: 'No rooms yet',
  /** In place of the place's name, with places to open and none chosen. Not the design's, which draws no such Home. */
  choosePlace: 'Choose a place',
  /** Under More ways to scan. */
  also: 'More',
  quick: 'Quick capture',
  quickLine: 'Photo, voice or text',
  sharedRoom: 'Start or join a room',
  sharedRoomLine: 'Scan with a second device',
  emptyPlan: 'Each room you scan joins this plan.',
  /** The bar at the foot, beside Scan a room. On a wide screen the editor is the 3D view too: one button for both. */
  thisPlace: 'This place',
  see3d: 'See in 3D',
  viewAndEdit: 'View and edit',
  askAi: 'Ask AI',
  edit: 'Edit',
  ownAi: 'Use your own AI',
  moreWays: 'More ways to scan',
  trayHeading: 'Not lined up yet',
  trayLine: 'Line them up to add them to your plan.',
  lineUp: 'Line up',
  rooms: 'Rooms',
  ways: 'Ways to scan',
  scanRoom: 'Scan a room',
  noLiveScanning: 'This phone can\'t scan as you walk',
  // A computer's, in the words of the page that sent it back to Home (cantStartWords in ./problem-copy.ts).
  noLiveHere: 'Live scanning isn’t available here',
  // Why, over a plain http link: the page isn't secure, so the camera can't open on any phone. The same words as the
  // start screen's verdict for that page (`probeVerdict`, src/ar/preflight.ts).
  needsHttps: 'Camera and AR need HTTPS. Ask for the https:// link.',
  building: 'Building 3D model',
  waiting: 'Waiting to send',
  sending: 'Sending',
  noRoom: 'No room set',
} as const

/** On a headset's browser, under Look around in 3D: the place's headset editor. Ours: the design draws no headset. */
export const EDIT_IN_VR = 'Edit this place in VR'

/** One of Home's Ways to scan. */
export type WayId = 'whole-home' | 'object' | 'person' | 'tripod' | 'video' | 'photos' | 'iphone'

export interface Way {
  id: WayId
  icon: LucideName
  title: string
  /** Its second line; empty where the name says it. */
  line: string
  /** Needs a phone that scans as you walk. */
  live: boolean
  /** The server builds the room's shape from it, so a server that can't says so under it. */
  rebuilds: boolean
}

/**
 * More ways to scan, in order. Scan a room is the bar's own. Person and Photo-real on this iPhone, iOS's alone, are rows of
 * their own on the page.
 */
export const WAYS: readonly Way[] = [
  { id: 'whole-home', icon: 'house', title: 'Whole home', line: '', live: true, rebuilds: false },
  { id: 'object', icon: 'orbit', title: 'Object', line: 'Circle one thing', live: true, rebuilds: false },
  ...(PERSON_CAPTURE_ENABLED ? [
    { id: 'person', icon: 'person-standing', title: 'Person', line: 'A 3D recording of someone moving.', live: false, rebuilds: false } as const,
  ] : []),
  { id: 'tripod', icon: 'rotate-3d', title: 'Tripod control', line: '3 to 5 spots, no walking', live: false, rebuilds: true },
  { id: 'photos', icon: 'images', title: 'Photos', line: '', live: false, rebuilds: true },
  { id: 'video', icon: 'video', title: 'Video', line: '', live: false, rebuilds: true },
  { id: 'iphone', icon: 'aperture', title: 'Photo-real on this iPhone', line: 'Made on this iPhone. Nothing is sent.', live: false, rebuilds: false },
]

/** The line under Tripod, Video and Photos when the server can't rebuild shapes. */
export function cantRebuildLine(server: string): string {
  return `${server} can't build rooms from these yet.`
}

/** The empty plan's label for a screen reader. */
export function emptyPlanLabel(place: string): string {
  return `${place}'s plan, empty. ${HOME_COPY.emptyPlan}`
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}.`
}

/**
 * A place's line under its name: 4 rooms. 44 things. With no rooms, Home says No rooms yet. A place whose things
 * aren't known (a shared place read from the list), or that has none yet, gives its rooms alone: 2 rooms
 */
export function placeMeta(rooms: number, things: number | null): string {
  if (rooms === 0 && !things) return HOME_COPY.noRooms
  const parts = [count(rooms, 'room', 'rooms')]
  if (things) parts.push(count(things, 'thing', 'things'))
  // One fact alone is a label, as No rooms yet is, so it ends with no full stop.
  return parts.length > 1 ? parts.join(' ') : parts[0]!.slice(0, -1)
}

/** A day as Home says it: today, or the day and month (9 Dec), with the year when it isn't this one. */
export function dayWords(at: number, now: number = Date.now()): string {
  if (new Date(at).toDateString() === new Date(now).toDateString()) return 'today'
  const date = new Date(at)
  const month = date.toLocaleString('en-GB', { month: 'short' })
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return `${date.getDate()} ${month}${sameYear ? '' : ` ${date.getFullYear()}`}`
}

/** When a room was scanned, as its row says it: Scanned today. or Scanned 9 Dec. */
export function scannedWhen(scannedAt: number, now: number = Date.now()): string {
  return `Scanned ${dayWords(scannedAt, now)}.`
}

/**
 * A room row's line: 18 things. Scanned today. A room not lined up says so in place of when. Things not known (offline,
 * or a scan not sent yet) leave the count out, as no things yet does; with nothing to say the line is empty.
 */
export function roomMeta(things: number | null, when: string | null, linedUp: boolean): string {
  const parts = things ? [count(things, 'thing', 'things')] : []
  if (!linedUp) parts.push('Not lined up.')
  else if (when) parts.push(when)
  return parts.join(' ')
}

/**
 * The buttons of Home's notice cards (./home.ts `notice`, src/ui/seen-notice.ts). The design has no words for them:
 * Past scans is the history drawer's own title (index.html `#history-title`) and Not now closes a card, as it closes
 * the queue's banner on Home (src/ui/queue-notice.ts).
 */
export const HOME_NOTICE_COPY = {
  pastScans: 'Past scans',
  notNow: 'Not now',
} as const

/** Things in Home (A23, 0013): the search and the place's things by room. */
export const THINGS_COPY = {
  rooms: 'Rooms',
  things: 'Things',
  details: 'Details',
  clear: 'Clear',
  empty: 'No things yet. Things appear as you scan rooms.',
  offline: 'Searching what\'s on this phone.',
  checkThese: 'Check these',
} as const

/** The line under the plan: what its markers are for, and how many of the place's things have no spot on it. */
export function mapHint(marked: number, things: number): string {
  const missing = things - marked
  return `Tap a marker to see what it is.${missing > 0 ? ` ${missing} more under Things.` : ''}`
}

/** The search's placeholder: Find a thing in Home. With no place open (an empty name), Find a thing. */
export function findThingIn(place: string): string {
  return place ? `Find a thing in ${place}` : 'Find a thing'
}

/** The answers' count: 2 things called lamp. */
export function thingsCalled(count: number, words: string): string {
  return `${count} ${count === 1 ? 'thing' : 'things'} called ${words}`
}

/** No answers: Nothing called drill in Home. Try another word, or look in another place. */
export function nothingCalled(words: string, place: string): string {
  if (!place) return `Nothing called ${words}. Open a place to look in it.`
  return `Nothing called ${words} in ${place}. Try another word, or look in another place.`
}

/**
 * What search found once the place opened without some rooms, which it couldn't look in: "Nothing called bed in the rooms that
 * opened. Bedroom didn't open in 3D." `found` is how many it said, as "3 things called shelf", or null for none.
 */
export function inRoomsThatOpened(found: string | null, words: string, missing: string): string {
  return `${found ?? `Nothing called ${words}`} in the rooms that opened. ${missing}`
}

/** The row that opens the finds to check: Check these (3). */
export function checkTheseCount(count: number): string {
  return `${THINGS_COPY.checkThese} (${count})`
}

/** An answer's line: Living room. Seen today. A thing no scan dates gives its room alone. */
export function seenIn(room: string, seenAt: number | null, now: number = Date.now()): string {
  return seenAt === null ? `${room}.` : `${room}. Seen ${dayWords(seenAt, now)}.`
}

/** A thing two scans or more saw: Seen in 2 scans, last today. */
export function seenInScans(scans: number, last: number | null, now: number = Date.now()): string {
  return last === null ? `Seen in ${scans} scans.` : `Seen in ${scans} scans, last ${dayWords(last, now)}.`
}

/** The place switcher (A08). */
export const PLACES_COPY = {
  title: 'Places',
  open: 'Open',
  notInPlace: 'Not in a place',
  moveToPlace: 'Move to a place',
  newPlace: 'New place',
  shared: 'Shared with you',
  // The two ways to see them, and what the map says. Ours: the design lists them alone.
  list: 'List',
  map: 'Map',
  noneOnMap: 'No place has a map position yet.',
  notOnMap: 'Not on the map',
  more: 'More',
  rename: 'Rename',
  details: 'Details',
  remove: 'Delete',
  /** What the app's icon does: over a place, then on Places itself. */
  allPlaces: 'places',
  backToPlace: 'back to your place',
} as const

/**
 * The pill on a place shared with this account, by the role it holds there: the share control's words (A29). An owner's
 * place isn't shared, and a scanner's key never lists places, so neither has words.
 */
export const SHARED_ROLE_WORDS: Readonly<Partial<Record<MemberRole, string>>> = {
  viewer: 'Can look',
  commenter: 'Can comment',
  editor: 'Can edit',
}

/** The pill on a place with scans this phone hasn't sent. */
export function scansWaiting(n: number): string {
  return `${n} ${n === 1 ? 'scan' : 'scans'} waiting to send`
}

/** The row for scans saved before every scan had a place. */
export function olderScans(n: number): string {
  return `${n} older ${n === 1 ? 'scan' : 'scans'}`
}

/** New place (A08), with its one error. */
export const NEW_PLACE_COPY = {
  title: 'New place',
  name: 'Name',
  placeholder: 'Workshop',
  type: 'Type',
  types: ['Home', 'Workshop', 'Shop', 'Rental', 'Office', 'Other'],
  save: 'Save place',
  nameMissing: 'Give the place a name.',
} as const

/** The type New place starts on. */
export const NEW_PLACE_FIRST_TYPE = NEW_PLACE_COPY.types[0]

/** The Move sheet for older scans. */
export const MOVE_COPY = {
  body: 'Choose the place they belong to.',
  move: 'Move',
} as const

export function moveTitle(n: number): string {
  return `Move ${olderScans(n)}`
}
