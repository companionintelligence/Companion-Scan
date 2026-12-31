import assert from 'node:assert/strict'
import { syncBuiltinESMExports } from 'node:module'
import fs, { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { hasReplacementProof, recordReplacementProof, ScanUploadReplays, uploadReplayKey, UPLOAD_REPLAY_MAX_KEYS, UPLOAD_REPLAY_WINDOW_MS } from '../../../server/scan_upload_replay.ts'
import { signSession } from '../../../server/portal_auth.ts'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL, TEST_SESSION_SECRET } from './server_core_harness.ts'
import { emptyGlb } from './georef_server_support.ts'

const key = 'test-key-lost-response'
const image = new Uint8Array([255, 216, 255, 1])
const glb = emptyGlb()

test('lost reply survives a server restart for the original account and exact accepted upload only', async (t) => {
  const appDir = await mkdtemp(join(tmpdir(), 'scan-restart-'))
  const second = 'second@example.com'
  const env = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, second].join(',') }
  const me = await signSession({
    sub: 'sub-' + TEST_EMAIL, email: TEST_EMAIL, name: 'Test', sid: 'sid-indoor-replay', exp: Math.floor(Date.now() / 1000) + 3600,
  }, TEST_SESSION_SECRET)
  const other = await companionSession(second)
  const start = () => startServer(env, undefined, { appDir })
  let server = await start()
  t.after(async () => {
    await server.stop()
    await rm(appDir, { recursive: true, force: true })
  })
  const send = (bearer: string, pixel = 1, reverse = false, photos = true) => {
    const body = new FormData()
    body.append('file', new Blob([glb]), 'room.glb')
    body.append('metadata', JSON.stringify({ scanName: 'private-title', owner: { sub: 'ignored', email: second } }))
    const crops = ['chair', 'couch']
    for (const id of !photos ? [] : reverse ? crops.reverse() : crops) {
      const bytes = image.slice()
      if (id === 'chair') bytes[3] = pixel
      body.append('crop:' + id, new Blob([bytes]), id + '.jpg')
    }
    return server.request('POST', '/upload-scan', { body, bearer, headers: { 'Idempotency-Key': key } })
  }
  const first = await send(me)
  assert.equal(first.status, 200, first.text)
  const cache = join(server.scansDir, '.upload-replays')
  const filename = first.json<{ filename: string }>().filename
  const snapshot = await readFile(cache, 'utf8')
  if (process.platform !== 'win32') assert.equal((await stat(cache)).mode & 0o077, 0)
  for (const value of [key, TEST_EMAIL, second, 'private-title', 'ignored', me]) assert.ok(!snapshot.includes(value))
  await server.stop()
  server = await start()

  // The last as the Scan app sends it once it has been opened again: without the photos.
  const repeated = await Promise.all([send(me), send(me, 1, true), send(me, 1, false, false)])
  for (const reply of repeated) {
    assert.equal(reply.status, 200, reply.text)
    assert.equal(reply.headers.get('Idempotent-Replayed'), 'true')
    assert.deepEqual(reply.json(), first.json())
  }
  const originals = async () => (await readdir(server.scansDir)).filter(f => /^\d+_room(?:-[a-f0-9]+)?\.glb$/.test(f))
  assert.deepEqual(await originals(), [filename])
  const stranger = await send(other)
  assert.equal(stranger.status, 200, stranger.text)
  assert.equal(stranger.headers.get('Idempotent-Replayed'), null)
  assert.notEqual(stranger.json<{ filename: string }>().filename, filename)
  const corrected = await send(me, 9)
  assert.equal(corrected.status, 200, corrected.text)
  assert.equal(corrected.headers.get('Idempotent-Replayed'), null)
  assert.notEqual(corrected.json<{ filename: string }>().filename, filename)
  assert.equal((await originals()).length, 3)
  assert.deepEqual((await send(me)).json(), first.json())
  assert.notEqual((await server.get('/scans/.upload-replays', { bearer: me })).status, 200)
  const logout = await server.request('POST', '/authenticate/logout', { bearer: me })
  assert.equal(logout.json<{ revoked: boolean }>().revoked, true)
  await server.stop()
  server = await start()
  assert.equal((await send(me)).status, 401)
  assert.deepEqual((await send(await companionSession())).json(), first.json())
  assert.deepEqual((await send(other)).json(), stranger.json())
})

