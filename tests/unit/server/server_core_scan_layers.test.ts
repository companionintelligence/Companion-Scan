/**
 * A scan's layers over HTTP (server/main.ts), with real GLBs in the spawned server's scans folder:
 *
 *   - A file named like a layer is a layer only beside its scan (src/shared/scan-layers.ts `isDerivedScanFile`). An
 *     upload stored as `<ts>_room.splat.glb` before uploads were renamed is still a scan: listed, kept in its world with
 *     the comments and patches on it, given layers and a bundle, deletable. The layer of a scan beside it is none of these.
 *   - bundle.glb is the scan with its layers. A scan whose splat carries an extension this server cannot write back
 *     (SPZ compression) has no bundle and is answered 422 saying why, and optimizing it fails the job by name.
 *   - A walk that finalize registers as a scan (`registerScan`) has no GLB, so depth-reconstruct writes no layer for it:
 *     a layer file alone would be listed as a scan of its own.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/server_core_scan_layers.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals, assertFalse } from './assert.ts'
import { checkLayerContract, parseGlb } from '../../../server/layers/layer_contract.ts'
import { upsertScanLayer } from '../../../server/layers/scan_layers.ts'
import { buildSplatLayerGlb, splatLayerPlacement } from '../../../server/layers/splat_layer.ts'
import { SPZ, pointsScanDocument, scanWithSplatDocument, splatDocument, withNestedSplatExtension, writeGlb } from './layers_fixture.ts'
import { depthDescriptor, png16 } from './png16.ts'
import { type RunningServer, filesUnder, startServer, waitForJob } from './server_core_harness.ts'

/** Stored under the name it was sent with, before uploads that end like a layer were renamed: a scan, with no `1700000000000_old.glb`. */
const LEGACY = '1700000000000_old.splat.glb'
const ROOM = '1700000000001_room.glb'
/** ROOM's splat layer: beside its scan, so a layer. */
const ROOM_SPLAT = '1700000000001_room.splat.glb'
/** A scan whose splat is SPZ-compressed. */
const SPZ_SCAN = '1700000000002_spz.glb'

async function seed(dirs: { scansDir: string }): Promise<void> {
  const sidecar = (name: string) => JSON.stringify({ name, pointCount: 8 })
  await fs.writeFile(`${dirs.scansDir}/${LEGACY}`, await writeGlb(pointsScanDocument(8)))
  await fs.writeFile(`${dirs.scansDir}/1700000000000_old.splat.json`, sidecar('Old upload'))
  await fs.writeFile(`${dirs.scansDir}/${ROOM}`, await writeGlb(pointsScanDocument(8)))
  await fs.writeFile(`${dirs.scansDir}/1700000000001_room.json`, sidecar('Room'))
  const { bytes, record } = await buildSplatLayerGlb(await writeGlb(splatDocument()), {
    scanFile: ROOM,
    file: ROOM_SPLAT,
    placement: splatLayerPlacement({ trainTool: 'brush' }),
    producer: 'splat-transform 2.7.1',
    createdAt: '2026-12-05T10:00:00.000Z',
    source: {},
  })
  await fs.writeFile(`${dirs.scansDir}/${ROOM_SPLAT}`, bytes)
  await upsertScanLayer(dirs.scansDir, ROOM, record)
  await fs.writeFile(`${dirs.scansDir}/${SPZ_SCAN}`, withNestedSplatExtension(await writeGlb(await scanWithSplatDocument(16))))
  await fs.writeFile(`${dirs.scansDir}/1700000000002_spz.json`, sidecar('Compressed splat'))
}

type Row = { scanId: string; filename: string }

async function listedScans(server: RunningServer): Promise<string[]> {
  return (await server.get('/scans')).json<Array<{ filename: string }>>().map((entry) => entry.filename)
}

