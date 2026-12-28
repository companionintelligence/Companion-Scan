/**
 * A room a walk is saved into before its place has it (src/project/new-room.ts): which room a name saves into with no
 * request, the place as Home draws it while the room's scan waits and the write that adds the room to the place.
 *
 * When the scan brings its room is in tests/unit/node/scan_outbox.test.ts.
 *
 * Run: node --test tests/unit/node/new_room.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { addRoomToPlace, type NewRoom, newRoomArea, roomForSave, waitingRoomsNamedTwice, withRoom, withWaitingRooms } from '../../../src/project/new-room.ts'
import { forgetPlaceAccess } from '../../../src/shared/place-access.ts'
import type { FrameSyncEnv } from '../../../src/project/frame-sync.ts'
import type { PlaceArea, Project } from '../../../src/world/types.ts'

const room = (areaId: string, name: string): PlaceArea => ({ areaId, name, kind: 'room', parentAreaId: 'home-site' })

const home = (rooms: PlaceArea[] = [], updatedAt = 1): Project => ({
  projectId: 'home',
  name: 'Home',
  createdAt: 1,
  updatedAt,
  areas: [{ areaId: 'home-site', name: 'Home', kind: 'site', parentAreaId: null }, ...rooms],
  floors: [],
} as unknown as Project)

const STUDY: NewRoom = { projectId: 'home', area: { areaId: 'area-study', name: 'Study', kind: 'room', parentAreaId: null } }

test('a name saves into the place\'s room of that name and the scan brings nothing', () => {
  assert.deepEqual(roomForSave(home([room('kitchen', 'Kitchen')]), ' kitchen ', []), { areaId: 'kitchen' })
})

test('a name the place doesn\'t have is a new room with the phone\'s own id, which the scan brings', () => {
  const first = roomForSave(home(), 'Study', [])
  assert.match(first.areaId, /^area-[0-9a-f-]{36}$/)
  assert.deepEqual(first.area, { areaId: first.areaId, name: 'Study', kind: 'room', parentAreaId: null })
  assert.notEqual(newRoomArea('Study').areaId, newRoomArea('Study').areaId)
  // The whole place is an area too and not a room.
  assert.ok(roomForSave(home(), 'Home', []).area)
})

test('a second walk named as a waiting room is the same room and brings it too: the first may be deleted before it is sent', () => {
  const waiting = [STUDY, { projectId: 'workshop', area: { ...STUDY.area, areaId: 'area-other' } }]
  assert.deepEqual(roomForSave(home(), 'study', waiting), { areaId: 'area-study', area: STUDY.area })
  // Home's copy of the place has the waiting room drawn in. It is still one the server may not have.
  assert.deepEqual(roomForSave(withWaitingRooms(home(), waiting), 'Study', waiting).area, STUDY.area)
  assert.notEqual(roomForSave({ ...home(), projectId: 'shop' } as Project, 'Study', waiting).areaId, 'area-study', 'a room is one place\'s')
})

test('the place with its waiting rooms has each once, under its site and is the same record with none to add', () => {
  const place = home([room('kitchen', 'Kitchen')])
  const shown = withWaitingRooms(place, [STUDY, STUDY])
  assert.deepEqual(shown.areas!.map((area) => area.name), ['Home', 'Kitchen', 'Study'])
  assert.equal(shown.areas![2]!.parentAreaId, 'home-site')
  assert.equal(place.areas!.length, 2, 'the place it was given is as it was')
  assert.equal(withWaitingRooms(shown, [STUDY]), shown)
  assert.equal(withRoom(shown, STUDY.area), shown)
})

test('a waiting room the place has since got another room of that name for is named, with or without it drawn in', () => {
  // Saved offline into a new Study; someone added a Study of their own to the place meanwhile.
  const place = home([room('kitchen', 'Kitchen'), room('study-server', ' study ')])
  assert.deepEqual([...waitingRoomsNamedTwice(withWaitingRooms(place, [STUDY]), [STUDY])], ['area-study'])
  assert.deepEqual([...waitingRoomsNamedTwice(place, [STUDY])], ['area-study'])
  // A place with no other Study, or another place's waiting room, names none.
  assert.deepEqual([...waitingRoomsNamedTwice(withWaitingRooms(home([room('kitchen', 'Kitchen')]), [STUDY]), [STUDY])], [])
  assert.deepEqual([...waitingRoomsNamedTwice(place, [{ ...STUDY, projectId: 'shop' }])], [])
})

// ── Adding it to the place ────────────────────────────────────────────────────────────────────────

interface Request { method: string; body: (Project & { expectedUpdatedAt?: number }) | null }

/** A server that answers with what `answer` gives for each request and what it was asked. */
function server(answer: (request: Request, call: number) => Response | Promise<Response>) {
  const requests: Request[] = []
  const env: FrameSyncEnv = {
    fetchFn: async (input, init) => {
      assert.equal(String(input), 'https://scan.test/projects/home')
      const request: Request = { method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) as Request['body'] : null }
      requests.push(request)
      return answer(request, requests.length)
    },
    url: (path) => `https://scan.test${path}`,
    now: () => 0,
    online: () => true,
    noQueue: () => ({ 'X-Companion-No-Queue': '1' }),
  }
  return { env, requests }
}
const json = (status: number, value: unknown): Response => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })

