import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RoomPhotoViews, viewHint, viewSummary, type AcceptedView, viewProgress } from '../../../src/capture/room-photo-views.ts'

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
    for (let yaw = 45; yaw < 315; yaw += 45) {
      // A pan from one spot gets an early nudge, then resumes the sweep.
      assert.equal(add(frame(0, yaw)).next, yaw === 135 ? 'side' : 'level')
    }
    const sameSpot = add(frame(0, 315))
    assert.equal(sameSpot.next, 'side')
    assert.match(viewHint(sameSpot, true)!, /If clear/)
    assert.match(viewSummary(sameSpot), /Down 1\/2 · Level 8\/8 · Up 1\/2/)
    const secondFloor = add(frame(0, 0, 0.35))
    assert.equal(secondFloor.next, 'down')
    assert.match(viewHint(secondFloor, true)!, /If clear, move to one side.*Stop.*same floor edge/)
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

test('a straight walk asks for a side landmark, then recognizes a step along the wall', () => {
  for (const scaleMode of ['native-metric', 'webxr-metric', 'responsive-unconfigured'] as const) {
    const views = new RoomPhotoViews()
    const add = (f: AcceptedView) => {
      views.accept({ ...f, scaleMode }, 2, 'run')
      return views.guide(2, 'run')!
    }
    for (const z of [0, -.2, -.4, -.6]) add(frame(0, 0, 0, z))
    assert.equal(add(frame(-60)).next, 'up')
    const straight = add(frame(60))
    if (scaleMode === 'responsive-unconfigured') {
      assert.equal(straight.next, 'level')
      continue
    }
    assert.equal(straight.next, 'landmark')
    assert.match(viewHint(straight, false)!, /side wall.*doorway or corner/)
    assert.equal(add(frame(0, 90, 0, -.6)).next, 'side')
    assert.equal(add(frame(0, 90, 0, -1)).next, 'level')
    assert.equal(views.guide(2, 'run', true), null)
  }
})

test('a blurry fallback suggests settling without crediting the view or interrupting object guidance', () => {
  const views = new RoomPhotoViews()
  views.accept({ ...centered(0), motionBlurPx: 8 }, 2, 'run')
  const guide = views.guide(2, 'run')!
  assert.equal(guide.next, 'steady')
  assert.match(viewHint(guide, true)!, /Pause.*turn slowly/)
  assert.deepEqual(guide.count, { up: 0, down: 0, level: 0 })
  assert.notEqual(views.guide(2, 'run', true)?.next, 'steady')
  views.accept({ ...centered(1), epoch: 3 }, 2, 'run')
  assert.equal(views.guide(2, 'run')?.next, 'steady')
  views.accept(centered(2), 2, 'run')
  assert.equal(views.guide(2, 'run')?.next, 'down')
  assert.equal(views.guide(2, 'run')?.count.level, 1)
})

function centered(i: number): AcceptedView {
  const x = .08 * i
  return {
    ...frame(0, Math.atan2(x, 2) * 180 / Math.PI, x),
    capturedAt: i * 500,
    intrinsics: { width: 800, height: 800, fovYDeg: 50, fx: 850, fy: 850, cx: 400, cy: 400 },
  }
}

test('a short object arc needs eight distinct views around a common center, independently of room coverage', () => {
  for (const scaleMode of ['native-metric', 'webxr-metric', 'responsive-unconfigured'] as const) {
    const views = new RoomPhotoViews()
    for (let i = 0; i < 8; i++) {
      const f = { ...centered(i), scaleMode }
      // The same arc in arbitrary units, with no assumption about unit length.
      if (scaleMode === 'responsive-unconfigured') f.pose.position.x *= .02
      views.accept(f, 2, 'run')
      const guide = views.guide(2, 'run', true)!
      assert.equal(guide.next, i < 7 ? 'arc' : null)
      assert.equal(guide.arc?.views, i + 1)
      assert.equal(guide.arc?.complete, i === 7)
      assert.doesNotMatch(viewSummary(guide), /Down|Level|Up/)
    }
    assert.equal(views.guide(2, 'run')!.next, 'down')
    assert.equal(views.guide(3, 'run', true), null)
    views.accept({ ...centered(8), epoch: 3 }, 3, 'run')
    assert.equal(views.guide(3, 'run', true)?.arc?.views, 1)
    views.reset()
    assert.equal(views.guide(3, 'run', true), null)
  }
})

