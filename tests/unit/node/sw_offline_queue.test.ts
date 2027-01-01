/**
 * The service worker's offline queue policy (public/sw.js): which writes are
 * queued, how many are kept and for how long, which replay failures keep a body,
 * which writes are kept longest, what a dropped write is called, and what the
 * installed app can show without a network (from a cache that keeps no
 * credential).
 *
 * The rules are read straight from the script. The queue itself is driven too, in the
 * second half of the file, against a small in-memory stand-in for the worker's
 * IndexedDB (only the calls sw.js makes), so `queueRequest`, `pruneQueue` and the
 * flush run as written. tests/mock-offline-queue.spec.ts covers the real browser.
 *
 * Run: npm run test:sw-queue
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import type { AddressInfo } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { isProxyRefusal, NO_QUEUE_HEADER, QUEUED_OFFLINE_HEADER } from '../../../src/shared/offline-queue.ts'
import { EditBases } from '../../../src/viewer/edit-bases.ts'
import { conflictCopy, readRefusalReply } from '../../../src/viewer/edit-conflict.ts'
import { PendingSaves } from '../../../src/viewer/editor.ts'
import { createSaveRetry } from '../../../src/viewer/save-retry.ts'
import { conflictingFields, newerConflicts, stampPatchRevision } from '../../../src/world/patch-revision.ts'
import type { EditPatch } from '../../../src/world/types.ts'
import { redactTokens, TOKEN_PARAMETERS } from '../../../server/wp-a-log.ts'
import { rewriteEditorPath } from '../../../server/wp-a-static.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Runs public/sw.js as a classic script in a sandbox with a stub service worker
 * scope. Its top level only registers event listeners and sets constants, so no
 * event fires here, and the rules are read straight from the context.
 */
function loadServiceWorker(): vm.Context {
  const context = vm.createContext({
    self: { addEventListener() {} },
    Request,
    Response,
    URL,
    Headers,
  })
  vm.runInContext(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), context, { filename: 'public/sw.js' })
  return context
}

const sw = loadServiceWorker()
const read = <T>(expression: string) => vm.runInContext(expression, sw) as T
const isQueueableWrite = read<(request: Request, url: URL) => boolean>('isQueueableWrite')

function queued(method: string, path: string) {
  const url = new URL(`https://scan.test${path}`)
  return isQueueableWrite(new Request(url, { method }), url)
}

test('the queue keeps at most 24 writes, for a day, and replays each one at most five times', () => {
  assert.equal(read<number>('MAX_QUEUE_ITEMS'), 24)
  assert.equal(read<number>('MAX_QUEUE_AGE_MS'), 24 * 60 * 60 * 1000)
  assert.equal(read<number>('MAX_FLUSH_ATTEMPTS'), 5)
})

test('a replay that fails with 401, 403, 408 or 429 keeps the body; other statuses under 500 drop it', () => {
  assert.deepEqual([...read<number[]>('RETRIABLE_FLUSH_STATUSES')], [401, 403, 408, 429])
})

test('writes to the scan routes are queued, and reads and inference never are', () => {
  assert.equal(queued('POST', '/upload-scan'), true)
  assert.equal(queued('PUT', '/worlds/default/pins'), true)
  assert.equal(queued('PATCH', '/projects/p1'), true)
  assert.equal(queued('POST', '/sessions/s1/finalize'), true)
  assert.equal(queued('GET', '/upload-scan'), false, 'a read has nothing to replay')
  assert.equal(queued('POST', '/infer'), false, 'the caller is waiting for the answer')
  assert.equal(queued('POST', '/worlds/flat/ask'), false, 'never replay private questions about a saved Place')
  assert.equal(queued('POST', '/capture/ask'), false, 'never replay a live observation')
  assert.equal(queued('POST', '/worlds/flat/ask/other'), true, 'only the question endpoint opts out')
})

test('camera frames are never queued, nor the request that opens a session for them', () => {
  // The queue sends from a worker, which can run after the app has been closed. The page keeps frames itself, for its
  // own run (src/capture/held-frames.ts). Whatever the request says of itself.
  assert.equal(queued('POST', '/sessions/s1/keyframes'), false)
  assert.equal(queued('POST', '/sessions'), false)
})

test('the queue matches whole path segments, so a longer route is not swept in', () => {
  assert.equal(queued('POST', '/upload-scanner'), false)
  assert.equal(queued('POST', '/worldsX/pins'), false)
})

test('every icon in the manifest is precached, so the installed app shows it offline', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'public/manifest.json'), 'utf8')) as { icons: Array<{ src: string }> }
  const shell = [...read<string[]>('APP_SHELL')]
  for (const icon of manifest.icons) assert.ok(shell.includes(icon.src), `${icon.src} is not in APP_SHELL`)
  assert.ok(shell.includes('/apple-touch-icon.png'), 'iOS fetches the apple touch icon when the app is added to the home screen')
})

/** The same-origin stylesheets a page links, as the paths a browser asks for them by. */
const linkedStylesheets = (html: string): string[] =>
  [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)]
    .map((tag) => /\bhref="([^"]+)"/.exec(tag[0])?.[1] ?? '')
    .filter((href) => href.startsWith('/') && !href.startsWith('//'))

test('every stylesheet a precached page links is precached with it, so a page cached on a first visit is not drawn bare offline', () => {
  const shell = [...read<string[]>('APP_SHELL')]
  const pages = shell.filter((path) => path === '/' || path.endsWith('.html'))
  assert.ok(pages.length >= 4, 'the pages are in the shell')
  let linked = 0
  for (const path of pages) {
    const file = path === '/' ? 'index.html' : path.slice(1)
    // Vite serves public/ at the root, so a page may be kept in either.
    const source = [file, `public/${file}`].map((candidate) => join(ROOT, candidate)).find((candidate) => existsSync(candidate))
    assert.ok(source, `${path} is a page of the repo`)
    for (const href of linkedStylesheets(readFileSync(source, 'utf8'))) {
      linked += 1
      assert.ok(shell.includes(href), `${path} links ${href}, which is not in APP_SHELL`)
    }
  }
  assert.ok(linked >= 4, 'the pages do link the one stylesheet')
})

test('the app\'s typeface is precached with the stylesheet, so offline text is still set in it', () => {
  const shell = [...read<string[]>('APP_SHELL')]
  const css = readFileSync(join(ROOT, 'public/styles/app.css'), 'utf8')
  // url() in a stylesheet is resolved against the stylesheet's own address, /styles/app.css.
  const fonts = [...css.matchAll(/@font-face\s*\{[^}]*\burl\(['"]?([^'")]+)['"]?\)/g)]
    .map((match) => new URL(match[1], 'https://scan.example/styles/app.css').pathname)
  // JetBrains Mono sets one thing, an assistant's setup on Ask an AI, which asks the server for a key first: never offline.
  const online = '/fonts/jetbrains-mono-latin-var.woff2'
  assert.deepEqual(fonts, ['/fonts/manrope-latin-var.woff2', online])
  for (const font of fonts) {
    assert.equal(shell.includes(font), font !== online, font)
    assert.ok(existsSync(join(ROOT, 'public', font)), `${font} is a file in public/`)
  }
})

/**
 * The worker's fetch handler, answering one request at a time from a Cache Storage stand-in and a network the test controls.
 * `keep` puts a copy in the cache as an earlier load would have left it. The stand-in keeps an entry under the whole address
 * it was put under (fragment included) and matches without the fragment, as Chrome's Cache Storage does.
 */
function loadFetchHandler(origin = 'https://scan.test') {
  const cached = new Map<string, Response>()
  const keyOf = (request: Request | string) => new URL(typeof request === 'string' ? request : request.url, origin).href
  const sameEntry = (a: string, b: string) => a.split('#')[0] === b.split('#')[0]
  const entryFor = (request: Request | string) => [...cached.keys()].find((key) => sameEntry(key, keyOf(request)))
  let network: (request: Request) => Promise<Response> = async () => {
    throw new TypeError('Failed to fetch')
  }
  let claimed = false
  let writesFail = false
  const unreadable = new Set<string>()
  const listeners = new Map<string, (event: unknown) => void>()
  const cache = {
    match: async (request: Request | string) => {
      const key = entryFor(request)
      if (key !== undefined && unreadable.has(key)) throw new DOMException('Unexpected internal error.', 'UnknownError')
      return key === undefined ? undefined : cached.get(key)!.clone()
    },
    put: async (request: Request | string, response: Response) => {
      if (writesFail) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      const key = entryFor(request)
      if (key !== undefined) cached.delete(key)
      cached.set(keyOf(request), response)
    },
    keys: async () => [...cached.keys()].map((key) => new Request(key)),
    delete: async (request: Request | string) => {
      const key = entryFor(request)
      return key !== undefined && cached.delete(key)
    },
  }
  const context = vm.createContext({
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      location: { origin },
      clients: { claim: async () => { claimed = true } },
    },
    caches: {
      open: async () => cache,
      keys: async () => ['companion-scan-v3'],
      delete: async () => true,
    },
    fetch: (request: Request | string) => network(typeof request === 'string' ? new Request(request) : request),
    Request,
    Response,
    URL,
    Headers,
  })
  vm.runInContext(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), context, { filename: 'public/sw.js' })
  return {
    keep: (path: string, body: string, contentType?: string) => {
      cached.set(keyOf(path), new Response(body, contentType ? { headers: { 'Content-Type': contentType } } : {}))
    },
    /** Keeps `body` under `path` with these response headers, as install's precache keeps the server's answer. */
    keepAs: (path: string, body: string, headers: Record<string, string>) => {
      cached.set(keyOf(path), new Response(body, { headers }))
    },
    setNetwork: (fn: (request: Request) => Promise<Response>) => {
      network = fn
    },
    /** What the page is given for a GET of `path`, as text. `navigate` makes it a page load, as opening an address is. */
    answer: async (path: string, options: { navigate?: boolean } = {}): Promise<string | null> => {
      const request = new Request(keyOf(path))
      // The constructor refuses mode 'navigate', which only a browser makes: an own property stands in for it.
      if (options.navigate) Object.defineProperty(request, 'mode', { value: 'navigate' })
      let answered: Promise<Response> | undefined
      listeners.get('fetch')!({ request, respondWith: (response: Promise<Response>) => { answered = response } })
      return answered ? await (await answered).text() : null
    },
    /** The addresses the cache holds entries under, in order. */
    keys: () => [...cached.keys()].sort(),
    /** The response kept under `path`, as the cache would read it back. */
    kept: (path: string) => cached.get(keyOf(path)),
    /** Runs the worker's message handler to its end with `data`, as a page's postMessage does. */
    message: async (data: unknown) => {
      let done: Promise<unknown> = Promise.resolve()
      listeners.get('message')!({ data, waitUntil: (promise: Promise<unknown>) => { done = promise } })
      await done
    },
    /** Runs the worker's activate handler to its end, as a new worker taking over does. */
    activate: async () => {
      let done: Promise<unknown> = Promise.resolve()
      listeners.get('activate')!({ waitUntil: (promise: Promise<unknown>) => { done = promise } })
      await done
    },
    claimed: () => claimed,
    /** From now on every write to the cache is refused, as a full disk refuses it. */
    failWrites: () => {
      writesFail = true
    },
    /** From now on the cache refuses to read the entry kept under `path`, as a broken store does. */
    failReadsOf: (path: string) => {
      unreadable.add(keyOf(path))
    },
  }
}

