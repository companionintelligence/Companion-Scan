/**
 * A Quest walk names its Place when it starts and is finalized later, sometimes days later. The Place or its Area can be
 * deleted, or merged into another, in between: nothing on the server says that a walk waits for it. The headset sends the same
 * finalize until it is answered 200 and keeps its photos until then, so a refusal here is a walk that can never be saved.
 */
import { assertEquals, assertFalse } from './assert.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

interface Saved { registeredScanId?: string; projectId?: string; areaId?: string; keyframeCount: number; error?: string }

interface Place { projectId: string; name: string; areas: Array<{ areaId: string; name: string; kind: string; parentAreaId: string | null }>; [field: string]: unknown }

const quest = 'quest-passthrough'

async function newPlace(server: RunningServer, name: string): Promise<Place> {
  const made = await server.post('/projects', { name })
  assertEquals(made.status, 201, made.text)
  return made.json<Place>()
}

/** A walk whose photos are on the server and that is not finalized yet. */
async function openWalk(server: RunningServer): Promise<string> {
  const opened = await server.post('/sessions', {})
  assertEquals(opened.status, 201, opened.text)
  const { sessionId } = opened.json<{ sessionId: string }>()
  for (const index of [0, 1]) {
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), 'frame.jpg')
    form.append('meta', JSON.stringify({ index, source: quest }))
    const sent = await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: form })
    assertEquals(sent.status, 200, sent.text)
  }
  return sessionId
}

const finalize = (server: RunningServer, sessionId: string, filing: Record<string, unknown>) =>
  server.post(`/sessions/${sessionId}/finalize`, { registerScan: true, source: quest, ...filing })

async function rows(server: RunningServer, world: string, sessionId: string) {
  return (await server.get(`/worlds/${world}`)).json<WorldProject>().scans.filter((scan) => scan.sessionId === sessionId)
}

test('a Quest walk whose Place was deleted is saved without a Place, once, and can be filed afterwards', async () => {
  const server = await startServer()
  try {
    const place = await newPlace(server, 'Studio')
    const filing = { projectId: place.projectId, areaId: place.areas[0]!.areaId }
    const sessionId = await openWalk(server)
    assertEquals((await server.request('DELETE', `/projects/${place.projectId}`)).status, 200, 'an open walk does not hold its Place')

    const saved = await finalize(server, sessionId, filing)
    assertEquals(saved.status, 200, saved.text)
    const record = saved.json<Saved>()
    assertEquals([record.registeredScanId, record.keyframeCount], [`scan-${sessionId}`, 2])
    // The headset compares these with what it asked for, and says "Check Place in editor".
    assertEquals([record.projectId, record.areaId], [undefined, undefined])
    assertEquals((await rows(server, 'default', sessionId)).map((scan) => scan.projectId), [null])

    // The answer can be lost: the same request again, also after the walk was filed in a Place by hand, is the same scan.
    assertEquals((await finalize(server, sessionId, filing)).json<Saved>().registeredScanId, record.registeredScanId)
    assertEquals((await rows(server, 'default', sessionId)).length, 1)
    const other = await newPlace(server, 'New studio')
    const moved = await server.request('PATCH', `/projects/${other.projectId}/scans/${record.registeredScanId}`, { json: {} })
    assertEquals(moved.status, 200, moved.text)
    const again = await finalize(server, sessionId, filing)
    assertEquals([again.status, again.json<Saved>().projectId], [200, other.projectId], again.text)
    assertEquals((await rows(server, 'default', sessionId)).length, 0)
    assertEquals((await rows(server, `project-${other.projectId}`, sessionId)).length, 1)
  } finally {
    await server.stop()
  }
})

test('a Quest walk whose Area was removed is saved in its Place without an Area', async () => {
  const server = await startServer()
  try {
    const place = await newPlace(server, 'Studio')
    const kept = place.areas[0]!
    const booth = { areaId: 'area-booth', name: 'Booth', kind: 'room', parentAreaId: null }
    const areas = async (list: Place['areas']) => {
      const now = (await server.get(`/projects/${place.projectId}`)).json<Place>()
      const put = await server.request('PUT', `/projects/${place.projectId}`, { json: { ...now, areas: list } })
      assertEquals(put.status, 200, put.text)
    }
    await areas([kept, booth])
    const [filed, sessionId] = [await openWalk(server), await openWalk(server)]
    const filing = { projectId: place.projectId, areaId: booth.areaId }
    assertEquals((await finalize(server, filed, filing)).json<Saved>().areaId, booth.areaId, 'an Area that is there is kept')
    await areas([kept])

    const saved = await finalize(server, sessionId, filing)
    assertEquals(saved.status, 200, saved.text)
    const record = saved.json<Saved>()
    assertEquals([record.registeredScanId, record.projectId, record.areaId], [`scan-${sessionId}`, place.projectId, undefined])
    assertEquals((await rows(server, `project-${place.projectId}`, sessionId)).length, 1)
  } finally {
    await server.stop()
  }
})

test('a Quest walk that was saved before its Place was merged stays the one scan in the Place that was kept', async () => {
  const server = await startServer()
  try {
    const [source, target] = [await newPlace(server, 'Studio'), await newPlace(server, 'House')]
    const filing = { projectId: source.projectId }
    const sessionId = await openWalk(server)
    const first = await finalize(server, sessionId, filing) // Its answer never reached the headset.
    assertEquals(first.status, 200, first.text)
    const merged = await server.post(`/projects/${target.projectId}/merge`, { sourceProjectId: source.projectId })
    assertEquals(merged.status, 200, merged.text)

    const again = await finalize(server, sessionId, filing)
    assertEquals(again.status, 200, again.text)
    assertEquals(
      [again.json<Saved>().registeredScanId, again.json<Saved>().projectId],
      [first.json<Saved>().registeredScanId, target.projectId],
    )
    assertEquals((await rows(server, `project-${target.projectId}`, sessionId)).length, 1)
    assertEquals((await rows(server, 'default', sessionId)).length, 0)
  } finally {
    await server.stop()
  }
})

test('a Place that cannot be read is not a Place that is gone, and other captures still have to name one that exists', async () => {
  const server = await startServer()
  try {
    const place = await newPlace(server, 'Studio')
    const [sessionId, stream] = [await openWalk(server), await openWalk(server)]
    const registry = await fs.readFile(server.projectsFile, 'utf8')
    await fs.writeFile(server.projectsFile, 'not json')
    const refused = await finalize(server, sessionId, { projectId: place.projectId })
    assertEquals(refused.status, 500, refused.text)
    assertFalse((await fs.readdir(server.scansDir)).includes(`${sessionId}.json`), 'nothing was filed anywhere')
    await fs.writeFile(server.projectsFile, registry)
    assertEquals((await finalize(server, sessionId, { projectId: place.projectId })).json<Saved>().projectId, place.projectId)

    const other = await server.post(`/sessions/${stream}/finalize`, { registerScan: true, source: 'session-stream', projectId: 'proj-gone' })
    assertEquals([other.status, other.json<Saved>().error], [404, 'Selected Place was not found'])
  } finally {
    await server.stop()
  }
})