test('tracking jumps, long gaps, changing eyes, invalid intrinsics and blurred fallback frames interrupt the arc', () => {
  for (const failure of [
    { capturedAt: 8000 }, { capturedAt: 1200 }, { pose: frame(0, 90).pose },
    { pose: frame(0, 0, 3).pose }, { pose: frame(NaN).pose }, { motionBlurPx: 9 },
    { intrinsics: { ...centered(4).intrinsics!, cx: 500 } },
    { intrinsics: { ...centered(4).intrinsics!, fx: NaN } },
  ]) {
    const views = new RoomPhotoViews()
    for (let i = 0; i < 7; i++) views.accept(centered(i), 2, 'run')
    views.accept({ ...centered(7), ...failure }, 2, 'run')
    const guide = views.guide(2, 'run', true)!
    assert.equal(guide.next, 'arc')
    assert.ok(guide.arc!.views <= 1)
    assert.match(viewHint(guide, false)!, /start a slow arc again/)
    for (let i = 0; i < 8; i++) views.accept({ ...centered(i), capturedAt: 12000 + 500 * i }, 2, 'run')
    assert.equal(views.guide(2, 'run', true)?.arc?.complete, true)
  }
})

test('a pan, a straight slide, a single burst or looking away mid-arc cannot satisfy the object prompt', () => {
  for (const change of [
    (i: number) => ({ pose: frame(0, 5 * i).pose }),
    (i: number) => ({ pose: frame(0, 0, i * .08).pose }),
    (i: number) => ({ capturedAt: 90 * i }),
    (i: number) => i === 4 ? { pose: frame(18, 9, .08 * i).pose } : {},
  ]) {
    const views = new RoomPhotoViews()
    for (let i = 0; i < 8; i++) views.accept({ ...centered(i), ...change(i) }, 2, 'run')
    assert.equal(views.guide(2, 'run', true)?.next, 'arc')
  }
})

test('an arc must keep the same center in each cropped photo, including rolled and FOV-only cameras', () => {
  const lens = centered(0).intrinsics!
  const narrow = { ...lens, fx: 4000 }
  function arc(intrinsics: typeof lens, roll = false) {
    const views = new RoomPhotoViews()
    for (let i = 0; i < 8; i++) {
      const sample = centered(i)
      if (i === 4) {
        const x = sample.pose.position.x
        sample.pose = frame(0, Math.atan2(x, 2) * 180 / Math.PI - 8, x).pose
      }
      if (roll) {
        // A quarter turn around the camera's local Z swaps the crop axes.
        const { y, w } = sample.pose.rotation
        const c = Math.SQRT1_2
        sample.pose.rotation = { x: c*y, y: c*y, z: c*w, w: c*w }
      }
      views.accept({ ...sample, intrinsics }, 2, 'run')
    }
    return views
  }
  const complete = (views: RoomPhotoViews) => views.guide(2, 'run', true)!.arc!.complete
  assert.equal(complete(arc(lens)), true)
  assert.equal(complete(arc(narrow, true)), true)
  assert.equal(complete(arc({ ...lens, cx: 60 })), false)
  assert.equal(complete(arc({ width: 160, height: 800, fovYDeg: 50 })), false)
  const cropped = arc(narrow)
  const guide = cropped.guide(2, 'run', true)!
  assert.equal(guide.next, 'arc')
  assert.match(viewHint(guide, false)!, /same spot centered/)
  for (let i = 8; i < 16; i++) cropped.accept({ ...centered(i), intrinsics: narrow }, 2, 'run')
  assert.equal(complete(cropped), true)
  assert.equal(cropped.guide(2, 'run', true)!.arc!.correction, undefined)
})

test('short baselines, fast motion and parallel views give different retake advice', () => {
  const cue = (stride: number, interval: number, parallel = false) => {
    const views = new RoomPhotoViews()
    for (let i = 0; i < 8; i++) {
      const sample = centered(i * stride / .08)
      if (parallel) sample.pose = frame(0, 0, i * stride).pose
      views.accept({ ...sample, capturedAt: i * interval }, 2, 'run')
    }
    return viewHint(views.guide(2, 'run', true)!, true)!
  }
  assert.match(cue(.02, 500), /farther sideways/)
  assert.match(cue(.08, 200), /Slow down/)
  assert.match(cue(.08, 500, true), /same spot centered/)
})

