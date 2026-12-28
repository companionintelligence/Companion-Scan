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
import { createPlace, deletePlace, moveScans } from '../../../src/project/place-list.ts'
import { forgetPlaceAccess } from '../../../src/shared/place-access.ts'
import { placeOwnerHeaders } from '../../../src/shared/scan-destination.ts'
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

test('a late success or conflict cannot complete or retry a write across account changes', async () => {
  for (const status of [200, 409]) {
    for (const resetOn of [1, 2]) {
      let calls = 0
      const result = await putPlaceChange(async () => {
        if (++calls < resetOn) return json({ current: place() }, 409)
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        forgetPlaceAccess()
        return status === 409 ? json({ current: place() }, status) : json(place())
      }, place(), addArea)
      assert.equal(result, null)
      assert.equal(calls, resetOn)
    }
  }
})

test('a change during conflict body decoding cancels the retry', async () => {
  let calls = 0
  const result = await putPlaceChange(async () => {
    calls++
    const response = json({ current: place() }, 409)
    response.clone = () => {
      forgetPlaceAccess()
      return json({ current: place() }, 409)
    }
    return response
  }, place(), addArea)
  assert.equal(calls, 1)
  assert.equal(result, null)
})

test('no Place creation, delete or batch move continues with a later login', async () => {
  const result = await createPlace('Kitchen', 'home', async () => {
    forgetPlaceAccess()
    return json(place())
  }, null)
  assert.equal(result.ok, false)
  let deletes = 0
  const removed = await deletePlace('home', async () => { deletes++; return json({ ok: true }) }, async () => {
    forgetPlaceAccess()
    return false
  })
  assert.equal(removed.ok, false)
  assert.equal(deletes, 0)
  let moves = 0
  await moveScans(['a', 'b'], 'home', async () => {
    moves++
    forgetPlaceAccess()
    return json({ ok: true })
  })
  assert.equal(moves, 1)
})

test('the account precondition encodes the server subject without a local scope', () => {
  const owner = { server: 'https://scan.test', hubScope: 'device-local' }
  assert.deepEqual(placeOwnerHeaders(null), {})
  assert.deepEqual(placeOwnerHeaders({ ...owner, subject: null }), { 'X-Scan-Owner': 'none' })
  assert.deepEqual(placeOwnerHeaders({ ...owner, subject: 'none' }), { 'X-Scan-Owner': '%6Eone' })
  assert.deepEqual(placeOwnerHeaders({ ...owner, subject: 'a/b é' }), { 'X-Scan-Owner': 'a%2Fb%20%C3%A9' })
})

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
