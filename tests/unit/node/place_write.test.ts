/**
 * A change the phone makes to a Place (an Area added) is written on the Place as the server holds it (TAM-7,
 * src/project/place-write.ts): it names the version it was made on, and a Place someone changed since gets the change
 * again on top of theirs. The route's 409 is in tests/unit/server/tag_crud_routes.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/place_write.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { putPlaceChange, type PlaceUpdate } from '../../../src/project/place-write.ts'
import type { PlaceArea, Project } from '../../../src/world/types.ts'

const place = (over: Partial<Project> = {}): Project => ({
  projectId: 'place-1',
  name: 'Kitchen',
  floors: [],
  createdAt: 1,
  updatedAt: 10,
  ...over,
} as Project)

const area: PlaceArea = { areaId: 'area-1', name: 'Pantry', kind: 'room', parentAreaId: null } as PlaceArea
const addArea = (base: Project): Project => ({ ...base, areas: [...(base.areas ?? []), area] })

/** A server that answers each write in turn with the next of `answers`, and keeps each body as the wire carries it. */
function server(...answers: Array<Response | null>): { send: (update: PlaceUpdate) => Promise<Response | null>; sent: Array<Record<string, unknown>> } {
  const sent: Array<Record<string, unknown>> = []
  return {
    sent,
    send: async (update) => {
      sent.push(JSON.parse(JSON.stringify(update)) as Record<string, unknown>)
      return answers.shift() ?? null
    },
  }
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

test('the change is sent with the version it was made on', async () => {
  const to = server(json(place({ updatedAt: 11 })))
  const response = await putPlaceChange(to.send, place(), addArea)
  assert.equal(response?.status, 200)
  assert.equal(to.sent.length, 1)
  assert.equal(to.sent[0]!['expectedUpdatedAt'], 10)
  assert.deepEqual(to.sent[0]!['areas'], [area])
})

test('a Place changed since is answered with as it is now, and the change is made again on it, once', async () => {
  const renamed = place({ name: 'Kitchen and pantry', updatedAt: 20 })
  const saved = json(addArea({ ...renamed, updatedAt: 21 }))
  const to = server(json({ error: 'changed', current: renamed }, 409), saved)
  const response = await putPlaceChange(to.send, place(), addArea)
  assert.equal(response, saved)
  assert.equal(to.sent.length, 2)
  // The other person's rename is kept, and the Area is added to the Place they left.
  assert.equal(to.sent[1]!['name'], 'Kitchen and pantry')
  assert.equal(to.sent[1]!['expectedUpdatedAt'], 20)
  assert.deepEqual(to.sent[1]!['areas'], [area])
})

test('a second 409 is not sent again: it is the answer the caller reports', async () => {
  const to = server(json({ current: place({ updatedAt: 20 }) }, 409), json({ current: place({ updatedAt: 30 }) }, 409))
  const response = await putPlaceChange(to.send, place(), addArea)
  assert.equal(response?.status, 409)
  assert.equal(to.sent.length, 2)
})

test('a 409 without the Place, or with another Place, is not sent again, and its answer can still be read', async () => {
  for (const body of [{ error: 'changed' }, { current: place({ projectId: 'place-2', updatedAt: 20 }) }]) {
    const to = server(json(body, 409))
    const response = await putPlaceChange(to.send, place(), addArea)
    assert.equal(response?.status, 409)
    assert.equal(to.sent.length, 1)
    assert.deepEqual(await response?.json(), body)
  }
})

test('a write that could not be sent is not tried again here, and a copy with no updatedAt names no version', async () => {
  const offline = server(null)
  assert.equal(await putPlaceChange(offline.send, place(), addArea), null)
  assert.equal(offline.sent.length, 1)
  const old = server(json(place()))
  await putPlaceChange(old.send, place({ updatedAt: undefined as unknown as number }), addArea)
  assert.equal('expectedUpdatedAt' in old.sent[0]!, false)
})
