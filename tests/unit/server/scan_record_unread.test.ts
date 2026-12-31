/**
 * A scan whose .json cannot be read while its Place is read (refreshWorldScans in server/main.ts): a program holds it, a
 * backup is half copied back, or it is not there yet. The server took such a scan for one filed under no Place, and
 * deleted the notes, the placement set by hand, the edits and the finished jobs about it. The real server, with the
 * Place's world and the scan's files on disk.
 */
import { assert, assertEquals } from './assert.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { readWorld, startServer, writeScan } from './georef_server_support.ts'
import { PLACE, WORLD, at } from './thing_route_fixtures.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const RECORD = { projectId: 'proj-1', scanName: 'Kitchen', pointCount: 1200, method: 'none' }
const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 2, 1]

/** What a world holds about its scans, without what a read may work out again. */
const kept = (world: WorldProject) => ({
  scans: world.scans.map((scan) => ({ filename: scan.filename, projectId: scan.projectId, name: scan.name, localToWorld: scan.localToWorld })),
  patches: world.editPatches.map((patch) => patch.patchId),
  comments: (world.comments ?? []).map((comment) => comment.commentId),
  jobs: world.jobs.map((job) => job.jobId),
})

test('a scan whose .json cannot be read this moment stays in its Place with its notes, its placement, its edits and its jobs', async () => {
  const server = await startServer({}, { seed: [PLACE], scans: (dir) => writeScan(dir, 'kitchen', RECORD, at(0)) })
  const json = `${server.scansDir}/kitchen.json`
  try {
    const { shareSlug, worldId, scans: [scan] } = await readWorld(server, WORLD)
    const scanId = scan!.scanId
    // What a person and a job made of the scan, as the routes store it.
    const file = await server.worldFile(shareSlug)
    file.scans[0]!.localToWorld = MOVED
    file.editPatches.push(
      { patchId: 'moved', worldId, scanId, targetId: 'kitchen.glb', scope: 'scan', transform: { matrix: MOVED }, createdAt: '2026-11-02T10:00:00.000Z' },
      { patchId: 'named', worldId, scanId, targetId: 'obj-1', scope: 'object', label: 'Chair', createdAt: '2026-11-02T10:01:00.000Z' },
    )
    file.comments = [{ commentId: 'note', worldId, scanId, body: 'Loose tile by the door', createdAt: '2026-11-02T10:02:00.000Z' }] as unknown as WorldProject['comments']
    file.jobs.unshift({ jobId: 'plan', worldId, scanId, type: 'floor-plan', status: 'completed', createdAt: '2026-11-02T10:03:00.000Z', updatedAt: '2026-11-02T10:03:00.000Z' } as unknown as WorldProject['jobs'][number])
    await fs.writeFile(`${server.worldsDir}/${shareSlug}.json`, JSON.stringify(file))
    await readWorld(server, WORLD)
    const before = kept(await server.worldFile(shareSlug))
    assertEquals([before.scans.length, before.patches, before.comments, before.jobs], [1, ['moved', 'named'], ['note'], ['plan']])
    assertEquals(before.scans[0]!.localToWorld, MOVED)

    for (const [what, spoil] of [
      ['cut short', () => fs.writeFile(json, '{"projectId":"pro')],
      ['empty', () => fs.writeFile(json, '')],
      // A folder in its place: a read of it fails on every system, as a read of a locked file does.
      ['refused', async () => { await fs.rm(json); await fs.mkdir(json) }],
      ['not there', () => fs.rm(json)],
    ] as Array<[string, () => Promise<unknown>]>) {
      await spoil()
      const answer = await readWorld(server, WORLD)
      assertEquals(kept(answer).scans, before.scans, `${what}: the Place still shows the scan where it was put`)
      if (what !== 'not there') {
        const unfiled = await readWorld(server)
        assertEquals(unfiled.scans.map((one) => one.filename), [], `${what}: and no other world takes it for a scan of no Place`)
      }
      await fs.rm(json, { recursive: true, force: true })
      await fs.writeFile(json, JSON.stringify(RECORD))
      await readWorld(server, WORLD)
      assertEquals(kept(await server.worldFile(shareSlug)), before, `${what}: read again, everything is there`)
    }

    // A record that can be read and names no Place is another matter: that scan has left.
    const { projectId: _gone, ...unfiled } = RECORD
    await fs.writeFile(json, JSON.stringify(unfiled))
    await readWorld(server, WORLD)
    assertEquals(kept(await server.worldFile(shareSlug)), { scans: [], patches: [], comments: [], jobs: [] })
  } finally {
    await server.stop()
  }
})

