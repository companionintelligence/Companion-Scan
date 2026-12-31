/**
 * The camera during a walk (wave 29, docs/factory/29-footprint-redesign/0007): the coach's line and its pace, the Sending
 * pill, the timer's words, where the AR names and dots go and the HUD itself on the fake DOM
 * (tests/support/fake-dom.ts). tests/mock-footprint-camera.spec.ts walks the same in Chromium.
 */
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { readWalk } from '../../../src/ar/xr-walk-hud.ts'
import assert from 'node:assert/strict'
import {
  Coach,
  COACH_CATCHING_UP_EVERY_MS,
  COACH_CATCHING_UP_MS,
  COACH_COPY,
  COACH_HOLD_MS,
  COACH_LONG_WALK_MS,
  COACH_MIRRORS_EVERY_MS,
  COACH_SLIPPED_MERGE_MS,
  COACH_START_MS,
  COACH_WALLS_MS,
  coachLine,
  gapText,
  notReachingText,
  SENDING_STALL_MS,
  SendingWatch,
  verdictLine,
  type CoachInput,
  type CoachSignals,
} from '../../../src/capture/coach.ts'
import type { StreamerStatus } from '../../../src/capture/keyframes.ts'
import type { GuideSample } from '../../../src/capture/rescan-guide.ts'
import { OBJECT_ARC_HINT } from '../../../src/capture/room-photo-views.ts'
import {
  AR_MAX_NAMES,
  AR_NAME_MS,
  AR_NAME_REST_MS,
  AR_ZONE_BOTTOM_PX,
  AR_ZONE_TOP_PX,
  ArMarkLayout,
  distanceText,
  nameText,
  zoneBounds,
  type ArThing,
  type ArZone,
} from '../../../src/ui/ar-marks.ts'
import { eventToast, MAP_NOTE, mountCamera, resultTapCloses, walkThings, type CameraState } from '../../../src/ui/fp/camera.ts'
import { mountRescanGuide } from '../../../src/ui/fp/rescan-guide.ts'
import { CAMERA_COPY, contextText, thingsLabel, timerLabel, timerText } from '../../../src/ui/fp/camera-copy.ts'
import { canonicalRoom } from '../../../src/ui/fp/footprint-rooms.ts'
import { asDocument, fake, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

// ── The coach's words and order ─────────────────────────────────────────────────────────────────────────────────────

/** Ten seconds into a walk, posed nine seconds ago, nothing wrong. */
function walk(over: Partial<CoachInput> = {}): CoachInput {
  return {
    loading: false, walkMs: 10_000, sinceFirstPoseMs: 9_000, lighting: 'ok', lostSustained: false, driftRisk: 'low',
    reflective: false, catchingUp: false, notReaching: false, serverName: 'beta-red', gap: null, directionTrusted: true,
    trackingUsable: true, slipped: false, verdict: 'needs-rescan', ...over,
  }
}

const said = (over: Partial<CoachInput> = {}): string => coachLine(walk(over)).text

test('the coach\'s sentences are the design\'s, each ending with a period', () => {
  assert.equal(COACH_COPY.tooDark, 'Too dark to scan. Turn on a light.')
  assert.equal(COACH_COPY.lostPlace, 'Tracking lost. Hold still a moment.')
  assert.equal(COACH_COPY.loading, 'Getting the camera ready. The first time can take a minute.')
  assert.equal(COACH_COPY.complete, 'Looks complete. Finish when you\'re ready.')
  assert.equal(notReachingText('beta-red'), 'Photos for 3D aren\'t reaching beta-red. Check the connection.')
  assert.equal(notReachingText('beta-red', true), 'Photos for 3D aren\'t reaching beta-red. Sign in after the walk.')
  assert.equal(gapText('left'), 'The floor to your left isn\'t covered yet.')
  assert.equal(gapText('right'), 'The floor to your right isn\'t covered yet.')
  assert.equal(gapText('ahead'), 'The floor ahead isn\'t covered yet.')
  assert.equal(gapText('behind'), 'The floor behind you isn\'t covered yet.')
  for (const text of Object.values(COACH_COPY)) assert.match(text, /\.$/, text)
})

test('room sweeps take precedence over a ready verdict but never over a tracking or lighting warning', () => {
  const room = { verdict: 'ready' as const, sweep: 'both' as const }
  assert.match(said(room), /Tilt down/)
  assert.match(said({ ...room, sweep: 'ceiling' }), /Tilt up/)
  assert.equal(said({ ...room, lostSustained: true }), COACH_COPY.lostPlace)
  assert.equal(said({ ...room, lighting: 'too-dark' }), COACH_COPY.tooDark)
  assert.equal(said({ ...room, trackingUsable: false }), COACH_COPY.nearly)
  assert.equal(said({ ...room, sweep: null }), COACH_COPY.complete)
})

test('the verdict in words, one for one: Sparse is Keep going, Review is Nearly there, Ready is Looks complete', () => {
  assert.equal(verdictLine('needs-rescan').text, COACH_COPY.keepGoing)
  assert.equal(verdictLine('needs-review').text, COACH_COPY.nearly)
  const ready = verdictLine('ready')
  assert.equal(ready.text, COACH_COPY.complete)
  assert.equal(ready.kind, 'ready')
  assert.equal(ready.icon, 'circle-check')
})

test('while the camera loads, only the loading line, with its spinner', () => {
  const loading = coachLine(walk({ loading: true, walkMs: 0, sinceFirstPoseMs: null, lighting: 'too-dark' }))
  assert.equal(loading.text, COACH_COPY.loading)
  assert.equal(loading.icon, 'spinner')
})

test('the first 5 s show only start lines, whatever else is true', () => {
  const early = { walkMs: COACH_START_MS - 1, lighting: 'too-dark' as const, driftRisk: 'high' as const, verdict: 'ready' as const }
  assert.equal(said({ ...early, sinceFirstPoseMs: null }), COACH_COPY.sideToSide)
  assert.equal(said({ ...early, sinceFirstPoseMs: 1_000 }), COACH_COPY.walls)
  assert.equal(said({ ...early, walkMs: COACH_START_MS }), COACH_COPY.tooDark)
})

test('section 5\'s order, highest first', () => {
  assert.equal(said({ lighting: 'too-dark', lostSustained: true }), COACH_COPY.tooDark)
  assert.equal(said({ lostSustained: true, driftRisk: 'high' }), COACH_COPY.lostPlace)
  assert.equal(said({ sinceFirstPoseMs: null, driftRisk: 'high' }), COACH_COPY.sideToSide)
  assert.equal(said({ driftRisk: 'high', catchingUp: true }), COACH_COPY.slowDown)
  assert.equal(said({ catchingUp: true, notReaching: true }), COACH_COPY.catchingUp)
  assert.equal(said({ notReaching: true, walkMs: COACH_LONG_WALK_MS }), notReachingText('beta-red'))
  assert.equal(said({ notReaching: 'sign-in', walkMs: COACH_LONG_WALK_MS }), notReachingText('beta-red', true))
  assert.equal(said({ walkMs: COACH_LONG_WALK_MS, reflective: true }), COACH_COPY.longWalk)
  assert.equal(said({ verdict: 'needs-review', gap: 'left', reflective: true }), gapText('left'))
  assert.equal(said({ reflective: true, lighting: 'dim' }), COACH_COPY.mirrors)
  assert.equal(said({ lighting: 'dim', slipped: true }), COACH_COPY.bitDark)
  assert.equal(said({ slipped: true, sinceFirstPoseMs: 1_000 }), COACH_COPY.slipped)
  assert.equal(said({ sinceFirstPoseMs: COACH_WALLS_MS - 1 }), COACH_COPY.walls)
  assert.equal(said({ sinceFirstPoseMs: COACH_WALLS_MS }), COACH_COPY.keepGoing)
})

test('a lost place is said only once there was a pose to lose', () => {
  assert.equal(said({ lostSustained: true, sinceFirstPoseMs: null }), COACH_COPY.sideToSide)
})

test('a gap is named only in Review, while tracking is good, by direction only where the direction is trusted', () => {
  assert.equal(said({ verdict: 'needs-review', gap: 'right' }), gapText('right'))
  assert.equal(said({ verdict: 'needs-review', gap: 'right', directionTrusted: false }), COACH_COPY.mapGap)
  assert.equal(said({ verdict: 'needs-review', gap: 'right', trackingUsable: false }), COACH_COPY.nearly)
  assert.equal(said({ verdict: 'needs-rescan', gap: 'right' }), COACH_COPY.keepGoing)
  assert.equal(said({ verdict: 'ready', gap: 'right' }), COACH_COPY.complete)
  assert.equal(said({ verdict: 'needs-review', gap: null }), COACH_COPY.nearly)
})

// ── The coach over time ─────────────────────────────────────────────────────────────────────────────────────────────

function signals(over: Partial<CoachSignals> = {}): CoachSignals {
  const { catchingUp: _c, slipped: _s, sinceFirstPoseMs: _p, ...rest } = walk()
  return { ...rest, unreadAtCap: false, posed: true, frameShifts: 0, ...over }
}

test('the first pose starts the walls line, which gives way to the verdict 5 s later, each at the coach\'s pace', () => {
  const coach = new Coach()
  assert.equal(coach.update(signals({ posed: false, walkMs: 1_000 }), 1_000).text, COACH_COPY.sideToSide)
  assert.equal(coach.update(signals({ walkMs: 2_000 }), 2_000).text, COACH_COPY.sideToSide, 'held 4 s')
  assert.equal(coach.update(signals({ walkMs: 5_000 }), 5_000).text, COACH_COPY.walls)
  assert.equal(coach.update(signals({ walkMs: 7_000 }), 7_000).text, COACH_COPY.walls, 'its 5 s are up, its 4 s are not')
  assert.equal(coach.update(signals({ walkMs: 9_000 }), 9_000).text, COACH_COPY.keepGoing)
})

test('an Object walk with no photo guide asks to move around the object, never for walls or a floor (#968)', () => {
  const object = { object: true }
  assert.equal(OBJECT_ARC_HINT, 'If clear, move slowly around one object. Keep it centered.')
  assert.equal(said({ ...object, walkMs: 1_000, sinceFirstPoseMs: null }), COACH_COPY.sideToSide, 'before the first pose, as a room')
  assert.equal(said({ ...object, walkMs: 3_000, sinceFirstPoseMs: 1_000 }), OBJECT_ARC_HINT, 'the start lines')
  assert.equal(said({ ...object, sinceFirstPoseMs: 2_000 }), OBJECT_ARC_HINT, 'the walls line\'s 5 s')
  assert.equal(said({ ...object, sinceFirstPoseMs: 2_000, headset: true }), OBJECT_ARC_HINT, 'on a headset too')
  assert.equal(said(object), OBJECT_ARC_HINT, 'Sparse')
  assert.equal(verdictLine('needs-rescan', true).text, OBJECT_ARC_HINT)
  assert.equal(said({ ...object, verdict: 'needs-review' }), COACH_COPY.nearly)
  assert.equal(said({ ...object, verdict: 'ready' }), COACH_COPY.complete)
  // The arc's own lines still lead while photos for 3D go, and a blocking line still wins.
  const retry = { count: { down: 0, level: 1, up: 0 }, next: 'arc' as const, object: true, arc: { views: 3, complete: false, retry: true } }
  assert.match(said({ ...object, photos: retry }), /View lost/)
  assert.equal(said({ ...object, lostSustained: true }), COACH_COPY.lostPlace)
  assert.equal(said({ ...object, lighting: 'too-dark' }), COACH_COPY.tooDark)
  // A room walk is unchanged.
  assert.equal(said({ sinceFirstPoseMs: 2_000 }), COACH_COPY.walls)
  assert.equal(said(), COACH_COPY.keepGoing)
  // Over time: side to side, then the object's line, which the verdict's Sparse keeps.
  const coach = new Coach()
  assert.equal(coach.update(signals({ ...object, posed: false, walkMs: 1_000 }), 1_000).text, COACH_COPY.sideToSide)
  assert.equal(coach.update(signals({ ...object, walkMs: 5_000 }), 5_000).text, OBJECT_ARC_HINT)
  assert.equal(coach.update(signals({ ...object, walkMs: 9_000 }), 9_000).text, OBJECT_ARC_HINT)
  assert.equal(coach.update(signals({ ...object, walkMs: 20_000 }), 20_000).text, OBJECT_ARC_HINT)
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /const line = coach\.update\(\{\n\s+object: walkKind === 'object',/, 'the camera tells the coach what kind of walk it is')
})

test('a line stays 4 s before another that doesn\'t block may take its place', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  assert.equal(coach.update(signals(), 10_000).text, COACH_COPY.keepGoing)
  assert.equal(coach.update(signals({ driftRisk: 'high' }), 11_000).text, COACH_COPY.keepGoing, 'held')
  assert.equal(coach.update(signals({ driftRisk: 'high' }), 10_000 + COACH_HOLD_MS).text, COACH_COPY.slowDown)
  assert.equal(coach.update(signals(), 15_000).text, COACH_COPY.slowDown, 'held')
  assert.equal(coach.update(signals({ reflective: true }), 14_000 + COACH_HOLD_MS - 1).text, COACH_COPY.slowDown)
  assert.equal(coach.update(signals({ reflective: true }), 14_000 + COACH_HOLD_MS).text, COACH_COPY.mirrors)
})

test('mirrors and glass is said for one hold, then not again for a minute, however long the photos look that way', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  const shiny = signals({ reflective: true })
  assert.equal(coach.update(shiny, 10_000).text, COACH_COPY.mirrors)
  assert.equal(coach.update(shiny, 10_000 + COACH_HOLD_MS - 1).text, COACH_COPY.mirrors)
  assert.equal(coach.update(shiny, 10_000 + COACH_HOLD_MS).text, COACH_COPY.keepGoing, 'the progress line has the plate again')
  assert.equal(coach.update(shiny, 10_000 + COACH_MIRRORS_EVERY_MS - 1).text, COACH_COPY.keepGoing)
  assert.equal(coach.update(shiny, 10_000 + COACH_MIRRORS_EVERY_MS).text, COACH_COPY.mirrors)
})

