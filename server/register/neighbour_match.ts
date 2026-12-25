/**
 * "Match to neighbour" on the server (G22): POST /worlds/:slug/neighbour-match compares two scans the editor names and
 * answers at once with a placement for the first, or a refusal and why. The request and answer are
 * src/world/neighbour-match.ts; the editor half is src/viewer/neighbour-match.ts.
 *
 * ## The place-register comparison, for two scans
 *
 * Nothing here matches anything. The scan the person moves is read from its GLB and carried into the Place by the
 * placement the editor shows (`readPlacedCloud` with that placement), the neighbour by its own saved placement (the
 * editor asks nothing while the neighbour has a move not saved, src/viewer/neighbour-match.ts), and the pair goes to
 * `comparePlacedClouds` (place_register.ts) as a list of one, which runs `matchScans` (scan_match.ts) and then
 * `applyStartingValues`. So a pair is judged as the place-register job judges it: the same floor hints, the same size
 * search when the two sessions ran in different units, the same gates and the same starting acceptance values. One thing
 * differs: each scan is read to at most {@link NEIGHBOUR_MATCH_MAX_POINTS} points, where the job reads every point.
 *
 * ## When the fit is poor
 *
 * Every refusal is the matcher's own, with its own thresholds, and no new one is made here. A second, looser cut for
 * the editor would offer moves the job refuses for the same pair. Those thresholds were set by R2's synthetic study
 * (scan_match.ts, "The starting acceptance values"): they accepted none of 480 wrong pairs and 69.8% of true ones. What
 * this module adds is the sentence: which check failed, the number measured and the number it needed, so "too little
 * overlap" says how little ({@link neighbourRefusalMessage}).
 *
 * ## What it will not do
 *
 * It never moves a scan and writes nothing: the answer is a suggestion the editor shows as an unsaved move, and a move
 * is saved only by the person's Accept, through POST /worlds/:slug/patches like any move made by hand. It never compares
 * scans filed under different areas, which the job does not compare either (PLACE_REGISTER_EXCLUDE_OTHER_AREAS).
 */
import type { ScanManifest, WorldProject } from '../../src/world/types.ts'
import {
  isMatrix16,
  matricesAgree,
  matrixScale,
  multiplyMat4,
  type RegistrationProposal,
  refusalText,
} from '../../src/world/register-proposal.ts'
import {
  describeNeighbourFit,
  describeNeighbourMove,
  type NeighbourFit,
  type NeighbourMatchAnswer,
  type NeighbourMatchRequest,
  type NeighbourMove,
  type NeighbourRefusal,
} from '../../src/world/neighbour-match.ts'
import { checkPlacementMatrix } from '../../src/world/scan-placement.ts'
import {
  areaRelation,
  comparePlacedClouds,
  patchedScanIds,
  PLACE_REGISTER_EXCLUDE_OTHER_AREAS,
  type PlaceRegisterHost,
  readPlacedCloud,
} from './place_register.ts'
import {
  MAX_ACCEPT_RMS_M,
  MAX_CORRECTION_DY_M,
  MAX_CORRECTION_TRANSLATION_M,
  MAX_CORRECTION_YAW_DEG,
  MAX_INLIER_RESIDUAL_M,
  MIN_ACCEPT_SCORE,
  MIN_FIELD_SCORE,
  MIN_OCCUPIED_CELLS,
  MIN_OVERLAP_FRACTION,
  MIN_QUERY_INLIER_SHARE,
  MIN_REFERENCE_COVERAGE,
} from './scan_match.ts'

/**
 * The most points a match reads of each scan, taken evenly through it (`collectPointPositions`). In a benchmark on
 * synthetic rooms, two 24-million-point scans of a 38 by 28 m room read whole took 4.8 s and 2.6 GB and held the server's
 * one thread for up to 2.1 s at a time; read to this cap, 1.6 s and 1.3 GB, and up to 1.2 s at a time, which is the wall
 * match's own search. The wall match works on 5 cm cells of wall, which two million points still fill: a 6 by 4 m room of
 * 24 million points gives the same answer either way, to a tenth of a degree, and the known move is still found from a
 * quarter of the test room's points (tests/unit/server/neighbour_match.test.ts). The place-register job reads every point.
 * Adopted, not measured on real scans.
 */
export const NEIGHBOUR_MATCH_MAX_POINTS = 2_000_000

