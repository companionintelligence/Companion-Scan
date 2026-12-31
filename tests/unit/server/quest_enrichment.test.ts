import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import sharp from 'sharp'
import { questDigest, sampleQuestFrames } from '../../../server/quest_enrichment.ts'
import { questFrameSnapshot } from '../../../server/quest_frame_tags.ts'
import { serveFetch } from './http_server.ts'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL, type RunningServer } from './server_core_harness.ts'

const native = { label: 'chair', confidence: 0.71, bbox: [0.07, 0.04, 0.34, 0.52] }
const extra = { label: 'cup', confidence: 0.92, bbox: [0.61, 0.61, 0.75, 0.82] }
const quest = { source: 'quest-passthrough', registerScan: true }
const other = 'other@example.com'

function image(background = 'green') {
  return sharp({ create: { width: 100, height: 60, channels: 3, background } })
    .withExif({ IFD0: { Artist: 'private-name' } }).jpeg().toBuffer()
}

async function until(test: () => Promise<boolean> | boolean, server: RunningServer) {
  for (let n = 0; n < 200; n++) {
    if (await test()) return
    await sleep(25)
  }
  assert.fail(server.log())
}

/**
 * Folders that several servers run in, one after the other. They go after the last test. A test's own hooks run in the
 * order they were added, so there the folder would go before the server in it has stopped, which Windows refuses.
 */
const appDirs: string[] = []
after(() => Promise.all(appDirs.map(dir => rm(dir, { recursive: true, force: true }))))

async function appFolder(prefix: string) {
  const dir = await mkdtemp(tmpdir() + prefix)
  appDirs.push(dir)
  return dir
}

async function fixture(t: TestContext, enabled = true, appDir?: string, slots = '4', listing: { remote_host?: string } = {}) {
  const images: Buffer[] = []
  const replies: Response[] = []
  const gate = Promise.withResolvers<void>()
  const holds = new Map<number, Promise<void>>()
  const hold = (attempt: number) => {
    const done = Promise.withResolvers<void>()
    holds.set(attempt, done.promise)
    t.after(() => done.resolve())
    return done.resolve
  }
  const hub = await serveFetch(async req => {
    if (req.url.endsWith('/api/tags')) return Response.json({ models: [{ name: 'gemma4:e4b', ...listing }] })
    const { images: sent } = await req.json() as { images: string[] }
    const attempt = images.push(Buffer.from(sent[0], 'base64'))
    await gate.promise
    await holds.get(attempt)
    return replies.shift() ?? Response.json({ response: JSON.stringify([
      { ...native, confidence: 0.95 }, { ...extra, label: attempt === 1 ? extra.label : 'bottle', description: 'untrusted detail' },
      { label: 'person', confidence: 0.98, bbox: [0.6, 0.02, 0.91, 0.46] },
    ]) })
  })
  t.after(async () => { gate.resolve(); await hub.close() })
  const server = await startServer({
    ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, other].join(','),
    INFERENCE_MODE: 'ollama', OLLAMA_HOST: hub.url, OLLAMA_MODEL: 'gemma4:e4b',
    SCAN_QUEST_ENRICH: enabled ? '1' : '0', SCAN_INFERENCE_CONCURRENCY: slots,
  }, undefined, { appDir })
  t.after(() => server.stop())
  const user = { bearer: await companionSession() }
  const stranger = { bearer: await companionSession(other) }
  const newWalk = () => createWalk(server, user)
  return { server, images, replies, gate, hold, user, stranger, newWalk, ...await newWalk() }
}

