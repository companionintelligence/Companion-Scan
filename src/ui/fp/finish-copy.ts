/**
 * The words of Finish (the design's A15) and of saving and sending (A17, with A17f, Scans on this phone), copied from
 * the design. Where it gives an example and not a rule, the rule is here: counts in the singular, the walk's time as
 * "1 min 52 s", sizes in MB to the precision of the larger one and dates as "today at 21:20". `server` is the Scan
 * server's name as the camera's coach says it (beta-red).
 */

import type { CaptureGuidanceCode } from '../../shared/capture-guidance.ts'

export const FINISH_COPY = {
  // A15
  notComplete: "Some of the floor wasn't seen. Keep scanning to fill the outlined tiles or save it as it is.",
  tooDark: 'It was too dark in places.',
  roomName: 'Room name',
  objectName: 'Object name',
  checkObject: 'Check that you captured the object from all sides.',
  suggested: 'Suggested from the things found.',
  place: 'Place',
  newHome: 'Home (new)',
  change: 'Change',
  noPhotos: 'No photos for 3D were sent on this walk.',
  saveRoom: 'Save room',
  saveObject: 'Save object',
  keepScanning: 'Keep scanning',
  discard: 'Discard scan',
  nothingYet: 'Nothing to save yet. Walk a little further or discard the scan.',
  readOnly: 'This tab only shows the scan.',
  stop: 'Stop',
  coachReady: "Looks complete. Finish when you're ready.",
  // A17
  savingScan: 'Saving the scan',
  stillSending: 'Still sending. You can leave this screen and it carries on.',
  goHome: 'Go to Home',
  savedOnPhone: 'Saved on this phone',
  tryAgain: 'Try again',
  scansOnPhone: 'Scans on this phone',
  details: 'Details',
  keptLine: "It's kept on this phone with its 3D dots, photos and things, until it's sent or you delete it.",
  keepOpen: 'Keep the scan open',
  noCopyLine: 'The scan stays open, because ending it would lose its 3D dots.',
  // A17f
  scanRow: 'Scan',
  waiting: 'Waiting to send.',
  sending: 'Sending.',
  tooLarge: 'Too large to send.',
  delete: 'Delete',
  deleteTitle: 'Delete this scan?',
  deleteBody: "This phone holds the only copy of it. This can't be undone.",
  keepIt: 'Keep it',
  none: 'No scan is kept on this phone.',
} as const

const things = (count: number): string => (count === 1 ? '1 thing' : `${count} things`)

/** A walk's time: "52 s", "1 min 52 s", "2 min", "1 h 5 min". */
export function walkTime(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes} min` : `${minutes} min ${seconds % 60} s`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`
}

/** A warning about light, motion or upload progress is not evidence of a missing floor. */
export function verdictLine(ready: boolean, count: number, ms: number, codes?: readonly CaptureGuidanceCode[]): string {
  if (ready) return `Looks complete. ${things(count)} found in ${walkTime(ms)}.`
  if (!codes || codes.includes('sparse-floor')) return FINISH_COPY.notComplete
  if (codes.includes('tracking-interrupted') || codes.includes('closure-gap')) return 'Check that the walls line up before using this scan.'
  if (codes.includes('no-uploaded-keyframe')) return 'No 3D photos have arrived yet. Check the connection.'
  if (codes.includes('low-point-count')) return 'Move slowly past textured surfaces to collect more 3D points.'
  if (codes.includes('low-light')) return 'Add light and revisit the dark areas.'
  if (codes.includes('fast-motion')) return 'Repeat the fast parts of your walk more slowly.'
  if (codes.includes('reflective-surfaces')) return 'Check mirrors and glass from a different angle.'
  return 'Check the room edges before saving. You can keep scanning for more detail.'
}

/** A15's trouble lines use tracking segments, never the legacy speed counter. */
export function troubleLines(frameShifts: number, lowLightFrames: number, headset = false): string[] {
  const lines: string[] = []
  if (frameShifts > 0) {
    const times = frameShifts === 1 ? 'once' : frameShifts === 2 ? 'twice' : `${frameShifts} times`
    lines.push(`The ${headset ? 'headset' : 'phone'} lost its place ${times}, so parts may be out of place.`)
  }
  if (lowLightFrames > 0) lines.push(FINISH_COPY.tooDark)
  return lines
}

/** A15's 3D line: what becomes of the photos for 3D. `canBuild`: the server can build 3D now. */
export function threeDLine(server: string, sent: number, canBuild: boolean): string {
  if (sent <= 0) return FINISH_COPY.noPhotos
  return canBuild ? `${server} builds the 3D model after you save.` : `${server} keeps the photos until it can build 3D.`
}

