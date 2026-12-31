/**
 * Tripod's words (A27, docs/factory/29-footprint-redesign/0014), the design's word for word. The server's name is the
 * one Settings shows (`serverName`). Pure, so tests/unit/node/footprint_tripod.test.ts reads them as the page does.
 */
import { FINISH_COPY } from './finish-copy.ts'

/** The fixed words. */
export const TRIPOD_COPY = {
  title: 'Tripod',
  back: 'Home',
  howTitle: 'How this works',
  readyHead: 'Stand the tripod where it sees most of the room',
  readyBody: 'Spread the spots around the room, away from a straight line. Include the floor and ceiling at each spot. Step out of view.',
  start: 'Start turning',
  turningHead: 'Turning. Stay out of view.',
  turningBody: 'Turn in small steps, pausing for each photo. Tilt down to the floor and up to the ceiling. Keep wall edges in view.',
  gallery: 'Add photos from the gallery',
  spotDone: 'Spot done',
  later: 'Continue later',
  nothingHead: 'That turn took no photos',
  turnAgain: 'Turn again',
  /** What the preview is, for a screen reader, while the tripod moves. */
  seenMoving: 'What the phone sees as you move it',
  moveBody: 'Carry it a few steps to where it sees the room from another side.',
  discard: 'Discard',
  distanceTitle: 'How far apart are spot 1 and spot 2?',
  distanceBody: 'Measure along the floor. This helps set the scale if the scan can tell the two spots apart.',
  distanceLabel: 'Distance',
  distanceUnit: 'm',
  distanceUnits: 'Metres and centimetres. Feet would make the room about three times too big.',
  distanceHow: 'A tape is best. A normal step is about three quarters of a metre.',
  saveDistance: 'Save distance',
  skip: 'Skip',
  skipped: 'Right shape, size not known. Measuring spot 1 to spot 2 changes that.',
  addDistance: 'Add a distance',
  roomName: 'Room name',
  place: 'Place',
  /** No place yet: the save makes Home, as Finish's does (0009). */
  newHome: FINISH_COPY.newHome,
  change: 'Change',
  addSpot: 'Add another spot',
  atMost: (max: number) => `${max} spots is as far as this goes. Send it.`,
  discardSpot: 'Discard spot',
  keep: 'Keep it',
  saved: 'Saved. Open Tripod to carry on.',
  // Ours: the question before a scan the phone has not stored is left behind, and what is said once it is gone.
  leaveTitle: 'Leave without saving?',
  leave: 'Leave',
  leaveToSignIn: 'Leave and sign in',
  stay: 'Stay here',
  lost: "Tripod closed. What wasn't saved on this phone is gone.",
  carryOn: 'Carry on',
  tryAgain: 'Try again',
  details: 'Details',
} as const

/** How this works (A27b), with the server's name. */
export function howItWorks(server: string): string {
  return 'A phone on a tripod scans the room from a few spots. It needs no live scanning, so it works on phones that '
    + `can't scan as you walk. ${server} builds the room's shape from the photos but names nothing in it. Its size is `
    + 'known only if you measure one distance. 3\u00a0spots is the least that works. 5 is what we test with.'
}

/** The step under the title: Spot 2 of 5. */
export function spotOf(spot: number, of: number): string {
  return `Spot ${spot} of ${of}`
}

/** What the preview is, for a screen reader: What the phone sees from spot 2. */
export function seenFrom(spot: number): string {
  return `What the phone sees from spot ${spot}`
}

/** The count under the preview: 6 photos from this spot. */
export function photosFromSpot(count: number): string {
  return `${count} ${count === 1 ? 'photo' : 'photos'} from this spot`
}

/** Nothing taken: Spot 3 isn't done yet. Turn it again and stop now and then. */
export function spotNotDone(spot: number): string {
  return `Spot ${spot} isn't done yet. Turn it again and stop now and then.`
}

/** Move: Spot 2 done. Move the tripod. */
export function spotDoneMove(spot: number): string {
  return `Spot ${spot} done. Move the tripod.`
}

/** Under the preview while moving: 2 of 3 spots. 1 more before you can send. */
export function spotsBeforeSend(done: number, least: number): string {
  const more = least - done
  return `${done} of ${least} spots. ${more} more before you can send.`
}

/** A finished spot's row: Spot 1. 5 photos. */
export function spotRow(spot: number, photos: number): string {
  return `Spot ${spot}. ${photos} ${photos === 1 ? 'photo' : 'photos'}.`
}

/** Move's primary button: Start spot 3. */
export function startSpot(spot: number): string {
  return `Start spot ${spot}`
}

/** A measured distance, as the design writes it: 2.40 m. */
export function metresText(metres: number): string {
  return `${metres.toFixed(2)} m`
}

/** After Save distance (A27d2). */
export function measuredLine(metres: number): string {
  return `Distance saved for scaling. Spot 1 to spot 2 is ${metresText(metres)}.`
}

/** The send step's head (A27e1): 3 spots ready to send. */
export function spotsReady(spots: number): string {
  return `${spots} spots ready to send`
}

/** Under it: 17 photos from 3 spots. */
export function photosFromSpots(photos: number, spots: number): string {
  return `${photos} ${photos === 1 ? 'photo' : 'photos'} from ${spots} spots.`
}

/** The send button: Send to beta-red. */
export function sendTo(server: string): string {
  return `Send to ${server}`
}

/** While it sends (A27e2): Sending 17 photos to beta-red. 9 of 24 MB */
export function sendingPhotos(photos: number, server: string, sentMb: number, totalMb: number): string {
  return `Sending ${photos} ${photos === 1 ? 'photo' : 'photos'} to ${server}. ${sentMb} of ${totalMb} MB`
}

/** A 422 from the server. */
export function refusedSpots(server: string): string {
  return `${server} couldn't build a room from these spots. Add a spot that sees the room from another side, then send again.`
}

/** Ours: the phone has not stored the scan, or only part of it. */
export function unsavedScan(part: boolean): string {
  return part
    ? "Part of this scan isn't saved on this phone. Send it before you close this page or the app, or that part is lost."
    : "This scan isn't saved on this phone. Send it before you close this page or the app, or it is lost."
}

/** Ours: the line of the question before it is left behind. */
export function leaveUnsavedBody(part: boolean): string {
  return part
    ? "Part of this scan isn't saved on this phone. Leaving deletes that part."
    : "This scan isn't saved on this phone. Leaving deletes it."
}

/** No answer (A27e3), while the phone has the scan. */
export function notAnswering(server: string): string {
  return `${server} isn't answering. Scans save on this phone and send when it's back.`
}

/** A server whose report says it can't build from a tripod. */
export function cantBuildTripod(server: string): string {
  return `${server} can't build rooms from tripod photos yet.`
}

/** Discard's question (A27c3): Discard spot 2? */
export function discardSpotTitle(spot: number): string {
  return `Discard spot ${spot}?`
}

/** Its line: Its 6 photos are deleted from this phone. */
export function discardSpotBody(photos: number): string {
  return `Its ${photos} ${photos === 1 ? 'photo is' : 'photos are'} deleted from this phone.`
}

/** Home's row for a kept capture (A27f): Tripod scan, 2 of 3 spots. With enough to send it counts them alone. */
export function tripodRow(spots: number, least: number): string {
  return spots < least ? `Tripod scan, ${spots} of ${least} spots` : `Tripod scan, ${spots} spots`
}

/** Megabytes as the bar says them: whole, at least 1 once anything is there. */
export function megabytes(bytes: number): number {
  if (!(bytes > 0)) return 0
  return Math.max(1, Math.round(bytes / 1_000_000))
}
