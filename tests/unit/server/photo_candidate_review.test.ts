import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals } from './assert.ts'
import { startServer, defaultWorldTokens } from './server_core_harness.ts'
import { writePhotoFixture } from './spatial_candidate_fixture.ts'
import type { ScanManifest } from '../../../src/world/types.ts'
import type { ReviewedPhotoCandidate } from '../../../server/agent_mcp/spatial_candidates.ts'

test('a reviewed photo match becomes one editable estimate only while its source is current', async () => {
  const sessionId = 'sess-chair-walk'
  const server = await startServer({ WORLD_STRICT_AUTH: '1' }, async ({ scansDir, sessionsDir }) => {
    const dir = sessionsDir + '/' + sessionId
    const meta = await writePhotoFixture(dir, { sessionId } as ScanManifest)
    await fs.writeFile(dir + '/session.json', JSON.stringify({ sessionId }))
    await fs.writeFile(scansDir + '/chair.glb', 'test')
    await fs.writeFile(scansDir + '/chair.json', JSON.stringify(meta))
  })
  try {
    const keys = await defaultWorldTokens(server)
    const editor = { bearer: keys['editor'] }
    const world = (await server.get('/worlds/default', editor)).json<{ scans: ScanManifest[] }>()
    const scanId = world.scans[0]!.scanId
    const url = '/worlds/default/photo-candidates/' + encodeURIComponent(scanId)
    const read = async () => (await server.get(url, editor)).json<{candidates: ReviewedPhotoCandidate[]}>().candidates
    assertEquals((await server.get(url, { bearer: keys['viewer'] })).status, 403)
    const [match] = await read()
    assert(match)
    assertEquals(match.observations.length, 4)
    const patch = { scope: 'object', scanId, targetId: scanId + ':user-' + match.id, label: 'Desk chair',
      create: { kind: 'object', origin: 'user', placedFrom: 'editor-photo' }, transform: { position: match.position } }
    const add = (body: unknown) => server.post('/worlds/default/patches', body, editor)
    assertEquals((await add({ ...patch, transform: { position: { x: 1, y: 2, z: 3 } } })).status, 409)
    const dir = server.sessionsDir + '/' + sessionId
    await fs.writeFile(dir + '/session.json', JSON.stringify({ sessionId, owner: { sub: 'other', email: 'owner@example.test' } }))
    assertEquals(await read(), [])
    assertEquals((await add(patch)).status, 409)
    await fs.writeFile(dir + '/session.json', JSON.stringify({ sessionId }))
    const path = dir + '/kf-00003.jpg'
    const backup = await fs.readFile(path)
    await fs.unlink(path)
    assertEquals((await add(patch)).status, 409)
    await fs.writeFile(path, backup)
    const added = await add(patch)
    assert(added.status === 200 || added.status === 201, String(added.status))
    assertEquals((await add(patch)).json<{ duplicate: boolean }>().duplicate, true)
    assertEquals(await read(), [])
    const edits = (await server.get('/worlds/default/patches', editor)).json<{ label: string }[]>()
    assertEquals(edits.map(p => p.label), ['Desk chair'])
  } finally { await server.stop() }
})
