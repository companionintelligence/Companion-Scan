/**
 * The 3D view's words (A19 to A22), copied from the footprint design's copy lists. Ticket 0012
 * (docs/factory/29-footprint-redesign/0012-3d-view.md) says which are ours, where the design has none.
 */
import { savedWhen } from './finish-copy.ts'
import { isItA } from './walk-copy.ts'

export const VIEW_COPY = {
  dots: '3D dots',
  model: '3D model',
  photoReal: 'Photo-real',
  share: 'Share',
  /** The back button's label while the room has no name to show. */
  back: 'Back',
  stillOpening: 'Still opening. Big rooms take longer on this phone.',
  failedHint: 'Try again, or open it on a computer.',
  tryAgain: 'Try again',
  details: 'Details',
  hint: 'Drag to look around. Pinch to zoom. Two fingers to move.',
  plan: 'Plan',
  measure: 'Measure',
  show: 'Show',
  recenter: 'Recenter',
  north: 'N',
  start: 'Start',
  close: 'Close',
  notBuilt: 'Not built yet',
  things: 'Things',
  names: 'Names on things',
  floorTiles: 'Floor tiles',
  path: 'Path you walked',
  photos: 'Where photos were taken',
  surfaces: 'Flat surfaces',
  lidar: 'LiDAR points (iPhone)',
  scans: 'Scans',
  allScans: 'All scans',
  moreLayers: 'More layers',
  floorGrid: 'Floor grid',
  mapUnderneath: 'Map underneath',
  lineUpMarks: 'Line-up marks',
  distance: 'Distance',
  area: 'Area',
  tapTwo: 'Tap two points.',
  tapSecond: 'Tap the second point.',
  tapCorners: 'Tap the corners. Tap the first corner again to close it.',
  onDots: 'Measured on the 3D dots, so it\'s rough.',
  onModel: 'Measured on the 3D model.',
  onSurface: 'Measured on a scanned surface or a thing\'s box, so it\'s rough.',
  undoPoint: 'Undo point',
  clear: 'Clear',
  miss: 'No surface there. Tap on the dots.',
  missNoDots: 'No surface there. Tap on something in the room.',
  roughPlan: 'Rough plan',
  floorPlan: 'Floor plan',
  roughCaption: 'Rough plan from your walk',
  planNotBuilt: 'Not built yet. It needs the 3D model first.',
  makeFloorPlan: 'Make floor plan',
  whatItIs: 'What it is',
  howSure: 'How sure',
  notSureWhat: 'The AI isn\'t sure what this is.',
  addedByYou: 'Added by you',
  size: 'Size',
  weight: 'Weight',
  brand: 'Brand',
  modelName: 'Model',
  condition: 'Condition',
  seen: 'Seen',
  notes: 'Notes',
  addNote: 'Add a note',
  yes: 'Yes',
  rename: 'Rename',
  showIn3d: 'Show in 3D',
  move: 'Move',
  hide: 'Hide',
  remove: 'Remove',
  undo: 'Undo',
  moving: 'Drag it along the floor.',
  done: 'Done',
  cancel: 'Cancel',
  hidden: 'Hidden from the 3D view and plans.',
  showIt: 'Show it',
  aiGuess: '(AI guess)',
  notFound: 'Named from a photo. Its place in the room wasn\'t found.',
  placeIt: 'Place it',
  tapWhere: 'Tap where it is.',
  name: 'Name',
  save: 'Save',
  add: 'Add',
} as const

/** A19b1: "Opening Living room in 3D." A room whose name isn't known, as when its place didn't load, is "this room". */
export function openingRoom(room: string): string {
  return `Opening ${room || 'this room'} in 3D.`
}

/** A19b2: "Living room didn't open in 3D." A room whose name isn't known: "This room didn't open in 3D." */
export function roomDidntOpen(room: string): string {
  return `${room || 'This room'} didn't open in 3D.`
}

/** Rooms that didn't open, named together: "Kitchen and Office didn't open in 3D." */
export function roomsDidntOpen(rooms: readonly string[]): string {
  const named = rooms.length > 1 ? `${rooms.slice(0, -1).join(', ')} and ${rooms.at(-1)}` : rooms[0] ?? ''
  return roomDidntOpen(named)
}

// ── The editor opening a place (docs/factory/31-editor-opening/0001) ─────────

/** Under the rooms when the place has taken 10 seconds. The phone app says the same, ending "on this phone". */
export const STILL_OPENING = 'Still opening. Big rooms take longer over a slow connection.'

/** A place with more rooms than its view can name counts them in: "12 of 30 rooms in." */
export function roomsIn(done: number, of: number): string {
  return `${done} of ${of} ${of === 1 ? 'room' : 'rooms'} in.`
}

