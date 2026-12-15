/**
 * The short text the scanner shows about a detection beside its label: what it is and what it is made of (the side
 * panel's cards, the history drawer's rows), and where it came from when no model's confidence applies (the cards and
 * the AR pins).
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
