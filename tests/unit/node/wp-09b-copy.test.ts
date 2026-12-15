/**
 * What the scanner says about a frame that may have moved, and about a drift check (WP-09b, src/ar/reanchor-copy.ts),
 * held to what the code knows (ADR 0005 rule 3) and, since wave 29's ticket 0010, to the design's words
 * (src/ui/fp/marks-copy.ts: A25c1 to A25c3).
 *
 *  - A discontinuity is the runtime saying tracking was lost or its origin moved, not proof that a frame did: the sheet
 *    says the phone lost its place and that parts MAY be shifted. It never says the walk is wrong or verified.
 *  - The sheet says that nothing is added until the person chooses. The HUD says recording is paused.
 *  - A check's answer says where the re-tap of mark 1 landed and gives the check's own verdict (its limits, not the
 *    design's example figure). It reads out nothing else the record holds.
 *  - A number that does not exist is never printed.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-09b-copy.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CLOSURE_TRANSLATION_LIMIT_M, closureRecord, type ClosureMeasurement, type FrameClosureRecord } from '../../../src/ar/closure.ts'
import * as copy from '../../../src/ar/reanchor-copy.ts'
import { MARKS_COPY, checkAnswer } from '../../../src/ui/fp/marks-copy.ts'
import { WALK_COPY } from '../../../src/ui/fp/walk-copy.ts'
import { twoPointFrame, onePointFrame } from './support/reanchor-rig.ts'

const record = (over: Partial<ClosureMeasurement> = {}, context: { path?: number } = {}): FrameClosureRecord =>
  closureRecord(
    { translationM: 0.12, dyM: 0, yawDeg: 3.2, baselineM: 3, points: 2, ...over },
    { at: '2026-11-17T09:30:00.000Z', epoch: 0, pathLengthM: context.path ?? 14.4, taps: [] },
  )

/** Every sentence the module can produce, over a spread of inputs: for the checks that must hold of all of them. */
function everySentence(): string[] {
  const records = [
    record(),
    record({ translationM: 0.5, dyM: 0.08, yawDeg: -9 }),
    record({ translationM: 0.01, dyM: 0, yawDeg: null, baselineM: null, points: 1 }),
    record({ translationM: 1.4, yawDeg: 40 }, { path: 0.4 }),
    record({ translationM: 0.02, yawDeg: 0.4, baselineM: 1 }),
    record({ translationM: 0.02, yawDeg: 0.4, baselineM: 5 }),
  ]
  return [
    copy.REANCHOR_LABEL, copy.KEEP_GOING_LABEL, copy.CHECK_DRIFT_LABEL, copy.CANCEL_LABEL, copy.SKIP_HEADING_LABEL,
    copy.SHIFT_TITLE, copy.SHIFT_BODY,
    copy.NO_FRAME_WARNING, copy.ONE_POINT_FRAME_WARNING, copy.FRAME_SET_ACROSS_SHIFT_WARNING, copy.AUTOSPLIT_NOTICE,
    copy.SAVING_TEXT, copy.SAVE_FAILED_TEXT, copy.SAVE_SLOW_TEXT, copy.CAPTURE_HELD_TEXT,
    copy.RECORDING_HELD_HINT, copy.RECORDING_SAVING_HINT,
    copy.TAP_MARK_1_TEXT, copy.TAP_MARK_2_TEXT, copy.READING_TAP_TEXT, copy.CHECK_UNAVAILABLE_TEXT, copy.CHECK_FAILED_TEXT,
    copy.cannotReanchorWarning(null), copy.cannotReanchorWarning(onePointFrame()), copy.cannotReanchorWarning(twoPointFrame()),
    copy.tapHeadingDetail(3.2), copy.tapHeadingDetail(null),
    ...records.map((each) => copy.closureAnswerText(each)),
  ]
}

test('nothing it says calls the frame, the walk or its lining up verified, aligned, exact or proven', () => {
  // A check inside its limits says "It's lined up." (A25c3), which is the design's answer and no stronger word than that.
  for (const sentence of everySentence()) {
    assert.doesNotMatch(sentence, /\bverified\b|\baligned\b|\balignment\b|\bexact(ly)?\b|\bproof\b|\bproven\b|\bperfect/i, sentence)
  }
})

test('nothing it says prints a number that does not exist', () => {
  for (const sentence of everySentence()) assert.doesNotMatch(sentence, /NaN|undefined|null|Infinity/, sentence)
})

test('the sheet says the phone lost its place and that parts MAY be shifted, in the design\'s words', () => {
  assert.equal(copy.SHIFT_TITLE, MARKS_COPY.shiftTitle)
  assert.equal(copy.SHIFT_TITLE, 'Your phone lost its place for a moment')
  assert.equal(copy.SHIFT_BODY, MARKS_COPY.shiftBody)
  assert.match(copy.SHIFT_BODY, /^Parts after this may be shifted\. /, '"may": the interruption is not proof')
  for (const text of [copy.SHIFT_TITLE, copy.SHIFT_BODY]) {
    assert.doesNotMatch(text, /\bare shifted|\bhas shifted|\bwrong\b|\bbroken\b|misaligned/i, text)
  }
})

