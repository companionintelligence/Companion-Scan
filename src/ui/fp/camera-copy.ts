/**
 * The camera's words (the design's A09 to A12 and section 5), copied from the design, not rewritten. The coach's
 * sentences are in src/capture/coach.ts with the function that picks them; the map's legend is the footprint's
 * (./footprint.ts).
 */

export const CAMERA_COPY = {
  /** The photo's result card (#infer-dialog), in its header. */
  tapToDismiss: 'tap to dismiss',
  things: 'Things',
  finish: 'Finish',
  more: 'More',
  sending: 'Sending',
  notSending: 'Not sending',
  photosOff: 'No 3D photos',
  offline: 'Offline',
  mapButton: 'Floor map, open larger',
  mapButtonPaused: 'Floor map, paused, open larger',
  mapTitle: 'Floor map',
  live: 'LIVE',
  liveLabel: 'Stop live stream',
  shutter: 'Take a photo',
} as const

/**
 * The coach's context label: New room in Home, or New room for a scan with no place. Scanning into Home on a helper's
 * phone, which was asked into the place and isn't shown it.
 */
export function contextText(place: string | null, helper = false, object = false): string {
  if (place && helper) return `Scanning into ${place}`
  if (object) return place ? `New object in ${place}` : 'New object'
  return place ? `New room in ${place}` : 'New room'
}

/** The Recording pill: 0:04, 1:12, 1:02:03. */
export function timerText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** The Recording pill's name: Recording, 4 seconds; Recording, 1 minute 12 seconds. */
export function timerLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const parts: string[] = []
  if (hours) parts.push(unit(hours, 'hour'))
  if (minutes) parts.push(unit(minutes, 'minute'))
  if (seconds || parts.length === 0) parts.push(unit(seconds, 'second'))
  return `Recording, ${parts.join(' ')}`
}

/** Things' name for a screen reader: the word and its count. */
export function thingsLabel(count: number): string {
  return `${CAMERA_COPY.things}, ${count}`
}
