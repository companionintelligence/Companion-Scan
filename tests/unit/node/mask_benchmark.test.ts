import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { benchmark } from '../../../scripts/bench-mask-engines.mjs'

test('mask benchmark keeps the original private session intact, continues on failure and removes copies', async t => {
  const source = await mkdtemp(join(tmpdir(), 'mask-benchmark-'))
  t.after(() => rm(source, { recursive: true, force: true }))
  for (const file of ['grounded-sam2.json', 'kf-00001.jpg', 'kf-00002.jpg', 'ignored.jpg', 'keyframes.jsonl']) {
    await writeFile(join(source, file), 'original')
  }
  let folder = ''
  const selections: string[][] = []
  const rows = await benchmark(source, ['grounded-sam2', 'rf-detr-seg-small'], async (dir: string, payload: { engine: string }) => {
    assert.notEqual(dir, source)
    folder = dir
    selections.push((await readdir(dir)).filter(n => n.endsWith('.jpg')).sort())
    await writeFile(join(dir, 'grounded-sam2.json'), 'changed')
    if (payload.engine === 'grounded-sam2') throw new Error('unavailable')
    return { status: 'ok', frames: 2, instances: 7, medianFrameMs: 42, device: 'cpu' }
  })
  assert.deepEqual(selections, Array(2).fill(['kf-00001.jpg', 'kf-00002.jpg']))
  assert.equal(rows[0].status, 'failed')
  assert.equal(rows[1].medianFrameMs, 42)
  assert.equal(await readFile(join(source, 'grounded-sam2.json'), 'utf8'), 'original')
  await assert.rejects(access(folder))
  await assert.rejects(benchmark(source, ['unknown']), /Choose from/)
})