test('the sheet\'s two choices are the design\'s: Keep going and Save this part, then line up again', () => {
  assert.equal(copy.KEEP_GOING_LABEL, MARKS_COPY.keepGoing)
  assert.equal(copy.KEEP_GOING_LABEL, 'Keep going')
  assert.equal(copy.REANCHOR_LABEL, MARKS_COPY.saveAndLineUp)
  assert.equal(copy.REANCHOR_LABEL, 'Save this part, then line up again')
  assert.equal(copy.CHECK_DRIFT_LABEL, WALK_COPY.checkLinesUp, 'More\'s row during a walk, which starts the check')
})

test('the sheet says that nothing is added until the choice is made', () => {
  assert.match(copy.SHIFT_BODY, / Nothing is added until you choose\.$/)
})

test('the HUD says recording is paused, in the shape of its own "Not recording" line, and what the person can do', () => {
  for (const hint of [copy.RECORDING_HELD_HINT, copy.RECORDING_SAVING_HINT]) {
    assert.match(hint, /^⚠ Recording paused\n• [^\n]+$/, 'a headline and one bullet, as ⚠ Not recording is')
  }
  assert.match(copy.RECORDING_HELD_HINT, /Keep going or Save this part/)
  assert.ok(copy.RECORDING_HELD_HINT.includes(copy.KEEP_GOING_LABEL), 'it names the button by the label the sheet shows')
  assert.match(copy.RECORDING_SAVING_HINT, /Saving this part/)
  assert.match(copy.CAPTURE_HELD_TEXT, /^Choose Keep going or Save this part first$/)
})

test('a scan whose recording is held is never shown as ready, and its other verdicts are left as they are', () => {
  assert.equal(copy.displayedStatus('ready', true), 'needs-review')
  assert.equal(copy.displayedStatus('ready', false), 'ready')
  assert.equal(copy.displayedStatus('needs-review', true), 'needs-review')
  assert.equal(copy.displayedStatus('needs-rescan', true), 'needs-rescan', 'a held scan that is also sparse is still sparse')
  assert.equal(copy.displayedStatus('needs-rescan', false), 'needs-rescan')
})

test('the warnings when no re-anchor can be offered are a headline and one bullet, as the alignment status lines are', () => {
  for (const text of [copy.NO_FRAME_WARNING, copy.ONE_POINT_FRAME_WARNING, copy.FRAME_SET_ACROSS_SHIFT_WARNING, copy.AUTOSPLIT_NOTICE]) {
    assert.match(text, /^⚠ Tracking was interrupted[^\n]*\n• [^\n]+$/)
  }
  for (const text of [copy.NO_FRAME_WARNING, copy.ONE_POINT_FRAME_WARNING, copy.FRAME_SET_ACROSS_SHIFT_WARNING]) {
    assert.match(text, /Scan marked for review$/, 'what happens to the scan, which is what the person can act on')
  }
})

test('each warning says why there is nothing to re-anchor to: no frame at all and a frame of one point are different facts', () => {
  assert.equal(copy.cannotReanchorWarning(null), copy.NO_FRAME_WARNING)
  assert.equal(copy.cannotReanchorWarning(undefined), copy.NO_FRAME_WARNING)
  assert.equal(copy.cannotReanchorWarning(onePointFrame()), copy.ONE_POINT_FRAME_WARNING)
  assert.match(copy.NO_FRAME_WARNING, /No saved frame/)
  assert.match(copy.ONE_POINT_FRAME_WARNING, /Saved frame is one point/)
  assert.doesNotMatch(copy.ONE_POINT_FRAME_WARNING, /No saved frame/, 'a Place that has a frame is not said to have none')
})

test('a frame set while tracking was interrupted is said to be possibly shifted, and no re-anchor is offered against it', () => {
  assert.match(copy.FRAME_SET_ACROSS_SHIFT_WARNING, /while the points were set/)
  assert.match(copy.FRAME_SET_ACROSS_SHIFT_WARNING, /may be shifted/, '"may": the interruption is not proof')
  assert.doesNotMatch(copy.FRAME_SET_ACROSS_SHIFT_WARNING, /Re-anchor|Save this part|about \d+ cm/)
})

