import test from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4 } from 'three'
import { evaluateFit, type FitPoint, type FitSurface } from '../../../src/shared/surface-fit.ts'
import { DESIGN_BYTE_LIMIT, designSurfaces } from '../../../src/viewer/fit-design.ts'

const wall: FitSurface = {id:'a',label:'wall',triangles:[
  [[0,0,0],[1,0,0],[1,1,0]], [[0,0,0],[1,1,0],[0,1,0]],
]}
const grid = Array.from({length:51*51},(_,n):FitPoint => [n%51/50, Math.floor(n/51)/50, 0])
const fit = (points:FitPoint[], toleranceM=.03) => evaluateFit({surfaces:[wall],points,toleranceM})

test('a supported wall, a 50 mm discrepancy and an unobserved patch give distinct results', () => {
  const good = fit(grid)
  assert.equal(good.next,null)
  const gap = fit(grid.filter(p=>p[0]<.7))
  assert.equal(gap.observation.within,gap.observation.count)
  assert.ok(gap.next && gap.next.point[0] > .99 && gap.next.state === 'unsupported')
  const shifted = grid.map(([x,y]):FitPoint=>[x,y,.05])
  const strict = fit(shifted)
  assert.equal(strict.observation.within,0)
  assert.equal(strict.model.within,0)
  assert.ok(Math.abs(strict.observation.p95M!-.05)<1e-8)
  const loose = fit(shifted,.075)
  assert.equal(loose.next,null)
  assert.deepEqual(strict.samples.map(x=>x.point),loose.samples.map(x=>x.point))
  assert.equal(fit([...grid,[.3,.2,.1]]).next?.state,'deviation')
})
test('sampler is bounded, deterministic and does not mutate the input', () => {
  const many = [...grid,...grid,...grid]
  const before = structuredClone(many)
  const first = fit(many)
  assert.equal(first.observation.count,6000)
  assert.equal(first.model.count,400)
  assert.deepEqual(fit(many),first)
  assert.deepEqual(many,before)
  assert.throws(()=>fit([[NaN,0,0]]))
  assert.throws(()=>fit([], .03))
  assert.throws(()=>fit(grid, .3))
  assert.throws(()=>evaluateFit({surfaces:[wall,wall],points:grid,toleranceM:.05}))
})
const vertices='v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n'
test('design reader retains metric triangles and applies a single explicit transform', () => {
  const draft=designSurfaces('mtllib https://example.org/a\n# example\n'+vertices+
    'g private-name\nf -4 -3 -2\no other\nf 1/2/3 3/4/5 4/5/6',new Matrix4().makeTranslation(2,3,4))
  assert.equal(draft.length,2)
  assert.deepEqual(draft[0]!.triangles[0],[[2,3,4],[3,3,4],[3,4,4]])
  assert.deepEqual(draft[1]!.triangles[0],[[2,3,4],[3,4,4],[2,4,4]])
  assert.doesNotMatch(JSON.stringify(draft),/private|other|example/)
})
test('design reader refuses invalid, collapsed, oversized or untriangulated inputs', () => {
  for (const f of ['','v NaN 1 0','f 1 2 9','f 1 1 3','f 0 1 2','f 1 2 3 4','call linked.obj','f 1 2 3\n'.repeat(4097),'#'.repeat(DESIGN_BYTE_LIMIT)])
    assert.throws(()=>designSurfaces(vertices+f,new Matrix4()))
})
