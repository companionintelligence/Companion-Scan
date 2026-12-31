import assert from 'node:assert/strict'
import { test } from 'node:test'
import { centeredTag, pinches, walkFocus } from '../../../src/ar/walk-focus.ts'
import { connectConversation, conversationLines } from '../../../src/ar/xr-conversation.ts'
import type { WalkTag } from '../../../src/ar/walk-tags.ts'

const view = { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
const cup: WalkTag = { key: '1', name: 'Cup', unsure: false, pinned: false, point: { x: 0, y: 1, z: -1 } }
const other: WalkTag = { ...cup, key: '2', name: 'Book', point: { x: 1, y: 1, z: 0 } }

test('only fresh finger joints provide a pinch, never a trigger or a lost hand', () => {
  const hands = [{ handedness:'left', hand: new Map([['index-finger-tip',1],['thumb-tip',2]]) },
    { handedness:'right' }] as unknown as XRInputSource[]
  function sample(distance:number, emulatedPosition=false) {
    const frame = { getJointPose:(finger:number) => ({
      transform:{position:{x:finger * distance,y:0,z:0}}, emulatedPosition,
    }) } as unknown as XRFrame
    return pinches(frame, {} as XRReferenceSpace, hands)
  }
  assert.deepEqual(sample(.02), [{side:'left',point:{x:.03,y:0,z:0}}])
  assert.deepEqual(sample(.02, true), [])
  assert.deepEqual(sample(.12), [])
  assert.deepEqual(sample(0), [])
  assert.deepEqual(pinches({} as XRFrame, {} as XRReferenceSpace, hands), [])
})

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

test('tracked pinch proposes exactly one nearby tag, with dwell, expiry and user confirmation', () => {
  let tags = [cup]
  const focus = walkFocus(() => 'walk', () => tags, () => view)
  const pinch = { side: 'left' as const, point: cup.point }
  const sample = (ms:number) => focus.observeHands([pinch], ms)
  sample(0)
  sample(200)
  assert.equal(focus.snapshot().suggestedKey, undefined)
  sample(400)
  assert.equal(focus.snapshot().suggestedKey, cup.key)
  assert.equal(focus.snapshot().spatial.held, undefined)
  tags = [cup, { ...other, point:cup.point }]
  sample(600)
  focus.hold(cup.key)
  assert.equal(focus.snapshot().spatial.held, undefined)
  tags = [cup]
  sample(800); sample(1000); sample(1200)
  focus.observeHands([], 1400)
  assert.equal(focus.snapshot().suggestedKey, undefined)
  sample(1600); sample(2300)
  assert.equal(focus.snapshot().suggestedKey, undefined)
  sample(2500); sample(2700)
  focus.hold(cup.key)
  assert.equal(focus.snapshot().spatial.held, 'cup')
  focus.trackingLost()
  assert.equal(focus.snapshot().heldKey, undefined)
  assert.equal(focus.snapshot().suggestedKey, undefined)
})

test('a saved place asks about the place, never about a walk, and Find leads to a thing it has', async (t) => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  t.after(() => before ? Object.defineProperty(globalThis, 'window', before) : Reflect.deleteProperty(globalThis, 'window'))
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  const sent: string[] = []
  const found: string[] = []
  const talk = connectConversation({} as HTMLElement, {
    saved: true, available: () => true, ask: async (question) => { sent.push(question) }, stop() {}, clear() {}, guide() {},
    labels: () => ['lamp'], reader: { stop() {}, playing: () => false, available: () => false } as never,
    focus: walkFocus(() => undefined, () => [], () => null),
  })
  talk.open((id) => found.push(id))
  const page = talk.read(null)!
  assert.equal(page.title.includes('walk'), false)
  assert.deepEqual(page.choices.map((choice) => choice.label), ['Overview', 'My things', 'Scan next'])
  assert.deepEqual(page.tools, [])
  for (const { action } of page.choices) talk.press(action)
  assert.equal(sent.length, 3)
  assert.doesNotMatch(sent.join(' '), /walk|holding|ready to save/)
  await Promise.resolve()
  talk.show({ answer: 'There is a lamp by the door.', actions: [{ id: 'find:lamp', label: 'Find lamp in Place' }] })
  assert.ok(talk.read(null)!.choices.some((choice) => choice.label === 'Find lamp'))
  talk.press('chat-find')
  assert.deepEqual(found, ['find:lamp'])
  talk.close()
  assert.equal(talk.read(null), undefined)
})
