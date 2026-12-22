import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { indoorSamples, pooledMaskSample } from '../../../server/indoor_sampling.ts'

const picks = (...ids: number[]) => ids.map(n => 'kf-' + String(n).padStart(5, '0') + '.jpg')

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'indoor-sampling-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = picks(0, 1, 2, 3, 4, 5, 6)
  await Promise.all(files.map(name => writeFile(join(dir, name), 'jpeg')))
  const controller = new AbortController()
  const sample = (bin: string, anchors: (names: string[]) => Promise<string>, limit = 4) =>
    indoorSamples(dir, limit, bin, controller.signal, anchors)
  return { dir, files, controller, sample }
}

test('even picks survive missing geometry tools and in-budget walks skip the preliminary worker', async t => {
  const { files, sample } = await fixture(t)
  const never = async () => assert.fail('no partial inference when selection is unavailable')
  assert.deepEqual(await sample('missing-indoor-worker', never, 8), { frames: files, sampling: 'even' })
  assert.deepEqual(await sample('missing-indoor-worker', never), { frames: picks(0, 2, 4, 6), sampling: 'even' })
})

test('selection retains every inferred anchor, ignores paths outside the candidate set and propagates worker failures',
  { skip: process.platform === 'win32' }, async t => {
    const { dir, sample, controller } = await fixture(t)
    // Stand-in selector. The callback returns a test value in place of an evidence path.
    const worker = join(dir, 'worker')
    await writeFile(worker, `#!/usr/bin/env node
console.log(process.argv.includes('--anchors') ? process.argv.at(-1) : '${JSON.stringify(picks(5, 1))}')
`, { mode: 0o700 })
    const ok = await sample(worker, async names => {
      assert.deepEqual(names, picks(1, 5))
      return JSON.stringify(picks(6, 5, 1, 4))
    })
    assert.deepEqual(ok, { frames: picks(1, 4, 5, 6), sampling: 'adaptive' })
    for (const invalid of [picks(0, 2, 3, 5), picks(1, 1, 5, 6), [...picks(1, 5, 6), '../other.jpg']]) {
      assert.deepEqual(await sample(worker, async () => JSON.stringify(invalid)),
        { frames: picks(0, 1, 5, 6), sampling: 'anchors-even' })
    }
    await assert.rejects(sample(worker, async () => { throw Error('model failed') }), /model failed/)
    await assert.rejects(sample(worker, async () => {
      controller.abort(new Error('cancelled'))
      return ''
    }), /cancelled/)
  })

test('pool saves room for the walk and reviews rare, weak and missing headings without depth', async t => {
  const { dir, files, controller } = await fixture(t)
  const tags = (label:string, confidence:number) => [{label,confidence,bbox:[.2,.3,.5,.6]}]
  const rows = files.map((file,index) => ({ file,index,epoch:0,arRunId:'one',
    pose:{rotation:index===5?{x:0,y:1,z:0,w:0}:{x:0,y:0,z:0,w:1}},
    motionBlurPx:index===1?8:0,
    frameTags:index===1?tags('oven',.4):index===3?tags('potted plant',.42):tags('chair',.86),
  }))
  const save=()=>writeFile(join(dir,'keyframes.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n'))
  await save()
  const choose=()=>indoorSamples(dir,4,'missing',controller.signal,async()=>assert.fail('no depth'),true)
  assert.deepEqual(await choose(), {frames:picks(0,3,5,6),sampling:'priority',attention:{rare:1,weak:1,directions:1}})
  const fixed = () => pooledMaskSample(dir,4,picks(0,2,4,6),controller.signal)
  assert.deepEqual(await fixed(),await choose())
  rows[3]!.file='../other.jpg'
  await save()
  assert.deepEqual(await choose(),{frames:picks(0,2,4,6),sampling:'even'})
  assert.deepEqual((await fixed()).frames,picks(0,2,4,6))
})

test('a duplicate weak tag cannot displace a new heading or join unrelated tracking runs', async t => {
  const {dir,files,controller}=await fixture(t)
  const rows=files.map((file,index)=>({
    file,index,epoch:0,arRunId:'run',
    pose:{rotation:index===6?{x:0,y:1,z:0,w:0}:{x:0,y:0,z:0,w:1}},
    frameTags:[0,3].includes(index)?[{label:'chair',confidence:.41,bbox:[0,.1,.4,.7]}]:[],
  }))
  const sample=async()=>{
    await writeFile(join(dir,'keyframes.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n'))
    return indoorSamples(dir,2,'missing',controller.signal,async()=>assert.fail('no depth'),true)
  }
  assert.deepEqual(await sample(), {frames:picks(3,6),sampling:'priority',attention:{rare:0,weak:0,directions:1}})
  rows[6]!.epoch = 1
  assert.equal((await sample()).sampling,'even')
})
