import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ReturnPass } from '../../../src/capture/return-pass.ts'
import { RoomPhotoViews, type AcceptedView } from '../../../src/capture/room-photo-views.ts'
import { coverageDepth } from '../../../src/capture/coverage-depth.ts'
import { Coach, coachLine, type CoachSignals } from '../../../src/capture/coach.ts'
import { roomCoverage } from '../../../src/capture/room-coverage.ts'
import { planeOutline } from '../../../src/ar/scene-geometry.ts'
import type { ScenePlane } from '../../../src/world/types.ts'
import type { ScaleMode } from '../../../src/world/scale-mode.ts'

const pose = (x = 0, yaw = 0, z = 0) => ({
  position: { x, y: 0, z },
  rotation: { x: 0, y: -Math.sin((yaw * Math.PI) / 360), z: 0, w: Math.cos((yaw * Math.PI) / 360) },
})

function circuit(mode: ScaleMode) {
  const pass = new ReturnPass()
  let ms = 0
  const show = (x: number, yaw: number, run = 'run', epoch = 0, gap = 750) =>
    pass.observe(run, epoch, mode, pose(x, yaw), (ms += gap), true)
  function linger(x: number, yaw: number) {
    show(x, yaw)
    return show(x, yaw)
  }
  linger(0, 0)
  linger(0.7, 45)
  linger(1.3, 90)
  return { show, away: linger(1.7, 135) }
}

test('a continuous metric room loop asks for the first angle, then retires after a sustained return', () => {
  for (const mode of ['webxr-metric', 'native-metric'] as const) {
    const { show, away } = circuit(mode)
    assert.match(away!, /If clear, revisit/)
    assert.match(show(1, 90)!, /starting spot/)
    assert.match(show(0.4, 60)!, /left/)
    assert.match(show(0.2, -50)!, /right/)
    assert.match(show(0.2, 0)!, /Pause/)
    assert.match(show(0.2, 0)!, /Pause/)
    assert.doesNotMatch(show(0.2, 0) ?? '', /Pause to overlap/)
    assert.doesNotMatch(show(1, 90) ?? '', /starting spot/)
  }
})

test('a new room, clock gap, discontinuity, invalid pose or uncalibrated units cannot request a return', () => {
  for (const args of [
    [1, 90, 'other'],
    [1, 90, 'run', 1],
    [1, 90, 'run', 0, 5000],
    [1, 90, 'run', 0, 0],
    [-1, 90],
    [NaN, 90],
  ] as const) {
    assert.equal(circuit('webxr-metric').show(...args), undefined)
  }
  assert.equal(circuit('responsive-unconfigured').away, undefined)
  assert.equal(circuit('absolute-ready').away, undefined)
})

test('held direction hints work with photos disabled, while a pan never asks for a return', () => {
  const pass = new ReturnPass()
  const tick = (t: number, yaw: number, turns = true) =>
    pass.observe('run', 0, 'native-metric', pose(0, yaw), t, turns)
  for (const [time, yaw] of [
    [0, 0],
    [750, 0],
    [1500, 45],
  ])
    assert.equal(tick(time, yaw), undefined)
  assert.match(tick(2250, 45)!, /Turn right slowly/)
  assert.equal(tick(3000, 45, false), undefined)
  assert.match(tick(3750, 0)!, /Turn left slowly/)
  assert.equal(pass.observe('run', 0, 'native-metric', null, 4500, true), undefined)
  assert.equal(tick(5250, 0), undefined)
  assert.equal(tick(6000, 0), undefined)
})

const intrinsics = { width: 640, height: 480, fx: 480, fy: 480, cx: 320, cy: 240, fovYDeg: 53 }
function wall(z = -3, label = 'wall'): ScenePlane {
  const p = pose(0, 0, z)
  p.rotation = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }
  const polygon: [number, number][] = [
    [-2, -1],
    [2, -1],
    [2, 1],
    [-2, 1],
  ]
  return {
    id: label,
    semanticLabel: label,
    rawSemanticLabel: label,
    epoch: 0,
    pose: p,
    orientation: 'vertical',
    source: 'webxr',
    polygon,
    areaM2: 8,
    outline: planeOutline(p, polygon),
  }
}
const room = [wall()]
const view = (x: number, requested: number, props: Partial<AcceptedView> = {}): AcceptedView => ({
  requested,
  pose: pose(x),
  intrinsics,
  epoch: 0,
  scaleMode: 'webxr-metric',
  arRunId: 'run',
  ...props,
})
const live = () => {
  const photos = new RoomPhotoViews()
  photos.accept(view(0, 1), 0, 'run', 10)
  return photos
}

test('a side step first asks for a pause, then waits for a second acknowledged photo to retire the suggestion', () => {
  const photos = live()
  const cue = (x: number) => photos.secondAngle(room, 0, 'run', pose(x), 1000)
  assert.match(cue(0)!, /step sideways.*wall/)
  assert.match(cue(0.4)!, /Pause here/)
  assert.match(photos.secondAngle(room, 0, 'run', pose(0, 20), 1000)!, /left/)
  assert.equal(photos.secondAngle(room, 0, 'run', pose(0, 120), 1000), undefined)
  photos.accept(view(0.1, 2), 0, 'run', 500)
  assert.match(cue(0.39)!, /Pause here/)
  photos.accept(view(0.39, 3), 0, 'run', 750)
  assert.equal(cue(0.39), undefined)
  assert.equal(photos.receipts(0, 'run', 1000).acceptedPhotos, 3)
})

