import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { retainMaskSeeds } from '../../../server/compute/mask_identity.ts'
import { GROUNDED_MASKS } from '../../../server/grounded_sam2.ts'
import { readScanTags } from '../../../server/scan_tags.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

const names = ['kf-00001.jpg', 'kf-00002.jpg', 'kf-00003.jpg']
const scan = { sessionId: 'session-a', scanId: 'scan-a' }
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const lines = names.map(file => JSON.stringify({file, epoch: 0, imageSha256: digest(file)}))
function batch(...tracks: number[][]) {
  const frames = names.map((file, i) => ({
    file, width: 40, height: 40, sha256: digest(file), depthSha256: digest(file+'.depth'),
    recordSha256: digest(lines[i]), epoch: 0, depthSource: 'color-frame',
    instances: [{label:'chair', bboxPx:[3,5,12,14], detectorScore:.91, areaPx:100, predictedIoU:.96,
      review:[] as string[], maskPng:Buffer.from(file).toString('base64'), depthCoverage:1, depthSamples:100}],
  }))
  return {schemaVersion:1, ...scan, engine:'grounded-sam2', frames,
    objects:tracks.map(track => ({label:'chair', confidence:.91, worldPos:{x:1,y:2,z:3},
      visibleSizeM:{x:1,y:2,z:1}, views:Object.fromEntries(track.map(i=>[names[i],0])) as Record<string, number>}))}
}

test('a new earlier frame does not unbind an unchanged measured tag or substitute old evidence', async t => {
  const folder = await fs.mkdtemp(join(tmpdir(), 'seed-'))
  t.after(() => fs.rm(folder, {recursive:true, force:true}))
  const path = join(folder, GROUNDED_MASKS)
  const read = async () => (await readScanTags(join(folder,'scan'), scan as ScanManifest, folder)).candidates[0]
  await fs.writeFile(join(folder,'keyframes.jsonl'), lines.join('\n')+'\n')
  await fs.writeFile(path, JSON.stringify(batch([1,2])))
  const original = await read()
  const next = batch([0,1,2])
  next.objects[0].worldPos.x = 2
  next.frames[1].instances.unshift({...next.frames[1].instances[0], maskPng:'changed'})
  next.objects[0].views[names[1]] = 1
  assert.equal(await retainMaskSeeds(path,next), true)
  await fs.writeFile(path, JSON.stringify(next))
  const updated = await read()
  assert.equal(updated.objectId,original.objectId)
  assert.equal(updated.evidence.meshInputId,original.objectId)
  assert.equal(updated.evidence.viewCount,3)
  assert.equal(updated.worldPos.x,2)
  assert.equal(await retainMaskSeeds(path, next), false)
})

test('changed inputs, ambiguous splits and merges, and wildlife cannot transfer an old seed', async t => {
  const folder = await fs.mkdtemp(join(tmpdir(), 'seed-'))
  t.after(() => fs.rm(folder, {recursive:true, force:true}))
  const path = join(folder, GROUNDED_MASKS)
  const unchanged = async (old: ReturnType<typeof batch>, next = batch([0,1,2])) => {
    await fs.writeFile(path, JSON.stringify(old))
    const original = JSON.stringify(next)
    assert.equal(await retainMaskSeeds(path,next),false)
    assert.equal(JSON.stringify(next),original)
  }
  const prior = batch([1,2])
  await unchanged({...prior,scanId:'another'})
  await unchanged({...prior,sessionId:'other'})
  await unchanged({...prior,engine:'room-crosscheck'})
  await unchanged(batch([1],[2]))
  await unchanged(prior, batch([0,1],[2]))
  await unchanged(prior, batch([0,1],[1,2]))
  await unchanged(prior, batch([0,2]))
  await unchanged({...prior,engine:'megadetector-sam2'}, {...batch([0,1,2]),engine:'megadetector-sam2'})
  for (const key of ['sha256','depthSha256','recordSha256'] as const) {
    const next = batch([0,1,2])
    next.frames[1][key] = digest('replacement')
    await unchanged(prior, next)
  }
  for (const mask of [{maskPng:'new'}, {review:['weak-evidence']}, {bboxPx:[0,0,5,5]}]) {
    const next = batch([0,1,2])
    Object.assign(next.frames[1].instances[0],mask)
    await unchanged(prior,next)
  }
})
