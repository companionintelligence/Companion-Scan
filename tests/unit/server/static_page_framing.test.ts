/**
 * Every page the static handler serves (main.ts, the production and Hub install) answers a frame of this server's own
 * pages only: `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`
 * (server/wp-a-static.ts staticFrameHeaders).
 *
 * The Home page (index.html) and the editor (viewer.html, behind /editor) used to answer with a content type and a cache
 * rule only. Another app under the same Hub domain is same-site, so it could show either in a hidden frame with the
 * owner's session riding along and steer the owner's clicks onto Share, Copy link or Delete scan.
 *
 * The real server/main.ts runs over a stand-in bundle: one small file for each page of the repo, under the name the build
 * gives it.
 *
 *   node --test tests/unit/server/static_page_framing.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { SIGN_IN_ON, startServer, type Reply, type RunningServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'

const FRAME_ANCESTORS = "frame-ancestors 'self'"
const X_FRAME_OPTIONS = 'SAMEORIGIN'

/** The pages a build serves: the repo's own (vite.config.ts's inputs) and public/'s, which Vite copies as they are. */
async function repoPages(): Promise<string[]> {
  const root = fileURLToPath(REPO_ROOT)
  const own = (await fs.readdir(root)).filter((name) => name.endsWith('.html'))
  const copied = (await fs.readdir(`${root}/public`)).filter((name) => name.endsWith('.html'))
  return [...new Set([...own, ...copied])].sort()
}

/** A stand-in bundle: each page, a script and a picture, as `npm run build` leaves them in dist/. */
async function standInBundle(pages: readonly string[]): Promise<string> {
  const dir = await makeTempDir({ prefix: 'static-framing-' })
  for (const page of pages) await fs.writeFile(`${dir}/${page}`, `<!doctype html><title>${page}</title>\n`)
  await fs.mkdir(`${dir}/assets`)
  await fs.writeFile(`${dir}/assets/index-3f9a1c.js`, 'export {}\n')
  await fs.writeFile(`${dir}/brand-mark.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
  return dir
}

function assertFramedBySelfOnly(reply: Reply, path: string): void {
  assertEquals(reply.status, 200, path)
  assertStringIncludes(reply.headers.get('content-type') ?? '', 'text/html', path)
  assertEquals(reply.headers.get('content-security-policy'), FRAME_ANCESTORS, `${path}: Content-Security-Policy`)
  assertEquals(reply.headers.get('x-frame-options'), X_FRAME_OPTIONS, `${path}: X-Frame-Options`)
}

let pages: string[] = []
let bundle = ''
before(async () => {
  pages = await repoPages()
  // Among them: the two pages the steered clicks act on and the pairing page with its own stricter policy.
  for (const page of ['index.html', 'viewer.html', 'pair.html']) assert(pages.includes(page), `the repo has ${page}`)
  bundle = await standInBundle(pages)
})
after(async () => {
  if (bundle) await fs.rm(bundle, { recursive: true, force: true })
})

describe('static page framing, sign-in off (the Hub default)', () => {
  let server: RunningServer
  before(async () => {
    server = await startServer({ STATIC_DIR: bundle })
  })
  after(async () => {
    await server?.stop()
  })

  test('the Home page and the editor, at every address they are opened by, answer a frame of this server only', async () => {
    for (const path of ['/', '/index.html', '/editor', '/editor/', '/editor?world=default', '/editor/?world=default&token=t', '/viewer.html']) {
      assertFramedBySelfOnly(await server.get(path), path)
    }
  })

  test('so does every other page of the build', async () => {
    for (const page of pages) assertFramedBySelfOnly(await server.get(`/${page}`), `/${page}`)
  })

  test('a HEAD of the editor carries the same headers', async () => {
    const reply = await server.request('HEAD', '/editor')
    assertEquals(reply.status, 200)
    assertEquals(reply.headers.get('content-security-policy'), FRAME_ANCESTORS)
    assertEquals(reply.headers.get('x-frame-options'), X_FRAME_OPTIONS)
  })

  test('a script or a picture of the bundle is not a page and carries neither', async () => {
    for (const path of ['/assets/index-3f9a1c.js', '/brand-mark.svg']) {
      const reply = await server.get(path)
      assertEquals(reply.status, 200, path)
      assertEquals(reply.headers.get('content-security-policy'), null, path)
      assertEquals(reply.headers.get('x-frame-options'), null, path)
    }
  })
})

describe('static page framing, sign-in on', () => {
  let server: RunningServer
  before(async () => {
    server = await startServer({ ...SIGN_IN_ON, STATIC_DIR: bundle })
  })
  after(async () => {
    await server?.stop()
  })

  test('the Home page and the editor answer a frame of this server only', async () => {
    for (const path of ['/', '/editor?world=default']) assertFramedBySelfOnly(await server.get(path), path)
  })

  test("the pairing page keeps the code sign-in's own policy, which refuses every frame", async () => {
    const reply = await server.get('/pair.html')
    assertEquals(reply.status, 200)
    const policy = reply.headers.get('content-security-policy') ?? ''
    assertStringIncludes(policy, "frame-ancestors 'none'")
    assert(!policy.includes(FRAME_ANCESTORS), `not loosened to 'self': ${policy}`)
  })
})
