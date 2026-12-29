/**
 * "Match to neighbour" (G22): what the editor asks the server about two scans, and what the server answers.
 *
 * The server half is server/register/neighbour_match.ts, behind POST /worlds/:slug/neighbour-match in server/main.ts; the
 * editor half is src/viewer/neighbour-match.ts, which viewer.ts registers with StitchTools.setNeighbourMatch. Both import
 * this file, which has no Node references and no THREE (ADR 0002), like ./register-proposal.ts beside it.
 *
 * A match is the place-register comparison (server/register/scan_match.ts through place_register.ts) limited to two
 * scans: the selected scan, placed where the editor shows it, against one neighbour, which never moves. The answer is a
 * placement for the selected scan and how well the walls fit there, or a refusal and why. Nothing is stored: the editor
 * shows the placement as an unsaved move, and Accept saves it through the patch route like any move made by hand.
 */
import type { RegistrationRefusal } from './register-proposal.ts'

/** The largest request body, bytes. Two ids and sixteen numbers fit many times over. */
export const NEIGHBOUR_MATCH_MAX_BYTES = 4096

export interface NeighbourMatchRequest {
  /** The scan to move. */
  scanId: string
  /** The scan to match it to. It is not moved. */
  referenceScanId: string
  /** Where the editor shows the scan now, column-major. Absent: where the Place has it. */
  placement?: number[]
}

/** How well the walls fit at the best position the matcher found, in its own measurements. */
export interface NeighbourFit {
  /** Wall cells (5 cm squares of wall seen from above) of one scan that have a cell of the other within the match gate: the inliers. */
  inliers: number
  /** That scan's wall cells in all. It is the scan more fully lined up, the one `overlapFraction` is measured on. */
  cells: number
  /** `inliers / cells`: how much of the smaller scan lines up with the other, 0 to 1. */
  overlapFraction: number
  /** RMS gap between the lined-up cells, metres. Null when none line up. */
  rmsM: number | null
  /** The matcher's combined score, 0 to 1. */
  score: number
}

/**
 * Why no placement was proposed: one of the matcher's refusals, or one this route adds. `'no-geometry'`: one of the two
 * scans has no points to read. `'other-area'`: the two are filed under different areas of the Place, which place-register
 * does not compare either (PLACE_REGISTER_EXCLUDE_OTHER_AREAS in server/register/place_register.ts).
 */
export type NeighbourRefusal = RegistrationRefusal | 'no-geometry' | 'other-area'

/** The move a proposal makes, as the matcher measured it: across the floor, the turn about +Y, the height and the size. */
export interface NeighbourMove {
  translationM: number
  yawDeg: number
  dyM: number
  /**
   * What the move scales the scan by: 1 unless the two sessions ran in different units and the matcher searched the size
   * (place_register.ts `unitsDiffer`), when it is the size the walls fit best at, 0.914 for a scan made 1.10 times too big.
   */
  sizeRatio: number
  /**
   * How far the scan's farthest wall moves across the floor, metres: scan_match.ts `maxShiftM`, over the wall cells inside
   * the scan's 99th percentile reach, so a stray point does not set it. `translationM` is how far the matcher's pivot moves.
   * A turn moves the walls far from the pivot further. So does a change of size. Missing from an answer that does not carry
   * it.
   */
  maxShiftM?: number
}

export interface NeighbourMatchAnswer {
  status: 'proposed' | 'refused'
  scanId: string
  referenceScanId: string
  referenceName: string
  /** The placement the comparison started from: the request's, or the Place's when it sent none. */
  from: number[]
  /** The placement proposed for the scan: the correction applied to `from`. Null on a refusal. */
  matrix: number[] | null
  /** The move to that placement. On a refusal too, when the matcher got as far as a best position. */
  move: NeighbourMove | null
  /** Null when the matcher measured nothing (no points, other areas, footprints too far apart to touch). */
  fit: NeighbourFit | null
  reason: NeighbourRefusal | null
  /** One sentence for the editor: on a refusal, what failed and by how much against what it needs. */
  message: string
}

function areaOf(scan: { areaId?: string | null }): string | null {
  return typeof scan.areaId === 'string' && scan.areaId.trim() !== '' ? scan.areaId.trim() : null
}