test('a blocking line takes the line at once, and gives it back at once', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  coach.update(signals({ driftRisk: 'high' }), 10_000)
  const dark = coach.update(signals({ lighting: 'too-dark' }), 10_100)
  assert.equal(dark.text, COACH_COPY.tooDark)
  assert.equal(dark.kind, 'block')
  assert.equal(dark.icon, 'moon')
  assert.equal(coach.update(signals(), 10_200).text, COACH_COPY.keepGoing, 'a block is never held')
})

test('the loading line is never held once the camera is ready', () => {
  const coach = new Coach()
  coach.update(signals({ loading: true, posed: false, walkMs: 0 }), 0)
  assert.equal(coach.update(signals({ posed: false, walkMs: 0 }), 100).text, COACH_COPY.sideToSide)
})

test('the server is said to be behind only after Auto held at its cap for 10 s', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  coach.update(signals({ unreadAtCap: true }), 10_000)
  assert.equal(coach.update(signals({ unreadAtCap: true }), 10_000 + COACH_CATCHING_UP_MS - 1).text, COACH_COPY.keepGoing)
  assert.equal(coach.update(signals({ unreadAtCap: true }), 10_000 + COACH_CATCHING_UP_MS).text, COACH_COPY.catchingUp)
  coach.update(signals(), 30_000)
  assert.equal(coach.update(signals({ unreadAtCap: true }), 40_000).text, COACH_COPY.keepGoing, 'the 10 s start again')
})

test('a server that stays behind is said for one hold, then not again for a minute, so the progress line is read', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  const behind = signals({ unreadAtCap: true, verdict: 'ready' })
  coach.update(behind, 10_000)
  const said = 10_000 + COACH_CATCHING_UP_MS
  assert.equal(coach.update(behind, said).text, COACH_COPY.catchingUp)
  assert.equal(coach.update(behind, said + COACH_HOLD_MS - 1).text, COACH_COPY.catchingUp)
  assert.equal(coach.update(behind, said + COACH_HOLD_MS).text, COACH_COPY.complete, 'the line under it has the plate again')
  assert.equal(coach.update(behind, said + COACH_CATCHING_UP_EVERY_MS - 1).text, COACH_COPY.complete)
  assert.equal(coach.update(behind, said + COACH_CATCHING_UP_EVERY_MS).text, COACH_COPY.catchingUp)
  // The server caught up and fell behind again inside the minute: the line still waits its turn.
  const again = said + COACH_CATCHING_UP_EVERY_MS
  coach.update(signals(), again + COACH_HOLD_MS)
  coach.update(behind, again + 10_000)
  assert.equal(coach.update(behind, again + 10_000 + COACH_CATCHING_UP_MS).text, COACH_COPY.complete)
  // Another line that takes its place early doesn't give the turn back.
  assert.equal(coach.update(signals({ ...behind, notReaching: true }), again + 30_000).id, 'not-reaching')
})

test('a held start line cannot lose a tracking slip to continuing room or photo guidance', () => {
  const photos = { next: 'down' as const, count: { up: 0, down: 0, level: 0 } }
  for (const guidance of [{ sweep: 'both' as const }, { photos }]) {
    const coach = new Coach()
    const tick = (ms: number) => coach.update(signals({
      ...guidance, posed: ms > 0, walkMs: ms, frameShifts: ms >= 3_000 ? 1 : 0,
    }), ms)
    // The camera UI samples every 750 ms. The slip arrives during the first
    // five seconds, then the walls line stays for at least four seconds.
    for (let ms = 0; ms <= 8_250; ms += 750) {
      assert.equal(tick(ms).text, ms < 4_500 ? COACH_COPY.sideToSide : COACH_COPY.walls)
    }
    assert.equal(tick(9_000).text, COACH_COPY.slipped)
    assert.equal(tick(12_750).text, COACH_COPY.slipped)
    assert.match(tick(13_500).id, /^sweep-/)
    assert.match(tick(18_000).id, /^sweep-/)
  }
})

