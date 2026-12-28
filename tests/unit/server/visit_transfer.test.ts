import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { defaultWorldTokens, startServer } from './server_core_harness.ts'
import type { WorldProject } from '../../../src/world/types.ts'

test('only an owner can prepare reviewed visits, with stable revisions and no raw evidence', async t => {
  const server = await startServer({ CI_MEMORY_WEB_ORIGIN: 'https://memory.example' }, async ({ scansDir }) => {
    for (const index of [0, 1]) {
      const name = scansDir + '/180000000000' + index + '_workshop'
      await writeFile(name + '.glb', new Uint8Array(2048))
      await writeFile(name + '.json', JSON.stringify({
        capturedAt: '2026-11-1' + index + 'T18:00:00.000Z', scaleKind: 'metric',
        calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
        projectTransform: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],
        notes: 'private note', photo: 'secret.jpg',
        detections: [
          { label: 'lamp', confidence: 0.95, worldPos: { x: 3 + index * 0.5, y: 0.4, z: 1 }, placement: 'depth' },
          ...index ? [] : [{ label: 'drill', confidence: 0.95, worldPos: { x: 2, y: 0.4, z: 0.5 }, placement: 'depth' }],
        ],
      }))
    }
  })
  t.after(() => server.stop())
  const { owner, editor, viewer } = await defaultWorldTokens(server)
  const path = server.worldsDir + '/default.json'
  const world = JSON.parse(await readFile(path, 'utf8')) as WorldProject
  for (const s of world.scans) {
    s.calibrationFrameId = 'shared-frame'
    s.calibrationToleranceM = 0.06
    s.areaId = 'room'
  }
  await writeFile(path, JSON.stringify(world))
  const [earlierScan, laterScan] = world.scans.sort((a, b) => a.filename.localeCompare(b.filename)).map(s => s.scanId)
  const route = '/worlds/default/visit-transfer'
  const read = async () => {
    const result = await server.post('/worlds/default/visit-comparison', { earlierScan, laterScan }, { bearer: owner })
    assert.equal(result.status, 200, result.text)
    return result.json<{ revision: string }>().revision
  }
  const query = { earlierScan, laterScan, revision: await read(), includeEarth: false }
  assert.ok(query.revision)
  for (const bearer of [editor, viewer]) assert.equal((await server.post(route, query, { bearer })).status, 403)
  assert.equal((await server.post(route, query, { token: owner })).status, 400)
  assert.equal((await server.post(route, { ...query, photos: true }, { bearer: owner })).status, 400)
  assert.equal((await server.post(route, { ...query, revision: '0'.repeat(32) }, { bearer: owner })).status, 409)
  const prepare = async () => {
    const r = await server.post(route, query, { bearer: owner })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
    assert.equal(r.headers.get('X-Companion-Memory-Origin'), 'https://memory.example')
    assert.doesNotMatch(r.text, /private note|secret|\.jpg|\.glb|owner-|shared-frame|180000000000/)
    return r.json<{ schema: string; visits: Array<{ revision: number; visitId: string; objects: Array<{
      objectId: string; label: string; positionM: number[]; accuracyM: number; earth: null
    }> }> }>()
  }
  const first = await prepare()
  assert.equal(first.schema, 'companion.visits.v1')
  assert.deepEqual(first.visits.map(v => v.revision), [1,1])
  assert.deepEqual(first.visits.map(v => v.objects.length), [2,1])
  const lamps = first.visits.map(v => v.objects.find(o => o.label.toLowerCase() === 'lamp')!)
  assert.equal(lamps[0]!.objectId, lamps[1]!.objectId)
  assert.deepEqual(lamps.map(o => o.positionM[0]), [3,3.5])
  assert.deepEqual(lamps.map(o => o.accuracyM), [0.06,0.06])
  assert.ok(lamps.every(o => o.earth === null))
  assert.deepEqual(await prepare(), first)
  // The saved Place can retain a sortable timestamp even when a source is missing or changed.
  // A refresh must never promote its export or file time to a capture in Memory.
  for (const i of [0, 1]) {
    const filename = server.scansDir + '/180000000000' + i + '_workshop.json'
    const original = await readFile(filename, 'utf8')
    const fields = JSON.parse(original)
    for (const capturedAt of [undefined, '2026-11-1' + i, '2026-02-30T18:00:00Z', '2026-11-12T18:00:00Z']) {
      await writeFile(filename, JSON.stringify({ ...fields, exportedAt: fields.capturedAt, capturedAt }))
      query.revision = await read()
      const result = await server.post(route, query, { bearer: owner })
      assert.equal(result.status, 422)
      assert.match(result.text, /capture time/)
      assert.doesNotMatch(result.text, /visitId|secret|lamp/i)
    }
    await writeFile(filename, JSON.stringify({ ...fields, capturedAt: '2026-11-1' + i + 'T19:00:00+01:00' }))
    query.revision = await read()
    assert.deepEqual(await prepare(), first)
    await writeFile(filename, original)
  }
  query.revision = await read()
  const stored = JSON.parse(await readFile(path, 'utf8')) as WorldProject
  stored.name = 'Second name'
  await writeFile(path, JSON.stringify(stored))
  assert.deepEqual((await prepare()).visits.map(v => v.revision), [2,2])
  assert.doesNotMatch((await server.get('/worlds/default', { bearer: viewer })).text, /visitVersions|visitSource/)
  delete stored.visitSource
  await writeFile(path, JSON.stringify(stored))
  assert.notEqual((await prepare()).visits[0]!.visitId, first.visits[0]!.visitId)
  stored.scans[0]!.calibrationFrameId = 'other-frame'
  await writeFile(path, JSON.stringify(stored))
  const blocked = await server.post('/worlds/default/visit-comparison', { earlierScan, laterScan }, { bearer: owner })
  assert.equal(blocked.status, 200)
  assert.deepEqual(blocked.json<{ needsAlignment: boolean }>().needsAlignment, true)
  assert.equal((await server.post(route, query, { bearer: owner })).status, 409)
  for (const scan of stored.scans) delete scan.calibrationFrameId
  await writeFile(path, JSON.stringify(stored))
  query.revision = await read()
  assert.equal((await server.post(route, query, { bearer: owner })).status, 409)
})
