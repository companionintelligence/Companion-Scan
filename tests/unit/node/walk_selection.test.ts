import assert from 'node:assert/strict'
import { test } from 'node:test'
import { walkFocus } from '../../../src/ar/walk-focus.ts'
import { askScene, summarizeWalk, SceneRequestError } from '../../../src/agents/scene-client.ts'
import { connectConversation } from '../../../src/ar/xr-conversation.ts'

const view = { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
const camera = { name: 'Camera', key: 'private-bucket', identity: 'private-camera', unsure: false,
  point: { x: 0, y: 1, z: -2 }, pinned: false }
const other = { ...camera, key: 'other-bucket', identity: 'other-camera', point: { x: 1, y: 1, z: -2 } }
const live = summarizeWalk([{ label: 'camera' }, { label: 'camera' }], () => false, true, 4)
const target = { live, spatial: { selected: 'camera' }, focus: { kind: 'camera', token: 'abcdef0123456789', ordinal: 2 } }

test('selection token belongs to the explicit track, never a guess, a new account or a reused bucket', () => {
  let tags = [other, camera]
  let scope = 'account-A'
  const walk = walkFocus(() => scope, () => tags, () => view)
  const centered = walk.snapshot().centered!
  assert.equal(walk.snapshot().focus, undefined)
  assert.equal(walk.selectCentered(centered), true)
  const first = walk.snapshot().focus!
  assert.match(first.token, /^[0-9a-f]{24}$/)
  assert.equal(first.ordinal, 2)
  assert.equal(first.kind, 'camera')
  assert.deepEqual(walk.snapshot().focus, first)
  walk.hold(camera.key)
  tags = [other, { ...camera, identity: 'replaced' }]
  assert.equal(walk.selectCentered(centered), false)
  assert.equal(walk.snapshot().focus, undefined)
  assert.equal(walk.snapshot().heldKey, undefined)
  walk.select(other.key)
  assert.notEqual(walk.snapshot().focus!.token, first.token)
  walk.trackingLost()
  assert.equal(walk.snapshot().focus, undefined)
  walk.select(other.key)
  scope = 'account-B'
  assert.equal(walk.snapshot().focus, undefined)
  tags = [{ ...camera, name: 'secret camera' }]
  walk.select(camera.key)
  assert.equal(walk.snapshot().focus, undefined)
})

test('a selected tag cannot silently fall back to a category, missing echo, old server or stale frame', async t => {
  const ask = (value = target) => askScene(value, 'Can I use this one?', [], new AbortController().signal)
  const responses = [
    Response.json({ code: 'invalid' }, { status: 400 }),
    Response.json({ answer: 'No selection' }),
    Response.json({ answer: 'Wrong selection', focus: { ...target.focus, ordinal: 1 } }),
    Response.json({ answer: 'Expired selection', focus: { ...target.focus, token: 'aaaaaaaaaaaaaaaa' } }),
    Response.json({ answer: 'Good selection', focus: target.focus, actions: [{ id: 'find:camera' }] }),
  ]
  const net = t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
    const body = JSON.parse(String(opts.body))
    assert.deepEqual(body.live.focus, target.focus)
    assert.doesNotMatch(String(opts.body), /private-/)
    return responses.shift()!
  })
  for (const value of [
    { ...target, live: { ...live, tracking: false } },
    { ...target, focus: { ...target.focus, ordinal: 3 } },
    { ...target, focus: { ...target.focus, kind: 'secret' } },
    { ...target, capture: { state: 'changed' as const, epoch: 1, poseAgeMs: null, acceptedPhotos: 0,
      lastAcceptedAgeMs: null, target: null } },
  ]) await assert.rejects(ask(value), SceneRequestError)
  assert.equal(net.mock.callCount(), 0)
  for (let i = 0; i < 4; i++) await assert.rejects(ask(), /Clear the selection/)
  const projected = { ...target, focus: { ...target.focus, rawId: camera.identity } }
  const result = await ask(projected)
  assert.deepEqual(result.actions?.map(a => a.id), ['show-selected'])
  assert.equal(net.mock.callCount(), 5)
  for (const question of ['Find it', 'Highlight camera', 'Show me this one']) {
    const local = await askScene(target, question, [], new AbortController().signal)
    assert.equal(local.cameraAction, 'show-selected')
  }
  assert.equal((await askScene(target, 'Find all cameras', [], new AbortController().signal)).cameraAction, 'find:camera')
  assert.equal(net.mock.callCount(), 5)
})

test('immersive My view names the selected camera and Show cannot launch a group Find', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  t.after(() => before ? Object.defineProperty(globalThis, 'window', before) : Reflect.deleteProperty(globalThis, 'window'))
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  const focus = walkFocus(() => 'walk', () => [other, camera], () => view)
  const actions: string[] = []
  const chat = connectConversation({} as HTMLElement, {
    available: () => true, ask: async () => {}, clear() {}, stop() {}, guide() {}, labels: () => ['camera', 'camera'],
    reader: { stop() {}, playing: () => false, available: () => false } as never,
    focus, showSelected: () => actions.push('selected'),
  })
  chat.open(id => actions.push(id))
  chat.select(camera.key)
  chat.press('chat-focus')
  assert.match(chat.read(null)!.lines.join(' '), /camera tag 2/)
  chat.show({ answer: 'Test', actions: [{ id: 'show-selected', label: 'Show selected tag' }] })
  assert.ok(chat.read(null)!.choices.some(t => t.label === 'Show selected'))
  chat.press('chat-find')
  chat.trackingLost()
  chat.press('chat-find')
  assert.deepEqual(actions, ['selected', 'show-guide'])
  chat.destroy()
})