/** A15b2's line in the pinned area. */
export function photosBeingRead(count: number): string {
  return count === 1
    ? 'Finding objects in 1 photo. Save will include the results.'
    : `Finding objects in ${count} photos. Save will include the results.`
}

/** A15's place changed after lining up. */
export function placeChangedLine(from: string, to: string): string {
  return `This walk was lined up with ${from}. In ${to} it saves as Not lined up.`
}

/** A17's title: "Saving Living room". */
export function savingTitle(name: string): string {
  return name.trim() ? `Saving ${name.trim()}` : FINISH_COPY.savingScan
}

/** A size in MB, to the precision `of` needs: one decimal under 10 MB, whole above. */
function megabytes(bytes: number, of: number): string {
  const mb = Math.max(0, bytes) / 1e6
  if (of / 1e6 >= 10) return String(Math.round(mb))
  const text = mb.toFixed(1)
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

/** A17's line under the bar: "Sending to beta-red. 3 of 5 MB", or the first half before the bytes are known. */
export function sendingLine(server: string, sent: number | null, total: number | null): string {
  if (sent === null || total === null || total <= 0) return `Sending to ${server}.`
  // A small, sparse model can otherwise read "0 of 0 MB" all the way through.
  const at = Math.max(0, Math.min(sent, total))
  if (total < 1000) return `Sending to ${server}. ${at} of ${total} bytes`
  if (total < 1e6) return `Sending to ${server}. ${Math.round(at / 1000)} of ${Math.round(total / 1000)} KB`
  return `Sending to ${server}. ${megabytes(at, total)} of ${megabytes(total, total)} MB`
}

/** A17c's toast on the page the save goes back to. */
export function savedToast(name: string): string {
  return name.trim() ? `${name.trim()} saved` : 'Scan saved'
}

/**
 * Photos for 3D this phone still holds as a walk ends: they are deleted unsent once the app is closed
 * (src/capture/held-frames.ts). The design has no words for it (ticket 0009's open questions).
 */
export function heldPhotosLine(held: number): string {
  return held === 1
    ? '1 photo for 3D is waiting to send. It\'s deleted if you close the app first.'
    : `${held.toLocaleString('en-US')} photos for 3D are waiting to send. They're deleted if you close the app first.`
}

/**
 * A save the server took that the phone had no room to keep a copy of first (src/capture/scan-outbox.ts): the scan is
 * safe, but the next one can't wait on this phone for the server. The design has no words for it.
 */
export const NOT_KEPT_LINE = 'This phone had no room to keep a copy. Free some space before the next scan.'

/** A17d's button. */
export function openRoom(name: string): string {
  return name.trim() ? `Open ${name.trim()}` : 'Open Home'
}

/** A17d's line: when it goes. Waiting for a sign-in has no words in the design (ticket 0009's open questions). */
export function goesLater(server: string, signIn: boolean): string {
  return signIn ? `It goes to ${server} once you sign in.` : `It goes to ${server} when you're back online.`
}

/** A17e's title. */
export function refusedTitle(server: string): string {
  return `${server} didn't take the scan`
}

/**
 * The save that kept no copy on the phone (rare): the design gives its buttons and why the scan stays open, not a
 * title. The refusal's title says what happened; with no Scan server, today's words.
 */
export function noCopyTitle(server: string | null): string {
  return server ? refusedTitle(server) : 'The model was not saved'
}

/** A17e for a scan too large for the server. */
export function tooBigLine(server: string): string {
  return `${server} can't take a scan this size. It's kept on this phone, where you can delete it.`
}

/** A17f's line at the top of the page. */
export function outboxIntro(server: string): string {
  return `Current server is ${server}. Each scan waits on this phone for its original server and account. You can delete a local copy here.`
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** When a scan was saved, as A17f's rows say it: "today at 21:20", "yesterday at 9:05", "9 Dec at 21:20". */
export function savedWhen(at: number, now: number): string {
  const when = new Date(at)
  const clock = `${when.getHours()}:${String(when.getMinutes()).padStart(2, '0')}`
  const day = (time: number): number => {
    const d = new Date(time)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  if (days === 0) return `today at ${clock}`
  if (days === 1) return `yesterday at ${clock}`
  const year = when.getFullYear() === new Date(now).getFullYear() ? '' : ` ${when.getFullYear()}`
  return `${when.getDate()} ${MONTHS[when.getMonth()]}${year} at ${clock}`
}

/** A17f's row title: "Living room, today at 21:20". */
export function outboxRowTitle(name: string | null, at: number, now: number): string {
  return `${name?.trim() || FINISH_COPY.scanRow}, ${savedWhen(at, now)}`
}

/** A17f's refused state: "Waiting to send. beta-red refused it (500)." */
export function refusedState(server: string, status: number | null): string {
  return status === null ? FINISH_COPY.waiting : `${FINISH_COPY.waiting} ${server} refused it (${status}).`
}
