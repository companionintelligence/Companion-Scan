import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OBSERVATIONS_PATH as path } from '../../../src/shared/field-observation.ts'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'
import { ObservationStore } from '../../../server/observations/store.ts'

const data = { id:'ac073bf1-014e-47ac-ba8a-52de939ec9b2', title:'Tag', capturedAt:1, updatedAt:2, checklist:[] }
const fingerprint = createHash('sha256').update(JSON.stringify(data)).digest('hex')
const reference = { id:data.id, fingerprint }
const api = path+'/delivery/'
const worker = '/api/scan/observation-delivery'
test('background field send survives process loss, reconciles on the same account only, and cannot modify an entry', async t => {
  const appDir = await mkdtemp(join(tmpdir(), 'scan-delivery-'))
  const second = 'another@example.com'
  const env = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL,second].join(',') }
  const mine = { bearer: await companionSession(), headers:{'X-Scan-Owner':encodeURIComponent('sub-'+TEST_EMAIL)} }
  const other = { bearer:await companionSession(second), headers:{'X-Scan-Owner':encodeURIComponent('sub-'+second)} }
  let server = await startServer(env, undefined, { appDir })
  t.after(async()=>{await server.stop();await rm(appDir,{recursive:true,force:true})})
  assert.equal((await server.post(api+'reserve',reference)).status,401)
  assert.equal((await server.post(api+'reserve',reference,{...mine,headers:other.headers})).status,403)
  const first = await server.post(api+'reserve',reference,mine)
  assert.equal(first.status,200)
  const {grant} = first.json<{grant:string}>()
  const job = {headers:{'X-Scan-Delivery':grant}}
  assert.equal((await server.post(api+'reserve',reference,mine)).status,409)
  assert.equal((await server.post(worker,{...data,title:'Tampered'},job)).status,403)
  assert.equal((await server.post(worker,data,{...job,bearer:other.bearer})).status,403)
  await server.stop()
  server = await startServer(env, undefined, { appDir })
  assert.equal((await server.post(worker,data,job)).status,204)
  await server.stop()
  server = await startServer(env, undefined, { appDir })
  assert.equal((await server.post(worker,data,job)).status,403)
  assert.equal((await server.post(api+'reserve',reference,mine)).status,409)
  assert.deepEqual((await server.post(api+'status',reference,other)).json(),{status:'held'})
  assert.deepEqual((await server.get(path,other)).json(),{observations:[]})
  const receipt=(await server.post(api+'status',reference,mine)).json<{receivedAt:number,status:string}>()
  assert.equal(receipt.status,'received')
  assert.equal((await server.post(path,data,mine)).json<{receivedAt:number}>().receivedAt,receipt.receivedAt)
  assert.equal((await server.get(path,mine)).json<{observations:unknown[]}>().observations.length,1)
})

test('expiry, owner withdrawal and suspended eligibility stop delayed jobs', async t => {
  const tmp=await mkdtemp(join(tmpdir(),'scan-grants-'))
  const store=new ObservationStore(tmp), owner={sub:'alice',email:'a@example.test'}
  t.after(async()=>{store.close();await rm(tmp,{recursive:true,force:true})})
  const one=store.reserveDelivery(owner,data.id,fingerprint,10)!
  assert.ok(!store.deliver(one.grant,data,one.expires,()=>true))
  const two=store.reserveDelivery(owner,data.id,fingerprint,one.expires)!
  assert.equal(store.deliveryState(owner,data.id,fingerprint,one.expires,true).status,'held')
  assert.ok(!store.deliver(two.grant,data,one.expires,()=>true))
  const three=store.reserveDelivery(owner,data.id,fingerprint,one.expires)!
  assert.ok(!store.deliver(three.grant,data,one.expires,()=>false))
  assert.deepEqual(store.list(owner),[])
})

test('an intervening foreground save then delete cannot be undone by a delayed job', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'scan-tombstone-'))
  const store = new ObservationStore(tmp)
  const owner = { sub: 'alice', email: 'a@example.test' }
  t.after(async () => { store.close(); await rm(tmp, { recursive:true, force:true }) })
  const { grant } = store.reserveDelivery(owner, data.id, fingerprint, 10)!
  assert.ok(store.save(owner, data, 20))
  assert.ok(store.forget(owner, data.id, data.updatedAt))
  assert.equal(store.deliver(grant, data, 30, () => true), false)
  assert.equal(store.reserveDelivery(owner, data.id, fingerprint, 40), null)
  assert.equal(store.deliveryState(owner, data.id, fingerprint, 50, false).status, 'conflict')
  assert.deepEqual(store.list(owner), [])
})

test('a fresh reservation and a restarted inbox discard expired grants without a second request', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const tmp = await mkdtemp(join(tmpdir(), 'scan-idle-grants-'))
  const store = new ObservationStore(tmp)
  const owner = { sub:'alice', email:'a@example.test' }
  let now = 100
  store.enableWorkExpiry(() => now)
  const grant = store.reserveDelivery(owner, data.id, fingerprint, now)!
  const db = new DatabaseSync(join(tmp,'.field-observations','observations.sqlite'), { readOnly:true })
  t.after(async () => { db.close(); store.close(); await rm(tmp,{recursive:true,force:true}) })
  const count = () => db.prepare('SELECT count(*) AS n FROM delivery').get()!.n
  now = grant.expires - 1
  t.mock.timers.tick(60_000)
  assert.equal(count(),1)
  now++
  t.mock.timers.tick(60_000)
  assert.equal(count(),0)
  const next = store.reserveDelivery(owner, data.id, fingerprint, now)!
  store.close()
  now = next.expires
  store.enableWorkExpiry(() => now)
  assert.equal(count(),0)
})

test('expiry discards shared projections and issuer metadata while keeping both private originals', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const tmp = await mkdtemp(join(tmpdir(), 'scan-idle-shares-'))
  const store = new ObservationStore(tmp)
  const owner = {sub:'alice', email:'a@example.test'}
  let now = 100
  store.enableWorkExpiry(() => now)
  const other = {...data, id:'00171aab-b23f-4ed8-b5a5-4131c670fd26'}
  const refs = [data,other].map(row => store.save(owner,row,now)!)
  assert.ok(store.issue(owner,data.id,data.updatedAt,{title:'Shared copy'},now + 60000))
  assert.ok(store.issuePair(owner,refs,['first','second'],now))
  const db = new DatabaseSync(join(tmp,'.field-observations','observations.sqlite'), { readOnly:true })
  t.after(async () => { db.close(); store.close(); await rm(tmp,{recursive:true,force:true}) })
  const counts = () => [
    db.prepare('SELECT count(*) AS n FROM inbox WHERE issuer IS NOT NULL OR projection IS NOT NULL').get()!.n,
    db.prepare('SELECT count(*) AS n FROM photoPairs').get()!.n,
    store.list(owner).length,
  ]
  assert.deepEqual(counts(),[1,1,2])
  now += 60000
  t.mock.timers.tick(60000)
  assert.deepEqual(counts(),[0,1,2])
  now += 3600000
  t.mock.timers.tick(60000)
  assert.deepEqual(counts(),[0,0,2])
  assert.deepEqual(store.read(owner,data.id,now)?.observation,data)
})
