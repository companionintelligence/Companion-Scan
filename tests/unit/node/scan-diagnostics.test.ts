import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnosticDestination, makeDiagnostics, type Diagnostic } from '../../../src/shared/diagnostics.ts'
import { DIAGNOSTICS_KEY } from '../../../src/shared/storage-keys.ts'
const dsn = 'https://' + 'a'.repeat(32) + '@o3.ingest.us.sentry.io/42'
function fixture(value = dsn, allow = true) {
  const store = new Map<string, string>()
  const events: Request[] = []
  const client = makeDiagnostics(value, () => {
    if (!allow) throw Error('denied')
    return {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    }
  }, async (url, init) => {
    events.push(new Request(url, init))
    return new Response('', {status:200})
  }, '0.2.4')
  return { store, client, events }
}
test('reject malformed, insecure, secret, arbitrary or redirected destinations', () => {
  for (const bad of ['', dsn.replace('https:', 'http:'), dsn.replace('@', ':bad@'),
    dsn + '?x=1', dsn.replace('sentry.io','sentry.io.example.com'), dsn + '/']) {
    assert.equal(diagnosticDestination(bad), null)
  }
  assert.ok(diagnosticDestination(dsn.replace('.us.', '.')))
})
test('a build without a destination or storage has no side effects', async () => {
  for (const {client,events} of [fixture(''), fixture(dsn,false)]) {
    assert.equal(client.change(true), false)
    assert.equal(await client.record('save_failed','ios'), false)
    assert.equal(events.length,0)
  }
})
test('only a local opt-in admits fixed categories, never console or native message data', async () => {
  const { client, events, store } = fixture()
  assert.equal(await client.record('save_failed','ios'),false)
  assert.ok(client.change(true))
  assert.equal(store.get(DIAGNOSTICS_KEY),'1')
  assert.equal(await client.record('private kitchen https://example.test' as Diagnostic, 'ios'),false)
  assert.ok(await client.record('save_failed','ios'))
  assert.equal(await client.record('save_failed','ios'),false)
  assert.equal(events.length,1)
  const req=events[0]
  assert.equal(req.credentials,'omit')
  assert.equal(req.referrerPolicy,'no-referrer')
  assert.equal(req.redirect,'error')
  const [header,item,event] = (await req.text()).trim().split('\n').map(s=>JSON.parse(s))
  assert.equal(item.type,'event')
  assert.equal(header.event_id,event.event_id)
  assert.equal(event.release, 'companion-scan@0.2.4')
  assert.deepEqual(event.tags,{client:'ios',operation:'save_failed'})
  assert.deepEqual(Object.keys(event).sort(), ['environment','event_id','fingerprint','level','message','platform','release','tags','timestamp'])
  assert.ok(client.change(false))
  assert.equal(await client.record('upload_failed','ios'),false)
  assert.equal(events.length,1)
})
test('revocation cancels a pending request and delivery failures are contained', async () => {
  let signal:AbortSignal | undefined
  const d = makeDiagnostics(dsn,()=>({getItem:()=> '1',setItem:()=>{}, removeItem:()=>{}}),
    (_,init) => new Promise((_,reject)=>{ signal = init?.signal ?? undefined
      signal?.addEventListener('abort',()=>reject(new Error('cancelled'))) }), '0.2.4')
  const pending=d.record('render_failed','editor')
  assert.ok(d.change(false))
  assert.ok(signal?.aborted)
  assert.equal(await pending,false)
})
