import { test } from 'node:test'
import assert from 'node:assert/strict'
import { currentReconstructionSource, reconstructionGrants, verifyReconstructionInput } from '../../../server/world/reconstruction_grants.ts'
import type { WorldProject, WorldJob } from '../../../src/world/types.ts'

function fixture(failWrite = false) {
  const w = {shareSlug:'here',worldId:'a',members:[
    {memberId:'1',token:'edit',role:'editor'}, {memberId:'2',token:'view',role:'viewer'},
    {memberId:'3',token:'mcp',role:'editor',agentScope:'facts'}],
    scans:[{scanId:'s',sessionId:'session'}],jobs:[]} as unknown as WorldProject
  let clock = 1000, starts=0, stops=0, key='input'
  const api = reconstructionGrants({scope:'server',now:()=>clock,
    get:async slug => slug==='here'?w:null,edit:async (_,fn)=>{
      if (failWrite) {
        failWrite = false
        await fn(structuredClone(w))
        throw Error('disk write failed')
      }
      return fn(w)
    },
    fingerprint:async()=>({key,frames:18}),queue:(w,type,scanId)=>{
      if (w.jobs.length) return {job:w.jobs[0],created:false}
      const job = {jobId:'j',status:'queued',type,scanId} as WorldJob
      w.jobs.push(job)
      return {job,created:true}
    },start:async()=>{starts++},cancel:async()=>{stops++}})
  const request = (action:string, token:string, slug='here', body?:object) =>
    api.request('/'+slug+'/compute/'+action,{method:['status','events'].includes(action)?'GET':'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:action==='quote'? JSON.stringify(body??{scanId:'s',operation:'splat-train'}):undefined})
  const grant = async()=> (await (await request('quote','edit')).json() as {capability:string}).capability
  return {api, w, request, grant, stats:()=>[starts,stops], expire:(ms=3e6)=>{clock+=ms},change:()=>{key='new'}}
}

test('a quote is scoped to one editor, scan, place, operation and expiry',async()=>{
  const f=fixture()
  for (const k of ['view','mcp','invalid']) assert.equal((await f.request('quote',k)).status,403)
  assert.equal((await f.request('quote','edit','here',{operation:'keyframe-purge',scanId:'s'})).status,400)
  const key=await f.grant()
  assert.equal((await f.request('submit',key,'there')).status,403)
  f.change()
  assert.equal((await f.request('submit',key)).status,409)
  const next=await f.grant()
  f.w.members[0].revokedAt='revoked'
  assert.equal((await f.request('submit',next)).status,403)
  f.w.members[0].revokedAt=null
  f.expire()
  assert.equal((await f.request('submit',next)).status,403)
  assert.deepEqual(f.stats(),[0,0])
})

test('one job from repeated submits, only the original quote can cancel, completion is terminal',async()=>{
  const f=fixture(), key=await f.grant(), other=await f.grant()
  assert.equal((await f.request('submit',key)).status,202)
  for (const token of [key,other]) assert.equal((await f.request('submit',token)).status,200)
  assert.equal((await f.request('cancel',other)).status,409)
  assert.match(await (await f.request('events',key)).text(),/event: progress/)
  assert.equal((await f.request('cancel',key)).status,200)
  const complete=await (await f.request('events',key)).text()
  assert.match(complete,/event: complete/)
  assert.match(complete,/cancelled/)
  assert.doesNotMatch(complete,/capability|session|filename/)
  assert.equal((await f.request('cancel',key)).status,409)
  assert.deepEqual(f.stats(),[1,1])
})

test('mounting compute leaves existing links outside the grant middleware',async()=>{
  const { Hono } = await import('hono')
  const api = new Hono()
  const sample = fixture()
  api.route('/worlds',sample.api)
  api.get('/worlds/:slug/jobs',c=>c.json([]))
  const response = await api.request('/worlds/here/jobs?token=link')
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),null)
  assert.equal((await api.request('/worlds/here/compute/status?token=link')).status,400)
})

test('a failed save leaves the quote reusable, concurrent retries start exactly one job',async()=>{
  const f=fixture(true), key=await f.grant()
  f.api.onError((_,c)=>c.json({error:'write failed'},500))
  assert.equal((await f.request('submit',key)).status,500)
  assert.equal(f.w.jobs.length,0)
  assert.deepEqual(f.stats(),[0,0])
  const results=await Promise.all(Array.from({length:4},()=>f.request('submit',key)))
  assert.deepEqual(results.map(r=>r.status).sort(),[200,200,200,202])
  assert.deepEqual(f.stats(),[1,0])
  assert.equal((await f.request('cancel',key)).status,200)
})

test('tracking and cancellation outlive the quote without authorizing new jobs',async()=>{
  const f=fixture(), key=await f.grant()
  const result=await f.request('submit',key)
  assert.equal((await result.json() as {expires:number}).expires,1000+86400000)
  f.expire(4*60*60*1000)
  for (const action of ['status','events','submit']) assert.equal((await f.request(action,key)).status,200)
  f.w.members[0].revokedAt='revoked'
  assert.equal((await f.request('cancel',key)).status,403)
  f.w.members[0].revokedAt=null
  assert.equal((await f.request('cancel',key)).status,200)
  f.w.jobs=[]
  assert.equal((await f.request('submit',key)).status,409)
  f.expire(20*60*60*1000)
  assert.equal((await f.request('status',key)).status,403)
  assert.deepEqual(f.stats(),[1,1])
})

test('quoted jobs retain the input revision through dispatch; a changed or missing revision fails',async()=>{
  const f=fixture(), key=await f.grant()
  assert.equal((await f.request('submit',key)).status,202)
  const {payload}=f.w.jobs[0], scan=f.w.scans[0]
  assert.equal(payload?.reconstructionFingerprint,'input')
  await verifyReconstructionInput(scan,payload,async()=>({key:'input',frames:18}))
  await assert.rejects(verifyReconstructionInput(scan,payload,async()=>null),/changed/)
  await assert.rejects(verifyReconstructionInput(scan,payload,async()=>({key:'new',frames:19})),/changed/)
  await verifyReconstructionInput(scan,{evalHoldout:true},async()=>assert.fail('unquoted job'))
  f.change()
  const other=await f.grant()
  assert.equal((await f.request('submit',other)).status,409)
  assert.deepEqual(f.stats(),[1,0])
})

test('a stale Place row, missing session or one-sided Quest registration cannot authorize compute',async()=>{
  const {w} = fixture()
  const scan = w.scans[0]
  const meta = {sessionId:scan.sessionId,projectId:'here'}
  w.projectId = 'here'
  assert.equal(await currentReconstructionSource(w,scan,meta,''),true)
  assert.equal(await currentReconstructionSource(w,scan,null,''),false)
  assert.equal(await currentReconstructionSource(w,scan,{...meta,sessionId:'different'},''),false)
  assert.equal(await currentReconstructionSource(w,scan,{...meta,source:'quest-passthrough'},'absent-session'),false)
  assert.equal(await currentReconstructionSource(w,scan,{...meta,projectId:'moved'},''),false)
  w.projectId = null
  assert.equal(await currentReconstructionSource(w,scan,meta,''),false)
})
