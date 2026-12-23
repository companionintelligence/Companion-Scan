/**
 * The LAS download on the real server (GET /scans/:filename/point-cloud.las): the route's source, headers and refusals,
 * the facts it takes from the scan's sidecar and session, and that it is behind the session guard as the scan itself is.
 * What goes into the file is point_cloud_las.test.ts's.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'

import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { scanIdFor } from '../../../server/scan_id.ts'
import type { PointCloudLasProvenance } from '../../../src/world/types.ts'
import { writeCapturedRoom } from './floor_plan_fixtures.ts'
import { lasProvenance, lingbotPly, readLas } from './las_reader.ts'
import { companionSession, type Reply, type RunningServer, SIGN_IN_ON, startServer } from './server_core_harness.ts'

const BASE = '1700000000000_room'
const SESSION = 'sess-las-route'
/** A video ingest before any solve: a session and a sidecar, and no GLB. */
const INGEST = 'sess-las-ingest'

async function seed({ scansDir, sessionsDir }: { scansDir: string; sessionsDir: string }): Promise<void> {
  for (const id of [SESSION, INGEST]) {
    await fs.mkdir(`${sessionsDir}/${id}`, { recursive: true })
    await fs.writeFile(`${sessionsDir}/${id}/lingbot-map.point-cloud.ply`, lingbotPly([[0, 0, 0], [1, 2, 3]], [[1, 2, 3], [4, 5, 6]]))
  }
  await fs.writeFile(`${sessionsDir}/${SESSION}/session.json`, JSON.stringify({ sessionId: SESSION, glbFilename: `${BASE}.glb` }))
  await writeCapturedRoom(`${sessionsDir}/${SESSION}`, { write: { cloud: false }, scaleMode: 'webxr-metric' })
  await fs.writeFile(`${scansDir}/${BASE}.glb`, 'not a glb')
  await fs.writeFile(
    `${scansDir}/${BASE}.json`,
    JSON.stringify({ sessionId: SESSION, calibrationMethod: null, calibration: null }),
  )
  await fs.writeFile(`${scansDir}/${INGEST}.json`, JSON.stringify({ sessionId: INGEST, source: 'video-ingest' }))
}

const path = (base: string, query = '') => `/scans/${base}.glb/point-cloud.las${query}`

async function download(server: RunningServer, url: string, opts?: { bearer: string }) {
  const reply = await server.get(url, opts)
  assertEquals(reply.status, 200, `${url}: ${reply.text.slice(0, 200)}\n${server.log()}`)
  const las = readLas(reply.body)
  return { reply, las, provenance: lasProvenance<PointCloudLasProvenance>(las) }
}

test('GET /scans/:filename/point-cloud.las serves the stored cloud as a LAS attachment', async () => {
  const server = await startServer({}, seed)
  try {
    const { reply, las, provenance } = await download(server, path(BASE))
    assertEquals(reply.headers.get('content-type'), 'application/vnd.las')
    assertEquals(reply.headers.get('content-disposition'), `attachment; filename="${BASE}.lingbot-map.las"`)
    assertEquals(reply.headers.get('cache-control'), 'private, no-store')
    assertEquals(reply.headers.get('x-content-type-options'), 'nosniff')
    assertEquals(las.pointCount, 2)
    assertEquals(las.points[1]!.rgb, [1028, 1285, 1542])
    assertEquals(provenance.scanId, scanIdFor(`${BASE}.glb`))
    // The scale comes from the sidecar and the session's keyframes: uncalibrated, posed by WebXR.
    assertEquals([provenance.units, provenance.scaleKind, provenance.frame], ['m', 'metric', 'scan'])

    const named = await download(server, path(BASE, '?source=lingbot-map&token=anything'))
    assertEquals(named.provenance.source, 'lingbot-map')

    const ingest = await download(server, path(INGEST))
    assertEquals([ingest.provenance.units, ingest.provenance.metric], ['cloud', false], 'no AR poses: not metric')

    assertEquals((await server.get(path(BASE, '?source=live'))).status, 422, 'this GLB cannot be read')
    assertEquals((await server.get(path(INGEST, '?source=live'))).status, 404, 'no GLB')
    const bad = await server.get(path(BASE, '?source=splat'))
    assertEquals(bad.status, 400)
    assertStringIncludes(bad.text, 'lingbot-map or live')
    assertEquals((await server.get(path('1700000000099_none'))).status, 404)
    for (const url of [
      `/scans/..%2F${BASE}.glb/point-cloud.las`,
      `/scans/${BASE}.lingbot.glb/point-cloud.las`,
      `/scans/${BASE}.json/point-cloud.las`,
    ]) {
      assert((await server.get(url)).status >= 400, url)
    }
  } finally {
    await server.stop()
  }
})