test('scan layers over HTTP: a layer-like name is a layer only beside its scan, and the bundle refuses what it cannot carry', async (t) => {
  const server = await startServer({}, seed)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    await t.test('the legacy upload is listed and is a world row; the layer beside a scan is neither', async () => {
      const listed = await listedScans(server)
      assert(listed.includes(LEGACY) && listed.includes(ROOM) && listed.includes(SPZ_SCAN), why(JSON.stringify(listed)))
      assertFalse(listed.includes(ROOM_SPLAT))
      const rows = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans.map((row) => row.filename)
      assert(rows.includes(LEGACY), why(JSON.stringify(rows)))
      assertFalse(rows.includes(ROOM_SPLAT))
    })

    await t.test('a read of the world keeps the legacy row with the comment and the patch on it', async () => {
      const path = `${server.worldsDir}/default.json`
      const world = JSON.parse(await fs.readFile(path, 'utf8')) as {
        worldId: string
        scans: Row[]
        comments?: Array<Record<string, unknown>>
        editPatches: Array<Record<string, unknown>>
      }
      const legacy = world.scans.find((row) => row.filename === LEGACY)!
      world.comments = [...(world.comments ?? []), {
        commentId: 'comment-legacy', worldId: world.worldId, body: 'the far wall', scanId: legacy.scanId,
        actorId: 'owner', actorRole: 'owner', createdAt: '2026-12-05T11:00:00.000Z',
      }]
      world.editPatches = [...world.editPatches, {
        patchId: 'patch-legacy', worldId: world.worldId, scanId: legacy.scanId, targetId: `${legacy.scanId}:obj-1`,
        scope: 'object', label: 'Bookcase', createdAt: '2026-12-05T11:00:00.000Z',
      }]
      await fs.writeFile(path, JSON.stringify(world, null, 2))

      assertEquals((await server.get('/worlds/default')).status, 200)
      const after = JSON.parse(await fs.readFile(path, 'utf8')) as typeof world
      assert(after.scans.some((row) => row.filename === LEGACY), why('the row is still there'))
      assert((after.comments ?? []).some((comment) => comment['commentId'] === 'comment-legacy'), 'so is the comment on it')
      assert(after.editPatches.some((patch) => patch['patchId'] === 'patch-legacy'), 'and the patch')
    })

    await t.test('layers: a scan answers its own, a layer is not a scan', async () => {
      const legacy = await server.get(`/scans/${LEGACY}/layers`)
      assertEquals(legacy.status, 200, why(legacy.text))
      assertEquals(legacy.json(), { scan: LEGACY, layers: [] })
      const room = await server.get(`/scans/${ROOM}/layers`)
      assertEquals(room.json<{ layers: Array<{ file: string }> }>().layers.map((layer) => layer.file), [ROOM_SPLAT])
      assertEquals((await server.get(`/scans/${ROOM_SPLAT}/layers`)).status, 400)
      assertEquals((await server.get(`/scans/${ROOM_SPLAT}/bundle.glb`)).status, 400)
    })

    await t.test('bundle.glb: the scan with its splat layer; the legacy upload has one of its own', async () => {
      const bundle = await server.get(`/scans/${ROOM}/bundle.glb`)
      assertEquals(bundle.status, 200, why(bundle.text))
      assertEquals(bundle.headers.get('content-type'), 'model/gltf-binary')
      assert(bundle.headers.get('content-disposition')?.includes('1700000000001_room.bundle.glb'))
      assertEquals(checkLayerContract(bundle.body), [])
      const names = parseGlb(bundle.body).json.nodes.map((node: { name?: string }) => node.name)
      assert(names.includes('gaussian-splat') && names.includes('Points'), JSON.stringify(names))
      assertEquals((await server.get(`/scans/${LEGACY}/bundle.glb`)).status, 200)
    })

    await t.test('bundle.glb of a scan whose splat is SPZ-compressed: 422, naming the extension', async () => {
      const reply = await server.get(`/scans/${SPZ_SCAN}/bundle.glb`)
      assertEquals(reply.status, 422, why(reply.text))
      const body = reply.json<{ error: string; code: string; extensions: string[] }>()
      assertEquals([body.code, body.extensions], ['splat-extension-not-carried', [SPZ]])
      assert(body.error.includes(SPZ), body.error)
    })

    await t.test('optimizing the SPZ scan fails the job by name and writes no .opt.glb', async () => {
      const queued = await server.request('POST', `/scans/${SPZ_SCAN}/optimize`)
      assertEquals(queued.status, 202, why(queued.text))
      // The route answers the WorldJob it queued; GET /jobs/:id answers it in the legacy shape.
      const jobId = queued.json<{ jobId: string }>().jobId
      let job: { status: string; error?: string } = { status: 'queued' }
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline && (job.status === 'queued' || job.status === 'running')) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        job = (await server.get(`/jobs/${jobId}`)).json()
      }
      assertEquals(job.status, 'error', why(JSON.stringify(job)))
      assert(job.error?.includes(SPZ), job.error)
      assertFalse(await fs.stat(`${server.scansDir}/1700000000002_spz.opt.glb`).then(() => true, () => false))
      assertEquals((await server.request('POST', `/scans/${ROOM_SPLAT}/optimize`)).status, 400, 'a layer is not optimized as a scan')
    })

    await t.test('the legacy upload can be deleted, and the layer of a scan cannot be on its own', async () => {
      assertEquals((await server.request('DELETE', `/scans/${ROOM_SPLAT}`)).status, 400)
      const deleted = await server.request('DELETE', `/scans/${LEGACY}`)
      assertEquals(deleted.status, 200, why(deleted.text))
      assertFalse(await fs.stat(`${server.scansDir}/${LEGACY}`).then(() => true, () => false))
      assertFalse((await listedScans(server)).includes(LEGACY))
      assert(await fs.stat(`${server.scansDir}/${ROOM_SPLAT}`).then(() => true, () => false), 'the other scan\'s layer is untouched')
    })
  } finally {
    await server.stop()
  }
})

test('a walk registered at finalize has no GLB: depth-reconstruct is skipped, and no file is listed as a scan', async () => {
  const server = await startServer()
  try {
    const opened = await server.post('/sessions', {})
    assertEquals(opened.status, 201, opened.text)
    const { sessionId } = opened.json<{ sessionId: string }>()
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), 'kf-0.jpg')
    form.append('meta', JSON.stringify({ index: 0, pose: { position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, depth: depthDescriptor() }))
    form.append('depth', new Blob([png16(4, 3, () => 1000)], { type: 'image/png' }), 'depth.png')
    const sent = await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: form })
    assertEquals(sent.status, 200, sent.text)
    const finalized = await server.post(`/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' })
    assertEquals(finalized.status, 200, finalized.text)

    const rows = async () => (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans
    const [walk] = await rows()
    assertEquals(walk!.filename, `${sessionId}.glb`, 'the scan made from the walk, with no file yet')
    const queued = await server.post('/worlds/default/jobs', { type: 'depth-reconstruct', scanId: walk!.scanId })
    assertEquals(queued.status, 202, queued.text)
    const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId)
    assertEquals(job.status, 'completed', `${job.error ?? job.result}\n${server.log()}`)
    assert(job.result?.includes('no GLB'), job.result)

    const files = await filesUnder(server.scansDir)
    assertEquals(files.filter((name) => name.endsWith('.lidar.glb') || name.endsWith('.layers.json')), [], files.join(' '))
    assertEquals((await listedScans(server)).filter((name) => name.endsWith('.glb')), [])
    assertEquals((await rows()).map((row) => row.filename), [`${sessionId}.glb`])
  } finally {
    await server.stop()
  }
})
