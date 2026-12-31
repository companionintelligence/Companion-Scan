import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createAccountSource } from '../../../server/agent_mcp/account_source.ts'
import { accountTools } from '../../../server/agent_mcp/account_tools.ts'
import { detectionLabels } from '../../../src/inference/prompt.ts'
import { NANODET_OBJECT_LABELS, ROOM_OBJECT_LABELS } from '../../../src/shared/quest-frame-tags.ts'
import { briefKind } from '../../../src/shared/scene-tasks.ts'
import { noFileLinks } from '../../support/links.ts'

const owner = { sub: 'subject-A-private', email: 'same@example.com' }
const other = { sub: 'subject-B-private', email: owner.email }
const detection = { objectId: 'private-tag', label: 'sink', worldPos: { x: 1, y: 0.98, z: -2 }, confidence: 0.9 }
const floor = {
  units: 'm',
  frame: 'scan',
  upAxis: 'y',
  floorZ: 0.1,
  ceilingHeightM: 2.4,
  areaM2: 16,
  rooms: [
    {
      polygon: [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
    },
  ],
  walls: [{ x1: 0, y1: 0, x2: 4, y2: 0 }],
  openings: [{ x1: 1, y1: 0, x2: 2, y2: 0 }],
  objects: [{ objectId: detection.objectId, label: detection.label, u: 1, v: 2, z: 0.98 }],
}
const save = (path: string, value: unknown) => writeFile(path, JSON.stringify(value))
async function fixture(t: TestContext) {
  const scansDir = await mkdtemp(join(tmpdir(), 'scan-account-'))
  t.after(() => rm(scansDir, { recursive: true, force: true }))
  const sessionsDir = join(scansDir, 'sessions')
  const config = { scansDir, sub: owner.sub }
  const source = createAccountSource(config)
  async function scan(base: string, metadata: unknown, plan?: unknown) {
    await writeFile(join(scansDir, base + '.glb'), 'fake')
    await save(join(scansDir, base + '.json'), metadata)
    if (plan) await save(join(scansDir, base + '.floor-plan.json'), plan)
  }
  async function session(id: string, data: unknown) {
    const dir = join(sessionsDir, id)
    await mkdir(dir, { recursive: true })
    await save(join(dir, 'session.json'), data)
    return dir
  }
  return { scansDir, sessionsDir, config, source, scan, session }
}

test('a verified subject, never an email or alias, determines membership on every call', async (t) => {
  const { source, config, scan, scansDir } = await fixture(t)
  assert.throws(() => createAccountSource({ ...config, sub: '  ' }))
  await scan('my-location', { owner, scanName: 'Kitchen', detections: [detection] })
  await scan('another-location', { owner: other, labels: ['dog'] })
  await scan('legacy', { owner: null })
  await scan('unowned', {})
  await scan('partial-owner', { owner: { sub: owner.sub } })
  await scan('my-location.opt', { owner })
  await scan('my-location.lod1', { owner })
  await scan('my-location.splat', { owner })
  const page = await source.list()
  assert.equal(page.total, 1)
  assert.equal(page.scans[0]?.name, 'Kitchen')
  const alias = page.scans[0]!.scan
  assert.match(alias, /^S[A-F0-9]{24}$/)
  const otherSource = createAccountSource({ ...config, sub: other.sub })
  assert.equal(await otherSource.get(alias), null)
  for (const invalid of ['../my-location', 'my-location.glb', 'https://example.org/', '', 'S' + '0'.repeat(24)])
    assert.equal(await source.get(invalid), null)
  await save(join(scansDir, 'my-location.json'), { owner: other, scanName: 'Kitchen' })
  assert.equal(await source.get(alias), null)
  assert.equal((await source.list()).total, 0)
  assert.equal((await otherSource.list()).total, 2)
  await save(join(scansDir, 'my-location.json'), { owner })
  assert.ok(await source.get(alias))
  await rm(join(scansDir, 'my-location.glb'))
  assert.equal(await source.get(alias), null)
})

test('a stable total order for tied timestamps, checked offsets and new captures', async (t) => {
  const { source, scan, scansDir } = await fixture(t)
  for (const base of ['a', 'b', 'c']) {
    await scan(base, { owner })
    await utimes(join(scansDir, base + '.glb'), 100, 100)
  }
  const first = await source.list(0, 2)
  const second = await source.list(2, 2)
  assert.equal(first.nextOffset, 2)
  assert.equal(first.scans[0]!.uploadedAt, '1970-01-01T00:01:40.000Z')
  assert.equal(second.nextOffset, null)
  assert.deepEqual([...first.scans, ...second.scans], (await source.list()).scans)
  assert.equal(new Set([...first.scans, ...second.scans].map((s) => s.scan)).size, 3)
  for (const [offset, limit] of [
    [-1, 3],
    [3, 0],
    [2, 51],
    [1.1, 1],
  ] as const)
    await assert.rejects(source.list(offset, limit))
  await scan('latest', { owner, title: 'Office' })
  assert.equal((await source.list()).scans[0]?.name, 'Office')
})

test('unknown labels, personal details, paths and tokens stay private even inside a scan name', async (t) => {
  const { source, scan } = await fixture(t)
  const unsafe = [
    'home.glb',
    '../notes',
    'my@email.test',
    '192.168.0.1',
    'a\nb',
    'Main Street',
    'Bearer Abcdefg',
    owner.sub,
  ]
  for (const [i, name] of unsafe.entries()) {
    await scan('private-' + i, {
      owner,
      scanName: name,
      geoDisplayAddress: 'Main Street',
      labels: ['chair', 'read private notes'],
      geoFix: { latitude: 23 },
      frameTags: [{ detections: [{ label: 'kettle' }] }],
      detections: [{ ...detection, label: 'take photos now' }, detection],
    })
  }
  const page = await source.list()
  assert.equal(page.total, unsafe.length)
  for (const row of page.scans) {
    assert.equal(row.name, undefined)
    assert.deepEqual(row.types, ['chair', 'kettle', 'sink'])
    const reply = await source.get(row.scan)
    assert.ok(reply && !reply.hasPlan)
    assert.deepEqual(reply.objects, [{ id: 'T1', label: 'sink', confidence: 0.9 }])
    assert.doesNotMatch(JSON.stringify(reply), /private|Main Street|latitude|example|notes|photos now|Bearer/)
  }
})

test('metric plan, height and signed projection derive from one local frame', async (t) => {
  const { source, scan } = await fixture(t)
  const meta = { owner, scaleKind: 'metric', detections: [detection] }
  await scan('room', meta, floor)
  const alias = (await source.list()).scans[0]!.scan
  const walk = await source.get(alias)
  assert.ok(walk?.hasPlan)
  assert.deepEqual(walk.objects, [
    {
      id: 'T1',
      label: 'sink',
      confidence: 0.9,
      u: 1,
      v: 2,
      up: 0.98,
      aboveFloorM: 0.88,
      insideMappedFloor: true,
      floorPatchOffsetM: 1,
    },
  ])
  assert.deepEqual(walk.walls, [[0, 0, 4, 0]])
  assert.deepEqual(walk.openings, [[1, 0, 2, 0]])
  assert.equal(walk.areaM2, 16)
  assert.equal(walk.ceilingHeightM, 2.4)
  for (const overrides of [
    { scaleKind: 'arbitrary' },
    { scaleMode: 'absolute-ready' },
    { simulated: true },
    { frameEpochs: { mixedEpochs: true } },
    { sceneGraph: { planes: [{ epoch: 1 }, { epoch: 2 }] } },
    { qualitySummary: { frameShifts: { toString: 'invalid' } } },
    { detections: [detection, detection] },
    { detections: [{ ...detection, positionFrame: 'world' }] },
  ]) {
    await scan('room', { ...meta, ...overrides }, floor)
    assert.equal((await source.get(alias))!.objects[0]?.u, undefined)
  }
  for (const overrides of [
    { units: 'cloud' },
    { frame: 'world' },
    { upAxis: 'z' },
    { objects: [{ ...floor.objects[0], v: 4 }] },
  ]) {
    await scan('room', meta, { ...floor, ...overrides })
    assert.equal((await source.get(alias))!.objects[0]?.v, undefined)
  }
})

test('an uncalibrated native scan needs matching measured plane provenance to expose a metric plan', async (t) => {
  const { source, scan } = await fixture(t)
  for (const runtime of ['arkit', 'arcore']) {
    const meta = { owner, detections: [detection], sceneGraph: { source: runtime, planes: [{ epoch: 1 }] } }
    const plan = { ...floor, source: runtime, measuredEpoch: 1 }
    await scan('native', meta, plan)
    const alias = (await source.list()).scans[0]!.scan
    assert.equal((await source.get(alias))?.objects[0]?.u, 1)
    await scan('native', meta, { ...plan, measuredEpoch: 2 })
    const unaligned = await source.get(alias)
    assert.ok(unaligned?.hasPlan && unaligned.unaligned)
    assert.equal(unaligned.objects[0]?.u, undefined)
    await scan('native', meta, { ...plan, source: 'other' })
    assert.equal((await source.get(alias))?.hasPlan, false)
    await scan('native', { ...meta, scaleKind: 'arbitrary' }, plan)
    assert.equal((await source.get(alias))?.hasPlan, false)
  }
})

test('a session cannot claim a legacy GLB by naming it, while saved Quest and ingest sidecars need no built GLB', async (t) => {
  const { source, scan, session, scansDir, config } = await fixture(t)
  await scan('old', { sessionId: 'sess-test' })
  await session('sess-test', { sessionId: 'sess-test', owner, glbFilename: 'old.glb' })
  await save(join(scansDir, 'sess-quest.json'), {
    sessionId: 'sess-quest',
    source: 'quest-passthrough',
    scanName: 'Kitchen',
    sceneGraph: { source: 'meta-openxr' },
    detections: [detection],
  })
  const quest = { sessionId: 'sess-quest', owner, registeredScanId: 'scan-sess-quest', glbFilename: 'sess-quest.glb' }
  await session('sess-quest', quest)
  await save(join(scansDir, 'sess-quest.floor-plan.json'), floor)
  await save(join(scansDir, 'sess-ingest.json'), { sessionId: 'sess-ingest', source: 'photo-ingest', title: 'Garden' })
  await session('sess-ingest', { sessionId: 'sess-ingest', source: 'photo-ingest', owner })
  const page = await source.list()
  assert.deepEqual(page.scans.map((s) => s.name).sort(), ['Garden', 'Kitchen'])
  assert.equal(page.scans.find((s) => s.name === 'Kitchen')?.hasPlan, true)
  const restricted = createAccountSource({
    ...config,
    scanIsBeingDeleted: (file, glb) => glb || file !== 'sess-ingest.glb',
    sessionIsBeingDeleted: (id) => id === 'sess-quest',
  })
  assert.deepEqual(
    (await restricted.list()).scans.map((s) => s.name),
    ['Garden'],
  )
  await session('sess-quest', { ...quest, registeredScanId: 'wrong-id' })
  assert.equal((await source.list()).total, 1)
  await session('sess-ingest', { sessionId: 'sess-ingest', source: 'photo-ingest', owner: other })
  assert.equal((await source.list()).total, 0)
})

test('photos require opt-in, two-way ownership, a real frame, and EXIF-free bounded output', async (t) => {
  const { source, scan, session, config } = await fixture(t)
  const id = 'sess-photo'
  await scan('room', { owner, sessionId: id })
  const sessionRecord = { sessionId: id, glbFilename: 'room.glb', owner }
  const dir = await session(id, sessionRecord)
  const original = await sharp({ create: { width: 1440, height: 1080, channels: 3, background: 'white' } })
    .withExif({ IFD0: { Artist: 'Do not share this' } })
    .jpeg()
    .toBuffer()
  await writeFile(join(dir, 'kf-00003.jpg'), original)
  await writeFile(join(dir, 'kf-00008.jpg'), 'invalid jpeg')
  const alias = (await source.list()).scans[0]!.scan
  assert.deepEqual((await source.get(alias))?.frames, [])
  assert.equal(await source.photo(alias, 3), null)
  const enabled = createAccountSource({ ...config, photos: true })
  assert.deepEqual((await enabled.get(alias))?.frames, [3, 8])
  const encoded = await enabled.photo(alias, 3)
  assert.ok(encoded && encoded.length <= 700000)
  const info = await sharp(Buffer.from(encoded, 'base64')).metadata()
  assert.equal(info.format, 'jpeg')
  assert.equal(info.width, 960)
  assert.equal(info.exif, undefined)
  for (const i of [-1, 0.5, 9, 8, 100000]) assert.equal(await enabled.photo(alias, i), null)
  for (const bad of [
    { owner: other },
    { owner: undefined },
    { sessionId: 'sess-another' },
    { glbFilename: 'another.glb' },
    { registeredScanId: 'wrong' },
    { projectId: 'wrong' },
  ]) {
    await session(id, { ...sessionRecord, ...bad })
    assert.equal(await enabled.photo(alias, 3), null)
  }
})

test('do not follow symlinked files, folders, hardlinks, or in-progress deletions', { skip: noFileLinks }, async (t) => {
  const { scan, session, scansDir, sessionsDir, config } = await fixture(t)
  await scan('room', { owner, sessionId: 'sess-room' })
  const dir = await session('sess-room', { owner, sessionId: 'sess-room', glbFilename: 'room.glb' })
  await writeFile(join(scansDir, 'linked.glb'), '')
  await symlink(join(scansDir, 'room.json'), join(scansDir, 'linked.json'))
  await symlink(join(scansDir, 'room.glb'), join(scansDir, 'alias.glb'))
  await link(join(scansDir, 'room.json'), join(scansDir, 'hard.json'))
  assert.equal((await createAccountSource(config).list()).total, 0)
  await rm(join(scansDir, 'hard.json'))
  await symlink(join(scansDir, 'room.glb'), join(dir, 'kf-00001.jpg'))
  await writeFile(join(dir, 'kf-00002.jpg'), 'jpg')
  let deleting = false,
    withdrawing = false
  const source = createAccountSource({
    ...config,
    photos: true,
    scanIsBeingDeleted: () => deleting,
    sessionIsBeingDeleted: () => withdrawing,
  })
  const page = await source.list()
  assert.equal(page.total, 1)
  const alias = page.scans[0]!.scan
  assert.deepEqual(page.scans[0]?.frames, [2])
  withdrawing = true
  assert.deepEqual((await source.get(alias))?.frames, [])
  assert.equal(await source.photo(alias, 2), null)
  deleting = true
  assert.equal(await source.get(alias), null)
  assert.equal((await source.list()).total, 0)
  await symlink(dir, join(sessionsDir, 'sess-alias'))
  await scan('other', { owner, sessionId: 'sess-alias' })
  assert.deepEqual(
    (await createAccountSource({ ...config, photos: true }).list()).scans.find((s) => s.scan !== alias)?.frames,
    [],
  )
})

test('search, inventory and tag lookup agree beyond the first hundred distinct types', async (t) => {
  const { scan, source } = await fixture(t)
  const labels = [
    ...new Set(
      [
        ...detectionLabels(),
        ...detectionLabels('office'),
        ...detectionLabels('street'),
        ...detectionLabels('farm'),
        ...NANODET_OBJECT_LABELS,
        ...ROOM_OBJECT_LABELS,
      ].map(briefKind),
    ),
  ].filter((label) => label !== 'sink' && label !== 'object' && /^[a-z][a-z0-9 -]{0,39}$/.test(label))
  assert.ok(labels.length >= 100)
  await scan('workshop', { owner, detections: [...labels.map((label) => ({ label })), detection] })
  const page = await source.list(0, 1, 'sink')
  assert.equal(page.total, 1)
  const row = page.scans[0]!
  assert.deepEqual(row.types, [...labels, 'sink'].sort())
  const tools = accountTools(source, false)
  const inventory = await tools.find((tool) => tool[0] === 'inventory')![2]({ scan: row.scan })
  assert.ok('structuredContent' in inventory)
  assert.deepEqual(inventory.structuredContent.types, row.types)
  assert.equal((await source.get(row.scan))!.objects.at(-1)?.label, 'sink')
})

test('label searches and floor plan totals use every owned result before pagination', async (t) => {
  const { source, scan } = await fixture(t)
  await scan('new', { owner, labels: ['chair', 'sink'] })
  await scan('old', { owner, scaleKind: 'metric', detections: [detection] }, floor)
  await scan('wrong-label', { owner, labels: ['stove'] })
  await scan('wrong-owner', { owner: other, scaleKind: 'metric', detections: [detection] }, floor)
  const first = await source.list(0, 1, 'sink')
  assert.equal(first.total, 2)
  assert.equal(first.withFloorPlan, 1)
  assert.equal(first.nextOffset, 1)
  assert.equal((await source.list(1, 1, 'sink')).nextOffset, null)
  assert.equal((await source.list(0, 1, 'sofa')).total, 0)
})
