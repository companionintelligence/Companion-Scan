import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PreviewTracker, type PreviewFrame } from '../../../src/inference/preview-tracker.ts'

const camera = {}
function frame(index: number): PreviewFrame {
  return {
    camera, index, session: 'one', run: 'walk', epoch: 0, width: 1280, height: 720, timeMs: index * 2_500,
    pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  }
}
const box = (x: number, confidence = 0.8, label = 'chair') => ({ bbox: [x, 0.1, x + 0.2, 0.4], label, confidence })

test('only a strong current object starts a track, and a dip needs a new matching box and lasts one frame', () => {
  const tracker = new PreviewTracker()
  assert.deepEqual(tracker.update([box(0.1, 0.44)], frame(0)), [])
  const [first] = tracker.update([box(0.1, 0.45)], frame(1))
  const observation = box(0.12, 0.42)
  assert.deepEqual(tracker.update([observation, box(0.6, 0.41)], frame(2)), [{ ...observation, trackId: first.trackId }])
  assert.deepEqual(tracker.update([observation], frame(3)), [])
  assert.notEqual(tracker.update([box(0.1)], frame(4))[0].trackId, first.trackId)
  assert.deepEqual(tracker.update([], frame(5)), [])
  assert.deepEqual(tracker.update([observation], frame(6)), [])
})

test('an exact weak match cannot steal the ID from a strong observation or invent a conflicting class', () => {
  const tracker = new PreviewTracker()
  const [first] = tracker.update([box(0.1)], frame(0))
  const strong = box(0.18)
  assert.deepEqual(tracker.update([box(0.1, 0.4), strong], frame(1)), [{ ...strong, trackId: first.trackId }])
  const changed = tracker.update([box(0.18, 0.4), box(0.18, 0.8, 'cup')], frame(2))
  assert.deepEqual(changed.map(t => t.label), ['cup'])
  assert.notEqual(changed[0].trackId, first.trackId)
  assert.deepEqual(tracker.update([box(0.18, 0.4)], frame(3)), [])
})

test('a single photo resolves identical competing boxes and keeps a nearby distinct object', () => {
  const tracker = new PreviewTracker()
  const hints = tracker.update([box(0.3, 0.6, 'couch'), box(0.3, 0.84), box(0.48, 0.79, 'cup')])
  assert.deepEqual(hints.map(t => t.label), ['chair', 'cup'])
})

test('near-identical proposals with conflicting labels start just the highest scoring track', () => {
  for (const x of [0.3, 0.305]) {
    const tracker = new PreviewTracker()
    const [chair, ...others] = tracker.update([box(x, 0.6, 'couch'), box(0.3, 0.84)], frame(0))
    assert.equal(chair.label, 'chair')
    assert.deepEqual(others, [])
    // An unmatched higher-scoring weak proposal must not hide the valid recovery.
    const dip = box(0.3, 0.41)
    assert.deepEqual(tracker.update([box(x, 0.42, 'couch'), dip], frame(1)), [{ ...dip, trackId: chair.trackId }])
  }
})

test('two previously distinct tracks cannot both recover on the same weak box', () => {
  const tracker = new PreviewTracker()
  const [chair, couch] = tracker.update([box(0.2), box(0.25, 0.7, 'couch')], frame(0))
  assert.notEqual(chair.trackId, couch.trackId)
  const dip = box(0.225, 0.42, 'couch')
  assert.deepEqual(tracker.update([box(0.22, 0.41), dip], frame(1)), [{ ...dip, trackId: couch.trackId }])
})

test('distinct nested objects keep their labels even when most of the larger box is covered', () => {
  const tracker = new PreviewTracker()
  const bowl = box(0.3, 0.87, 'bowl')
  const orange = { label: 'orange', confidence: 0.74, bbox: [0.32, 0.13, 0.48, 0.37] }
  const first = tracker.update([bowl, orange], frame(0))
  assert.deepEqual(first.map(t => t.label), ['bowl', 'orange'])
  assert.deepEqual(tracker.update([{ ...bowl, confidence: 0.42 }, { ...orange, confidence: 0.41 }], frame(1))
    .map(t => t.trackId), first.map(t => t.trackId))
})

test('one-to-one assignment preserves both nearby IDs when a greedy match would lose one', () => {
  const tracker = new PreviewTracker()
  const [left, right] = tracker.update([box(0.15), box(0.27), box(0.14, 0.65)], frame(0))
  // The first candidate overlaps either track, the second only overlaps the right one.
  const a = box(0.22, 0.95), b = box(0.35, 0.65)
  assert.deepEqual(tracker.update([a, b], frame(1)), [
    { ...a, trackId: left.trackId }, { ...b, trackId: right.trackId },
  ])
  const reordered = tracker.update([box(0.34, 0.95), box(0.23, 0.71)], frame(2))
  assert.deepEqual(reordered.map(t => t.trackId), [left.trackId, right.trackId])
  assert.equal(reordered[0].bbox[0], 0.23)
})

test('weak recovery rejects clipped boxes, poor overlap and observations outside NanoDet vocabulary and score range', () => {
  const tracker = new PreviewTracker()
  tracker.update([box(0.01), box(0.5)], frame(0))
  assert.deepEqual(tracker.update([
    box(0.001, 0.42), box(0.58, 0.44), box(0.5, 0.38), box(0.1, 2), box(0.2, 0.9, 'person'),
    box(0.1, 0.9, 'Jane'), box(NaN), box(0.95),
  ], frame(1)), [])
  assert.deepEqual(tracker.update([box(0.5, 0.44)]), [])
})

test('camera, run, tracking, orientation, timestamp, sequence and large pose discontinuities break association', () => {
  const moved = frame(1)
  moved.pose.position.x = 1.5
  const turned = frame(1)
  turned.pose.rotation = { x: 0, y: 0.5, z: 0, w: Math.sqrt(0.75) }
  for (const change of [{ camera: {} }, { session: 'two' }, { run: 'other' }, { epoch: 1 }, { width: 720, height: 1280 },
    { timeMs: 0 }, { timeMs: NaN }, { timeMs: 5_000 }, { index: 2 }, moved, turned]) {
    const tracker = new PreviewTracker()
    tracker.update([box(0.1)], frame(0))
    assert.deepEqual(tracker.update([box(0.1, 0.44)], { ...frame(1), ...change }), [])
  }
})
