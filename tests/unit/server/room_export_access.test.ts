import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canExportCapture, roomArtifacts } from '../../../server/room/exports.ts'
import { mkdir, writeFile, readFile, unlink, stat } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { reconstructRoom } from '../../../server/room/reconstruct.ts'
import { join } from 'node:path'
import sharp from 'sharp'
import { companionSession, defaultWorldTokens, type RunningServer, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

const filename = 'room with space.glb', id = 'sess-one'
const owner = { sub: 'a', email: 'a@example.test' }
const other = { sub: 'b', email: 'b@example.test' }
const record = { sessionId: id, glbFilename: filename }
const scan = { sessionId: id }

test('a capture belongs to its recorded walk owner, never inferred from a scan or an email', () => {
  const walk = { ...record, owner }
  const ok = (s: Record<string,unknown>, m: Record<string,unknown>) => canExportCapture(filename, id, s, m, owner)
  assert.equal(ok(walk, scan), true, 'generated sidecar without a second owner field')
  assert.equal(ok(walk, { ...scan, owner }), true)
  assert.equal(canExportCapture(filename, id, walk, scan, { ...owner, email: 'new@example.test' }), true)
  assert.equal(canExportCapture(filename, id, walk, scan, { ...other, email: owner.email }), false)
  assert.equal(canExportCapture(filename, id, walk, scan, null), false)
  assert.equal(ok(record, scan), false)
  assert.equal(ok(record, { ...scan, owner }), false)
  assert.equal(ok({ ...walk, registeredScanId: 'other' }, { ...scan, owner }), false)
  for (const bad of [other, null, {}, { sub: owner.sub }]) {
    assert.equal(ok(walk, { ...scan, owner: bad }), false)
    assert.equal(ok({ ...record, owner: bad }, { ...scan, owner }), false)
  }
  assert.equal(ok({ ...walk, glbFilename: 'different.glb' }, scan), false)
  assert.equal(ok(walk, { sessionId: 'sess-other' }), false)
  assert.equal(canExportCapture(filename, id, undefined, scan, owner), false)
})

test('room formats require the corresponding input and server capability', () => {
  assert.deepEqual(roomArtifacts(filename, false, false, true), [])
  assert.deepEqual(roomArtifacts(filename, true, false, false).map(a => a.type), ['room-obj'])
  assert.deepEqual(roomArtifacts(filename, false, true, false).map(a => a.url), ['/scans/room%20with%20space.glb/capture.zip'])
  assert.equal(roomArtifacts(filename, true, true, true).length, 4)
})


const user = { sub: 'sub-' + TEST_EMAIL, email: TEST_EMAIL }

/** A calibrated walk of one photo recorded by TEST_EMAIL, with its scan, as a phone leaves it. */
async function calibratedWalk(s: RunningServer) {
  const name = '1234_LivingRoom.glb'
  const sessionId = 'sess-38a6a54f-ff8b-4481-aba3-b51486778e10'
  const dir = join(s.sessionsDir, sessionId)
  await mkdir(dir)
  const cfg = { sessionId, glbFilename: name, keyframeCount: 1, owner: user }
  await writeFile(join(s.scansDir, name), 'scan')
  const sidecar = join(s.scansDir, '1234_LivingRoom.json')
  await writeFile(sidecar, JSON.stringify({ sessionId, owner: user }))
  await writeFile(join(dir, 'session.json'), JSON.stringify(cfg))
  const frame = {
    file: 'kf-00000.jpg', index: 0, epoch: 0, capturedAt: 1797523100999, timestamp: 0,
    scaleMode: 'native-metric',
    pose: { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { width: 640, height: 480, fx: 500, fy: 500, cx: 320, cy: 240 },
  }
  await writeFile(join(dir, 'keyframes.jsonl'), JSON.stringify(frame) + '\n')
  await writeFile(join(dir, 'pose-track.json'), JSON.stringify({ sessionId, poses: [] }))
  await sharp({ create: { width: 640, height: 480, channels: 3, background: 'blue' } })
    .jpeg().toFile(join(dir, frame.file))
  return { url: '/scans/' + name + '/capture.zip', sessionId, dir, cfg, sidecar, frame }
}

test('capture ZIP is private over HTTP and its walk is checked on every download', async (t) => {
  const s = await startServer(SIGN_IN_ON)
  t.after(() => s.stop())
  const { url, sessionId, dir, cfg, sidecar, frame } = await calibratedWalk(s)
  const auth = { bearer: await companionSession() }
  assert.equal((await s.get(url)).status, 401)
  const archive = await s.get(url, auth)
  assert.equal(archive.status, 200, archive.status === 200 ? '' : archive.text.slice(0, 150))
  assert.equal(archive.headers.get('content-type'), 'application/zip')
  assert.match(archive.headers.get('cache-control') ?? '', /no-store/)
  assert.deepEqual([...archive.body.slice(0, 2)], [80, 75])
  // A bad frame must give the owner an actionable error without echoing a supplied path.
  await writeFile(join(dir, 'keyframes.jsonl'), JSON.stringify({ ...frame, file: join(dir, frame.file) }) + '\n')
  const malformed = await s.get(url, auth)
  assert.equal(malformed.status, 422)
  assert.deepEqual(JSON.parse(malformed.text), { error: 'Invalid capture frame name.' })
  await writeFile(join(dir, 'keyframes.jsonl'), JSON.stringify(frame) + '\n')
  await unlink(sidecar)
  assert.equal((await s.get(url, auth)).status, 404)
  // A scan whose sidecar records another account than the walk does is not that walk's.
  await writeFile(sidecar, JSON.stringify({ sessionId, owner: other }))
  assert.equal((await s.get(url, auth)).status, 404)
  await writeFile(sidecar, JSON.stringify({ sessionId, owner: user }))
  await writeFile(join(dir, 'session.json'), JSON.stringify({ ...cfg, glbFilename: 'another.glb' }))
  assert.equal((await s.get(url, auth)).status, 404)
})

test('reading shared photos does not grant bulk export to other accounts, Place links or open servers', async (t) => {
  const s = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + other.email })
  t.after(() => s.stop())
  const { url, sessionId, dir, cfg } = await calibratedWalk(s)
  const visitor = { bearer: await companionSession(other.email) }
  const photo = '/sessions/' + sessionId + '/keyframes/kf-00000.jpg'
  for (const path of [photo, '/sessions/' + sessionId + '/pose-track.json', '/sessions/' + sessionId]) {
    assert.equal((await s.get(path, visitor)).status, 200, 'another account reads ' + path)
  }
  const archive = await s.get(url, visitor)
  assert.equal(archive.status, 404)
  assert.deepEqual(archive.json(), { error: 'Room export not found' })
  assert.equal((await s.request('HEAD', url, visitor)).status, 404)
  const account = { bearer: await companionSession() }
  assert.ok(unzipSync((await s.get(url, account)).body)['images/Image_000001.jpg'])
  const lease = await s.post('/authenticate/url-token', { path: url, use: 'get' }, account)
  assert.equal(lease.status, 200)
  assert.equal((await s.get(url, { token: lease.json<{ token: string }>().token })).status, 404)

  const link = (await defaultWorldTokens(s))['viewer']!
  assert.equal((await s.get(photo, { token: link })).status, 200, 'the link opens the photo of a walk its Place lists')
  assert.equal((await s.get('/sessions/' + sessionId + '/pose-track.json', { token: link })).status, 401)
  assert.equal((await s.get(url, { token: link })).status, 401, 'nor the archive')

  await writeFile(join(dir, 'session.json'), JSON.stringify({ ...cfg, owner: undefined }))
  assert.equal((await s.get(url, account)).status, 404, 'a sidecar cannot claim an unowned session')
  const open = await startServer()
  t.after(() => open.stop())
  const owned = await calibratedWalk(open)
  assert.equal((await open.get(owned.url)).status, 404)
  await writeFile(join(owned.dir, 'session.json'), JSON.stringify({ ...owned.cfg, owner: undefined }))
  await writeFile(owned.sidecar, JSON.stringify({ sessionId }))
  assert.equal((await open.get(owned.url)).status, 404, 'legacy captures have no verified owner')
})