test('the replay index expires, rejects malformed paths and drops restored edits and withdrawn scans', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'scan-expiration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let now = 100
  const open = async () => {
    const index = new ScanUploadReplays({ now: () => now })
    await index.resume(dir)
    return index
  }
  const index = await open()
  const keys = ['first', 'second', 'third'].map(k => uploadReplayKey(k, glb, null)!)
  const original = { filename: '1_room.glb', size: glb.length, job: 'job-one' }
  await Promise.all(keys.map(async (k, i) => {
    const claim = await index.claim(k, async () => true)
    await claim.stored(i === 0 ? original : { ...original, replaced: true, replacementId: 'edit-' + i }, i || undefined)
  }))
  assert.equal((await open()).size, 3)
  await index.forget(original.filename, id => id === 'edit-2')
  assert.equal((await open()).size, 2)
  await index.forget(original.filename, id => id === 'edit-1')
  const next = await open()
  assert.equal(next.size, 1)
  assert.deepEqual((await next.claim(keys[0]!, async () => true)).replay, original)
  const cache = join(dir, '.upload-replays')
  const contents = await readFile(cache, 'utf8')
  await next.forget(original.filename)
  assert.equal((await open()).size, 0)
  await writeFile(cache, contents.replace('1_room.glb', '../other.glb'))
  assert.equal((await open()).size, 0)
  const [receipt] = JSON.parse(contents)
  const alternate = { ...receipt, reply: { ...receipt.reply, filename: '2_other.glb' } }
  await writeFile(cache, JSON.stringify([receipt, alternate, receipt]))
  assert.equal((await open()).size, 0)
  if (process.platform !== 'win32') {
    const other = join(dir, 'other')
    await writeFile(other, contents)
    await symlink(other, cache)
    assert.equal((await open()).size, 0)
    await rm(cache)
  }
  await writeFile(cache, contents)
  now += UPLOAD_REPLAY_WINDOW_MS + 1
  assert.equal((await open()).size, 0)
})

test('owner, room part type and boundaries separate otherwise identical retries', () => {
  const digest = uploadReplayKey(key, glb, 'a', 'b')
  assert.notEqual(digest, uploadReplayKey(key, glb, 'aroomPlan:b'))
  assert.notEqual(digest, uploadReplayKey(key, glb, 'a', 'b', 'other'))
  assert.notEqual(uploadReplayKey(key, glb, null), uploadReplayKey(key, glb, null, null, null, new Map(), true))
})

test('an earlier pending upload does not displace a completed receipt from the retry window', async () => {
  const replays = new ScanUploadReplays({ maxKeys: 1 })
  const earlier = await replays.claim('earlier', async () => true)
  const later = await replays.claim('later', async () => true)
  const reply = { filename: '1_room.glb', size: glb.length, job: 'job-one' }
  await later.stored(reply)
  assert.deepEqual((await replays.claim('later', async () => true)).replay, reply)
  earlier.release()
})

test('deletion during the final file check cannot return a stale successful receipt', async () => {
  const replays = new ScanUploadReplays()
  const initial = await replays.claim(key, async () => true)
  const reply = { filename: '1_room.glb', size: glb.length, job: 'job-one' }
  await initial.stored(reply)
  const retry = await replays.claim(key, async () => {
    await replays.forget(reply.filename)
    return true
  })
  assert.equal(retry.replay, null)
  retry.release()
})

test('an invalidation that cannot allocate a temporary file removes the stale snapshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'scan-full-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const index = new ScanUploadReplays()
  await index.resume(dir)
  const keep = uploadReplayKey('keep', glb, null)!
  const withdraw = uploadReplayKey('withdraw', glb, null)!
  const original = { filename: '1_room.glb', size: glb.length, job: 'job-one' }
  await (await index.claim(keep, async () => true)).stored(original)
  await (await index.claim(withdraw, async () => true)).stored({ ...original, replaced: true, replacementId: 'edit' }, 1)
  const file = dir + '/.upload-replays' // as the server puts it together, so that the stand-in below knows its writes
  assert.equal(JSON.parse(await readFile(file, 'utf8')).length, 2)
  const write = fs.writeFile
  t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof write>) => {
    if (String(args[0]).startsWith(file + '.')) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    return write(...args)
  })
  syncBuiltinESMExports()
  try {
    await index.forget(original.filename, id => id === 'edit')
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.deepEqual((await index.claim(keep, async () => true)).replay, original)
  await assert.rejects(stat(file), { code: 'ENOENT' })
  const restarted = new ScanUploadReplays()
  await restarted.resume(dir)
  assert.equal(restarted.size, 0)
})

