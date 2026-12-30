/**
 * Two separate listeners. Only the private one is mounted on the signed-in Scan origin.
 * The public one never sees a Companion cookie or accepts a user id.
 */
import { createHash, randomBytes } from 'node:crypto'
import type { AccountReviews } from './account_reviews.ts'
import { createAccountSource } from './account_source.ts'
import { accountTools, accountScope } from './account_tools.ts'
import type { AccountAccess, AccountLink } from './chatgpt_bridge.ts'

const random = () => randomBytes(32).toString('base64url')
const digest = (s: string) => createHash('sha256').update(s).digest('base64url')
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
const direct = (location: string) => new Response(null, { status: 303, headers: { ...headers, location } })
const invalid = () =>
  new Response('Link unavailable. Reconnect from ChatGPT in the same browser within five minutes.', { status: 403, headers })
const mount = '/authenticate/scan-library/'
type Binding = { link: string; until: number; form?: string; session?: string }
type Options = {
  origin: string
  scanOrigin: string
  loopback: string
  scansDir: string
  sessionsDir?: string
  reviews?: AccountReviews
  enablePhotos: boolean
  enableSplats?: boolean
  now?: () => number
  fetchFn?: typeof fetch
}

export function createLibraryLogin(opts: Options) {
  for (const value of [opts.origin, opts.scanOrigin]) {
    if (new URL(value).origin !== value || !value.startsWith('https://')) throw Error('Expected an HTTPS origin')
  }
  if (
    new URL(opts.origin).hostname === new URL(opts.scanOrigin).hostname ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(opts.loopback)
  )
    throw Error('Use a separate public origin and the local Scan listener')
  const now = opts.now ?? Date.now
  const requests = new Map<string, Binding>()
  const receipts = new Map<string, Binding & { access: AccountAccess | false }>()
  function expire() {
    for (const map of [requests, receipts]) for (const [key, value] of map) if (value.until <= now()) map.delete(key)
  }
  // Validate the same cookie through Scan on every tool call, including after a sign-out.
  async function identity(cookie: string) {
    try {
      const res = await (opts.fetchFn ?? fetch)(opts.loopback + '/authenticate/whoami', {
        headers: { Cookie: cookie },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      })
      if (res.status === 401 || res.status === 403) return null
      if (!res.ok) throw Error('Scan is unavailable')
      const data = (await res.json()) as Record<string, unknown>
      const { sub, email, via } = data
      if (
        (via !== 'session' && via !== 'portal-device') ||
        typeof sub !== 'string' ||
        !sub ||
        typeof email !== 'string' ||
        !email ||
        email.length > 320
      )
        throw Error('Invalid Scan response')
      return { sub, email }
    } catch {
      throw Error('Cannot verify the Scan session')
    }
  }
  // The running server hides records as soon as deletion starts. A filesystem
  // scan alone would still see them until outstanding reconstruction jobs stop.
  function library(cookie: string, sub: string, photos: boolean, splats: boolean) {
    async function visible(route: '/scans' | '/sessions') {
      const res = await (opts.fetchFn ?? fetch)(opts.loopback + route + '?mine=1', {
        headers: { Cookie: cookie },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) throw Error('Scan listing unavailable')
      const rows = (await res.json()) as { owner?: { sub?: string }; filename?: string; sessionId?: string }[]
      if (!Array.isArray(rows)) throw Error('Invalid Scan listing')
      const ids = new Set<string>()
      for (const row of rows) {
        if (row?.owner?.sub !== sub) continue
        const key = route === '/scans' ? row.filename : row.sessionId
        if (typeof key === 'string' && key) ids.add(key)
      }
      return ids
    }
    async function read<T>(fn: (s: ReturnType<typeof createAccountSource>) => Promise<T>) {
      const state = () => Promise.all([visible('/scans'), visible('/sessions')])
      const [files, sessions] = await state()
      const source = createAccountSource({
        scansDir: opts.scansDir,
        reviews: opts.reviews,
        sessionsDir: opts.sessionsDir,
        sub,
        photos,
        splats,
        scanIsBeingDeleted: (name, glb) => (glb ? !files.has(name) : !sessions.has(name.slice(0, -4))),
        sessionIsBeingDeleted: (id) => !sessions.has(id),
      })
      const result = await fn(source)
      const [after, retained] = await state()
      if ([...files].some((f) => !after.has(f)) || [...sessions].some((id) => !retained.has(id)))
        throw Error('Scan list changed during read')
      return result
    }
    return accountTools(
      {
        list: (...args) => read((s) => s.list(...args)),
        get: (...args) => read((s) => s.get(...args)),
        photo: (scan, frame) => read((s) => s.photo(scan, frame)),
      },
      photos,
      splats
        ? {
            cameras: (scan) => read((s) => s.cameras(scan)),
            render: (scan, view) => read((s) => s.render(scan, view)),
          }
        : undefined,
    )
  }
  const account: AccountLink = {
    scope: accountScope,
    start(link) {
      expire()
      const request = random()
      requests.set(digest(request), { link, until: now() + 300_000 })
      return opts.scanOrigin + mount + '?request=' + request
    },
    pendingLink(receipt) {
      expire()
      return receipts.get(digest(receipt))?.link
    },
    redeem(link, receipt) {
      expire()
      const key = digest(receipt)
      const record = receipts.get(key)
      if (!record || record.link !== link) return undefined
      receipts.delete(key)
      return record.access
    },
    clear() {
      requests.clear()
      receipts.clear()
    },
  }

  async function handlePrivate(req: Request): Promise<Response> {
    expire()
    const url = new URL(req.url)
    if (url.origin !== opts.scanOrigin || url.pathname !== mount || url.searchParams.size !== 1) return invalid()
    const request = url.searchParams.get('request') ?? ''
    const key = digest(request)
    const binding = requests.get(key)
    if (!binding) return invalid()
    const path = mount + '?request=' + request
    const cookies =
      req.headers
        .get('cookie')
        ?.split(/;\s*/)
        .filter((v) => v.startsWith('cs_session=')) ?? []
    const cookie = cookies.length === 1 ? cookies[0]! : ''
    if (cookies.length > 1 || cookie.length > 8192) return invalid()
    const user = cookie ? await identity(cookie).catch(() => false as const) : null
    if (user === false)
      return new Response('Cannot verify your Scan session. Try again later.', { status: 503, headers })
    if (requests.get(key) !== binding || binding.until <= now()) return invalid()
    if (req.method === 'GET') {
      if (!user) return direct(opts.scanOrigin + '/authenticate/oidc?redirect=' + encodeURIComponent(path))
      const form = random()
      binding.form = digest(form)
      binding.session = digest(cookie)
      const photo = opts.enablePhotos
        ? '<label><input type="checkbox" name="photos" value="yes"> Also allow individual scan photos on request. Photos can show people and private details.</label>'
        : '<p>Photos are excluded.</p>'
      const camera = opts.enableSplats
        ? '<label style="margin-top:12px"><input type="checkbox" name="splats" value="yes"> Allow 3D camera views on request. ChatGPT can choose angles in registered splats from scans you own. Renders may show private details.</label>'
        : ''
      const html =
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>Connect your Scan library</title><style>body{background:#06191b;color:#edf9f6;font:18px/1.48 system-ui;margin:8vh auto;width:min(90%,510px)}' +
        'h1{line-height:1.1;letter-spacing:-.04em}b{color:#97f5d2;overflow-wrap:anywhere}label{display:block;background:#143334;padding:1rem;border-radius:12px}input{width:18px;height:18px;accent-color:#83f4ca}button{background:#9ef1cf;color:#071a1a;font:bold 16px system-ui;border:0;border-radius:12px;padding:14px 18px;margin:16px 8px 0 0;cursor:pointer}button+button{background:#27403e;color:white}</style>' +
        '<b>Companion Scan</b><h1>Let ChatGPT read your saved scans?</h1><p>Signed in as <b>' +
        escape(user.email) +
        '</b></p><p>This includes all current and future scans you own on this server, their names, dates, tags, positions, measurements and floor plans.</p>' +
        '<p>Read only. Access ends when the linked Scan session expires or is revoked, or after 24 hours. You can disconnect earlier. ChatGPT may retain information it receives.</p>' +
        '<form method="post" action="' +
        path +
        '"><input type="hidden" name="form" value="' +
        form +
        '">' +
        photo +
        camera +
        '<button name="choice" value="allow">Connect library</button><button name="choice" value="deny">Cancel</button></form></html>'
      return new Response(html, {
        headers: {
          ...headers,
          Vary: '*',
          'Referrer-Policy': 'same-origin',
          'Content-Type': 'text/html;charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' " +
            opts.origin +
            ' https://chatgpt.com',
        },
      })
    }
    if (
      req.method !== 'POST' ||
      !user ||
      req.headers.get('origin') !== opts.scanOrigin ||
      !req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')
    )
      return invalid()
    const form = new URLSearchParams(await req.text())
    if (
      requests.get(key) !== binding ||
      binding.until <= now() ||
      new Set(form.keys()).size !== form.size ||
      binding.form !== digest(form.get('form') ?? '') ||
      binding.session !== digest(cookie) ||
      !['allow', 'deny'].includes(form.get('choice') ?? '')
    )
      return invalid()
    requests.delete(key)
    const photos = opts.enablePhotos && form.get('photos') === 'yes'
    const splats = opts.enableSplats === true && form.get('splats') === 'yes'
    const receipt = random()
    const access: AccountAccess | false =
      form.get('choice') === 'allow'
        ? {
            until: now() + 86400_000,
            active: async () => (await identity(cookie))?.sub === user.sub,
            tools: library(cookie, user.sub, photos, splats),
          }
        : false
    receipts.set(digest(receipt), { link: binding.link, until: now() + 60_000, access })
    return direct(opts.origin + '/connected?receipt=' + receipt)
  }
  return { account, handlePrivate }
}