test('Tracking slipped is said once, after the phone finds its place again', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  assert.equal(coach.update(signals({ lostSustained: true, trackingUsable: false }), 10_000).text, COACH_COPY.lostPlace)
  assert.equal(coach.update(signals(), 11_000).text, COACH_COPY.slipped)
  assert.equal(coach.update(signals(), 11_000 + COACH_HOLD_MS).text, COACH_COPY.keepGoing)
  assert.equal(coach.update(signals(), 30_000).text, COACH_COPY.keepGoing, 'once only')
})

test('a frame shift is a recovery too: Tracking slipped once, and a loss that ends in a shift is one slip', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  assert.equal(coach.update(signals(), 10_000).text, COACH_COPY.keepGoing)
  assert.equal(coach.update(signals({ frameShifts: 1 }), 14_000).text, COACH_COPY.slipped, 'tracking stayed normal; the map moved')
  assert.equal(coach.update(signals({ frameShifts: 1 }), 18_000).text, COACH_COPY.keepGoing)
  // A loss, then the shift it caused a tick after the line.
  coach.update(signals({ frameShifts: 1, lostSustained: true, trackingUsable: false }), 30_000)
  assert.equal(coach.update(signals({ frameShifts: 1 }), 31_000).text, COACH_COPY.slipped)
  coach.update(signals({ frameShifts: 2 }), 31_500)
  assert.equal(coach.update(signals({ frameShifts: 2 }), 31_000 + COACH_HOLD_MS).text, COACH_COPY.keepGoing, 'the same slip')
  assert.equal(coach.update(signals({ frameShifts: 3 }), 31_000 + COACH_SLIPPED_MERGE_MS).text, COACH_COPY.slipped, 'a later one is new')
  assert.equal(coach.update(signals({ frameShifts: 0 }), 60_000).text, COACH_COPY.keepGoing, 'a cleared scan counts from 0 again')
})

// ── The Sending pill ────────────────────────────────────────────────────────────────────────────────────────────────

function streamer(over: Partial<StreamerStatus> = {}): StreamerStatus {
  return { active: true, sessionId: 's1', sent: 0, queued: 0, skipped: 0, failed: 0, offline: false, signInNeeded: false, ...over }
}

test('the Sending pill: none, Offline, Not sending and Sending', () => {
  const watch = new SendingWatch()
  assert.equal(watch.state(0, true), 'none', 'before the streamer reports')
  watch.observe(streamer({ active: false }), 0)
  assert.equal(watch.state(0, true), 'none')
  watch.observe(streamer(), 0)
  assert.equal(watch.state(0, true), 'sending')
  assert.equal(watch.state(0, false), 'offline', 'the browser is offline')
  watch.observe(streamer({ offline: true }), 0)
  assert.equal(watch.state(0, false), 'offline')
  assert.equal(watch.state(0, true), 'sending', 'the phone is online: the server has only just gone quiet')
  watch.observe(streamer({ signInNeeded: true }), 0)
  assert.equal(watch.state(0, true), 'not-sending')
})

test('a server that gives no answer while the phone is online reads Not sending after 10 s, never Offline', () => {
  const watch = new SendingWatch()
  watch.observe(streamer({ sent: 3 }), 0)
  // The server stopped: every photo is kept unsent, so nothing counts as failed. The stream says it got no answer.
  watch.observe(streamer({ sent: 3, offline: true }), 1_000)
  watch.observe(streamer({ sent: 3, offline: true }), 4_000)
  // Between tries the stream's back-off ends and its flag drops, with still nothing sent: the server is still silent.
  watch.observe(streamer({ sent: 3 }), 6_000)
  watch.observe(streamer({ sent: 3, offline: true }), 8_000)
  assert.equal(watch.state(1_000 + SENDING_STALL_MS - 1, true), 'sending')
  assert.equal(watch.state(1_000 + SENDING_STALL_MS, true), 'not-sending')
  watch.observe(streamer({ sent: 3 }), 20_000)
  assert.equal(watch.state(30_000, true), 'not-sending', 'for as long as nothing is sent')
  assert.equal(watch.state(30_000, false), 'offline', 'Offline is the phone\'s own network')
  assert.equal(watch.away(true), true, 'what the server does waits for it')
  // It answers again.
  watch.observe(streamer({ sent: 4 }), 31_000)
  assert.equal(watch.state(31_000, true), 'sending')
  assert.equal(watch.away(true), false)
  assert.equal(watch.away(false), true)
  watch.observe(streamer({ sent: 4, offline: true }), 40_000)
  watch.observe(streamer({ sessionId: 's2', offline: true }), 45_000)
  assert.equal(watch.state(45_000 + SENDING_STALL_MS - 1, true), 'sending', 'a new walk counts from its own start')
  watch.observe(streamer({ active: false, offline: true }), 60_000)
  assert.equal(watch.away(false), false, 'no walk, nothing waits')
})

test('a frame sent while the back-off of an earlier failure lasts does not start the wait again', () => {
  const watch = new SendingWatch()
  watch.observe(streamer({ sent: 3 }), 0)
  // A frame the server refused: the stream's flag stays up for its 10 s back-off, past the next frame it sends.
  watch.observe(streamer({ sent: 3, failed: 1, offline: true }), 1_000)
  watch.observe(streamer({ sent: 4, failed: 1, offline: true }), 2_000)
  assert.equal(watch.state(2_000 + SENDING_STALL_MS, true), 'sending')
  assert.equal(watch.away(true), false, 'the server took a frame')
})

test('a login in front of the server is told from a server that is away: it is asked once each time the server goes quiet', async () => {
  const asked: Array<(asks: boolean) => void> = []
  const watch = new SendingWatch(() => new Promise((answer) => { asked.push(answer) }))
  const now = () => [watch.away(true), watch.signIn]
  const answer = async (index: number, asks: boolean): Promise<void> => {
    asked[index]!(asks)
    await new Promise((done) => { setImmediate(done) })
  }
  watch.observe(streamer({ sent: 3 }), 0)
  assert.equal(asked.length, 0, 'nothing to ask about while photos go')
  watch.observe(streamer({ sent: 3, offline: true }), 1_000)
  watch.observe(streamer({ sent: 3, offline: true }), 9_000)
  assert.equal(asked.length, 1)
  assert.deepEqual(now(), [true, false], 'until the login has answered')
  await answer(0, true)
  assert.deepEqual(now(), ['sign-in', true])
  assert.equal(watch.state(1_000 + SENDING_STALL_MS, true), 'not-sending')
  assert.equal(watch.away(false), true, 'with no connection there is none to sign in over')
  watch.observe(streamer({ sent: 4 }), 20_000)
  assert.deepEqual(now(), [false, false], 'after a sign-in photos go again')

  // What it answers about one silence says nothing of the next.
  watch.observe(streamer({ sent: 4, offline: true }), 30_000)
  watch.observe(streamer({ sent: 5 }), 31_000)
  watch.observe(streamer({ sent: 5, offline: true }), 40_000)
  await answer(1, true)
  assert.deepEqual(now(), [true, false])
  await answer(2, false)
  assert.deepEqual(now(), [true, false])
  watch.serverChanged()
  watch.observe(streamer({ sent: 5, signInNeeded: true }), 50_000)
  assert.deepEqual([watch.state(50_000, true), watch.away(true), watch.signIn], ['not-sending', 'sign-in', true], 'the server\'s own refusal')
})

test('time the phone spends offline is not counted against the server', () => {
  const watch = new SendingWatch()
  watch.observe(streamer({ sent: 3 }), 0)
  watch.observe(streamer({ sent: 3, offline: true }), 1_000, false)
  watch.observe(streamer({ sent: 3, offline: true }), 20_000, false)
  assert.equal(watch.state(30_000, false), 'offline')
  // Back online: the server has not been asked since, so it is not blamed.
  assert.equal(watch.state(31_000, true), 'sending')
  watch.observe(streamer({ sent: 3, offline: true }), 32_000)
  assert.equal(watch.state(32_000 + SENDING_STALL_MS - 1, true), 'sending')
  assert.equal(watch.state(32_000 + SENDING_STALL_MS, true), 'not-sending')
})

test('another server set starts the wait again: the last one\'s silence says nothing of it', () => {
  const watch = new SendingWatch()
  watch.observe(streamer({ sent: 3 }), 0)
  watch.observe(streamer({ sent: 3, offline: true }), 1_000)
  assert.equal(watch.state(20_000, true), 'not-sending')
  watch.serverChanged()
  watch.observe(streamer({ sent: 3 }), 20_000)
  assert.equal(watch.state(20_001, true), 'sending')
  assert.equal(watch.away(true), false)
})

test('a failure with nothing sent for 10 s reads Not sending; one frame sent clears it', () => {
  const watch = new SendingWatch()
  watch.observe(streamer({ sent: 3 }), 0)
  watch.observe(streamer({ sent: 3, failed: 1 }), 1_000)
  watch.observe(streamer({ sent: 3, failed: 2 }), 5_000)
  assert.equal(watch.state(1_000 + SENDING_STALL_MS - 1, true), 'sending')
  assert.equal(watch.state(1_000 + SENDING_STALL_MS, true), 'not-sending')
  watch.observe(streamer({ sent: 4, failed: 2 }), 12_000)
  assert.equal(watch.state(30_000, true), 'sending')
  watch.observe(streamer({ sent: 4, failed: 3 }), 31_000)
  watch.observe(streamer({ sessionId: 's2' }), 32_000)
  assert.equal(watch.state(60_000, true), 'sending', 'a new walk starts clean')
})

