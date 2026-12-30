import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  insideFloor,
  readRoom,
  roomStorage,
  type Room,
  type RoomRequest,
  type RoomState,
} from '../../../src/viewer/guide/roomStorage.ts'
import type { Plan } from '../../../src/viewer/guide/guideChannel.ts'

const scope = 'a85b4666-f3bc-458a-870a-273381690269'
const room: Room = {
  marks: [
    [0, 0],
    [4, 0],
    [1, 2],
  ],
  position: [2, 1],
  mesh: {
    origin: 'import',
    source: 'mesh',
    xyz: [0, 0, 0, 4000, 0, 0, 0, 0, 3000, 4000, 0, 3000, 0, 2100, 0],
    indices: [0, 1, 2, 2, 1, 3, 0, 1, 4],
  },
}
const first = { scope, room: null, version: 0 }
const saved = { scope, room, version: 1 }
test('room receipts exclude raw data, invalid geometry and off-floor spots', () => {
  assert.deepEqual(readRoom(first), first)
  assert.deepEqual(readRoom(saved), saved)
  for (const item of [
    { ...saved, version: -1 },
    { ...saved, scope: 'kitchen' },
    { ...saved, photo: 'extra' },
    { ...saved, room: { ...room, mesh: { ...room.mesh, origin: undefined } } },
    { ...saved, room: { ...room, mesh: { ...room.mesh, photos: [] } } },
    { ...saved, room: { ...room, mesh: { ...room.mesh, indices: [1, 1, 1] } } },
    { ...saved, room: { ...room, position: [4.5, 1] } },
    { ...saved, room: { ...room, position: [NaN, 1] } },
    {
      ...saved,
      room: {
        ...room,
        marks: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      },
    },
    { ...saved, room: { ...room, marks: null } },
  ])
    assert.throws(() => readRoom(item))
})
test('floor marks include boundary but exclude missing sections and recesses', () => {
  const plan: Plan = {
    outlines: [
      [
        [0, 0],
        [3, 0],
        [3, 1],
        [1, 1],
        [1, 3],
        [0, 3],
      ],
    ],
    walls: [],
    openings: [],
  }
  assert(insideFloor(null, plan, [1, 2]))
  assert(insideFloor(null, plan, [0.5, 2.5]))
  assert(!insideFloor(null, plan, [2, 2]))
  assert(!insideFloor(null, undefined, [0, 0]))
  assert(!insideFloor(room.mesh, plan, [-1, 1]))
})
test('lost reply verifies one write on the original record by reading it back', async () => {
  const requests: RoomRequest[] = []
  const store = roomStorage(
    async (req) => {
      requests.push(req)
      if (req.action === 'room-save') throw Error('dropped')
      return requests.length === 1 ? first : saved
    },
    'b',
    () => true,
  )
  assert(await store.read())
  assert(await store.save(room))
  assert.deepEqual(requests, [
    { action: 'room-read', record: 'b' },
    { action: 'room-save', record: 'b', version: 0, room },
    { action: 'room-read', record: 'b' },
  ])
  assert.deepEqual(store.state(), saved)
})
test('conflict, mixed namespace or different provenance blocks new writes until an explicit reload', async () => {
  for (const other of [
    { ...saved, version: 2 },
    { ...saved, scope: crypto.randomUUID() },
    { ...saved, room: { ...room, mesh: { ...room.mesh!, origin: 'headset' as const } } },
  ]) {
    let writes = 0
    let answer: RoomState = first
    const store = roomStorage(
      async (req) => {
        if (req.action === 'room-save') writes++
        return answer
      },
      'a',
      () => true,
    )
    assert(await store.read())
    answer = other
    assert(!(await store.save(room)))
    assert(store.stale())
    assert.equal(store.state(), undefined)
    assert(!(await store.save(room)))
    assert.equal(writes, 1)
    answer = saved
    assert(await store.read())
    answer = first
    assert(!(await store.read()))
  }
})
test('late reads, duplicate saves and expired grants never reopen a closed review', async () => {
  let active = true
  const late = roomStorage(
    async () => {
      active = false
      return saved
    },
    'a',
    () => active,
  )
  assert(!(await late.read()))
  assert.equal(late.state(), undefined)
  active = true
  let writes = 0
  const store = roomStorage(
    async (req) => {
      if (req.action === 'room-save') {
        writes++
        return saved
      }
      return first
    },
    'b',
    () => active,
  )
  assert(await store.read())
  const request = store.save(room)
  assert(!(await store.save(room)))
  active = false
  assert(!(await request))
  assert(!(await store.read()))
  assert.equal(writes, 1)
})