test('the stylesheet is asked of the network first, so a release is not drawn with the last release\'s, and offline it is the last copy kept', async () => {
  const worker = loadFetchHandler()
  worker.keep('/styles/app.css', 'last release')
  worker.setNetwork(async () => new Response('this release'))
  assert.equal(await worker.answer('/styles/app.css'), 'this release')
  worker.setNetwork(async () => {
    throw new TypeError('Failed to fetch')
  })
  assert.equal(await worker.answer('/styles/app.css'), 'this release', 'the copy the last load kept is what an offline load is drawn with')
})

test('a versioned Pages stylesheet falls back to the precache before its first online load', async () => {
  const worker = loadFetchHandler()
  worker.keep('/styles/app.css', 'offline precache')
  const path = '/styles/app.css?v=0123456789ab'
  worker.setNetwork(async () => { throw new TypeError('Offline') })
  assert.equal(await worker.answer(path), 'offline precache')
  worker.setNetwork(async () => new Response('current version'))
  assert.equal(await worker.answer(path), 'current version')
  worker.setNetwork(async () => { throw new TypeError('Offline') })
  assert.equal(await worker.answer(path), 'current version')
})

test('a hashed file of the bundle is still answered from the cache first: its address is its version', async () => {
  const worker = loadFetchHandler()
  worker.keep('/assets/index-3f9a1c.js', 'kept')
  worker.setNetwork(async () => new Response('from the network'))
  assert.equal(await worker.answer('/assets/index-3f9a1c.js'), 'kept')
})

test('the bundle files a first visit fetched before the worker served it are kept: offline they are answered', async () => {
  const worker = loadFetchHandler()
  worker.keep('/assets/kept-1a2b.js', 'kept before')
  const asked: string[] = []
  worker.setNetwork(async (request) => {
    const url = new URL(request.url)
    asked.push(`${url.pathname}${url.search}`)
    if (url.pathname === '/assets/gone-9f9f.js') return new Response('missing', { status: 404 })
    if (url.pathname === '/assets/broken-0000.js') throw new TypeError('Failed to fetch')
    // As a Scan server answers a static file.
    return new Response(`file ${url.pathname}`, { headers: { 'Content-Type': 'text/javascript', Vary: 'Origin' } })
  })
  await worker.message({
    type: 'keepFiles',
    urls: [
      'https://scan.test/assets/main-B0nuhtr8.js',
      '/assets/main-BuEP3vwh.css',
      'https://scan.test/assets/kept-1a2b.js',
      'https://scan.test/assets/gone-9f9f.js',
      'https://scan.test/assets/broken-0000.js',
      'https://other.test/assets/theirs.js',
      'https://scan.test/styles/app.css',
      'https://scan.test/assets/main-B0nuhtr8.js?token=editor-1',
      'https://scan.test/projects',
      42,
      'http://[',
    ],
  })
  assert.deepEqual(asked.sort(), ['/assets/broken-0000.js', '/assets/gone-9f9f.js', '/assets/main-B0nuhtr8.js', '/assets/main-BuEP3vwh.css'],
    'only the bundle files of this origin with no credential that are not kept yet')
  assert.deepEqual(worker.keys(), [
    'https://scan.test/assets/kept-1a2b.js',
    'https://scan.test/assets/main-B0nuhtr8.js',
    'https://scan.test/assets/main-BuEP3vwh.css',
  ], 'a 404 or a failed fetch keeps nothing')
  // The page asks with an Origin header and this fetch did not: kept with `Vary: Origin`, the copy would never match.
  const kept = worker.kept('/assets/main-B0nuhtr8.js')!
  assert.equal(kept.headers.get('Vary'), null)
  assert.equal(kept.headers.get('Content-Type'), 'text/javascript')
  worker.setNetwork(async () => {
    throw new TypeError('Failed to fetch')
  })
  assert.equal(await worker.answer('/assets/main-B0nuhtr8.js'), 'file /assets/main-B0nuhtr8.js')
  // Anything but a list of addresses is ignored.
  await worker.message({ type: 'keepFiles', urls: 'https://scan.test/assets/x.js' })
  await worker.message({ type: 'keepFiles' })
  assert.equal(worker.keys().length, 3)
})

test('a bundle file install kept with the server\'s Vary: Origin is kept again without it, from the kept copy', async () => {
  const worker = loadFetchHandler()
  // As install's precache keeps the scanner's entry (BUILD_SCANNER_SHELL): the server's answer as it came.
  worker.keepAs('/assets/main-B0nuhtr8.js', 'entry', { 'Content-Type': 'text/javascript', Vary: 'Origin' })
  worker.keepAs('/assets/plain-4b4b.js', 'plain', { 'Content-Type': 'text/javascript' })
  const asked: string[] = []
  worker.setNetwork(async (request) => {
    asked.push(new URL(request.url).pathname)
    throw new TypeError('Failed to fetch')
  })
  await worker.message({ type: 'keepFiles', urls: ['https://scan.test/assets/main-B0nuhtr8.js', 'https://scan.test/assets/plain-4b4b.js'] })
  assert.deepEqual(asked, [], 'each copy is already in the cache: nothing is asked of the network')
  const kept = worker.kept('/assets/main-B0nuhtr8.js')!
  assert.equal(kept.headers.get('Vary'), null, 'the page asks with an Origin header: a copy that varies on it never matches')
  assert.equal(kept.headers.get('Content-Type'), 'text/javascript')
  assert.equal(await kept.clone().text(), 'entry')
  assert.equal(await worker.kept('/assets/plain-4b4b.js')!.clone().text(), 'plain')
  assert.equal(await worker.answer('/assets/main-B0nuhtr8.js'), 'entry')
})

test('a file named again while the worker is still fetching it is fetched once', async () => {
  const worker = loadFetchHandler()
  const asked: string[] = []
  worker.setNetwork(async (request) => {
    asked.push(new URL(request.url).pathname)
    await new Promise((resolve) => setImmediate(resolve))
    return new Response(`file ${request.url}`, { headers: { 'Content-Type': 'text/javascript' } })
  })
  await Promise.all([
    worker.message({ type: 'keepFiles', urls: ['https://scan.test/assets/main-B0nuhtr8.js'] }),
    worker.message({ type: 'keepFiles', urls: ['https://scan.test/assets/main-B0nuhtr8.js', 'https://scan.test/assets/late-7a7a.js'] }),
  ])
  assert.deepEqual(asked.sort(), ['/assets/late-7a7a.js', '/assets/main-B0nuhtr8.js'])
  assert.deepEqual(worker.keys(), ['https://scan.test/assets/late-7a7a.js', 'https://scan.test/assets/main-B0nuhtr8.js'])
})

test('a login page answered in place of a bundle file is not kept under its address', async () => {
  const worker = loadFetchHandler()
  worker.setNetwork(async (request) => {
    const url = new URL(request.url)
    if (url.pathname === '/assets/login-1a2b.js') return new Response('<!doctype html>Sign in', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    const response = new Response('Sign in', { headers: { 'Content-Type': 'text/javascript' } })
    if (url.pathname === '/assets/moved-3c4d.js') Object.defineProperty(response, 'redirected', { value: true })
    return response
  })
  await worker.message({
    type: 'keepFiles',
    urls: ['https://scan.test/assets/login-1a2b.js', 'https://scan.test/assets/moved-3c4d.js', 'https://scan.test/assets/main-5e6f.js'],
  })
  assert.deepEqual(worker.keys(), ['https://scan.test/assets/main-5e6f.js'], 'only the file answered as itself')
})

test('the message and the bundle folder are spelled the same in the worker and in src/shared/first-visit-files.ts', () => {
  const page = readFileSync(join(ROOT, 'src/shared/first-visit-files.ts'), 'utf8')
  const worker = readFileSync(join(ROOT, 'public/sw.js'), 'utf8')
  const message = /KEEP_FILES_MESSAGE = '([A-Za-z]+)'/.exec(page)?.[1]
  assert.ok(message)
  assert.match(worker, new RegExp(`event\\.data\\?\\.type === '${message}'`))
  const prefix = /BUNDLE_PATH_PREFIX = '([^']+)'/.exec(page)?.[1]
  assert.equal(prefix, '/assets/')
  assert.match(worker, /const BUNDLE_PATH_PREFIX = '\/assets\/'/)
})

// ── No credential in the cache ───────────────────────────────────────────────────────────────────
// The cache outlives a sign-out and a cleared history. Any page of the origin reads it with caches.keys().

/** An editor share link as GET /worlds/:slug/share cuts it (shareLinks in server/main.ts). */
const SHARE_LINK = '/editor?world=home&token=editor-0f6c1a2e-6d1b-4c55-9b0e-3f1d2a4c5b6e'
const HTML = 'text/html; charset=utf-8'
const page = (body: string) => async () => new Response(body, { headers: { 'Content-Type': HTML } })
const unreachable = async (): Promise<Response> => {
  throw new TypeError('Failed to fetch')
}

test('a page opened from a share link is kept under its address without the token, in a copy that keeps no address either', async (t) => {
  // A real server, so the network's response has the address it came from, as a browser's does: the cache keeps it.
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', HTML)
    res.end('editor page')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const worker = loadFetchHandler(origin)
  worker.setNetwork((request) => fetch(request.url))

  assert.equal(await worker.answer(SHARE_LINK, { navigate: true }), 'editor page')
  assert.deepEqual(worker.keys(), [`${origin}/editor?world=home`])
  assert.equal(worker.kept('/editor?world=home')?.url, '', 'the kept copy names no address, so its URL holds no token')

  // The sign-in QR page carries its one-time invite in the fragment.
  await worker.answer('/pair.html#c3f1e2d4a5b6', { navigate: true })
  assert.deepEqual(worker.keys(), [`${origin}/editor?world=home`, `${origin}/pair.html`])
})

