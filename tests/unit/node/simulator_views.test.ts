import assert from 'node:assert/strict'
import test from 'node:test'
import { comparePixels, projectView, distinctView, neighbours, supportingViews } from '../../../scripts/lib/simulator-view.mjs'

const w = 8, h = 6
const camera = (cx = 4, x = 0) => ({
  w, h, cx, cy: 3, fx: 4, fy: 4, position: [x, 0, 0],
  transform: [[1, 0, 0, x], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
  depth: new Float32Array(w * h).fill(2),
})
const source = (cx = 4, x = 0) => ({ ...camera(cx, x), rgb: Buffer.alloc(w * h * 3, 17) })

test('different eye centres leave visible wall pixels off the edge of a single photo', () => {
  const eye = camera(2, .5)
  const first = source()
  for (let i = 0; i < w * h; ++i) first.rgb[3 * i] = i
  const missing = projectView(eye, [first])
  assert.equal(missing.mask.filter(Boolean).length, 5 * h)
  assert.equal(missing.rgb[0], 3) // baseline/Z = 1 pixel, plus two pixels of optical centre
  const other = source(2, .5)
  other.rgb.fill(200)
  const recovered = projectView(eye, [first, other])
  assert.equal(recovered.rgb[0], 3, 'a fallback may not dilute an existing sharp crop')
  assert.equal(recovered.rgb[3 * 7], 200)
  assert.equal(recovered.mask.filter(Boolean).length, w * h)
})

test('depth discontinuities cannot smear foreground colour into background or fill holes in the mesh', () => {
  const src = source(4.5)
  const eye = camera()
  eye.depth[2] = Infinity
  src.rgb.fill(255, 0, 3)
  src.depth[0] = .9
  src.depth.fill(.8, 3, 5)
  const view = projectView(eye, [src])
  assert.equal(view.rgb[0], 17)
  assert.equal(view.mask[0], 1)
  assert.equal(view.mask[2], 0)
  assert.equal(view.mask[3], 0)
  assert.equal(view.mask[1], 1)
})

test('compare on common rays and count wrong additions, holes and missing geometry separately', () => {
  const eye = camera()
  eye.depth[0] = Infinity
  const a = source(), b = source()
  a.depth[1] = a.depth[2] = b.depth[3] = Infinity
  b.rgb.fill(250, 6, 9)
  const result = comparePixels(eye, projectView(eye, [a]), projectView(eye, [b]), a.rgb)
  assert.equal(result.rays, w * h - 1)
  assert.equal(result.added, 2)
  assert.equal(result.addedBad, 1)
  assert.equal(result.lost, 1)
  assert.equal(result.common, w * h - 4)
  assert.equal(result.commonAfter, 0)
  assert.equal(result.commonBefore, 0)
})

test('the reverse side of a sheet at the same depth cannot supply colour', () => {
  const reverse = source()
  reverse.transform = [[-1, 0, 0, 0], [0, 1, 0, 0], [0, 0, -1, -4], [0, 0, 0, 1]]
  reverse.position[2] = -4
  const result = projectView(camera(), [reverse])
  assert.equal(result.mask.some(Boolean), false)
})

test('a return pass excludes translated near-duplicates and equivalent quaternions before choosing views', () => {
  const target = { ...camera(), rotation: [0, 0, 0, 1] }
  const one = { ...source(4, .19), rotation: [0, 0, 0, -1] }
  const two = { ...source(4, .21), rotation: [0, 0, 0, 1] }
  const theta = Math.PI / 10
  const three = { ...source(), rotation: [0, Math.sin(theta), 0, Math.cos(theta)],
    transform: [[Math.cos(2 * theta), 0, Math.sin(2 * theta), 0], [0, 1, 0, 0],
      [-Math.sin(2 * theta), 0, Math.cos(2 * theta), 0], [0, 0, 0, 1]] }
  const views = [three, one, two].filter(view => distinctView(view, target))
  assert.deepEqual(views, [three, two])
  assert.deepEqual(neighbours(target, views), [two, three])
})

test('a large change in viewing angle requires independent confirmation of a missing patch', () => {
  const target = camera()
  const blank = source()
  blank.depth.fill(Infinity)
  const left = source(4, -.71)
  left.rgb.fill(180)
  const right = source(4, .71)
  const middle = 3 * w + 4
  assert.equal(projectView(target, [blank, left]).mask[middle], 0)
  assert.equal(projectView(target, [blank, left, left]).mask[middle], 0)
  assert.equal(projectView(target, [blank, left, right]).mask[middle], 0)
  right.rgb.fill(175)
  const supported = projectView(target, [blank, left, right])
  assert.equal(supported.mask[middle], 1)
  assert.equal(supported.rgb[3 * middle], 180)
})

test('neighbour selection looks for projected gaps, not repeated crops of the same field', () => {
  const target = camera()
  const first = source()
  first.depth.fill(Infinity, 2 * w)
  const redundant = { ...first, position: [0, 0, 0] }
  const useful = source()
  const selected = supportingViews(target, [first, redundant, useful], projectView(target, [first]))
  assert.deepEqual(selected, [first, useful])
})

test('prefer an aligned ray to a translated crop at similar range with equal visible support', () => {
  const eye = camera(), gap = source()
  gap.depth[3 * w + 4] = Infinity
  const lateral = source(4, .29)
  const axial = source()
  axial.position[2] = axial.transform[2]![3] = .32
  axial.depth.fill(2.32)
  const first = projectView(eye, [gap])
  // The nearer camera is offset sideways. A sparse test of projection
  // support can favor the sharper on-axis photo even at greater range.
  const order = supportingViews(eye, [gap, lateral, axial], first)
  assert.equal(order[1], axial)
})

test('reject accidental single-pixel agreement between oblique photos', () => {
  const target = camera(), gap = source()
  gap.depth.fill(Infinity)
  const left = source(4, -.5), right = source(4, .5)
  const middle = 3 * w + 4
  // At Z=2 these positions shift the sample by one pixel each.
  right.rgb.fill(210)
  right.rgb.fill(17, 3 * (middle - 1), 3 * middle)
  const isolated = projectView(target, [gap, left, right])
  assert.equal(isolated.mask[middle], 0)
  assert.equal(isolated.rgb[3 * middle], 0)
  right.rgb.fill(17, 3 * (middle - 2), 3 * (middle + 1))
  assert.equal(projectView(target, [gap, left, right]).mask[middle], 1)
})

test('a late on-axis view can correct an oblique fill without repainting a primary sample', () => {
  const target = camera(), first = source(), left = source(4, -.5), right = source(4, .5)
  first.depth.fill(Infinity, 1)
  left.rgb.fill(180)
  right.rgb.fill(181)
  const centre = 3 * w + 4
  const direct = source()
  direct.rgb.fill(50)
  // The slanted views agree on a foreground colour the mesh can’t disambiguate.
  // A pixel seen along the target ray supplies stronger evidence.
  const slanted = projectView(target, [first, left, right])
  assert.equal(slanted.rgb[3 * centre], 180)
  for (const extras of [[left, right, direct], [direct, left, right]]) {
    const repaired = projectView(target, [first, ...extras])
    assert.equal(repaired.rgb[0], 17)
    assert.equal(repaired.rgb[3 * centre], 50)
    assert.equal(repaired.mask[centre], 1)
  }
})

test('a four-degree fallback needs confirmation and cannot displace a direct sample', () => {
  const target = camera(), gap = source(), centre = 3 * w + 4
  gap.depth.fill(Infinity)
  const lateral = source(4, .14), other = source(4, -.14)
  assert.equal(projectView(target, [gap, lateral]).mask[centre], 0)
  assert.equal(projectView(target, [gap, lateral, other]).mask[centre], 1)
  const near = source(4, .07), direct = source()
  direct.rgb.fill(70)
  for (const extras of [[near, direct, lateral, other], [direct, near, lateral, other]]) {
    assert.equal(projectView(target, [gap, ...extras]).rgb[3 * centre], 70)
  }
  assert.equal(projectView(target, [lateral, near, direct]).rgb[3 * centre], 17,
    'the first photo is immutable even when a better aligned source exists')
  direct.depth[centre] = .6
  assert.equal(projectView(target, [gap, near, direct]).rgb[3 * centre], 17,
    'a direct ray blocked by foreground geometry cannot replace a fill')
})
