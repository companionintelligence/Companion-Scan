/**
 * The words of Things and More during a walk (the design's A13 and A14, with A12's dot card and bubble), copied from
 * the design. Counts follow its pattern in the singular too. `server` is the Scan server's name as the camera's
 * coach says it (beta-red).
 */

import { addressReach, type AddressReach } from '../../agents/agent-setup.ts'

export const WALK_COPY = {
  // A13, Things
  missing: 'Something missing?',
  addThing: 'Add a thing',
  rename: 'Rename',
  remove: 'Remove',
  checkThese: 'Check these',
  notSure: 'Not sure',
  yes: 'Yes',
  spotNotFound: 'Spot not found',
  namedFromPhoto: "Named from a photo. Its place in the room wasn't found.",
  empty: 'Nothing found yet. Things appear as you walk.',
  undo: 'Undo',
  // A13, Add a thing and What is it?
  plate: 'Point at the thing and tap it.',
  cancel: 'Cancel',
  miss: 'No surface there. Move closer and tap again.',
  whatIsIt: 'What is it?',
  nameIt: 'Name it',
  add: 'Add',
  save: 'Save',
  // A14, More
  more: 'More',
  photos3d: 'Photos for 3D',
  offForWalk: 'Off for this walk.',
  pausePhotos: 'Pause photos',
  pauseLine: 'Stops photos for naming and for 3D until you turn it off.',
  photosPaused: 'Photos paused',
  recordPerson: 'Record a person here',
  personUnavailable: 'Not during a walk on this phone. Finish first, then use Ways to scan > Person.',
  roomOutline: 'Room outline',
  roomOutlineLine: 'When you save, walk along the walls to measure them.',
  checkLinesUp: 'Check it lines up',
  // Only in a build with the live stream on (VITE_ENABLE_WEBRTC_LIVE); the editor's side is Watch a scan live.
  shareLive: 'Share live',
  shareLiveLine: 'Shows this walk in the editor as you scan.',
  tips: 'Scanning tips',
  discard: 'Discard scan',
  // A04's question, asked when Photos for 3D is turned on and was never answered
  sendPhotos: 'Send photos for 3D',
  notNow: 'Not now',
  // The Sending sheet
  stopSending: 'Stop sending',
  keepSending: 'Keep sending',
  // A14c2
  discardTitle: 'Discard this scan?',
  keepScanning: 'Keep scanning',
  // A14c1
  leaveTitle: 'Leave this scan?',
  leaveBody: 'Save it as a room, or keep scanning.',
  saveRoom: 'Save room',
} as const

const things = (count: number): string => (count === 1 ? '1 thing' : `${count} things`)

/** A13's title: "14 things so far". */
export function thingsSoFar(count: number): string {
  return `${things(count)} so far`
}

/** A12's bubble, tapped: "12 things here". */
export function thingsHere(count: number): string {
  return `${things(count)} here`
}

/** A13, while photos wait to be named: "3 photos are still being read." */
export function photosWaiting(count: number): string {
  return count === 1 ? '1 photo is still being read.' : `${count} photos are still being read.`
}

/** A13, while the server can't be reached. `signIn`: because it wants one first. */
export function thingsOffline(server: string, signIn = false): string {
  return signIn ? `Things get named once you sign in to ${server} again.` : `Things get named when ${server} is back.`
}

/**
 * The toast when a photo gets no answer from the Scan server while the phone is online: `name` is the server's name and
 * `address` its address. Tailscale is named only for a tailnet address, the one kind that needs it to be on. Even then
 * it is named only when nothing answered. `proxyAnswered` is a proxy in front of the server answering for it (a bare
 * 502), so the phone reached the address and the server is what to check.
 */
export function serverNotAnswering(name: string, address: string, proxyAnswered = false): string {
  let reach: AddressReach | null = null
  try {
    reach = addressReach(address)
  } catch { /* not an http or https address: nothing to say about how it is reached */ }
  return reach === 'tailnet' && !proxyAnswered ? `✕ Can't reach ${name}\n• Check Tailscale is on` : `✕ Can't reach ${name}\n• Check that it's running`
}

/** The same toast where a login in front of the server asks for a sign-in. A walk has no button for one, and Home has. */
export function signInAfterWalk(name: string): string {
  return `✕ ${name} asks you to sign in again\n• Finish the walk, then sign in`
}

/** A14's Photos for 3D while it sends. */
export function sendingTo(server: string): string {
  return `Sending to ${server}.`
}

/** The Sending sheet, from the camera's pill. */
export function sendingBody(server: string, sent: number): string {
  return `Sending photos to ${server} to build the room in 3D. ${sent} sent.`
}

/** Said once Stop sending has stopped it. */
export function sendingStopped(server: string): string {
  return `Stopped. Photos already sent stay on ${server} until you delete them.`
}

/**
 * A14c2's body. `photosSent` is how many photos for 3D of the walk reach the server: the ones it took, over every
 * keyframe session the walk opened (an autosave starts a new one), and the ones kept on this phone until it answers.
 * The photo sentence shows only when there are some, for a server it can name. A walk that found nothing doesn't count
 * its 0 things.
 */
export function discardBody(count: number, server: string, photosSent: number, device: 'phone' | 'headset' = 'phone'): string {
  const here = count > 0 ? `The walk and its ${things(count)} are deleted from this ${device}.` : `The walk is deleted from this ${device}.`
  return server && photosSent > 0 ? `${here} Photos already sent for 3D stay on ${server} until you delete them in Settings.` : here
}

/** Said after it when the app has saved the walk so far on the server, which Discard leaves there. */
export function discardSavedLine(server: string): string {
  return `Copies of the walk already saved on ${server} stay there until you delete them.`
}

/** A name as a row or a card shows it: its first letter a capital, and TV as people write it. */
export function thingTitle(label: string): string {
  const name = label.trim().replace(/\btv\b/i, 'TV')
  return name.charAt(0).toUpperCase() + name.slice(1)
}

/** A13's question on an unsure find: "Is it a toy?", "Is it an umbrella?". A name in capitals keeps them (TV). */
export function isItA(label: string): string {
  const name = label.trim()
  const word = /^[A-Z]{2}/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1)
  const article = /^[aeiou]/i.test(word) ? 'an' : 'a'
  return `Is it ${article} ${word}?`
}

/** A12's card line on an unsure find: "Not sure (54%)". */
export function notSureLine(confidence: number): string {
  return `${WALK_COPY.notSure} (${Math.round(Math.max(0, Math.min(1, confidence)) * 100)}%)`
}

/** A13's toasts: "Toy box added." and "Curtain removed." (Undo is the toast's action). */
export function addedToast(label: string): string {
  return `${thingTitle(label)} added.`
}

export function removedToast(label: string): string {
  return `${thingTitle(label)} removed.`
}
