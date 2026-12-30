import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { missingArtifact } from '../../../server/optional_manifest.ts'
import { optionalManifest, readArtifact } from '../../../src/viewer/artifact-read.ts'

const file = 'hall.floor-plan.manifest.json'
const parent = import.meta.filename
const missing = { code: 'ENOENT' }

test('only an optional manifest of a present parent is empty, never cached', async () => {
  const empty = await missingArtifact(missing, '1', file, parent, 'missing')
  assert.equal(empty.status, 204)
  assert.match(empty.headers.get('cache-control') ?? '', /no-store/)
  assert.deepEqual(await readArtifact(file, async () => empty), { state: 'not-run' })
  for (const [flag, name, path] of [
    [undefined, file, parent], ['0', file, parent], ['1', 'hall.floor-plan.json', parent],
    ['1', file, parent + '.missing'], ['1', file, import.meta.dirname],
  ] as const) {
    assert.equal((await missingArtifact(missing, flag, name, path, 'missing')).status, 404)
  }
  for (const code of ['EIO', 'EACCES']) {
    const broken = await missingArtifact({ code }, '1', file, parent, 'missing')
    assert.equal(broken.status, 503)
    assert.equal((await readArtifact(file, async () => broken)).state, 'error')
  }
})

test('discover scan and session layers without changing binary or ordinary JSON reads', () => {
  assert.equal(optionalManifest('/scans/' + file), '/scans/' + file + '?optional=1')
  const session = '/sessions/a/colmap-poses.manifest.json?v=2'
  assert.equal(optionalManifest(session), session + '&optional=1')
  for (const path of ['a.glb', '/scans/a.splat.ply', 'a.json', 'a.glb?q=a.manifest.json']) {
    assert.equal(optionalManifest(path), path)
  }
})
