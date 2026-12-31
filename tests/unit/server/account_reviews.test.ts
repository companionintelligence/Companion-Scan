import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { loadAccountReviews, parseAccountReviews } from '../../../server/agent_mcp/account_reviews.ts'
import { createAccountSource } from '../../../server/agent_mcp/account_source.ts'
import { accountTools } from '../../../server/agent_mcp/account_tools.ts'
import { noFileLinks } from '../../support/links.ts'
import { letOthersRead, makePrivate } from './private_files.ts'

const owner = { sub: 'private-test-owner', email: 'private@example.org' }
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')

function input(scan: 'A' | 'B', n = 0) {
  const ref = scan === 'B'
  const ids = [scan + '-private-feature']
  const epoch = ref ? 1 : 2
  const metadata = {
    owner,
    sessionId: 'sess-test-' + scan,
    scaleKind: 'metric',
    scanName: ref ? 'Bench' : 'Desk',
    qualitySummary: { frameShifts: 1 },
    frameEpochs: { floorEpoch: 1, mixedEpochs: !ref },
    sceneGraph: { planes: [{ epoch: 1 }] },
    detections: [
      ...Array.from({ length: n }, (_, i) => ({ objectId: 'd' + i, label: i % 2 ? 'chair' : 'desk', confidence: 0.6 })),
      { objectId: ids[0]!, label: 'sink', confidence: 0.81 },
    ],
  }
  const plan = {
    units: 'm',
    frame: 'scan',
    measuredEpoch: 1,
    floorZ: -1,
    walls: [],
    rooms: [
      {
        polygon: [
          [-1, 0],
          [4, 0],
          [4, 3],
          [-1, 3],
        ],
      },
    ],
    objects: [{ objectId: ids[0]!, label: 'sink', u: 0, v: 2, z: 0 }],
  }
  const track = [-0.4, 0, 0.4, 0.2].map((eye, index) => ({
    epoch,
    index,
    holdout: index === 3,
    pose: { position: { x: eye, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { fx: 1000, fy: 1000, cx: 500, cy: 500, width: 1000, height: 1000 },
    uv: [0.5 - eye / 2, 0.5],
  }))
  const review = {
    reference: 'B',
    referenceEpoch: 1,
    transforms: ref
      ? {}
      : {
          '2': {
            translation: [0.25, 0.1, 0],
            yaw: 0,
            heldOutViews: 3,
            matchCount: 120,
            medianErrorPx: 3,
            p90ErrorPx: 10,
            frameLongSidePx: 1000,
          },
        },
    groups: [{ objectIds: ids, landmark: 'faucet base', tracks: [track] }],
  }
  return { metadata, plan, pin: { scan, ids, metadataSha256: hash(metadata), planSha256: hash(plan), review } }
}
async function fixture(t: TestContext, count = 0) {
  const scansDir = await mkdtemp(join(tmpdir(), 'review-pair-'))
  t.after(() => rm(scansDir, { recursive: true, force: true }))
  const a = input('A', count),
    b = input('B')
  const data = { version: 1, scans: [a.pin, b.pin] }
  const reviews = parseAccountReviews(data)
  async function store(base: string, scan: typeof a) {
    await writeFile(join(scansDir, base + '.glb'), 'fixture')
    await writeFile(join(scansDir, base + '.json'), JSON.stringify(scan.metadata))
    await writeFile(join(scansDir, base + '.floor-plan.json'), JSON.stringify(scan.plan))
  }
  await store('left', a)
  await store('right', b)
  const opts = { scansDir, sub: owner.sub, reviews }
  const source = createAccountSource(opts)
  const tools = accountTools(source, false)
  const page = await source.list()
  const first = page.scans.find((s) => s.name === 'Desk')!.scan
  const second = page.scans.find((s) => s.name === 'Bench')!.scan
  async function get(args: object = {}) {
    const reply = await tools.find((t) => t[0] === 'object_locations')![2]({ scan: first, ...args })
    assert.ok('structuredContent' in reply)
    const text = JSON.stringify(reply.structuredContent)
    assert.doesNotMatch(text, /private|Sha256|tracks|intrinsics|rotation|translation|objectIds|epoch/)
    return JSON.parse(text)
  }
  return { source, opts, first, second, get, a, b, data, store, scansDir }
}

/** A registry in a private folder, and the two data folders it must stay out of. */
async function registryFolders(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'scan-review-loader-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const scansDir = join(root, 'data')
  const sessionsDir = join(root, 'sessions')
  const privateDir = join(root, 'data-private')
  const nested = join(scansDir, 'nested')
  await mkdir(nested, { recursive: true })
  await mkdir(sessionsDir)
  await mkdir(privateDir)
  const data = { version: 1, scans: [input('A').pin, input('B').pin] }
  const save = async (dir: string) => {
    const path = join(dir, 'reviews.json')
    await writeFile(path, JSON.stringify(data), { mode: 0o600 })
    makePrivate(path)
    return path
  }
  const load = (path?: string) => loadAccountReviews(path, scansDir, sessionsDir)
  const reject = (path: string) => assert.throws(() => load(path), /^Error: Invalid account review registry$/)
  return { root, nested, sessionsDir, data, save, load, reject, file: await save(privateDir) }
}

test('the review registry must be an owner-only regular file outside both data roots', async (t) => {
  const { root, nested, sessionsDir, data, save, load, reject, file } = await registryFolders(t)
  assert.equal(load(), undefined)
  assert.deepEqual(load(file), parseAccountReviews(data))
  reject(await save(nested))
  reject(await save(sessionsDir))
  await symlink(nested, join(root, 'alias'), 'junction')
  reject(join(root, 'alias', 'reviews.json'))
  letOthersRead(file)
  reject(file)
  makePrivate(file)
  assert.deepEqual(load(file), parseAccountReviews(data))
  await link(file, join(root, 'copy.json'))
  reject(file)
  reject('relative.json')
  reject(join(root, 'missing.json'))
})

test('the review registry is not read through a link to it', { skip: noFileLinks }, async (t) => {
  const { root, reject, file } = await registryFolders(t)
  await symlink(file, join(root, 'linked.json'))
  reject(join(root, 'linked.json'))
})

test('strict pins partition the reviewed tags and require a single fixed reference', () => {
  const a = input('A').pin,
    b = input('B').pin
  const parse = (...scans: unknown[]) => parseAccountReviews({ version: 1, scans })
  assert.doesNotThrow(() => parse(b, a))
  for (const bad of [
    { ...a, file: '../private' },
    { ...a, scan: 'B' },
    { ...a, metadataSha256: b.metadataSha256 },
    { ...a, planSha256: b.planSha256 },
    { ...a, planSha256: 'x'.repeat(64) },
    { ...a, ids: ['private-unmatched'] },
    { ...a, ids: a.ids.concat(a.ids) },
    { ...a, review: { ...a.review, reference: 'C' } },
    { ...a, review: { ...a.review, transforms: {} } },
  ])
    assert.throws(() => parse(bad, b), /^Error: Invalid account review registry$/)
  assert.throws(() => parse(a))
  assert.throws(() => parse(a, b, a))
})

test('only reviewed points share the fixed alias, raw positions remain hidden after interruptions', async (t) => {
  const { source, first, second, get, opts } = await fixture(t)
  const reply = await get()
  const page = await source.list(0, 1, 'sink')
  assert.deepEqual(page.scans[0]?.reviewedTypes, ['sink'])
  assert.equal(reply.reviewedFrame, second)
  assert.match(reply.reviewedNote, /estimates/)
  assert.ok(reply.trackingWarning)
  assert.equal(reply.coverageVerified, false)
  assert.equal(reply.physicalCount, null)
  assert.equal(reply.objects[0].u, undefined)
  assert.equal(reply.reviewedLandmarks.length, 1)
  const item = reply.reviewedLandmarks[0]
  assert.equal(item.landmark, 'faucet base')
  assert.equal(item.u, 0.25)
  assert.equal(item.aboveFloorM, 1.1)
  assert.equal(item.insideMappedFloor, true)
  assert.deepEqual(item.sourceTags, [{ id: 'T1', confidence: 0.81 }])
  assert.equal((await get({ scan: second })).reviewedLandmarks[0].u, 0)
  assert.equal((await source.get(first))!.reviewed, undefined)
  assert.equal((await createAccountSource({ ...opts, reviews: undefined }).get(first, true))!.reviewed, undefined)
  assert.equal(await createAccountSource({ ...opts, sub: 'other' }).get(first, true), null)
})

test('filter before paging, stable aliases beyond the first hundred, detection bound at 4096', async (t) => {
  const { first, get, source } = await fixture(t, 112)
  const one = await get()
  assert.equal(one.objects.length, 50)
  assert.equal(one.nextOffset, 50)
  assert.equal(one.reviewedLandmarks[0].sourceTags[0].id, 'T113')
  const last = await get({ offset: 100 })
  assert.equal(last.objects.length, 13)
  assert.equal(last.nextOffset, null)
  assert.equal(last.objects.at(-1).id, 'T113')
  const byName = await get({ label: 'sInK' })
  assert.deepEqual(byName, await get({ label: 'T113' }))
  assert.equal(byName.objects.length, 1)
  const chairs = await get({ label: 'chair', offset: 50 })
  assert.equal(chairs.objects.length, 6)
  assert.equal(chairs.objects[0].id, 'T102')
  assert.equal(chairs.reviewedFrame, undefined)
  assert.equal((await source.get(first))!.objects.length, 113)
  const capped = await fixture(t, 4100)
  assert.equal((await capped.source.get(capped.first))!.objects.length, 4096)
  assert.equal((await capped.get({ label: 'sink' })).reviewedLandmarks, undefined)
  assert.equal((await capped.get({ scan: capped.second })).reviewedLandmarks, undefined)
  assert.ok((await capped.source.list()).scans.every((s) => s.reviewedTypes === undefined))
})

test('any single byte change, missing file or ambiguous duplicate removes the pair on the next read', async (t) => {
  const { get, source, second, scansDir, a, b, store } = await fixture(t)
  const absent = async () => {
    assert.ok((await source.list()).scans.every((s) => s.reviewedTypes === undefined))
    const response = await get()
    assert.equal(response.objects.length, 1)
    assert.equal(response.reviewedLandmarks, undefined)
    assert.equal(response.reviewedFrame, undefined)
  }
  await writeFile(join(scansDir, 'right.floor-plan.json'), JSON.stringify(b.plan) + '\n')
  await absent()
  assert.equal((await get({ scan: second })).reviewedLandmarks, undefined)
  await store('right', b)
  assert.equal((await get()).reviewedFrame, second)
  await writeFile(join(scansDir, 'left.json'), ' ' + JSON.stringify(a.metadata))
  await absent()
  await store('left', a)
  await store('copy', b)
  await absent()
  assert.equal((await get({ scan: second })).reviewedFrame, undefined)
  await rm(join(scansDir, 'copy.glb'))
  assert.equal((await get()).reviewedFrame, second)
  await rm(join(scansDir, 'right.glb'))
  await absent()
})

test('the registry cannot authorize an unowned, foreign, retiring or mixed reference', async (t) => {
  const { first, opts, a, b, store } = await fixture(t)
  for (const retiring of [
    { scanIsBeingDeleted: (name: string) => name === 'right.glb' },
    { sessionIsBeingDeleted: (id: string) => id === b.metadata.sessionId },
  ])
    assert.equal((await createAccountSource({ ...opts, ...retiring }).get(first, true))!.reviewed, undefined)
  for (const metadata of [
    { ...b.metadata, owner: undefined },
    { ...b.metadata, owner: { ...owner, sub: 'unrelated' } },
    { ...b.metadata, frameEpochs: { mixedEpochs: true, floorEpoch: 1 } },
    { ...b.metadata, frameEpochs: { mixedEpochs: false, floorEpoch: 2 } },
  ]) {
    await writeFile(join(opts.scansDir, 'right.json'), JSON.stringify(metadata))
    const reviews = parseAccountReviews({ version: 1, scans: [a.pin, { ...b.pin, metadataSha256: hash(metadata) }] })
    assert.equal((await createAccountSource({ ...opts, reviews }).get(first, true))!.reviewed, undefined)
  }
  await store('right', b)
  assert.ok((await createAccountSource(opts).get(first, true))!.reviewed)
})

test('cross-visit residuals require explicit one-to-one landmark matches and use all three coordinates', async (t) => {
  const { opts, data, first, second, a, b, get } = await fixture(t)
  assert.equal((await get()).reviewedLandmarks[0].comparison, undefined)
  const match = { A: a.pin.ids[0], B: b.pin.ids[0] }
  for (const matches of [[match, match], [{ ...match, A: 'missing' }], [{ ...match, B: match.A }]])
    assert.throws(() => parseAccountReviews({ ...data, matches }))
  const reviews = parseAccountReviews({ ...data, matches: [match] })
  const tools = accountTools(createAccountSource({ ...opts, reviews }), false)
  for (const [scan, peer] of [
    [first, second],
    [second, first],
  ]) {
    const result = await tools.find((t) => t[0] === 'object_locations')![2]({ scan, label: 'sink' })
    assert.ok('structuredContent' in result)
    const json = JSON.stringify(result.structuredContent)
    assert.doesNotMatch(json, /private|Sha256|tracks|rotation|objectIds/)
    const item = JSON.parse(json).reviewedLandmarks[0]
    assert.deepEqual(item.comparison, {
      scan: peer,
      planarDistanceM: 0.25,
      verticalDifferenceM: 0.1,
      spatialDistanceM: 0.269258,
    })
  }
})