test('offline, a share link opens the page an earlier load kept whatever token it carries, as does the address without one', async () => {
  const worker = loadFetchHandler()
  worker.keep('/index.html', 'scanner home', HTML)
  worker.keep('/viewer.html', 'editor shell', HTML)
  worker.setNetwork(page('editor page'))
  assert.equal(await worker.answer(SHARE_LINK, { navigate: true }), 'editor page')
  worker.setNetwork(unreachable)
  assert.equal(await worker.answer(SHARE_LINK, { navigate: true }), 'editor page', 'the same link')
  assert.equal(await worker.answer('/editor?world=home&token=editor-8d2e4b1c', { navigate: true }), 'editor page', 'another token')
  assert.equal(await worker.answer('/editor?world=home', { navigate: true }), 'editor page', 'no token')
  assert.equal(await worker.answer('/editor?world=garden&token=editor-8d2e4b1c', { navigate: true }), 'editor shell',
    'another world is another page, never loaded: the editor\'s precached copy, as the server answers /editor with it')
})

test('offline, local room proposal navigation stays in its own shell without a Place or scanner fallback', async () => {
  const worker = loadFetchHandler()
  worker.keep('/index.html', 'scanner home', HTML)
  worker.keep('/room-proposal.html', 'proposal picker', HTML)
  worker.setNetwork(unreachable)
  for (const path of ['/room-proposal', '/room-proposal.html?reload']) {
    assert.equal(await worker.answer(path, { navigate: true }), 'proposal picker')
  }
})

test('offline, the editor\'s address opens the editor\'s precached page, as the server answers it, and no other page does', async () => {
  const worker = loadFetchHandler()
  worker.keep('/index.html', 'scanner home', HTML)
  worker.keep('/viewer.html', 'editor shell', HTML)
  worker.keep('/webxr.html', 'webxr shell', HTML)
  worker.setNetwork(unreachable)
  const opened: Record<string, string | null> = {}
  for (const path of ['/editor?world=default', '/editor/?world=default&check=1', '/editor', '/viewer.html?world=default', '/webxr.html',
    '/editorial', '/editor/room', '/x/editor', '/?world=default']) {
    opened[path] = await worker.answer(path, { navigate: true })
  }
  assert.deepEqual(opened, {
    '/editor?world=default': 'editor shell',
    '/editor/?world=default&check=1': 'editor shell',
    '/editor': 'editor shell',
    '/viewer.html?world=default': 'editor shell',
    '/webxr.html': 'webxr shell',
    '/editorial': 'scanner home',
    '/editor/room': 'scanner home',
    '/x/editor': 'scanner home',
    '/?world=default': 'scanner home',
  })
  // The same addresses the server sends to viewer.html: the worker's rule is the server's.
  for (const path of Object.keys(opened).filter((path) => !/\.html/.test(path))) {
    const query = path.indexOf('?')
    const pathname = query === -1 ? path : path.slice(0, query)
    assert.equal(rewriteEditorPath(pathname) !== null, opened[path] === 'editor shell', path)
  }
})

test('a page whose query carries no credential is kept under its address exactly as written', async () => {
  const worker = loadFetchHandler()
  worker.setNetwork(page('viewer page'))
  await worker.answer('/viewer.html?world=a%20b&flag', { navigate: true })
  assert.deepEqual(worker.keys(), ['https://scan.test/viewer.html?world=a%20b&flag'])
})

test('a new worker takes out every entry an earlier one kept under a credential or a fragment and keeps the pages under the clean address', async () => {
  const worker = loadFetchHandler()
  // What a worker from before kept: whole addresses.
  worker.keep(SHARE_LINK, 'editor page', HTML)
  worker.keep('/scanner.html?world=home&token=scanner-5a7c', 'scanner page', HTML)
  worker.keep('/viewer.html?world=home&TOKEN=viewer-2b9d', 'viewer page, token', HTML)
  worker.keep('/viewer.html?world=home', 'viewer page', HTML)
  worker.keep('/api/portal-registration/callback?state=8c1d&device_id=sh-4f2a', 'paired', HTML)
  worker.keep('/pair.html#c3f1e2d4a5b6', 'sign-in QR page', HTML)
  worker.keep('/scans/room.jpg?token=viewer-2b9d', 'a photo', 'image/jpeg')
  worker.keep('/scanner.html', 'scanner shell', HTML)
  worker.keep('/assets/index-3f9a1c.js', 'bundle', 'text/javascript')

  await worker.activate()

  assert.deepEqual(worker.keys(), [
    'https://scan.test/assets/index-3f9a1c.js',
    'https://scan.test/editor?world=home',
    'https://scan.test/pair.html',
    'https://scan.test/scanner.html',
    'https://scan.test/scanner.html?world=home',
    'https://scan.test/viewer.html?world=home',
  ], 'no key names a credential or a fragment; a file that is not a page, and a page under a server path, is only deleted')
  assert.equal(worker.claimed(), true, 'and the worker still takes over the open pages')
  assert.equal(worker.kept('/editor?world=home')?.url, '')
  // The pages still open offline, from the copies moved; a copy already under the clean address is the one kept.
  assert.equal(await worker.answer('/editor?world=home&token=editor-8d2e4b1c', { navigate: true }), 'editor page')
  assert.equal(await worker.answer('/viewer.html?world=home&token=viewer-2b9d', { navigate: true }), 'viewer page')
  assert.equal(await worker.answer('/pair.html', { navigate: true }), 'sign-in QR page')
  assert.equal(await worker.answer('/scanner.html', { navigate: true }), 'scanner shell')
})

test('a new worker whose cache refuses writes still takes every token out and takes over the open pages', async () => {
  const worker = loadFetchHandler()
  worker.keep(SHARE_LINK, 'editor page', HTML)
  worker.keep('/scanner.html?world=home&token=scanner-5a7c', 'scanner page', HTML)
  worker.failWrites()
  await worker.activate()
  assert.equal(worker.claimed(), true)
  assert.deepEqual(worker.keys(), [], 'each entry is deleted before its page is put back: a refused write loses the copy, never the token')
})

test('an unreadable page loses its credential-bearing cache key and later pages still migrate', async () => {
  const worker = loadFetchHandler()
  worker.keep(SHARE_LINK, 'editor page', HTML)
  worker.keep('/scanner.html?world=home&token=scanner-5a7c', 'scanner page', HTML)
  worker.failReadsOf(SHARE_LINK)
  await worker.activate()
  assert.equal(worker.claimed(), true)
  assert.deepEqual(worker.keys(), ['https://scan.test/scanner.html?world=home'])
  assert.equal(await worker.answer('/scanner.html?world=home', { navigate: true }), 'scanner page')
})

test('CI-Portal\'s return after pairing is left to the server and never kept: each one answers for its own state', async () => {
  const worker = loadFetchHandler()
  worker.setNetwork(page('Paired'))
  assert.equal(await worker.answer('/api/portal-registration/callback?state=8c1d&device_id=sh-4f2a', { navigate: true }), null)
  assert.deepEqual(worker.keys(), [])
})

test('a file asked for with a credential in its address is left to the network and never kept', async () => {
  const worker = loadFetchHandler()
  worker.setNetwork(async () => new Response('a photo'))
  assert.equal(await worker.answer('/media/room.jpg?token=viewer-2b9d'), null, 'the worker does not answer it')
  assert.equal(await worker.answer('/media/room.jpg?Session=s-1'), null, 'whatever the case of the name')
  await worker.answer('/media/room.jpg?size=small')
  assert.deepEqual(worker.keys(), ['https://scan.test/media/room.jpg?size=small'])
})

test('the worker\'s credential parameters are the ones the server blanks in logged text (redactTokens)', () => {
  const carriesCredential = read<(url: URL) => boolean>('carriesCredential')
  const names = [...read<string[]>('CREDENTIAL_PARAMETERS')]
  assert.ok(names.includes('token'), 'a share token above all')
  assert.deepEqual([...names].sort(), [...TOKEN_PARAMETERS].sort(), 'a name added on one side is added on the other')
  const others = ['world', 'project', 'room', 'scene', 'name', 'device_id', 'user_code', 'tokens', 'mytoken', 'key']
  for (const name of [...names, ...names.map((n) => n.toUpperCase()), ...others]) {
    const text = `https://scan.test/editor?${name}=v`
    assert.equal(carriesCredential(new URL(text)), redactTokens(text) !== text, name)
  }
})

// ── The queue, driven ────────────────────────────────────────────────────────────────────────────

type Row = Record<string, unknown> & { id: string }
type Notice = Record<string, unknown> & { type: string; message?: string }

interface Queue {
  /** The worker's own scope, for calling its functions. */
  call<T>(expression: string): T
  /** What the queue database holds now, oldest key first. */
  rows(): Row[]
  /** Everything the worker told the page, in order. */
  notices: Notice[]
  /** What `indexedDB.open` was asked for. */
  opens: Array<{ name: string; version: number | undefined }>
  /** The worker's clock, which the test moves. */
  setNow(ms: number): void
  /** What a fetch from the worker does: answer, or fail as an offline one does. */
  setFetch(fn: (url: string, init?: RequestInit) => Promise<Response>): void
  /** The writes the worker made to the network, in order. */
  sent: Array<{ url: string; method: string }>
  seed(row: Row): void
  /** Takes a row out as the page does when the person answers Delete. */
  remove(id: string): void
  /** Delivers a message to the worker as a page's postMessage does. Resolves when the worker has finished with it. */
  message(data: unknown, port?: { postMessage(message: unknown): void }): Promise<void>
}

const OFFLINE = async (): Promise<Response> => {
  throw new TypeError('Failed to fetch')
}

/**
 * The worker with a queue it can really write to. The fake keeps the semantics sw.js leans on: a request
 * reports on a later task, keys come back in ascending order, and a write completes its transaction.
 */
