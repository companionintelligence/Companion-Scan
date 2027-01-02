import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { companionSession, defaultWorldTokens, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

test('photo-only Quest sessions publish retained evidence, never a guessed object', async () => {
  const sent: { objects:unknown[]; sightings: {frame:number;label:string}[] }[] = []
  const receiver = createServer(async (req,res) => {
    let raw = ''
    for await (const data of req) raw += data
    sent.push(JSON.parse(raw).snapshot)
    res.writeHead(201,{'Content-Type':'application/json'}).end(JSON.stringify({
      id:'00000000-0000-4000-8000-000000000001',revision:sent.length,
    }))
  })
  receiver.listen(0,'127.0.0.1')
  await once(receiver,'listening')
  try {
    const address = receiver.address()
    assert.ok(address && typeof address !== 'string')
    const server = await startServer({...SIGN_IN_ON,CI_SERVER_URL:'http://127.0.0.1:'+address.port+'/api',CI_SERVER_TOKEN:'fixture-only'})
    try {
      const owner = { bearer:await companionSession() }
      const {sessionId} = (await server.post('/sessions',{},owner)).json<{sessionId:string}>()
      const base = '/sessions/'+sessionId
      for(const index of [0,2]){
        const form = new FormData()
        form.set('image',new Blob([new Uint8Array(600)],{type:'image/jpeg'}),'test.jpg')
        form.set('meta',JSON.stringify({index,timestamp:index*3000,frameTags:['chair','person','hidden note'].map(
          label=>({label,confidence:0.86,bbox:[0.1,0.2,0.6,0.7],privateField:'discard'}))}))
        const upload = await server.request('POST',base+'/keyframes',{...owner,body:form})
        assert.equal(upload.status,200,upload.text)
      }
      const finish = await server.post(base+'/finalize',{registerScan:true,source:'quest-passthrough'},owner)
      assert.equal(finish.status,200,finish.text)
      const route='/worlds/default/scene-graph'
      async function publish(){
        const view=(await server.get(route,owner)).json<{revision:number;version:string}>()
        const result=await server.post(route+'/publish',{expectedRevision:view.revision,expectedVersion:view.version},owner)
        assert.equal(result.status,200,result.text)
        return sent.at(-1)!
      }
      const current=(await server.get(route,owner)).json<{revision:number;version:string}>()
      const request={expectedRevision:current.revision,expectedVersion:current.version,observation:{thingId:'unknown'}}
      assert.equal((await server.post(route+'/publish-observation',request,owner)).status,409)
      assert.equal((await server.post(route+'/publish',request,owner)).status,400)
      assert.equal(sent.length,0)
      const first=await publish()
      assert.deepEqual(first.objects,[])
      assert.deepEqual(first.sightings.map(s=>[s.frame,s.label]),[[0,'chair'],[2,'chair']])
      assert.doesNotMatch(JSON.stringify(first),/privateField|person|hidden note|\.jpg/)
      await unlink(join(server.sessionsDir,sessionId,'kf-00000.jpg'))
      assert.deepEqual((await publish()).sightings.map(s=>s.frame),[2])

      // A scan may still exist after its session is registered to a different scan.
      const file = join(server.sessionsDir, sessionId, 'session.json')
      const record = JSON.parse(await readFile(file, 'utf8'))
      await writeFile(file, JSON.stringify({ ...record, registeredScanId: 'other-scan' }))
      const view = (await server.get(route, owner)).json<{revision:number;version:string}>()
      const refused = await server.post(route + '/publish', { expectedRevision: view.revision, expectedVersion: view.version }, owner)
      assert.equal(refused.status, 409)
      assert.equal(sent.length, 2)
    }finally{await server.stop()}
  }finally{receiver.close()}
})

const PUBLISH = '/worlds/default/scene-graph/publish'

test('sign-in off: a request that is not the owner\'s is told that publishing needs sign-in, since nothing hands out the owner\'s link', async () => {
  const server = await startServer({})
  try {
    const tokens = await defaultWorldTokens(server)
    const view = (await server.get('/worlds/default/scene-graph')).json<{revision:number;version:string}>()
    const body = { expectedRevision: view.revision, expectedVersion: view.version }
    const needsSignIn = { error: 'Publishing needs sign-in, which is off on this server.' }
    assert.equal((await server.post(PUBLISH+'-observation',body,{token:tokens['viewer']!})).status,403)
    const none = await server.post(PUBLISH, body)
    assert.deepEqual([none.status, none.json()], [403, needsSignIn], none.text)
    for (const role of ['editor', 'commenter', 'viewer', 'scanner']) {
      const lower = await server.post(PUBLISH, body, { token: tokens[role]! })
      assert.deepEqual([lower.status, lower.json()], [403, needsSignIn], `${role}: ${lower.text}`)
    }
    // A token no member holds is refused as before.
    const stranger = await server.post(PUBLISH, body, { token: 'not-a-member-token' })
    assert.deepEqual([stranger.status, stranger.json()], [403, { error: 'Invalid or expired world token' }])
    // The owner token gets past the owner's check, to the Memory connection this server does not have.
    const owner = await server.post(PUBLISH, body, { token: tokens['owner']! })
    assert.deepEqual([owner.status, owner.json()], [503, { error: 'Connect Companion Memory on the Hub first.' }])
  } finally { await server.stop() }
})

test('sign-in off and WORLD_STRICT_AUTH=1: a request with no token is refused as before', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' })
  try {
    await defaultWorldTokens(server)
    const none = await server.post(PUBLISH, {})
    assert.equal(none.status, 401, none.text)
    assert.doesNotMatch(none.text, /sign-in/)
  } finally { await server.stop() }
})

test('sign-in on: an account that is not the owner is told only the owner can publish, with no word of sign-in being off', async () => {
  const other = 'second@example.com'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${other}` })
  try {
    await defaultWorldTokens(server)
    const editor = await server.post(PUBLISH, {}, { bearer: await companionSession(other) })
    assert.deepEqual([editor.status, editor.json()], [403, { error: "Only the Place's owner can publish it to Memory.", role: 'editor' }], editor.text)
  } finally { await server.stop() }
})

test('a Memory with no route for Places yet answers 404, and the owner is told to update it, not to check the connection', async () => {
  const seen: string[] = []
  // What a NestJS API without the route answers, as Companion Memory 2026.12.22 (the one the store installs) is.
  const receiver = createServer((req,res) => {
    seen.push(req.method+' '+req.url)
    res.writeHead(404,{'Content-Type':'application/json'}).end(JSON.stringify({message:'Cannot POST '+req.url,error:'Not Found',statusCode:404}))
  })
  receiver.listen(0,'127.0.0.1')
  await once(receiver,'listening')
  try {
    const address = receiver.address()
    assert.ok(address && typeof address !== 'string')
    const server = await startServer({...SIGN_IN_ON,CI_SERVER_URL:'http://127.0.0.1:'+address.port+'/api',CI_SERVER_TOKEN:'fixture-only'})
    try {
      const owner = { bearer:await companionSession() }
      const route='/worlds/default/scene-graph'
      const view=(await server.get(route,owner)).json<{revision:number;version:string}>()
      const result=await server.post(route+'/publish',{expectedRevision:view.revision,expectedVersion:view.version},owner)
      assert.equal(result.status,502,result.text)
      assert.equal(result.json<{error:string}>().error,'The connected Memory can\'t take Places yet. Update Companion Memory, then publish again.')
      assert.deepEqual(seen.filter(line=>line.includes('/spaces/')),['POST /api/spaces/publish'])
    }finally{await server.stop()}
  }finally{receiver.close()}
})