// ── The timer and the labels ────────────────────────────────────────────────────────────────────────────────────────

test('the Recording pill and its name', () => {
  assert.equal(timerText(0), '0:00')
  assert.equal(timerText(4_400), '0:04')
  assert.equal(timerText(72_000), '1:12')
  assert.equal(timerText(3_723_000), '1:02:03')
  assert.equal(timerLabel(4_000), 'Recording, 4 seconds')
  assert.equal(timerLabel(61_000), 'Recording, 1 minute 1 second')
  assert.equal(timerLabel(72_000), 'Recording, 1 minute 12 seconds')
  assert.equal(timerLabel(120_000), 'Recording, 2 minutes')
  assert.equal(timerLabel(0), 'Recording, 0 seconds')
})

test('the context label and the Things count', () => {
  assert.equal(contextText('Home'), 'New room in Home')
  assert.equal(contextText(null), 'New room')
  assert.equal(contextText('Home', false, true), 'New object in Home')
  assert.equal(contextText(null, false, true), 'New object')
  assert.equal(contextText('Home', true, true), 'Scanning into Home')
  assert.equal(thingsLabel(7), 'Things, 7')
})

test('an event line as a toast: its mark gives the kind and its lines join into sentences', () => {
  assert.deepEqual(eventToast('✕ Couldn\'t reach the server\n• Check the connection'), {
    message: 'Couldn\'t reach the server. Check the connection',
    kind: 'err',
  })
  assert.deepEqual(eventToast('⚠ Low light'), { message: 'Low light', kind: 'warn' })
  assert.deepEqual(eventToast('✓ Saved.'), { message: 'Saved.', kind: 'ok' })
  assert.deepEqual(eventToast('3 things found'), { message: '3 things found', kind: 'plain' })
})

test('the walk\'s things on the panel: placed ones only, sized by their box, unsure under the cutoff', () => {
  const toTiles = (x: number, z: number): [number, number] => [x * 2, z * 2]
  const things = walkThings([
    ['a', { label: 'Chair', confidence: 0.9, bbox: [0, 0, 0.5, 0.4], worldPos: { x: 1, z: 2 } }],
    ['b', { label: 'Lamp', confidence: 0.2, bbox: [0, 0, 0.1, 0.1], worldPos: { x: 0, z: 0 } }],
    ['c', { label: 'Plant', confidence: 0.2, bbox: [0, 0, 0.1, 0.1], worldPos: { x: 0, z: 0 }, origin: 'user' }],
    ['d', { label: 'Rug', confidence: 0.9, bbox: [0, 0, 1, 1], worldPos: { x: 0, z: 0 }, placement: 'fallback' }],
  ], toTiles, 0.5)
  assert.deepEqual(things.map((t) => t.id), ['a', 'b', 'c'], 'a thing at the fallback depth has no dot on the plan')
  assert.deepEqual([things[0]!.x, things[0]!.y], [2, 4])
  assert.ok(Math.abs(things[0]!.size - 0.2) < 1e-9)
  assert.deepEqual(things.map((t) => t.unsure), [false, true, false], 'a thing you named is never unsure')
})

// ── AR names and dots ───────────────────────────────────────────────────────────────────────────────────────────────

const ZONE: ArZone = { width: 412, height: 915, avoid: [] }
const measure = (text: string): number => text.length * 8
let foundAt = 0

function thing(key: string, x: number, y: number, over: Partial<ArThing> = {}): ArThing {
  foundAt += 1
  return { key, x, y, distance: 2.8, name: key, unsure: false, hollow: false, foundAt, ...over }
}

test('the distance and the name, as the pills write them', () => {
  assert.equal(distanceText(0.8), '80 cm')
  assert.equal(distanceText(2.84), '2.8 m')
  assert.equal(nameText({ name: 'lamp', unsure: true }), 'lamp?')
  assert.equal(nameText({ name: 'lamp', unsure: false }), 'lamp')
})

test('the AR zone: nothing in the top 150 px, under the coach or in the bottom 200 px', () => {
  assert.deepEqual(zoneBounds(ZONE), { top: AR_ZONE_TOP_PX, bottom: 915 - AR_ZONE_BOTTOM_PX })
  assert.equal(zoneBounds({ ...ZONE, coachBottom: 200 }).top, 208)
  const layout = new ArMarkLayout(measure)
  const { dots } = layout.layout([thing('high', 100, 100), thing('low', 100, 800), thing('mid', 100, 400)], ZONE, 0)
  assert.deepEqual(dots.map((d) => d.key), ['mid'])
  const glass = { ...ZONE, avoid: [{ left: 80, top: 380, right: 120, bottom: 420 }] }
  assert.equal(new ArMarkLayout(measure).layout([thing('mid', 100, 400)], glass, 0).dots.length, 0, 'nothing on the glass')
})

test('three names at most, newest first; the rest stay dots', () => {
  const layout = new ArMarkLayout(measure)
  const things = [thing('a', 60, 200), thing('b', 60, 300), thing('c', 60, 400), thing('d', 60, 500), thing('e', 60, 600)]
  const { dots } = layout.layout(things, ZONE, 0)
  assert.equal(dots.length, 5)
  const named = dots.filter((d) => d.name).map((d) => d.key)
  assert.equal(named.length, AR_MAX_NAMES)
  assert.deepEqual(named.sort(), ['c', 'd', 'e'])
})

test('a name shrinks to its dot after 3 s and rests 6 s before it is named again', () => {
  const layout = new ArMarkLayout(measure)
  const lamp = thing('lamp', 100, 400)
  const named = (now: number): boolean => layout.layout([lamp], ZONE, now).dots[0]!.name !== null
  assert.ok(named(0))
  assert.ok(named(AR_NAME_MS - 1))
  assert.ok(!named(AR_NAME_MS))
  assert.ok(!named(AR_NAME_MS + AR_NAME_REST_MS - 1))
  assert.ok(named(AR_NAME_MS + AR_NAME_REST_MS))
})

test('an unsure name has its question mark; a hollow thing has no distance', () => {
  const layout = new ArMarkLayout(measure)
  const { dots } = layout.layout([
    thing('lamp', 100, 250, { unsure: true }),
    thing('rug', 100, 450, { hollow: true }),
    thing('chair', 100, 650, { distance: 0.8 }),
  ], ZONE, 0)
  const byKey = new Map(dots.map((d) => [d.key, d]))
  assert.deepEqual(byKey.get('lamp')!.name, { text: 'lamp?', distance: '2.8 m', unsure: true, side: 'right' })
  assert.equal(byKey.get('rug')!.name!.distance, null)
  assert.equal(byKey.get('rug')!.hollow, true)
  assert.equal(byKey.get('chair')!.name!.distance, '80 cm')
})

test('dots closer than 24 px merge into a count bubble', () => {
  const layout = new ArMarkLayout(measure)
  const { dots, bubbles } = layout.layout([thing('a', 100, 400), thing('b', 110, 405), thing('c', 300, 400)], ZONE, 0)
  assert.deepEqual(dots.map((d) => d.key), ['c'])
  assert.equal(bubbles.length, 1)
  assert.equal(bubbles[0]!.count, 2)
  assert.equal(bubbles[0]!.key, 'a|b')
  assert.deepEqual([bubbles[0]!.x, bubbles[0]!.y], [105, 402.5])
})

test('a dot a bubble grew over joins it, and no mark is ever drawn over another', () => {
  // b is 30 px from a, so it starts its own group; c and d join a's and pull its middle to within 18 px of b.
  const layout = new ArMarkLayout(measure)
  const { dots, bubbles } = layout.layout([thing('a', 100, 400), thing('b', 130, 400), thing('c', 115, 400), thing('d', 122, 400)], ZONE, 0)
  assert.deepEqual(dots.map((d) => d.key), [])
  assert.equal(bubbles.length, 1)
  assert.equal(bubbles[0]!.key, 'a|b|c|d')
  assert.equal(bubbles[0]!.count, 4)

  // A crowd of 120 dots in a 200 px square, the same every run.
  let seed = 7
  const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
  const crowd = Array.from({ length: 120 }, (_, i) => thing(`t${String(i).padStart(3, '0')}`, 100 + next() * 200, 300 + next() * 200))
  const out = new ArMarkLayout(measure).layout(crowd, ZONE, 0)
  const marks = [...out.dots.map((d) => ({ x: d.x, y: d.y, r: 7 })), ...out.bubbles.map((b) => ({ x: b.x, y: b.y, r: 12 }))]
  for (let i = 0; i < marks.length; i++) {
    for (let j = i + 1; j < marks.length; j++) {
      const a = marks[i]!
      const b = marks[j]!
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r, `marks ${i} and ${j} overlap`)
    }
  }
  assert.equal(out.dots.length + out.bubbles.reduce((sum, b) => sum + b.count, 0), 120, 'every dot is drawn or counted')
})

test('a name goes to the left where the right edge has no room, and above or below where neither side has', () => {
  const layout = new ArMarkLayout(measure)
  const { dots } = layout.layout([thing('bookshelf', 400, 400)], ZONE, 0)
  assert.equal(dots[0]!.name!.side, 'left')
  const narrow: ArZone = { width: 120, height: 915, avoid: [] }
  const side = new ArMarkLayout(measure).layout([thing('bookshelf', 60, 400)], narrow, 0).dots[0]!.name?.side ?? null
  assert.equal(side, null, 'no side fits a pill wider than the screen: it stays a dot')
})