function loadQueue(opts: { abortControllerInScope?: boolean; rewritesFail?: boolean } = {}): Queue {
  const stores = new Map<string, Map<string, Row>>()
  const notices: Notice[] = []
  const sent: Array<{ url: string; method: string }> = []
  const opens: Array<{ name: string; version: number | undefined }> = []
  let now = Date.UTC(2026, 10, 16, 9, 0, 0)
  let fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = OFFLINE

  const later = (fn: () => void) => setTimeout(fn, 0)
  const request = <T>(result: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void } = {}
    later(() => {
      req.result = result()
      req.onsuccess?.()
    })
    return req
  }

  function storeApi(rows: Map<string, Row>, tx: { oncomplete?: () => void }) {
    const finish = () => later(() => tx.oncomplete?.())
    return {
      put: (row: Row) => {
        rows.set(row.id, structuredClone(row))
        finish()
      },
      delete: (key: string) => {
        rows.delete(key)
        finish()
      },
      getAll: () => request(() => [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((row) => structuredClone(row))),
      getAllKeys: () => request(() => [...rows.keys()].sort()),
      get: (key: string) => request(() => (rows.has(key) ? structuredClone(rows.get(key)) : undefined)),
    }
  }

  const indexedDB = {
    open(name: string, version?: number) {
      opens.push({ name, version })
      const open: { result?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = {}
      const db = {
        objectStoreNames: { contains: (store: string) => stores.has(store) },
        createObjectStore: (store: string) => {
          stores.set(store, new Map())
        },
        transaction: (store: string, mode?: string) => {
          const tx: { oncomplete?: () => void; onerror?: () => void; objectStore?: (name: string) => unknown } = {}
          tx.objectStore = () => {
            const api = storeApi(stores.get(store)!, tx)
            // Reading in order to rewrite, as a hold does, is refused; a plain write still works.
            if (opts.rewritesFail && mode === 'readwrite') api.get = () => { throw new Error('QuotaExceededError') }
            return api
          }
          return tx
        },
        close: () => {},
      }
      open.result = db
      later(() => {
        open.onupgradeneeded?.()
        open.onsuccess?.()
      })
      return open
    },
  }

  const clients = {
    matchAll: async () => [{ postMessage: (message: Notice) => notices.push(message) }],
  }
  const listeners = new Map<string, (event: unknown) => void>()
  const context = vm.createContext({
    self: { addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener), clients, registration: {} },
    indexedDB,
    fetch: (url: string | Request, init?: RequestInit) => {
      const target = typeof url === 'string' ? url : url.url
      sent.push({ url: target, method: init?.method ?? (typeof url === 'string' ? 'GET' : url.method) })
      return fetchImpl(target, init)
    },
    Request,
    Response,
    URL,
    Headers,
    ...(opts.abortControllerInScope === false ? {} : { AbortController }),
  })
  vm.runInContext(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), context, { filename: 'public/sw.js' })
  // The worker reads the clock as Date.now(); the test moves it so ids carry the order the writes were made in.
  context['__now'] = () => now
  vm.runInContext('Date.now = __now', context)
  // Make the queue's one store exist, as the first open's upgrade does.
  stores.set('requests', new Map())

  return {
    call: <T>(expression: string) => vm.runInContext(expression, context) as T,
    rows: () => [...(stores.get('requests') ?? new Map<string, Row>()).values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
    notices,
    opens,
    setNow: (ms) => {
      now = ms
    },
    setFetch: (fn) => {
      fetchImpl = fn
    },
    sent,
    seed: (row) => {
      stores.get('requests')!.set(row.id, row)
    },
    remove: (id) => {
      stores.get('requests')!.delete(id)
    },
    message: async (data, port) => {
      const waiting: Array<Promise<unknown>> = []
      listeners.get('message')!({ data, ports: port ? [port] : [], waitUntil: (work: Promise<unknown>) => waiting.push(work) })
      await Promise.all(waiting)
    },
  }
}

const SCAN = (n: number) => new Request(`https://scan.test/upload-scan`, { method: 'POST', body: `scan-${n}` })
const PLACE = (path = '/projects/proj-1/spatial-frame', method = 'PUT') =>
  new Request(`https://scan.test${path}`, { method, body: JSON.stringify({ frame: {}, expectedRevision: 0 }) })

/** Queues `request` as a page's write would be: a fetch that fails, then the worker's own queue. */
async function offlineWrite(queue: Queue, request: Request, atMs: number): Promise<Response> {
  queue.setNow(atMs)
  const networkOrQueue = queue.call<(request: Request) => Promise<Response>>('networkOrQueue')
  return await networkOrQueue(request)
}

const T0 = Date.UTC(2026, 10, 16, 9, 0, 0)
const kindsOf = (rows: Row[]) => rows.map((row) => row.id.split('-')[1])
const lastDrop = (queue: Queue) => queue.notices.filter((notice) => notice.type === 'offline-dropped').at(-1)

test('a queued write is answered 202 with the queued header, as every caller expects', async () => {
  const queue = loadQueue()
  const reply = await offlineWrite(queue, PLACE(), T0)
  assert.equal(reply.status, 202)
  assert.equal(reply.headers.get(QUEUED_OFFLINE_HEADER), '1')
  assert.equal(queue.rows().length, 1)
})

test('each queued write carries what it is in its id, and ids made before that are still read', () => {
  const queue = loadQueue()
  const kindOfPath = queue.call<(path: string) => string>('queueKindOfPath')
  const kindOfId = queue.call<(id: string) => string>('queueKindOfId')
  assert.equal(kindOfPath('/projects'), 'place')
  assert.equal(kindOfPath('/projects/proj-1'), 'place')
  assert.equal(kindOfPath('/projects/proj-1/spatial-frame'), 'place')
  assert.equal(kindOfPath('/projects/proj-1/reference-photos'), 'place')
  assert.equal(kindOfPath('/upload-scan'), 'scan')
  assert.equal(kindOfPath('/upload-summary'), 'summary')
  assert.equal(kindOfPath('/sessions/s1/keyframes'), 'session')
  assert.equal(kindOfPath('/worlds/default/pins'), 'world')
  assert.equal(kindOfPath('/process-scan'), 'process')
  assert.equal(kindOfPath('/projectsX'), 'other', 'whole path segments, as the queue matches them')

  assert.equal(kindOfId('1700000000000-place-abc123'), 'place')
  assert.equal(kindOfId('1700000000000-scan-abc123'), 'scan')
  assert.equal(kindOfId('1700000000000-abc123'), 'other', 'an id from before kinds were recorded')
  assert.equal(kindOfId('1700000000000-constructor-abc'), 'other', 'a middle part that is not a kind')
  assert.equal(kindOfId('1700000000000-place-abc-def'), 'other', 'an id that is not three parts')
  assert.equal(kindOfId(''), 'other')
})

test('a /projects write survives thirty queued scan writes, and it is the scans that are dropped, oldest first', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, PLACE(), T0)
  for (let n = 0; n < 30; n++) await offlineWrite(queue, SCAN(n), T0 + (n + 1) * 1000)
  const queuedIds = queue.notices.filter((notice) => notice.type === 'offline-queued').map((notice) => notice['queueId'])

  const rows = queue.rows()
  assert.equal(rows.length, 24, 'the cap holds')
  assert.equal(kindsOf(rows).filter((kind) => kind === 'place').length, 1, 'the Place write is still queued')
  assert.equal(kindsOf(rows).filter((kind) => kind === 'scan').length, 23)
  // The write that is kept is the Place's, and the scans kept are the 23 newest: 7 of the 30 were dropped, oldest first.
  const kept = rows.filter((row) => row.id.includes('-scan-')).map((row) => new TextDecoder().decode(row.body as ArrayBuffer))
  assert.deepEqual(kept, Array.from({ length: 23 }, (_, i) => `scan-${i + 7}`))

  const drops = queue.notices.filter((notice) => notice.type === 'offline-dropped')
  assert.equal(drops.length, 7, 'every eviction is announced')
  for (const drop of drops) assert.equal(drop.message, 'Dropped 1 scan upload — the offline queue is full.')
  // Each names what it let go of, by the id its 202 gave: the page that wrote it can say so, and keep a note's words.
  assert.deepEqual(drops.flatMap((drop) => drop['ids']), queuedIds.slice(1, 8))
})

test('a Place change is dropped only when nothing else is left to drop, oldest first, and the notice says what it was', async () => {
  const queue = loadQueue()
  for (let n = 0; n < 24; n++) await offlineWrite(queue, PLACE(`/projects/proj-${n}/spatial-frame`), T0 + n * 1000)
  assert.equal(queue.rows().length, 24)
  assert.equal(queue.notices.filter((notice) => notice.type === 'offline-dropped').length, 0)

  await offlineWrite(queue, PLACE('/projects/proj-new/spatial-frame'), T0 + 24 * 1000)
  const rows = queue.rows()
  assert.equal(rows.length, 24)
  assert.equal(queue.rows().some((row) => row.url === 'https://scan.test/projects/proj-0/spatial-frame'), false, 'the oldest Place change went')
  assert.equal(queue.rows().some((row) => row.url === 'https://scan.test/projects/proj-new/spatial-frame'), true)
  const drop = queue.notices.filter((notice) => notice.type === 'offline-dropped')
  assert.equal(drop.length, 1)
  assert.equal(drop[0]!.message, 'Dropped 1 Place change — the offline queue is full.')
})

test('a scan is dropped before a Place change even when the Place change is newer', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  for (let n = 0; n < 23; n++) await offlineWrite(queue, PLACE(`/projects/proj-${n}`), T0 + (n + 1) * 1000)
  assert.equal(queue.rows().length, 24)

  await offlineWrite(queue, PLACE('/projects/proj-last'), T0 + 24 * 1000)
  assert.equal(kindsOf(queue.rows()).filter((kind) => kind === 'scan').length, 0, 'the scan went, though it was the oldest only by a second')
  assert.equal(kindsOf(queue.rows()).filter((kind) => kind === 'place').length, 24)
  assert.equal(lastDrop(queue)!.message, 'Dropped 1 scan upload — the offline queue is full.')
})

test('writes more than a day old are not dropped: the pages are asked about every kind, and told how many', async () => {
  const queue = loadQueue()
  const DAY = 24 * 60 * 60 * 1000
  // A scan, two Place changes, a summary, and one made before kinds were recorded, all three days old.
  queue.seed({ id: `${T0 - 3 * DAY}-scan-aaaa`, url: 'https://scan.test/upload-scan', method: 'POST' })
  queue.seed({ id: `${T0 - 3 * DAY + 1}-place-bbbb`, url: 'https://scan.test/projects/p1', method: 'PUT' })
  queue.seed({ id: `${T0 - 3 * DAY + 2}-place-cccc`, url: 'https://scan.test/projects/p2', method: 'PUT' })
  queue.seed({ id: `${T0 - 3 * DAY + 3}-summary-dddd`, url: 'https://scan.test/upload-summary', method: 'POST' })
  queue.seed({ id: `${T0 - 3 * DAY + 4}-eeee`, url: 'https://scan.test/upload-scan', method: 'POST' })
  await offlineWrite(queue, SCAN(0), T0)

  assert.equal(queue.rows().length, 6, 'nothing was deleted for its age: the five old ones and the write just made are all here')
  assert.equal(ofType(queue, 'offline-dropped').length, 0)
  const ask = ofType(queue, 'offline-overdue').at(-1)!
  assert.equal(ask['what'], '1 scan upload, 2 Place changes, 1 scan summary and 1 queued upload')
  assert.equal(ask['count'], 5)
  assert.deepEqual([...(ask['ids'] as string[])], queue.rows().map((row) => row.id).slice(0, 5), 'it names them, and not the write just made')
})

