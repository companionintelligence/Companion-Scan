import test from 'node:test'
import assert from 'node:assert/strict'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'
import { askScene, REVIEW_QUESTION, summarizeWalk } from '../../../src/agents/scene-client.ts'
import { keepRequestedShot, requestedShots, shotControls } from '../../../src/agents/scene-shot.ts'
import type { Draft } from '../../../src/ui/fp/observation-store.ts'

const expected = { subject: 'account-a', server: 'https://scan.test' }
const scope = { owner: expected, current: () => true, key: 'account-a-drafts' }
const live = summarizeWalk([{ label: 'chair' }, { label: 'private note' }], () => true, true, 3)
const text = 'Verify chair · 1 sighting · 1 to check'
const evidence = 'Checklist from this walk\n□ ' + text
const shot = { kind: 'chair', text }

test('local tag review creates a request without model calls, raw labels, or uncertain items after tracking loss', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Local review sent a request'))
  const ask = (tracking: boolean) => askScene({ live: { ...live, tracking } }, REVIEW_QUESTION, [], new AbortController().signal)
  assert.deepEqual((await ask(true)).shots, [shot])
  assert.deepEqual((await ask(false)).shots, [])
})

test('only locally matched evidence rows can become requests and server-supplied actions are ignored', async t => {
  let mode = 'evidence'
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    answer: evidence + '\n□ Verify chair · 5 sightings · 1 to check\n□ Verify private note',
    mode, shots: [{ kind: 'unknown', text: 'private note' }], actions: [{ id: 'save' }],
  }))
  const ask = () => askScene({ live }, 'Make a photo checklist', [], new AbortController().signal)
  const reply = await ask()
  assert.deepEqual(reply.shots, [shot])
  assert.deepEqual(reply.actions, [])
  mode = 'model'
  assert.equal((await ask()).shots, undefined)
  assert.deepEqual(requestedShots(live.observations, evidence + ' (extra text)'), [])
})

test('one deliberate tap adds one unverified local task without queueing a transfer or starting capture', async () => {
  const doc = asDocument(new FakeDocument())
  const saved: Draft[] = []
  const list = shotControls(doc, [shot], () => true, (row, current) =>
    keepRequestedShot(row, expected, scope, current, async (key, id, previous, draft) => {
      assert.equal(key, scope.key)
      assert.equal(id, draft.data.id)
      assert.equal(previous, undefined)
      saved.push(draft)
      return true
    }))
  const button = list.querySelector('button')!
  assert.equal(saved.length, 0)
  button.click()
  button.click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(saved.length, 1)
  assert.equal(saved[0].queued, undefined)
  assert.equal(saved[0].data.media, undefined)
  assert.equal(saved[0].data.checklist[0].text, text)
  assert.equal(saved[0].data.checklist[0].review, 'needed')
  assert.match(list.textContent!, /Quick capture → Inbox/)
  assert.equal(button.disabled, true)
})

test('walk changes, account switches, stale local credentials and a changed server all block writes', async () => {
  const deny = async () => assert.fail('Wrong draft owner')
  const active = () => true
  assert.equal(await keepRequestedShot(shot, expected, scope, () => false, deny), false)
  assert.equal(await keepRequestedShot(shot, expected, { ...scope, current: () => false }, active, deny), false)
  assert.equal(await keepRequestedShot(shot, { ...expected, subject: 'other' }, scope, active, deny), false)
  assert.equal(await keepRequestedShot(shot, { ...expected, server: 'https://other.test' }, scope, active, deny), false)
  assert.equal(await keepRequestedShot(shot, null, scope, active, deny), false)
  assert.equal(await keepRequestedShot(shot, expected, { ...scope, owner: null }, active, deny), false)
})

test('a held draft can be retried explicitly after storage failure, a stale action stays inert', async () => {
  let current = false
  let attempts = 0
  const list = shotControls(asDocument(new FakeDocument()), [shot], () => current, async () => {
    attempts++
    if (attempts === 1) throw Error('disk full')
    return true
  })
  const button = list.querySelector('button')!
  button.click()
  assert.equal(attempts, 0)
  current = true
  button.click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(button.disabled, false)
  assert.match(list.textContent!, /not saved/)
  button.click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(attempts, 2)
  assert.equal(button.disabled, true)
})
