import test from 'node:test'
import assert from 'node:assert/strict'
import { parseVisitSelection, isUploadTime } from '../../../src/viewer/guide/spatialVisits.ts'
import { replyToGuide, type Turn } from '../../../src/viewer/guide/guideDialogue.ts'
import { readDialogue, type DialogueState } from '../../../src/viewer/guide/guideChannel.ts'
import { reviewOrigin } from '../../../src/viewer/guide/visitSelection.ts'
import { thread } from '../../../src/viewer/guide/thread.ts'

const id = (n: number) => n.toString(16).padStart(32, '0')
function records() {
  return {
    schema: 'companion.visits.v1',
    visits: [1, 2].map((n) => ({
      visitId: id(n),
      placeId: id(3),
      roomId: id(4),
      frameId: id(5),
      revision: 1,
      aligned: true,
      placeName: 'Test home',
      roomName: 'Kitchen · upload times',
      observedAt: '2026-02-0' + n + 'T13:00:00.000Z',
      objects: [
        {
          objectId: id(6),
          label: 'Desk lamp',
          confirmed: true,
          positionM: [n, 1, 0],
          accuracyM: 0.05,
          earth: null,
          evidenceId: null,
        },
      ],
    })),
  }
}
const turn: Turn = {
  id: crypto.randomUUID(),
  record: 'a',
  guide: 'june',
  question: 'Remember that the shelf should stay clear.',
  answer: 'Okay.',
  objectId: null,
}
test('review accepts an origin only, never a login, callback or visit in the URL', () => {
  const origin = (s: string) => reviewOrigin('#spatial-review?from=' + encodeURIComponent(s))
  assert.equal(origin('https://memory.example'), 'https://memory.example')
  for (const value of [
    'https://a:b@memory.example',
    'https://memory.example/secret',
    'http://memory.example',
    'null',
    'javascript:alert(1)',
  ])
    assert.equal(origin(value), null)
  assert.equal(reviewOrigin('#spatial-review?from=https://memory.example&visit=1'), null)
})
test('require two ordered redacted revisions of a single room', () => {
  const { visits } = records()
  const before = visits[0]!,
    after = visits[1]!
  for (const edited of [
    { roomId: id(9) },
    { placeId: id(9) },
    { visitId: before.visitId },
    { observedAt: before.observedAt },
    { observedAt: '2026-02-30T00:00:00Z' },
    { token: 'private' },
  ])
    assert.throws(() => parseVisitSelection({ ...records(), visits: [before, { ...after, ...edited }] }))
  for (const edited of [
    { earth: { lat: 10, lng: 10 } },
    { evidenceId: id(9) },
    { positionM: [Infinity, 2, 3] },
    { photo: 'file' },
  ])
    assert.throws(() =>
      parseVisitSelection({
        ...records(),
        visits: [before, { ...after, objects: [{ ...after.objects[0], ...edited }] }],
      }),
    )
  assert.throws(() => parseVisitSelection({ ...records(), visits: visits.reverse() }))
})
test('show the difference in measured positions only when accuracy and alignment support it', () => {
  const raw = records()
  const pair = parseVisitSelection(raw)
  assert.equal(pair.changes[0]?.status, 'moved')
  assert.equal(pair.changes[0]?.distanceM, 1)
  assert.equal(isUploadTime(pair.before), true)
  assert.match(replyToGuide(pair, 'oscar', 'Oscar, what changed?', []).answer, /lamp/i)
  assert.match(replyToGuide(pair, 'iris', 'What did I tell June?', [turn]).answer, /shelf should stay clear/i)
  raw.visits[1]!.objects[0]!.accuracyM = 1
  assert.equal(parseVisitSelection(raw).changes[0]?.status, 'within_error')
  raw.visits[1]!.frameId = id(7)
  assert.equal(parseVisitSelection(raw).changes[0]?.status, 'unverified')
})
test('reject other objects, duplicate turns and invalid plan data before display', () => {
  const read = (s: unknown) => readDialogue(s, parseVisitSelection(records()))
  const plan = {
    outlines: [
      [
        [0, 0],
        [3, 0],
        [0, 3],
      ],
    ],
    walls: [],
    openings: [],
  }
  const state = { turns: [turn], plans: [plan, plan], version: 2 }
  assert.deepEqual(read(state), state)
  for (const extra of [
    { turns: [turn, turn] },
    { turns: [{ ...turn, objectId: id(99) }] },
    { plans: [plan] },
    { plans: [plan, { ...plan, openings: [[0, 0, 2, 1000]] }] },
    { accessToken: 'none' },
  ])
    assert.throws(() => read({ ...state, ...extra }))
})
test('read retries unblock transient disconnects and a lost receipt never repeats a write', async () => {
  let data: DialogueState = { version: 0, turns: [] }
  let down = true,
    writes = 0,
    ack = 0
  const t = thread(
    {
      guide: 'oscar',
      async request(action) {
        if (action.action === 'append') {
          writes++
          data = { version: action.version + 1, turns: [action.turn] }
          throw Error('lost receipt')
        }
        if (down) throw Error('offline')
        return data
      },
    },
    () => true,
    (confirmed) => {
      if (confirmed) ack++
    },
  )
  await t.read()
  assert.equal(t.blocked(), true)
  down = false
  await t.read()
  assert.equal(t.blocked(), false)
  assert.equal(await t.append(turn), false)
  await t.read()
  assert.equal(t.blocked(), false)
  assert.equal(ack, 1)
  assert.equal(writes, 1)
})
test('mismatched receipts leave a draft blocked until an explicit refresh', async () => {
  const t = thread(
    {
      guide: 'iris',
      async request() {
        return { version: 2, turns: [{ ...turn, answer: 'Different.' }] }
      },
    },
    () => true,
    (confirmed) => assert.ok(!confirmed),
  )
  await t.read()
  assert.equal(await t.append(turn), false)
  await t.read()
  assert.equal(t.failure(), 'save')
  assert.equal(await t.append(turn), false)
  await t.read(true)
  assert.equal(t.blocked(), false)
})
test('a revoked review cannot display a late reply', async () => {
  let valid = true
  const t = thread(
    {
      guide: 'june',
      async request() {
        valid = false
        return { version: 1, turns: [turn] }
      },
    },
    () => valid,
    () => assert.fail('rendered after revocation'),
  )
  await t.read()
  assert.deepEqual(t.state().turns, [])
  assert.equal(await t.append(turn), false)
})

test('Memory labels retain natural script without directional isolates or override sequences', () => {
  const raw = records()
  const visit = raw.visits[0]!
  visit.roomName = '\u2067مطبخ\u2069 · upload times'
  visit.objects[0]!.label = '\u2066Desk lamp\u2069'
  const pair = parseVisitSelection(raw)
  assert.equal(pair.before.roomName, 'مطبخ · upload times')
  assert.equal(pair.before.objects[0]?.label, 'Desk lamp')
  assert.equal(isUploadTime(pair.before), true)
  for (const name of ['\u2066\u2069', 'A\u202eB', '\u2066 \u2069']) {
    visit.roomName = name
    assert.throws(() => parseVisitSelection(raw))
  }
})

test('a redacted return is not evidence of removal', () => {
  const raw = records()
  for (const visit of raw.visits) visit.roomName = 'Office'
  raw.visits[1]!.objects = []
  const pair = parseVisitSelection(raw)
  const answer = replyToGuide(pair, 'oscar', 'What changed?', []).answer
  assert.match(answer, /confirmed only|only confirmed/i)
  assert.match(answer, /missed|unconfirmed|cannot|does not/i)
})