test('the question names each kind as one and as many: scan uploads, camera sessions, scan summaries, editor changes, processing requests, Place changes and queued uploads', async () => {
  const DAY = 24 * 60 * 60 * 1000
  const kinds: Array<[string, string, string, string]> = [
    ['scan', '/upload-scan', 'scan upload', 'scan uploads'],
    ['session', '/sessions/s1/finalize', 'camera session', 'camera sessions'],
    ['summary', '/upload-summary', 'scan summary', 'scan summaries'],
    ['world', '/worlds/w1/edit', 'editor change', 'editor changes'],
    ['process', '/process-scan', 'processing request', 'processing requests'],
    ['place', '/projects/p1', 'Place change', 'Place changes'],
  ]
  for (const [kind, path, one, many] of kinds) {
    for (const [count, name] of [[1, one], [2, many]] as const) {
      const queue = loadQueue()
      for (let n = 0; n < count; n++) queue.seed({ id: `${T0 - 3 * DAY + n}-${kind}-a${n}`, url: `https://scan.test${path}`, method: 'PUT' })
      await offlineWrite(queue, SCAN(0), T0)
      assert.equal(ofType(queue, 'offline-overdue').at(-1)!['what'], `${count} ${name}`, `${kind} x${count}`)
    }
  }
  // A write made before kinds were recorded is only a queued upload.
  for (const [count, name] of [[1, 'queued upload'], [3, 'queued uploads']] as const) {
    const queue = loadQueue()
    for (let n = 0; n < count; n++) queue.seed({ id: `${T0 - 3 * DAY + n}-old${n}`, url: 'https://scan.test/upload-scan', method: 'POST' })
    await offlineWrite(queue, SCAN(0), T0)
    assert.equal(ofType(queue, 'offline-overdue').at(-1)!['what'], `${count} ${name}`)
  }
})

test('a queue written by the worker before kinds were recorded is still pruned and still flushed', async () => {
  const queue = loadQueue()
  // 24 writes in the old id form, as an older worker left them.
  for (let n = 0; n < 24; n++) {
    queue.seed({ id: `${T0 + n}-q${n}x`, url: `https://scan.test/upload-scan?n=${n}`, method: 'POST', headers: [], body: new ArrayBuffer(1), createdAt: T0 + n, attempts: 0 })
  }
  await offlineWrite(queue, PLACE(), T0 + 5000)
  assert.equal(queue.rows().length, 24)
  assert.equal(queue.rows().some((row) => row.id === `${T0}-q0x`), false, 'the oldest old-form write is the one dropped')
  assert.equal(lastDrop(queue)!.message, 'Dropped 1 queued upload — the offline queue is full.')

  // And every one of them replays: the flush does not read the id's shape.
  queue.sent.length = 0
  queue.setFetch(async () => new Response('{}', { status: 200 }))
  await queue.call<() => Promise<void>>('runQueueFlush')()
  assert.equal(queue.rows().length, 0, 'all replayed and removed')
  assert.equal(queue.sent.length, 24)
  assert.equal(queue.notices.filter((notice) => notice.type === 'offline-flushed').length, 24)
})

test('a Place write queued offline replays to the server it was meant for, with the body it had', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, PLACE('/projects/proj-9/spatial-frame'), T0)
  const [row] = queue.rows()
  assert.equal(row!.method, 'PUT')
  assert.equal(row!.url, 'https://scan.test/projects/proj-9/spatial-frame')
  assert.equal(new TextDecoder().decode(row!.body as ArrayBuffer), JSON.stringify({ frame: {}, expectedRevision: 0 }))

  const sent: string[] = []
  queue.setFetch(async (url, init) => {
    sent.push(`${init?.method} ${url}`)
    return new Response('{}', { status: 200 })
  })
  await queue.call<() => Promise<void>>('runQueueFlush')()
  assert.deepEqual(sent, ['PUT https://scan.test/projects/proj-9/spatial-frame'])
  assert.equal(queue.rows().length, 0)
})

test('the queue database is opened at the version it always was, under the name it always had', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, PLACE(), T0)
  assert.ok(queue.opens.length > 0)
  for (const open of queue.opens) assert.deepEqual(open, { name: 'companion-scan-offline-queue', version: 1 }, 'a bump would lock an older worker out of its own queue')
  assert.equal(queue.call<string>('QUEUE_STORE'), 'requests')
})

// ── The opt-out ──────────────────────────────────────────────────────────────────────────────────

test('a write that asks not to be queued is not one the worker takes over', () => {
  const url = new URL('https://scan.test/projects')
  const asking = new Request(url, { method: 'POST', headers: { [NO_QUEUE_HEADER]: '1' } })
  assert.equal(isQueueableWrite(asking, url), false, 'it fails at once when offline, instead of being answered 202')
  const plain = new Request(url, { method: 'POST' })
  assert.equal(isQueueableWrite(plain, url), true, 'and one that does not ask is queued as before')
  const other = new Request(url, { method: 'POST', headers: { [NO_QUEUE_HEADER]: '0' } })
  assert.equal(isQueueableWrite(other, url), true, 'only the value 1 asks')
  // A Place's frame: the page keeps it in its own database until the server has it, and says so with the header. A
  // page from before that did not, and its write is queued as any Place write is.
  const frame = new URL('https://scan.test/projects/proj-1/spatial-frame')
  assert.equal(isQueueableWrite(new Request(frame, { method: 'PUT', headers: { [NO_QUEUE_HEADER]: '1' } }), frame), false, 'the page\'s frame write fails at once offline, and is retried from the page')
  assert.equal(isQueueableWrite(new Request(frame, { method: 'PUT' }), frame), true, 'a write that does not ask is still a queued Place write')
  // The photos that follow a saved frame are photographs of a home: the page keeps them itself, for the run of the app that took
  // them, and the worker does not queue them whatever the page asks (src/project/frame-sync.ts).
  for (const path of ['/projects/proj-1/reference-photos', '/projects/proj-1/frames/f1/reference-photos']) {
    const photo = new URL(`https://scan.test${path}`)
    assert.equal(isQueueableWrite(new Request(photo, { method: 'POST' }), photo), false, `${path}: not queued, with the header or without`)
  }
  const place = new URL('https://scan.test/projects/proj-1/reference-photos-note')
  assert.equal(isQueueableWrite(new Request(place, { method: 'POST' }), place), true, 'a longer route is not swept in')
})

test('the opt-out header is spelled the same in the worker and in src/shared/offline-queue.ts', () => {
  assert.equal(read<string>('NO_QUEUE_HEADER'), NO_QUEUE_HEADER)
  assert.match(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), new RegExp(`'${NO_QUEUE_HEADER}'`))
})

// ── Camera frames an earlier build queued ────────────────────────────────────────────────────────
// The queue takes none now (above), and a flush sends none that an earlier build left: it deletes them and says how
// many. Turning "Send camera frames" off (src/capture/keyframe-consent.ts) removes them at once. These tests queue them
// the way that build did, through networkOrQueue.

const FRAME = (n: number, session = 'sess-aaaa') =>
  new Request(`https://scan.test/sessions/${session}/keyframes`, { method: 'POST', body: `frame-${n}` })
const OPEN_SESSION = () => new Request('https://scan.test/sessions', { method: 'POST', body: '{}' })
const FINALIZE = (session = 'sess-aaaa') =>
  new Request(`https://scan.test/sessions/${session}/finalize`, { method: 'POST', body: '{"glbFilename":"a.glb"}' })

test('dropping queued keyframes removes the camera frames and the session opens that made room for them, and only those', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, FRAME(0), T0)
  await offlineWrite(queue, OPEN_SESSION(), T0 + 1000)
  await offlineWrite(queue, FRAME(1, 'sess-bbbb'), T0 + 2000)
  await offlineWrite(queue, FINALIZE(), T0 + 3000)
  await offlineWrite(queue, SCAN(0), T0 + 4000)
  await offlineWrite(queue, PLACE(), T0 + 5000)
  assert.equal(queue.rows().length, 6)

  const dropped = await queue.call<() => Promise<number>>('dropQueuedKeyframes')()
  assert.equal(dropped, 3, 'two frames and one session open')
  const left = queue.rows().map((row) => `${row.method} ${new URL(row.url as string).pathname}`)
  assert.deepEqual(left, ['POST /sessions/sess-aaaa/finalize', 'POST /upload-scan', 'PUT /projects/proj-1/spatial-frame'],
    'the finalize carries counts and a filename and no picture, and a scan or a Place is not a camera frame')
})

test('a frame queued by a worker from before kinds were recorded is dropped too, and an unrelated old row is kept', async () => {
  const queue = loadQueue()
  queue.seed({ id: `${T0}-abcd`, url: 'https://scan.test/sessions/sess-old/keyframes', method: 'POST' })
  queue.seed({ id: `${T0 + 1}-efgh`, url: 'https://scan.test/upload-summary', method: 'POST' })
  queue.seed({ id: `${T0 + 2}-ijkl`, url: 'https://scan.test/sessions/sess-old/keyframes', method: 'PUT' })
  assert.equal(await queue.call<() => Promise<number>>('dropQueuedKeyframes')(), 1, 'a PUT is not a camera frame')
  assert.deepEqual(queue.rows().map((row) => row.id), [`${T0 + 1}-efgh`, `${T0 + 2}-ijkl`])
})

test('dropping reads only the rows that can be session writes, so a queued scan body is never loaded', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  await offlineWrite(queue, PLACE(), T0 + 500)
  await offlineWrite(queue, FRAME(0), T0 + 1000)
  queue.call('globalThis.__read = []; { const original = idbGet; idbGet = (db, id) => { __read.push(id); return original(db, id) } }')
  await queue.call<() => Promise<number>>('dropQueuedKeyframes')()
  // Compared by value: the array was made inside the worker's own realm.
  const read = [...queue.call<string[]>('__read')].map((id) => id.split('-')[1])
  assert.deepEqual(read, ['session'], 'the scan and the Place change were not read')
})

/** Answers every replay, so that what was not sent was not sent by choice. */
const taken = async (): Promise<Response> => new Response('{}', { status: 200 })

test('a flush deletes the camera frames an earlier build queued, sends none, and says how many there were', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, OPEN_SESSION(), T0)
  await offlineWrite(queue, FRAME(0), T0 + 1000)
  await offlineWrite(queue, FRAME(1), T0 + 2000)
  await offlineWrite(queue, FINALIZE(), T0 + 3000)
  await offlineWrite(queue, PLACE(), T0 + 4000)
  queue.sent.length = 0
  queue.setFetch(taken)
  await queue.call<() => Promise<void>>('runQueueFlush')()
  assert.deepEqual(queue.sent.map((request) => new URL(request.url).pathname), ['/sessions/sess-aaaa/finalize', '/projects/proj-1/spatial-frame'])
  assert.equal(queue.rows().length, 0)
  // The session open held no picture, so it is not counted as a frame.
  assert.deepEqual(queue.notices.filter((notice) => notice.type === 'frames-dropped').map((notice) => notice.message), ['Deleted 2 camera frames not sent before the app closed.'])
})

test('with no frame in it, a flush says nothing of frames', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, PLACE(), T0)
  queue.setFetch(taken)
  await queue.call<() => Promise<void>>('runQueueFlush')()
  assert.equal(queue.notices.some((notice) => notice.type === 'frames-dropped'), false)
})