/** Under "Maple House didn't open in 3D." when none came: "None of its 4 rooms arrived." */
export function noneArrived(rooms: number): string {
  return rooms === 1 ? "Its room didn't arrive." : `None of its ${rooms} rooms arrived.`
}

/** A19: the count bubble's name, "7 things here". */
export function thingsHere(count: number): string {
  return `${count} ${count === 1 ? 'thing' : 'things'} here`
}

/** A21: "Walls from beta-red's floor plan. Rough, not a survey." */
export function wallsFrom(server: string): string {
  return `Walls from ${server}'s floor plan. Rough, not a survey.`
}

/** A21: "This wall: about 3.4 m" */
export function thisWall(metres: number): string {
  return `This wall: about ${roundOne(metres)} m`
}

/** A22's head: "Living room, Home". */
export function thingWhere(room: string | null, place: string | null): string {
  return [room, place].filter((part): part is string => Boolean(part)).join(', ')
}

/** A22: "Sure (92%)" or "Not sure (54%)", on the camera's 60% line. */
export function howSure(confidence: number, unsure: boolean): string {
  return `${unsure ? 'Not sure' : 'Sure'} (${Math.round(confidence * 100)}%)`
}

/** A22: "Is it a cabinet?", the camera's question. */
export function isItThis(label: string): string {
  return isItA(label)
}

/** A22: "About 1.2 m wide". */
export function sizeWide(metres: number): string {
  return `About ${roundOne(metres)} m wide`
}

/** A22: "About 40 kg". */
export function weightAbout(grams: number): string {
  const kg = grams / 1000
  return kg < 1 ? `About ${Math.round(grams)} g` : `About ${kg < 10 ? roundOne(kg) : Math.round(kg)} kg`
}

const CONDITION_WORDS: Record<string, string> = {
  new: 'New',
  like_new: 'Like new',
  good: 'Good',
  fair: 'Fair',
  poor: 'Poor',
  broken: 'Broken',
}

/** A22: a condition in the design's words, or null for one it has none for ("n/a"). */
export function conditionWord(condition: string | undefined): string | null {
  return condition ? CONDITION_WORDS[condition] ?? null : null
}

/** A22's Seen, from its scan's date: "Today at 21:20". */
export function seenWhen(at: number, now: number): string {
  const when = savedWhen(at, now)
  return when.charAt(0).toUpperCase() + when.slice(1)
}

/** A22's Details: "Named on: beta-red." */
export function namedOn(server: string): string {
  return `Named on: ${server}.`
}

/** A22's Details: "Found in: today's scan, photo 214." The photo only when its number is known. */
export function foundIn(at: number | null, now: number, photo: number | null): string {
  const scan = at === null ? 'this scan' : scanDay(at, now)
  return `Found in: ${scan}${photo === null ? '' : `, photo ${photo}`}.`
}

function scanDay(at: number, now: number): string {
  const when = savedWhen(at, now)
  if (when.startsWith('today')) return 'today\'s scan'
  if (when.startsWith('yesterday')) return 'yesterday\'s scan'
  return `the scan of ${when.replace(/ at .*$/, '')}`
}

/** A22's Details: "Position: 1.2 m right and 3.4 m ahead of where the walk started.", or "2 m behind where". */
export function positionFromStart(right: number, ahead: number): string {
  const side = `${roundOne(Math.abs(right))} m ${right < 0 ? 'left' : 'right'}`
  const along = `${roundOne(Math.abs(ahead))} m ${ahead < 0 ? 'behind' : 'ahead of'}`
  return `Position: ${side} and ${along} where the walk started.`
}

/** A22's Details: "Id: 7640c885". */
export function thingId(id: string): string {
  return `Id: ${id.replace(/[^0-9a-z]/gi, '').slice(0, 8) || id.slice(0, 8)}`
}

/** A22's toasts: "Cabinet moved.", "Cabinet removed.", "Toy box added." */
export function thingMoved(name: string): string {
  return `${name} moved.`
}

export function thingRemoved(name: string): string {
  return `${name} removed.`
}

export function thingAdded(name: string): string {
  return `${name} added.`
}

/** The compass and scale bar's one name: "Compass, north is up and to the left. Scale bar, 1 m." */
export function compassAndScale(needleRad: number, northKnown: boolean, scale: string): string {
  return `Compass, ${northKnown ? 'north' : 'the start'} is ${pointsTo(needleRad)}. Scale bar, ${scale}.`
}

/** Where a needle at this angle (clockwise from up, radians) points, in words. */
function pointsTo(rad: number): string {
  const deg = ((rad * 180 / Math.PI) % 360 + 360) % 360
  const ways = ['up', 'up and to the right', 'to the right', 'down and to the right', 'down', 'down and to the left', 'to the left', 'up and to the left']
  return ways[Math.round(deg / 45) % 8]
}