test('a save that did not answer is not called a failure, because it may still arrive, and says that nothing was ended', () => {
  assert.match(copy.SAVE_SLOW_TEXT, /taking too long/)
  assert.match(copy.SAVE_SLOW_TEXT, /nothing was ended/)
  assert.doesNotMatch(copy.SAVE_SLOW_TEXT, /fail|could not|couldn't/i)
  assert.match(copy.SAVE_FAILED_TEXT, /couldn't be saved/)
  assert.match(copy.SAVE_FAILED_TEXT, /nothing was ended/)
  assert.match(copy.SAVING_TEXT, /^Saving this part/)
})

test('a check\'s distance is whole centimetres below a metre and a metre to one place above; one that rounds to a metre is a metre', () => {
  const landed = (translationM: number): string => /^Your tap landed (.+) from mark 1\./.exec(copy.closureAnswerText(record({ translationM })))![1]!
  assert.equal(landed(0.04), '4 cm')
  assert.equal(landed(0.994), '99 cm')
  assert.equal(landed(0.996), '1.0 m', 'never 100 cm beside 1.0 m')
  assert.equal(landed(1), '1.0 m')
  assert.equal(landed(2.345), '2.3 m')
  assert.equal(checkAnswer(-0.04, false), checkAnswer(0.04, false), 'unsigned')
})

test('the tap asks are for mark 1 in the design\'s words and for mark 2 in the same shape', () => {
  assert.equal(copy.TAP_MARK_1_TEXT, MARKS_COPY.checkAsk)
  assert.equal(copy.TAP_MARK_1_TEXT, 'Tap the floor at mark 1 again.')
  assert.equal(copy.TAP_MARK_2_TEXT, 'Tap the floor at mark 2 again.')
})

test('the mark 2 ask says how far it is when the pair is known and that skipping it means the turn is not measured', () => {
  assert.equal(copy.tapHeadingDetail(3.2), "It's about 3.2 m from mark 1. Skip it to check mark 1 alone: the turn is then not measured.")
  for (const unknown of [null, undefined, 0, -1, Number.NaN]) {
    assert.equal(
      copy.tapHeadingDetail(unknown),
      "It's the second mark you left. Skip it to check mark 1 alone: the turn is then not measured.",
      String(unknown),
    )
  }
})

test('a refused tap is given in the words sampleTap gave', () => {
  assert.equal(copy.refusedTapDetail({ ok: false, reason: 'too-far', n: 5, rangeM: 4.26 }), 'That spot is 4.3 m away. Move closer and tap again.')
  assert.equal(copy.refusedTapDetail({ ok: false, reason: 'no-hit', n: 0 }), 'No stable surface there. Aim at a textured floor and tap again.')
})

test('the answer within the check\'s limits says where the tap landed and that it\'s lined up', () => {
  const within = record({ translationM: 0.06, yawDeg: 0.5, baselineM: 5 })
  assert.equal(within.exceeded, false)
  assert.equal(copy.closureAnswerText(within), "Your tap landed 6 cm from mark 1. It's lined up.")
  assert.equal(copy.closureAnswerText(within), checkAnswer(within.translationM, false))
})

test('the answer past the check\'s limits says where the tap landed and that parts of the walk have shifted', () => {
  const past = record({ translationM: 0.42 })
  assert.equal(past.exceeded, true)
  assert.equal(copy.closureAnswerText(past), 'Your tap landed 42 cm from mark 1. Parts of this walk have shifted.')
})

test('the verdict is the check\'s own limits (the turn and the height included), not the design\'s 15 cm example', () => {
  // Past the design's example figure, inside the check's own limit on distance: lined up.
  const overExample = record({ translationM: 0.16, yawDeg: 0.5, baselineM: 5 })
  assert.ok(overExample.translationM < CLOSURE_TRANSLATION_LIMIT_M)
  assert.equal(overExample.exceeded, false)
  assert.match(copy.closureAnswerText(overExample), /^Your tap landed 16 cm from mark 1\. It's lined up\.$/)
  // A near tap with a turn past its limit, or a height past its limit, is the record's shifted verdict.
  const turned = record({ translationM: 0.03, yawDeg: 9 })
  assert.equal(turned.exceeded, true)
  assert.equal(copy.closureAnswerText(turned), 'Your tap landed 3 cm from mark 1. Parts of this walk have shifted.')
  const raised = record({ translationM: 0.03, dyM: 0.4, yawDeg: 0.5 })
  assert.equal(raised.exceeded, true)
  assert.match(copy.closureAnswerText(raised), /Parts of this walk have shifted\.$/)
})

test('the answer reads out nothing else the record holds: no height, turn, walk or limit', () => {
  for (const each of [
    record({ translationM: 0.5, dyM: 0.08, yawDeg: -9 }, { path: 41.6 }),
    record({ translationM: 0.03, yawDeg: 0.5, baselineM: 1 }),
    record({ translationM: 0.12, dyM: 0.004, yawDeg: null, baselineM: null, points: 1 }),
  ]) {
    const text = copy.closureAnswerText(each)
    assert.doesNotMatch(text, /°|higher|lower|heading|walking|limit|\d+ m of/, text)
    assert.equal((text.match(/\d+(\.\d+)?/g) ?? []).length, 2, `one distance and the mark's number: ${text}`)
  }
})
