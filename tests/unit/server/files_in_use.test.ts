/**
 * A file the server replaces while something reads it. Windows refuses a rename over a file that is open (EPERM), so there a
 * save failed because a request, a backup or a virus scanner was reading that file at that moment. A save now waits for the
 * reader (replaceFile in server/fs_util.ts), and a move that still could not file a scan says so, where it answered
 * "Scan not found", or a plain ok when it had filed another scan of the same walk. The same for a merge is in
 * data_lifecycle_route.test.ts. On another system an open file can be replaced, so the first two tests pass there either way.
 */
import { assert, assertEquals } from './assert.ts'
import type { Project } from '../../../src/world/types.ts'
import { makeTempDir, writeWhole } from '../../../server/fs_util.ts'
import { writeKeptFile } from '../../../server/kept_file.ts'
import { saveRegistry } from '../../../server/wp-a-projects.ts'
import { readWorld, startServer, writeScan } from './georef_server_support.ts'
import { ownerToken, PLACE, WORLD, at } from './thing_route_fixtures.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** Runs `save` while `path` is open for reading, and lets go of it after `ms`. */
async function whileRead<T>(path: string, ms: number, save: () => Promise<T>): Promise<T> {
  const reader = await fs.open(path, 'r')
  const closed = new Promise((resolve) => setTimeout(resolve, ms)).then(() => reader.close())
  try {
    return await save()
  } finally {
    await closed
  }
}

test('a file that is read while it is saved is saved once the reader is done', async () => {
  const dir = await makeTempDir({ prefix: 'in-use-' })
  try {
    const place = (name: string) => [{ projectId: 'proj-1', name }] as unknown as Project[]
    for (const [name, save] of [
      ['whole.json', (path: string, text: string) => writeWhole(path, text)],
      ['kept.json', (path: string, text: string) => writeKeptFile(path, text)],
      ['projects.json', (path: string, text: string) => saveRegistry(path, place(text))],
    ] as Array<[string, (path: string, text: string) => Promise<unknown>]>) {
      const path = `${dir}/${name}`
      await save(path, 'before')
      await whileRead(path, 100, () => save(path, 'after'))
      assert((await fs.readFile(path, 'utf8')).includes('after'), `${name} holds what was saved`)
    }
    assertEquals((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp')), [], 'and no temporary file is left')
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

const SHED = { ...PLACE, projectId: 'proj-2', name: 'Shed', spatialFrame: undefined, spatialFrameRevision: undefined }
const record = (scanName: string) => ({ projectId: 'proj-1', scanName, sessionId: 'walk-1', pointCount: 1200, method: 'none' })

test('an edit made while something reads the Place is saved', async () => {
  const server = await startServer({}, { seed: [PLACE], scans: (dir) => writeScan(dir, 'kitchen', record('Kitchen'), at(0)) })
  try {
    const world = await readWorld(server, WORLD)
    const owner = await ownerToken(server, world)
    const saved = await whileRead(`${server.worldsDir}/${world.shareSlug}.json`, 150, () =>
      server.send('POST', `/worlds/${world.shareSlug}/patches`, { scope: 'world', targetId: 'note', notes: 'Loose tile' }, owner))
    assertEquals(saved.status, 200, `${saved.text}\n${server.log()}`)
    assertEquals((await server.worldFile(world.shareSlug)).editPatches.map((patch) => patch.notes), ['Loose tile'])
  } finally {
    await server.stop()
  }
})

test('a move of a scan whose .json cannot be read now says so, and is done when it is asked for again', async () => {
  const server = await startServer({}, { seed: [PLACE, SHED], scans: (dir) => writeScan(dir, 'kitchen', record('Kitchen'), at(0)) })
  const json = `${server.scansDir}/kitchen.json`
  try {
    const { scans: [scan] } = await readWorld(server, WORLD)
    // A folder in its place: a read of it fails on every system, as a read of a locked file does.
    await fs.rm(json)
    await fs.mkdir(json)
    const failed = await server.send('PATCH', `/projects/proj-2/scans/${scan!.scanId}`, {})
    assertEquals([failed.status, failed.json], [500, { error: 'Could not move the scan. Try again.' }])

    await fs.rmdir(json)
    await fs.writeFile(json, JSON.stringify(record('Kitchen')))
    const moved = await server.send('PATCH', `/projects/proj-2/scans/${scan!.scanId}`, {})
    assertEquals(moved.status, 200, moved.text)
    assertEquals((JSON.parse(await fs.readFile(json, 'utf8')) as Record<string, unknown>)['projectId'], 'proj-2')
    assertEquals((await readWorld(server, '/projects/proj-2/world')).scans.map((one) => one.filename), ['kitchen.glb'])
  } finally {
    await server.stop()
  }
})

test('a move that could file only one of the two scans of a walk says so, and files the other when it is asked for again', {
  skip: process.platform === 'win32' ? false : 'only Windows refuses to replace a file that is open',
}, async () => {
  const server = await startServer({}, {
    seed: [PLACE, SHED],
    scans: async (dir) => {
      await writeScan(dir, 'kitchen', record('Kitchen'), at(0))
      await writeScan(dir, 'hall', record('Hall'), at(1))
    },
  })
  const placeOf = async (name: string) => (JSON.parse(await fs.readFile(`${server.scansDir}/${name}.json`, 'utf8')) as Record<string, unknown>)['projectId']
  try {
    // Held for longer than a save waits.
    const reader = await fs.open(`${server.scansDir}/kitchen.json`, 'r')
    try {
      const failed = await server.send('PATCH', '/projects/proj-2/scans/walk-1', {})
      assertEquals([failed.status, failed.json], [500, { error: 'Could not move every scan of this walk. Try again.' }])
    } finally {
      await reader.close()
    }
    assertEquals([await placeOf('kitchen'), await placeOf('hall')], ['proj-1', 'proj-2'])

    const moved = await server.send('PATCH', '/projects/proj-2/scans/walk-1', {})
    assertEquals(moved.status, 200, moved.text)
    assertEquals([await placeOf('kitchen'), await placeOf('hall')], ['proj-2', 'proj-2'])
    assertEquals((await fs.readdir(server.scansDir)).filter((name) => name.endsWith('.tmp')), [], 'and no temporary file is left')
  } finally {
    await server.stop()
  }
})