test('nearest missing wall guidance requires metric tracking', () => {
  for (const scaleMode of ['native-metric', 'responsive-unconfigured'] as const) {
    const views = new RoomPhotoViews()
    for (const f of [frame(-45), frame(45), frame(0, 0), frame(0, -45), frame(0, 0)]) {
      views.accept({ ...f, scaleMode }, 2, 'run')
    }
    assert.equal(views.guide(2, 'run')!.turn, scaleMode === 'native-metric' ? 'left' : undefined)
  }
})

test('a floor sweep or jumping across a room is not a sideways view of furniture', () => {
  const high = frame(0, 0, .4)
  high.pose.position.y += 1
  for (const extra of [frame(-50, 0, .4), frame(0, 0, 4), frame(0, 0, .4, -.8), frame(0, 22.5, .4), high]) {
    const views = new RoomPhotoViews()
    const accept = (f: AcceptedView) => views.accept(f, 2, 'run')
    for (const yaw of [0, 45, 90, 135, 180, 225, 270, 315]) accept(frame(0, yaw))
    accept(frame(-50))
    accept(frame(50))
    accept(extra)
    assert.equal(views.guide(2, 'run')!.next, 'side')
    accept(frame(0, 0, .35))
    assert.notEqual(views.guide(2, 'run')!.next, 'side')
  }
})

test('an object arc needs intermediate views across the baseline, even without a known unit scale', () => {
  for (const scaleMode of ['native-metric', 'webxr-metric', 'responsive-unconfigured'] as const) {
    for (const offsets of [
      [0, 1, 2, 3, 4, 5, 6, 12], // large jump at the end
      [0, 1, 2, 6, 7, 8, 9, 10], // gap in the middle
      [0, 1, 2, 2.3, 3, 4, 5, 7], // two views nearly coincide despite an otherwise steady arc
    ]) {
      const views = new RoomPhotoViews()
      const accept = (offset: number, i: number) => {
        const sample = centered(offset)
        if (scaleMode === 'responsive-unconfigured') sample.pose.position.x *= .001
        views.accept({ ...sample, scaleMode, capturedAt: i * 500 }, 2, 'run')
      }
      offsets.forEach(accept)
      const incomplete = views.guide(2, 'run', true)!
      assert.equal(incomplete.arc?.complete, false)
      assert.match(viewHint(incomplete, false)!, /smaller steps/i)
      for (let i = 1; i <= 8; i++) accept(offsets[7] + i, i + 7)
      assert.equal(views.guide(2, 'run', true)!.arc?.complete, true)
    }
  }
})

test('even object orbits work in both directions at every heading, including across the yaw wrap', () => {
  for (const scaleMode of ['native-metric', 'webxr-metric', 'responsive-unconfigured'] as const) {
    const radius = scaleMode === 'responsive-unconfigured' ? .02 : 2
    for (let start = -180; start < 180; start += 22.5) for (const sign of [-1, 1]) {
      const views = new RoomPhotoViews()
      for (let i = 0; i < 8; i++) {
        const yaw = start + sign * i * 5
        const a = yaw * Math.PI / 180
        const f = frame(0, yaw, radius * Math.sin(a), radius * Math.cos(a))
        views.accept({ ...f, scaleMode, capturedAt: 450 * i, intrinsics: centered(i).intrinsics }, 2, 'run')
      }
      // A subsequent blurry frame cannot simultaneously preserve completion and ask for a retry.
      views.accept({ ...centered(8), scaleMode, motionBlurPx: 9 }, 2, 'run')
      assert.deepEqual(views.guide(2, 'run', true)?.arc, { views: 8, complete: true, retry: false })
    }
  }
})

test('the photo guide asks for a measured surface outside acknowledged lens crops in this run', () => {
  const views = new RoomPhotoViews()
  const lens = {width:640,height:480,fovYDeg:65}
  const ceiling = {epoch:2, semanticLabel:'ceiling',areaM2:4,
    outline:[[-1,5,-1],[1,5,-1],[1,5,1],[-1,5,1]]} as import('../../../src/world/types.ts').ScenePlane
  const next = () => views.missingSurface([ceiling],2,'run')
  views.accept({...frame(0),intrinsics:lens},2,'run')
  assert.match(next()!,/up at the ceiling/)
  views.accept({...frame(90),intrinsics:lens,motionBlurPx:10},2,'run')
  assert.ok(next())
  assert.equal(views.missingSurface([ceiling],2,'another'),undefined)
  views.accept({...frame(90),intrinsics:lens},2,'run')
  assert.equal(next(),undefined)
  views.reset()
  assert.equal(next(),undefined)
})

