// From repository root, with JDK 21, OpenSSL and Node 26 on PATH.
// Runs native packet and network code in independent JVMs without booting Android.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, globSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir, homedir } from 'node:os'
import { join, delimiter } from 'node:path'
import { Hono } from 'hono'
import { ObservationStore } from '../../server/observations/store.ts'
import { registerObservations } from '../../server/observations/routes.ts'

// Compile the very same transport that ships in the APK. Resolve only pinned
// release artifacts already in Gradle's cache, never a wildcard classpath.
const locks = readFileSync('mobile/android/app/gradle.lockfile','utf8').split(/\r?\n/)
const cache = join(process.env.GRADLE_USER_HOME || join(homedir(),'.gradle'),'caches/modules-2/files-2.1')
const jars = ['com.squareup.okhttp3:okhttp','com.squareup.okio:okio-jvm','org.jetbrains.kotlin:kotlin-stdlib'].map(name=>{
  const [group,module] = name.split(':')
  const line = locks.find(line=>line.startsWith(name+':') && line.includes('releaseRuntimeClasspath'))
  assert(line, 'Missing release lock for '+name)
  const version = line.split('=')[0].slice(name.length+1)
  const folder = join(cache, group, module, version)
  const matches = globSync('*/'+module+'-'+version+'.jar',{ cwd:folder })
  assert.equal(matches.length,1,'Compile the Android release first to cache '+name+':'+version)
  return join(folder,matches[0])
})
const dir = mkdtempSync(join(tmpdir(), 'scan-android-'))
const classpath = [dir,...jars].join(delimiter)
const key = randomBytes(32).toString('base64')
const java = 'mobile/android/app/src/main/java/com/companionintelligence/scan/'
const owner = { sub: 'one', email: 'one@example.org' }
const entry = { id: randomUUID(), title: 'Measure south door', capturedAt: 1, updatedAt: 2, checklist: [] }
const body = Buffer.from(JSON.stringify(entry))
const fingerprint = createHash('sha256').update(body).digest('hex')
const store = new ObservationStore(dir)
const app = new Hono()
registerObservations(app, { store, owner: async () => null, matches: () => false, allowed: () => true })

async function run(mode, data = []) {
  const vm = spawn('java', ['-XX:ActiveProcessorCount=2', '-cp', classpath,
    'com.companionintelligence.scan.PacketProcess', mode, dir], { stdio: ['pipe', 'inherit', 'inherit'] })
  vm.stdin.end([key,...data].join('\n') + '\n')
  const [code] = await once(vm,'close')
  return code
}

let server
try {
  execFileSync('javac', ['-J-XX:ActiveProcessorCount=2', '-cp', classpath, '-d', dir, java+'DeliveryPacket.java',
    java+'KeystoreSeal.java','mobile/tests/field-delivery/PacketProcess.java'])
  // Compile the actual JobService in isolation from the transport replay.
  const lifecycle = 'mobile/tests/field-delivery/lifecycle/'
  const classes = join(dir, 'lifecycle')
  execFileSync('javac', ['-J-XX:ActiveProcessorCount=2', '-d', classes, java+'ScanDeliveryService.java', java+'DeliveryBoundary.java',
    lifecycle+'JobParameters.java', lifecycle+'JobService.java', lifecycle+'StopProcess.java'])
  execFileSync('java', ['-XX:ActiveProcessorCount=2', '-cp', classes,
    'com.companionintelligence.scan.StopProcess', dir], { stdio:'inherit' })
  const cert = join(dir, 'cert.pem')
  const file = join(dir, 'test-only.pem')
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-keyout',file,'-out',cert,
    '-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'], { stdio:'ignore' })
  const statuses = []
  let redirect = true
  let challenge = true
  let busy = true
  server = createServer({ key: readFileSync(file), cert: readFileSync(cert) }, async (req, res) => {
    assert.equal(req.url,'/api/scan/observation-delivery')
    assert.equal(req.method,'POST')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    res.setHeader('Set-Cookie','session=must-not-enter-webview; Secure; HttpOnly')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    assert.deepEqual(Buffer.concat(chunks), body)
    if (redirect) {
      statuses.push(307)
      res.writeHead(307, { Location:'/forbidden' }).end()
      return
    }
    if (challenge) {
      statuses.push(401)
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"' }).end()
      return
    }
    if (busy) {
      statuses.push(503)
      res.writeHead(503, { 'Retry-After': '0' }).end()
      return
    }
    const result = await app.request(req.url, { method: req.method, headers: req.headers, body })
    statuses.push(result.status)
    if (result.status === 204) res.destroy() // Receipt saved but never delivered to caller.
    else res.writeHead(result.status).end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const { grant, expires } = store.reserveDelivery(owner,entry.id,fingerprint,Date.now())
  const origin = 'https://127.0.0.1:' + server.address().port
  assert.equal(await run('stage',[origin,grant,entry.id,expires,body.toString('base64')]),23)
  const sealed = readFileSync(join(dir,'slot'))
  assert.ok(!sealed.includes(body) && !sealed.includes(grant))
  console.log('PASS staged encrypted packet, terminated capture JVM without shutdown hooks')
  assert.equal(await run('cancel'),0)
  assert.deepEqual(statuses,[])
  assert.equal(await run('send'),0)
  assert.deepEqual(statuses,[307])
  console.log('PASS HTTPS redirect refused')
  redirect = false
  assert.equal(await run('send'),0)
  assert.deepEqual(statuses,[307,401])
  console.log('PASS ambient CookieHandler isolated in both directions and login challenge refused')
  challenge = false
  assert.equal(await run('send'),12)
  assert.deepEqual(statuses,[307,401,503])
  console.log('PASS stopped job sent nothing and backoff stayed with scheduler despite Retry-After 0')
  busy = false
  assert.equal(await run('send'),12)
  assert.equal(await run('send'),0)
  assert.deepEqual(statuses,[307,401,503,204,403])
  assert.equal(store.list(owner).length,1)
  assert.deepEqual(store.list({sub:'two',email:'two@example.org'}),[])
  assert.equal(store.deliveryState(owner,entry.id,fingerprint,Date.now()).status,'received')
  console.log('PASS fresh JVM delivered after process death, lost response, retry blocked, one private receipt')
} finally {
  server?.close()
  store.close()
  rmSync(dir,{recursive:true,force:true})
}
