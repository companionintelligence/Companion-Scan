import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { replayTelemetry } from '../../../scripts/replay-telemetry.ts'
import { liveQuestion } from '../../../server/scene_agent/scene.ts'

const fixture = readFileSync(new URL('../../fixtures/recorded-telemetry.jsonl', import.meta.url), 'utf8')
const replay = (...events: object[]) => replayTelemetry(events.map(e => JSON.stringify(e)).join('\n'))
const start = { kind: 'start', atMs: 0, epoch: 1, receipts: false, cameraFreshMs: 250 }
const check = { kind: 'check', atMs: 271, epoch: 1 }
const camera = { kind: 'camera', atMs: 30, epoch: 1, stampMs: 21, frame: 2 }

test('a recorded walker separates camera and pose freshness and cannot confirm a patch', () => {
  const { checks, dropped } = replayTelemetry(fixture)
  assert.equal(checks.length, 6)
  assert.deepEqual(dropped, { lateSample: 3, olderEpoch: 1, unpairedAck: 1, disconnected: 1 })
  const [initial, staleCamera, stalePose, offline, reset, recovered] = checks
  assert.deepEqual(initial!.capture, {
    epoch: 1, poseAgeMs: 47, acceptedPhotos: 1, lastAcceptedAgeMs: 30, target: null, state: 'unknown',
  })
  assert.equal(staleCamera!.cameraAgeMs, 425)
  assert.equal(staleCamera!.poseAgeMs, 20)
  assert.match(staleCamera!.next, /camera/)
  assert.match(stalePose!.next, /odometry/)
  assert.match(offline!.next, /Disconnected/)
  assert.equal(offline!.disconnectedAt, 770)
  assert.equal(offline!.capture!.acceptedPhotos, 1)
  assert.equal(reset!.cameraAgeMs, null)
  assert.equal(reset!.capture!.acceptedPhotos, 0)
  assert.equal(reset!.capture!.lastAcceptedAgeMs, null)
  assert.equal(recovered!.capture!.acceptedPhotos, 1)
  assert.equal(recovered!.capture!.state, 'changed')
  assert.match(recovered!.next, /alignment/)
  for (const row of checks) {
    assert.equal(row.patchVerified, null)
    liveQuestion.parse({ question: 'Did tracking change?', live: {
      photos: 4, planes: null, tracking: false, observations: [], truncated: false, capture: row.capture,
    } })
  }
})

test('camera timestamps alone establish neither a receipt count nor depth', () => {
  const r = replay(start, camera, { kind: 'odom', epoch: 1, atMs: 80, stampMs: 71 }, check)
  assert.equal(r.checks[0]!.capture, null)
  assert.match(r.checks[0]!.next, /No upload receipts/)
  assert.throws(() => replay(start, camera, { kind: 'ack', atMs: 42, frame: 2, epoch: 1 }, check))
})

test('invalid times, missing resets, unrecognized topics and extra fields fail closed', () => {
  for (const event of [{ ...camera, stampMs: 40 }, { ...camera, epoch: 2 }, { ...camera, stampMs: -1 },
    { ...camera, atMs: 300 }, { ...camera, bytes: 'private' }, { ...camera, kind: 'publish' },
    { kind: 'reset', atMs: 100, epoch: 1 }, { ...camera, target: 'wall' }, { ...camera, frame: -1 }])
    assert.throws(() => replay(start, event, check), /bounded/)
  assert.throws(() => replay(start, ...Array(501).fill(check)), /bounded/)
  assert.throws(() => replayTelemetry(fixture + 'x'.repeat(513)), /bounded/)
})

test('offline reader needs only module reads and stdin, refuses extra commands without echoing input', () => {
  const script = fileURLToPath(new URL('../../../scripts/replay-telemetry.ts', import.meta.url))
  const run = (input: string) => spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', script],
    { input, encoding: 'utf8', timeout: 15_000 })
  const ok = run(fixture)
  assert.equal(ok.status, 0, ok.stderr)
  assert.deepEqual(JSON.parse(ok.stdout), replayTelemetry(fixture))
  const invalid = run(fixture + '{"kind":"service","message":"private"}\n')
  assert.equal(invalid.status, 1)
  assert.equal(invalid.stdout, '')
  assert.doesNotMatch(invalid.stderr, /private|service/)
})
