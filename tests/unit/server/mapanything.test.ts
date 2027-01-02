import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mapSequence, stageMapEstimate } from '../../../server/room/mapanything.ts'
import { roomDownloads, type RoomJob } from '../../../src/explore/room-job.ts'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

const row = (index: number) => ({
  index,
  file: 'kf-' + String(index).padStart(5, '0') + '.jpg',
  epoch: 0,
  arRunId: 'stage',
  scaleMode: 'webxr-metric',
  intrinsics: { perFrame: true, width: 640, height: 480, fx: 500, fy: 500, cx: 320, cy: 240 },
  pose: { position: { x: index * 0.1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
})

test('candidate requires overlapping translation in one calibrated epoch, never a flat pan', async () => {
  const ordered = Array.from({ length: 15 }, (_, i) => row(i))
  assert.deepEqual(mapSequence(ordered), ordered.slice(3))
  const last = row(2)
  for (const change of [
    { epoch: 1 },
    { arRunId: 'other' },
    { scaleMode: 'uncalibrated' },
    { poseUnavailable: true },
    { intrinsics: { ...last.intrinsics, perFrame: false } },
    { index: 1 },
    { file: 'other.jpg' },
    { pose: row(1).pose },
    { pose: row(10).pose },
    { pose: { ...last.pose, rotation: { x: 0, y: 1, z: 0, w: 0 } } },
  ])
    assert.deepEqual(mapSequence([row(0), row(1), { ...last, ...change }]), [])
  await assert.rejects(
    stageMapEstimate('.', undefined, { python: 'tool', weights: '/opt', device: 'cpu' }),
    /incomplete/,
  )
  await assert.rejects(
    stageMapEstimate('.', AbortSignal.abort(), { python: '/no-process', weights: '/opt', device: 'cpu' }),
    { name: 'AbortError' },
  )
})

test('prefer spatial coverage to repeated viewpoints and never bridge unusable calibration', () => {
  const views = [0,1,2,3,4,5].map(row)
  assert.deepEqual(mapSequence([row(0),row(1),{ ...row(2), pose:row(0).pose }]), [])
  const tight = views.map((r, i) => ({
    ...row(i + 6), epoch: 1, pose: { ...r.pose, position: { x: i * 0.03, y: 0, z: 0 } },
  }))
  assert.deepEqual(mapSequence([...views, ...tight]), views)
  for (const invalid of [{ cx: -1 }, { fx: NaN }, { width: 0 }, { fy: 400 }]) {
    const bad = { ...row(1), intrinsics: { ...row(1).intrinsics, ...invalid } }
    assert.deepEqual(mapSequence([row(0), bad, row(2)]), [])
  }
  const large = Array.from({ length: 12 }, (_, i) => ({
    ...row(i), intrinsics: { ...row(i).intrinsics, width: 3200, height: 2400, fx: 2500, fy: 2500 },
  }))
  assert.deepEqual(mapSequence(large), large.slice(-6))
})

test('calibrated Quest JPEGs enter a single posed run, with a hard boundary on restart', async () => {
  const path = new URL('../../../meta/app/src/test/resources/quest-keyframe.json', import.meta.url)
  const frame = JSON.parse(await readFile(path, 'utf8'))
  const rows = [7, 8, 9].map((index) => ({
    ...frame,
    index,
    file: row(index).file,
    pose: { ...frame.pose, position: { ...frame.pose.position, x: frame.pose.position.x + (index - 7) / 10 } },
  }))
  assert.deepEqual(mapSequence(rows), rows)
  assert.deepEqual(mapSequence([...rows.slice(0, 2), { ...rows[2], arRunId: 'quest-test-2' }]), [])
})

const name = '1234_LivingRoom.glb'
const primary = '/scans/' + name
const url = primary + '/estimate.glb'
test('download requires the same completed room job and exact first-party URL', () => {
  const model = { type: 'room-model', url: primary + '/room.glb', label: 'Room' }
  const estimate = { type: 'room-estimate', url, label: 'Estimate' }
  const job: RoomJob = {
    jobId: 'j',
    type: 'room-reconstruct',
    scanId: 's',
    createdAt: '2026-01-01',
    status: 'completed',
    artifacts: [model, estimate],
  }
  const offer = (override: Partial<RoomJob>) =>
    roomDownloads(primary, 's', [{ ...job, ...override }]).some((d) => d.url === url)
  assert.equal(offer({}), true)
  assert.equal(offer({ scanId: 'other' }), false)
  assert.equal(offer({ status: 'processing' }), false)
  assert.equal(offer({ artifacts: [estimate] }), false)
  assert.equal(offer({ artifacts: [model, { ...estimate, url: 'https://example.invalid' + url }] }), false)
})

test('the splat of an earlier job stays on offer when a later build was not good enough to replace it', () => {
  const ply = { type: 'splat-ply', url: '/scans/1234_LivingRoom.splat.ply', label: 'Splat' }
  const job = { type: 'splat-train', scanId: 's', status: 'completed' } as const
  const good: RoomJob = { ...job, jobId: 'a', createdAt: '2026-01-01', artifacts: [ply] }
  const worse: RoomJob = { ...job, jobId: 'b', createdAt: '2026-01-02', artifacts: [] }
  assert.deepEqual(roomDownloads(primary, 's', [good, worse]).map(({ url }) => url), [ply.url])
})

const digest = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
test('experimental points require an owner, current source bytes, reviewed model and matching room', async (t) => {
  const guest = 'other@test.invalid'
  const s = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + guest, SCAN_MAPANYTHING: '1' })
  t.after(() => s.stop())
  const sessionId = 'sess-38a6a54f-ff8b-4481-aba3-b51486778e10'
  const dir = join(s.sessionsDir, sessionId)
  await mkdir(dir)
  const owner = { sub: 'sub-' + TEST_EMAIL, email: TEST_EMAIL }
  const auth = { bearer: await companionSession() }
  const sidecar = join(s.scansDir, '1234_LivingRoom.json')
  await writeFile(join(s.scansDir, name), 'scan')
  await writeFile(sidecar, JSON.stringify({ owner, sessionId }))
  await writeFile(
    join(dir, 'session.json'),
    JSON.stringify({ owner, sessionId, glbFilename: name, keyframeCount: 3 }),
  )
  const rows = [0, 1, 2].map(row)
  const data = rows.map((r) => JSON.stringify(r) + '\n').join('')
  await writeFile(join(dir, 'keyframes.jsonl'), data)
  for (const r of rows) await writeFile(join(dir, r.file), r.file)
  assert.equal((await s.get(url, auth)).status, 404)
  const info = {
    experimental: true,
    measured: false,
    mode: 'posed',
    revision: '00f9c245bbcb60522d1ed7f9e9d88462c6e3f38a',
    arRunId: 'stage',
    epoch: 0,
    scaleMode: 'webxr-metric',
    indices: [0, 1, 2],
  }
  const json = JSON.stringify({
    asset: { version: '2.0' },
    nodes: [{ extras: info }],
    accessors: [{ count: 1 }],
    meshes: [{ primitives: [{ mode: 0 }] }],
    buffers: [{ byteLength: 16 }],
  })
  const n = Math.ceil(json.length / 4) * 4
  const cloud = Buffer.alloc(n + 44)
  cloud.write('glTF')
  cloud.writeUInt32LE(2, 4)
  cloud.writeUInt32LE(cloud.length, 8)
  cloud.writeUInt32LE(n, 12)
  cloud.write('JSON', 16)
  cloud.write(json.padEnd(n), 20)
  cloud.writeUInt32LE(16, 20 + n)
  cloud.write('BIN', 24 + n)
  const manifest = {
    ...info,
    schemaVersion: 1,
    sourceRevision: 'b9e220cd778b8559e8a868a553bc6890e684ae94',
    checkpointSha256: 'fa06c0fdccefc5048e072c85935d5789b1e36b307f3859033c17f9dcb9fd5201',
    model: 'facebook/map-anything-apache',
    pointCount: 1,
    cloudSha256: digest(cloud),
    frames: rows.map((r) => ({ index: r.index, file: r.file, imageSha256: digest(r.file) })),
  }
  async function save(change: Record<string, unknown> = {}) {
    const header = Buffer.from(JSON.stringify({ hash: digest(data), manifest: { ...manifest, ...change } }))
    const len = Buffer.alloc(4)
    len.writeUInt32LE(header.length)
    await writeFile(join(dir, '.mapanything-v1.bin'), Buffer.concat([len, header, cloud]))
  }
  await save()
  assert.equal((await s.get(url)).status, 401)
  assert.equal((await s.get(url, { bearer: await companionSession(guest) })).status, 404)
  const res = await s.get(url, auth)
  assert.equal(res.status, 200, res.text.slice(0, 80))
  assert.equal(res.headers.get('content-type'), 'model/gltf-binary')
  assert.match(res.headers.get('cache-control') ?? '', /no-store/)
  assert.equal(digest(Buffer.from(res.body)), digest(cloud))
  for (const change of [
    { measured: true },
    { revision: 'other' },
    { epoch: 2 },
    { pointCount: 8 },
    { cloudSha256: 'stale' },
  ]) {
    await save(change)
    assert.equal((await s.get(url, auth)).status, 404)
  }
  for (const offset of [20 + n, 24 + n, 28 + n]) {
    const previous = cloud.readUInt32LE(offset)
    cloud.writeUInt32LE(0x7fc00000, offset)
    await save({ cloudSha256: digest(cloud) })
    assert.equal((await s.get(url, auth)).status, 404)
    cloud.writeUInt32LE(previous, offset)
  }
  await save()
  await writeFile(join(dir, row(0).file), 'changed')
  assert.equal((await s.get(url, auth)).status, 404)
  await writeFile(join(dir, row(0).file), row(0).file)
  await writeFile(join(dir, 'keyframes.jsonl'), data + '\n')
  assert.equal((await s.get(url, auth)).status, 404)
  await writeFile(join(dir, 'keyframes.jsonl'), data)
  await writeFile(
    sidecar,
    JSON.stringify({ sessionId, owner: { sub: 'other', email: 'other@test.invalid' } }),
  )
  assert.equal((await s.get(url, auth)).status, 404)
})

test('room jobs distinguish opt-in, measured only and legacy requests and refuse string flags', async () => {
  const { dedupeKeyFor, parseJobRequest } = await import('../../../server/world/job_request.ts')
  const base = { type:'room-reconstruct' as const, scanId:'sim' }
  const jobs = [base, ...[false,true].map(mapAnything => ({ ...base, payload:{ mapAnything } }))]
  assert.equal(new Set(jobs.map(dedupeKeyFor)).size,3)
  for (const request of jobs) assert.ok(parseJobRequest(request).ok)
  assert.equal(parseJobRequest({ ...base, payload:{ mapAnything:'false' } }).ok,false)
})
