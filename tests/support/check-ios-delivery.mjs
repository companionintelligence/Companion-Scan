// macOS host with Xcode, OpenSSL and Node 26. No simulator or app install.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { ObservationStore } from '../../server/observations/store.ts'
import { registerObservations } from '../../server/observations/routes.ts'

const dir = mkdtempSync(join(tmpdir(), 'scan-ios-'))
const key = randomBytes(32).toString('base64')
const generation = randomUUID()
const sender = join(dir, 'sender')
const owner = { sub: 'one', email: 'one@example.org' }
const entry = { id: randomUUID(), title: 'Measure south door', capturedAt: 1, updatedAt: 2, checklist: [] }
let body = Buffer.from(JSON.stringify(entry))
const fingerprint = createHash('sha256').update(body).digest('hex')
const store = new ObservationStore(dir)
const app = new Hono()
registerObservations(app, { store, owner: async () => null, matches: () => false, allowed: () => true })

async function run(mode, data = [], login = generation) {
  const vm = spawn(sender, [mode, dir], { stdio: ['pipe','inherit','inherit'] })
  vm.stdin.end([key,login,...data].join('\n') + '\n')
  const [code] = await once(vm,'close')
  return code
}

let server
try {
  execFileSync('xcrun', ['swiftc', '-swift-version', '5', '-o', sender, 'mobile/ios/App/App/FieldDeliveryPacket.swift',
    'mobile/tests/field-delivery/PacketProcess.swift'])
  for (const [logout,code] of [['failed-logout',30],['killed-logout',31]]) {
    assert.equal(await run(logout),code)
    assert.deepEqual(readFileSync(join(dir,'blocked')),Buffer.from([1]))
    assert.equal(await run('old-session'),32)
    assert.equal(await run('login-failed'),33)
    assert.equal(await run('old-session'),32)
    assert.equal(await run('login'),34)
    assert.equal(await run('new-session'),35)
    assert.equal(await run('logout'),36)
    assert.equal(existsSync(join(dir,'simulated-keychain')),false)
  }
  console.log('PASS failed or killed logout blocks stale credentials across processes until a successful new sign-in')
  const cert = join(dir, 'cert.pem')
  const file = join(dir, 'test-only.pem')
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-keyout',file,'-out',cert,
    '-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-addext','extendedKeyUsage=serverAuth','-addext','basicConstraints=critical,CA:FALSE'], { stdio:'ignore' })
  execFileSync('openssl', ['x509','-in',cert,'-outform','DER','-out',join(dir,'cert.der')])
  const statuses = []
  let redirect = true
  let drop = true
  server = createServer({ key: readFileSync(file), cert: readFileSync(cert) }, async (req, res) => {
    assert.equal(req.url,'/api/scan/observation-delivery')
    assert.equal(req.method,'POST')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    assert.deepEqual(Buffer.concat(chunks), body)
    if (redirect) {
      statuses.push(307)
      res.writeHead(307, { Location:'/forbidden' }).end()
      return
    }
    const result = await app.request(req.url, { method: req.method, headers: req.headers, body })
    statuses.push(result.status)
    if (drop && result.status === 204) res.destroy() // Receipt saved but never delivered to caller.
    else res.writeHead(result.status).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const { grant, expires } = store.reserveDelivery(owner,entry.id,fingerprint,Date.now())
  const origin = 'https://127.0.0.1:' + server.address().port
  assert.equal(await run('stage',[origin,entry.id,grant,expires,body.toString('base64')]),23)
  const sealed = readFileSync(join(dir,'slot'))
  assert.ok(!sealed.includes(body) && !sealed.includes(grant))
  console.log('PASS staged encrypted packet, terminated capture Swift process without cleanup')
  for (const [mode,code] of [['locked',21],['both-fail',24],['key-only',22]]) {
    assert.equal(await run(mode),code)
    assert.deepEqual(readFileSync(join(dir,'slot')),sealed)
  }
  for (const mode of ['signed-out','lost','account-switch','corrupt']) {
    if (mode === 'corrupt') writeFileSync(join(dir,'slot'), Buffer.from('invalid'))
    assert.equal(await run(mode,[],mode === 'account-switch' ? randomUUID() : generation),25)
    assert.equal(existsSync(join(dir,'slot')),false)
    writeFileSync(join(dir,'slot'),sealed)
  }
  assert.deepEqual(statuses,[])
  console.log('PASS sign-out, generation mismatch, missing key and corrupt packet purge, locked hold, deletion failure')
  assert.equal(await run('send'),13)
  assert.deepEqual(statuses,[307])
  console.log('PASS HTTPS redirect refused')
  redirect = false
  assert.equal(await run('send'),12)
  assert.equal(await run('send'),13)
  assert.deepEqual(statuses,[307,204,403])
  assert.equal(store.list(owner).length,1)
  assert.deepEqual(store.list({sub:'two',email:'two@example.org'}),[])
  assert.equal(store.deliveryState(owner,entry.id,fingerprint,Date.now()).status,'received')
  console.log('PASS fresh Swift process delivered after process death, lost response, retry blocked, one private receipt')
  drop = false
  const second = { ...entry, id:randomUUID() }
  body = Buffer.from(JSON.stringify(second))
  const next = store.reserveDelivery(owner,second.id,createHash('sha256').update(body).digest('hex'),Date.now())
  assert.equal(await run('stage',[origin,second.id,next.grant,next.expires,body.toString('base64')]),23)
  assert.equal(await run('send'),0)
  assert.deepEqual(statuses,[307,204,403,204])
  assert.equal(store.list(owner).length,2)
  console.log('PASS fresh job received HTTP 204, only this response reports success')
} finally {
  server?.close()
  store.close()
  rmSync(dir,{recursive:true,force:true})
}
