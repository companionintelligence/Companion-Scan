import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { kitchen } from './room_replay_fixture.ts'
import {
  builtWorldTokens,
  startServer,
  TEST_EMAIL,
  SIGN_IN_ON,
  companionSession,
} from './server_core_harness.ts'
import { runThingCorrespondence, thingLikesForScan } from '../../../server/thing_match.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import type { WorldProject } from '../../../src/world/types.ts'

test('private home history links three owned visits by evidence, survives a reload and rechecks access', async (t) => {
  const { inputs, area } = kitchen()
  const other = 'guest@example.com'
  const owner = { sub: 'sub-' + TEST_EMAIL, email: TEST_EMAIL }
  const second = { sub: 'sub-' + other, email: other }
  const records: Array<Record<string, unknown>> = [
    ...inputs.map((i) => i.meta),
    { ...inputs[1].meta, sessionId: 'walk-3', capturedAt: '2026-12-03T09:00:00.000Z' },
  ].map((meta) => ({ ...meta, owner }))
  const filename = (dir: string, n: number) => dir + '/180000000000' + n + '_kitchen'
  const server = await startServer(
    { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + other },
    async ({ scansDir, projectsFile }) => {
      await fs.writeFile(
        projectsFile,
        JSON.stringify([
          {
            projectId: 'place',
            name: 'Fixture',
            createdAt: 1,
            updatedAt: 1,
            areas: [area],
            floors: [],
            spatialFrame: { method: 'two-point-ground', frameId: 'frame-1' },
          },
        ]),
      )
      for (const [i, record] of records.entries()) {
        const base = filename(scansDir, i)
        await fs.writeFile(base + '.glb', new Uint8Array(2048))
        await fs.writeFile(base + '.json', JSON.stringify(record))
      }
    },
  )
  t.after(() => server.stop())
  const slug = 'project-place'
  const tokens = await builtWorldTokens(server, slug)
  const file = server.worldsDir + '/' + slug + '.json'
  const read = async (): Promise<WorldProject> => JSON.parse(await fs.readFile(file, 'utf8'))
  const world = await read()
  const scans = [...world.scans].sort((a, b) => a.filename.localeCompare(b.filename))
  assert.equal(scans.length, 3)
  const match = runThingCorrespondence(
    world,
    scans.flatMap((s, i) => thingLikesForScan(s, readSidecarDetections(records[i]['detections']))),
  )
  world.things = match.things
  world.thingObservations = match.observations
  await fs.writeFile(file, JSON.stringify(world))
  const auth = { bearer: await companionSession() },
    visitor = { bearer: await companionSession(other) }
  const path = '/worlds/' + slug + '/visit-comparison'
  const home = path + '/history'
  const list = { action: 'list', scans: scans.map((s) => s.scanId) }
  const pair = async (i: number) => {
    const ids = { earlierScan: scans[i].scanId, laterScan: scans[i + 1].scanId }
    const compare = await server.post(path, ids, auth)
    assert.equal(compare.status, 200, compare.text)
    const revision = compare.json<{ revision: string }>().revision
    assert.ok(revision, compare.text)
    const preview = { action: 'review', ...ids, revision }
    const checked = await server.post(home, preview, auth)
    assert.equal(checked.status, 200, checked.text)
    assert.doesNotMatch(checked.text, /Private address|thingId|positions|@|sessionId/)
    return { ...preview, action: 'link', approval: checked.json<{ approval: string }>().approval }
  }
  const a = await pair(0),
    b = await pair(1)
  assert.equal((await read()).homeLinks, undefined)
  assert.ok([401, 403].includes((await server.post(home, list)).status))
  if (tokens.editor)
    assert.ok([401, 403].includes((await server.post(home, a, { bearer: tokens.editor })).status))
  assert.equal((await server.post(home, a, visitor)).status, 409)
  assert.equal((await server.post(home, { ...a, owner }, auth)).status, 400)
  assert.equal((await server.post(home, { ...a, approval: b.approval }, auth)).status, 409)
  assert.equal((await server.post(home + '?token=test', a, auth)).status, 400)
  const replies = await Promise.all([a, a, b].map((data) => server.post(home, data, auth)))
  for (const r of replies) assert.equal(r.status, 200, r.text)
  const disk = await read()
  assert.equal(disk.homeLinks?.length, 2)
  assert.doesNotMatch(JSON.stringify(disk.homeLinks), /@|Kitchen|owner|thingId|frames|"lat":|photos|chair/)
  const visible = await server.get('/worlds/' + slug, auth)
  assert.equal(visible.status, 200)
  assert.doesNotMatch(visible.text, /homeLinks/)
  const history = await server.post(home, list, auth)
  assert.equal(history.status, 200, history.text)
  assert.equal(history.headers.get('cache-control'), 'private, no-store')
  const value = history.json<{
    groups: { visits: number; pairs: unknown[]; recurring: { visits: number }[] }[]
  }>()
  assert.equal(value.groups.length, 1, history.text)
  assert.equal(value.groups[0].visits, 3)
  assert.equal(value.groups[0].pairs.length, 2)
  assert.ok(value.groups[0].recurring.some((item) => item.visits === 3))
  assert.doesNotMatch(history.text, /moved|removed|missing|address|sessionId|owner|coordinates|@|worldPos/)
  assert.deepEqual((await server.post(home, list, visitor)).json(), { groups: [], stale: [], nextOffset: null })
  const unlink = { action: 'unlink', approval: a.approval }
  assert.equal((await server.post(home, unlink, visitor)).status, 409)
  const selected = await server.post(home, { ...list, scans: list.scans.slice(1) }, auth)
  assert.equal(selected.json<{ groups: { visits: number }[] }>().groups[0].visits, 2)
  await fs.writeFile(filename(server.scansDir, 1) + '.json', JSON.stringify({ ...records[1], owner: second }))
  const expired = await server.post(home, list, auth)
  assert.deepEqual(expired.json<{ groups: unknown[] }>().groups, [])
  assert.equal(expired.json<{ stale: string[] }>().stale.length, 2)
  assert.doesNotMatch(expired.text, /Kitchen|chair|table|scanId|owner/)
  assert.equal((await server.post(home, a, auth)).status, 409)
  assert.equal((await server.post(home, unlink, auth)).status, 200)
  assert.equal((await read()).homeLinks?.length, 1)
})