/** How long a second editor is asked to wait while a match runs, seconds. About one search on a large room. */
export const NEIGHBOUR_MATCH_RETRY_AFTER_S = 5

/** What a request that finds a match already running is told (503). */
export const NEIGHBOUR_MATCH_BUSY = 'Another match is running on this server. Try again in a moment.'

/** The longest scan id the route reads. Ids are short (`scan-…`); this only keeps a hostile body from being echoed back. */
const MAX_ID_LENGTH = 200

export type ParsedNeighbourRequest = { ok: true; request: NeighbourMatchRequest } | { ok: false; message: string }

function idOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_ID_LENGTH ? value : null
}

/**
 * The request in a body the route has already capped and checked is JSON by its type. A body that is not a JSON object,
 * an id that is not text, one scan named twice and a placement no scan may have are refused here, each with its reason.
 */
export function parseNeighbourMatchRequest(text: string): ParsedNeighbourRequest {
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return { ok: false, message: 'The body is not JSON.' }
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, message: 'The body must be a JSON object.' }
  const fields = body as Record<string, unknown>
  const scanId = idOf(fields['scanId'])
  const referenceScanId = idOf(fields['referenceScanId'])
  if (!scanId) return { ok: false, message: 'scanId is required: the scan to move.' }
  if (!referenceScanId) return { ok: false, message: 'referenceScanId is required: the scan to match it to.' }
  if (scanId === referenceScanId) return { ok: false, message: 'A scan cannot be matched to itself.' }
  const placement = fields['placement']
  if (placement === undefined || placement === null) return { ok: true, request: { scanId, referenceScanId } }
  const verdict = checkPlacementMatrix(placement)
  if (!verdict.ok) return { ok: false, message: `The placement is not one a scan may have. ${verdict.message}` }
  return { ok: true, request: { scanId, referenceScanId, placement: [...(placement as number[])] } }
}

/** One match at a time on this server: a search is up to a few seconds of the one thread every route shares. */
export interface NeighbourMatchGate {
  /** True when this request may run now; it must then call {@link NeighbourMatchGate.leave} when it is done. */
  tryEnter(): boolean
  leave(): void
}

export function createNeighbourMatchGate(): NeighbourMatchGate {
  let busy = false
  return {
    tryEnter() {
      if (busy) return false
      busy = true
      return true
    },
    leave() {
      busy = false
    },
  }
}

/** What the comparison needs from the server: the scan GLB the editor draws (main.ts's `scanGlbBytesForExport`). */
export type NeighbourMatchHost = Pick<PlaceRegisterHost, 'readScanGlbBytes'>

export type NeighbourMatchReply =
  | { status: 200; body: NeighbourMatchAnswer }
  | { status: 404 | 409; body: { error: string } }

/** A threshold share as a whole percentage. */
const percent = (share: number): string => `${Math.round(share * 100)}%`
/** A measured share that fell short of a threshold, never rounded up to it: 59.9% is "59%" beside "needs 60%". */
const shortOf = (share: number): string => `${Math.floor(Math.min(1, Math.max(0, share)) * 100)}%`
/** A threshold gap, centimetres to a millimetre. */
const cm = (metres: number): string => `${(metres * 100).toFixed(1)} cm`
/** A measured gap that went over a threshold, never rounded down to it: 4.51 cm is "4.6 cm" beside "4.5 cm or less". */
const overBy = (metres: number): string => `${(Math.ceil(metres * 1000 - 1e-9) / 10).toFixed(1)} cm`
const nameOf = (scan: Pick<ScanManifest, 'name' | 'filename'>): string => scan.name || scan.filename

/**
 * The fit as the matcher measured it, or null when it measured none: a pair turned away before any search (too few wall
 * points, no floor, footprints too far apart to touch) has no best position to describe.
 *
 * The inliers are the matched cells of whichever scan is more fully lined up, which is the share the matcher calls the
 * overlap ("how much of the smaller scan lines up"): the count and the percentage beside it are about the same scan.
 */
export function neighbourFit(proposal: RegistrationProposal): NeighbourFit | null {
  const details = proposal.details
  if (!details || !(details.searchedTranslationM > 0)) return null
  const movingSide = details.movingMatchedFraction >= details.referenceMatchedFraction
  const cells = movingSide ? details.movingCells : details.referenceCells
  const share = movingSide ? details.movingMatchedFraction : details.referenceMatchedFraction
  return {
    inliers: Math.round(share * cells),
    cells,
    overlapFraction: proposal.overlapFraction,
    rmsM: proposal.inlierResidualM,
    score: proposal.score,
  }
}

