import test from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three'
import { collectFocus, turnHint } from '../../../src/ui/companion-focus.ts'
import { ArMarkLayout, type ArThing } from '../../../src/ui/ar-marks.ts'

test('only focused dots and members of drawn groups survive HUD clipping', () => {
  const visible = new Set(['stale'])
  const focused = new Set(['dot', 'chair', 'chair2', 'covered', 'edge'])
  const tag = (key: string, x: number): ArThing => ({
    key, x, y: 300, distance: 2, name: key, unsure: false, hollow: false, foundAt: 10,
  })
  const { dots, bubbles } = new ArMarkLayout().layout([
    tag('dot', 30), tag('chair', 180), tag('lamp', 184), tag('chair2', 182), tag('covered', 340), tag('edge', 399),
  ], { width: 400, height: 800, avoid: [{ left: 320, top: 250, right: 370, bottom: 350 }] }, 10)
  assert.equal(bubbles.length, 1)
  collectFocus(visible, focused, dots, bubbles)
  assert.deepEqual(visible, new Set(['dot', 'chair', 'chair2']))
  collectFocus(visible, focused, [], [])
  assert.equal(visible.size, 0)
})

test('turns use the current camera axes even for points behind the lens', () => {
  const camera = new PerspectiveCamera(60, .5)
  const lens = camera.projectionMatrix.elements
  assert.equal(turnHint(-2, 0, -1, lens), 'Turn left slowly')
  assert.equal(turnHint(2, 0, -1, lens), 'Turn right slowly')
  assert.equal(turnHint(-2, 0, 1, lens), 'Turn left slowly')
  assert.equal(turnHint(2, 0, 1, lens), 'Turn right slowly')
  assert.equal(turnHint(.01, 0, 2, lens), 'Turn around slowly')
  assert.equal(turnHint(-.01, 0, 2, lens), 'Turn around slowly')
  assert.equal(turnHint(0, 1, -1, lens), 'Tilt up slowly')
  assert.equal(turnHint(0, -1, -1, lens), 'Tilt down slowly')
  camera.rotation.y = Math.PI / 2
  camera.updateMatrixWorld()
  const point = new Vector3(0, 0, -1).applyMatrix4(camera.matrixWorldInverse)
  assert.equal(turnHint(point.x, point.y, point.z, lens), 'Turn right slowly')
})

test('ambiguous or unusable bearings fall back to the list, including an off-axis image centre', () => {
  const lens = new PerspectiveCamera(60, .5).projectionMatrix.elements
  assert.equal(turnHint(0, 0, -1, lens), undefined)
  assert.equal(turnHint(.01, 0, 0, lens), undefined)
  assert.equal(turnHint(NaN, 0, -1, lens), undefined)
  lens[8] = .35
  assert.equal(turnHint(.35 / lens[0], 0, -1, lens), undefined)
  assert.equal(turnHint(0, 0, -1, lens), 'Turn left slowly')
})