test('a Place with a scan whose .json cannot be read is not deleted or merged away over it, and can be merged once it is read', async () => {
  const server = await startServer({}, { seed: [PLACE, { ...PLACE, projectId: 'proj-2', name: 'Shed' }], scans: (dir) => writeScan(dir, 'kitchen', RECORD, at(0)) })
  const json = `${server.scansDir}/kitchen.json`
  try {
    await readWorld(server, WORLD)
    for (const [what, spoil] of [
      ['cut short', () => fs.writeFile(json, '{"projectId":"pro')],
      ['refused', async () => { await fs.rm(json); await fs.mkdir(json) }],
      ['not there', () => fs.rm(json)],
    ] as Array<[string, () => Promise<unknown>]>) {
      await spoil()
      const deleted = await server.send('DELETE', '/projects/proj-1')
      assertEquals([deleted.status, (deleted.json as { scanCount?: number }).scanCount], [409, 1], `${what}: ${deleted.text}`)
      const merged = await server.send('POST', '/projects/proj-2/merge', { sourceProjectId: 'proj-1' })
      assertEquals(merged.status, 503, `${what}: ${merged.text}`)
      assertEquals((await readWorld(server, WORLD)).scans.map((one) => one.filename), ['kitchen.glb'], `${what}: the Place still shows the scan`)
      await fs.rm(json, { recursive: true, force: true })
      await fs.writeFile(json, JSON.stringify(RECORD))
    }
    const merged = await server.send('POST', '/projects/proj-2/merge', { sourceProjectId: 'proj-1' })
    assertEquals(merged.status, 200, merged.text)
    assertEquals((await readWorld(server, '/projects/proj-2/world')).scans.map((one) => one.filename), ['kitchen.glb'])

    // Damaged for good, the scan itself can be deleted where nobody signs in, and then its Place.
    await fs.writeFile(json, '{"projectId":"pro')
    assertEquals((await server.send('DELETE', '/projects/proj-2')).status, 409)
    const gone = await server.send('DELETE', '/scans/kitchen.glb')
    assertEquals(gone.status, 200, gone.text)
    assertEquals((await server.send('DELETE', '/projects/proj-2')).status, 200)
  } finally {
    await server.stop()
  }
})

test('a merge asked for again is not called done while a scan of the merged Place cannot be read, and is once it can', async () => {
  const server = await startServer({}, { seed: [PLACE, { ...PLACE, projectId: 'proj-2', name: 'Shed' }], scans: (dir) => writeScan(dir, 'kitchen', RECORD, at(0)) })
  const json = `${server.scansDir}/kitchen.json`
  const merge = () => server.send('POST', '/projects/proj-2/merge', { sourceProjectId: 'proj-1' })
  try {
    await readWorld(server, WORLD)
    // The Place is out of the registry and its world still holds the scan, as when a merge was stopped in between.
    await fs.writeFile(server.registryFile, JSON.stringify((await server.registry()).filter((place) => place.projectId !== 'proj-1')))
    for (const [what, spoil] of [
      ['cut short', () => fs.writeFile(json, '{"projectId":"pro')],
      ['refused', async () => { await fs.rm(json); await fs.mkdir(json) }],
    ] as Array<[string, () => Promise<unknown>]>) {
      await spoil()
      const waiting = await merge()
      assertEquals([waiting.status, waiting.json], [500, { error: 'The Places were merged, but not every scan could be checked and moved. Ask for the merge again to finish.' }], what)
      await fs.rm(json, { recursive: true })
      await fs.writeFile(json, JSON.stringify(RECORD))
    }
    const merged = await merge()
    assertEquals([merged.status, (merged.json as { alreadyMerged?: boolean }).alreadyMerged], [200, true], merged.text)
    assertEquals((await readWorld(server, '/projects/proj-2/world')).scans.map((one) => one.filename), ['kitchen.glb'])
  } finally {
    await server.stop()
  }
})