test('the page asks for the drop with a message and gets the count on the port it sends', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, FRAME(0), T0)
  await offlineWrite(queue, FRAME(1), T0 + 1000)
  await offlineWrite(queue, PLACE(), T0 + 2000)
  const replies: unknown[] = []
  await queue.message({ type: 'dropQueuedKeyframes' }, { postMessage: (message) => replies.push(message) })
  assert.deepEqual(JSON.parse(JSON.stringify(replies)), [{ count: 2 }])
  assert.equal(queue.rows().length, 1)
})

test('a message the worker does not know is ignored, and a flush message still flushes', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, PLACE(), T0)
  const replies: unknown[] = []
  await queue.message({ type: 'somethingElse' }, { postMessage: (message) => replies.push(message) })
  assert.deepEqual(replies, [])
  assert.equal(queue.rows().length, 1, 'nothing was dropped')
  queue.sent.length = 0
  queue.setFetch(async () => new Response('{}', { status: 200 }))
  await queue.message({ type: 'flushQueue' })
  assert.equal(queue.sent.length, 1, 'the flush message still replays the queue')
})

test('the message name is spelled the same in the worker and in src/shared/offline-queue.ts', () => {
  const page = readFileSync(join(ROOT, 'src/shared/offline-queue.ts'), 'utf8')
  const name = /DROP_QUEUED_KEYFRAMES_MESSAGE = '([A-Za-z]+)'/.exec(page)?.[1]
  assert.ok(name, 'the page declares the message')
  assert.match(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), new RegExp(`event\\.data\\?\\.type === '${name}'`))
})

// ── Held uploads ─────────────────────────────────────────────────────────────────────────────────
// An upload the server refuses until the person signs in (401, 403) is held: not counted toward the give-up limit, kept
// for 30 days, and a held scan upload is never dropped to make room. src/page-upload-queue.ts runs the same rules.

const DAY_MS = 24 * 60 * 60 * 1000
const bodyOf = (row: Row) => new TextDecoder().decode(row.body as ArrayBuffer)
const refuse = (status: number) => async (): Promise<Response> => new Response('Sign in to use this Scan.', { status })
const flushQueue = (queue: Queue) => queue.call<() => Promise<void>>('runQueueFlush')()
const ofType = (queue: Queue, type: string) => queue.notices.filter((notice) => notice.type === type)

test('a sign-in refusal is held: not counted toward the give-up, not dropped after a day, and sent once it is taken', async () => {
  for (const status of [401, 403]) {
    const queue = loadQueue()
    await offlineWrite(queue, SCAN(0), T0)
    queue.setFetch(refuse(status))
    for (let i = 0; i < 8; i++) await flushQueue(queue)
    assert.equal(queue.rows().length, 1, `${status}: still there after more passes than a give-up takes`)
    assert.equal(ofType(queue, 'offline-gave-up').length, 0)

    queue.setFetch(OFFLINE)
    await offlineWrite(queue, PLACE(), T0 + DAY_MS + 1)
    assert.deepEqual(kindsOf(queue.rows()), ['scan', 'place'], `${status}: a day old, and not dropped when the next one is queued`)

    queue.setFetch(async () => new Response('{}', { status: 200 }))
    await flushQueue(queue)
    assert.equal(queue.rows().length, 0)
  }
})

test('a held upload is asked about after thirty days, and is not dropped: only the person\'s answer deletes it', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  queue.setFetch(refuse(401))
  await flushQueue(queue)
  queue.setFetch(OFFLINE)
  await offlineWrite(queue, PLACE(), T0 + 29 * DAY_MS)
  assert.ok(queue.rows().some((row) => row.id.includes('-scan-')), 'kept at 29 days')
  assert.equal(ofType(queue, 'offline-overdue').length, 0, 'and not asked about yet')
  await offlineWrite(queue, PLACE('/projects/p2'), T0 + 31 * DAY_MS)
  assert.ok(queue.rows().some((row) => row.id.includes('-scan-')), 'still here past 30 days')
  assert.equal(ofType(queue, 'offline-dropped').length, 0, 'nothing was dropped, and nothing says it was')
  const ask = ofType(queue, 'offline-overdue').at(-1)!
  // The Place change queued at 29 days is itself more than a day old by 31.
  assert.deepEqual([ask['count'], ask['what']], [2, '1 scan upload and 1 Place change'])
  assert.ok((ask['ids'] as string[]).some((id) => id.endsWith('_held')), 'the held one is named')
})

test('held scans are never dropped to make room: the new write is refused, and says why', async () => {
  const queue = loadQueue()
  for (let n = 0; n < 24; n++) await offlineWrite(queue, SCAN(n), T0 + n)
  queue.setFetch(refuse(401))
  await flushQueue(queue)
  queue.setFetch(OFFLINE)
  queue.notices.length = 0
  const reply = await offlineWrite(queue, PLACE(), T0 + 1000)
  assert.equal(reply.status, 507)
  assert.equal(reply.headers.get(QUEUED_OFFLINE_HEADER), null)
  assert.equal(queue.rows().length, 24)
  assert.ok(queue.rows().some((row) => bodyOf(row) === 'scan-0'), 'the oldest held scan is still there')
  assert.equal(ofType(queue, 'offline-dropped').length, 0)
  assert.match(ofType(queue, 'offline-queue-failed')[0]?.message ?? '', /full of scans waiting to be sent/)
})

test('after one 401 the rest that rely on the sign-in are held without being sent', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  await offlineWrite(queue, SCAN(1), T0 + 1)
  await offlineWrite(queue, PLACE(), T0 + 2)
  queue.sent.length = 0
  queue.setFetch(refuse(401))
  await flushQueue(queue)
  assert.equal(queue.sent.length, 1, 'the others would get the same answer')
  assert.equal(queue.rows().length, 3)
  queue.setFetch(OFFLINE)
  await offlineWrite(queue, PLACE('/projects/p2'), T0 + 2 * DAY_MS)
  assert.equal(queue.rows().length, 4, 'all three are held, so a day passing drops none')
  const held = ofType(queue, 'offline-held')[0]
  assert.deepEqual([held?.['count'], held?.['scans'], held?.['what']], [3, 2, '2 scan uploads and 1 Place change'])
})

test('a write with a token in its address that the sign-in guard covers is held, as any other is', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, new Request('https://scan.test/projects/proj-1?token=abc', { method: 'PUT', body: 'rename' }), T0)
  queue.setFetch(refuse(401))
  for (let i = 0; i < 8; i++) await flushQueue(queue)
  assert.equal(queue.rows().length, 1, 'the server takes a token in an address for reading only, so the sign-in decides')
  queue.setFetch(taken)
  await flushQueue(queue)
  assert.equal(queue.rows().length, 0)
})

test('a write carrying its own token is counted as before: a sign-in would not renew it, so it is set aside after five tries and the person is asked', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, new Request('https://scan.test/worlds/w1/edit?token=stale', { method: 'POST', body: 'edit' }), T0)
  queue.setFetch(refuse(401))
  for (let i = 0; i < 5; i++) await flushQueue(queue)
  assert.equal(ofType(queue, 'offline-gave-up').length, 0, 'it is not given up on')
  assert.deepEqual(queue.rows().map((row) => row.id.endsWith('_stalled')), [true], 'it is kept, set aside')
  const ask = ofType(queue, 'offline-overdue').at(-1)!
  assert.deepEqual([ask['count'], ask['what']], [1, '1 editor change'])
})

test('a held upload is not given up for a server error or a dropped connection either', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  queue.setFetch(refuse(401))
  await flushQueue(queue)
  for (const fetch of [refuse(503), OFFLINE]) {
    queue.setFetch(fetch)
    for (let i = 0; i < 8; i++) await flushQueue(queue)
  }
  assert.equal(queue.rows().length, 1)
})

test('a newer held save of a scan takes the place of its older held autosaves, and of nothing else', async () => {
  const queue = loadQueue()
  const row = (ms: number, scanKey: string, autoSaved: boolean, body: string) => ({
    id: `${T0 + ms}-scan-r${ms}`, url: 'https://scan.test/upload-scan', method: 'POST', headers: [], attempts: 0,
    body: new TextEncoder().encode(body).buffer as ArrayBuffer, scanKey, autoSaved,
  })
  queue.seed(row(1, 'scan-a', true, 'a-autosave-1'))
  queue.seed(row(2, 'scan-a', false, 'a-exported'))
  queue.seed(row(3, 'scan-b', true, 'b-autosave'))
  queue.seed(row(4, 'scan-a', true, 'a-autosave-2'))
  // Each is asked, one refusal holding the rest.
  queue.setFetch(refuse(401))
  await flushQueue(queue)
  assert.deepEqual(queue.rows().map(bodyOf), ['a-exported', 'b-autosave', 'a-autosave-2'])
})

test('a 403 about one write does not hold the others back', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  await offlineWrite(queue, SCAN(1), T0 + 1)
  queue.setFetch(async (_url, init) => (new TextDecoder().decode(init?.body as ArrayBuffer) === 'scan-0'
    ? new Response('Not yours.', { status: 403 })
    : new Response('{}', { status: 200 })))
  await flushQueue(queue)
  assert.deepEqual(queue.rows().map(bodyOf), ['scan-0'])
})

test('the pages are asked when a held upload is past thirty days, and told when it has gone', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  queue.setFetch(refuse(401))
  await flushQueue(queue)
  queue.setFetch(OFFLINE)
  queue.setNow(T0 + 31 * DAY_MS)
  await flushQueue(queue)
  assert.equal(ofType(queue, 'offline-overdue').at(-1)?.['count'], 1)
  // The person's answer is Delete, which the page carries out in the queue's own database; the next pass says none waits.
  queue.rows().forEach((row) => queue.remove(row.id))
  await flushQueue(queue)
  assert.equal(ofType(queue, 'offline-overdue').at(-1)?.['count'], 0, 'the question is withdrawn')
})

test('a camera frame an earlier build held for a sign-in is deleted by the next flush, and what was said of it too', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0 + 1)
  queue.setFetch(refuse(401))
  await flushQueue(queue)
  queue.seed({ id: `${T0}-session-abcd_held`, url: 'https://scan.test/sessions/s1/keyframes', method: 'POST', headers: [], body: new ArrayBuffer(1), createdAt: T0, attempts: 0 })
  queue.sent.length = 0
  queue.notices.length = 0
  await flushQueue(queue)
  assert.equal(queue.sent.some((request) => request.url.endsWith('/keyframes')), false)
  assert.deepEqual(queue.rows().map(bodyOf), ['scan-0'])
  const held = ofType(queue, 'offline-held').at(-1)
  assert.deepEqual([held?.['count'], held?.['what'], held?.['added']], [1, '1 scan upload', false])
})

test('a hold that cannot be written is not counted as an attempt', async () => {
  const queue = loadQueue({ rewritesFail: true })
  await offlineWrite(queue, SCAN(0), T0)
  queue.setFetch(refuse(401))
  for (let i = 0; i < 8; i++) await flushQueue(queue)
  assert.equal(queue.rows().length, 1)
})

