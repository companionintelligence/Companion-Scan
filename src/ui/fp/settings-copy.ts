/**
 * Settings' words (A31; docs/factory/29-footprint-redesign/0005), copied from the design. Where the design gives an
 * example and not a rule, the rule is here: the server's name is `serverName()`'s, a count of walks reads "the walk"
 * and "the 12 walks". What a server makes is built from its capability report (`makesText`).
 */
import type { CaptureProfile } from '../../inference/prompt.ts'
import type { PlaceDeletionProblem } from '../../project/place-list.ts'
import { OPENCAGE_HOST } from '../../geo/geocode-consent.ts'
import type { AddressLookup, ServerStages } from '../../shared/server-capabilities.ts'

export const PROFILE_COPY = {
  home: { title: 'Home', secondary: 'Furniture, appliances and plants' },
  office: { title: 'Office', secondary: 'Monitors, desks and whiteboards' },
  warehouse: { title: 'Warehouse', secondary: 'Pallets, shelves and forklifts' },
  restaurant: { title: 'Restaurant', secondary: 'Tables, dishes and kitchen equipment' },
  farm: { title: 'Farm', secondary: 'Livestock, gates and machinery' },
  street: { title: 'Street', secondary: 'Signs, vehicles and benches' },
} satisfies Record<CaptureProfile, { title: string, secondary: string }>

export const SETTINGS_COPY = {
  title: 'Settings',
  profile: 'Scan environment',
  profileHint: 'Help your server recognize objects in this kind of space. This choice resets when you reopen Scan.',
  selectedProfile: 'Selected',
  back: 'Home',
  serverHeading: 'Your server',
  deviceHeading: 'This device',
  supportHeading: 'Help and privacy',
  connected: 'Connected',
  notAnswering: 'Not answering',
  namingReady: 'Naming things: Ready',
  namingNotWorking: 'Naming things: Not working',
  noServer: 'No server yet',
  /** A browser on a site that runs no server, in Home's card's words. */
  siteWithoutServer: 'No server here',
  siteWithoutServerLine: 'Scans stay on this phone and nothing gets named.',
  setUpServer: 'How to set one up',
  account: 'Account',
  memory: 'Companion Memory',
  memoryConnected: 'Connected',
  memoryNotReachable: 'Not reachable',
  memoryNotConnected: 'Not connected',
  photos: 'Photos for 3D',
  deletePhotos: 'Delete photos this phone sent',
  location: 'Location',
  appearance: 'Appearance',
  help: 'Help and tips',
  privacy: 'Privacy policy',
  accountDeletion: 'Manage or delete account',
  accountDestination: 'Opens Companion Hub in your browser.',
  legal: 'Legal notices',
  otherDevices: 'Other devices',
  about: 'About',
  tryAgain: 'Try again',
} as const

/** The server row's state line while it doesn't answer. */
export function notAnsweringText(name: string): string {
  return `${name} isn't answering.`
}

/** Under Naming things: Not working, what still works. */
export function namingNotWorkingText(name: string): string {
  return `${name} can't name things right now. Scans still save. Things get named once it works again.`
}

/** Under Companion Memory when the server can't reach it. A send made then fails and is not tried again
 * (server/memory_push.ts), so the words send people back to Share. */
export function memoryNotReachableText(name: string): string {
  return `${name} can't reach Companion Memory right now. Sending won't work until it can. Send again from Share once Memory is back.`
}

/** Under Photos for 3D. The switch carries A04's words when it asks. */
export function photosLine(name: string): string {
  return `Sends photos to ${name} while you walk, to build rooms in 3D.`
}

/** The row for scans kept on the phone, only while one waits. */
export function scansOnPhone(n: number): string {
  return `Scans on this phone (${n})`
}

export function waitingToSend(name: string): string {
  return `Waiting to send to ${name}`
}

export const DELETE_PHOTOS_COPY = {
  title: 'Delete the photos this phone sent?',
  action: 'Delete photos and scans',
  keep: 'Keep them',
} as const

/** The confirm's body: the walks this phone remembers sending to this server. */
export function deletePhotosBody(walks: number, name: string): string {
  const which = walks === 1 ? 'the walk' : `the ${walks} walks`
  return `This deletes the photos for 3D from ${which} this phone remembers sending to ${name}. The scans made from them ` +
    'are deleted too. That includes photos and scans still waiting on this phone. Walks this phone doesn\'t remember and ' +
    'walks from other phones aren\'t touched.'
}

