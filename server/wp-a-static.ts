/**
 * The app's own URL rules for main.ts's static handler (production, the Hub install). vite.config.ts's dev middleware
 * keeps a copy of `rewriteEditorPath` (the Docker image builds the bundle in a stage without server/), and
 * tests/unit/server/server_core_editor_route.test.ts holds the two bodies equal, so `/editor` cannot work on one server and
 * not the other: `/editor/?world=…` used to reach the scanner start screen on `vite dev` (FN-070).
 */
import * as fs from 'node:fs/promises'

/**
 * `/editor` is the editor's canonical URL (README.md, docs/product/UX_FLOW.md), and the page is viewer.html.
 * Takes a path with an optional query, as Vite's `req.url` and a URL's pathname are, and returns the path to serve
 * with the same query, or null when the path is not the editor's.
 */
export function rewriteEditorPath(pathWithQuery: string): string | null {
  const query = pathWithQuery.indexOf('?')
  const pathname = query === -1 ? pathWithQuery : pathWithQuery.slice(0, query)
  if (pathname !== '/editor' && pathname !== '/editor/') return null
  return `/viewer.html${query === -1 ? '' : pathWithQuery.slice(query)}`
}

/**
 * The file the static handler reads for a URL path, under its folder: `/` is index.html and `/editor` is viewer.html
 * (rewriteEditorPath). Null for a path it refuses, one that holds `..`. Any other path is the file's own name as sent,
 * so the filesystem decides which spellings open a file: `//pair.html` opens pair.html, as does `/Pair.html` on a disk
 * that ignores case.
 */
export function staticFilePath(pathname: string): string | null {
  const path = pathname === '/' ? '/index.html' : rewriteEditorPath(pathname) ?? pathname
  return path.includes('..') ? null : path
}

/**
 * Whether the static handler answers `pathname` with the file `page` of `staticDir`. The page's own name always counts.
 * For any other spelling it asks the filesystem whether the two are one file (device and inode), so every spelling the
 * handler opens it by counts, a link to it too. No list of spellings is kept here.
 */
export async function staticHandlerServes(staticDir: string, pathname: string, page: string): Promise<boolean> {
  const path = staticFilePath(pathname)
  if (path === null) return false
  try {
    const [served, wanted] = await Promise.all([
      fs.stat(`${staticDir}${path}`, { bigint: true }),
      fs.stat(`${staticDir}${page}`, { bigint: true }),
    ])
    if (!served.isFile()) return false
    // Asked by its own name, it is the page even on a filesystem with no inode numbers.
    if (path === page) return true
    // A filesystem with no inode numbers reports 0 for every file, which would make any two files one.
    return served.ino !== 0n && served.dev === wanted.dev && served.ino === wanted.ino
  } catch {
    return false
  }
}

/** Whether the file is a page. In any letter case, since Windows and macOS open pair.html for `/PAIR.HTML` too. */
const isPage = (pathname: string): boolean => pathname.toLowerCase().endsWith('.html')

/**
 * The Cache-Control of a file the static handler serves, from its URL path. A page is asked for again on every load, so a release
 * reaches a returning visitor on their next one. So is the one stylesheet every page links (public/styles/app.css): it is one
 * address in every release (not hashed, as the bundle's files are), and a new page drawn with last release's stylesheet is drawn
 * wrong. That is the freshness the styles had while each page carried its own. Every other file is kept for a day.
 */
export function staticCacheControl(pathname: string): string {
  // Opt-in simulator layers are rebuilt in place under stable file names.
  if (pathname.startsWith('/atlas/')) return 'private, no-cache'
  return isPage(pathname) || pathname === '/styles/app.css' ? 'no-cache' : 'public, max-age=86400'
}

/**
 * Who may show a page the static handler serves inside a frame: this server's own pages and no other site. Another app
 * under the same Hub domain is same-site, so a hidden frame of the Home page or the editor would carry the owner's
 * session. Clicks steered onto it could copy an editor link or delete a scan. Nothing frames these pages today (the
 * Hub, CI-OS and the desktop and phone shells open them as the whole window). The sign-in pages the server builds itself
 * refuse every frame (device_sign_in.ts `page`, the pairing page in qr_sign_in.ts, which sets its own policy over this
 * one). `X-Frame-Options` is for a browser that predates `frame-ancestors`, which a newer one reads in its place.
 */
export function staticFrameHeaders(pathname: string): Record<string, string> {
  if (!isPage(pathname)) return {}
  return { 'Content-Security-Policy': "frame-ancestors 'self'", 'X-Frame-Options': 'SAMEORIGIN' }
}

/** The headers the CORS layer in main.ts (Hono's `cors`) puts on every answer. */
const CORS_ANSWER_HEADERS = ['Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials', 'Access-Control-Expose-Headers']

/**
 * Takes the CORS layer's headers off a file the static handler serves, which then answers the same whoever asks. Only
 * this server's own pages read the bundle's files: the phone and desktop apps carry their own copy of the bundle and read
 * the server's API, which keeps its CORS headers. The layer's `Vary: Origin` split the browser's cache in two. The page
 * asks for a script with an Origin header and the offline worker's install (public/sw.js) asks for the same file with
 * none, so neither could use the other's copy and a first visit downloaded most of the bundle twice. Any other Vary stays.
 */
export function dropCorsHeaders(headers: Headers): void {
  for (const name of CORS_ANSWER_HEADERS) headers.delete(name)
  const vary = (headers.get('Vary') ?? '').split(',').map((name) => name.trim()).filter((name) => name !== '' && name.toLowerCase() !== 'origin')
  if (vary.length > 0) headers.set('Vary', vary.join(', '))
  else headers.delete('Vary')
}
