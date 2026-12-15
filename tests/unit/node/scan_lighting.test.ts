/**
 * Lighting tiers and the camera's coach line they compete for.
 *
 * Motivating failure, 19:40: the room was dark, the camera view was black,
 * tracking never acquired, and the only thing on screen was "Tracking lost —
 * move slowly". That advice was not merely unhelpful — it was wrong, and it
 * kept someone walking a room that could not be scanned. Nothing in the app
 * looked at luminance on that path.
 *
 * Run: npm run test:scan:lighting
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { lightingLevel } from '../../../src/capture/quality-monitor.ts'
import { COACH_COPY, coachLine, type CoachInput } from '../../../src/capture/coach.ts'

// ── lightingLevel — the two tiers ────────────────────────────────────────────

test('a normally lit frame is ok', () => {
  assert.equal(lightingLevel(0.5), 'ok')
  assert.equal(lightingLevel(0.22), 'ok')   // the LUMI_LOW boundary is not dim
})

test('dim is the advisory tier — usable, just worse', () => {
  assert.equal(lightingLevel(0.21), 'dim')
  assert.equal(lightingLevel(0.15), 'dim')
  assert.equal(lightingLevel(0.10), 'dim')  // the too-dark boundary is not too dark
})

test('too-dark is the stronger claim, and is reached only well below dim', () => {
  // The gap between the tiers is deliberate: 'dim' says detections will suffer,
  // 'too-dark' says SLAM has no features to find. Making the stronger claim too
  // readily would tell someone in a merely dim room to stop scanning.
  assert.equal(lightingLevel(0.09), 'too-dark')
  assert.equal(lightingLevel(0.0), 'too-dark')
})

test('an unmeasurable luminance says nothing rather than crying dark', () => {
  // A canvas that would not read is not evidence of darkness. Fail open, the
  // same way analyseFrame() does when it cannot decode a blob at all.
  assert.equal(lightingLevel(Number.NaN), 'ok')
  assert.equal(lightingLevel(Number.POSITIVE_INFINITY), 'ok')
})

// ── the coach line: light first ─────────────────────────────────────────────
//
// The old HUD's motion line moved into the camera's coach (src/capture/coach.ts). The rule it was written for
// stays: a dark room is told about light, never to move slowly.

/** Ten seconds into a walk, posed, nothing else to say. */
function walk(over: Partial<CoachInput> = {}): CoachInput {
  return {
    loading: false, walkMs: 10_000, sinceFirstPoseMs: 9_000, lighting: 'ok', lostSustained: false, driftRisk: 'low',
    reflective: false, catchingUp: false, notReaching: false, serverName: 'beta-red', gap: null, directionTrusted: true,
    trackingUsable: true, slipped: false, verdict: 'needs-rescan', ...over,
  }
}

test('a dark room is told about light, not about moving slowly', () => {
  // The exact 19:40 state: too dark AND tracking lost.
  assert.equal(coachLine(walk({ lighting: 'too-dark', lostSustained: true, trackingUsable: false })).text, COACH_COPY.tooDark)
})

test('light outranks every other signal, because nothing else matters until there is light', () => {
  assert.equal(coachLine(walk({ lighting: 'too-dark', driftRisk: 'high' })).text, COACH_COPY.tooDark)
  assert.equal(coachLine(walk({ lighting: 'too-dark', reflective: true, catchingUp: true })).text, COACH_COPY.tooDark)
})

test('a lost place in good light asks the person to hold still', () => {
  assert.equal(coachLine(walk({ lostSustained: true, trackingUsable: false })).text, COACH_COPY.lostPlace)
})

test('speed is only mentioned while tracking still works', () => {
  assert.equal(coachLine(walk({ driftRisk: 'high' })).text, COACH_COPY.slowDown)
  // Lost tracking is the bigger problem and wins the line.
  assert.equal(coachLine(walk({ lostSustained: true, driftRisk: 'high', trackingUsable: false })).text, COACH_COPY.lostPlace)
})

test('medium drift is not worth a line', () => {
  assert.equal(coachLine(walk({ driftRisk: 'medium' })).text, COACH_COPY.keepGoing)
})

test('a dim room that is tracking fine gets the gentle line, below everything that needs doing', () => {
  assert.equal(coachLine(walk({ lighting: 'dim' })).text, COACH_COPY.bitDark)
  assert.equal(coachLine(walk({ lighting: 'dim', driftRisk: 'high' })).text, COACH_COPY.slowDown)
})
