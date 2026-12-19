import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reconstructionGrants } from '../../../server/world/reconstruction_grants.ts'
import type { WorldProject, WorldJob } from '../../../src/world/types.ts'

function fixture() {
  const w = {shareSlug:'here',worldId:'a',members:[
    {memberId:'1',token:'edit',role:'editor'}, {memberId:'2',token:'view',role:'viewer'},
    {memberId:'3',token:'mcp',role:'editor',agentScope:'facts'}],
    scans:[{scanId:'s',sessionId:'session'}],jobs:[]} as unknown as WorldProject
  let clock = 1000, starts=0, stops=0, key='input'
  const api = reconstructionGrants({scope:'server',now:()=>clock,
    get:async slug => slug==='here'?w:null,edit:async (_,fn)=>fn(w),
    fingerprint:async()=>({key,frames:18}),queue:(_,type,scanId)=>{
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
  return {w, request, grant, stats:()=>[starts,stops], expire:()=>{clock+=3e6},change:()=>{key='new'}}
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