// ── The HUD ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function pageWithHistory() {
  const history = new FakeHistory()
  Object.assign(globalThis, {
    window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} },
  })
  return { doc: new FakeDocument(), history }
}

function state(over: Partial<CameraState> = {}): CameraState {
  return {
    loading: false, walkMs: 72_000, sending: 'sending', coach: verdictLine('needs-rescan'), hint: null,
    context: contextText('Home'), things: 3, verdict: 'needs-rescan', points: 1200, shutter: false, ...over,
  }
}

function mounted() {
  const { doc, history } = pageWithHistory()
  const host = doc.createElement('div')
  doc.body.append(host)
  let sendingTaps = 0
  const hud = mountCamera(asDocument(doc), host as unknown as Element, {
    sending: () => { sendingTaps += 1 },
    things: () => {},
    more: () => {},
    thing: () => {},
    bubble: () => {},
    cancelAdding: () => {},
  })
  const el = fake(hud.element)
  const q = (selector: string): FakeElement => el.querySelector(selector)!
  return { doc, history, hud, el, q, taps: () => sendingTaps }
}

const shown = (element: FakeElement): boolean => !(element as unknown as { hidden: boolean }).hidden

test('the HUD keeps the ids the app knows its buttons by, hidden until the walk starts', () => {
  const { el, hud } = mounted()
  assert.equal(el.id, 'camera-hud')
  assert.ok(el.classList.contains('fp-stage'), 'Night in both themes')
  assert.ok(!shown(el))
  for (const id of ['things-btn', 'stop-scan-btn', 'scan-more-btn', 'capture-btn', 'status-text', 'rtc-stream-btn', 'infer-dialog', 'pose-readout']) {
    assert.ok(el.querySelector(`#${id}`), id)
  }
  hud.show()
  assert.ok(shown(el))
})

test('the HUD\'s words: the timer, Sending, More, Things and Finish', () => {
  const { hud, q } = mounted()
  hud.update(state())
  const timer = q('.fp-cam-timer')
  assert.equal(timer.getAttribute('role'), 'timer')
  assert.ok(timer.classList.contains('fp-sr-only'))
  assert.equal(timer.querySelector('.fp-pill-dot'), null)
  assert.equal(timer.textContent, '1:12')
  assert.equal(timer.getAttribute('aria-label'), 'Recording, 1 minute 12 seconds')
  assert.equal(q('.fp-cam-sending').textContent, CAMERA_COPY.sending)
  assert.match(q('#scan-more-btn').textContent, /More$/)
  assert.equal(q('#things-btn').getAttribute('aria-label'), 'Things, 3')
  assert.equal(q('.fp-cam-count').textContent, '3')
  assert.equal(q('.fp-cam-finish-label').textContent, CAMERA_COPY.finish)
  assert.equal(q('.fp-coach-ctx').textContent, 'New room in Home')
  assert.equal(q('.fp-coach-line').textContent, COACH_COPY.keepGoing)
  assert.equal(q('.fp-cam-panel').getAttribute('aria-label'), CAMERA_COPY.mapButton)
})

test('a tick that changes nothing writes nothing to the photo line', () => {
  const { hud, q } = mounted()
  hud.update(state())
  const arc = q('#room-arc-progress') as unknown as { hidden: boolean }
  let hidden = arc.hidden
  let writes = 0
  Object.defineProperty(arc, 'hidden', { get: () => hidden, set: (next: boolean) => { hidden = next; writes += 1 } })
  for (let tick = 0; tick < 6; tick++) hud.update(state())
  assert.equal(writes, 0)
})

test('while the camera loads: no timer, no Sending pill and the loading line', () => {
  const { hud, el, q } = mounted()
  hud.update(state({ loading: true, walkMs: 0, coach: coachLine(walk({ loading: true })) }))
  assert.ok(el.classList.contains('is-loading'))
  assert.ok(!shown(q('.fp-cam-timer')))
  assert.ok(!shown(q('.fp-cam-sending')))
  assert.equal(q('.fp-coach-line').textContent, COACH_COPY.loading)
  assert.ok(q('.fp-coach-line .fp-spin'), 'the spinner')
  assert.equal(el.getAttribute('data-points'), null, 'no count until the scanner has ticked')
  hud.update(state({ points: 0 }))
  assert.equal(el.getAttribute('data-points'), '0')
})

test('the Sending pill\'s states and its tap', () => {
  const { hud, q, taps } = mounted()
  hud.update(state({ sending: 'not-sending' }))
  assert.equal(q('.fp-cam-sending').textContent, CAMERA_COPY.notSending)
  assert.ok(q('.fp-cam-sending').classList.contains('is-warning'))
  hud.update(state({ sending: 'offline' }))
  assert.equal(q('.fp-cam-sending').textContent, CAMERA_COPY.offline)
  assert.ok(!q('.fp-cam-sending').classList.contains('is-warning'))
  hud.update(state({ sending: 'off' }))
  assert.equal(q('.fp-cam-sending').textContent, CAMERA_COPY.photosOff)
  assert.ok(shown(q('.fp-cam-sending')) && q('.fp-cam-sending').classList.contains('is-warning'))
  hud.update(state({ sending: 'none' }))
  assert.ok(!shown(q('.fp-cam-sending')))
  hud.update(state())
  q('.fp-cam-sending').click()
  assert.equal(taps(), 1)
})

test('a pointer click makes the actual sheet trigger the focus return target even without browser click focus', () => {
  const { doc, hud, q } = mounted()
  hud.show()
  hud.update(state())
  for (const selector of ['.fp-cam-sending', '#scan-more-btn', '#things-btn', '#stop-scan-btn']) {
    const button = q(selector)
    button.click()
    assert.ok(doc.activeElement === button, selector)
  }
})

test('a blocking line is announced at once, without the context label, and pauses the map', () => {
  const { hud, q } = mounted()
  hud.update(state({ coach: coachLine(walk({ lighting: 'too-dark' })) }))
  const coach = q('.fp-coach')
  assert.equal(coach.getAttribute('role'), 'alert')
  assert.equal(coach.getAttribute('aria-live'), 'assertive')
  assert.ok(coach.classList.contains('is-block'))
  assert.ok(!shown(q('.fp-coach-ctx')))
  assert.equal(q('.fp-cam-panel').getAttribute('aria-label'), CAMERA_COPY.mapButtonPaused)
  hud.update(state())
  assert.equal(coach.getAttribute('role'), null)
  assert.equal(coach.getAttribute('aria-live'), 'polite')
  assert.ok(shown(q('.fp-coach-ctx')))
  assert.equal(q('.fp-cam-panel').getAttribute('aria-label'), CAMERA_COPY.mapButton)
})

test('a pending room sweep keeps Finish available without a ready check, and gives the headset the same instruction', () => {
  const { hud, q } = mounted()
  const coach = coachLine(walk({ verdict: 'ready', sweep: 'ceiling' }))
  hud.update(state({ verdict: 'ready', coach, sweep: 'ceiling' }))
  assert.ok(!q('#stop-scan-btn').classList.contains('is-ready'))
  assert.equal(q('#room-sweep-hint').textContent, coach.text)
  hud.update(state({ verdict: 'ready', coach: verdictLine('ready'), sweep: null }))
  assert.ok(q('#stop-scan-btn').classList.contains('is-ready'))
  assert.ok(q('.fp-coach-line').id !== 'room-sweep-hint')
})

test('at Ready Finish fills and shows its check', () => {
  const { hud, el, q } = mounted()
  hud.update(state({ verdict: 'ready', coach: verdictLine('ready') }))
  assert.equal(el.dataset['verdict'], 'ready')
  assert.ok(q('#stop-scan-btn').classList.contains('is-ready'))
  assert.ok(q('.fp-cam-finish-icon').children.length > 0)
  assert.ok(q('.fp-coach').classList.contains('is-ready'))
  hud.update(state({ verdict: 'needs-review', coach: verdictLine('needs-review') }))
  assert.ok(!q('#stop-scan-btn').classList.contains('is-ready'))
  assert.equal(q('.fp-cam-finish-icon').children.length, 0)
})

test('the shutter shows only when Auto photos is off, and never while the camera loads', () => {
  const { hud, q } = mounted()
  hud.update(state())
  assert.ok(!shown(q('#capture-btn')))
  hud.update(state({ shutter: true }))
  assert.ok(shown(q('#capture-btn')))
  hud.update(state({ shutter: true, loading: true }))
  assert.ok(!shown(q('#capture-btn')))
})

