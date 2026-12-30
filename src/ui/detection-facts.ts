/**
 * The short text the scanner shows about a detection beside its label: what it is and what it is made of (the side
 * panel's cards, the history drawer's rows), and where it came from when no model's confidence applies (the cards and
 * the AR pins). Also when it was found, which the walk's Things, the camera's names and the summary order or print by.
 *
 * The facts line is formatFactsSummary (src/shared/object-facts.ts), the same one the schematic map and the summary use,
 * after the object's name when it has one: "grey fabric sofa · 200 × 90 × 85 cm · 40 kg · grey · fabric, wood".
 *
 * Pure: no DOM, so tests/unit/node runs it directly.
 */
import { distanceText } from './ar-marks.ts'
import type { WorldDetection } from '../spatial/resolver.ts'
import { formatFactsSummary } from '../shared/object-facts.ts'

/**
 * The question the panel and the drawer ask before a person's Delete. The Delete also hides the tag in the scans it
 * already went up in (TAM-5, src/scene/uploaded-tags.ts), as the editor's Delete does.
 */
export const DELETE_TAG_CONFIRM = 'Delete this tag? It goes from this phone, from the scans it already went up in, and from the next export.'

/** The name, then size · mass · colours · materials, as far as they are known. Empty when nothing is. */
export function detectionFactsLine(det: Pick<WorldDetection, 'facts'>): string {
  const facts = det.facts
  if (!facts) return ''
  const name = facts.name?.trim()
  return [name, formatFactsSummary(facts)].filter((part): part is string => !!part).join(' · ')
}

/**
 * What a detection shows where a model's confidence would go, or null to show the confidence: a tag a person placed
 * says so, and so does an object the room setup gave. Both carry confidence 1, which is no model's judgement.
 */
export function detectionSourceNote(det: Pick<WorldDetection, 'origin'>): string | null {
  if (det.origin === 'user') return 'tagged'
  if (det.origin === 'scene') return 'room'
  return null
}

/**
 * A find the walk asks about (A12's question mark, A13's Check these): a model's label under `low` sure (LOW_CONFIDENCE)
 * that no person named or confirmed. A tag a person placed and an object of the room setup are never unsure.
 */
export function thingIsUnsure(det: Pick<WorldDetection, 'origin' | 'confidence' | 'labelSource'>, low: number): boolean {
  return detectionSourceNote(det) === null && det.labelSource !== 'user' && det.confidence < low
}

/**
 * When a thing was found, in milliseconds on the wall clock, or null when nobody knows: its `foundAt`. A record made
 * before that existed has the time in `captureTimestamp` only if a person placed it or the room setup gave it (both were
 * Date.now()). A photo's find has the camera's clock there, a count from when the page or the app started, which is no
 * time of day.
 */
export function detectionFoundAt(det: Pick<WorldDetection, 'foundAt' | 'captureTimestamp' | 'origin'>): number | null {
  if (typeof det.foundAt === 'number' && Number.isFinite(det.foundAt)) return det.foundAt
  const ownClock = det.origin === 'user' || det.origin === 'scene'
  return ownClock && Number.isFinite(det.captureTimestamp) ? det.captureTimestamp : null
}

/**
 * Newest found first (detectionFoundAt), whether a photo found it or a person added it. A record with no known time
 * goes after every one with a time, and those few keep the order of their camera's clock, newest first, as before.
 */
export function newestFoundFirst(
  a: Pick<WorldDetection, 'foundAt' | 'captureTimestamp' | 'origin'>,
  b: Pick<WorldDetection, 'foundAt' | 'captureTimestamp' | 'origin'>,
): number {
  const at = detectionFoundAt(a)
  const bt = detectionFoundAt(b)
  if (at !== null && bt !== null) return bt - at
  if (at !== null || bt !== null) return at !== null ? -1 : 1
  return (b.captureTimestamp ?? 0) - (a.captureTimestamp ?? 0)
}

/** A fallback point only gives the renderer a direction. Its placeholder depth is never a measurement. */
export function detectionPositionText(det: Pick<WorldDetection, 'worldPos' | 'placement'>): string {
  if (det.placement === 'fallback') return 'Depth unknown'
  const p = det.worldPos
  return `(${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)})`
}

export function detectionDistanceText(det: Pick<WorldDetection, 'placement'>, metres: number): string {
  if (det.placement === 'fallback' || !Number.isFinite(metres)) return ''
  return distanceText(metres)
}
