/**
 * The LAS download on the real server (GET /scans/:filename/point-cloud.las): the route's source, headers and refusals,
 * the facts it takes from the scan's sidecar and session, and that it is behind the session guard as the scan itself is.
 * What goes into the file is point_cloud_las.test.ts's.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'

import * as fs from 'node:fs/promises'
import { test } from 'node:test'

import { scanIdFor } from '../../../server/scan_id.ts'
import type { PointCloudLasProvenance } from '../../../src/world/types.ts'
import { writeCapturedRoom } from './floor_plan_fixtures.ts'
import { lasProvenance, lingbotPly, readLas } from './las_reader.ts'
import { companionSession, type RunningServer, SIGN_IN_ON, startServer } from './server_core_harness.ts'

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
