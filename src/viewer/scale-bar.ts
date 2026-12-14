/**
 * What the editor's scale bar says its length is in.
 *
 * The bar is drawn in the scene's own units: in the 3D view where the camera turns, on the Room map (./schematic-map.ts) at
 * its foot. It says metres only when every scan on screen records
 * metres, by the rule the measuring tools read their scans with (./measure-area.ts, `measureUnitFor`): a scan that records
 * a metric unit, at the size it was captured. Otherwise it says what is known: approximate metres where the AR runtime
 * estimated them; "units" for a scan known not to be in metres; and, where a scan records no unit at all (most scans from
 * a phone that was not calibrated), metres that are likely and not confirmed, as the distance tool words it (./measure.ts).
 *
 * Pure, so the words are tested without a page. With no scan on screen nothing confirms a unit, so the bar says so.
 */
import { measureUnitFor, sourceNotes, type PointScale } from './measure-area.ts'

/** Scales that are no evidence against metres: a unit nobody recorded may be one. */
const MAYBE_METRES: ReadonlySet<PointScale> = new Set(['metric', 'estimated-metric', 'unrecorded', 'no-scan'])

const asSources = (scales: readonly PointScale[]) => scales.map((scale) => ({ scale, scanId: null, standIn: false }))

/** The bar's label: `length` is the bar's length in scene units, a round number. */
export function scaleBarLabel(length: number, scales: readonly PointScale[]): string {
  const unit = measureUnitFor(asSources(scales))
  // A round length, spelled without the tail a product of floats can leave (5 * 0.1).
  const round = Number(length.toFixed(3))
  const metres = round < 1 ? `${Math.round(round * 100)} cm` : `${round} m`
  if (unit === 'm') return metres
  if (unit === 'm-estimated') return `≈ ${metres}`
  if (scales.some((scale) => !MAYBE_METRES.has(scale))) return `${round} ${round === 1 ? 'unit' : 'units'}`
  return `≈ ${metres} · unit not confirmed`
}

/** The sentence behind the label where the unit is not metres or not confirmed, else an empty string. */
export function scaleBarNote(scales: readonly PointScale[]): string {
  const notes = sourceNotes(asSources(scales))
  if (scales.length === 0) notes.push('Not known to be metres: no scan is on screen to say what its unit is.')
  return notes.join(' ')
}
