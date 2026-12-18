import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RtcBroadcaster } from '../../../src/rtc/broadcaster.ts'
import { cameraBands } from '../../../src/ui/fp/camera-bounds.ts'

function peer() {
  const sent: Array<{ t: string, p: number[], q: number[] }> = []
  const dc = { readyState: 'open', bufferedAmount: 0, send: (s: string) => sent.push(JSON.parse(s)) }
  const broadcaster = new RtcBroadcaster('test')
  Object.assign(broadcaster, { _running: true, _dataChannel: dc })
  return { broadcaster, sent, dc }
}

test('latest live pose goes out at display cadence bounded to 30 Hz, no replay after congestion', () => {
  for (const hz of [30, 60, 90, 120]) {
    const { broadcaster, dc, sent } = peer()
    const pose = { position: { x: 0, y: 1, z: 2 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    for (let i = 0; i < hz; i++) {
      pose.position.x = i
      broadcaster.sendPose(pose, i * 1000 / hz)
    }
    assert.equal(sent.length, 30)
    assert.deepEqual(sent[29]?.p, [hz * 29 / 30, 1, 2])
    assert.deepEqual(sent[29]?.q, [0, 0, 0, 1])
    dc.bufferedAmount = 500_000
    broadcaster.sendPose(pose, 1_010)
    dc.bufferedAmount = 0
    pose.position.x = 999
    broadcaster.sendPose(pose, 1_022)
    assert.equal(sent.length, 31)
    assert.deepEqual(sent[30]?.p, [999, 1, 2])
  }
})

test('first point burst is immediate, a huge chunk is bounded, closed peers keep no backlog', () => {
  const { broadcaster, dc, sent } = peer()
  const points = Array.from({ length: 9000 }, (_, x) => ({ x, y: 0, z: 0 }))
  broadcaster.sendPoints(points)
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.p.length, 4500)
  const flush = () => (broadcaster as unknown as { _flushPoints(): void })._flushPoints()
  for (let i = 0; i < 10; i++) flush()
  assert.equal(sent.length, 4)
  assert.equal(sent[3]?.p.at(-3), 8999)
  dc.readyState = 'closed'
  broadcaster.sendPoints(points)
  dc.readyState = 'open'
  flush()
  assert.equal(sent.length, 4)
})

test('use only actual camera bands, respecting both edges and fallback during startup', () => {
  const portrait = { left: 0, top: 164, width: 393, height: 524 }
  assert.equal(cameraBands(portrait, 393, 852).layout, 'rows')
  assert.equal(cameraBands({ ...portrait, top: 10 }, 393, 852).layout, 'bottom')
  assert.equal(cameraBands({ ...portrait, top: 10, height: 670 }, 393, 852).layout, 'overlay')
  assert.equal(cameraBands({ left: 44, top: 0, width: 492, height: 369 }, 900, 390).layout, 'right')
  assert.equal(cameraBands({ left: 0, top: 0, width: 1152, height: 720 }, 1280, 720).layout, 'overlay')
  assert.equal(cameraBands({ left: 120, top: 24, width: 580, height: 772 }, 820, 1100).layout, 'bottom')
  assert.equal(cameraBands({ left: 0, top: 130, width: 600, height: 520 }, 960, 780).layout, 'right')
  assert.equal(cameraBands({ left: 160, top: 0, width: 960, height: 720 }, 1280, 720).layout, 'sides')
  assert.equal(cameraBands({ left: 168, top: 220, width: 0, height: 0 }, 390, 845).layout, 'overlay')
})