test('a registered Quest walk exports the calibrated photos and mesh without an uploaded GLB', async t => {
  const s = await startServer({
    ...SIGN_IN_ON,
    PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + other.email,
    ...(process.env.ROOM_BLENDER ? { ROOM_BLENDER: process.env.ROOM_BLENDER } : {}),
  })
  t.after(() => s.stop())
  const auth = { bearer: await companionSession() }
  const visitor = { bearer: await companionSession(other.email) }
  const { sessionId } = (await s.post('/sessions', {}, auth)).json<{ sessionId: string }>()
  const { meta, finalize } = JSON.parse(await readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'))
  const { width, height } = meta.intrinsics
  const jpeg = await sharp({ create: { width, height, channels: 3, background: 'blue' } }).jpeg().toBuffer()
  const form = new FormData()
  form.set('image', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'test.jpg')
  form.set('meta', JSON.stringify(meta))
  const sent = await s.request('POST', '/sessions/' + sessionId + '/keyframes', { ...auth, body: form })
  assert.equal(sent.status, 200, sent.text)
  const box = { id: 'quest-685', epoch: 7, reviewedByUser: true, label: 'Island', center: [1, .5, -2], size: [1, 1, .5], yaw: -.7 }
  finalize.room.boxes = [box]
  assert.equal((await s.post('/sessions/' + sessionId + '/finalize', finalize, visitor)).status, 403)
  const saved = await s.post('/sessions/' + sessionId + '/finalize', finalize, auth)
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json<{ roomBoxCount: number }>().roomBoxCount, 1)
  const { glbFilename: name, roomPlaneStatus } = saved.json<{ glbFilename: string; roomPlaneStatus: string }>()
  assert.equal(roomPlaneStatus, 'saved')
  assert.equal(name, sessionId + '.glb')
  await assert.rejects(stat(join(s.scansDir, name)), { code: 'ENOENT' })
  const base = '/scans/' + name + '/'
  const url = base + 'capture.zip'
  assert.equal((await s.get(url)).status, 401)
  assert.equal((await s.get(url, visitor)).status, 404)
  const capture = await s.get(url, auth)
  assert.equal(capture.status, 200)
  assert.ok(unzipSync(capture.body)['cameras/camera_trajectory.json'])
  const sessionDir = join(s.sessionsDir, sessionId)
  const sidecar = join(s.scansDir, sessionId + '.json')
  const metadata = JSON.parse(await readFile(sidecar, 'utf8'))
  await reconstructRoom({ scansDir: s.scansDir, filename: name, sessionDir, metadata })
  const path = base + 'room.glb'
  assert.equal((await s.get(path)).status, 401)
  const lease = await s.post('/authenticate/url-token', { path, use: 'get' }, auth)
  assert.equal(lease.status, 200)
  const { token } = lease.json<{ token: string }>()
  assert.equal((await s.get(url, { token })).status, 401, 'a room lease never grants the source photos')
  const model = await s.get(path, { token })
  assert.equal(model.status, 200)
  const { readScanGlb } = await import('../../../server/world_export.ts')
  const doc = await readScanGlb(model.body)
  const tags = doc.getRoot().listNodes().filter(n => n.getExtras().id === box.id)
  assert.equal(tags.length, 1)
  assert.deepEqual(tags[0].getTranslation(), box.center)
  assert.ok(Math.abs(tags[0].getRotation()[1] - Math.sin(box.yaw / 2)) < 1e-7)
  assert.deepEqual(tags[0].getExtras().size, box.size)
  assert.equal(tags[0].getExtras().tag, box.label)
  assert.equal(tags[0].getExtras().measuredVolume, false)
  const obj = await s.get(base + 'room.obj.zip', auth)
  assert.equal(obj.status, 200)
  assert.ok(unzipSync(obj.body)['room.obj'])
  if (process.env.ROOM_BLENDER) {
    const usdz = await s.get(base + 'room.usdz', auth)
    assert.equal(usdz.status, 200)
    assert.ok(Object.keys(unzipSync(usdz.body)).some(file => file.endsWith('.usdc')))
    const fbx = await s.get(base + 'room.fbx', auth)
    assert.equal(fbx.status, 200)
    assert.equal(Buffer.from(fbx.body.subarray(0, 18)).toString('ascii'), 'Kaydara FBX Binary')
  }
  const sessionPath = join(sessionDir, 'session.json')
  const record = JSON.parse(await readFile(sessionPath, 'utf8'))
  await writeFile(sessionPath, JSON.stringify({ ...record, registeredScanId: 'other' }))
  assert.equal((await s.get(url, auth)).status, 404)
  assert.equal((await s.get(base + 'room.obj.zip', auth)).status, 404)
  await writeFile(sessionPath, JSON.stringify(record))
  await unlink(sidecar)
  assert.equal((await s.get(url, auth)).status, 404)
  assert.equal((await s.get(base + 'room.obj.zip', auth)).status, 404)
})
