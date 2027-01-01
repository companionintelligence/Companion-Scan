import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Group, PlaneGeometry, Mesh, Points, BufferGeometry, Float32BufferAttribute } from 'three'
import { fitSource, type FitScan } from '../../../src/viewer/fit-source.ts'

function scene() {
  const root = new Group()
  root.position.set(100, 80, -50)
  root.rotation.y = 1
  const wall = new Mesh(new PlaneGeometry(4, 6))
  wall.position.y = 2
  wall.userData = { type: 'xr_plane', semanticLabel: 'wall' }
  const floor = new Mesh(new PlaneGeometry(4, 3))
  floor.rotateX(-Math.PI / 2)
  floor.userData = { type: 'xr_plane', semanticLabel: 'floor' }
  const ceiling = floor.clone()
  ceiling.userData = { type: 'xr_plane', semanticLabel: 'ceiling' }
  ceiling.position.y = 3
  const cloud = new Points(new BufferGeometry().setAttribute('position',
    new Float32BufferAttribute([0, 0, 0, 0, 1, 0, 0, 2, 0], 3)))
  cloud.userData = { source: 'registered depth' }
  root.add(wall, floor, ceiling, cloud)
  const scan: FitScan = { root, manifest: { scaleKind: 'metric' }, layerNodes: new Map([
    ['floor', new Set([wall, floor, ceiling])],
  ]), points: [cloud] }
  return { scan, cloud, wall, ceiling }
}

test('bounds wall analysis to one horizontal storey without altering source geometry', () => {
  const { scan, wall } = scene()
  const result = fitSource(scan)
  assert.ok('surfaces' in result)
  const triangles = result.surfaces.find(s => s.label === 'wall')!.triangles
  const heights = triangles.flat().map(p => p[1])
  assert.ok(Math.abs(Math.min(...heights)) < 1e-9)
  assert.ok(Math.abs(Math.max(...heights) - 3) < 1e-9)
  const area = triangles.reduce((sum, [a,b,c]) => sum +
    Math.abs((b[0]-a[0]) * (c[1]-a[1]) - (c[0]-a[0]) * (b[1]-a[1])) / 2, 0)
  assert.ok(Math.abs(area - 12) < 1e-9)
  assert.match(result.source, /walls limited to room height/)
  assert.equal(wall.geometry.parameters.height, 6)
})

test('leaves walls untouched when a ceiling slopes or lacks a measurement', () => {
  const { scan, ceiling } = scene()
  ceiling.rotateX(.1)
  for (const withCeiling of [true, false]) {
    if (!withCeiling) scan.layerNodes.get('floor')!.delete(ceiling)
    const result = fitSource(scan)
    assert.ok('surfaces' in result)
    assert.equal(result.source, 'Registered depth')
    const wall = result.surfaces.find(s => s.label === 'wall')!
    assert.ok(Math.abs(Math.max(...wall.triangles.flat().map(p => p[1])) - 5) < 1e-9)
  }
})

test('samples the entire underlying cloud, excluding low confidence, proxies and mixed epochs', () => {
  const { scan, cloud } = scene()
  cloud.geometry.setDrawRange(0, 1)
  cloud.geometry.setAttribute('_confidence', new Float32BufferAttribute([0, .5, 1], 1))
  const result = fitSource(scan)
  assert.ok('points' in result)
  assert.deepEqual(result.points.map(p => Math.round(p[1])), [1, 2])
  cloud.userData = { type: 'box' }
  assert.ok('reason' in fitSource(scan))
  cloud.userData = { type: 'slam_feature_points' }
  cloud.geometry.setAttribute('_frame_epoch', new Float32BufferAttribute([0, 1, 1], 1))
  assert.ok('reason' in fitSource(scan))
})

test('a resized scan, missing units or a reset cannot report a metric fit', () => {
  const { scan } = scene()
  scan.root.scale.set(1, 2, 1)
  assert.ok('reason' in fitSource(scan))
  scan.root.scale.set(1, 1, 1)
  scan.root.userData.frameEpochs = { mixedEpochs: true }
  assert.ok('reason' in fitSource(scan))
  scan.root.userData = {}
  scan.manifest = {}
  assert.ok('reason' in fitSource(scan))
})

test('person captures cannot be inspected even with valid room layers and scale', () => {
  const { scan } = scene()
  scan.manifest.source = 'person-capture'
  assert.deepEqual(fitSource(scan), { reason: 'Surface check is for room scans only.' })
})

test('samples referenced positions once even when the renderer limits the draw range', () => {
  const {scan, cloud} = scene()
  cloud.geometry.setIndex([2,0,2])
  cloud.geometry.setDrawRange(0,1)
  const source = fitSource(scan)
  assert.ok('points' in source)
  assert.deepEqual(source.points.map(p => Math.round(p[1])).sort(), [0,2])
  cloud.geometry.setIndex([2,0,99])
  assert.ok('reason' in fitSource(scan))
})

test('split checks retain scale and epoch guards, including hoisted geometry', () => {
  const {scan, wall, cloud} = scene()
  scan.manifest.scaleMode = 'absolute-ready'
  assert.ok('reason' in fitSource(scan))
  delete scan.manifest.scaleMode
  wall.userData.frameEpoch = 1
  cloud.userData.frameEpoch = 0
  assert.ok('reason' in fitSource(scan))
  const parent = new Group()
  parent.userData = {type:'xr_mesh', epoch:0}
  const mesh = new Mesh(new PlaneGeometry(3,2))
  parent.add(mesh)
  scan.root.add(parent)
  scan.layerNodes.set('mesh',new Set([mesh]))
  scan.points = []
  assert.ok('reason' in fitSource(scan))
})
