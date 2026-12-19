/**
 * The export-world job with `payload.includeLayers` (G16), over HTTP on a spawned server (server/main.ts
 * `_runExportWorldJob`, `exportLayerSources`): each scan's layer files on disk go under its node in `<slug>.world.glb`,
 * a scan with no layers is exported as it was, a record whose file is gone is not offered, and a job that does not ask
 * gets no layers. A share link reads none of the scan's recorded owner (server/scan_owner.ts), in the export or around it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/server_core_world_export_layers.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { NodeIO, type Node as GltfNode } from '@gltf-transform/core'
import { assert, assertEquals, assertFalse } from './assert.ts'
import { SCAN_GLTF_EXTENSIONS } from '../../../server/layers/khr_gaussian_splatting.ts'
import { upsertScanLayer } from '../../../server/layers/scan_layers.ts'
import { buildSplatLayerGlb, splatLayerPlacement } from '../../../server/layers/splat_layer.ts'
import { lidarLayerRecord, writeLidarLayerGlb } from '../../../server/layers/lidar_layer.ts'
import { pointsScanDocument, splatDocument, writeGlb } from './layers_fixture.ts'
import { companionSession, defaultWorldTokens, SIGN_IN_ON, startServer, TEST_EMAIL, waitForJob, type RunningServer } from './server_core_harness.ts'

const ROOM = '1700000000101_room.glb'
const HALL = '1700000000102_hall.glb'
const CREATED_AT = '2026-12-05T10:00:00.000Z'

async function seed(dirs: { scansDir: string }): Promise<void> {
  await fs.writeFile(`${dirs.scansDir}/${ROOM}`, await writeGlb(pointsScanDocument(8)))
  await fs.writeFile(`${dirs.scansDir}/1700000000101_room.json`, JSON.stringify({ name: 'Room', pointCount: 8 }))
  await fs.writeFile(`${dirs.scansDir}/${HALL}`, await writeGlb(pointsScanDocument(8)))
  await fs.writeFile(`${dirs.scansDir}/1700000000102_hall.json`, JSON.stringify({ name: 'Hall', pointCount: 8 }))

  const lidar = lidarLayerRecord({ file: '1700000000101_room.lidar.glb', count: 2, createdAt: CREATED_AT, source: { job: 'depth-reconstruct' } })
  await fs.writeFile(`${dirs.scansDir}/${lidar.file}`, await writeLidarLayerGlb({
    positions: new Float32Array([0, 0, -1, 1, 0, -1]),
    colors: new Float32Array(6).fill(0.5),
    confidence: new Uint8Array([255, 255]),
    keyframes: new Uint16Array(2),
    coloured: 2,
    truncated: false,
  }, lidar))
  await upsertScanLayer(dirs.scansDir, ROOM, lidar)
  const splat = await buildSplatLayerGlb(await writeGlb(splatDocument()), {
    scanFile: ROOM,
    file: '1700000000101_room.splat.glb',
    placement: splatLayerPlacement({ trainTool: 'splatkit' }),
    producer: 'splat-transform 2.7.1',
    createdAt: CREATED_AT,
    source: {},
  })
  await fs.writeFile(`${dirs.scansDir}/${splat.record.file}`, splat.bytes)
  await upsertScanLayer(dirs.scansDir, ROOM, splat.record)
  // The hall's index names a layer whose file is gone: a record outliving its file says nothing true, and is not offered.
  await upsertScanLayer(dirs.scansDir, HALL, { ...lidar, file: '1700000000102_hall.lidar.glb' })
}

async function exportOnce(server: RunningServer, payload?: Record<string, unknown>) {
  const queued = await server.post('/worlds/default/jobs', { type: 'export-world', ...(payload ? { payload } : {}) })
  assertEquals(queued.status, 202, `${queued.text}\n${server.log()}`)
  const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId)
  assertEquals(job.status, 'completed', `${JSON.stringify(job)}\n${server.log()}`)
  const doc = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).readBinary(await fs.readFile(`${server.worldsDir}/default.world.glb`))
  const roots = doc.getRoot().getDefaultScene()!.listChildren()
  const scanNode = (filename: string): GltfNode => {
    const found = roots.find((node) => node.getExtras()['filename'] === filename)
    assert(found, `no node for ${filename}`)
    return found!
  }
  return { job, scanNode }
}

test('export-world with includeLayers: each scan\'s layers on disk under its node; without it, none', async () => {
  const server = await startServer({}, seed)
  try {
    assertEquals((await server.get('/worlds/default')).status, 200)

    const asked = await exportOnce(server, { includeLayers: true })
    assert(asked.job.result?.includes('2 layers'), asked.job.result)
    const metadata = asked.job.artifacts?.find((artifact) => artifact.type === 'world-glb')?.metadata ?? {}
    assertEquals([metadata['layerCount'], metadata['layersLeftOut']], [2, []])
    const room = asked.scanNode(ROOM).listChildren().map((node) => node.getName()).sort()
    assertEquals(room, ['Points', 'gaussian-splat', 'lidar-points'])
    assertEquals(asked.scanNode(HALL).listChildren().map((node) => node.getName()), ['Points'], 'the hall has no layer file')
    const splatRecord = asked.scanNode(ROOM).listChildren().find((node) => node.getName() === 'gaussian-splat')!.getExtras()['layer'] as Record<string, unknown>
    assertEquals([splatRecord['file'], splatRecord['frame']], ['1700000000101_room.splat.glb', 'scan'])

    const pinned = (id: string) => server.get('/worlds/default/export.glb?jobId=' + encodeURIComponent(id))
    assertEquals((await pinned(asked.job.jobId)).status, 200)
    assertEquals((await pinned('unknown')).status, 409)
    const plain = await exportOnce(server)
    assertEquals((await pinned(plain.job.jobId)).status, 200)
    assertEquals((await pinned(asked.job.jobId)).status, 409, 'the later export replaced the requested bytes')
    assertFalse(plain.job.result?.includes('layer') ?? true, plain.job.result)
    const plainMetadata = plain.job.artifacts?.find((artifact) => artifact.type === 'world-glb')?.metadata ?? {}
    assertFalse(Object.hasOwn(plainMetadata, 'layerCount'), JSON.stringify(plainMetadata))
    assertEquals(plain.scanNode(ROOM).listChildren().map((node) => node.getName()), ['Points'])
  } finally {
    await server.stop()
  }
})

test('moving a scan after an upgrade cannot expose a legacy export via an unpinned link', async () => {
  const server = await startServer({}, seed)
  try {
    await server.get('/worlds/default')
    const { job } = await exportOnce(server)
    const path = server.worldsDir + '/default.json'
    const saved = JSON.parse(await fs.readFile(path, 'utf8'))
    const published = saved.jobs.find((j: { jobId: string }) => j.jobId === job.jobId)
    delete published.artifacts[0].metadata.sourceRevision
    delete published.artifacts[0].metadata.sha256
    await fs.writeFile(path, JSON.stringify(saved))
    await fs.writeFile(server.scansDir + '/' + ROOM.replace('.glb', '.json'), JSON.stringify({ projectId: 'private' }))
    const direct = await server.get('/worlds/default/export.glb')
    assertEquals(direct.status, 409)
    assertFalse(direct.headers.get('content-type')?.startsWith('model/gltf-binary') ?? false)
    assertEquals((await server.get('/worlds/default/export.glb?jobId=' + job.jobId)).status, 409)
  } finally {
    await server.stop()
  }
})

test('an export cannot outlive a replaced, restored, moved or deleted scan with the same filename', async () => {
  const server = await startServer({}, seed)
  try {
    assertEquals((await server.get('/worlds/default')).status, 200)
    const pinned = (id: string) => server.get('/worlds/default/export.glb?jobId=' + encodeURIComponent(id))
    const base = server.scansDir + '/' + ROOM.slice(0, -4)
    const original = await fs.readFile(base + '.glb')
    const changed = Buffer.from(original)
    changed[changed.length - 1] ^= 1
    const stamp = await fs.stat(base + '.glb')
    const first = await exportOnce(server)
    await fs.writeFile(base + '.glb', changed)
    await fs.utimes(base + '.glb', stamp.atime, stamp.mtime)
    assertEquals((await pinned(first.job.jobId)).status, 409)
    assertEquals((await server.get('/worlds/default/export.glb')).status, 409)
    await fs.writeFile(base + '.glb', original)
    assertEquals((await pinned(first.job.jobId)).status, 409, 'Undo needs a new build too')

    await fs.writeFile(base + '.opt.glb', original)
    await fs.writeFile(base + '.manifest.json', JSON.stringify({ artifacts: { optimized: { filename: ROOM.replace('.glb', '.opt.glb') } } }))
    const optimized = await exportOnce(server)
    assertEquals((await pinned(optimized.job.jobId)).status, 200)
    await fs.writeFile(base + '.opt.glb', changed)
    assertEquals((await pinned(optimized.job.jobId)).status, 409)
    // If an older optimizer finishes after a replacement, rebuilding must still export the current raw copy.
    await fs.writeFile(base + '.opt.glb', 'invalid stale GLB')
    await fs.writeFile(base + '.manifest.json', JSON.stringify({
      sourceGeneration: 'older', artifacts: { optimized: { filename: ROOM.replace('.glb', '.opt.glb') } },
    }))
    const layered = await exportOnce(server, { includeLayers: true })
    assert(layered.scanNode(ROOM), 'the current room is available from the raw GLB')
    await fs.unlink(base + '.splat.glb')
    assertEquals((await pinned(layered.job.jobId)).status, 409)

    const moved = await exportOnce(server)
    const sidecar = await fs.readFile(base + '.json')
    await fs.writeFile(base + '.json', JSON.stringify({ projectId: 'private' }))
    assertEquals((await pinned(moved.job.jobId)).status, 409)
    assertEquals((await server.get('/worlds/default/export.glb')).status, 409)
    await fs.writeFile(base + '.json', sidecar)
    const deleted = await exportOnce(server)
    await fs.unlink(base + '.glb')
    assertEquals((await pinned(deleted.job.jobId)).status, 409, 'the leftover optimized copy cannot keep a scan alive')
  } finally {
    await server.stop()
  }
})

test('a share link to a world whose scan records its owner: nothing it reads carries the owner\'s email', async () => {
  const server = await startServer(SIGN_IN_ON, async (dirs) => {
    await seed(dirs)
    const owner = { sub: `sub-${TEST_EMAIL}`, email: TEST_EMAIL }
    await fs.writeFile(`${dirs.scansDir}/1700000000101_room.json`, JSON.stringify({ name: 'Room', pointCount: 8, owner }))
  })
  try {
    const session = await companionSession()
    const tokens = await defaultWorldTokens(server)
    const queued = await server.request('POST', '/worlds/default/jobs', { bearer: tokens['owner']!, json: { type: 'export-world', payload: { includeLayers: true } } })
    assertEquals(queued.status, 202, `${queued.text}\n${server.log()}`)
    const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId, { token: tokens['owner']! })
    assertEquals(job.status, 'completed', `${job.error ?? job.result}\n${server.log()}`)
    const viewer = { token: tokens['viewer']! }
    for (const path of [
      '/worlds/default',
      '/worlds/default/jobs',
      '/worlds/default/inventory',
      '/worlds/default/export.glb',
      '/worlds/default/export.glb?jobId=' + encodeURIComponent(job.jobId),
      `/worlds/default/scans/${ROOM}`,
    ]) {
      const reply = await server.get(path, viewer)
      assertEquals(reply.status, 200, `${path}: ${reply.text.slice(0, 200)}`)
      assertFalse(Buffer.from(reply.body).includes(TEST_EMAIL), `${path} carries the owner's email`)
    }
    // The routes under /scans stay behind the session, whatever token a link carries. The sidecar that records the owner is
    // no file of the world's scan route (which serves a scan's GLB and the files made from it: place_scan_files.test.ts), and
    // what that route answers for the layers names no owner either.
    for (const path of [`/scans/${ROOM}/layers`, `/scans/${ROOM}/bundle.glb`, '/scans', '/scans/1700000000101_room.json']) {
      assertEquals((await server.get(path, viewer)).status, 401, path)
    }
    assertEquals((await server.get('/worlds/default/scans/1700000000101_room.json', viewer)).status, 404)
    assertFalse((await server.get(`/worlds/default/scans/${ROOM}/layers`, viewer)).text.includes(TEST_EMAIL))
    assertEquals((await server.get(`/worlds/default/scans/${ROOM}/bundle.glb`, viewer)).status, 404, 'the layered GLB is made on request, for a session')
    assertFalse((await server.get(`/scans/${ROOM}/layers`, { bearer: session })).text.includes(TEST_EMAIL))
    assertFalse(Buffer.from((await server.get(`/scans/${ROOM}/bundle.glb`, { bearer: session })).body).includes(TEST_EMAIL))
  } finally {
    await server.stop()
  }
})
