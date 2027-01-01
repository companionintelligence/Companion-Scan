import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, readdir, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { evaluationSet, regression, stagedTrain } from '../../../server/splat/splat_candidate.ts'
import { holdoutRecord } from '../../../server/splat/splat_holdout.ts'

const fit = {
  status:'ok', evaluationSet:'identical',
  holdout:holdoutRecord({every:8, heldOutFrames:2, trainingFrames:14, psnr:33, ssim:.96, lpips:null,
    computedBy:'trainer', trainerVersion:null}),
}

test('only comparable image scores veto a replacement, geometry failure always does', () => {
  const worse = {...fit,holdout:{...fit.holdout,psnr:30}}
  assert.match(regression(fit,worse)!,/detail/)
  assert.equal(regression(fit,{status:'ok'}),undefined)
  assert.equal(regression(fit,{...worse,evaluationSet:undefined}),undefined)
  assert.equal(regression(fit,{...worse,evaluationSet:'changed'}),undefined)
  assert.match(regression(fit,{...fit,quality:{degenerate:true}})!,/geometry/)
  assert.equal(regression(fit,fit),undefined)
})

test('failed, cancelled or incomplete candidates leave the prior pair intact', async t => {
  const dir = await mkdtemp(join(tmpdir(),'candidate-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const ply = join(dir,'walk.splat.ply')
  const manifest = join(dir,'walk.splat-train.manifest.json')
  await writeFile(ply,'old')
  await writeFile(manifest,JSON.stringify(fit))
  for (const mode of ['failed','degenerate','cancelled','truncated','worse','cleanup','accepted']) {
    const controller = new AbortController()
    const attempt = stagedTrain(dir,'walk',controller.signal,async stem => {
      const candidate = mode === 'worse' ? {...fit,holdout:{...fit.holdout,ssim:.8}} :
        {...fit, quality:{degenerate:mode === 'degenerate'}}
      await writeFile(stem+'.splat.ply','new')
      if (mode !== 'truncated') await writeFile(stem+'.splat-train.manifest.json',JSON.stringify(candidate))
      if (mode === 'cancelled') controller.abort()
      return {status:mode === 'failed' ? 'error':'ok',manifest:candidate}
    },undefined,async () => { if (mode === 'cleanup') throw Error('test cleanup failure') })
    if (mode === 'accepted') {
      await attempt
      assert.equal(await readFile(ply,'utf8'),'new')
      assert.equal(await readFile(join(dir,'walk.splat-other.ply'),'utf8'),'old')
    } else {
      if (['worse','degenerate'].includes(mode)) assert.equal((await attempt).keptPrevious,true)
      else await assert.rejects(attempt)
      assert.equal(await readFile(ply,'utf8'),'old')
      assert.deepEqual(JSON.parse(await readFile(manifest,'utf8')),fit)
    }
    // A build that lost is kept beside the one that is shown. One that failed or came out misshapen is not.
    assert.equal((await readdir(dir)).length,['worse','cleanup','accepted'].includes(mode) ? 4 : 2)
  }
})

test('a skipped retrain is returned as a skip and publishes nothing over the prior pair', async t => {
  const dir = await mkdtemp(join(tmpdir(),'candidate-skip-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const ply = join(dir,'walk.splat.ply')
  const manifest = join(dir,'walk.splat-train.manifest.json')
  await writeFile(ply,'old')
  await writeFile(manifest,JSON.stringify(fit))
  const skipped = {status:'skipped', skippedReason:'Brush binary not found'}
  let published = 0
  const result = await stagedTrain(dir,'walk',undefined,async stem => {
    // As the trainers write a skip: its manifest and a log but no model.
    await writeFile(stem+'.splat-train.manifest.json',JSON.stringify(skipped))
    await writeFile(stem+'.splat-train.log','no trainer')
    return {status:'skipped',manifest:skipped}
  },async () => { published++ },async () => { published++ })
  assert.deepEqual(result,{status:'skipped',manifest:skipped,keptPrevious:true})
  assert.equal(published,0)
  assert.equal(await readFile(ply,'utf8'),'old')
  assert.deepEqual(JSON.parse(await readFile(manifest,'utf8')),fit)
  assert.deepEqual((await readdir(dir)).sort(),['walk.splat-train.manifest.json','walk.splat.ply'])
})

test('a changed reference image or lens makes the comparison inapplicable', async t => {
  const dir = await mkdtemp(join(tmpdir(),'check-set-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  await mkdir(join(dir,'images'))
  const file = 'images/kf-00000.jpg'
  const lens = (fx:number) => writeFile(join(dir,'transforms.json'),
    JSON.stringify({frames:[{file_path:file,fx},{}]}))
  const id = () => evaluationSet(dir,2,480,2)
  await lens(100)
  await writeFile(join(dir,file),'frame A')
  const first = await id()
  assert.ok(first)
  await lens(120)
  assert.notEqual(await id(),first)
  await lens(100)
  await writeFile(join(dir,file),'frame B')
  assert.notEqual(await id(),first)
})
