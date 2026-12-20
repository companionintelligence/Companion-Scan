import assert from 'node:assert/strict'
import { test } from 'node:test'
import { centeredTag, walkFocus } from '../../../src/ar/walk-focus.ts'
import { conversationLines } from '../../../src/ar/xr-conversation.ts'
import type { WalkTag } from '../../../src/ar/walk-tags.ts'

const view = { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
const cup: WalkTag = { key: '1', name: 'Cup', unsure: false, pinned: false, point: { x: 0, y: 1, z: -1 } }
const other: WalkTag = { ...cup, key: '2', name: 'Book', point: { x: 1, y: 1, z: 0 } }

test('one clear centered tag follows the camera, including orientation and lost or ambiguous tracking', () => {
  assert.equal(centeredTag([cup, other], view), cup)
  const sideways = { ...view, rotation: { x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } }
  assert.equal(centeredTag([cup, other], sideways), other)
  assert.equal(centeredTag([cup, { ...other, point: { x: .1, y: 1, z: -4 } }], view), undefined)
  assert.equal(centeredTag([{ ...cup, unsure: true }], view), undefined)
  assert.equal(centeredTag([{ ...cup, point: { x: 0, y: 1, z: 1 } }], view), undefined)
  assert.equal(centeredTag([cup], { ...view, rotation: { ...view.rotation, w: 0 } }), undefined)
})

test('user declaration requires that same selection and expires with its walk, tag or frame', () => {
  let tags = [cup, other]
  let frame: string | undefined = 'one'
  const focus = walkFocus(() => frame, () => tags, () => view)
  focus.hold(cup.key)
  assert.deepEqual(focus.snapshot().spatial, { lookingAt: 'cup' })
  focus.select(cup.key)
  focus.hold(other.key)
  assert.deepEqual(focus.snapshot().spatial, { lookingAt: 'cup', selected: 'cup' })
  focus.hold(cup.key)
  focus.select(other.key)
  assert.deepEqual(focus.snapshot().spatial, { lookingAt: 'cup', selected: 'book', held: 'cup' })
  tags = [other]
  assert.deepEqual(focus.snapshot().spatial, { selected: 'book' })
  tags = [cup, other]
  focus.hold(other.key)
  frame = 'two'
  assert.deepEqual(focus.snapshot().spatial, { lookingAt: 'cup' })
  tags = tags.map(tag => ({ ...tag, highlighted: true }))
  assert.deepEqual(focus.snapshot().spatial, { lookingAt: 'cup' })
  tags = tags.slice(0, 1)
  focus.hold(cup.key)
  assert.deepEqual(focus.snapshot().spatial, { lookingAt: 'cup', selected: 'cup', held: 'cup' })
  focus.release()
  assert.deepEqual(focus.snapshot().spatial, { lookingAt: 'cup', selected: 'cup' })
  focus.hold(cup.key)
  focus.trackingLost()
  assert.equal(focus.snapshot().spatial.held, undefined)
  focus.hold(cup.key)
  tags = [{ ...cup, name: 'Lamp' }]
  assert.equal(focus.snapshot().spatial.held, undefined)
  frame = undefined
  assert.deepEqual(focus.snapshot().spatial, {})
})

test('long dictated words and multi-page replies stay reviewable without truncation', () => {
  const phrase = 'Inspect ' + '📦'.repeat(100) + ' shelf before moving the boxes'
  const lines = conversationLines(phrase, line => line.length <= 22)
  assert.ok(lines.length > 5)
  assert.ok(lines.every(line => line.length <= 22 && !/[\ud800-\udfff]/u.test(line)))
  assert.equal(lines.join('').replaceAll(' ', ''), phrase.replaceAll(' ', ''))
})
