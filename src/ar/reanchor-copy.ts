/**
 * What the scanner tells the person when the runtime's frame may have moved under a walk, and when they ask it to check
 * (WP-09b), in the words of wave 29's design (docs/factory/29-footprint-redesign/0010: A25c1 to A25c3).
 *
 * Pure, and kept out of the flow and the banner so the words can be tested without a DOM and each claim sits beside
 * the reason it is true. Nothing here says what the code did not measure (ADR 0005 rule 3).
 *
 * ## What a prompt may say
 *
 * A discontinuity is the runtime telling the app that tracking was lost and came back, that its origin moved, or that
 * the camera stepped farther than a hand can (src/ar/frame-epoch.ts). It is not proof that the frame moved, so the
 * sheet says the phone lost its place and that parts after it MAY be shifted, and never that the walk is wrong.
 *
 * ## While recording is held
 *
 * Nothing is added to the walk while the choice is open (./reanchor-flow.ts), and the sheet says so: "Nothing is added
 * until you choose." The HUD's hint says it too (`RECORDING_HELD_HINT`), because the HUD's own "Not recording" line
 * follows the runtime's tracking and not this hold.
 *
 * ## What a check's answer may say
 *
 * Where the re-tap of mark 1 landed against the stored mark (src/ar/closure.ts), and whether that is past the check's
 * own limits (`FrameClosureRecord.exceeded`): "It's lined up." or "Parts of this walk have shifted." The rest the check
 * measured (the height, the turn, the walk, the limits) is kept with the walk's closure record, not read out.
 */
import type { ProjectSpatialFrame, ScanQualitySummary } from '../world/types.ts'
import type { FrameClosureRecord } from './closure.ts'
import { tapRefusalText, type TapRefusal } from './tap-sampling.ts'
import { MARKS_COPY, checkAnswer } from '../ui/fp/marks-copy.ts'
import { WALK_COPY } from '../ui/fp/walk-copy.ts'

// ── Labels ──────────────────────────────────────────────────────────────────

/** Today's Re-anchor here, in the design's words (A25c1, A25c2). */
export const REANCHOR_LABEL = MARKS_COPY.saveAndLineUp
export const KEEP_GOING_LABEL = MARKS_COPY.keepGoing
/** More's row during a walk (A14), which starts the check. */
export const CHECK_DRIFT_LABEL = WALK_COPY.checkLinesUp
export const CANCEL_LABEL = 'Cancel'
export const SKIP_HEADING_LABEL = 'Skip heading'

// ── The frame-shift sheet (A25c1) ───────────────────────────────────────────

/** The sheet's title: what the runtime did, in the person's words. */
export const SHIFT_TITLE = MARKS_COPY.shiftTitle

/** The sheet's line: that parts MAY be shifted, and that nothing is added while the choice is open. */
export const SHIFT_BODY = MARKS_COPY.shiftBody

/**
 * What the HUD's hint line says while the choice is open, in the form of its own "Not recording" line. The runtime's
 * tracking has usually recovered by then, so without this the HUD would say nothing while nothing was being recorded.
 */
export const RECORDING_HELD_HINT = `⚠ Recording paused\n• Choose ${KEEP_GOING_LABEL} or Save this part`

/** The same while the scan is being saved: there are no buttons to point at yet. */
export const RECORDING_SAVING_HINT = '⚠ Recording paused\n• Saving this part'

/**
 * The verdict the HUD's chip shows. A scan whose recording is held is not ready, whatever it holds so far: nothing is
 * being added to it and the choice about its frame is open. The scan's own verdict (the sidecar's, the editor's) is not
 * this one, and does not change.
 */
export function displayedStatus(status: ScanQualitySummary['status'], held: boolean): ScanQualitySummary['status'] {
  return held && status === 'ready' ? 'needs-review' : status
}

/**
 * The status lines when a re-anchor cannot be offered, in the style of ./alignment-status.ts. The scan is marked for
 * review by the quality verdict whatever the person does, so that is what they say is the consequence. Each says why
 * there is nothing to re-anchor to, because the two are different facts: a Place with no frame, and a frame that is one
 * point, which cannot be tapped again and compared.
 */
export const NO_FRAME_WARNING = '⚠ Tracking was interrupted\n• No saved frame to re-anchor to. Scan marked for review'
export const ONE_POINT_FRAME_WARNING = '⚠ Tracking was interrupted\n• Saved frame is one point: nothing to re-anchor to. Scan marked for review'

/** The status line for the frame a re-anchor cannot be offered against: none at all, or one point. */
export function cannotReanchorWarning(frame: ProjectSpatialFrame | null | undefined): string {
  return frame?.method === 'ground-tap-compass' ? ONE_POINT_FRAME_WARNING : NO_FRAME_WARNING
}

/**
 * The status line when the calibration that made the Place's saved points ran across the interruption: the pair was
 * tapped on both sides of it, so re-anchoring to it would be measured against the very thing being warned of.
 */
export const FRAME_SET_ACROSS_SHIFT_WARNING = '⚠ Tracking was interrupted while the points were set\n• The saved points may be shifted. Scan marked for review'

/** The status line when the person asked for a split in advance (`?autosplit=1`) and the scan is being ended. */
export const AUTOSPLIT_NOTICE = '⚠ Tracking was interrupted\n• Starting a new scan'

// ── Saving this part ────────────────────────────────────────────────────────

export const SAVING_TEXT = 'Saving this part…'

/** The status line when a capture is asked for while the choice about the walk's frame is open: nothing is added until it is made. */
export const CAPTURE_HELD_TEXT = `Choose ${KEEP_GOING_LABEL} or Save this part first`

/** Said when this part could not be saved, and so nothing was ended: the person can save it again or keep going. */
export const SAVE_FAILED_TEXT = "This part couldn't be saved, so nothing was ended. Save it again or keep going."

/** Said when saving did not answer in time. It may still be on its way, so it does not say it failed; nothing was ended. */
export const SAVE_SLOW_TEXT = 'Saving is taking too long, so nothing was ended. Save it again or keep going.'

// ── Check it lines up (A25c2, A25c3) ────────────────────────────────────────

/** The ask: mark 1 again, with its photo beside it. */
export const TAP_MARK_1_TEXT = MARKS_COPY.checkAsk

/** The ask for mark 2, on a two-point walk. Our words: the design's check asks for mark 1 only. */
export const TAP_MARK_2_TEXT = 'Tap the floor at mark 2 again.'

/** The line under mark 2's ask: how far it is, when the stored pair says so, and that it may be skipped. Our words. */
export function tapHeadingDetail(storedSeparationM?: number | null): string {
  const far = typeof storedSeparationM === 'number' && Number.isFinite(storedSeparationM) && storedSeparationM > 0
    ? `It's about ${storedSeparationM.toFixed(1)} m from mark 1.`
    : "It's the second mark you left."
  return `${far} Skip it to check mark 1 alone: the turn is then not measured.`
}

export const READING_TAP_TEXT = 'Reading that spot…'

/** The line under the ask when a tap was refused: what `sampleTap` found, in its own words. */
export function refusedTapDetail(refusal: TapRefusal): string {
  return tapRefusalText(refusal)
}

/** The answer: where the re-tap landed against mark 1, and whether that is past the check's own limits. */
export function closureAnswerText(record: FrameClosureRecord): string {
  return checkAnswer(record.translationM, record.exceeded)
}

export const CHECK_UNAVAILABLE_TEXT = `${CHECK_DRIFT_LABEL} needs this walk to be lined up with its place first.`
export const CHECK_FAILED_TEXT = "That check couldn't be worked out. Try again."
