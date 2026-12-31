/**
 * Where the Places registry is kept (server/places_file.ts). It used to default to ./projects.json, in the app folder,
 * which no volume holds: every recreated container came up with no Places. The server tests run the real server as the
 * image does, from its own folder with no data folder or Places file named, and keep across a recreation only what the
 * documented `docker run` mounts.
 */
import { assert, assertEquals } from './assert.ts'
import { startServer, type RunningServer } from './server_core_harness.ts'
import { defaultPlacesFile, resolvePlacesFile } from '../../../server/places_file.ts'
import { isNotFound, makeTempDir } from '../../../server/fs_util.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { noFileLinks } from '../../support/links.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

/** The folders of /app that the documented `docker run` commands put on a volume. */
async function savedFolders(): Promise<string[]> {
  const folders = new Set<string>()
  for (const file of ['Dockerfile', 'docs/operations/DEPLOY.md']) {
    const text = await fs.readFile(new URL(file, REPO_ROOT), 'utf8')
    for (const [, folder] of text.matchAll(/ -v [\w./-]+:\/app\/([\w./-]+)/g)) folders.add(folder!)
  }
  return [...folders]
}

/** The app folder of a new container: the image's, empty here, with the volumes of the old one. */
async function recreated(appDir: string): Promise<string> {
  const next = await makeTempDir({ prefix: 'places-container-' })
  for (const folder of await savedFolders()) {
    await fs.cp(`${appDir}/${folder}`, `${next}/${folder}`, { recursive: true }).catch((error) => {
      if (!isNotFound(error)) throw error
    })
  }
  return next
}

async function placeNames(server: RunningServer): Promise<string[]> {
  return (await server.get('/projects')).json<Array<{ name: string }>>().map((place) => place.name).sort()
}

const exists = (path: string) => fs.lstat(path).then(() => true, () => false)

/** Every file under `dir`, as paths relative to it, with forward slashes. */
async function filesIn(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true })
  return entries.filter((entry) => !entry.isDirectory()).map((entry) => `${entry.parentPath}/${entry.name}`.slice(dir.length + 1).replaceAll('\\', '/')).sort()
}

const registry = (...names: string[]) =>
  JSON.stringify(names.map((name, index) => ({ projectId: `proj-${index}`, name, createdAt: 1, updatedAt: 1, floors: [] })))

test('Places survive a container that is recreated', async () => {
  assert((await savedFolders()).includes('worlds'), 'the documented docker run keeps the worlds folder')
  const first = await makeTempDir({ prefix: 'places-container-' })
  let second: string | null = null
  let server: RunningServer | null = null
  try {
    server = await startServer({}, undefined, { appDir: first })
    const made = await server.post('/projects', { name: 'Lake House' })
    assertEquals(made.status, 201)
    const { projectId } = made.json<{ projectId: string }>()
    await server.stop()
    server = null

    second = await recreated(first)
    server = await startServer({}, undefined, { appDir: second })
    assertEquals(await placeNames(server), ['Lake House', 'Unassigned'])
    assertEquals((await server.get(`/projects/${projectId}`)).status, 200)
  } finally {
    await server?.stop()
    await fs.rm(first, { recursive: true, force: true })
    if (second) await fs.rm(second, { recursive: true, force: true })
  }
})

test('a Places file an earlier build left in the app folder is moved to a saved folder at boot', async () => {
  const first = await makeTempDir({ prefix: 'places-container-' })
  let second: string | null = null
  let server: RunningServer | null = null
  try {
    await fs.writeFile(`${first}/projects.json`, registry('Old Barn'))
    await fs.writeFile(`${first}/projects.json.bak`, registry('Older Barn'))
    await fs.writeFile(`${first}/projects.json.corrupt-123`, '[{')
    server = await startServer({}, undefined, { appDir: first })
    assertEquals(await placeNames(server), ['Old Barn', 'Unassigned'])
    assert(server.log().includes('moved ./projects.json to ./worlds/places/projects.json'), server.log())
    for (const name of ['projects.json', 'projects.json.bak', 'projects.json.corrupt-123']) {
      assert(!await exists(`${first}/${name}`), `${name} left the app folder`)
      assert(await exists(`${first}/worlds/places/${name}`), `${name} is with the registry`)
    }
    assertEquals((await server.post('/projects', { name: 'Lake House' })).status, 201)
    await server.stop()
    server = null

    second = await recreated(first)
    server = await startServer({}, undefined, { appDir: second })
    assertEquals(await placeNames(server), ['Lake House', 'Old Barn', 'Unassigned'])
  } finally {
    await server?.stop()
    await fs.rm(first, { recursive: true, force: true })
    if (second) await fs.rm(second, { recursive: true, force: true })
  }
})

