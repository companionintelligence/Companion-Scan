import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ScanManifest } from '../../../src/world/types.ts'
import { placeGlb } from '../../../src/viewer/place-export.ts'

const place = { shareSlug: 'test', worldId: 'world', scans: [{ scanId: 'one' } as ScanManifest] }
const job = { jobId: 'test-job', worldId: 'world', type: 'export-world', status: 'completed', artifacts: [{
  type: 'world-glb', metadata: { bytes: 25, scanCount: 1, missingScans: [], sourceRevision: 'source', sha256: 'file' },
}] }
const noop = async () => {}

test('viewer only reads, and an unfinished export never falls back to queueing', async () => {
  const calls: string[] = []
  await assert.rejects(placeGlb(place, false, async (path, init) => {
    calls.push(path)
    assert.equal(init.method, undefined)
    return Response.json([{ ...job, status: 'processing' }])
  }, noop, noop), /Ask an editor/)
  assert.deepEqual(calls, ['/worlds/test/jobs'])
})

test('editor watches the exact requested job and a refusal never downloads a previous file', async () => {
  const calls: string[] = []
  await assert.rejects(placeGlb(place, true, async (path, init) => {
    calls.push(path)
    return init.method === 'POST' ? Response.json({ ...job, status: 'queued' })
      : Response.json([{ ...job, jobId: 'other' }, { ...job, status: 'failed' }])
  }, noop, noop), /did not finish/)
  assert.deepEqual(calls, ['/worlds/test/jobs', '/worlds/test/jobs'])
})

test('only verified binary responses become downloads, even for an already completed job', async () => {
  for (const [response, message] of [
    [new Response('', { status: 403 }), /sign-in/],
    [new Response('', { status: 409 }), /changed/],
    [new Response('<html>Sign in</html>'), /incomplete/],
    [new Response('short', { headers: { 'Content-Type': 'model/gltf-binary' } }), /incomplete/],
  ] as const) {
    await assert.rejects(placeGlb(place, false, async path => {
      if (path.endsWith('/jobs')) return Response.json([job])
      assert.equal(path, '/worlds/test/export.glb?jobId=test-job')
      return response
    }, noop, noop), message)
  }
})

for (const editor of [false, true]) test('the ordinary Place download never silently returns opt-in GeoPose data to ' +
  (editor ? 'an editor' : 'a viewer'), async () => {
  const geo = { ...job, updatedAt: '2026-12-02', payload: { includeGeoPose: true } }
  const calls: string[] = []
  await assert.rejects(placeGlb(place, editor, async (path, init) => {
    calls.push(path)
    return Response.json(init.method === 'POST' ? geo : [
      { ...job, jobId: 'older', updatedAt: '2026-12-01' }, geo,
    ])
  }, noop, noop), /GeoPose/)
  assert.deepEqual(calls, ['/worlds/test/jobs'], 'no request for the shared file or an older job')
})