function moveOf(proposal: RegistrationProposal): NeighbourMove | null {
  const move = proposal.boundedCorrection
  if (!move) return null
  // The size the correction itself carries, which is what the answer's matrix applies (`transform × from`); a refusal has
  // no transform, and then the size search's own report says it. 1 when the sessions ran in the same units.
  const sizeRatio = matrixScale(proposal.transform) ?? proposal.details?.scale?.recovered ?? 1
  return { translationM: move.translationM, yawDeg: move.yawDeg, dyM: move.dyM, sizeRatio, maxShiftM: move.maxShiftM }
}

/**
 * The sentence for a refusal: which of the matcher's checks failed, the number it measured and the number it needs. The
 * thresholds are scan_match.ts's own, read from it, so the sentence cannot drift from the check. A refusal the matcher
 * made for a reason with nothing to measure keeps the sentence place-register's card uses (`refusalText`).
 */
export function neighbourRefusalMessage(proposal: RegistrationProposal, referenceName: string): string {
  const details = proposal.details
  const evidence = details?.evidence
  const failed = details?.startingValues?.failed[0]
  switch (proposal.reason) {
    case 'low-overlap': {
      if (!details || !(details.searchedTranslationM > 0)) {
        return `Too little overlap: this scan and "${referenceName}" are too far apart to share a wall within the ${MAX_CORRECTION_TRANSLATION_M} m ` +
          `and ${MAX_CORRECTION_YAW_DEG}° a match may move a scan. Drag it nearer the place it belongs, then match again.`
      }
      // The matcher's own gate comes first (matchScans), then the starting values in the order the job reports them.
      if (proposal.overlapFraction < MIN_OVERLAP_FRACTION) {
        return `Too little overlap: ${shortOf(proposal.overlapFraction)} of the smaller scan lines up with "${referenceName}", and a match needs ${percent(MIN_OVERLAP_FRACTION)}.`
      }
      if (failed === 'query-inliers' && evidence) {
        return `Too little overlap: ${shortOf(evidence.queryInlierShare)} of the narrower scan's wall cells line up with the other, and a match needs ${percent(MIN_QUERY_INLIER_SHARE)}.`
      }
      if (failed === 'reference-coverage' && evidence) {
        return `Too little overlap: ${shortOf(evidence.referenceCoverage)} of the wider scan's walls where the two meet are lined up, and a match needs ${percent(MIN_REFERENCE_COVERAGE)}.`
      }
      return `Too little overlap with "${referenceName}".`
    }
    case 'loose-fit': {
      const rms = proposal.inlierResidualM
      if (rms === null) return 'The walls do not line up: no wall of one scan comes near a wall of the other.'
      const limit = rms > MAX_INLIER_RESIDUAL_M ? MAX_INLIER_RESIDUAL_M : MAX_ACCEPT_RMS_M
      return `The walls do not line up closely enough: they are ${overBy(rms)} apart (RMS), and a match needs ${cm(limit)} or less.`
    }
    case 'correction-too-large':
      return `It would take a bigger move than a match makes (${MAX_CORRECTION_TRANSLATION_M} m, ${MAX_CORRECTION_YAW_DEG}° and ` +
        `${Math.round(MAX_CORRECTION_DY_M * 100)} cm of height). Drag the scan nearer the place it belongs, then match again.`
    case 'too-few-points': {
      const fewest = details ? Math.min(details.movingCells, details.referenceCells) : 0
      return `One of the scans has too few wall points to compare: ${fewest} wall cells, and a match needs ${MIN_OCCUPIED_CELLS}.`
    }
    case 'low-score':
      if (failed === 'field-score' && typeof evidence?.fieldScore === 'number') {
        return `The walls fit too weakly to propose a move: a fit score of ${evidence.fieldScore.toFixed(2)}, and a match needs ${MIN_FIELD_SCORE.toFixed(2)}.`
      }
      return `The match is too weak to propose a move: a score of ${proposal.score.toFixed(2)}, and a match needs ${MIN_ACCEPT_SCORE.toFixed(2)}.`
    default:
      return refusalText(proposal.reason)
  }
}

