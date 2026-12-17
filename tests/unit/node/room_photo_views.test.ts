import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RoomPhotoViews, viewHint, viewSummary, type AcceptedView } from '../../../src/capture/room-photo-views.ts'

const frame = (pitch: number, yaw = 0, x = 0, z = 0): AcceptedView => {
  const p = pitch * Math.PI / 360, y = yaw * Math.PI / 360
  return {
    epoch: 2, arRunId: 'run', scaleMode: 'webxr-metric',
    pose: {
      position: { x, y: 1.55, z },
      rotation: {
        x: Math.sin(p) * Math.cos(y), y: Math.cos(p) * Math.sin(y),
        z: -Math.sin(p) * Math.sin(y), w: Math.cos(p) * Math.cos(y),
      },
    },
  }
}

test('WebXR and native cameras need distinct views, then sideways movement with some overlap', () => {
  for (const scaleMode of ['webxr-metric', 'native-metric'] as const) {
    const views = new RoomPhotoViews()
    function add(f: AcceptedView) {
      views.accept({ ...f, scaleMode }, 2, 'run')
      return views.guide(2, 'run')!
    }
    assert.equal(views.guide(2, 'run'), null)
    assert.equal(add(frame(0)).next, 'down')
    assert.equal(add(frame(-50)).next, 'up')
    assert.equal(add(frame(60)).next, 'level')
    assert.equal(add(frame(-50, 90)).count.down, 1, 'a pan cannot give a second perspective')
    for (let yaw = 45; yaw < 315; yaw += 45) assert.equal(add(frame(0, yaw)).next, 'level')
    const sameSpot = add(frame(0, 315))
    assert.equal(sameSpot.next, 'side')
    assert.match(viewHint(sameSpot, true)!, /If clear/)
    assert.match(viewSummary(sameSpot), /Down 1\/2 · Level 8\/8 · Up 1\/2/)
    assert.equal(add(frame(0, 0, 0.35)).next, 'down')
    assert.equal(add(frame(-50, 90, 0.35)).next, 'up')
    const edges = add(frame(60, 90, 0.35))
    assert.equal(edges.next, 'shallow')
    assert.match(viewHint(edges, false)!, /Tilt down slightly.*furniture/)
    assert.equal(add(frame(-24)).next, null)
  }
})

test('8th Wall arbitrary units never imply a measured distance', () => {
  const views = new RoomPhotoViews()
  for (const yaw of [0, 45, 90, 135, 180, 225, 270, 315]) for (const pitch of [-45, 0, 45, -25]) {
    views.accept({ ...frame(pitch, yaw), scaleMode: 'responsive-unconfigured' }, 2, 'run')
  }
  assert.equal(views.guide(2, 'run')!.next, null)
})

test('invalid poses, optical roll and yaw straight up cannot inflate angle counts', () => {
  const views = new RoomPhotoViews()
  for (const f of [frame(NaN), frame(-50, 0, Infinity)]) views.accept(f, 2, 'run')
  assert.equal(views.guide(2, 'run'), null)
  const rolled = frame(0)
  rolled.pose.rotation = { x: 0, y: 0, z: 1, w: 0 }
  for (const f of [frame(90), frame(90, 175), frame(0), rolled, frame(-26)]) views.accept(f, 2, 'run')
  assert.deepEqual(views.guide(2, 'run')!.count, { up: 1, level: 1, down: 0 })
})

test('a delayed acknowledgement never credits a different tracking epoch or a new run', () => {
  const views = new RoomPhotoViews()
  views.accept(frame(-60), 2, 'run')
  assert.equal(views.guide(3, 'run'), null)
  assert.equal(views.guide(2, 'other'), null)
  views.accept({ ...frame(50), epoch: 3 }, 3, 'run')
  views.accept(frame(0), 3, 'run')
  views.accept({ ...frame(-60), epoch: 3, arRunId: 'other' }, 3, 'run')
  assert.deepEqual(views.guide(3, 'run')!.count, { up: 1, level: 0, down: 0 })
  views.reset()
  assert.equal(views.guide(3, 'run'), null)
})

test('a straight approach to the wall does not satisfy the sideways furniture view', () => {
  const views = new RoomPhotoViews()
  const add = (f: AcceptedView) => views.accept(f, 2, 'run')
  for (const yaw of [0, 45, 90, 135, 180, 225, 270, 315]) add(frame(0, yaw))
  add(frame(-50))
  add(frame(50))
  add(frame(0, 0, 0, -0.5))
  assert.equal(views.guide(2, 'run')!.next, 'side')
})