test('a project read returning after sign-out must not add a queued room under the next account', async () => {
  const { env, requests } = server(() => {
    forgetPlaceAccess()
    return json(200, home())
  })
  assert.deepEqual(await addRoomToPlace(STUDY, env), { kind: 'not-now', status: 0 })
  assert.deepEqual(requests.map((request) => request.method), ['GET'])
})

/** A server that keeps the place and checks the version a write names, as PUT /projects/:id does. */
function placeServer(start: Project) {
  let place = start
  const kept = server((request) => {
    if (request.method === 'GET') return json(200, place)
    const { expectedUpdatedAt, ...next } = request.body!
    if (expectedUpdatedAt !== place.updatedAt) return json(409, { error: 'changed', current: place })
    place = { ...next, updatedAt: place.updatedAt + 1 } as Project
    return json(200, place)
  })
  return { ...kept, place: () => place, change: (next: Project) => { place = next } }
}

test('the room is added under the place\'s site with the rest of the place as it was and asking again adds nothing', async () => {
  const kept = placeServer(home([room('kitchen', 'Kitchen')]))
  assert.deepEqual(await addRoomToPlace(STUDY, kept.env), { kind: 'room', areaId: 'area-study' })
  assert.deepEqual(kept.place().areas!.map((area) => [area.areaId, area.parentAreaId]), [['home-site', null], ['kitchen', 'home-site'], ['area-study', 'home-site']])
  assert.deepEqual(await addRoomToPlace(STUDY, kept.env), { kind: 'room', areaId: 'area-study' })
  assert.deepEqual(kept.requests.map((request) => request.method), ['GET', 'PUT', 'GET'])
})

test('the place\'s own room of that name is the room, whether it was there or came while this one was being added', async () => {
  const there = placeServer(home([room('theirs', 'study')]))
  assert.deepEqual(await addRoomToPlace(STUDY, there.env), { kind: 'room', areaId: 'theirs' })
  assert.deepEqual(there.requests.map((request) => request.method), ['GET'])

  const kept = placeServer(home())
  const fetchFn = kept.env.fetchFn
  let raced = false
  const env: FrameSyncEnv = {
    ...kept.env,
    fetchFn: async (input, init) => {
      if (init?.method === 'PUT' && !raced) {
        raced = true
        kept.change(home([room('theirs', 'Study')], 7))
      }
      return fetchFn(input, init)
    },
  }
  assert.deepEqual(await addRoomToPlace(STUDY, env), { kind: 'room', areaId: 'theirs' })
  assert.deepEqual(kept.place().areas!.map((area) => area.areaId), ['home-site', 'theirs'])
})

test('a place that is gone, or that refuses the write, takes no room', async () => {
  assert.deepEqual(await addRoomToPlace(STUDY, server(() => json(404, {})).env), { kind: 'none' })
  for (const status of [400, 403, 404, 413]) {
    const refusing = server((request) => (request.method === 'GET' ? json(200, home()) : json(status, {})))
    assert.deepEqual(await addRoomToPlace(STUDY, refusing.env), { kind: 'none' }, String(status))
  }
})

test('a server that can\'t be asked is told apart from one that reads the place and fails to write it', async () => {
  for (const status of [401, 403, 500, 502]) {
    assert.deepEqual(await addRoomToPlace(STUDY, server(() => json(status, {})).env), { kind: 'not-now', status }, `reading: ${status}`)
  }
  const writing = (status: number) => server((request) => (request.method === 'GET' ? json(200, home()) : json(status, {}))).env
  assert.deepEqual(await addRoomToPlace(STUDY, writing(401)), { kind: 'not-now', status: 401 })
  assert.deepEqual(await addRoomToPlace(STUDY, writing(500)), { kind: 'not-written', status: 500 })
  assert.deepEqual(await addRoomToPlace(STUDY, writing(429)), { kind: 'not-written', status: 429 })
  assert.deepEqual(await addRoomToPlace(STUDY, server(() => { throw new TypeError('Failed to fetch') }).env), { kind: 'not-now', status: 0 })
  const page = server(() => new Response('<html>', { status: 200 }))
  assert.deepEqual(await addRoomToPlace(STUDY, page.env), { kind: 'not-now', status: 0 }, 'an answer that is no place')
})

test('each request is given up on after the time the caller sets', async () => {
  const silent: FrameSyncEnv = {
    ...server(() => json(200, {})).env,
    requestTimeoutMs: 5,
    fetchFn: (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }),
  }
  assert.deepEqual(await addRoomToPlace(STUDY, silent), { kind: 'not-now', status: 0 })
})