async function createWalk(server: RunningServer, user: { bearer: string }) {
  const reply = await server.post('/sessions', {}, user)
  assert.equal(reply.status, 201, reply.text)
  const { sessionId: id } = reply.json<{sessionId: string}>()
  const path = `/sessions/${id}`
  const dir = `${server.sessionsDir}/${id}`
  const scan = `${server.scansDir}/${id}.json`
  const upload = (bytes: Buffer, index: number, caller = user) => {
    const body = new FormData()
    body.set('image', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'quest.jpg')
    body.set('meta', JSON.stringify({ index, frameTags: [native], questSha256: 'f'.repeat(64) }))
    return server.request('POST', path + '/keyframes', { ...caller, body })
  }
  const finalize = (caller = user) => server.post(path + '/finalize', quest, caller)
  const saved = async () => JSON.parse((await server.get(path, user)).text)
  return { id, path, dir, scan, upload, finalize, saved }
}

test('evenly spaced samples retain the first and last unique photo and handle a one-frame budget', () => {
  const frames = new Map([[2, 'a'], [0, 'a'], [1, 'b'], [4, 'c'], [7, 'd'], [8, 'e']])
  assert.deepEqual(sampleQuestFrames(frames, 3).map(f => f.index), [0, 4, 8])
  assert.deepEqual(sampleQuestFrames(frames, 1).map(f => f.index), [0])
})

test('signed-in Quest Save returns before the pool. Same-photo retries preserve raw evidence, edits and native boxes', async t => {
  const f = await fixture(t)
  const bytes = await image()
  assert.equal((await f.upload(bytes, 0, f.stranger)).status, 403)
  assert.equal((await f.upload(bytes, 0)).status, 200)
  assert.equal((await f.upload(bytes, 3)).status, 200)
  assert.equal((await f.finalize(f.stranger)).status, 403)
  assert.equal(f.images.length, 0)
  const evidence = await readFile(f.dir + '/keyframes.jsonl', 'utf8')
  assert.equal(JSON.parse(evidence.split('\n')[0]).questSha256, questDigest(bytes))
  assert.equal((await f.finalize()).status, 200)
  await until(() => f.images.length === 1, f.server)
  assert.equal((await f.finalize()).status, 200)
  assert.equal((await sharp(f.images[0]).metadata()).exif, undefined)
  assert.deepEqual((await f.saved()).frameTags[0].detections, [native])
  const scan = JSON.parse(await readFile(f.scan, 'utf8'))
  await writeFile(f.scan, JSON.stringify({ ...scan, sceneGraph: { edited: true } }))
  f.gate.resolve()
  await until(async () => (await f.saved()).questEnrichment?.status === 'complete', f.server)
  assert.equal((await f.finalize()).status, 200)
  const expected = [0, 3].map(index => ({ index, detections: [native, extra] }))
  const saved = await f.saved()
  assert.deepEqual(saved.frameTags, expected)
  assert.deepEqual(saved.questEnrichment, { status: 'complete', processed: 1, failed: 0, total: 1 })
  const result = JSON.parse(await readFile(f.scan, 'utf8'))
  assert.deepEqual(result.frameTags, expected)
  assert.deepEqual(result.sceneGraph, { edited: true })
  assert.deepEqual((await questFrameSnapshot(f.dir, 2000))?.frameTags, expected)
  assert.equal(await readFile(f.dir + '/keyframes.jsonl', 'utf8'), evidence)
  assert.equal(f.images.length, 1)
})

test('a delayed first image never blocks a free slot or checkpoint, even across another Save', async t => {
  const f = await fixture(t)
  const releaseFirst = f.hold(1)
  for (const [i, color] of ['red', 'blue', 'green', 'black'].entries()) await f.upload(await image(color), i)
  await f.finalize()
  await until(() => f.images.length === 2, f.server)
  await f.finalize()
  f.gate.resolve()
  await until(async () => (await f.saved()).questEnrichment?.processed === 3, f.server)
  const cache = JSON.parse(await readFile(f.dir + '/.quest-enrichment.json', 'utf8'))
  assert.equal(cache.pending, true)
  assert.equal(Object.keys(cache.results).length, 3)
  const sidecar = JSON.parse(await readFile(f.scan, 'utf8'))
  assert.deepEqual(sidecar.questEnrichment, { status: 'processing', processed: 3, failed: 0, total: 4 })
  assert.equal(new Set(f.images.map(questDigest)).size, 4)
  releaseFirst()
  await until(async () => (await f.saved()).questEnrichment?.status === 'complete', f.server)
  assert.equal(f.images.length, 4)
})

