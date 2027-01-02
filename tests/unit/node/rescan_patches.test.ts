import test from 'node:test'
import assert from 'node:assert/strict'
import { RoomPhotoViews, type AcceptedView } from '../../../src/capture/room-photo-views.ts'
import { RescanGuide, type GuideSample } from '../../../src/capture/rescan-guide.ts'
import { coverageDepth } from '../../../src/capture/coverage-depth.ts'
import { rescanPatches } from '../../../src/capture/rescan-patches.ts'
import { planeOutline } from '../../../src/ar/scene-geometry.ts'
import type { ScenePlane } from '../../../src/world/types.ts'

const lens = { width: 640, height: 480, fx: 480, fy: 480, cx: 320, cy: 240, fovYDeg: 53 }
const pose = (x = 0, z = 0) => ({ position: { x, y: 0, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
const depth = (metres: number) => coverageDepth({
  meters: new Float32Array(128*96).fill(metres), width:128, height:96, registration:'color-frame', intrinsics: lens,
}, lens)

function wall(id: string, x = 0, z = -4): ScenePlane {
  const polygon: Array<[number, number]> = [[-1,-1],[1,-1],[1,1],[-1,1]]
  const orientation = { position: { x, y:0, z }, rotation: {x:Math.SQRT1_2, y:0, z:0, w:Math.SQRT1_2} }
  return { id, epoch: 2, pose: orientation, semanticLabel:'wall', orientation:'vertical', areaM2:4, polygon,
    rawSemanticLabel: 'wall', source: 'webxr', outline:planeOutline(orientation,polygon) }
}

const room = [wall('wall-a')]

test('an oblique plane needs every focused ray to agree, including the center and the edges', () => {
  const theta = 1.2
  const c = Math.SQRT1_2 * Math.cos(theta/2), s = Math.SQRT1_2 * Math.sin(theta/2)
  const plane = wall('tilted')
  plane.pose.rotation = { x:c, y:s, z:-s, w:c }
  plane.outline = planeOutline(plane.pose,plane.polygon)
  const hit = {u:320,v:240,depthM:4,key:'x'}
  const w = 128, h = 96
  const map = Float32Array.from({length:w*h}, (_,i) =>
    4/(1 - Math.tan(theta)*(((i%w + .5)*lens.width/w - lens.cx)/lens.fx)))
  const probe = (meters: Float32Array, focus?: typeof hit) => {
    const grid = coverageDepth({width:w,height:h,meters,registration:'color-frame',intrinsics:lens},lens,focus)!
    const source = rescanPatches([plane],[{pose:pose(),intrinsics:lens,requested:2,grid}],2,'run',2,pose())
    return source.check({key:'x',label:'wall',planeId:plane.id,epoch:2,run:'run',point:plane.pose.position,since:1,need:'frame'})
  }
  assert.ok(!probe(map).done, 'coarse cell spans several depths')
  assert.equal(probe(map,hit).evidence,'depth')
  assert.ok(!probe(map,{...hit,key:'previous-pin'}).done, 'even the same pixel cannot confirm another pin')
  assert.ok(!probe(map,{...hit,u:400}).done)
  assert.ok(!probe(map.slice().fill(4),hit).done, 'a flat foreground cannot stand in for a tilted surface')
  const center = h/2*w + w/2
  for (const index of [center,center+2*w-2]) for (const value of [0,NaN,1,5]) {
    const corrupt = map.slice()
    corrupt[index] = value
    assert.ok(!probe(corrupt,hit).done)
  }
})

function setup(scaleMode: AcceptedView['scaleMode'] = 'native-metric') {
  const views = new RoomPhotoViews()
  let requested = 0
  const take = (opts: Partial<AcceptedView> = {}) => views.accept({
    requested: ++requested, epoch:2, arRunId:'run', pose:pose(), intrinsics:lens, scaleMode, ...opts,
  },2,'run')
  const read = (planes = room, position = pose()): GuideSample => ({
    scope:'walk', walkKey:'session', tracking:true, tags:[], captureIndex:2, seen:4, gap:'left',
    planes:{floors:1, walls:1, ceilings:1}, patches:views.patches(planes,2,'run',requested,position),
  })
  const guide = new RescanGuide('walk',undefined,'session')
  return { take, read, guide, views }
}

for (const mode of ['webxr-metric','native-metric'] as const) {
  test(mode + ' guide holds the original patch across unrelated moves, delayed and unusable frames', () => {
    const { take, read, guide } = setup(mode)
    take({pose:pose(6)})
    const want = guide.update(read())!
    assert.equal(want.patch?.need,'frame')
    assert.equal(want.patch?.planeId,'wall-a')
    assert.equal(want.canSkip,true)
    const check = () => guide.update({ ...read(), seen:11, gap:'right', captureIndex:15 })!
    for (const photo of [
      {pose:pose(5)}, {requested:1}, {epoch:1}, {arRunId:'other'}, {motionBlurPx:12},
      {intrinsics:{...lens,fx:0}}, {coverageDepth:depth(1)}, {coverageDepth:depth(0)}, {coverageDepth:depth(4)},
    ]) {
      take(photo)
      assert.equal(check().done,false)
      assert.equal(check().patch?.key,want.patch?.key)
    }
    take({pose:pose(.45), coverageDepth:depth(4)})
    const done = check()
    assert.equal(done.done,true)
    assert.equal(done.patch,undefined)
    assert.match(done.detail,/Photo and depth agree/)
    assert.equal(done.canSkip,false)
  })
}

test('a single projected photo needs a second angle at the same patch, never claims depth', () => {
  const { take, read, guide } = setup('webxr-metric')
  take()
  const want = guide.update(read())!
  assert.equal(want.patch?.need,'angle')
  assert.match(want.title,/step to the side/)
  for (const p of [pose(),pose(.08),pose(0,-.4),pose(1.5)]) {
    take({pose:p})
    assert.equal(guide.update(read())!.done,false)
  }
  take({pose:pose(.4)})
  const done = guide.update(read())!
  assert.equal(done.done,true)
  assert.match(done.title,/Second angle/)
  assert.match(done.detail,/depth unverified/)
})

test('an obstructed patch needs side motion and independent support, even after a depth dropout', () => {
  const { take, read, guide } = setup()
  take({ coverageDepth:depth(1) })
  assert.equal(guide.update(read())!.patch?.need,'obstructed')
  take({pose:pose(.5)})
  assert.equal(guide.update(read())!.done,false)
  take({coverageDepth:depth(4)})
  assert.equal(guide.update(read())!.done,false)
  take({pose:pose(.4), coverageDepth:depth(4)})
  assert.equal(guide.update(read())!.done,true)
})

test('two distinct blocked views suggest another angle or Skip and never count as a confirmed pair', () => {
  const { take, read, guide } = setup()
  take({pose:pose(6)})
  const target = guide.update(read())!.patch!
  const obstructed = depth(1)
  take({pose:pose(.45),coverageDepth:obstructed})
  take({pose:pose(.46),coverageDepth:obstructed})
  // A duplicate response or repeating the same view cannot count twice.
  take({pose:pose(-.45),requested:2,coverageDepth:obstructed})
  assert.equal(guide.update(read())!.progress?.repeatedBlock,undefined)
  take({pose:pose(-.45),coverageDepth:obstructed})
  take({pose:pose()})
  const attempt = guide.update(read())!
  assert.deepEqual(attempt.progress,{target:'wall',state:'pending',repeatedBlock:true})
  assert.equal(attempt.patch,target)
  assert.equal(attempt.done,false)
  assert.equal(attempt.canSkip,true)
  assert.match(attempt.title,/another angle or skip/i)
  assert.match(attempt.detail,/blocked twice/)
  take({pose:pose(),coverageDepth:depth(4)})
  const recovered = guide.update(read())!
  assert.equal(recovered.done,true)
  assert.deepEqual(recovered.progress,{target:'wall',state:'support'})
})

test('two unclear depth returns prompt a different view without claiming an obstruction', () => {
  const { take, read, guide } = setup()
  take({pose:pose(6)})
  const target = guide.update(read())!.patch!
  take({pose:pose(.45),coverageDepth:depth(0)})
  take({pose:pose(-.45),coverageDepth:depth(0)})
  const attempt = guide.update(read())!
  assert.deepEqual(attempt.progress,{target:'wall',state:'pending'})
  assert.equal(attempt.done,false)
  assert.equal(attempt.patch,target)
  assert.match(attempt.title,/another angle or skip/i)
  assert.match(attempt.detail,/Depth unclear/)
  guide.next(true)
  assert.notEqual(guide.update(read())!.patch?.key,target.key)
})

test('small foreground offsets need every focused ray before diagnosing a repeated block', () => {
  // Ten centimetres at four metres is inside the coarse-grid tolerance but
  // twice as large as a typical residual for a wall this far away.
  const plane = wall('far')
  const probe = (offset: number, key = 'pin') => {
    const photos = [-.4,.4].map((x,i) => {
      const hit = {u:lens.cx - x*lens.fx/4,v:lens.cy,depthM:4,key:i ? key : 'pin'}
      const meters = new Float32Array(128*96).fill(3.9)
      if (i) meters[48*128+Math.floor(hit.u/5)] = offset
      const grid = coverageDepth({width:128,height:96,meters,registration:'color-frame',intrinsics:lens},lens,hit)
      return {requested:i+2,pose:pose(x),grid,intrinsics:lens}
    })
    return rescanPatches([plane],photos,2,'run',3,pose()).check({
      key:'pin',label:'wall',planeId:plane.id,epoch:2,run:'run',point:plane.pose.position,since:1,need:'frame',
    })
  }
  assert.equal(probe(3.9).repeatedBlock,true)
  for (const result of [probe(0),probe(4),probe(3.9,'other')]) {
    assert.ok(!result.done)
    assert.ok(!result.repeatedBlock)
  }
})

test('revisions never shift a target onto a different wall or an unsupported epoch', () => {
  const { take, read, guide, views } = setup()
  take()
  const want = guide.update(read())!.patch!
  assert.equal(guide.update({...read(), tracking:false})!.patch,undefined)
  assert.equal(guide.update({...read(), patches:undefined})!.patch,undefined)
  for (const other of [wall('other'),wall('wall-a', 0, -4.3),wall('wall-a', 2)]) {
    const changed = guide.update(read([other]))!
    assert.equal(changed.done,false)
    assert.equal(changed.patch,undefined)
    assert.match(changed.title,/changed/)
  }
  assert.equal(guide.update(read([wall('wall-a',0,-4.01)]))!.patch,want)
  assert.equal(views.patches(room,3,'run',5,pose()),undefined)
  assert.equal(views.patches(room,2,'different',5,pose()),undefined)
  const reset = guide.update({...read(), scope:'new', patches:undefined})!
  assert.match(reset.title,/Tracking changed/)
  assert.equal(reset.patch,undefined)
})

test('skip selects another patch, and Find or practice never give a patch task', () => {
  const { take, read, guide } = setup()
  take()
  const first = guide.update(read())!.patch!
  guide.next(true)
  const second = guide.update(read())!.patch!
  assert.notEqual(first.key,second.key)
  assert.deepEqual(guide.update({ ...read(),trackingOnly:true })!.patch,undefined)
  assert.equal(new RescanGuide('walk','lamp').update(read())!.patch,undefined)
})

test('a previously empty guide can discover a new gap when the first usable photo arrives', () => {
  const { take, read, guide } = setup()
  assert.equal(guide.update(read())!.patch,undefined)
  take({pose:pose(6)})
  assert.equal(guide.update(read())!.patch?.planeId,'wall-a')
  take({pose:pose(.4), index: 41})
  const projection = guide.update(read())!
  assert.equal(projection.done,false)
  assert.deepEqual(projection.progress, { target:'wall', state:'pending' })
  assert.equal(projection.patch?.planeId,'wall-a')
  assert.match(projection.detail,/Need side view · Photo 42/)
  take({pose:pose(.41), index: 42})
  assert.equal(guide.update(read())!.done,false)
  take({pose:pose(), index: 43})
  assert.equal(guide.update(read())!.done,true)
  assert.deepEqual(guide.update(read())!.progress, { target:'wall', state:'angles' })
  assert.match(guide.update(read())!.detail,/Photo 44/)
  const another = setup()
  another.take({ coverageDepth:depth(4) })
  assert.equal(another.guide.update(another.read())!.patch,undefined)
})

test('a new measured partition vetoes two projected photos of a farther target including the old anchor', () => {
  const { take, read, guide } = setup()
  take()
  const target = guide.update(read())!.patch
  assert.equal(target?.need,'angle')
  const barrier = wall('partition',0,-2)
  take({pose:pose(.4)})
  const blocked = guide.update(read([...room, barrier]))!
  assert.match(blocked.detail,/View blocked/)
  assert.equal(blocked.done,false)
  assert.equal(blocked.patch,target)
  // Moving the partition just past the new sightline exposes the second
  // view alone. The first camera still sees the partition at x = -.3.
  const half = wall('partition',-1.2,-2)
  const one = guide.update(read([...room,half]))!
  assert.equal(one.evidence,'image')
  assert.equal(one.done,false)
  assert.equal(guide.update(read([...room, wall('partition',0,-6)]))!.done,true)
  assert.equal(guide.update(read([...room, {...barrier, epoch: 1}]))!.done,true)
  assert.deepEqual(guide.update(read([barrier]))!.progress,{target:'wall',state:'changed'})
})

test('a foreground edge in the registered depth cell cannot confirm the wall behind it', () => {
  const { take, read, guide } = setup()
  take({pose:pose(6)})
  assert.equal(guide.update(read())!.patch?.need,'frame')
  const meters = new Float32Array(128*96).fill(4)
  // Every cross straddles an edge. The farthest of the five samples is
  // exactly at the wall, but another sample is three metres closer.
  for (let i=0; i<meters.length; i+=2) meters[i] = 1
  const mixed = coverageDepth({meters,width:128,height:96,registration:'color-frame',intrinsics:lens},lens)!
  assert.ok(mixed.farthest.every(mm => mm === 4000))
  take({coverageDepth:mixed})
  const pending = guide.update(read())!
  assert.equal(pending.done,false)
  assert.match(pending.detail,/Depth unclear/)
  take({pose:pose(.4),coverageDepth:depth(4),index:8})
  const done = guide.update(read())!
  assert.deepEqual(done.progress,{target:'wall',state:'support'})
  assert.match(done.detail,/Photo 9/)
  assert.equal(guide.update({...read(),tracking:false})!.progress,undefined)
})

test('receipt ages and counts are local to the acknowledged run and epoch, including blurry uploads', () => {
  const views = new RoomPhotoViews()
  const empty = {acceptedPhotos:0,lastAcceptedAgeMs:null}
  const photo = {pose:pose(), epoch:2, arRunId:'run', intrinsics:lens}
  views.accept(photo,2,'run',50)
  views.accept({...photo,motionBlurPx:50},2,'run',70)
  views.accept({...photo,epoch:1},2,'run',90)
  assert.deepEqual(views.receipts(2,'run',120),{acceptedPhotos:2,lastAcceptedAgeMs:50})
  assert.deepEqual(views.receipts(3,'run',120),empty)
  assert.deepEqual(views.receipts(2,'other',120),empty)
  views.reset()
  assert.deepEqual(views.receipts(2,'run',120),empty)
})

test('a tile request survives a changing grid origin, ignores other tiles and stops on a map reset', () => {
  const { guide, read } = setup()
  const grid = {
    col0:0, row0:0, cols:2, rows:2, you:{x:1.5,y:1.5,heading:[0,-1] as const},
    tiles:['unseen','unseen','little','seen'] as const,
  }
  const sample = { ...read(), footprint:grid }
  const first = guide.update(sample)!
  assert.deepEqual(first.tile, { col:1, row:0 })
  const grown = { ...grid, col0:-1, cols:3, tiles:['unseen','seen','unseen','unseen','little','seen'] as const }
  const other = { ...sample, footprint:grown, seen:sample.seen + 1 }
  assert.equal(guide.update(other)!.done,false)
  assert.equal(guide.update({ ...other, footprint:{...grown,col0:2} })!.tile,undefined)
  assert.equal(guide.update({ ...other, footprint:{...grown,tiles:['unseen','seen','seen','unseen','little','seen']} })!.done,true)
  const restart = new RescanGuide(sample.scope)
  assert.deepEqual(restart.update(sample)!.tile,first.tile)
  restart.next(true)
  assert.deepEqual(restart.update(sample)!.tile,{col:0,row:0})
  const reset = guide.update({ ...other, scope:'walk-2' })!
  assert.equal(reset.done,false)
  assert.equal(reset.tile,undefined)
})

for (const label of ['wall','ceiling','floor'] as const) {
  test('a new '+label+' requires fresh evidence at one stable patch during camera capture', () => {
    const {take,read,guide} = setup()
    take({coverageDepth:depth(4)})
    const plane = { ...wall('target'), semanticLabel:label }
    const missing = { ...read([]), requested:1, planes:{ floors:1,walls:1,ceilings:1,[label+'s']:0 } }
    assert.equal(guide.update(missing)!.done,false)
    const check = () => guide.update(read([plane]))!
    assert.equal(check().patch?.planeId,'target')
    assert.equal(guide.update(read([{...plane,id:'other'}]))!.done,false)
    take({ pose:pose(6) })
    assert.equal(check().done,false)
    take()
    assert.equal(check().evidence,'image')
    assert.match(guide.update(read([plane],pose(5)))!.title,/Turn/)
    assert.match(guide.update(read([plane],pose(0,-1.2)))!.title,/Return|Turn|Tilt/)
    assert.equal(check().done,false)
    take({pose:pose(.05)})
    assert.equal(check().done,false)
    take({pose:pose(.4)})
    assert.equal(check().evidence,'angles')
    assert.equal(check().done,true)
    take({pose:pose(.4),coverageDepth:depth(4)})
    assert.equal(check().evidence,'depth')
  })
}

test('a door or window is never a wall target, including an opening mapped after the pin', () => {
  for (const label of ['door','window']) {
    const opening = {...wall('opening',-.6,-3.93),semanticLabel:label}
    const { take, read, guide } = setup()
    take({pose:pose(6)})
    const old = guide.update(read())!.patch!
    assert.ok(old.point.x < 0)
    const withOpening = [...room,opening]
    take({pose:pose(),coverageDepth:depth(4)})
    const pending = guide.update(read(withOpening))!
    assert.equal(pending.done,false)
    assert.match(pending.detail,new RegExp(label))
    assert.equal(pending.patch?.key,old.key)
    const { take:seed, read:snapshot, guide:newGuide } = setup()
    seed({pose:pose(6)})
    const fresh = snapshot(withOpening)
    assert.ok(newGuide.update(fresh)!.patch!.point.x > 0)
    assert.ok(fresh.patches!.locate!('wall',0)!.point.x > 0)
    assert.equal(snapshot([...room,{...opening,epoch:1}]).patches!.choose(new Set())?.key,old.key)
  }
})

test('Skip can offer a new spot on the same wall, separate from the original obstruction and old photos', () => {
  const {take,read,guide} = setup()
  take({pose:pose(6)})
  const target = guide.update(read())!.patch!
  for (const x of [-.4,.4]) {
    const grid = depth(4)!
    for (let y=0;y<grid.height;y++) for (let i=0;i<grid.width;i++) {
      if (x + ((i+.5)/grid.width*lens.width-lens.cx)*4/lens.fx < -.15) grid.farthest[y*grid.width+i] = 1500
    }
    take({pose:pose(x),coverageDepth:grid})
  }
  const blocked = guide.update(read())!
  assert.equal(blocked.progress?.repeatedBlock,true)
  assert.equal(blocked.patch?.key,target.key)
  guide.next(true)
  const nearby = guide.update(read())!
  assert.equal(nearby.patch?.planeId,target.planeId)
  assert.notEqual(nearby.patch?.key,target.key)
  assert.equal(nearby.done,false)
  assert.match(nearby.detail,/New wall spot/)
  assert.ok(nearby.patch!.point.x>-.15)
  take({pose:pose(.4),coverageDepth:depth(4),requested:3})
  assert.equal(guide.update(read())!.done,false)
  take({pose:pose(),coverageDepth:depth(4)})
  assert.equal(guide.update(read())!.done,false,'a coarse grid cannot confirm the new spot')
  take({pose:pose(.4)})
  take({pose:pose(-.4)})
  assert.equal(guide.update(read())!.done,false,'two projections cannot stand in for registered evidence')
})

test('no visible wall across a pan requests a map check without confirming any patch', () => {
  const {take,read,guide} = setup()
  take({pose:pose(6)})
  const original = guide.update(read())!.patch!
  for (const x of [-.4,.4]) take({pose:pose(x),coverageDepth:depth(1)})
  take({pose:{position:pose().position,rotation:{x:0,y:1,z:0,w:0}},coverageDepth:depth(1)})
  assert.equal(guide.update(read())!.patch,original)
  guide.next(true)
  const paused = guide.update(read())!
  assert.equal(paused.done,false)
  assert.equal(paused.patch,undefined)
  assert.match(paused.title,/room map/)
  assert.equal(paused.progress?.state,'pending')
  guide.next(true)
  assert.notEqual(guide.update(read())!.patch?.key,original.key)
})

test('the map check explains nearer depth only with two complete focused views and lets Skip try a clear spot', () => {
  const {take,read,guide} = setup()
  take({pose:pose(6)})
  const first = guide.update(read())!.patch!
  for (const x of [-.4,.4]) {
    const hit = {u:lens.cx+(first.point.x-x)*lens.fx/4, v:lens.cy-first.point.y*lens.fy/4, depthM:4, key:first.key}
    const grid = coverageDepth({width:128,height:96,meters:new Float32Array(128*96).fill(2),
      registration:'color-frame',intrinsics:lens}, lens, hit)
    take({pose:pose(x),coverageDepth:grid})
  }
  take({pose:{position:pose().position,rotation:{x:0,y:1,z:0,w:0}},coverageDepth:depth(1)})
  assert.equal(guide.update(read())!.patch,first)
  guide.next(true)
  const check = guide.update(read())!
  assert.match(check.title,/tilt up.*skip/i)
  assert.match(check.detail,/Skipped.*short of/)
  assert.equal(check.done,false)
  assert.equal(check.canSkip,true)
  assert.equal(check.evidence,undefined)
  take({coverageDepth:depth(4)})
  assert.equal(guide.update(read())!.patch,undefined,'a pan alone must not change the goal')
  guide.next(true)
  const next = guide.update(read())!
  assert.equal(next.patch?.nearby,true)
  assert.notEqual(next.patch!.key,first.key)
  assert.ok(next.patch!.since>=5)
  assert.equal(next.done,false)
  assert.equal(next.evidence,undefined)
  take({coverageDepth:depth(4)})
  assert.equal(guide.update(read())!.done,false,'coarse depth cannot confirm the replacement pin')
})

test('unfocused, missing, repeated or misregistered depth never diagnoses a wall offset', () => {
  const plane = room[0]!
  const pin = {key:'pin',label:'wall',planeId:plane.id,epoch:2,run:'run',point:plane.pose.position,since:1,need:'frame' as const}
  function probe(defect: 'hole'|'coarse'|'wrong-pixel'|'duplicate'|'single-angle'|'stale'|'wrong-key') {
    const photos = [-.4,defect==='single-angle' ? -.39 : .4].map((x,i) => {
      const hit = {u:lens.cx-x*lens.fx/4,v:lens.cy,depthM:4,key:'pin'}
      const meters = new Float32Array(128*96).fill(2)
      if (i && defect==='hole') meters[48*128+Math.floor(hit.u/5)] = 0
      if (i && defect==='wrong-pixel') hit.u += 8
      if (i && defect==='wrong-key') hit.key = 'other'
      const grid = coverageDepth({width:128,height:96,meters,registration:'color-frame',intrinsics:lens},lens,
        i && defect==='coarse' ? undefined : hit)
      const requested = i && defect==='stale' ? 1 : defect==='duplicate' ? 2 : i+2
      return {requested,pose:pose(x),grid,intrinsics:lens}
    })
    const pan = {pose:{position:pose().position,rotation:{x:0,y:1,z:0,w:0}},requested:4,grid:depth(1),intrinsics:lens}
    return rescanPatches(room,[...photos,pan],2,'run',4,pose()).nearby!(pin,new Set([pin.key]))
  }
  for (const defect of ['hole','coarse','wrong-pixel','duplicate','single-angle','stale','wrong-key'] as const)
    assert.equal(probe(defect),'check-map',defect)
})

test('aim pins the nearest mapped point on the optical axis and requires a later acknowledgement', () => {
  const near = wall('nearest',0,-2)
  const far = wall('far')
  const prior = { pose:pose(.27), intrinsics:lens, requested:4, grid:depth(2) }
  const source = rescanPatches([far,near],[prior],2,'run',4,pose(.27))
  const target = source.aim!('wall',3)!
  assert.equal(target.planeId,'nearest')
  assert.equal(target.since,4)
  assert.deepEqual(target.point,{x:.27,y:0,z:-2})
  assert.ok(!source.check(target).done)
  const other = rescanPatches([far,near],[prior],2,'run',4,pose(-.27)).aim!('wall',4)!
  assert.notEqual(other.key,target.key)
  const coarse = { ...prior, requested:5 }
  assert.ok(!rescanPatches([far,near],[coarse],2,'run',5,pose()).check(target).done)
  const grid = coverageDepth({width:128,height:96,meters:new Float32Array(128*96).fill(2),
    registration:'color-frame',intrinsics:lens},lens,{u:lens.cx,v:lens.cy,depthM:2,key:target.key})
  const fresh = { ...coarse, grid }
  assert.equal(rescanPatches([far,near],[prior,fresh],2,'run',5,pose()).check(target).evidence,'depth')
  assert.ok(rescanPatches([far],[fresh],2,'run',5,pose()).check(target).changed)
})

test('an explicit aim never substitutes another patch beyond a gap, an opening or another surface', () => {
  const aim = (planes:ScenePlane[], camera:ReturnType<typeof pose>|null = pose()) =>
    rescanPatches(planes,[],2,'run',1,camera).aim!('wall',1)
  assert.equal(aim(room,null),undefined)
  assert.equal(aim(room,pose(3)),undefined)
  assert.equal(aim(room,pose(NaN)),undefined)
  assert.equal(aim([wall('behind',0,2)]),undefined)
  assert.equal(aim([{...wall('stale'),epoch:1}]),undefined)
  for (const semanticLabel of ['shelf','door','window','table','picture']) {
    assert.equal(aim([...room,{ ...wall('closer',0,-2),semanticLabel }]),undefined)
  }
  assert.equal(aim([...room,{...wall('opening',0,-4.08),semanticLabel:'window'}]),undefined)
  assert.equal(aim([...room,{...wall('previous',0,-2),epoch:1}])?.planeId,room[0].id)
})

test('the aimed surface follows the camera pitch for both floor and ceiling', () => {
  for (const sign of [-1,1]) {
    const label = sign > 0 ? 'ceiling' : 'floor'
    const surface = { ...wall(label), semanticLabel:label, pose:{...pose(),position:{x:0,y:sign*2,z:0}} }
    const camera = { ...pose(), rotation:{x:sign*Math.SQRT1_2,y:0,z:0,w:Math.SQRT1_2} }
    const source = rescanPatches([...room,surface],[],2,'run',1,camera)
    assert.equal(source.aim!('wall',1),undefined)
    const target = source.aim!(label,1)!
    assert.equal(target.label,label)
    assert.ok(Math.abs(target.point.y-sign*2)<1e-9 && Math.abs(target.point.z)<1e-9)
  }
})

test('a narrow exposed strip is a planning hint after Skip and still needs a new 25-ray photo', () => {
  const plane = room[0]!
  const pin = { key:'pin',label:'wall',planeId:plane.id,epoch:2,run:'run',
    point:{x:-.6,y:.6,z:-4},since:1,need:'frame' as const }
  const propose = (count:number, hole = false, mm = 4000) => {
    const grid = depth(1)!
    for (let y=12;y<12+count;y++) grid.farthest[y*grid.width+18] = mm
    if (hole) grid.farthest[15*grid.width+18] = 0
    const photo = {pose:pose(),grid,intrinsics:lens,requested:2}
    const source = rescanPatches(room,[photo],2,'run',2,pose())
    return source.nearby!(pin,new Set([pin.key]))
  }
  // A short edge, broken run or consistently nearer object cannot nominate a spot.
  assert.equal(propose(6),undefined)
  assert.equal(propose(8,true),undefined)
  assert.equal(propose(7,false,3940),undefined)
  const spot = propose(7)
  assert.ok(spot && typeof spot !== 'string' && spot.nearby)
  assert.ok(spot.point.x>0)
  assert.notEqual(spot.key,pin.key)
  const hit = {u:lens.cx+spot.point.x*lens.fx/4,v:lens.cy-spot.point.y*lens.fy/4,depthM:4,key:spot.key}
  const probe = (requested:number, key:string, value:number) => {
    const meters = new Float32Array(128*96).fill(4)
    meters[(Math.floor(hit.v/5)+2)*128+Math.floor(hit.u/5)-2] = value
    const grid = coverageDepth({width:128,height:96,meters,registration:'color-frame',intrinsics:lens},lens,{...hit,key})
    const photo = {pose:pose(),grid,intrinsics:lens,requested}
    return rescanPatches(room,[photo],2,'run',3,pose()).check(spot)
  }
  assert.ok(!probe(2,spot.key,4).done)
  assert.ok(!probe(3,pin.key,4).done)
  assert.ok(!probe(3,spot.key,0).done)
  assert.ok(!probe(3,spot.key,1).done)
  assert.equal(probe(3,spot.key,4).evidence,'depth')
})

test('guide prioritizes a coherent 50 mm mismatch and requires fresh side-on depth within 30 mm', () => {
  const source = rescanPatches(room,[{pose:pose(),intrinsics:lens,requested:1,grid:depth(4.05)}],2,'run',1,pose())
  const patch = source.choose(new Set())!
  assert.equal(patch.fitReview,true)
  const current = {pose:pose(),intrinsics:lens,requested:2,grid:depth(4.05)}
  const older = {...current,requested:1,grid:depth(4)}
  const propose = (n:number, frames: typeof current[]) => rescanPatches(room,frames,2,'run',n,pose()).choose(new Set())
  assert.ok(propose(3,[current,older])?.fitReview)
  assert.ok(!propose(4,[current])?.fitReview)
  assert.ok(!propose(3,[current,{...older,requested:3}])?.fitReview)
  const initial: GuideSample = {scope:'walk',captureIndex:1,requested:1,tracking:true,tags:[],seen:1,patches:source}
  const retry = RescanGuide.pin(initial,patch).retry({...initial,requested:2})!.markedSpot()!
  assert.equal(retry.need,'angle')
  assert.deepEqual(retry.origin,patch.origin)
  assert.equal(retry.since,2)
  assert.equal(patch.label,'wall')
  assert.match(source.check(patch).detail,/Check depth from the side/)
  const x = .45
  function check(z:number, shift=x, key=patch.key, requested=2) {
    const grid = coverageDepth({meters:new Float32Array(128*96).fill(z),width:128,height:96,
      registration:'color-frame',intrinsics:lens},lens,{
      key,u:320+480*(patch.point.x-shift)/4, v:240-480*patch.point.y/4,depthM:4,
    })!
    return rescanPatches(room,[{pose:pose(shift),intrinsics:lens,requested,grid}],2,'run',2,pose(shift)).check(patch)
  }
  assert.ok(!check(4.05).done)
  assert.ok(!check(4.035).done)
  assert.ok(!check(4,0).done)
  assert.ok(!check(4,x,'other').done)
  assert.ok(!check(4,x,patch.key,1).done)
  assert.ok(!rescanPatches(room,[{pose:pose(x),intrinsics:lens,grid:depth(4),requested:2}],2,'run',2,pose(x)).check(patch).done)
  assert.equal(check(4.01).evidence,'depth')
  assert.equal(rescanPatches([wall('wall-a',0,-4.04)],[],2,'run',2,pose(x)).check(patch).changed,true)
  assert.ok(!rescanPatches(room,[{pose:pose(),intrinsics:lens,requested:1,grid:depth(4.02)}],2,'run',1,pose()).choose(new Set())?.fitReview)
})
