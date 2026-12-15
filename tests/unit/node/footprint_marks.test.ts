/**
 * Marks as a walk begins (wave 29's 0010, the design's A16 and A25 with A25b to A25c3): the words of leaving marks, finding
 * them on a later walk, the frame-shift sheet and Check it lines up, the rule each figure is written by, and when a later
 * walk counts as lined up with its place. The card's steps themselves are held by the calibration goldens
 * (tests/unit/node/wp-calibration-characterisation.test.ts) and the browser spec tests/mock-footprint-marks.spec.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_marks.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MARKS_COPY,
  bothSet,
  checkAnswer,
  findMark,
  lastFound,
  linedUpWith,
  markDefaultName,
  markFound,
  markSelected,
  markSet,
  markStep,
  offerTitle,
  tooClose,
} from '../../../src/ui/fp/marks-copy.ts'
import {
  CHECK_DRIFT_LABEL,
  KEEP_GOING_LABEL,
  REANCHOR_LABEL,
  SHIFT_BODY,
  SHIFT_TITLE,
  TAP_MARK_1_TEXT,
  TAP_MARK_2_TEXT,
  closureAnswerText,
  tapHeadingDetail,
} from '../../../src/ar/reanchor-copy.ts'
import { linedUpWithStoredMarks } from '../../../src/ar/alignment-status.ts'
import type { FrameClosureRecord } from '../../../src/ar/closure.ts'
import { RECOMMENDED_BASELINE_M } from '../../../src/world/baseline-guidance.ts'
import { MIN_POINT_SEPARATION_M } from '../../../src/world/geo.ts'
import type { ScanCalibration } from '../../../src/world/types.ts'

test('A16: the offer and leaving the two marks, in the design\'s words', () => {
  assert.equal(offerTitle('Home'), 'Line up the rooms in Home?')
  assert.equal(MARKS_COPY.offerBody, 'Leave two marks now and later rooms line up with this one.')
  assert.equal(MARKS_COPY.leaveMarks, 'Leave marks')
  assert.equal(MARKS_COPY.notNow, 'Not now')
  assert.equal(markStep(1), 'Mark 1 of 2')
  assert.equal(markStep(2), 'Mark 2 of 2')
  assert.equal(MARKS_COPY.mark1Line, "Tap the floor at the foot of something that won't move.")
  assert.equal(MARKS_COPY.mark1Hint, 'A door frame you pass from other rooms works well.')
  assert.equal(markSet(1), 'Mark 1 set. Name it so you can find it again.')
  assert.equal(MARKS_COPY.namePlaceholder, 'Door frame by the hall')
  assert.equal(MARKS_COPY.next, 'Next')
  assert.equal(MARKS_COPY.cancel, 'Cancel')
})

test('A16b: mark 2 asks for the recommended baseline, and both marks set names the place', () => {
  assert.equal(RECOMMENDED_BASELINE_M, 3, 'the design says 3 m, and the words are written from the constant')
  assert.equal(MARKS_COPY.mark2Line, 'Walk 3 m or more, about four steps, then tap a second spot.')
  assert.equal(MARKS_COPY.tooCloseHint, '3 m or more works best.')
  assert.equal(bothSet('Home'), 'Both marks are set. Later rooms in Home line up with them.')
  assert.equal(MARKS_COPY.startWalk, 'Start the walk')
  assert.equal(MARKS_COPY.addThird, 'Add a third mark')
  assert.equal(MARKS_COPY.mark3Step, 'Mark 3 (optional)')
  assert.equal(MARKS_COPY.mark3Line, 'It helps later rooms check they line up.')
  assert.equal(markSet(3), 'Mark 3 set. Name it so you can find it again.')
})

test('too close: the distance is rounded down, so a pair under the hard minimum never reads as the minimum', () => {
  assert.equal(tooClose(1.8), "That's 1.8 m from mark 1. Walk a bit further.", 'the design\'s example')
  assert.equal(MIN_POINT_SEPARATION_M, 1)
  assert.equal(tooClose(0.9999999), "That's 0.9 m from mark 1. Walk a bit further.", 'not "1.0 m", which the card would refuse beside')
  assert.equal(tooClose(1.85), "That's 1.8 m from mark 1. Walk a bit further.")
  assert.equal(tooClose(1.6 - 1), "That's 0.6 m from mark 1. Walk a bit further.", 'a sum that lands a hair over 0.6 is still 0.6')
  assert.equal(tooClose(0.5999999999999999), "That's 0.6 m from mark 1. Walk a bit further.", 'and one a hair under it, float noise in two taps 0.6 m apart')
  assert.equal(tooClose(0), "That's 0.0 m from mark 1. Walk a bit further.")
  assert.equal(tooClose(-0.2), "That's 0.0 m from mark 1. Walk a bit further.", 'never a negative distance')
})

test('the floor, a mark picked up, and the name an unnamed mark saves under', () => {
  assert.equal(MARKS_COPY.noFloor, "The floor isn't found yet. Point the phone at the floor or set the mark anyway.")
  assert.equal(MARKS_COPY.setAnyway, 'Set the mark anyway')
  assert.equal(markSelected(2), 'Mark 2 selected. Tap where it should go.')
  assert.deepEqual([1, 2, 3].map((n) => markDefaultName(n as 1 | 2 | 3)), ['Mark 1', 'Mark 2', 'Mark 3'])
})

test('A25: finding the marks on a later walk names each one, and a mark with no name is found by its number', () => {
  assert.equal(MARKS_COPY.findFirst, 'Find the marks first.')
  assert.equal(findMark(1, 'Door frame by the hall'), 'Find mark 1: Door frame by the hall. Tap the floor at its foot.')
  assert.equal(findMark(1, null), 'Find mark 1. Tap the floor at its foot.')
  assert.equal(findMark(1, '   '), 'Find mark 1. Tap the floor at its foot.', 'a name of spaces is no name')
  assert.equal(markFound(1, 'Corner of the hall cupboard'), 'Mark 1 found. Now find mark 2: Corner of the hall cupboard.')
  assert.equal(markFound(2, null), 'Mark 2 found. Now find mark 3.')
  assert.equal(lastFound(2), 'Mark 2 found.')
  assert.equal(MARKS_COPY.skip, 'Skip lining up')
  assert.equal(MARKS_COPY.skipCost, 'Skipped rooms save as Not lined up. You can line them up by hand later.')
  assert.equal(MARKS_COPY.mismatch, "These marks don't match last time's. Check you tapped the same spots.")
  assert.equal(MARKS_COPY.tryAgain, 'Try again')
  assert.equal(MARKS_COPY.findAgain, 'Find mark 1 again so the rest of the walk lines up.')
  assert.equal(linedUpWith('Home'), 'Lined up with Home')
})

test('A25c1: the frame-shift sheet and its two ways on', () => {
  assert.equal(SHIFT_TITLE, 'Your phone lost its place for a moment')
  assert.equal(SHIFT_BODY, 'Parts after this may be shifted. Nothing is added until you choose.')
  assert.equal(KEEP_GOING_LABEL, 'Keep going')
  assert.equal(REANCHOR_LABEL, 'Save this part, then line up again')
  assert.equal(CHECK_DRIFT_LABEL, 'Check it lines up')
})

test('A25c2, A25c3: Check it lines up asks for mark 1 again, and says where the tap landed', () => {
  assert.equal(TAP_MARK_1_TEXT, 'Tap the floor at mark 1 again.')
  assert.equal(TAP_MARK_2_TEXT, 'Tap the floor at mark 2 again.')
  assert.equal(tapHeadingDetail(3.04), "It's about 3.0 m from mark 1. Skip it to check mark 1 alone: the turn is then not measured.")
  assert.equal(tapHeadingDetail(null), "It's the second mark you left. Skip it to check mark 1 alone: the turn is then not measured.")
  assert.equal(tapHeadingDetail(Number.NaN), tapHeadingDetail(null), 'no figure it does not have')
  assert.equal(checkAnswer(0.04, false), "Your tap landed 4 cm from mark 1. It's lined up.")
  assert.equal(checkAnswer(0.32, true), 'Your tap landed 32 cm from mark 1. Parts of this walk have shifted.')
  assert.equal(checkAnswer(0, false), "Your tap landed 0 cm from mark 1. It's lined up.")
  assert.equal(checkAnswer(0.999, true), 'Your tap landed 1.0 m from mark 1. Parts of this walk have shifted.', 'a metre and over in metres, never "100 cm"')
  assert.equal(checkAnswer(1.04, true), 'Your tap landed 1.0 m from mark 1. Parts of this walk have shifted.')
  assert.equal(checkAnswer(-0.12, true), checkAnswer(0.12, true), 'a distance, so never negative')
})

test('the check\'s answer is its own verdict, the closure check\'s limits: not a fixed 15 cm', () => {
  const record = (translationM: number, exceeded: boolean): FrameClosureRecord => ({
    at: '2026-12-15T00:00:00.000Z',
    epoch: 0,
    translationM,
    dyM: 0,
    yawDeg: null,
    baselineM: null,
    points: 1,
    pathLengthM: 40,
    exceeded,
    limits: {} as FrameClosureRecord['limits'],
    taps: [],
  })
  assert.equal(closureAnswerText(record(0.3, false)), "Your tap landed 30 cm from mark 1. It's lined up.", 'inside limits that allow for a long walk')
  assert.equal(closureAnswerText(record(0.05, true)), 'Your tap landed 5 cm from mark 1. Parts of this walk have shifted.', 'over a limit the distance alone does not show (a turn)')
})

test('a later walk is lined up with its place when its marks matched the stored ones, verified or not', () => {
  const twoPoint = (patch: Record<string, unknown>): ScanCalibration => ({
    method: 'two-point-ground',
    sessionToProject: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    calibratedAt: '2026-12-15T00:00:00.000Z',
    separationM: 3,
    residualM: 0.04,
    toleranceM: 0.168,
    status: 'provisional',
    checkedBy: 'separation',
    ...patch,
  } as unknown as ScanCalibration)
  assert.equal(linedUpWithStoredMarks(null), false)
  assert.equal(linedUpWithStoredMarks(undefined), false)
  assert.equal(linedUpWithStoredMarks(twoPoint({})), true, 'two marks are never verified, and inside the tolerance they lined up')
  assert.equal(linedUpWithStoredMarks(twoPoint({ residualM: -0.168 })), true, 'the tolerance itself is inside')
  assert.equal(linedUpWithStoredMarks(twoPoint({ residualM: 0.4 })), false, 'kept over a mismatch')
  assert.equal(linedUpWithStoredMarks(twoPoint({ residualM: Number.NaN })), false, 'a spacing that compared nothing')
  assert.equal(linedUpWithStoredMarks(twoPoint({ status: 'verified', checkedBy: 'constellation' })), true, 'three marks fitted and verified')
  assert.equal(linedUpWithStoredMarks(twoPoint({ checkedBy: 'constellation' })), false, 'three marks the fit could not rely on say so instead')
  assert.equal(linedUpWithStoredMarks(twoPoint({ checkedBy: undefined })), false, 'a first walk compared nothing: its marks were just left')
  assert.equal(linedUpWithStoredMarks(twoPoint({ floorCheckBypassed: true })), false, 'a bypassed floor check never lines up')
  assert.equal(linedUpWithStoredMarks(twoPoint({ status: 'verified', floorCheckBypassed: true })), false)
  assert.equal(linedUpWithStoredMarks({ ...twoPoint({}), method: 'one-point-ground' } as unknown as ScanCalibration), false, 'one point has no marks to match')
})
