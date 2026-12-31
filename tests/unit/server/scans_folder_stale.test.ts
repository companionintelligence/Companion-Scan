/**
 * A deletion is not answered as done from a scans folder that holds no scan and never has while a world still lists one
 * (main.ts, whyScansFolderLooksStale): the same `empty-listing` rule a world refresh keeps its rows by
 * (server/world/world_prune.ts). A folder that has held a scan keeps a mark of it (markScansFolderHeld), so a deletion
 * that stopped after the files of its last scans is finished when asked again.
 *
 * The case it is for: a container started on another, empty volume (a mistyped volume name) beside the right worlds and
 * Places. Its scans folder is there at start, so openScansDir takes it as one that can tell. Before this a deletion of a
 * scan the Place lists answered 200 and took the row out of the Place. Back on the right volume the scan came back. The app
 * that asked for the deletion had forgotten it by then.
 *
 * Each server is the real one on a free port (server_core_harness.ts), here with its scans, worlds and Places in folders
 * the test keeps over restarts.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { type Reply, type RunningServer, startServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { glbOfLength } from './glb_header_bytes.ts'

/** The names the default Place lists. */
const inWorld = async (server: RunningServer): Promise<string[]> =>
  (await server.get('/worlds/default')).json<{ scans: Array<{ filename: string }> }>().scans.map((scan) => scan.filename).sort()

/** 503 with the error a client takes as a failure for now, never a 200 or a 404 it takes as done. */
function assertKept(reply: Reply, context: string): void {
  assertEquals(reply.status, 503, `${context}: ${reply.text}`)
  const { error } = reply.json<{ error?: unknown }>()
  assert(typeof error === 'string' && error.startsWith('The server cannot read'), `${context}: ${reply.text}`)
}

/**
 * A scan sent through the upload route, as the apps send one, once the optimize job every upload starts has stopped. Over
 * 512 bytes, so a world lists it (main.ts, shouldIncludeInWorld).
 */
async function uploaded(server: RunningServer, name: string): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([glbOfLength(600)], { type: 'model/gltf-binary' }), name)
  const reply = await server.request('POST', '/upload-scan', { body: form })
  assertEquals(reply.status, 200, reply.text)
  const { filename, job } = reply.json<{ filename: string; job: string }>()
  const deadline = Date.now() + 30_000
  for (;;) {
    const { status } = (await server.get(`/jobs/${job}`)).json<{ status: string }>()
    if (status === 'done' || status === 'error') return filename
    assert(Date.now() < deadline, `the upload's job is still ${status}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/** The two scans `real` holds. */
type Stored = { kitchen: string; living: string; both: string[] }

/**
 * Runs `run` with a way to start the server on one of two scans folders, `real` and `empty`, both there before any start,
 * beside the same worlds and Places. `real` holds two uploaded scans, which the default Place lists.
 */
async function onTwoVolumes(
  run: (start: (scans: 'real' | 'empty') => Promise<RunningServer>, stored: Stored, dir: string) => Promise<void>,
): Promise<void> {
  const dir = await makeTempDir({ prefix: 'scans-folder-stale-' })
  let server: RunningServer | null = null
  const start = async (scans: 'real' | 'empty'): Promise<RunningServer> => {
    await server?.stop()
    server = await startServer({
      SCANS_DIR: `${dir}/${scans}`,
      WORLDS_DIR: `${dir}/worlds`,
      SUMMARIES_DIR: `${dir}/summaries`,
      PROJECTS_FILE: `${dir}/projects.json`,
    })
    return server
  }
  try {
    for (const name of ['real', 'empty', 'worlds', 'summaries']) await fs.mkdir(`${dir}/${name}`)
    const first = await start('real')
    const kitchen = await uploaded(first, 'kitchen.glb')
    const living = await uploaded(first, 'living-room.glb')
    const both = [kitchen, living].sort()
    assertEquals(await inWorld(first), both)
    await run(start, { kitchen, living, both }, dir)
  } finally {
    await (server as RunningServer | null)?.stop()
    await fs.rm(dir, { recursive: true })
  }
}

test('a server started on an empty scans folder beside the worlds: deleting a scan a world lists is 503 and the row stays', async () => {
  await onTwoVolumes(async (start, { kitchen, living, both }) => {
    const server = await start('empty')
    assertEquals(await inWorld(server), both, 'a world refresh keeps the rows (empty-listing)')

    const why = 'the scans folder holds no scan while a world still lists'
    assertKept(await server.request('DELETE', `/scans/${kitchen}`), 'the scan may be on the volume that is away')
    assertStringIncludes(server.log(), `[scan delete] ${kitchen} is answered 503, not as deleted: ${why} it`)
    assertKept(await server.request('DELETE', '/scans?confirm=delete-all'), 'delete-all, the scans may be on that volume')
    assertStringIncludes(server.log(), `[scans clear] answered 503 and deleted nothing: ${why} one`)
    assertEquals(await inWorld(server), both, 'nothing left the Place')

    // Back on the right volume the deletion goes ahead and the other scan stays.
    const back = await start('real')
    assertEquals(await inWorld(back), both)
    const deleted = await back.request('DELETE', `/scans/${kitchen}`)
    assertEquals(deleted.status, 200, deleted.text)
    assertEquals(await inWorld(back), [living])
  })
})

test('a scan a world does not list, on that empty folder: 404, as before', async () => {
  await onTwoVolumes(async (start) => {
    const server = await start('empty')
    const reply = await server.request('DELETE', '/scans/never-stored.glb')
    assertEquals(reply.status, 404, reply.text)
  })
})

test('once the folder holds a scan, a row whose files are gone is deleted, as before', async () => {
  await onTwoVolumes(async (start, { kitchen }) => {
    const server = await start('empty')
    await uploaded(server, 'hall.glb')
    const reply = await server.request('DELETE', `/scans/${kitchen}`)
    assertEquals(reply.status, 200, reply.text)
    assertEquals((await inWorld(server)).includes(kitchen), false)
  })
})

test('a deletion that stopped after the files of the folder\'s last scans is finished when asked again, after a restart too', async () => {
  await onTwoVolumes(async (start, { kitchen, living, both }, dir) => {
    // What such a try leaves (server/scan_deletion.ts takes the files before the worlds): no file of either scan, both rows.
    for (const name of await fs.readdir(`${dir}/real`)) {
      if (name.endsWith('.glb') || name.endsWith('.json')) await fs.rm(`${dir}/real/${name}`)
    }
    const server = await start('real')
    assertEquals(await inWorld(server), both, 'a world refresh keeps the rows (empty-listing)')
    const one = await server.request('DELETE', `/scans/${kitchen}`)
    assertEquals(one.status, 200, one.text)
    assertEquals(await inWorld(server), [living])
    const all = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(all.status, 200, all.text)
    assertEquals(await inWorld(server), [])
  })
})

test('a new install, its scans folder there and empty and no scan in any world: deletions answer as before', async () => {
  const server = await startServer()
  try {
    const one = await server.request('DELETE', '/scans/never-stored.glb')
    assertEquals(one.status, 404, one.text)
    const all = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(all.status, 200, all.text)
  } finally {
    await server.stop()
  }
})