test('the shutter and the photos follow one reading of Auto photos, taken as the walk starts', () => {
  // Developer tools turns the switch over on Home with no reload. A value read as the page loaded left a walk with no
  // shutter and no photos, or with both.
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const body = main.slice(main.indexOf('async function main() {'), main.indexOf('\n// ─── Helpers'))
  const started = body.indexOf('\n  await startArPressed\n')
  assert.notEqual(started, -1, 'main() waits for the walk to be started')
  const reads = [...body.matchAll(/autoCaptureWanted\(\)/g)].map((match) => match.index)
  const read = body.indexOf('\n  photosByThemselves = autoCaptureWanted()\n')
  assert.ok(read > started, 'read again once the walk is started')
  assert.deepEqual(reads.filter((at) => at > started), [read + '\n  photosByThemselves = '.length], 'the walk reads the switch in one place')
  assert.match(body, /if \(!readOnlyScanner && photosByThemselves\) autoCapture\.enable\(\)/)
  assert.match(body, /shutter: !photosByThemselves && !trackingOnly && !timeoutAtLastFrame,/)
})

test('the re-anchor hint sits under the sentence while it is held', () => {
  const { hud, q } = mounted()
  hud.update(state({ hint: 'Tap the floor where you started.' }))
  assert.ok(shown(q('.fp-coach-hint')))
  assert.equal(q('.fp-coach-hint').textContent, 'Tap the floor where you started.')
  hud.update(state())
  assert.ok(!shown(q('.fp-coach-hint')))
})

test('the footprint panel draws the walk; a tap opens the Floor map sheet with its legend', () => {
  const { doc, history, hud, el } = mounted()
  hud.show()
  hud.drawFootprint(canonicalRoom('living', 0.5), {}, 0)
  assert.equal(el.querySelectorAll('.fp-cam-panel svg').length, 1)
  fake(hud.panel).click()
  const sheet = doc.querySelector('.fp-cam-map')!
  assert.ok(sheet, 'the map sheet')
  assert.equal(sheet.querySelector('.fp-sheet-title')!.textContent, CAMERA_COPY.mapTitle)
  assert.equal(sheet.querySelectorAll('svg').length >= 1, true, 'the map draws at once')
  assert.match(sheet.textContent, new RegExp(MAP_NOTE))
  hud.hide()
  history.flush()
  assert.ok(sheet.classList.contains('is-closing'), 'hiding the camera closes the map')
})

test('headset coaching respects preview limits, tracking loss and the original phone instructions', () => {
  assert.equal(said({ sinceFirstPoseMs: null }), 'Move the camera slowly from side to side.')
  assert.equal(said({ headset: true, sinceFirstPoseMs: null }), 'Look slowly from side to side.')
  assert.match(said({ headset: true, lostSustained: true }), /Headset tracking lost/)
  assert.match(said({ headset: true, sweep: 'floor' }), /floor/)
  assert.match(said({ headset: true, sweep: 'ceiling' }), /ceiling/)

  const coach = new Coach()
  coach.update(signals({ headset: true, walkMs: 0 }), 0)
  const preview = signals({ headset: true, trackingOnly: true, verdict: 'ready', lighting: 'too-dark' })
  assert.equal(coach.update(preview, 100).text, 'Preview only. Camera images unavailable.')
  assert.equal(coach.update({ ...preview, lostSustained: true }, 200).id, 'lost-place')
  assert.equal(coach.update(preview, 10_000).id, 'headset-preview')
})

test('a headset camera timeout immediately replaces movement and photo prompts without masking tracking loss', () => {
  const coach = new Coach()
  coach.update(signals({ walkMs: 0 }), 0)
  const stalled = signals({ cameraTimedOut: true, verdict: 'ready', lighting: 'too-dark' })
  assert.match(coach.update(stalled, 100).text, /Finish/)
  assert.equal(coach.update({ ...stalled, lostSustained: true }, 200).id, 'lost-place')
  assert.equal(coach.update(stalled, 400).id, 'camera-timeout')
})

test('the phone and in-headset prompts distinguish missing image angles from measured planes', () => {
  const { doc, hud, q } = mounted()
  const photos = { count: { down: 2, up: 2, level: 0 }, next: 'level' as const }
  const room = { verdict: 'ready' as const, photos }
  assert.match(said(room), /phone level/)
  assert.equal(said({ ...room, lostSustained: true }), COACH_COPY.lostPlace)
  assert.equal(said({ ...room, lighting: 'too-dark' }), COACH_COPY.tooDark)
  assert.equal(said({ ...room, trackingUsable: false }), COACH_COPY.nearly)
  const coach = coachLine(walk({ ...room, headset: true }))
  assert.match(coach.text, /Look straight/)
  const coverage = { summary: 'Your path so far', next: '', photos: '4 photos sent for 3D.' }
  hud.update(state({ ...room, coach, coverage }))
  assert.equal(q('#room-sweep-hint').textContent, coach.text)
  assert.ok(!q('#stop-scan-btn').classList.contains('is-ready'))
  fake(hud.panel).click()
  assert.equal(q('#room-plane-counts').textContent, coverage.summary)
  assert.equal(doc.querySelector('.fp-cam-map .fp-room-planes')!.textContent, coverage.summary)
  assert.match(doc.querySelector('.fp-room-angles')!.textContent!, /Level 0\/8/)
})

test('List ignores drags, cancelled touches, a second finger, and a changed walk', () => {
  const { doc, hud, q } = mounted()
  const tag = { key: 'bag-1', kind: 'bag', unplaced: false, unsure: true, observedIndex: 1 }
  const sample = { scope: 'park', tracking: true, tags: [tag], gap: null, captureIndex: 1, seen: 1 }
  const opened: string[][] = []
  const guide = mountRescanGuide(hud.element, () => sample, () => {}, keys => opened.push(keys))
  guide.start('bag')
  const step = q('.fp-guide-step')
  asDocument(doc).elementFromPoint = () => step as unknown as HTMLElement
  const finger = { identifier: 1, clientX: 20, clientY: 20 }
  const down = () => step.dispatchEvent(new FakeEvent('touchstart', { touches: [finger] }))
  const up = () => step.dispatchEvent(new FakeEvent('touchend', { cancelable: true, touches: [], changedTouches: [finger] }))
  down()
  step.dispatchEvent(new FakeEvent('touchmove', { touches: [{ ...finger, clientX: 80 }] }))
  up()
  down()
  step.dispatchEvent(new FakeEvent('touchcancel'))
  up()
  down()
  doc.fire('touchstart', { touches: [finger, { ...finger, identifier: 2 }] })
  doc.fire('touchend', { touches: [finger] })
  up()
  down()
  sample.scope = 'next walk'
  up()
  assert.deepEqual(opened, [])
  guide.start('bag')
  down()
  assert.equal(up(), false) // preventDefault consumes the compatibility click
  assert.deepEqual(opened, [['bag-1']])
})

test('immersive Find uses the current card and never asks a camera-less wearer for photos', () => {
  const { hud } = mounted()
  hud.show()
  hud.update(state())
  const tag = { key: 'desk-1', kind: 'desk', unplaced: true, unsure: false, observedIndex: 1 }
  const sample = { scope: 'room', tracking: true, tags: [tag], gap: null, captureIndex: 1, seen: 1 }
  const guide = mountRescanGuide(hud.element, () => sample, () => {}, () => {})
  const panel = () => readWalk(hud.element, 'walk', [], 0, { highlightedCount: () => 0 }, 'no-images')
  guide.start('desk')
  assert.equal(panel().context, 'Find · desk')
  assert.match(panel().coach, /Depth unknown/)
  assert.doesNotMatch(panel().coach, /side view|ring|list|gold/i)
  guide.update({ ...sample, tracking: false })
  assert.equal(panel().coach, 'Guide paused')
  guide.update(sample)
  assert.equal(panel().context, 'Find · desk')
  guide.update({ ...sample, scope: 'later' })
  assert.equal(panel().guide, 'available')
  assert.doesNotMatch(panel().context, /desk/)
})

test('tracking that starts over under a rescan says so on its card, and how to pick the target again (#969)', () => {
  const { hud, q } = mounted()
  hud.show()
  hud.update(state())
  const cabinet = { key: 'cabinet-1', kind: 'cabinet', unsure: false, observedIndex: 1 }
  const wall = { key: 'wall-1', planeId: 'wall-1', label: 'wall', epoch: 0, run: 'kitchen', point: { x: 1, y: 1, z: -4 }, since: 1, need: 'frame' as const }
  let sample: GuideSample = {
    scope: 'kitchen/0', walkKey: 'kitchen', tracking: true, poseAgeMs: 2, tags: [cabinet], visibleFocus: new Set([cabinet.key]),
    gap: null, captureIndex: 1, seen: 1, requested: 1,
    patches: { choose: () => undefined, aim: () => wall, check: () => ({ title: 'Hold still', detail: 'wall needs a photo' }) },
  }
  let rings: string[] = []
  const guide = mountRescanGuide(hud.element, () => sample, keys => { rings = keys }, () => {})
  const card = q('.fp-guide')
  const words = () => [q('.fp-guide-title').textContent, q('.fp-guide-detail').textContent]
  const later = (over: Partial<GuideSample>) => { sample = { ...sample, ...over }; guide.update(); guide.update() }
  const rescanTag = () => {
    assert.equal(guide.talk({ action: 'pin', point: 'selection' }, { selectedKey: cabinet.key }).applyGuide?.(), true)
    assert.equal(words()[0], 'Try another angle on the cabinet.')
    assert.deepEqual(rings, [cabinet.key])
  }
  rescanTag()
  // Lost for a moment, then found in the same view: the card waits.
  later({ tracking: false })
  assert.equal(words()[1], 'Wait for tracking to return.')
  later({ tracking: true })
  assert.equal(words()[0], 'Try another angle on the cabinet.')
  // Back from the phone's Home screen, or a new map after the camera was covered.
  later({ scope: 'kitchen/1' })
  assert.ok(shown(card), 'the card stays')
  assert.deepEqual(words(), ['Rescan stopped', 'Tracking started over. Open Things to rescan it.'])
  assert.deepEqual(rings, [], 'nothing of the old view is ringed')
  assert.ok(!guide.guiding() && !shown(q('.fp-guide-step')))
  assert.equal(readWalk(hud.element, 'walk', [], 0).coach, 'Rescan stopped')
  rescanTag()
  later({ scope: 'kitchen/2' })
  q('.fp-guide-stop').click()
  assert.ok(!shown(card), 'dismissed')
  // A wall is not in Things.
  assert.equal(guide.talk({ action: 'pin', name: 'wall' }, {}).applyGuide?.(), true)
  later({ scope: 'kitchen/3' })
  assert.deepEqual(words(), ['Rescan stopped', 'Tracking started over. Point at the wall and ask again.'])
  // Done is done, and another walk has nothing to do with it.
  rescanTag()
  later({ tags: [{ ...cabinet, observedIndex: 2 }] })
  assert.equal(words()[0], 'Cabinet seen again')
  later({ scope: 'kitchen/4' })
  assert.ok(!shown(card))
  rescanTag()
  later({ scope: 'office/0', walkKey: 'office' })
  assert.ok(!shown(card))
})

