import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { unzipSync } from 'fflate'
import { markSupportedPoints } from '../../../server/scan_tags.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import { readScanGlb } from '../../../server/world_export.ts'
import { prepareExchange, restoreExchange } from '../../../server/blender/carrier.ts'
import { blenderJob, limitedFile } from '../../../server/blender/worker.ts'
import { proposeDimension } from '../../../server/blender/refine.ts'
import {
  companionSession,
  defaultWorldTokens,
  SIGN_IN_ON,
  startServer,
  TEST_EMAIL,
  waitForJob,
} from './server_core_harness.ts'

const binary = process.env.SCAN_BLENDER_TEST_BIN
const io = new NodeIO()
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
async function fixture() {
  const doc = new Document()
  const scene = doc.createScene('Fixture').setExtras({ nested: { legacy: null, revision: 3 } })
  doc.getRoot().setDefaultScene(scene)
  const root = doc.createNode('Room').setTranslation([2, 0, -4]).setRotation([0, Math.SQRT1_2, 0, Math.SQRT1_2])
  scene.addChild(root)
  const data = doc
    .createAccessor()
    .setBuffer(doc.createBuffer())
    .setType('VEC3')
    .setArray(new Float32Array([0.21, 0.41, 0.61, 0.26, 0.41, 0.61, 1, 0, 1, 1, 0, 2]))
  const prim = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', data)
  root.addChild(doc.createNode('point-cloud').setMesh(doc.createMesh().addPrimitive(prim)))
  const chair = doc
    .createNode('Chair')
    .setTranslation([0.25, 0.4, 0.6])
    .setExtras({
      scanId: 'scan-a',
      objectId: 'chair-a',
      thingId: 'memory-a',
      targetId: 'scan-a:chair-a',
      label: 'Chair',
      evidence: { score: 0.92839127891, depth: null, views: [{ x: 1.01 }, { x: 2.03 }] },
    })
  root.addChild(chair)
  markSupportedPoints(
    doc,
    root,
    new Map([
      [
        chair,
        [
          [4, 8, 12, 3],
          [5, 8, 12, 2],
          [20, 0, 20, 1],
        ],
      ],
    ]),
  )
  return await io.writeBinary(doc)
}

test('Scan membership and nested extras round trip through a temporary float carrier', async () => {
  const source = await fixture(),
    original = sha(source)
  const { working, taggedPoints } = await prepareExchange(source)
  assert.equal(taggedPoints, 4)
  const temporary = await io.readBinary(working)
  const tags = temporary.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('_SCAN_TAG')!
  assert.equal(tags.getComponentType(), 5126)
  assert.deepEqual(Array.from(tags.getArray()!), [1, 1, 0, 0])
  const restored = await blenderJob(source, { returned: working })
  assert.equal(restored.report.sourceRevision, original)
  assert.equal(sha(source), original)
  assert.equal(sha(restored.bytes), original)
  const read = await readScanGlb(restored.bytes)
  assert.equal(read.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('_SCAN_TAG')!.getComponentType(), 5123)
  assert.equal(
    read
      .getRoot()
      .listNodes()
      .find((n) => n.getExtras().objectId)
      ?.getExtras().thingId,
    'memory-a',
  )
})

test('A source dictionary cannot assign points to a missing identity', async () => {
  const doc = await io.readBinary(await fixture())
  const root = doc
    .getRoot()
    .listNodes()
    .find((n) => n.getExtras().pointTags)!
  root.setExtras({ pointTags: { attribute: '_SCAN_TAG', unassigned: 0, objectIds: ['unassigned', 'orphan'] } })
  await assert.rejects(prepareExchange(await io.writeBinary(doc)), /unresolved point identity/)
})