function refusedAnswer(
  base: Pick<NeighbourMatchAnswer, 'scanId' | 'referenceScanId' | 'referenceName' | 'from'>,
  reason: NeighbourRefusal,
  message: string,
  proposal: RegistrationProposal | null = null,
): NeighbourMatchAnswer {
  return {
    ...base,
    status: 'refused',
    matrix: null,
    move: proposal ? moveOf(proposal) : null,
    fit: proposal ? neighbourFit(proposal) : null,
    reason,
    message,
  }
}

/**
 * Compares the request's scan, placed where the request says (or where the Place has it), with its neighbour, and
 * answers with a placement or a refusal. 404 for a scan that is not in the Place; 409 for one with no placement to start
 * from. Never throws for bad geometry: a scan with no points to read is a refusal. Each scan is read to at most
 * `options.maxPoints` points, {@link NEIGHBOUR_MATCH_MAX_POINTS} unless a test asks for fewer.
 */
export async function answerNeighbourMatch(
  world: Pick<WorldProject, 'scans' | 'editPatches'>,
  request: NeighbourMatchRequest,
  host: NeighbourMatchHost,
  options: { maxPoints?: number } = {},
): Promise<NeighbourMatchReply> {
  const read = { maxPoints: options.maxPoints ?? NEIGHBOUR_MATCH_MAX_POINTS }
  const moving = world.scans.find((scan) => scan.scanId === request.scanId)
  if (!moving) return { status: 404, body: { error: 'The scan to move is not in this Place.' } }
  const reference = world.scans.find((scan) => scan.scanId === request.referenceScanId)
  if (!reference) return { status: 404, body: { error: 'The scan to match it to is not in this Place.' } }
  const from = request.placement ?? moving.localToWorld
  if (!isMatrix16(from)) return { status: 409, body: { error: 'This scan has no placement in the Place to start from.' } }
  const base = { scanId: moving.scanId, referenceScanId: reference.scanId, referenceName: nameOf(reference), from: [...from] }

  if (PLACE_REGISTER_EXCLUDE_OTHER_AREAS && areaRelation(moving, reference) === 'different') {
    return {
      status: 200,
      body: refusedAnswer(base, 'other-area',
        `"${nameOf(reference)}" is filed under another area of this Place, and scans of two rooms are not matched with each other. ` +
          'If it is the same room, file this scan under that area first.'),
    }
  }

  const movingCloud = await readPlacedCloud(host, { ...moving, localToWorld: [...from] }, read)
  if (!movingCloud) return { status: 200, body: refusedAnswer(base, 'no-geometry', `"${nameOf(moving)}" has no points to compare.`) }

  // The calibration's promise that the floor is at the Place's zero is about where the capture put the scan. A placement
  // the editor has moved it to since makes no such promise, so the scan is treated as a patched one: its floor is
  // measured from its points.
  const patched = patchedScanIds(world.editPatches)
  if (!matricesAgree(from, moving.localToWorld)) patched.add(moving.scanId)

  const result = await comparePlacedClouds(movingCloud, [{
    scan: reference,
    load: async () => (await readPlacedCloud(host, reference, read))?.positions ?? null,
  }], { maxSearched: 1, patchedScanIds: patched })
  const row = result?.comparisons[0]
  if (!result || !row || row.status === 'skipped') {
    return { status: 200, body: refusedAnswer(base, 'no-geometry', `"${nameOf(reference)}" has no points to compare.`) }
  }

  const proposal = result.proposal
  if (proposal.status !== 'proposed' || !isMatrix16(proposal.transform)) {
    const reason: NeighbourRefusal = proposal.reason ?? 'low-score'
    return { status: 200, body: refusedAnswer(base, reason, neighbourRefusalMessage(proposal, nameOf(reference)), proposal) }
  }
  const fit = neighbourFit(proposal)
  const move = moveOf(proposal)
  return {
    status: 200,
    body: {
      ...base,
      status: 'proposed',
      matrix: multiplyMat4(proposal.transform, from),
      move,
      fit,
      reason: null,
      message: `Lines up with "${nameOf(reference)}". ${move ? `${describeNeighbourMove(move)} ` : ''}${fit ? describeNeighbourFit(fit) : ''}`.trim(),
    },
  }
}