test('with sign-in on, the LAS download needs a Companion session, as the scan does', async () => {
  const server = await startServer(SIGN_IN_ON, seed)
  try {
    for (const url of [path(BASE), path(BASE, '?source=live'), `/scans/${BASE}.glb`]) {
      assertEquals((await server.get(url)).status, 401, url)
      assertEquals((await server.get(url, { bearer: 'not-a-session' })).status, 401, url)
    }
    const bearer = await companionSession()
    assertEquals((await download(server, path(BASE), { bearer })).las.pointCount, 2)
  } finally {
    await server.stop()
  }
})

/** The answer a download gets while two others are being built (buildTagDownload in server/main.ts). */
const BUSY = { error: 'Two model downloads are already being built. Try again shortly.' }
/** Its Retry-After, in seconds: the room exports' busy answer gives the same. */
const BUSY_RETRY_AFTER = '5'

/**
 * A video ingest whose LingBot-Map cloud is a FIFO, and its LAS download, asked for at once: it waits at the read, inside
 * the cap, until the test writes the cloud. `writer` gives the writing end once the server has the FIFO open.
 */
async function heldScan(server: RunningServer, id: string): Promise<{ reply: Promise<Reply>; writer: () => Promise<fs.FileHandle> }> {
  await fs.mkdir(`${server.sessionsDir}/${id}`, { recursive: true })
  execFileSync('mkfifo', [`${server.sessionsDir}/${id}/lingbot-map.point-cloud.ply`])
  await fs.writeFile(`${server.scansDir}/${id}.json`, JSON.stringify({ sessionId: id, source: 'video-ingest' }))
  const reply = server.get(path(id))
  // Read when the test gets that far. A failure before then stops the server under it, which is no error of its own.
  reply.catch(() => {})
  return { reply, writer: () => fifoWriter(`${server.sessionsDir}/${id}/lingbot-map.point-cloud.ply`) }
}

/**
 * The writing end of the FIFO `fifo`. Opened without blocking, it is refused (ENXIO) until a reader has the FIFO open: then
 * the download reading it holds a slot.
 */
async function fifoWriter(fifo: string): Promise<fs.FileHandle> {
  for (let tries = 0; ; tries++) {
    try {
      return await fs.open(fifo, constants.O_WRONLY | constants.O_NONBLOCK)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENXIO' || tries > 400) throw error
      await sleep(25)
    }
  }
}

test('two LAS downloads being built hold the cap the model downloads share: a third, or an IFC, is told the server is busy', {
  skip: process.platform === 'win32' && 'needs a FIFO',
}, async () => {
  const server = await startServer({}, seed)
  const writers: fs.FileHandle[] = []
  try {
    const held = [await heldScan(server, 'sess-las-held-1'), await heldScan(server, 'sess-las-held-2')]
    for (const scan of held) writers.push(await scan.writer())

    const third = await server.get(path(BASE))
    assertEquals(third.status, 503, `a third LAS download: ${third.text.slice(0, 200)}`)
    assertEquals(third.json(), BUSY)
    // As the server's other busy answers do, it says when to ask again.
    assertEquals(third.headers.get('retry-after'), BUSY_RETRY_AFTER)
    const live = await server.get(path(BASE, '?source=live'))
    assertEquals([live.status, live.json(), live.headers.get('retry-after')], [503, BUSY, BUSY_RETRY_AFTER], 'the live source too')
    const ifc = await server.get(`/scans/${BASE}.glb/floor-plan.ifc`)
    assertEquals([ifc.status, ifc.json(), ifc.headers.get('retry-after')], [503, BUSY, BUSY_RETRY_AFTER], 'the IFC download shares the cap')

    // The held downloads finish as any other does, and free their slots.
    const cloud = lingbotPly([[0, 0, 0], [1, 2, 3]], [[1, 2, 3], [4, 5, 6]])
    for (const writer of writers.splice(0)) {
      await writer.write(cloud)
      await writer.close()
    }
    for (const scan of held) {
      const reply = await scan.reply
      assertEquals(reply.status, 200, reply.text.slice(0, 200))
      assertEquals(readLas(reply.body).pointCount, 2)
    }
    assertEquals((await download(server, path(BASE))).las.pointCount, 2, 'built once a slot is free')
  } finally {
    // A reader still waiting at the FIFO gets end of file and lets go of its slot.
    for (const writer of writers) await writer.close().catch(() => {})
    await server.stop()
  }
})