test('a second walk gets the next free slot, and both walks make progress before the slow image returns', async t => {
  const f = await fixture(t)
  const second = await f.newWalk()
  const releaseFirst = f.hold(1)
  const releaseFourth = f.hold(4)
  for (const [i, color] of ['red', 'blue', 'green', 'black'].entries()) await f.upload(await image(color), i)
  for (const [i, color] of ['yellow', 'white'].entries()) await second.upload(await image(color), i)
  await f.finalize()
  await until(() => f.images.length === 2, f.server)
  await second.finalize()
  f.gate.resolve()
  await until(() => f.images.length === 4, f.server)
  await until(async () => (await second.saved()).questEnrichment?.processed === 1, f.server)
  assert.equal((await f.saved()).questEnrichment?.processed, 1)
  releaseFourth()
  await until(async () => (await second.saved()).questEnrichment?.status === 'complete', f.server)
  await until(async () => (await f.saved()).questEnrichment?.processed === 3, f.server)
  releaseFirst()
  await until(async () => (await f.saved()).questEnrichment?.status === 'complete', f.server)
  assert.equal(f.images.length, 6)
  assert.equal(new Set(f.images.map(questDigest)).size, 6)
})

test('deleting a walk during parallel recognition drops late results and prevents further transfers', async t => {
  const f = await fixture(t)
  for (const [index, color] of ['red', 'blue', 'green'].entries()) await f.upload(await image(color), index)
  assert.equal((await f.finalize()).status, 200)
  await until(() => f.images.length === 2, f.server)
  const deleted = await f.server.request('DELETE', f.path + '?withScans=1', f.user)
  assert.equal(deleted.status, 200, deleted.text)
  f.gate.resolve()
  await sleep(300)
  assert.equal(f.images.length, 2)
  assert.equal((await f.server.get(f.path, f.user)).status, 404)
  await assert.rejects(readFile(f.scan), { code: 'ENOENT' })
  await assert.rejects(readFile(f.dir + '/session.json'), { code: 'ENOENT' })
})

test('an old open walk and a new non-Quest walk remain private after opt-in', async t => {
  const appDir = await appFolder('/quest-eligibility-')
  const old = await fixture(t, false, appDir)
  await old.upload(await image(), 0)
  assert.equal(JSON.parse(await readFile(old.dir + '/keyframes.jsonl', 'utf8')).questSha256, undefined)
  await old.server.stop()
  const f = await fixture(t, true, appDir)
  await f.upload(await image(), 0)
  assert.equal((await f.server.post(old.path + '/finalize', quest, f.user)).status, 200)
  assert.equal((await f.server.post(f.path + '/finalize', { registerScan: true }, f.user)).status, 200)
  await sleep(150)
  assert.equal(f.images.length, 0)
  await assert.rejects(readFile(old.dir + '/.quest-enrichment.json'), { code: 'ENOENT' })
  await assert.rejects(readFile(f.dir + '/.quest-enrichment.json'), { code: 'ENOENT' })
})

test('a retry replacing a JPEG while the Hub works never gets the previous result', async t => {
  const f = await fixture(t)
  await f.upload(await image('red'), 0)
  await f.finalize()
  await until(() => f.images.length === 1, f.server)
  await f.upload(await image('blue'), 0)
  await f.finalize()
  f.gate.resolve()
  await until(async () => (await f.saved()).questEnrichment?.status === 'complete', f.server)
  const expected = [{ index: 0, detections: [native, { ...extra, label: 'bottle' }] }]
  assert.deepEqual((await f.saved()).frameTags, expected)
  assert.deepEqual(JSON.parse(await readFile(f.scan, 'utf8')).frameTags, expected)
  assert.equal(f.images.length, 2)
})