test('a rescan card that a tracking reset closes leaves a line for the toast, once (#969)', () => {
  const { hud, q } = mounted()
  hud.show()
  hud.update(state())
  const tag = { key: 'desk-1', kind: 'desk', unplaced: false, unsure: true, observedIndex: 1 }
  let sample = { scope: 'room', walkKey: 'flat', tracking: true, tags: [tag], gap: null, captureIndex: 1, seen: 1 }
  const said: string[] = []
  const guide = mountRescanGuide(hud.element, () => sample, () => {}, () => {}, undefined, text => said.push(text))
  guide.start('desk')
  assert.equal(shown(q('.fp-guide')), true)
  sample = { ...sample, scope: 'room after a reset' }
  guide.update()
  assert.equal(shown(q('.fp-guide')), false)
  assert.deepEqual(said, ['Tracking started over, so the search for the desk stopped. Start it again when you’re ready.'])
  guide.update()
  assert.equal(said.length, 1)
  // Closed by the person, or by a new walk, it says nothing.
  guide.start('desk')
  q('.fp-guide-stop').click()
  guide.start('desk')
  sample = { ...sample, scope: 'another walk', walkKey: 'office' }
  guide.update()
  assert.equal(said.length, 1)
})

test('the immersive panel reads upload status from the grouped controls and ignores hidden and live badges', () => {
  const { hud, q } = mounted()
  const status = () => readWalk(hud.element, 'walk', [], 0).sending
  q('#rtc-stream-btn').classList.add('is-visible')
  hud.setPhotosPaused(true)
  for (const [sending, text] of [['sending', CAMERA_COPY.sending], ['offline', CAMERA_COPY.offline],
    ['not-sending', CAMERA_COPY.notSending], ['none', '']] as const) {
    hud.update(state({ sending }))
    assert.equal(status(), text)
  }
})

test('a waiting alignment stays visible through unrelated capture errors and clears on confirmation', () => {
  const { hud, q } = mounted()
  hud.show()
  const label = q('.fp-coach-ctx')
  const frameNotice = 'Alignment not synced yet'
  hud.update(state({ frameNotice }))
  assert.equal(label.textContent, frameNotice)
  assert.ok(label.classList.contains('is-unsynced'))
  // An inference error or a camera tip may replace a toast, never the pending state.
  q('#status-text').textContent = 'You are offline'
  hud.update(state({ frameNotice, sending: 'offline' }))
  assert.equal(label.textContent, frameNotice)
  hud.update(state({ frameNotice, coach: coachLine(walk({ lostSustained: true })) }))
  assert.ok(!shown(label))
  hud.update(state({ frameNotice }))
  assert.ok(shown(label))
  assert.equal(label.textContent, frameNotice)
  hud.update(state())
  assert.equal(label.textContent, contextText('Home'))
  assert.ok(!label.classList.contains('is-unsynced'))
  hud.hide()
})

test('the alignment message yields to tracking recovery and clears between walks', () => {
  const { hud, q } = mounted()
  hud.show()
  hud.update(state())
  hud.linedUp('Lined up with Home')
  const coach = q('.fp-coach')
  assert.ok(coach.classList.contains('is-confirming'))
  hud.update(state({ coach: coachLine(walk({ lostSustained: true })) }))
  assert.ok(!coach.classList.contains('is-confirming'))
  assert.ok(!shown(q('.fp-cam-lined')))
  hud.update(state())
  assert.ok(coach.classList.contains('is-confirming'))
  hud.hide()
  hud.show()
  assert.ok(!coach.classList.contains('is-confirming'))
  assert.equal(q('.fp-cam-lined').textContent, '')
  hud.hide()
})

test('the radar keeps measured counts through coaching hints and discards stale numbers when tracking fails', () => {
  const { hud, q } = mounted()
  hud.show()
  const coverage = {
    summary: 'Planes · Floor 1 · Walls 12 · Ceiling 0', counts: { floors: 1, walls: 12, ceilings: 0 },
    photos: '6 photos sent for 3D.', next: 'Missing ceiling.',
  }
  hud.update(state({ coverage, hint: 'Tap the floor where you started.' }))
  const counts = q('.fp-cam-panel #room-plane-counts')
  assert.ok(shown(counts))
  assert.equal(counts.textContent, coverage.summary)
  assert.equal(counts.querySelectorAll('.fp-radar-metric').length, 3)
  assert.equal(hud.panel.getAttribute('aria-describedby'), 'room-plane-counts')
  hud.update(state({ coverage: { summary: 'Waiting for tracking', next: '', photos: coverage.photos } }))
  assert.equal(counts.textContent, 'Waiting for tracking')
  assert.equal(counts.querySelectorAll('.fp-radar-metric').length, 0)
  hud.update(state())
  assert.ok(!shown(counts))
  assert.equal(hud.panel.getAttribute('aria-describedby'), null)
  hud.hide()
})

test('the headset card is told how far the room is while photos count, and nothing on an object walk', () => {
  const { hud } = mounted()
  hud.show()
  const views = () => readWalk(hud.element, 'walk', [], 0).views
  hud.update(state({ photos: { next: 'level', count: { down: 2, level: 3, up: 1 } } }))
  assert.deepEqual(views(), { done: 6, total: 12 })
  hud.update(state({ photos: { next: 'arc', object: true, count: { down: 0, level: 0, up: 0 } } }))
  assert.equal(views(), undefined)
  hud.update(state({ photos: null }))
  assert.equal(views(), undefined)
  hud.hide()
})

test('the first real photo cancels a stale completion prompt, and finishing angles suggests a second vantage point', () => {
  const coach = new Coach()
  const ready = { verdict: 'ready' as const }
  coach.update(signals(ready), 0)
  assert.equal(coach.update(signals(ready), 10_000).id, 'complete')
  const photos = { count: { up: 0, down: 0, level: 1 }, next: 'down' as const }
  assert.equal(coach.update(signals({ ...ready, photos }), 10_010).id, 'sweep-photo-down')
  const done = signals({ ...ready, photos: { count: { up: 2, down: 2, level: 8 }, next: null } })
  assert.match(coach.update(done, 10_010 + COACH_HOLD_MS).text, /both sides/)
  assert.equal(coach.update(done, 10_010 + COACH_HOLD_MS * 2).id, 'complete')
})

test('object walks show arc progress without assuming room planes, and hide it during a tracking hold', () => {
  const { hud, q } = mounted()
  const photos = { count: { down: 0, level: 1, up: 0 }, next: 'arc' as const, object: true,
    arc: { views: 5, complete: false, retry: false } }
  const coach = coachLine(walk({ photos }))
  assert.match(coach.text, /centered/)
  hud.update(state({ coach, photos }))
  assert.match(q('#room-arc-progress').textContent, /5\/8/)
  assert.equal(shown(q('#room-arc-progress')), true)
  hud.update(state({ coach: coachLine(walk({ photos, lostSustained: true })), photos }))
  assert.equal(shown(q('#room-arc-progress')), false)
})

