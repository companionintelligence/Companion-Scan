/**
 * The token index the keyframe check finds its worlds with (server/world/world_token_index.ts). Before it, every
 * `GET /sessions/:id/keyframes/:file?token=<anything>` read and parsed every world file before its 401; a token no world
 * holds now costs a stat of each file and no read. A file is read again only once it changed.
 */
import { assertEquals } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { makeTempDir } from '../../../server/fs_util.ts'
import { createWorldTokenIndex } from '../../../server/world/world_token_index.ts'

/** A world file holding one member per token. */
function worldWith(slug: string, tokens: string[]): string {
  return JSON.stringify({
    worldId: `world-${slug}`,
    shareSlug: slug,
    scans: [],
    members: tokens.map((token, i) => ({ memberId: `m-${i}`, role: 'viewer', token, createdAt: '2026-12-01T00:00:00.000Z' })),
  })
}

async function counted(worldsDir: string) {
  const reads: string[] = []
  const index = createWorldTokenIndex({
    worldsDir,
    read: async (path) => {
      reads.push(path.slice(worldsDir.length + 1))
      return await fs.readFile(path, 'utf8')
    },
  })
  return { index, reads }
}

test('a token no world holds is answered without reading a world file, once each file has been read', async () => {
  const dir = await makeTempDir({ prefix: 'world-token-index-' })
  try {
    await fs.writeFile(`${dir}/a.json`, worldWith('a', ['viewer-a']))
    await fs.writeFile(`${dir}/b.json`, worldWith('b', ['viewer-b']))
    const { index, reads } = await counted(dir)
    assertEquals(await index.worldsHolding(['not-a-token']), [], 'the first request learns each file')
    assertEquals(reads.sort(), ['a.json', 'b.json'])
    reads.length = 0
    for (let i = 0; i < 50; i++) assertEquals(await index.worldsHolding([`made-up-${i}`]), [])
    assertEquals(reads, [], 'fifty made-up tokens read no world file')
    assertEquals(await index.worldsHolding([]), [], 'no token, no world')
    assertEquals(reads, [])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a token a world holds gives that world alone, read as its file is now', async () => {
  const dir = await makeTempDir({ prefix: 'world-token-index-' })
  try {
    await fs.writeFile(`${dir}/a.json`, worldWith('a', ['viewer-a']))
    await fs.writeFile(`${dir}/b.json`, worldWith('b', ['viewer-b']))
    const { index, reads } = await counted(dir)
    await index.worldsHolding(['warm-up'])
    reads.length = 0
    const found = await index.worldsHolding(['not-a-token', 'viewer-b'])
    assertEquals(found.map((world) => world.shareSlug), ['b'])
    assertEquals(reads, ['b.json'], 'only the world that holds the token is read')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a file that changed is read again: a new key is found, a world whose file went is forgotten', async () => {
  const dir = await makeTempDir({ prefix: 'world-token-index-' })
  try {
    await fs.writeFile(`${dir}/a.json`, worldWith('a', ['viewer-a']))
    const { index, reads } = await counted(dir)
    assertEquals(await index.worldsHolding(['viewer-new']), [])
    // An agent key made since: the file is replaced by a rename, as writeWorldUnlocked does.
    await fs.writeFile(`${dir}/a.json.tmp`, worldWith('a', ['viewer-a', 'viewer-new']))
    await fs.rename(`${dir}/a.json.tmp`, `${dir}/a.json`)
    reads.length = 0
    assertEquals((await index.worldsHolding(['viewer-new'])).map((world) => world.shareSlug), ['a'], 'the new key opens its world')
    assertEquals(reads, ['a.json'], 'read once, to learn its tokens and to give the caller')
    // And written in place, as a person editing the file by hand would.
    await fs.writeFile(`${dir}/a.json`, worldWith('a', ['viewer-a']))
    assertEquals(await index.worldsHolding(['viewer-new']), [], 'a key taken out of the file opens nothing')
    await fs.rm(`${dir}/a.json`)
    reads.length = 0
    assertEquals(await index.worldsHolding(['viewer-a']), [], 'a deleted world opens nothing')
    assertEquals(reads, [])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a broken world file and a missing folder are no world and do not stop the others', async () => {
  const dir = await makeTempDir({ prefix: 'world-token-index-' })
  try {
    await fs.writeFile(`${dir}/broken.json`, '{ not json')
    await fs.writeFile(`${dir}/no-members.json`, JSON.stringify({ shareSlug: 'x', scans: [] }))
    await fs.writeFile(`${dir}/a.json`, worldWith('a', ['viewer-a']))
    const { index } = await counted(dir)
    assertEquals((await index.worldsHolding(['viewer-a'])).map((world) => world.shareSlug), ['a'])
    assertEquals(await (await counted(`${dir}/missing`)).index.worldsHolding(['viewer-a']), [])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

// A read that fails (too many open files, an I/O error) says nothing of what the file holds. Kept as "no tokens", it
// would refuse the world's links until the file next changed, which for a Place nobody edits is until a restart.
test('a world file that could not be read is read again by the next request, not kept as holding no token', async () => {
  const dir = await makeTempDir({ prefix: 'world-token-index-' })
  try {
    await fs.writeFile(`${dir}/a.json`, worldWith('a', ['viewer-a']))
    let failures = 1
    const index = createWorldTokenIndex({
      worldsDir: dir,
      read: async (path) => {
        if (failures > 0) {
          failures -= 1
          throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
        }
        return await fs.readFile(path, 'utf8')
      },
    })
    assertEquals(await index.worldsHolding(['viewer-a']), [], 'the request whose read failed finds nothing')
    assertEquals((await index.worldsHolding(['viewer-a'])).map((world) => world.shareSlug), ['a'], 'the next one reads it')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

// The gate in front of one world's routes asks about the world a request names (server/main.ts worldRouteGate): every
// request with a link asks, so a world that has not changed is not read again.
test('holds: one world file, read once until it changes, and no file holds nothing', async () => {
  const dir = await makeTempDir({ prefix: 'world-token-index-' })
  try {
    await fs.writeFile(`${dir}/a.json`, worldWith('a', ['viewer-a']))
    await fs.writeFile(`${dir}/b.json`, worldWith('b', ['viewer-b']))
    const { index, reads } = await counted(dir)
    assertEquals(await index.holds('a', ['viewer-a']), true, 'a token of the world')
    assertEquals(await index.holds('a', ['made-up', 'viewer-a']), true, 'one of the tokens is enough')
    assertEquals(await index.holds('a', ['viewer-b']), false, 'another world\'s token')
    assertEquals(await index.holds('a', []), false, 'no token')
    assertEquals(await index.holds('nowhere', ['viewer-a']), false, 'a world with no file')
    assertEquals(reads, ['a.json'], 'only the named world is read, and once')
    for (let i = 0; i < 20; i++) await index.holds('a', [`made-up-${i}`])
    assertEquals(reads, ['a.json'], 'made-up tokens read it no more')
    await fs.writeFile(`${dir}/a.json.tmp`, worldWith('a', ['viewer-a', 'viewer-new']))
    await fs.rename(`${dir}/a.json.tmp`, `${dir}/a.json`)
    assertEquals(await index.holds('a', ['viewer-new']), true, 'a member added since is found')
    assertEquals(reads, ['a.json', 'a.json'], 'read again once it changed')
    await fs.writeFile(`${dir}/broken.json`, '{ not json')
    assertEquals(await index.holds('broken', ['viewer-a']), false, 'a file that is no world holds nothing')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
