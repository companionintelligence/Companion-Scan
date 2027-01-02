import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { registerDraftReview } from '../../../server/scene_agent/draft_review.ts'

const stats = { toleranceMm:30, edits:2, beforeObserved:71, afterObserved:85,
  beforeSupported:86, afterSupported:84, issue:'gap' }
const config: Record<string,string> = {
  OLLAMA_HOST:'https://pool.invalid/api/inference/pool', OLLAMA_API_KEY:'test-only',
  OLLAMA_MODEL:'local:4b', SCAN_AGENT_MODELS:'local:9b',
}
function fixture() {
  const app = new Hono()
  let current = 'test-subject'
  registerDraftReview(app,key => config[key],async c =>
    c.req.header('X-Scan-Owner') === current ? current : undefined)
  return {
    switchAccount(){ current = 'another-owner' },
    send(value:unknown, subject = 'test-subject', query = '', type = 'application/json') {
      return app.request('/capture/ask/draft-review'+query, {
        method:'POST', headers:{ 'Content-Type':type, 'X-Scan-Owner':subject },
        body: typeof value==='string' ? value : JSON.stringify(value),
      })
    },
  }
}

test('review pins the account, accepts a bounded numeric report only and checks models before using the pool', async t => {
  const {send}=fixture()
  const model=t.mock.method(globalThis,'fetch',async () => Response.json({}))
  assert.equal((await send({stats},'')).status,403)
  assert.equal((await send({stats},'wrong')).status,403)
  assert.equal((await send({stats},undefined,'?token=example')).status,403)
  assert.equal((await send({stats},undefined,'','text/plain')).status,415)
  assert.equal((await send(' '.repeat(1025))).status,413)
  for (const data of ['{', null, {stats,history:[]}, {stats,modelId:'unknown'}, {stats,name:'test'},
    ...[{toleranceMm:23},{issue:'wire'},{edits:-1},{edits:999},{afterObserved:100.1},
        {beforeSupported:-12},{slug:'room1'},{points:[0,1,2]}].map(extra=>({stats:{...stats,...extra}}))]) {
    assert.equal((await send(data)).status,400)
  }
  assert.equal(model.mock.callCount(),0)
})

test('the selected model gets summary values without any identity or tools and can choose only an applicable check',async t=>{
  const {send}=fixture()
  let content='rescan'
  const prompts: string[]=[]
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit) => {
    prompts.push(String(init.body))
    return Response.json({choices:[{message:{role:'assistant', content}}]})
  })
  const res=await send({stats,modelId:'local:9b'})
  assert.equal(res.status,200)
  assert.deepEqual(await res.json(),{choice:'rescan'})
  assert.match(res.headers.get('cache-control')!,/no-store/)
  const prompt=JSON.parse(prompts[0])
  assert.equal(prompt.model,'local:9b')
  assert.equal(prompt.tools,undefined)
  assert.doesNotMatch(prompts[0], /test-subject|test-only/)
  assert.match(prompts[0], /afterObserved/)
  for (content of ['inspect','compare','check','approve','rescan and delete','__proto__']) {
    const bad=await send({stats:{...stats,edits:0}})
    assert.equal(bad.status,502)
    assert.deepEqual(await bad.json(),{code:'unverified'})
  }
})

test('review fails closed when the account changes during inference and never forwards tool calls', async t=>{
  const {send,switchAccount}=fixture()
  let change=false
  const model=t.mock.method(globalThis,'fetch',async ()=>{
    if (change) switchAccount()
    return Response.json({choices:[{message:{role:'assistant',content:'compare',
      tool_calls:change ? undefined : [{id:'bad',type:'function',function:{name:'edit',arguments:'{}'}}]}}]})
  })
  assert.equal((await send({stats})).ok,false)
  change=true
  assert.equal((await send({stats})).status,409)
  assert.equal(model.mock.callCount(),2)
})