test('an object walk is coached around its object with no photos being sent, never along walls or over the floor (#968)', () => {
  const around = 'If clear, move slowly around one object. Keep it centered.'
  const object = { object: true, photos: null, sweep: null }
  assert.equal(said({ ...object, sinceFirstPoseMs: 1_000 }), around, 'the first line after the first pose')
  assert.equal(said(object), around)
  assert.equal(said({ ...object, headset: true }), around)
  for (const directionTrusted of [true, false]) {
    assert.equal(said({ ...object, verdict: 'needs-review', gap: 'left', directionTrusted }), COACH_COPY.nearly, 'no gap in a floor')
  }
  assert.equal(said({ ...object, verdict: 'ready' }), COACH_COPY.complete)
  // What any walk is told first still comes first.
  assert.equal(said({ ...object, sinceFirstPoseMs: null }), COACH_COPY.sideToSide)
  assert.equal(said({ ...object, lostSustained: true }), COACH_COPY.lostPlace)
  assert.equal(said({ ...object, driftRisk: 'high' }), COACH_COPY.slowDown)
  assert.equal(said({ ...object, slipped: true }), COACH_COPY.slipped)
  // Its photos start, and stop, being sent: the line stays, and the guide only adds what they show.
  const coach = new Coach()
  coach.update(signals({ ...object, walkMs: 0 }), 0)
  assert.equal(coach.update(signals(object), 10_000).text, around)
  const photos = { count: { down: 0, level: 1, up: 0 }, next: 'arc' as const, object: true,
    arc: { views: 5, complete: false, retry: false, correction: 'slower' as const } }
  assert.match(coach.update(signals({ ...object, photos }), 10_750).text, /Slow down/)
  assert.equal(coach.update(signals(object), 11_500).text, around)
  // The page is what says which walk it is.
  assert.match(readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8'), /coach\.update\(\{\n\s+object: walkKind === 'object',/)
})

test('room prompts reach the phone and immersive HUDs but never override lost tracking', () => {
  const { hud } = mounted()
  for (const headset of [false, true]) {
    for (const next of ['landmark', 'side', 'steady'] as const) {
      const photos = { count: { down: 1, level: 1, up: 1 }, next }
      const coach = coachLine(walk({ photos, headset }))
      hud.update(state({ coach, photos }))
      assert.match(readWalk(hud.element, 'walk', [], 0).coach, /corner/)
      assert.equal(coachLine(walk({ photos, headset, lostSustained: true })).id, 'lost-place')
    }
  }
})

test('a clustered object walk asks for another angle in the phone and immersive HUDs', () => {
  const { hud, q } = mounted()
  const photos = { count: { down: 0, level: 1, up: 0 }, next: 'arc' as const, object: true,
    arc: { views: 7, complete: false, retry: false, resample: true } }
  const coach = coachLine(walk({ photos, headset: true }))
  hud.update(state({ coach, photos }))
  assert.match(readWalk(hud.element, 'walk', [], 0).coach, /smaller steps/)
  assert.equal(q('#room-arc-progress').textContent, 'Object arc · More angles')
  const cropped = { ...photos, arc: { ...photos.arc, correction: 'center' as const } }
  hud.update(state({ coach: coachLine(walk({ photos: cropped })), photos: cropped }))
  assert.match(readWalk(hud.element, 'walk', [], 0).coach, /same spot centered/)
  assert.equal(q('#room-arc-progress').textContent, 'Object arc · Recenter')
  const complete = { ...photos, next: null, arc: { views: 8, complete: true, retry: false } }
  hud.update(state({ coach: coachLine(walk({ photos: complete })), photos: complete }))
  assert.equal(q('#room-arc-progress').textContent, 'Object arc · 8/8 views')
  hud.update(state({ coach: coachLine(walk({ photos, lighting: 'too-dark' })), photos }))
  assert.equal(shown(q('#room-arc-progress')), false)
})

test('a short camera image has a usable mark zone, clipped to both the image and the real controls', () => {
  const zone: ArZone = {
    width: 900, height: 320,
    image: { left: 200, top: 0, right: 700, bottom: 320 },
    avoid: [{ left: 250, top: 280, right: 350, bottom: 320 }],
  }
  const { dots } = new ArMarkLayout(measure).layout([
    thing('right-bar', 720, 180), thing('left-bar', 120, 180), thing('button', 300, 302),
    thing('side', 675, 42), thing('middle', 450, 170),
  ], zone, 0)
  assert.deepEqual(dots.map((d) => d.key), ['middle', 'side'])
  assert.equal(dots[1]!.name?.side, 'left', 'the pill cannot spill into a side rail')
})

test('small projection jitter does not toggle a count bubble or flip a label from side to side', () => {
  const layout = new ArMarkLayout(measure)
  const draw = (delta: number, now: number) => layout.layout([
    thing('x', 100, 300), thing('y', 100 + delta, 300), thing('desk', 310 - delta, 500),
  ], ZONE, now)
  assert.equal(draw(23, 0).bubbles.length, 1)
  assert.equal(draw(25, 16).bubbles.length, 1)
  assert.equal(draw(30, 32).bubbles.length, 0)
  assert.equal(draw(25, 48).bubbles.length, 0, 'a new cluster still requires less than 24 px')
  const side = (x: number, now: number) => layout.layout([thing('lamp', x, 400)], ZONE, now).dots[0]!.name?.side
  assert.equal(side(300, 64), 'left')
  assert.equal(side(250, 80), 'left', 'keep the side while both fit')
  assert.equal(side(80, 96), 'right', 'switch when the old side no longer fits')
})

test('a new measured surface immediately replaces Ready in the shared coach and on Finish', () => {
  const coach = new Coach()
  const ready = { verdict: 'ready' as const }
  coach.update(signals(ready), 0)
  assert.equal(coach.update(signals(ready), 10_000).id, 'complete')
  const photos = { next: 'surface' as const, count: { up: 2, down: 2, level: 8 },
    framingHint: 'Aim up at the ceiling. Overlap the edge.' }
  const cue = coach.update(signals({ ...ready, photos }), 10_010)
  assert.equal(cue.text, photos.framingHint)
  const { hud, q } = mounted()
  hud.update(state({ ...ready, coach: cue, photos }))
  assert.equal(q('#room-sweep-hint').textContent, photos.framingHint)
  assert.ok(!q('#stop-scan-btn').classList.contains('is-ready'))
  assert.equal(said({ ...ready, photos, lostSustained: true }), COACH_COPY.lostPlace)
})

test("a photo's result says tap to dismiss in its header and any tap on it closes it; a server action's keeps taps in its body", () => {
  const { doc, q } = mounted()
  const result = q('#infer-dialog')
  const hint = q('#infer-dialog-hint')
  assert.equal(hint.textContent, 'tap to dismiss')
  assert.equal(hint.parentNode, q('#infer-dialog-header'), 'in the header, not at the end of the scrolling list')
  assert.ok(!shown(hint), 'hidden until a photo shows its result')
  const body = q('#infer-dialog-body')
  const row = doc.createElement('div')
  body.append(row)
  const closes = (target: FakeElement) => resultTapCloses(result as unknown as Element, target as unknown as EventTarget)

  // A server action's result: a tap in the body is for reading it.
  assert.equal(closes(row), false)
  assert.equal(closes(q('#infer-dialog-title')), true)
  // A photo's result: the hint shows and a tap anywhere on the card closes it, its rows included.
  ;(hint as unknown as { hidden: boolean }).hidden = false
  assert.equal(closes(row), true)
  assert.equal(closes(body), true)
  assert.equal(closes(q('#infer-dialog-title')), true)
})

test('the photo result shows its hint and a server action hides it; neither writes it into the scrolling list', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const fn = (name: string) => main.slice(main.indexOf(`function ${name}(`), main.indexOf('\n}\n', main.indexOf(`function ${name}(`)))
  assert.match(fn('showInferDialog'), /const hint = document\.getElementById\('infer-dialog-hint'\)\s*if \(hint\) hint\.hidden = false/)
  assert.doesNotMatch(fn('showInferDialog'), /'scan-signal-hint'|appendChild\(hint\)/)
  assert.match(fn('showProcessingResult'), /const hint = document\.getElementById\('infer-dialog-hint'\)\s*if \(hint\) hint\.hidden = true/)
  assert.match(fn('mountCameraHud'), /dialog\?\.addEventListener\('click', event => \{\s*if \(resultTapCloses\(dialog, event\.target\)\) hideInferDialog\(\)/)
})

test('only stable measured surfaces pulse once per type and frame, even after a count flickers', () => {
  const { hud, doc, q } = mounted()
  const pulses: number[] = []
  Object.assign(doc.defaultView!, { navigator: { vibrate: (duration: number) => pulses.push(duration) } })
  hud.show()
  const update = (floors: number, ceilings: number, epoch: number | undefined, walkMs: number) => {
    hud.update(state({
      recordingEpoch: epoch, walkMs, coverage: {
        counts: { floors, walls: 0, ceilings }, summary: floors + '/' + ceilings, next: 'Look up', photos: '',
      },
    }))
  }
  update(1, 0, undefined, 0)
  update(1, 0, 1, 750)
  assert.deepEqual(pulses, [])
  update(1, 0, 1, 1500)
  assert.equal(q('.fp-radar-metric').getAttribute('data-observed'), 'true')
  update(0, 0, 1, 2250)
  update(1, 0, 1, 3000)
  update(1, 0, 1, 3750)
  assert.deepEqual(pulses, [14])
  hud.setPhotosPaused(true)
  update(1, 1, 1, 4500)
  update(1, 1, 1, 5250)
  assert.deepEqual(pulses, [14])
  hud.setPhotosPaused(false)
  update(1, 1, 1, 6000)
  update(1, 1, 1, 6750)
  update(1, 1, 2, 7500)
  update(1, 1, 2, 8250)
  assert.deepEqual(pulses, [14, 14, 14])
})