export const SERVER_PAGE_COPY = {
  changeServer: 'Change server',
  details: 'Details',
  model: 'Model',
  signIn: 'Sign-in',
  on: 'On',
  off: 'Off',
  version: 'Version',
} as const

/**
 * Your server's sentence: what it makes, then what it doesn't. Things with photos and rough plans come from the walk
 * itself on any server that names things. The design's "Photo-real 3D runs on gpu-host.example" needs the report to
 * say where a stage runs, which it doesn't, so photo-real 3D is listed with the rest.
 */
export function makesText(makes: ServerStages, name: string): string {
  const yes: string[] = []
  const no: string[] = []
  if (makes.things) yes.push('things with photos')
  yes.push('rough plans')
  ;(makes.models ? yes : no).push('3D models')
  ;(makes.floorPlans ? yes : no).push('floor plans')
  ;(makes.photoReal ? yes : no).push('photo-real 3D')
  ;(makes.deeper ? yes : no).push('deeper analysis')
  const made = `Makes ${listText(yes)}.`
  return no.length ? `${made} Not on ${name}: ${listText(no)}.` : made
}

function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

export const ACCOUNT_COPY = {
  title: 'Companion Account',
  access: 'Access and data',
  signOut: 'Sign out',
  signIn: 'Sign in with Companion Account',
  signInLine: 'Finds your server and Companion Memory on your account.',
} as const

export function signedInAs(account: string | null): string {
  return account ? `Signed in as ${account}.` : 'Signed in.'
}

/** What the sign-in found: the server and Companion Memory, each when the account has one. */
export function foundOnAccount(server: string | null, memory: boolean): string | null {
  if (!server && !memory) return null
  const found = [server, memory ? 'Companion Memory' : null].filter((item): item is string => !!item)
  return `Found on your account: ${listText(found)}.`
}

export const LOCATION_COPY = {
  suggest: 'Suggest the nearest place',
  // Nothing suggests a place yet (Nearby places is a non-goal of 0005). The switch lets a new place be saved where the
  // phone is (`newPlacePose`, src/main.ts), so its line says that.
  suggestLine: 'When Scan knows where this phone is, a new place is saved there.',
  lookUp: 'Look up street addresses',
} as const

/**
 * The address switch's line, by where the server's lookups go. The same yes as the walk's question
 * (src/geo/geocode-consent.ts): with it each scan tells the server it may look up the street (server/gis/scan_address.ts).
 * The phone itself sends its position to no lookup. Scan has no lookup of a typed address.
 */
export function lookUpLine(lookup: AddressLookup): string {
  return lookup.via === 'companion-hub'
    ? 'Your Scan server sends a scan\'s position, rounded to about 11 m, to OpenCage through Companion\'s cloud, to name the street.'
    : `Your Scan server sends a scan's position, rounded to about 11 m, to OpenCage (${OPENCAGE_HOST}), to name the street.`
}

export const APPEARANCE_COPY = {
  label: 'Appearance',
  system: 'Match phone',
  light: 'Light',
  dark: 'Dark',
} as const

/**
 * Other devices. The design asks for one line each and gives none: these say what each one is, from the README's
 * table of builds. Open for the owner to word (0005's open question).
 */
export const OTHER_DEVICES = [
  { name: 'Scan for Quest', line: 'Scans rooms on a Quest 3 or 3S, with the headset\'s own app.' },
  { name: 'Scan Mapper', line: 'Maps rooms on a Quest 3 from a web page in an app.' },
  { name: 'Companion Scan Editor', line: 'The desktop app for Windows, macOS and Linux. It opens places in 3D and serves this app to phones.' },
] as const

export const ABOUT_COPY = {
  developerTools: 'Developer tools',
  cameraCheck: 'Camera check',
  compassBench: 'Compass bench',
  smokePage: 'Smoke page',
  gimbalLink: 'Gimbal link',
  autoPhotos: 'Auto photos',
  frameHeading: 'Frame heading',
} as const

export function versionText(version: string): string {
  return `Version ${version}`
}