test('stored replacement history is bounded and contains no raw ids', () => {
  const metadata: Record<string, unknown> = {}
  for (let i = 0; i <= UPLOAD_REPLAY_MAX_KEYS; i++) recordReplacementProof(metadata, 'edit-' + i)
  assert.equal((metadata['replacementProofs'] as string[]).length, UPLOAD_REPLAY_MAX_KEYS)
  assert.equal(hasReplacementProof(metadata, 'edit-0'), false)
  assert.equal(hasReplacementProof(metadata, 'edit-1'), true)
  assert.equal(hasReplacementProof(metadata, 'edit-' + UPLOAD_REPLAY_MAX_KEYS), true)
  assert.equal(JSON.stringify(metadata).includes('edit-'), false)
})

for (const reuseCount of [false, true]) test('a stale pre-restore journal cannot certify a withdrawn edit' +
  (reuseCount ? ' even after the count is reused and the server restarts again' : ' after a restart'), async (t) => {
  const appDir = await mkdtemp(join(tmpdir(), 'scan-restore-'))
  const start = () => startServer(SIGN_IN_ON, undefined, { appDir })
  let server = await start()
  t.after(async () => {
    await server.stop()
    await rm(appDir, { recursive: true, force: true })
  })
  const bearer = await companionSession()
  const sessionId = (await server.post('/sessions', {}, { bearer })).json<{ sessionId: string }>().sessionId
  const send = (revision: number, replacementProofs?: string[]) => {
    const body = new FormData()
    body.append('file', new Blob([glb]), 'room.glb')
    body.append('metadata', JSON.stringify({ sessionId, poseCount: 3, pointCount: 0, revision, replacementProofs }))
    return server.request('POST', '/upload-scan', { body, bearer, headers: { 'Idempotency-Key': 'walk-' + revision } })
  }
  const first = await send(0, ['x'.repeat(43)])
  const { filename } = first.json<{ filename: string }>()
  const metadata = async () => JSON.parse(await readFile(join(server.scansDir, filename.replace(/\.glb$/, '.json')), 'utf8'))
  assert.equal((await metadata()).replacementProofs, undefined, 'an upload cannot set its own proofs')
  assert.equal((await server.post('/sessions/' + sessionId + '/finalize', { glbFilename: filename }, { bearer })).status, 200)
  const accepted = await send(1)
  const withdrawn = await send(2)
  assert.equal(accepted.json<{ replaced: boolean }>().replaced, true)
  assert.equal(withdrawn.json<{ replaced: boolean }>().replaced, true)
  assert.deepEqual((await send(1)).json(), accepted.json(), 'a later valid edit must not be overwritten by a retry')
  const proofs: string[] = (await metadata()).replacementProofs
  assert.equal(proofs.length, 2)
  assert.equal(proofs.includes(withdrawn.json<{ replacementId: string }>().replacementId), false)
  const cache = join(server.scansDir, '.upload-replays')
  const old = await readFile(cache)
  const undo = await server.request('DELETE', '/scans/' + filename, { bearer })
  assert.equal(undo.status, 409, undo.text)
  assert.equal(undo.json<{ restored: boolean }>().restored, true)
  await server.stop()
  // Reproduce the crash window between the successful restore and the atomic cache rewrite.
  await writeFile(cache, old)
  server = await start()
  assert.deepEqual((await send(1)).json(), accepted.json())
  if (reuseCount) {
    // Another edit takes the same sidecar counter that the withdrawn edit once had, then passes it.
    // Model a failed cache rewrite by leaving the original journal on disk through a second restart.
    assert.equal((await send(3, proofs)).status, 200, 'echoing stale metadata cannot bring a withdrawn proof back')
    assert.equal((await send(4)).status, 200)
    await server.stop()
    await writeFile(cache, old)
    server = await start()
    assert.deepEqual((await send(1)).json(), accepted.json(), 'an earlier accepted edit remains in this history')
  }
  const retry = await send(2)
  assert.equal(retry.status, 200, retry.text)
  assert.equal(retry.headers.get('Idempotent-Replayed'), null)
  assert.notEqual(retry.json<{ replacementId: string }>().replacementId, withdrawn.json<{ replacementId: string }>().replacementId)
  assert.equal((await metadata()).revision, 2)
  if (reuseCount) {
    const revisions = [5, 6]
    const replies = await Promise.all(revisions.map(v => send(v)))
    for (const [i, v] of revisions.entries()) {
      assert.equal(replies[i].status, 200)
      assert.deepEqual((await send(v)).json(), replies[i].json(), 'concurrent resaves keep both receipts')
    }
  }
})