test('only an explicit Save retries a failed Hub request and preserves empty and nonempty successes', async t => {
  const f = await fixture(t, true, undefined, '1')
  for (const [index, color] of ['red', 'blue', 'green'].entries()) await f.upload(await image(color), index)
  f.replies.push(
    Response.json({ response: '[]' }),
    new Response('Hub unavailable', { status: 503 }),
    Response.json({ response: JSON.stringify([extra]) }),
  )
  f.gate.resolve()
  assert.equal((await f.finalize()).status, 200)
  const idle = async () => JSON.parse(await readFile(f.dir + '/.quest-enrichment.json', 'utf8')).pending === false
  await until(idle, f.server)
  assert.deepEqual((await f.saved()).questEnrichment, { status: 'partial', processed: 2, failed: 1, total: 3 })
  assert.equal(f.images.length, 3)
  assert.equal((await f.finalize()).status, 200)
  await until(idle, f.server)
  assert.equal(f.images.length, 4)
  assert.deepEqual(f.images[3], f.images[1])
  const saved = await f.saved()
  assert.deepEqual(saved.questEnrichment, { status: 'complete', processed: 3, failed: 0, total: 3 })
  assert.deepEqual(saved.frameTags, [
    { index: 0, detections: [native] },
    { index: 1, detections: [native, { ...extra, label: 'bottle' }] },
    { index: 2, detections: [native, extra] },
  ])
})

test('a model that runs elsewhere gets no saved frame, and the server says why once', async t => {
  const f = await fixture(t, true, undefined, '4', { remote_host: 'https://ollama.com:443' })
  const second = await f.newWalk()
  await f.upload(await image('red'), 0)
  await f.upload(await image('blue'), 1)
  await second.upload(await image(), 0)
  await f.finalize()
  await second.finalize()
  await until(async () => (await f.saved()).questEnrichment?.status === 'partial', f.server)
  await until(async () => (await second.saved()).questEnrichment?.status === 'partial', f.server)
  assert.equal((await f.saved()).questEnrichment.failed, 2)
  assert.equal(f.images.length, 0)
  assert.equal(f.server.log().split('[quest] Saved frames are not recognised').length - 1, 1, f.server.log())
})

test('malformed JPEG stays local and leaves all native tags, with a partial status', async t => {
  const f = await fixture(t)
  await f.upload(Buffer.from('not a JPEG'), 2)
  await f.upload(await image(), 3)
  await f.finalize()
  f.gate.resolve()
  await until(async () => (await f.saved()).questEnrichment?.status === 'partial', f.server)
  const result = await f.saved()
  assert.deepEqual(result.questEnrichment, { status: 'partial', processed: 1, failed: 1, total: 2 })
  assert.deepEqual(result.frameTags, [{ index: 2, detections: [native] }, { index: 3, detections: [native, extra] }])
  assert.equal(f.images.length, 1)
})

test('restart resumes only a pending registered Quest walk and never runs the same completed walk again', async t => {
  const appDir = await appFolder('/quest-restart-')
  const before = await fixture(t, true, appDir)
  const releaseFirst = before.hold(1)
  await before.upload(await image(), 0)
  await before.upload(await image('blue'), 1)
  await before.finalize()
  before.gate.resolve()
  await until(async () => (await before.saved()).questEnrichment?.processed === 1, before.server)
  await before.server.stop()
  releaseFirst()
  const after = await fixture(t, true, appDir)
  after.gate.resolve()
  const cache = before.dir + '/.quest-enrichment.json'
  await until(async () => JSON.parse(await readFile(cache, 'utf8')).pending === false, after.server)
  assert.equal(after.images.length, 1)
  assert.deepEqual(after.images[0], before.images[0])
  assert.deepEqual(JSON.parse(await readFile(before.scan, 'utf8')).frameTags, [
    { index: 0, detections: [native, extra] },
    { index: 1, detections: [native, { ...extra, label: 'bottle' }] },
  ])
  await after.server.stop()
  const completed = await fixture(t, true, appDir)
  await sleep(150)
  assert.equal(completed.images.length, 0)
})

