/**
 * A scan sent to /upload-scan with only its file, on a server with sign-in off, is stored with no sidecar: there is no
 * metadata and no account to own it. Your places lists it under Not in a place with the other older scans. Move to a
 * place sends the same PATCH for each. The move route files a scan by writing its sidecar, so it has to start one for a
 * scan that has none and not answer 404 for a scan it lists.
 *
 * Run: node --test tests/unit/server/scan_move_no_sidecar.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals } from './assert.ts'
import { type Reply, type RunningServer, startServer } from './server_core_harness.ts'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'
import type { WorldProject } from '../../../src/world/types.ts'

async function upload(server: RunningServer, name: string, metadata?: string): Promise<Reply> {
  const glb = await pointCloudGlb([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1])
  const form = new FormData()
  form.append('file', new Blob([glb as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }), `${name}.glb`)
  if (metadata !== undefined) form.append('metadata', metadata)
  return await server.request('POST', '/upload-scan', { body: form })
}

const sidecarOf = (server: RunningServer, filename: string) => `${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`

test('older scans sent with only their file move into a Place like one sent with metadata', async () => {
  const server = await startServer()
  try {
    const names: string[] = []
    for (const [name, metadata] of [['older-a', undefined], ['older-b', undefined], ['with-meta', '{"label":"older with metadata"}']] as const) {
      const reply = await upload(server, name, metadata)
      assertEquals(reply.status, 200, reply.text)
      names.push(reply.json<{ filename: string }>().filename)
    }
    const [plain] = names
    assert(plain)
    await assertGone(sidecarOf(server, plain), 'a scan sent with only its file has no sidecar')

    const { projectId } = (await server.post('/projects', { name: 'Test office' })).json<{ projectId: string }>()
    const rows = (await server.get('/worlds/default')).json<WorldProject>().scans.filter((scan) => names.includes(scan.filename))
    assertEquals(rows.length, 3, 'all three are listed with no Place')
    for (const row of rows) {
      const moved = await server.request('PATCH', `/projects/${projectId}/scans/${row.scanId}`, { json: {} })
      assertEquals(moved.status, 200, `${row.filename}: ${moved.text}`)
    }
    for (const filename of names) {
      const sidecar = JSON.parse(await fs.readFile(sidecarOf(server, filename), 'utf8')) as Record<string, unknown>
      assertEquals(sidecar['projectId'], projectId, `${filename} is filed in the Place`)
      assertEquals(sidecar['owner'], undefined, `${filename} gets no owner from the move`)
    }
    const filed = (await server.get(`/worlds/project-${projectId}`)).json<WorldProject>().scans.map((scan) => scan.filename)
    for (const filename of names) assert(filed.includes(filename), `the Place lists ${filename}`)
  } finally {
    await server.stop()
  }
})

test('a move asked for a scan that is not stored is still not found and leaves no sidecar behind', async () => {
  const server = await startServer()
  try {
    const { projectId } = (await server.post('/projects', { name: 'Test office' })).json<{ projectId: string }>()
    const moved = await server.request('PATCH', `/projects/${projectId}/scans/scan-1800000000000_nothing`, { json: {} })
    assertEquals(moved.status, 404, moved.text)
    assertEquals((await fs.readdir(server.scansDir)).filter((name) => name.endsWith('.json')), [])
  } finally {
    await server.stop()
  }
})

async function assertGone(path: string, message: string): Promise<void> {
  const found = await fs.stat(path).then(() => true, () => false)
  assertEquals(found, false, message)
}