test('after the room angles, a missed high ceiling takes priority even over a finished object arc', () => {
  for (const scaleMode of ['webxr-metric', 'native-metric'] as const) {
    const views = new RoomPhotoViews()
    const ceiling = { epoch: 2, semanticLabel: 'ceiling', areaM2: 4,
      outline: [[-1, 7, -1], [1, 7, -1], [1, 7, 1], [-1, 7, 1]] } as import('../../../src/world/types.ts').ScenePlane
    const read = () => views.guide(2, 'run', false, [ceiling])!
    const lens = { width: 640, height: 480, fovYDeg: 45 }
    const accept = (f: AcceptedView) => views.accept({ ...f, scaleMode }, 2, 'run')
    for (let i = 0; i < 8; i++) accept(centered(i))
    assert.equal(read().next, 'down')
    for (const yaw of [0, 45, 90, 135, 180, 225, 270, 315]) {
      accept({ ...frame(0, yaw), intrinsics: lens })
    }
    for (const x of [0, .45]) {
      for (const pitch of [-50, 45, -25, 0]) accept({ ...frame(pitch, 0, x), intrinsics: lens })
    }
    assert.equal(views.guide(2, 'run')!.next, null)
    assert.equal(read().next, 'surface')
    assert.equal(read().arc?.complete, true)
    assert.match(viewHint(read(), false)!, /up at the ceiling/)
    assert.equal(views.guide(2, 'run', true, [ceiling])!.next, null)
    assert.equal(views.guide(2, 'run', false, [{ ...ceiling, epoch: 1 }])!.next, null)
    assert.equal(views.guide(3, 'run', false, [ceiling]), null)
    assert.equal(views.guide(2, 'other', false, [ceiling]), null)
    accept({ ...frame(90), intrinsics: lens, motionBlurPx: 15 })
    accept({ ...frame(90), intrinsics: { ...lens, fx: 7 } })
    assert.equal(read().next, 'surface')
    accept({ ...frame(90), intrinsics: lens })
    assert.equal(read().next, null)
    assert.equal(read().framingHint, undefined)
  }
})

test('long walks retain a single ceiling view when the history fills, even if the plane arrives late', () => {
  const ceiling = { epoch: 2, semanticLabel: 'ceiling', areaM2: 4,
    outline: [[-1,7,-1],[1,7,-1],[1,7,1],[-1,7,1]] } as import('../../../src/world/types.ts').ScenePlane
  const lens = { width: 640, height: 480, fovYDeg: 45 }
  for (const early of [false,true]) {
    const views = new RoomPhotoViews()
    for (let i=0;i<380;i++) {
      views.accept({...frame(i===17 ? 90 : 0),intrinsics:lens},2,'run')
      if (early && i>=17) assert.equal(views.missingSurface([ceiling],2,'run'),undefined)
    }
    assert.equal(views.missingSurface([ceiling],2,'run'),undefined)
    const shifted = {...ceiling, outline:ceiling.outline.map(([x,y,z]) => [x+12,y,z] as [number,number,number])}
    assert.match(views.missingSurface([shifted],2,'run')!,/ceiling/)
    views.reset()
    views.accept({...frame(0),intrinsics:lens},2,'run')
    assert.match(views.missingSurface([ceiling],2,'run')!,/ceiling/)
  }
})

test('the progress of a room walk counts each kind of angle up to its need, and an object walk has none', () => {
  const at = (down: number, level: number, up: number) => viewProgress({ next: null, count: { down, level, up } })
  assert.deepEqual(at(0, 0, 0), { done: 0, total: 12 })
  assert.deepEqual(at(5, 3, 1), { done: 6, total: 12 }, 'more looks down make up for no missing wall')
  assert.deepEqual(at(2, 8, 2), { done: 12, total: 12 })
  assert.equal(viewProgress({ next: 'arc', object: true, count: { down: 0, level: 0, up: 0 } }), null)
})