test('Reject stale, detached, reordered, remeshed and relabelled returns, even with unchanged vertex count', async () => {
  const source = await fixture()
  const { working } = await prepareExchange(source)
  for (const kind of [
    'fractional',
    'missing',
    'out of table',
    'order',
    'geometry',
    'count',
    'reparent',
    'identity',
    'revision',
    'evidence',
  ]) {
    const doc = await io.readBinary(working)
    const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0]
    const chair = doc
      .getRoot()
      .listNodes()
      .find((n) => n.getExtras().objectId)!
    switch (kind) {
      case 'fractional':
        prim.getAttribute('_SCAN_TAG')!.setScalar(0, 0.6)
        break
      case 'missing':
        prim.setAttribute('_SCAN_TAG', null)
        break
      case 'out of table':
        prim.getAttribute('_SCAN_TAG')!.setScalar(0, 2)
        break
      case 'order':
        prim.getAttribute('_SCAN_INDEX')!.setScalar(0, 1)
        break
      case 'geometry': {
        const pos = prim.getAttribute('POSITION')!
        const first = pos.getElement(0, [])
        pos.setElement(0, pos.getElement(1, [])).setElement(1, first)
        break
      }
      case 'count':
        for (const a of prim.listAttributes()) a.setArray(new Float32Array(a.getElementSize() * 3))
        break
      case 'reparent':
        doc.getRoot().listScenes()[0].addChild(chair)
        break
      case 'identity':
        doc.getRoot().listScenes()[0].addChild(doc.createNode().setExtras(chair.getExtras()))
        break
      case 'revision':
        chair.setExtras({ ...chair.getExtras(), scanRevision: 'stale' })
        break
      case 'evidence':
        chair.setExtras({ ...chair.getExtras(), scanEvidence: '{}' })
        break
    }
    const edited = await io.writeBinary(doc)
    await assert.rejects(restoreExchange(source, edited), /Blender exchange refused/, kind)
  }
})

