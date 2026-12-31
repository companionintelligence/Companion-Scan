import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { inputs, replay } from '../../../scripts/replay-scan-session.mjs'
import { noFileLinks } from '../../support/links.ts'

async function walk(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'scan-http-replay-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const out = join(dir, 'outputs')
  const manifest = join(dir, 'keyframes.jsonl')
  const tag = { label: 'chair', confidence: 0.71, bbox: [0.07, 0.04, 0.34, 0.52] }
  const frames = ['green','blue','green'].map((background,index) => ({
    index, file: 'kf-0000' + index + '.jpg', timestamp: index * 300, frameTags: [tag], background,
  }))
  for (const {file,background} of frames) {
    await sharp({create: { width: 96, height: 80, channels: 3, background }}).jpeg().toFile(join(dir,file))
  }
  await writeFile(manifest, frames.map(row => JSON.stringify(row)).join('\n'))
  const args = ['--session',dir,'--out',out,'--geometry','transport','--retry','--detector','empty','--timeout','15']
  return { dir, manifest, out, args }
}

test('multipart Quest replay keeps native observations and recognizes identical bytes once across retries', async t => {
  const {out,args} = await walk(t)
  const r = await replay(args)
  assert.equal(r.passed,true)
  assert.deepEqual(r.recognition, {transfers:2, native:3, saved:3})
  assert.deepEqual(r.workers,{})
  assert.deepEqual(JSON.parse(await readFile(join(out,'report.json'),'utf8')),r)
  await assert.rejects(replay(args), {code:'EEXIST'})
})

test('replay refuses out-of-sequence frames and path escapes', async t => {
  const { dir, manifest, args } = await walk(t)
  for (const row of [{ index:1,file:'kf-00001.jpg' }, { index:0,file:'../kf-00000.jpg' }]) {
    await writeFile(manifest,JSON.stringify(row))
    await assert.rejects(inputs(dir), /canonical/)
  }
  await assert.rejects(replay([...args,'--pool']), /Transport/)
  await assert.rejects(replay([...args,'--expect','rescan']), /Transport/)
})

test('replay refuses linked files', { skip: noFileLinks }, async t => {
  const { dir, manifest } = await walk(t)
  await rm(manifest)
  await symlink('kf-00000.jpg',manifest)
  await assert.rejects(inputs(dir), /Invalid replay file/)
})
