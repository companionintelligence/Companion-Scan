import assert from 'node:assert/strict'
import test from 'node:test'
import { edits, validate, destination, disclosure } from './plan.mjs'

test('all three stories run exactly 15 seconds with the sample label and CTA', () => {
  validate(edits)
  assert.equal(disclosure, 'SAMPLE SCENE')
  assert.equal(destination, 'ci.computer/scan')
})
for (const [name, change] of [
  ['omitted story', (cuts) => cuts.pop()],
  ['single-frame drift', (cuts) => cuts[0].shots[0][3]++],
  ['captions too long', (cuts) => (cuts[1].shots[1][2] = 'a'.repeat(25))],
  ['invalid caption layout', (cuts) => (cuts[1].shots[0][2] = 'one\ntwo\nthree')],
  ['unvetted plate', (cuts) => (cuts[0].shots[1][1] = '../personal')],
  ['wrong evidence', (cuts) => (cuts[0].shots[1][1] = 'clients')],
  ['missing end card', (cuts) => cuts[2].shots.pop()],
  ['incorrect scoped client', (cuts) => (cuts[2].shots[3][2] = 'Use ChatGPT\ntoday.')],
  ['premature release in a spoken override', (cuts) => (cuts[2].shots[3][4] = 'Available now!')],
  ['duplicate key', (cuts) => (cuts[0].shots[1][0] = cuts[0].shots[0][0])],
])
  test('reject ' + name, () => {
    const copy = structuredClone(edits)
    change(copy)
    assert.throws(() => validate(copy), assert.AssertionError)
  })