function track(x: number, epoch = 1) {
  return [-0.4, 0, 0.4, 0.2].map((eye, index) => ({
    epoch,
    index,
    holdout: index === 3,
    pose: { position: { x: eye, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { fx: 1000, fy: 1000, cx: 500, cy: 500, width: 1000, height: 1000 },
    uv: [0.5 + (x - eye) / 2, 0.5],
  }))
}
test('Refinement uses distinct fit and hold-out dimensions and refuses scale disagreement', async () => {
  const rev = sha(await fixture())
  const ids = new Set(['chair-a'])
  const measurement = {
    sourceRevision: rev,
    objectId: 'chair-a',
    dimension: 'width',
    calibration: { basis: 'tape', metres: 1, tracks: [track(-0.5), track(0.5)] },
    check: { basis: 'calibrated-depth', metres: 0.8, tracks: [track(-0.4), track(0.4)] },
    target: [track(-0.25), track(0.25)],
  }
  const ok = proposeDimension(measurement, rev, ids)
  assert.equal(ok.status, 'needs-review')
  assert.ok(Math.abs(ok.proposedM! - 0.5) < 1e-6)
  assert(!JSON.stringify(ok).includes('intrinsics'))
  const wrong = proposeDimension({ ...measurement, calibration: { ...measurement.calibration, metres: 1.1 } }, rev, ids)
  assert.equal(wrong.status, 'scale-discrepancy')
  assert.equal(wrong.proposedM, null)
  assert.throws(() => proposeDimension(measurement, 'x'.repeat(64), ids))
  assert.throws(() => proposeDimension(measurement, rev, new Set()))
  assert.throws(() => proposeDimension({ ...measurement, target: [track(-0.5), track(0.5)] }, rev, ids))
  assert.throws(() => proposeDimension({ ...measurement, target: [track(-0.25), track(0.25, 2)] }, rev, ids))
  assert.throws(() =>
    proposeDimension(
      { ...measurement, target: measurement.target.map((rows) => rows.map((r) => ({ ...r, holdout: false }))) },
      rev,
      ids,
    ),
  )
})

test('Reject invalid files and cancelled jobs before invoking any external program', async () => {
  const root = await mkdtemp(join(tmpdir(), 'scan-test-limits-'))
  try {
    const inPath = join(root, 'tiny')
    await writeFile(inPath, '123')
    await assert.rejects(limitedFile(inPath, 2))
    await assert.rejects(limitedFile(root))
    if (process.platform !== 'win32') {
      await symlink(inPath, join(root, 'link'))
      await assert.rejects(limitedFile(join(root, 'link')))
    }
    await assert.rejects(prepareExchange(new Uint8Array(5)))
    const source = await fixture()
    await assert.rejects(blenderJob(source, { binary: 'relative' }), /absolute/)
    await assert.rejects(blenderJob(source, {}), /Opt in/)
    await assert.rejects(blenderJob(source, { signal: AbortSignal.abort() }), /abort/i)
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})

test('Blender stays disabled without an explicit operator choice', async () => {
  const server = await startServer({ ...SIGN_IN_ON, SCAN_BLENDER_BIN: '' })
  try {
    const path = '/worlds/default/scans/scan-not-present/blender'
    const auth = { bearer: await companionSession() }
    assert.deepEqual((await server.get(path + '-status', auth)).json(), { enabled: false })
    assert.equal((await server.post(path + '.zip', {}, auth)).status, 403)
  } finally {
    await server.stop()
  }
})

test(
  'Blender 5 preserves real uint16 point memberships in the isolated worker',
  { skip: !binary && 'Set SCAN_BLENDER_TEST_BIN to the installed Blender 5 executable' },
  async () => {
    const source = await fixture()
    const result = await blenderJob(source, { binary })
    assert.equal(sha(result.bytes), sha(source))
    assert.equal(result.report.taggedPoints, 4)
    assert.equal(result.report.objects, 1)
    assert.ok(result.blend?.length)
    assert.ok(result.report.maxWorldDeltaM < 0.0001)
  },
)

test('Blender export requires an owning account and server opt-in. Session owners can download a checked archive', async () => {
  const other = 'guest@example.com'
  const server = await startServer({
    ...SIGN_IN_ON,
    PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + other,
    SCAN_BLENDER_BIN: binary ?? process.execPath,
  })
  try {
    const auth = { bearer: await companionSession() }
    const guest = { bearer: await companionSession(other) }
    const session = (await server.post('/sessions', {}, auth)).json<{ sessionId: string }>()
    const upload = new FormData()
    upload.append('file', new Blob([new Uint8Array(await fixture())], { type: 'model/gltf-binary' }), 'chair.glb')
    upload.append('metadata', JSON.stringify({ sessionId: session.sessionId, pointCount: 4, detections: [] }))
    const reply = await server.request('POST', '/upload-scan', { body: upload, ...auth })
    assert.equal(reply.status, 200, reply.text)
    const path = '/worlds/default/scans/' + scanIdFor(reply.json<{ filename: string }>().filename) + '/blender'
    const tokens = await defaultWorldTokens(server)
    for (const identity of [{}, guest, { token: tokens.owner }, { token: auth.bearer }]) {
      const refused = await server.post(path + '.zip', {}, identity)
      assert.ok([401, 403, 404].includes(refused.status), String(refused.status))
    }
    assert.deepEqual((await server.get(path + '-status', auth)).json(), { enabled: true })
    assert.equal((await server.post(path + '.zip', { script: 'untrusted' }, auth)).status, 400)
    assert.equal((await server.post(path + '.zip', { notes: 'X'.repeat(250) }, auth)).status, 413)
    // The ordinary tagged download reads the optimized upload. It must
    // retain the same exact memberships as the full-precision exchange.
    const job = await waitForJob(server, 'default', reply.json<{ job: string }>().job, { ...auth, timeoutMs: 120000 })
    assert.equal(job.status, 'completed')
    const tagged = await fetch('http://127.0.0.1:' + server.port + path.replace(/blender$/, 'tagged.glb'), {
      headers: { Authorization: 'Bearer ' + auth.bearer },
    })
    assert.equal(tagged.status, 200)
    const optimized = new Uint8Array(await tagged.arrayBuffer())
    const { assignments } = await prepareExchange(optimized)
    assert.deepEqual(
      [...assignments.values()].map((a) => Array.from(a.values)),
      [[1, 1, 0, 0]],
    )
    if (!binary) return
    const archive = await fetch('http://127.0.0.1:' + server.port + path + '.zip', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + auth.bearer, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(360000),
    })
    assert.equal(archive.status, 200, server.log())
    assert.equal(archive.headers.get('Content-Type'), 'application/zip')
    assert.match(archive.headers.get('cache-control') ?? '', /no-store/)
    const files = unzipSync(new Uint8Array(await archive.arrayBuffer()))
    assert.deepEqual(Object.keys(files).sort(), ['report.json', 'return.glb', 'scan.glb', 'scene.blend'])
    const report = JSON.parse(new TextDecoder().decode(files['report.json']))
    assert.equal(report.sourceRevision, sha(files['scan.glb']))
    assert.equal(report.roundTrip, 'verified')
    assert.equal(report.taggedPoints, 4)
    assert.ok(files['scene.blend'].length > 0)
  } finally {
    await server.stop()
  }
})