/** One decimal, without a trailing ".0": 2.3, 2, 11.5. */
export function roundOne(value: number): string {
  return String(Number(value.toFixed(1)))
}

/**
 * Today's measure and scale words in the design's: "≈ 2.50 m" reads "About 2.5 m", "2.50 units" reads "2.5 units",
 * "≈ 2.50 m · unit not confirmed" reads "About 2.5 m, unit not checked". The unit rule stays today's
 * (`distanceLabel`, `scaleBarLabel`, `measureUnitFor`); only the words change. A length in metres is always "About" on
 * the dots: they are rough even where the scan recorded metres.
 */
export function measureWords(label: string): string {
  const match = /^(≈ )?(-?[\d.]+) (cm|m²|m|units²|units?)( · unit not confirmed)?$/.exec(label.trim())
  if (!match) return label
  const [, , number, unit, unconfirmed] = match
  const value = unit === 'cm' ? String(Math.round(Number(number))) : roundOne(Number(number))
  if (unit.startsWith('unit')) {
    const square = unit.endsWith('²')
    return `${value} ${value === '1' && !square ? 'unit' : 'units'}${square ? '²' : ''}`
  }
  return `About ${value} ${unit}${unconfirmed ? ', unit not checked' : ''}`
}

/**
 * The scale bar's label in the design's words. A bar is a round length, so a metric one stays bare ("1 m", "50 cm");
 * the others follow {@link measureWords}.
 */
export function scaleWords(label: string): string {
  if (!label.startsWith('≈') && !label.includes('unit')) return label
  return measureWords(label)
}

// ── Home in 3D (A24, 0013) ──────────────────────────────────────────────────

/** Home in 3D's fixed words. */
export const HOME_VIEW_COPY = {
  lineUp: 'Line up',
  rooms: 'Rooms',
  apart: "These rooms aren't lined up yet, so they stand side by side.",
} as const

/** The title: Home in 3D. */
export function placeIn3d(place: string): string {
  return `${place} in 3D`
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** Opening: Opening Home in 3D. 3 rooms, 35 things. Things not known leave the count of things out. */
export function openingPlace(place: string, rooms: number, things: number | null): string {
  const what = things === null ? `${count(rooms, 'room', 'rooms')}.` : `${count(rooms, 'room', 'rooms')}, ${count(things, 'thing', 'things')}.`
  return `${openingNamed(place)} ${what}`
}

/** A place switched to, before its record says how many rooms it has: Opening Lake cabin in 3D. */
export function openingNamed(place: string): string {
  return `Opening ${place} in 3D.`
}

/** A room not drawn: Bedroom isn't lined up, so it isn't shown. */
export function notShown(room: string): string {
  return `${room} isn't lined up, so it isn't shown.`
}

/** A tapped room: Living room. 18 things. */
export function roomThings(room: string, things: number | null): string {
  return things === null ? `${room}.` : `${room}. ${count(things, 'thing', 'things')}.`
}

/** The tapped room's button: Open Living room. */
export function openRoom(room: string): string {
  return `Open ${room}`
}

// ── Line up by hand (A26, 0013) ─────────────────────────────────────────────

/** Line up's fixed words. */
export const LINE_UP_COPY = {
  cancel: 'Cancel',
  done: 'Done',
  turn: 'Turn',
  turnLeft: '15° left',
  turnRight: '15° right',
  nudge: 'Nudge',
  left: 'Left',
  right: 'Right',
  up: 'Up',
  down: 'Down',
  accept: 'Accept match',
  discard: 'Discard',
  noMatchNext: 'Line it up by hand, or drag it closer and match again.',
  undo: 'Undo',
} as const

/** The title: Line up Bedroom. */
export function lineUpTitle(room: string): string {
  return `Line up ${room}`
}

/** The line under the title: Drag Bedroom into place. Turn it with two fingers. */
export function dragInto(room: string): string {
  return `Drag ${room} into place. Turn it with two fingers.`
}

/** The match button and the sheet's title: Match to Hall. */
export function matchTo(room: string): string {
  return `Match to ${room}`
}

/** The match button while the server matches: Matching to Hall. */
export function matchingTo(room: string): string {
  return `Matching to ${room}`
}

/** A busy server: Another match is running on beta-red. Try again in a moment. */
export function matchBusy(server: string): string {
  return `Another match is running on ${server}. Try again in a moment.`
}

/** The toast after Done: Bedroom placed by hand. */
export function placedByHand(room: string): string {
  return `${room} placed by hand.`
}

/** The toast after Accept match: Bedroom lined up with Hall. */
export function linedUpWith(room: string, neighbour: string): string {
  return `${room} lined up with ${neighbour}.`
}