test('a LAS file still being made when its scan is deleted is not served: the deletion answered first', {
  skip: process.platform === 'win32' && 'needs a FIFO',
}, async () => {
  const server = await startServer({}, seed)
  let writer: fs.FileHandle | undefined
  try {
    const held = await heldScan(server, 'sess-las-deleted')
    writer = await held.writer()
    // The build has read the sidecar and the session index and waits at the cloud while the scan and its session go.
    const deleted = await server.request('DELETE', '/scans/sess-las-deleted.glb')
    assertEquals(deleted.status, 200, deleted.text)
    await writer.write(lingbotPly([[0, 0, 0], [1, 2, 3]], [[1, 2, 3], [4, 5, 6]]))
    await writer.close()
    writer = undefined
    const reply = await held.reply
    assertEquals(reply.status, 404, 'the cloud read before the deletion stays unsent')
    assertEquals(reply.json(), { error: 'Scan not found' })
    assertEquals((await server.get(path('sess-las-deleted'))).status, 404, 'and the scan is gone for a new request too')
  } finally {
    await writer?.close().catch(() => {})
    await server.stop()
  }
})

test('a LAS file read from camera frames deleted while it was made is made again without them', {
  skip: process.platform === 'win32' && 'needs a FIFO',
}, async () => {
  const base = '1700000000001_frames'
  const id = 'sess-las-frames'
  const fifo = (sessionsDir: string) => `${sessionsDir}/${id}/lingbot-map.point-cloud.ply`
  // A scanner's scan: its GLB stays when its frames go. Its LingBot-Map cloud is with them in the session.
  const server = await startServer({}, async (dirs) => {
    await seed(dirs)
    await fs.mkdir(`${dirs.sessionsDir}/${id}`, { recursive: true })
    await fs.writeFile(`${dirs.sessionsDir}/${id}/session.json`, JSON.stringify({ sessionId: id, glbFilename: `${base}.glb` }))
    execFileSync('mkfifo', [fifo(dirs.sessionsDir)])
    await fs.writeFile(`${dirs.scansDir}/${base}.glb`, 'not a glb')
    await fs.writeFile(`${dirs.scansDir}/${base}.json`, JSON.stringify({ sessionId: id, calibrationMethod: null, calibration: null }))
  })
  let writer: fs.FileHandle | undefined
  try {
    const pending = server.get(path(base))
    pending.catch(() => {})
    writer = await fifoWriter(fifo(server.sessionsDir))
    // The build waits at the cloud while the phone deletes the frames it sent. The scan stays.
    const deleted = await server.request('DELETE', `/sessions/${id}`)
    assertEquals(deleted.status, 200, deleted.text)
    await writer.write(lingbotPly([[0, 0, 0], [1, 2, 3]], [[1, 2, 3], [4, 5, 6]]))
    await writer.close()
    writer = undefined
    const reply = await pending
    assertEquals(reply.status, 404, `the cloud read from the deleted frames stays unsent: ${reply.text.slice(0, 200)}`)
    assertEquals(reply.json<{ error: string }>().error, 'This scan has no LingBot-Map point cloud.')
    assertEquals((await server.get(`/scans/${base}.glb`)).status, 200, 'the scan itself stays')
  } finally {
    await writer?.close().catch(() => {})
    await server.stop()
  }
})
