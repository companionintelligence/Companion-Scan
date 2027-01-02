import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { RoomQueue } from '../../../server/room/room_queue.ts'
import { publishRoom, roomBuiltNote } from '../../../server/room/reconstruct.ts'
import { withGeometry } from '../../../server/register/open3d.ts'

test('room builds queue in order, reject overload and release after failure or cancellation', async () => {
  const queue = new RoomQueue(2)
  const seen: number[] = []
  const abort = new AbortController()
  let release!: () => void
  const block = new Promise<void>(resolve => { release = resolve })
  const a = queue.run(async () => { seen.push(1); await block; throw Error('failed') })
  const b = queue.run(async () => seen.push(2), abort.signal)
  const c = queue.run(async () => seen.push(3))
  await assert.rejects(queue.run(async () => seen.push(4)), /busy/)
  abort.abort()
  await assert.rejects(b, {name:'AbortError'})
  await assert.rejects(queue.run(async () => seen.push(5), abort.signal), {name:'AbortError'})
  const d = queue.run(async () => seen.push(6))
  assert.deepEqual(seen,[1])
  release()
  await assert.rejects(a, /failed/)
  await Promise.all([c,d])
  await queue.run(async () => seen.push(7))
  assert.deepEqual(seen,[1,3,6,7])
})

test('cancellation between dequeue and dispatch does not leak the execution slot', async () => {
  const ac = new AbortController()
  const queue = new RoomQueue(0)
  const pending = queue.run(async () => assert.fail(), ac.signal)
  ac.abort()
  await assert.rejects(pending, {name:'AbortError'})
  assert.equal(await queue.run(async () => 1), 1)
})

test('only a fusion deadline may select the committed checkpoint and all paths clean up', async t => {
  const workspace = await mkdtemp(join(tmpdir(),'checkpoint-test-'))
  t.after(() => rm(workspace,{recursive:true,force:true}))
  for (const mode of ['complete','deadline','race','abort','error','align','partial','stale']) {
    const ac = new AbortController()
    const result = withGeometry(process.execPath, mode === 'align' ? 'align' : 'fuse', ac.signal, async dir => {
      const sub = join(dir, mode === 'partial' ? 'checkpoint.tmp' : 'checkpoint')
      await mkdir(sub)
      await writeFile(join(sub,'mesh'),'base')
      await writeFile(join(dir,'mesh'),mode === 'complete' ? 'full' : 'incomplete')
    }, async (dir, checkpoint) => {
      const content = await readFile(join(dir,'mesh'),'utf8')
      if (mode === 'stale') ac.abort()
      return [content,!!checkpoint]
    }, workspace, async () => {
      if (mode === 'abort') ac.abort()
      return {success:mode === 'complete'||mode === 'race',code:0,signal:null,
        stderr:new Uint8Array(),stdout:new Uint8Array(),
        timeoutReason:['complete','error'].includes(mode) ? null : 'timed out after 90 s'}
    })
    if (mode === 'partial') await assert.rejects(result, {code:'ENOENT'})
    else assert.deepEqual(await result, mode === 'complete' ? ['full',false] :
      ['deadline','race'].includes(mode) ? ['base',true] : undefined)
    assert.deepEqual(await readdir(workspace),[])
  }
})

test('an initial mesh is recoverable but cannot replace a previous result',async t => {
  const dir = await mkdtemp(join(tmpdir(),'publish-room-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const model = join(dir,'model')
  const file = join(dir,'incoming')
  await writeFile(file,'base')
  await publishRoom(file,model,true)
  await rm(file)
  assert.equal(await readFile(model,'utf8'),'base')
  await writeFile(file,'full')
  await publishRoom(file,model,false)
  await writeFile(file,'partial')
  await assert.rejects(publishRoom(file,model,true),/Kept the previous/)
  assert.equal(await readFile(model,'utf8'),'full')
})

test('the result identifies a preview and counts fused triangles', () => {
  assert.match(roomBuiltNote({ depthFallback: 'checkpoint', cameras: 3, triangles: 0, points: 7,
    fieldNote: 'Retry.', fusedDepth: { triangles: 87 } }), /^Room preview from 3 camera views. 87 triangles/)
})

test('interactive rebuilds may pass automatic work once, without starving older scans', async () => {
  const queue = new RoomQueue()
  const order: number[] = []
  const ac = new AbortController()
  const job = (id: number, auto=false, signal?: AbortSignal) =>
    queue.run(async () => order.push(id), signal, auto)
  const tasks = [job(0), job(1,true), job(2,true), job(3), job(4,false,ac.signal), job(5), job(6)]
  ac.abort()
  const results = await Promise.allSettled(tasks)
  assert.equal(results[4]?.status,'rejected')
  assert.deepEqual(order,[0,3,1,5,2,6])
})

test('deadline selects the last validated mesh, with the first stage intact on bad detail', async t => {
  const folder = await mkdtemp(join(tmpdir(),'checkpoint-detail-'))
  t.after(() => rm(folder,{recursive:true,force:true}))
  for (const state of ['valid','corrupt','aborted']) {
    const ac = new AbortController()
    let baseReads=0
    const value = await withGeometry(process.execPath, 'fuse', ac.signal, async () => {}, async (path, stage) => {
      if (stage === 'detail') {
        assert.equal(path.endsWith('checkpoint-detail'),true)
        if (state === 'aborted') ac.abort()
        if (state !== 'valid') throw Error('invalid mesh')
      } else baseReads++
      return stage
    }, folder, async () => ({code:137,signal:null,success:false,stdout:new Uint8Array(),
      stderr:new Uint8Array(),timeoutReason:'timed out after 90 s'}))
    assert.equal(value,state === 'valid' ? 'detail' : state === 'aborted' ? undefined : 'base')
    assert.equal(baseReads,Number(state === 'corrupt'))
    assert.deepEqual(await readdir(folder),[])
  }
})
