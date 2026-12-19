import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blockedByDepth, coverageDepth } from '../../../src/capture/coverage-depth.ts'
import { RoomPhotoViews } from '../../../src/capture/room-photo-views.ts'
import type { ScenePlane } from '../../../src/world/types.ts'

const lens = { width: 640, height: 480, fx: 480, fy: 480, cx: 320, cy: 240 }
const depth = (metres: number) => ({
  meters: new Float32Array(128*96).fill(metres), width:128, height:96, registration:'color-frame' as const,
  intrinsics: lens,
})
const wall = { epoch:1, semanticLabel:'wall', areaM2:4,
  outline:[[-1,-1,-4],[1,-1,-4],[1,1,-4],[-1,1,-4]] } as ScenePlane

test('surface prompts change after a clear accepted view even when the directions have not changed', () => {
  const views = new RoomPhotoViews()
  const take = (m: number, epoch = 1, run = 'demo') => views.accept({
    epoch, arRunId: run, scaleMode:'native-metric',
    pose:{position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0,w:1}},
    coverageDepth:coverageDepth(depth(m),lens), intrinsics:{ ...lens, fovYDeg:53 },
  }, 1, 'demo')
  const read = () => views.missingSurface([wall],1,'demo')
  take(1)
  assert.match(read()!, /wall 1 is hidden/)
  take(4,0)
  take(4,1,'old')
  assert.match(read()!, /side view/)
  take(4)
  assert.equal(read(), undefined)
  views.reset()
  assert.equal(read(), undefined)
})

test('edge samples, missing depth and near-coplanar surfaces do not veto a view', () => {
  const grid = coverageDepth(depth(2),lens)!
  assert.equal(grid.farthest.byteLength, 2048)
  assert.ok(blockedByDepth(grid,.5,.5,4))
  assert.ok(!blockedByDepth(grid,.5,.5,2.1))
  assert.ok(!blockedByDepth(grid,0,.5,4))
  grid.farthest[16*32+15] = 0
  assert.ok(!blockedByDepth(grid,.5,.5,4))
  for (const invalid of [NaN, Infinity, -1, 0, .01]) {
    assert.ok(!blockedByDepth(coverageDepth(depth(invalid),lens)!, .5,.5,4))
  }
  assert.equal(coverageDepth({ ...depth(2), registration:'unverified' }, lens), undefined)
  assert.equal(coverageDepth(depth(2), {...lens, width:480}),undefined)
  assert.equal(coverageDepth(depth(2), {...lens, fx:NaN}),undefined)
  assert.equal(coverageDepth({...depth(2), meters:new Float32Array(0)},lens),undefined)
})

test('a late wall keeps its only clear view when older obstructed views fill the history', () => {
  for (const stationary of [true,false]) {
    const views = new RoomPhotoViews()
    for (let i=0; i<380; i++) {
      // The clear second photo is next to a similar obstructed pose. Later photos alternate
      // between two obstructed positions, far apart but redundant on every return.
      const x = stationary ? 0 : i === 0 ? -.4 : i === 1 ? 0 : i % 2 ? -.7 : .7
      views.accept({
        epoch:1, arRunId:'demo', scaleMode:'native-metric',
        pose:{position:{x,y:0,z:0},rotation:{x:0,y:0,z:0,w:1}},
        coverageDepth:coverageDepth(depth(i === 1 ? 4 : 1),lens), intrinsics:{ ...lens, fovYDeg:53 },
      }, 1, 'demo')
    }
    // No plane was available for the seen-target cache during the walk.
    assert.equal(views['lenses'].length,128)
    assert.equal(views.missingSurface([wall],1,'demo'),undefined)
    const farther = { ...wall, outline:wall.outline.map(([x,y]) => [x,y,-6] as [number,number,number]) }
    assert.match(views.missingSurface([farther],1,'demo')!,/is hidden/)
  }
})
