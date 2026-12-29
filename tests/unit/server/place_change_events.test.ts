/**
 * A Place saved with PUT /projects/:id is announced on /events (`place-changed`). So is a scan filed in another room or
 * Place with PATCH /projects/:id/scans/:scanId (`scan-filed`). Another editor with the Place open shows them without a
 * reload (CI-Engineering#700). Each is scoped to the worlds it is about: a socket that asked for another world does not
 * get it.
 *
 *   node --test tests/unit/server/place_change_events.test.ts
 */
import { after, before, test } from 'node:test'
import { assert, assertEquals } from './assert.ts'
import { type RunningServer, startServer, writeScan } from './georef_server_support.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import type { Project } from '../../../src/world/types.ts'

const FLAT: Project = {
  projectId: 'proj-flat',
  name: 'Test flat',
  createdAt: 1,
  updatedAt: 1,
  floors: [{ floorId: 'floor-1', name: 'Ground Floor', level: 0, rooms: [] }],
  areas: [
    { areaId: 'area-living', name: 'Living room', kind: 'room', floorId: 'floor-1' },
    { areaId: 'area-kitchen', name: 'Kitchen', kind: 'room', floorId: 'floor-1' },
  ],
}

const OFFICE: Project = {
  projectId: 'proj-office',
  name: 'Test office',
  createdAt: 1,
  updatedAt: 1,
  floors: [{ floorId: 'floor-o', name: 'Ground Floor', level: 0, rooms: [] }],
}

const LIVING = 'living.glb'
const KITCHEN = 'kitchen.glb'

let server: RunningServer

before(async () => {
  server = await startServer({}, {
    seed: [FLAT, OFFICE],
    scans: async (dir) => {
      const at = Date.parse('2026-12-25T10:00:00.000Z')
      await writeScan(dir, 'living', { capturedAt: '2026-12-25T10:00:00.000Z', projectId: FLAT.projectId, areaId: 'area-living' }, at)
      await writeScan(dir, 'kitchen', { capturedAt: '2026-12-25T10:05:00.000Z', projectId: FLAT.projectId, areaId: 'area-kitchen' }, at)
    },
  })
  // The Places' worlds are built on first read, as an editor opening them does.
  for (const slug of ['project-proj-flat', 'project-proj-office']) {
    const read = await server.send('GET', `/worlds/${slug}`)
    assertEquals(read.status, 200, `${slug}: ${read.text}\n${server.log()}`)
  }
})

after(async () => {
  await server?.stop()
})

type Message = Record<string, unknown>

/** The messages /events sends from when it is opened, on a socket that asked for `world` if given. */
async function listen(world?: string): Promise<{ messages: Message[]; until(found: (message: Message) => boolean): Promise<Message | null>; close(): void }> {
  const ws = new WebSocket(`${server.base.replace(/^http/, 'ws')}/events${world ? `?world=${world}` : ''}`)
  const messages: Message[] = []
  ws.onmessage = (event) => {
    try {
      messages.push(JSON.parse(String(event.data)) as Message)
    } catch { /* not JSON */ }
  }
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('the socket did not open'))
  })
  return {
    messages,
    until: async (found) => {
      const deadline = Date.now() + 3_000
      while (Date.now() < deadline) {
        const message = messages.find(found)
        if (message) return message
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return null
    },
    close: () => ws.close(),
  }
}

const scopeOf = (message: Message | null): unknown => (message?.['scope'] as { slug?: unknown } | undefined)?.slug

test('a Place saved with a new address is announced as place-changed, with its new version, to its own world only', async () => {
  const all = await listen()
  const office = await listen('project-proj-office')
  try {
    const saved = await server.send('PUT', `/projects/${FLAT.projectId}`, { ...FLAT, address: '12 Mill Lane', expectedUpdatedAt: FLAT.updatedAt })
    assertEquals(saved.status, 200, saved.text)
    const version = (saved.json as Project).updatedAt
    const told = await all.until((message) => message['type'] === 'place-changed')
    assert(told, `the save is announced on /events\n${server.log()}`)
    assertEquals([told['projectId'], told['updatedAt'], scopeOf(told)], [FLAT.projectId, version, 'project-proj-flat'])
    assertEquals(office.messages.filter((message) => message['type'] === 'place-changed'), [], 'a socket of another world is not told')
  } finally {
    all.close()
    office.close()
  }
})

test('a scan put in another room of its Place is announced as scan-filed, once, to that Place\'s world', async () => {
  const all = await listen()
  try {
    const moved = await server.send('PATCH', `/projects/${FLAT.projectId}/scans/${scanIdFor(LIVING)}`, { floorId: 'floor-1', areaId: 'area-kitchen' })
    assertEquals(moved.status, 200, moved.text)
    const told = await all.until((message) => message['type'] === 'scan-filed')
    assert(told, `the move is announced on /events\n${server.log()}`)
    assertEquals([told['scanId'], told['scanIds'], told['projectId'], scopeOf(told)], [scanIdFor(LIVING), [scanIdFor(LIVING)], FLAT.projectId, 'project-proj-flat'])
    await new Promise((resolve) => setTimeout(resolve, 200))
    assertEquals(all.messages.filter((message) => message['type'] === 'scan-filed').length, 1, 'one world, one message')
  } finally {
    all.close()
  }
})

test('a scan filed in another Place is announced to the world it left and to the one it is in now, once to each socket', async () => {
  const all = await listen()
  const flat = await listen('project-proj-flat')
  const office = await listen('project-proj-office')
  try {
    const moved = await server.send('PATCH', `/projects/${OFFICE.projectId}/scans/${scanIdFor(KITCHEN)}`, {})
    assertEquals(moved.status, 200, moved.text)
    const left = await flat.until((message) => message['type'] === 'scan-filed')
    assert(left, 'the Place it left is told')
    assertEquals([left['scanIds'], left['projectId'], scopeOf(left)], [[scanIdFor(KITCHEN)], OFFICE.projectId, 'project-proj-flat'])
    const told = await office.until((message) => message['type'] === 'scan-filed')
    assert(told, 'the Place it is filed in is told')
    assertEquals([told['scanId'], told['projectId'], scopeOf(told)], [scanIdFor(KITCHEN), OFFICE.projectId, 'project-proj-office'])
    assert(await all.until((message) => message['type'] === 'scan-filed'), 'a socket that asked for no world is told')
    await new Promise((resolve) => setTimeout(resolve, 200))
    for (const [socket, name] of [[all, 'a socket of every world'], [flat, 'the world it left'], [office, 'the world it is in']] as const) {
      assertEquals(socket.messages.filter((message) => message['type'] === 'scan-filed').length, 1, `${name} hears of it once`)
    }
  } finally {
    all.close()
    flat.close()
    office.close()
  }
})