test('an eight-slot pool admits six concurrent Quest frames before the model replies', async t => {
  const f = await fixture(t, true, undefined, '8')
  for (const [index, color] of ['red', 'blue', 'green', 'cyan', 'yellow', 'black', 'white'].entries()) {
    await f.upload(await image(color), index)
  }
  assert.equal((await f.finalize()).status, 200)
  await until(() => f.images.length === 6, f.server)
  await sleep(80)
  assert.equal(f.images.length, 6)
  f.gate.resolve()
  await until(async () => (await f.saved()).questEnrichment?.status === 'complete', f.server)
  assert.equal(f.images.length, 7)
  assert.equal((await f.saved()).questEnrichment.processed, 7)
})

test('a scan with a changed owner cannot receive a late result from the original session', async t => {
  const f = await fixture(t)
  await f.upload(await image(), 0)
  await f.finalize()
  await until(() => f.images.length === 1, f.server)
  const prior = JSON.parse(await readFile(f.scan, 'utf8'))
  const replaced = { ...prior, owner: { sub: 'other', email: other } }
  await writeFile(f.scan, JSON.stringify(replaced))
  f.gate.resolve()
  await sleep(180)
  assert.deepEqual(JSON.parse(await readFile(f.scan, 'utf8')), replaced)
  assert.deepEqual((await f.saved()).frameTags, [{ index: 0, detections: [native] }])
})

test('replacing a frame during inference retains its answer only on identical images', async t => {
  const f = await fixture(t)
  const first = await image()
  await f.upload(first, 0)
  await f.upload(first, 1)
  await f.finalize()
  await until(() => f.images.length === 1, f.server)
  assert.equal((await f.upload(await image('blue'), 0)).status, 200)
  f.gate.resolve()
  await until(async () => (await f.saved()).questEnrichment?.status === 'complete', f.server)
  assert.equal(f.images.length, 2)
  assert.deepEqual((await f.saved()).frameTags, [
    { index: 0, detections: [native, { ...extra, label: 'bottle' }] },
    { index: 1, detections: [native, extra] },
  ])
})

test('the signed-in scan keeps Hub room nouns while a clipped answer remains eligible for Save', async t => {
  const f = await fixture(t, true, undefined, '1')
  await f.upload(await image('red'), 0)
  await f.upload(await image('green'), 1)
  await f.upload(await image('blue'), 2)
  const cabinet = { ...extra, label: 'cabinet' }
  const room = JSON.stringify([{ ...cabinet, description: 'private', attributes: { name: 'private' } }])
  f.replies.push(
    Response.json({ response: room }),
    Response.json({ response: room, done_reason: 'length' }),
    Response.json({ response: '[]' }),
    Response.json({ response: JSON.stringify([{ ...extra, label: 'sofa' }]) }),
  )
  const idle = async () => JSON.parse(await readFile(f.dir + '/.quest-enrichment.json', 'utf8')).pending === false
  f.gate.resolve()
  await f.finalize()
  await until(idle, f.server)
  assert.deepEqual((await f.saved()).questEnrichment, { status: 'partial', processed: 2, failed: 1, total: 3 })
  await f.finalize()
  await until(idle, f.server)
  assert.equal(f.images.length, 4)
  assert.deepEqual(f.images[3], f.images[1])
  const expected = [
    { index: 0, detections: [native, cabinet] },
    { index: 1, detections: [native, { ...extra, label: 'couch' }] },
    { index: 2, detections: [native] },
  ]
  assert.deepEqual((await f.saved()).frameTags, expected)
  assert.deepEqual(JSON.parse(await readFile(f.scan, 'utf8')).frameTags, expected)
  const response = await f.server.get(f.path, f.user)
  assert.equal(response.status, 200)
  assert.deepEqual(response.json<{frameTags: unknown[]}>().frameTags, expected)
})