test('a centered return does not forget an existing left and right view', () => {
  const photos = live()
  for (const [i, x] of [-0.25, 0.25, 0].entries()) photos.accept(view(x, i + 2), 0, 'run', i + 50)
  assert.equal(photos.secondAngle(room, 0, 'run', pose(), 100), undefined)
})

test('invalid, stale, blurred, differently scoped, unordered or foreground-blocked photos cannot prompt a second angle', () => {
  for (const props of [
    { motionBlurPx: 16 },
    { scaleMode: 'absolute-ready' as const },
    { requested: undefined },
    { intrinsics: { ...intrinsics, fx: NaN } },
    ...[0, 1].map((m) => ({
      coverageDepth: coverageDepth(
        {
          registration: 'color-frame',
          intrinsics,
          width: 64,
          height: 48,
          meters: new Float32Array(64 * 48).fill(m),
        },
        intrinsics,
      ),
    })),
  ]) {
    const photos = live()
    photos.accept(view(0, 2, props), 0, 'run', 30)
    assert.equal(photos.secondAngle(room, 0, 'run', pose(), 1000), undefined)
  }
  const photos = live()
  for (const set of [
    [],
    [wall(-3, 'door'), wall()],
    [wall(), wall(-3, 'window')],
    [wall(-1, 'unknown'), wall()],
    [{ ...wall(), epoch: 1 }],
  ])
    assert.equal(photos.secondAngle(set, 0, 'run', pose(), 100), undefined)
  assert.equal(photos.secondAngle(room, 1, 'run', pose(), 100), undefined)
  assert.equal(photos.secondAngle(room, 0, 'next', pose(), 100), undefined)
  assert.equal(photos.secondAngle(room, 0, 'run', pose(), 8000), undefined)
  photos.accept(view(0, 3), 0, 'run', 20)
  photos.accept(view(0, 2), 0, 'run', 30)
  assert.equal(photos.secondAngle(room, 0, 'run', pose(), 50), undefined)
  photos.reset()
  assert.equal(photos.secondAngle(room, 0, 'run', pose(), 60), undefined)
})

function signals(revisit?: string): CoachSignals {
  return {
    loading: false,
    walkMs: 14000,
    lighting: 'ok',
    lostSustained: false,
    driftRisk: 'low',
    reflective: false,
    notReaching: false,
    serverName: '',
    gap: null,
    directionTrusted: true,
    trackingUsable: true,
    verdict: 'needs-review',
    posed: true,
    frameShifts: 0,
    unreadAtCap: false,
    revisit,
  }
}

test('advice expires immediately on loss and yields to capture warnings, deliberate sweeps and unavailable images', () => {
  const coach = new Coach()
  const hint = live().secondAngle(room, 0, 'run', pose(), 1200)!
  const input = { ...signals(hint), slipped: false, sinceFirstPoseMs: 8500, catchingUp: false }
  assert.equal(coachLine(input).text, hint)
  for (const flag of [
    'trackingOnly',
    'cameraTimedOut',
    'lostSustained',
    'object',
    'catchingUp',
    'slipped',
  ] as const) {
    assert.notEqual(coachLine({ ...input, [flag]: true }).id, 'revisit')
  }
  assert.equal(coachLine({ ...input, sweep: 'floor' }).id, 'sweep-floor')
  assert.equal(coachLine({ ...input, lighting: 'too-dark' }).id, 'too-dark')
  coach.update(signals(), 0)
  assert.equal(coach.update(signals(hint), 6000).id, 'revisit')
  assert.notEqual(coach.update(signals(), 6750).id, 'revisit')
  const map = roomCoverage({
    planes: room,
    epoch: 0,
    tracking: true,
    trackingOnly: false,
    photosSent: 1,
    setupAvailable: false,
    revisit: hint,
  })
  assert.equal(map.revisit, hint)
  assert.equal(map.counts?.walls, 1)
})

test('the real scanner supplies only current, unpaused poses to the live camera coach', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /const active = fresh && recordingPose && walkKind !== 'object'/)
  assert.match(main, /active && metric && walkKind === 'whole-home'/)
  assert.match(main, /active \? frame\.pose : null, frame\.timestampMs, !kfStreamer.active/)
  assert.match(main, /revisit: recordingEpoch === undefined \? undefined : coverage\?\.revisit/)
})

test('a continuing suggestion leaves time for normal coverage prompts', () => {
  const coach = new Coach()
  coach.update(signals(), 0)
  const hint = 'If clear, move sideways.'
  assert.equal(coach.update(signals(hint), 6000).id, 'revisit')
  assert.equal(coach.update(signals(hint), 13000).id, 'revisit')
  assert.notEqual(coach.update(signals(hint), 14000).id, 'revisit')
  assert.notEqual(coach.update(signals(hint), 25000).id, 'revisit')
  assert.equal(coach.update(signals(hint), 26000).id, 'revisit')
})