test('a world write refused for its own token says nothing of the other uploads, which are still sent', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, new Request('https://scan.test/worlds/w1/edit', { method: 'POST', body: 'edit' }), T0)
  await offlineWrite(queue, SCAN(0), T0 + 1)
  queue.setFetch(async (_url, init) => (new TextDecoder().decode(init?.body as ArrayBuffer) === 'edit'
    ? new Response('Unauthorized', { status: 401 })
    : new Response('{}', { status: 200 })))
  await flushQueue(queue)
  assert.deepEqual(queue.rows().map(bodyOf), ['edit'])
})

// ── Uploads that waited too long ─────────────────────────────────────────────────────────────────
// Nothing is deleted for its age or its tries. A write past a day (30 days once held), or one that failed five sends, is
// kept, and the pages are told so that they can ask the person: Send now, Keep waiting, Delete (src/ui/queue-notice.ts).
// Only the item cap, and the server refusing a write for good, still delete without that answer.

test('a scan queued offline is kept past a day, asked about, and sent when the server takes it', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  await offlineWrite(queue, PLACE(), T0 + 2 * DAY_MS)
  assert.deepEqual(queue.rows().map(bodyOf).sort(), ['scan-0', JSON.stringify({ frame: {}, expectedRevision: 0 })].sort(), 'a day and more later, both are here')
  assert.equal(ofType(queue, 'offline-dropped').length, 0)
  assert.deepEqual([ofType(queue, 'offline-overdue').at(-1)?.['count'], ofType(queue, 'offline-overdue').at(-1)?.['what']], [1, '1 scan upload'])

  queue.setFetch(taken)
  await flushQueue(queue)
  assert.equal(queue.rows().length, 0, 'an old write is still sent')
  assert.equal(ofType(queue, 'offline-overdue').at(-1)?.['count'], 0, 'and the question is withdrawn')
})

test('a scan upload past its day is never dropped to make room: the new write is refused, and the person is not asked less', async () => {
  const queue = loadQueue()
  for (let n = 0; n < 24; n++) queue.seed({ id: `${T0 - 2 * DAY_MS + n}-scan-o${n}`, url: 'https://scan.test/upload-scan', method: 'POST', headers: [], body: new TextEncoder().encode(`scan-${n}`).buffer, createdAt: T0 - 2 * DAY_MS + n, attempts: 0 })
  const reply = await offlineWrite(queue, PLACE(), T0)
  assert.equal(reply.status, 507)
  assert.equal(queue.rows().length, 24, 'every one of them is still here')
  assert.equal(ofType(queue, 'offline-dropped').length, 0)
  assert.match(ofType(queue, 'offline-queue-failed')[0]?.message ?? '', /none is deleted until you say so/)
})

test('a scan upload that is not past its day is still dropped, announced, to make room at the cap', async () => {
  const queue = loadQueue()
  for (let n = 0; n < 24; n++) await offlineWrite(queue, SCAN(n), T0 + n)
  await offlineWrite(queue, PLACE(), T0 + 100)
  assert.equal(queue.rows().length, 24)
  assert.equal(queue.rows().some((row) => bodyOf(row) === 'scan-0'), false, 'the oldest went')
  assert.equal(lastDrop(queue)!.message, 'Dropped 1 scan upload — the offline queue is full.')
})

test('five server errors set a write aside, kept: it is not deleted, not sent again by itself, and the person is asked', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  queue.setFetch(refuse(503))
  for (let i = 0; i < 4; i++) await flushQueue(queue)
  assert.deepEqual(queue.rows().map((row) => [row.id.endsWith('_stalled'), row.attempts]), [[false, 4]], 'four failures are only counted')
  assert.equal(ofType(queue, 'offline-overdue').length, 0)

  await flushQueue(queue)
  assert.deepEqual(queue.rows().map((row) => [row.id.endsWith('_stalled'), row.attempts, bodyOf(row)]), [[true, 5, 'scan-0']], 'the fifth sets it aside, with its body')
  assert.equal(ofType(queue, 'offline-gave-up').length, 0, 'nothing says it was given up on')
  assert.deepEqual([ofType(queue, 'offline-overdue').at(-1)?.['count'], ofType(queue, 'offline-overdue').at(-1)?.['what']], [1, '1 scan upload'])

  queue.sent.length = 0
  queue.setFetch(taken)
  for (let i = 0; i < 3; i++) await flushQueue(queue)
  assert.equal(queue.sent.length, 0, 'the server would take it now, and it is still not sent until the person says')
  await offlineWrite(queue, PLACE(), T0 + 3 * DAY_MS)
  assert.ok(queue.rows().some((row) => row.id.endsWith('_stalled')), 'days later, and another write queued, it is still here')
})

// A Hub's proxy answers 404 itself while the Scan app behind it restarts (docs/operations/DEPLOY.md), and nothing it says is
// about the write. The server's own 404 says why, in JSON.
const NOTE = () => new Request('https://scan.test/worlds/home/comments', { method: 'POST', body: '{"body":"The leak is behind this wall"}' })
const PROXY_ANSWERS: ReadonlyArray<readonly [string, () => Response]> = [
  ['a plain-text 404', () => new Response('404 page not found\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })],
  ['an empty 404', () => new Response(null, { status: 404 })],
  ['an HTML 404', () => new Response('<h1>Not Found</h1>', { status: 404, headers: { 'Content-Type': 'text/html' } })],
  ['a 405', () => new Response('Method Not Allowed', { status: 405 })],
]

for (const [what, answer] of PROXY_ANSWERS) {
  test(`${what} from a proxy, while the Scan app restarts, keeps every queued write, and the server gets them once it is up`, async () => {
    const queue = loadQueue()
    await offlineWrite(queue, NOTE(), T0)
    await offlineWrite(queue, FINALIZE(), T0 + 1000)
    await offlineWrite(queue, SCAN(0), T0 + 2000)
    queue.setFetch(async () => answer())
    await flushQueue(queue)
    assert.deepEqual(queue.rows().map((row) => [bodyOf(row), row.attempts]),
      [['{"body":"The leak is behind this wall"}', 1], ['{"glbFilename":"a.glb"}', 1], ['scan-0', 1]], 'counted as a 502 is, and kept')
    assert.deepEqual(ofType(queue, 'offline-rejected'), [], 'nobody is told that the server refused them')

    queue.sent.length = 0
    queue.setFetch(taken)
    await flushQueue(queue)
    assert.deepEqual(queue.sent.map((request) => new URL(request.url).pathname), ['/worlds/home/comments', '/sessions/sess-aaaa/finalize', '/upload-scan'])
    assert.equal(queue.rows().length, 0)
  })
}

test('a proxy that never stops answering 404 sets a write aside after five tries, kept, and the person is asked', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, NOTE(), T0)
  queue.setFetch(async () => PROXY_ANSWERS[0]![1]())
  for (let i = 0; i < 5; i++) await flushQueue(queue)
  assert.deepEqual(queue.rows().map((row) => [row.id.endsWith('_stalled'), row.attempts, row.lastError]), [[true, 5, '404']])
  assert.deepEqual([ofType(queue, 'offline-overdue').at(-1)?.['count'], ofType(queue, 'offline-overdue').at(-1)?.['what']], [1, '1 editor change'])
})

test('the server\'s own 404 is still final: the write goes, and the person is told', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, FINALIZE(), T0)
  queue.setFetch(async () => new Response(JSON.stringify({ error: 'Session not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }))
  await flushQueue(queue)
  assert.equal(queue.rows().length, 0)
  assert.deepEqual(ofType(queue, 'offline-rejected').map((notice) => notice.message), ['The server rejected a queued upload (404) — it could not be saved.'])
})

test('a connection that fails counts against nothing, however many passes: the pass ends at the first send', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  await offlineWrite(queue, PLACE(), T0 + 1)
  queue.sent.length = 0
  for (let i = 0; i < 8; i++) await flushQueue(queue)
  assert.deepEqual(queue.rows().map((row) => [row.id.endsWith('_stalled'), row.attempts]), [[false, 0], [false, 0]])
  assert.equal(queue.sent.length, 8, 'one try a pass: the network is down for the rest as well')
  assert.equal(ofType(queue, 'offline-gave-up').length, 0)
})

test('the page revives a stalled row by its id alone, and the worker then sends it', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, SCAN(0), T0)
  queue.setFetch(refuse(503))
  for (let i = 0; i < 5; i++) await flushQueue(queue)
  const [stalled] = queue.rows()
  // What src/page-upload-queue.ts answerOverdueUploads writes for "Send now": the id without its suffix, no tries counted.
  queue.remove(stalled!.id)
  queue.seed({ ...stalled!, id: stalled!.id.slice(0, -'_stalled'.length), attempts: 0 })
  queue.setFetch(taken)
  await flushQueue(queue)
  assert.equal(queue.rows().length, 0)
})

test('a reference photo an earlier build queued is deleted unsent by the next flush, and is not counted as a camera frame', async () => {
  const queue = loadQueue()
  const photo = (id: string, path: string) => queue.seed({ id, url: `https://scan.test${path}`, method: 'POST', headers: [], body: new TextEncoder().encode('jpeg').buffer, createdAt: T0, attempts: 0 })
  photo(`${T0}-place-aaaa`, '/projects/p1/frames/f1/reference-photos')
  photo(`${T0 + 1}-place-bbbb_held`, '/projects/p1/reference-photos')
  await offlineWrite(queue, PLACE(), T0 + 2)
  queue.sent.length = 0
  queue.setFetch(taken)
  await flushQueue(queue)
  assert.deepEqual(queue.sent.map((request) => new URL(request.url).pathname), ['/projects/proj-1/spatial-frame'], 'only the Place write was sent')
  assert.equal(queue.rows().length, 0)
  assert.equal(queue.notices.some((notice) => notice.type === 'frames-dropped'), false, 'they are not camera frames')
  assert.equal(ofType(queue, 'offline-held').at(-1)?.['count'], 0, 'what was said of the held one is brought up to date')
})

// ── The object photos of a scan that has to wait ─────────────────────────────────────────────────
// A scan upload is queued without its `crop:<objectId>` parts: a worker may send it with no page open, days later, and a photo
// in it would outlive the run of the app that took it. tests/unit/node/queued_pictures.test.ts holds the worker's rule to the
// page's; these run the worker's queue.

const scanWithPhotos = () => {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'model/gltf-binary' }), 'room.glb')
  form.append('metadata', '{"detectionCount":2}')
  form.append('crop:chair_001', new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), 'chair_001.jpg')
  form.append('crop:lamp_002', new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), 'lamp_002.jpg')
  return new Request('https://scan.test/upload-scan', { method: 'POST', body: form })
}

const fieldsOf = async (body: ArrayBuffer, type: string) => [...(await new Response(body, { headers: { 'Content-Type': type } }).formData()).keys()]
const typeOf = (row: Row) => (row.headers as Array<[string, string]>).find(([name]) => name === 'content-type')![1]