/** An app folder with its worlds folder, for the resolver alone. */
async function withAppDir(run: (appDir: string, worldsDir: string) => Promise<void>): Promise<void> {
  const appDir = await makeTempDir({ prefix: 'places-file-' })
  try {
    await fs.mkdir(`${appDir}/worlds`)
    await run(appDir, `${appDir}/worlds`)
  } finally {
    await fs.rm(appDir, { recursive: true, force: true })
  }
}

test('a new install keeps its Places in a folder of the worlds folder, which is not read as a world', async () => {
  await withAppDir(async (appDir, worldsDir) => {
    const found = await resolvePlacesFile({ configured: undefined, worldsDir, appDir })
    assertEquals(found, { path: `${worldsDir}/places/projects.json`, ownFolder: true, note: null, warn: false })
    assertEquals(found.path, defaultPlacesFile(worldsDir))
    assert(!found.path.slice(worldsDir.length + 1).split('/')[0]!.endsWith('.json'))
  })
})

test('PROJECTS_FILE wins and nothing is moved; a blank one counts as unset', async () => {
  await withAppDir(async (appDir, worldsDir) => {
    await fs.writeFile(`${appDir}/projects.json`, registry('Old Barn'))
    const found = await resolvePlacesFile({ configured: `${appDir}/elsewhere.json`, worldsDir, appDir })
    assertEquals(found, { path: `${appDir}/elsewhere.json`, ownFolder: false, note: null, warn: false })
    assertEquals(await filesIn(appDir), ['projects.json'])
    assertEquals((await resolvePlacesFile({ configured: ' ', worldsDir, appDir })).path, defaultPlacesFile(worldsDir))
  })
})

test('once there is a registry in the new place, one left in the app folder is neither read nor moved over it', async () => {
  await withAppDir(async (appDir, worldsDir) => {
    await fs.mkdir(`${worldsDir}/places`)
    await fs.writeFile(`${worldsDir}/places/projects.json`, registry('Lake House'))
    await fs.writeFile(`${appDir}/projects.json`, registry('Old Barn'))
    const found = await resolvePlacesFile({ configured: undefined, worldsDir, appDir })
    assertEquals(found.path, defaultPlacesFile(worldsDir))
    assert(found.note?.includes('is not read'), found.note ?? 'no note')
    assertEquals(await fs.readFile(found.path, 'utf8'), registry('Lake House'))
    assertEquals(await filesIn(appDir), ['projects.json', 'worlds/places/projects.json'])
  })
})

test('a worlds folder elsewhere does not take the app folder registry with it', async () => {
  await withAppDir(async (appDir) => {
    const elsewhere = `${appDir}/scratch/worlds`
    assertEquals((await resolvePlacesFile({ configured: undefined, worldsDir: elsewhere, appDir })).path, defaultPlacesFile(elsewhere))
    await fs.writeFile(`${appDir}/projects.json`, registry('Old Barn'))
    const found = await resolvePlacesFile({ configured: undefined, worldsDir: elsewhere, appDir })
    assertEquals([found.path, found.ownFolder, found.warn], [`${appDir}/projects.json`, false, false])
    assert(found.note?.includes('a container does not keep'), found.note ?? 'no note')
    assertEquals(await filesIn(appDir), ['projects.json'])
  })
})

test('a registry that is a link stays where its owner put it', { skip: noFileLinks }, async () => {
  await withAppDir(async (appDir, worldsDir) => {
    await fs.writeFile(`${appDir}/kept-by-me.json`, registry('Old Barn'))
    await fs.symlink(`${appDir}/kept-by-me.json`, `${appDir}/projects.json`)
    const found = await resolvePlacesFile({ configured: undefined, worldsDir, appDir })
    assertEquals(found.path, `${appDir}/projects.json`)
    assert((await fs.lstat(`${appDir}/projects.json`)).isSymbolicLink())
    assert(!await exists(defaultPlacesFile(worldsDir)))
  })
})

test('a move that fails leaves the registry in use where it was, with a warning', async () => {
  await withAppDir(async (appDir, worldsDir) => {
    await fs.writeFile(`${worldsDir}/places`, 'a file where the folder would go')
    await fs.writeFile(`${appDir}/projects.json`, registry('Old Barn'))
    await fs.writeFile(`${appDir}/projects.json.bak`, registry('Older Barn'))
    const found = await resolvePlacesFile({ configured: undefined, worldsDir, appDir })
    assertEquals([found.path, found.ownFolder, found.warn], [`${appDir}/projects.json`, false, true])
    assertEquals(await fs.readFile(found.path, 'utf8'), registry('Old Barn'))
    assertEquals(await filesIn(appDir), ['projects.json', 'projects.json.bak', 'worlds/places'])
  })
})