/** The web app only: where things in the camera's view get named. */
export const NAMING_COPY = {
  title: 'Where things get named',
  device: 'On this device',
  // The model's words are not in the design, which draws the two choices and no more (0005's open questions).
  download: 'Download it',
  carryOn: 'Finish the download',
  tryAgain: 'Try again',
  remove: 'Remove it from this device',
  downloading: 'Downloading the AI model',
  mayGo: 'Your browser may delete it when space runs low.',
} as const

/** A size as the model's lines say it. Null until the server has said how big the model is. */
type Size = string | null

/** Nothing gets named on this device until the model is here. */
export function modelAbsentLine(total: Size): string {
  return `This device needs the AI model before it can name things.${total ? ` It's ${total}.` : ''}`
}

export function modelPartLine(have: string, total: Size): string {
  return `The AI model isn't all here yet: ${total ? `${have} of ${total}` : have}. Nothing gets named on this device until it is.`
}

export function modelDownloadingLine(have: string, total: Size): string {
  return total ? `${have} of ${total}` : 'Checking its size'
}

export function modelReadyLine(total: Size): string {
  return `The AI model is on this device${total ? `, ${total}` : ''}.`
}

export function modelNoRoomLine(total: Size): string {
  return `This device doesn't have enough free space for the AI model.${total ? ` It's ${total}.` : ''}`
}

export const MODEL_FAILED_LINE = 'The AI model didn\'t finish downloading. What\'s here is kept.'

export function namingOnServer(name: string): string {
  return `On ${name}`
}

/**
 * Place settings (A31) and Home's More (A07). The rows' values when a place has something are not in the design, which
 * draws a place with no address, no map position and no bigger place: Placed, a type that was never set and the name
 * sheet's Save follow the design's words elsewhere (the map's toast, Not set, Save place). 0005's open questions name
 * them for the owner.
 */
export const PLACE_SETTINGS_COPY = {
  more: 'More',
  title: 'Place settings',
  back: 'Home',
  name: 'Name',
  type: 'Type',
  address: 'Address',
  notSet: 'Not set',
  onTheMap: 'On the map',
  notOnTheMap: 'Not on the map',
  placed: 'Placed',
  placedByScan: 'From a scan',
  bigger: 'Part of a bigger place',
  none: 'None',
  rooms: 'Rooms and floors',
  noRooms: 'No rooms yet',
  liningUp: 'Lining up',
  marks: 'Marks',
  fixes: 'Suggested fixes',
  // The Details tab's own rows.
  notes: 'Notes',
  addNotes: 'Add',
  location: 'Location',
  contents: 'What\'s here',
  things: 'Things',
  scans: 'Scans',
  lastScanned: 'Last scanned',
  notScanned: 'Not yet',
  added: 'Added',
  sharedWithYou: 'Shared with you',
  deletePlace: 'Delete place',
  save: 'Save',
  nameMissing: 'Give the place a name.',
  notSaved: 'Could not save this place. Try again.',
} as const

/** Rooms and floors' value: 4 rooms. */
export function roomsText(n: number): string {
  if (n === 0) return PLACE_SETTINGS_COPY.noRooms
  return `${n} ${n === 1 ? 'room' : 'rooms'}`
}

/** Marks' value: 2, left in Kitchen. The room is left off when no scan says where the marks were left. */
export function marksText(count: number, room: string | null): string {
  return room ? `${count}, left in ${room}` : String(count)
}

export function deletePlaceTitle(name: string): string {
  return `Delete ${name}?`
}

export function deletePlaceBody(server: string): string {
  return `This deletes the place, its rooms and reference photos from ${server}. Move or delete its scans and linked places first. This can't be undone. If it was published to Companion Memory, that copy and its shares stay until you remove it there, under Scanned Places.`
}

/** The toast once a place is gone, in the design's form for a change (Cabinet moved.). */
export function placeDeletedText(name: string): string {
  return `${name} deleted.`
}

/** Why a place wasn't deleted: a fact, then what to do. */
export function placeNotDeletedText(name: string, reason: PlaceDeletionProblem): string {
  switch (reason) {
    case 'needs-connection':
      return `${name} wasn't deleted. Check the connection and try again.`
    case 'has-places':
      return `${name} has places inside it. Take them out of it in the editor first.`
    case 'has-scans':
      return `${name} still has scans. Move or delete them individually first.`
    case 'pending':
      return `Sync this device's scans and calibration for ${name} before deleting it.`
    case 'refused':
      return `${name} wasn't deleted. Try again.`
  }
}