/**
 * True when the two scans are filed under different areas of the Place: both name an area, and not the same one. It is
 * the rule place-register's `areaRelation` applies (server/register/place_register.ts), here where the editor can use it
 * to choose a neighbour the server will compare; tests/unit/server/neighbour_match.test.ts holds the two to one answer.
 */
export function filedApart(a: { areaId?: string | null }, b: { areaId?: string | null }): boolean {
  const left = areaOf(a)
  const right = areaOf(b)
  return left !== null && right !== null && left !== right
}

/** A distance in centimetres to one decimal, which is the scale a wall fit is judged on. */
function centimetres(metres: number): string {
  return `${(Math.abs(metres) * 100).toFixed(1)} cm`
}

/** "412 of 520 wall cells line up (79%), 2.1 cm apart (RMS)." The fit line the editor shows beside a proposal. */
export function describeNeighbourFit(fit: NeighbourFit): string {
  const share = `${Math.round(Math.min(1, Math.max(0, fit.overlapFraction)) * 100)}%`
  const gap = fit.rmsM === null ? '' : `, ${centimetres(fit.rmsM)} apart (RMS)`
  return `${fit.inliers} of ${fit.cells} wall cells line up (${share})${gap}.`
}

/**
 * A change of size smaller than this is not said: half a percent, the share register-proposal.ts's cards start saying a
 * size from (its `SIZE_SAID_FROM`), so the card and the editor say a size change from the same point. Adopted, not measured.
 */
const SIZE_SAID_FROM = 0.005

/** "makes it 9% smaller" for a size ratio of 0.914, or null for a ratio within half a percent of 1 (or none to read). */
function sizeChange(ratio: number): string | null {
  if (!Number.isFinite(ratio) || ratio <= 0 || Math.abs(ratio - 1) < SIZE_SAID_FROM) return null
  return `makes it ${Math.round(Math.abs(ratio - 1) * 100)}% ${ratio < 1 ? 'smaller' : 'larger'}`
}

/**
 * How small a proposed move is that the editor takes as no move at all: one the match can't tell from where the scan
 * is. It is judged by how far the scan itself moves: its farthest wall (`maxShiftM`), with any move up or down, at most
 * `shiftM`. How far the matcher's pivot moves and the turn don't say that on their own: a quarter of a degree moves a
 * wall 9 m from the pivot 4 cm. The limit is a choice, not a measurement. A second match on a room the first one placed
 * ("Moves it 1 cm and turns it 0.1°", with the walls 0.9 cm apart) moves the room's farthest wall 1.3 cm. A 1 cm move
 * with a 0.1° turn moves a wall 4 m out 1.7 cm. The server accepts a fit up to 4.5 cm apart (`MAX_ACCEPT_RMS_M` in
 * server/register/scan_match.ts). A move that large is one a person sees.
 */
export const ALREADY_LINED_UP = { shiftM: 0.02 }

/**
 * True when the move a match proposes is within ALREADY_LINED_UP of none: the scan already lines up and there is
 * nothing to place. A move that changes the scan's size is never that, nor one with a number that can't be read, nor an
 * answer that doesn't say how far the scan moves.
 */
export function alreadyLinedUp(move: NeighbourMove): boolean {
  const shift = typeof move.maxShiftM === 'number' ? Math.hypot(move.maxShiftM, move.dyM) : Number.NaN
  if (!Number.isFinite(shift)) return false
  if (Number.isFinite(move.sizeRatio) && Math.abs(move.sizeRatio - 1) >= SIZE_SAID_FROM) return false
  return shift <= ALREADY_LINED_UP.shiftM
}

/**
 * "Moves it 23 cm and turns it 1.4°." Height is named only when the floors were measured and it changes, and size only
 * when the move changes it: "Moves it 38 cm, turns it 0.1° and makes it 9% smaller."
 */
export function describeNeighbourMove(move: NeighbourMove): string {
  const across = `${Math.round(move.translationM * 100)} cm`
  const turn = `${Math.abs(move.yawDeg).toFixed(1)}°`
  const height = Math.abs(move.dyM) >= 0.005 ? `, ${move.dyM > 0 ? 'up' : 'down'} ${Math.round(Math.abs(move.dyM) * 100)} cm,` : ''
  const size = sizeChange(move.sizeRatio)
  if (size === null) return `Moves it ${across}${height} and turns it ${turn}.`
  return `Moves it ${across}${height || ','} turns it ${turn} and ${size}.`
}
