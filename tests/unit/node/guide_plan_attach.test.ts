import assert from 'node:assert/strict'
import test from 'node:test'
import { newDesign } from '../../../src/viewer/guide/design.ts'
import {
  createDialogue,
  readDialogue,
  type Dialogue,
  type Plans,
} from '../../../src/viewer/guide/guideChannel.ts'
import {
  attachFrame,
  readScanPlan,
  replacementIssue,
  savedPlans,
} from '../../../src/viewer/guide/plan-attach-file.ts'
import { parseVisitSelection } from '../../../src/viewer/guide/spatialVisits.ts'

const id = (n: number) => String(n).repeat(32)
const visits = [1, 2].map((n) => ({
  visitId: id(n),
  roomId: id(3),
  placeId: id(4),
  frameId: id(5 + n),
  revision: 1,
  aligned: true,
  roomName: 'Kitchen',
  placeName: 'Home',
  observedAt: '2026-02-0' + n + 'T13:00:00.000Z',
  objects: [],
}))
const pair = parseVisitSelection({ schema: 'companion.visits.v1', visits })
const file = {
  schemaVersion: 1,
  units: 'm',
  frame: 'scan',
  upAxis: 'y',
  frameId: id(9),
  rooms: [
    {
      polygon: [
        [0, 1],
        [2, 1],
        [2, -3],
        [0, -3],
      ],
      name: 'private',
    },
  ],
  walls: [{ x1: 0, y1: 1, x2: 2, y2: 1, planeId: 'private' }],
  openings: [
    { kind: 'window', x1: 0, y1: 1, x2: 0.5, y2: 1, widthM: 0.5 },
    { kind: 'door', x1: 1, y1: 1, x2: 2, y2: 1, widthM: 1 },
  ],
  objects: [{ label: 'private' }],
}

test('attach only geometry, flip Scan plan coordinates exactly once and exclude windows', () => {
  const plan = readScanPlan(JSON.stringify(file))
  assert.deepEqual(plan, {
    outlines: [
      [
        [0, -1],
        [2, -1],
        [2, 3],
        [0, 3],
      ],
    ],
    walls: [[0, -1, 2, -1]],
    openings: [[1, -1, 2, -1]],
  })
  assert.deepEqual(attachFrame({ ...plan, frameId: id(9) }, pair.before, false), plan)
  assert.equal(attachFrame(plan, pair.before, true).frameId, pair.before.frameId)
  assert.throws(() => attachFrame(plan, { ...pair.before, aligned: false }, true))
})

test('reject ambiguous units, frames and out-of-range geometry before preview', () => {
  for (const change of [
    { frame: 'cloud' },
    { units: 'm-estimated' },
    { upAxis: 'z' },
    { possibleMultipleLevels: true },
    { rooms: [] },
    { rooms: Array(13).fill(file.rooms[0]) },
    {
      rooms: [
        {
          polygon: [
            [0, 0],
            [0, 2],
            [0, 501],
          ],
        },
      ],
    },
    { walls: [{ ...file.walls[0], y1: '1' }] },
    { openings: [{ ...file.openings[1], x1: -501 }] },
    { walls: Array(257).fill(file.walls[0]) },
  ])
    assert.throws(() => readScanPlan(JSON.stringify({ ...file, ...change })))
})

test('attach writes once on the scoped port and checks ordered frame bindings and receipt version', async () => {
  const plan = readScanPlan(JSON.stringify(file))
  const plans: Plans = [attachFrame(plan, pair.before, true), plan]
  const written: Record<string, unknown>[] = []
  const port = {
    postMessage(m: Record<string, unknown>) {
      written.push(m)
    },
  } as unknown as MessagePort
  const channel = createDialogue({ guide: 'iris' }, pair, port, () => true)
  const promise = channel.api.request({ action: 'plans', version: 7, plans })
  assert.equal(written.length, 1)
  assert.deepEqual(written[0], {
    type: 'companion.dialogue.request.v1',
    id: written[0].id,
    action: 'plans',
    version: 7,
    plans,
  })
  const state = { version: 8, turns: [], plans }
  channel.receive({ type: 'companion.dialogue.response.v1', id: written[0].id, state })
  const response = await promise
  assert.ok(savedPlans(response, 7, plans))
  assert.ok(!savedPlans(response, 8, plans))
  assert.ok(!savedPlans(response, 7, [plans[1], plans[0]]))
  assert.throws(() => readDialogue({ ...state, plans: [plan, plans[0]] }, pair))
  assert.throws(() => readDialogue({ ...state, plans: [{ ...plan, frameId: null }, plan] }, pair))
  assert.throws(() => channel.api.request({ action: 'plans', version: 8, plans: [plan, plans[0]] }))
  assert.equal(written.length, 1)
  channel.close()
})

test('replace only after checking affected room anchors and designs, without clearing anything', async () => {
  const plan = readScanPlan(JSON.stringify(file))
  const before: Plans = [plan, plan]
  const next: Plans = [plan, attachFrame(plan, pair.after, true)]
  const calls: string[] = []
  const api: Dialogue = {
    guide: 'iris',
    request: async () => {
      throw Error('unexpected mutation')
    },
  }
  assert.match((await replacementIssue(api, before, before))!, /corrected/)
  assert.match((await replacementIssue(api, before, next))!, /room access/)
  let anchored = true
  let designed = true
  api.room = async (action) => {
    calls.push(action.action + '-' + action.record)
    return {
      scope: crypto.randomUUID(),
      version: 1,
      room: anchored
        ? {
            mesh: null,
            marks: [
              [0, 0],
              [2, 0],
              [0, 2],
            ],
            position: [1, 1],
          }
        : null,
    }
  }
  api.design = async (action) => {
    calls.push(action.action + '-' + action.record)
    return { scope: crypto.randomUUID(), version: 1, design: designed ? newDesign() : null, history: [] }
  }
  assert.match((await replacementIssue(api, before, next))!, /detach anchors for record B/)
  assert.deepEqual(calls.splice(0), ['room-read-b'])
  anchored = false
  assert.match((await replacementIssue(api, before, next))!, /saved layout uses record B/)
  assert.deepEqual(calls.splice(0), ['room-read-b', 'design-read-b'])
  designed = false
  assert.equal(await replacementIssue(api, before, next), undefined)
  assert.deepEqual(calls, ['room-read-b', 'design-read-b'])
})