test('a scan queued offline keeps the scan and its details and none of the object photos', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, scanWithPhotos(), T0)
  const [row] = queue.rows()
  assert.equal(row!.withoutPictures, true)
  assert.deepEqual(await fieldsOf(row!.body as ArrayBuffer, typeOf(row!)), ['file', 'metadata'])
  assert.equal((row!.headers as Array<[string, string]>).filter(([name]) => name === 'content-type').length, 1)
})

test('what the worker sends later is that body', async () => {
  const queue = loadQueue()
  await offlineWrite(queue, scanWithPhotos(), T0)
  let sent: { body: ArrayBuffer, type: string } | undefined
  queue.setFetch(async (_url, init) => {
    sent = { body: init!.body as ArrayBuffer, type: new Headers(init!.headers).get('content-type')! }
    return new Response('{}', { status: 200 })
  })
  await flushQueue(queue)
  assert.deepEqual(await fieldsOf(sent!.body, sent!.type), ['file', 'metadata'])
})

test('a row an earlier build stored whole is sent without its photos, and a failed try writes it back clean', async () => {
  const queue = loadQueue()
  const old = new Response((() => { const f = new FormData(); f.append('file', new Blob(['glb']), 'a.glb'); f.append('crop:a', new Blob(['jpeg']), 'a.jpg'); return f })())
  const type = old.headers.get('Content-Type')!
  queue.seed({ id: `${T0}-scan-aaaa`, url: 'https://scan.test/upload-scan', method: 'POST', headers: [['content-type', type]], body: await old.arrayBuffer(), createdAt: T0, attempts: 0 })
  const sent: string[][] = []
  queue.setFetch(async (_url, init) => {
    sent.push(await fieldsOf(init!.body as ArrayBuffer, new Headers(init!.headers).get('content-type')!))
    return new Response('busy', { status: 503 })
  })
  await flushQueue(queue)
  assert.deepEqual(sent, [['file']], 'not even that try carried the photo')
  const [row] = queue.rows()
  assert.equal(row!.withoutPictures, true)
  assert.equal(row!.attempts, 1, 'and the failure was counted against the row as it is stored now')
  assert.deepEqual(await fieldsOf(row!.body as ArrayBuffer, typeOf(row!)), ['file'])
})

test('a write that is not a scan upload is stored as it came', async () => {
  const queue = loadQueue()
  const form = new FormData()
  form.append('crop:a', new Blob(['jpeg']), 'a.jpg')
  await offlineWrite(queue, new Request('https://scan.test/upload-summary', { method: 'POST', body: form }), T0)
  const [row] = queue.rows()
  assert.equal(row!.withoutPictures, undefined)
  assert.deepEqual(await fieldsOf(row!.body as ArrayBuffer, typeOf(row!)), ['crop:a'])
})

// ── The editor's edits ───────────────────────────────────────────────────────────────────────────
// An edit the server didn't take waits in the editor's page, which sends it again by itself (src/viewer/save-retry.ts). Kept
// by the worker as well, it would be one more row at each try: they push out what else waits here, and once the first of
// them is stored the server refuses the person's own later ones (409). viewer.ts runs its DOM code when it is imported, so
// its postEditPatch is read from its source and run here behind the worker, with a server that answers as the patches route.

const VIEWER = readFileSync(join(ROOT, 'src/viewer/viewer.ts'), 'utf8')

/** A top-level function of viewer.ts with its types stripped. */
function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** An open editor in a page the worker serves, and the Scan server behind both. */
function openEditor(queue: Queue, startMs: number) {
  const world = { projectId: 'home', shareSlug: 'home', patchRevision: 7, editPatches: [] as EditPatch[] }
  /** The status of each edit the server answered. */
  const answered: number[] = []
  /** What stands between the pages and the server: no network, a proxy's own answer, or nothing. */
  let between: 'offline' | (() => Response) | null = 'offline'
  const server = async (url: string, init?: RequestInit): Promise<Response> => {
    if (between === 'offline') throw new TypeError('Failed to fetch')
    if (between) return between()
    const { baseRevision, ...fields } = JSON.parse(await new Response(init?.body).text()) as Partial<EditPatch> & { baseRevision: number; targetId: string; scope: EditPatch['scope'] }
    if (!url.endsWith('/patches')) return Response.json({ ok: true })
    const patch = { ...fields, patchId: `p-${answered.length + 1}`, worldId: 'w', createdAt: '' } as EditPatch
    const conflicts = newerConflicts(world.editPatches, patch, baseRevision)
    answered.push(conflicts.length > 0 ? 409 : 200)
    if (conflicts.length > 0) return Response.json({ error: 'Someone else changed this object.', conflicts, world }, { status: 409 })
    stampPatchRevision(world, patch)
    world.editPatches.push(patch)
    return Response.json({ ok: true, patch, world })
  }
  queue.setFetch(server)

  const bases = new EditBases()
  bases.loaded(world)
  const postEditPatch = new Function('scope', `
    let { world } = scope
    const { bases: editBases, withAccessToken, noQueueHeaders, fetch, readRefusalReply, conflictingFields, conflictCopy, isProxyRefusal } = scope
    const worldGen = 0, scanDeletionRevision = 0, stitch = null, objectUndo = { record() {} }
    let editConflictNote = ''
    const movedNodeBase = () => undefined, takeEditRefusal = () => {}, recheckSignIn = async () => {}
    // Throws on an answer with no world in it, as the editor's own does.
    const scopeWorldToActiveProject = (source) => (source.projectId, source)
    const drawTakenWorld = (own) => { editBases.drew(world, own); return false }
    const refreshPanel = () => {}, renderWorldPanel = () => {}, refreshScanMeta = () => {}, renderObjectUndo = () => {}
    ${viewerFunction('httpError')}
    ${viewerFunction('postEditPatch')}
    return postEditPatch`)({
    world, bases, readRefusalReply, conflictingFields, conflictCopy, isProxyRefusal,
    withAccessToken: (path: string) => path,
    noQueueHeaders: () => ({ [NO_QUEUE_HEADER]: '1' }),
    fetch: async (path: string, init: RequestInit): Promise<Response> => {
      const asked = new Request(`https://scan.test${path}`, init)
      const kept = queue.call<(request: Request, url: URL) => boolean>('isQueueableWrite')(asked, new URL(asked.url))
      // With a network the worker hands the write on as it is.
      return between === 'offline' && kept ? queue.call<(request: Request) => Promise<Response>>('networkOrQueue')(asked) : server(asked.url, init)
    },
  }) as (body: Partial<EditPatch>, base?: number) => Promise<void>

  // viewer.ts's editSaves and saveRetry.
  let next: { run: () => void; ms: number } | null = null
  const waits = (): boolean => saves.pendingCount > saves.refusedCount
  const retry = createSaveRetry(() => { if (waits()) void saves.save(null) }, (run, ms) => (next = { run, ms }), () => { next = null })
  const saves = new PendingSaves((state) => { if (state !== 'saving') retry.ran(waits()) })
  const KEY = 'fields:chair'
  let now = startMs
  let label = ''
  const settled = async (): Promise<void> => {
    while (saves.inFlight) await new Promise((resolve) => setImmediate(resolve))
  }
  return {
    saves,
    answered,
    labels: () => world.editPatches.map((patch) => patch.label),
    /** What is between the pages and the server from now on. */
    set: (to: typeof between) => { between = to },
    /** The person gives the chair a name (saveObjectFields and postObjectFields), and the save has had its first try. */
    rename: async (to: string): Promise<void> => {
      queue.setNow(now += 1000)
      label = to
      bases.stage(KEY)
      void saves.save(KEY, async () => {
        await postEditPatch({ scope: 'object', scanId: 'scan-a', targetId: 'chair', label }, bases.baseOf(KEY))
        bases.forget(KEY)
      })
      await settled()
    },
    /** The page's own next try, once its wait is over. Gives how long that was, or null when nothing waits. */
    nextTry: async (): Promise<number | null> => {
      const due = next
      if (!due) return null
      queue.setNow(now += due.ms)
      next = null
      due.run()
      await settled()
      return due.ms
    },
  }
}

const quietly = async (run: () => Promise<void>): Promise<void> => {
  const { error } = console
  console.error = () => {} // PendingSaves logs each failed save
  try {
    await run()
  } finally {
    console.error = error
  }
}

test('an object named twice while the server is out of reach ends with the last name, and no edit is refused for the person\'s own', () => quietly(async () => {
  const queue = loadQueue()
  const editor = openEditor(queue, T0)
  await editor.rename('first name')
  await editor.rename('last name')
  await editor.nextTry()

  // Back: the worker sends what it keeps, and the page what it keeps.
  editor.set(null)
  await flushQueue(queue)
  await editor.nextTry()
  assert.deepEqual(editor.labels(), ['last name'])
  assert.deepEqual(editor.answered, [200])
  assert.equal(editor.saves.pendingCount, 0)
  assert.deepEqual(queue.rows(), [], 'the worker kept no copy of an edit')
}))

test('an edit that waits half an hour for the server pushes out no note and no session closing that waits here', () => quietly(async () => {
  const queue = loadQueue()
  for (let n = 0; n < 5; n++) await offlineWrite(queue, NOTE(), T0 + n)
  await offlineWrite(queue, FINALIZE(), T0 + 5)
  const editor = openEditor(queue, T0 + 1000)
  await editor.rename('Desk')
  let waited = 0
  while (waited < 30 * 60_000) waited += await editor.nextTry() ?? Infinity
  assert.equal(editor.saves.pendingCount, 1, 'the edit still waits in the page')
  assert.deepEqual(queue.rows().map((row) => new URL(row.url as string).pathname),
    [...Array<string>(5).fill('/worlds/home/comments'), '/sessions/sess-aaaa/finalize'])
  assert.deepEqual(ofType(queue, 'offline-dropped'), [])
}))

test('an edit sent again while a proxy answers for the restarting Scan app waits on, and is saved once the app is up', () => quietly(async () => {
  for (const [what, answer] of PROXY_ANSWERS) {
    const editor = openEditor(loadQueue(), T0)
    await editor.rename('Desk')
    editor.set(answer)
    await editor.nextTry()
    assert.deepEqual([editor.saves.pendingCount, editor.saves.refusedCount], [1, 0], `${what}: not the server's no`)
    editor.set(null)
    await editor.nextTry()
    assert.deepEqual([editor.labels(), editor.saves.pendingCount], [['Desk'], 0], what)
  }
  // The server's own 404 is its no: the edit is not sent again.
  const editor = openEditor(loadQueue(), T0)
  editor.set(() => Response.json({ error: 'World not found. POST /worlds creates one.' }, { status: 404 }))
  await editor.rename('Desk')
  assert.equal(editor.saves.refusedCount, 1)
}))
