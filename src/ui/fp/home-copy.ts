/**
 * The words of Home (A06, A07) and the place switcher with New place and Move (A08), from the wave's design, word for
 * word (docs/factory/29-footprint-redesign/0004). DOM-free, so tests/unit/node/footprint_home.test.ts and the startup
 * word budget (tests/support/startup-budget.ts) read them as the pages do. The words of what arrives later (Share, More,
 * the search, Nearby and Shared with you) come with their tickets.
 */
import type { LucideName } from '../icons.ts'
import type { MemberRole } from '../../world/types.ts'

/** Home's fixed words. */
export const HOME_COPY = {
  settings: 'Settings',
  noServer: 'No server yet. Scans stay on this phone and nothing gets named.',
  connect: 'Connect',
  noRooms: 'No rooms yet',
  emptyPlan: 'Each room you scan joins this plan.',
  lookAround: 'Look around in 3D',
  trayHeading: 'Not lined up yet',
  trayLine: 'Sits apart from the plan until you line it up.',
  lineUp: 'Line up',
  rooms: 'Rooms',
  ways: 'Ways to scan',
  scanRoom: 'Scan a room',
  useTripod: 'Use a tripod',
  noLiveScanning: 'This phone can\'t scan as you walk',
  building: 'Building 3D model',
  waiting: 'Waiting to send',
  sending: 'Sending',
  noRoom: 'No room set',
} as const

/** One of Home's Ways to scan. */
export type WayId = 'whole-home' | 'object' | 'person' | 'tripod' | 'video' | 'photos' | 'iphone'

export interface Way {
  id: WayId
  icon: LucideName
  title: string
  line: string
  /** Needs a phone that scans as you walk. */
  live: boolean
  /** The server builds the room's shape from it, so a server that can't says so under it. */
  rebuilds: boolean
}

/** Ways to scan, in the design's order. Photo-real on this iPhone is iOS's alone. */
export const WAYS: readonly Way[] = [
  { id: 'whole-home', icon: 'house', title: 'Whole home', line: 'One walk through every room, saved as one plan.', live: true, rebuilds: false },
  { id: 'object', icon: 'orbit', title: 'Object', line: 'One thing in 3D, scanned as you circle it.', live: true, rebuilds: false },
  { id: 'person', icon: 'person-standing', title: 'Person', line: 'A 3D recording of someone moving.', live: false, rebuilds: false },
  { id: 'tripod', icon: 'rotate-3d', title: 'Tripod', line: 'The room\'s shape from 3 to 5 spots. No walking needed.', live: false, rebuilds: true },
  { id: 'video', icon: 'video', title: 'Video', line: 'The room\'s shape from a video.', live: false, rebuilds: true },
  { id: 'photos', icon: 'images', title: 'Photos', line: 'The room\'s shape from 20 or more photos.', live: false, rebuilds: true },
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
 * aren't known (a shared place read from the list) gives its rooms alone: 2 rooms.
 */
export function placeMeta(rooms: number, things: number | null): string {
  if (rooms === 0 && !things) return HOME_COPY.noRooms
  const parts = [count(rooms, 'room', 'rooms')]
  if (things !== null) parts.push(count(things, 'thing', 'things'))
  return parts.join(' ')
}

/** When a room was scanned, as its row says it: today, or the day and month (9 Dec), with the year when it isn't this one. */
export function scannedWhen(scannedAt: number, now: number = Date.now()): string {
  if (new Date(scannedAt).toDateString() === new Date(now).toDateString()) return 'Scanned today.'
  const date = new Date(scannedAt)
  const month = date.toLocaleString('en-GB', { month: 'short' })
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return `Scanned ${date.getDate()} ${month}${sameYear ? '' : ` ${date.getFullYear()}`}.`
}

/**
 * A room row's line: 18 things. Scanned today. A room not lined up says so in place of when. Things not known (offline,
 * or a scan not sent yet) leave the count out; with nothing to say the line is empty.
 */
export function roomMeta(things: number | null, when: string | null, linedUp: boolean): string {
  const parts = things === null ? [] : [count(things, 'thing', 'things')]
  if (!linedUp) parts.push('Not lined up.')
  else if (when) parts.push(when)
  return parts.join(' ')
}

/** The place switcher (A08). */
export const PLACES_COPY = {
  title: 'Your places',
  open: 'Open',
  notInPlace: 'Not in a place',
  moveToPlace: 'Move to a place',
  newPlace: 'New place',
  shared: 'Shared with you',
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
