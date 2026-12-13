/**
 * When the app was last opened (src/shared/app-launch.ts). A camera frame kept on the device before that is deleted,
 * unsent (src/capture/held-frames.ts), so what counts as opening it decides what is kept.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-app-launch.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { APP_OPEN_LOCK, SIGN_IN_RETURN_MS, appLaunch, arrivalHere, keepRunInNewTab, readAppLaunch, type LaunchDeps } from '../../../src/shared/app-launch.ts'
import { APP_ENTRY_KEY, APP_RUN_ID_KEY, APP_RUN_SESSION_KEY, APP_SIGN_IN_KEY } from '../../../src/shared/storage-keys.ts'

function storage(): { data: Map<string, string>, getItem(key: string): string | null, setItem(key: string, value: string): void } {
  const data = new Map<string, string>()
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) }
}

/** A browser: one localStorage, the Web Locks its pages hold, and a sessionStorage for each tab. */
function browser() {
  const local = storage()
  const held: Array<{ name: string, mode: string, page: symbol }> = []
  let runs = 0
  return {
    local,
    held,
    /** Loads a page in a tab (its sessionStorage). `close` lets go of what the page held. */
    async load(session = storage(), more: Partial<LaunchDeps> = {}) {
      const page = Symbol('page')
      const locks = {
        query: async () => ({ held: held.map(({ name, mode }) => ({ name, mode })), pending: [] }),
        request: (name: string, options: { mode: string }, callback: () => Promise<unknown>) => {
          const lock = { name, mode: options.mode, page }
          held.push(lock)
          const done = callback()
          // A lock is let go of when its callback's promise settles.
          void Promise.resolve(done).then(() => {
            const at = held.indexOf(lock)
            if (at !== -1) held.splice(at, 1)
          })
          return done
        },
      }
      const launch = await readAppLaunch({ session, local, locks, name: () => `run-${++runs}`, ...more } as unknown as LaunchDeps)
      return {
        opened: launch.opened,
        run: launch.run,
        session,
        close: () => { for (let i = held.length - 1; i >= 0; i--) if (held[i]!.page === page) held.splice(i, 1) },
      }
    },
  }
}

/** What a page load found: whether it opened the app, and the run there is. */
const found = (page: { opened: boolean, run: () => string }) => [page.opened, page.run()]

test('the first page opens the app, names the run and holds it open', async () => {
  const app = browser()
  const page = await app.load()
  assert.deepEqual(found(page), [true, 'run-1'])
  assert.equal(app.local.data.get(APP_RUN_ID_KEY), 'run-1')
  assert.equal(page.session.data.get(APP_RUN_SESSION_KEY), '1')
  assert.deepEqual(app.held.map(({ name, mode }) => [name, mode]), [[APP_OPEN_LOCK, 'shared']])
})

test('a reload in the same tab does not open it again', async () => {
  const app = browser()
  const first = await app.load()
  first.close()
  assert.deepEqual(found(await app.load(first.session)), [false, 'run-1'])
})

test('a second tab beside a running one does not open it again', async () => {
  const app = browser()
  const first = await app.load()
  assert.deepEqual(found(await app.load()), [false, 'run-1'])
  // ...and it keeps the app open once the first has gone, for the tab after it.
  first.close()
  assert.equal((await app.load()).opened, false)
})

test('a new tab after every page has gone opens it again, as another run', async () => {
  const app = browser()
  const first = await app.load()
  const second = await app.load()
  first.close()
  second.close()
  assert.deepEqual(found(await app.load()), [true, 'run-2'])
})

test('of two pages that open the app at once, the run is the one named last, for both', async () => {
  const app = browser()
  const [first, second] = await Promise.all([app.load(), app.load()])
  assert.deepEqual([first.opened, second.opened], [true, true], 'each asked before the other held the app open')
  assert.deepEqual([first.run(), second.run()], ['run-2', 'run-2'])
})

test('a tab the browser restores, with its sessionStorage, counts as the same run', async () => {
  // A limit of the rule, stated in docs/operations/PRIVACY.md: the browser gives no way to tell a restore from a reload.
  const app = browser()
  const first = await app.load()
  first.close()
  assert.equal((await app.load(first.session)).opened, false)
})

test('with no Web Locks, the tab decides, and storage that throws does not', async () => {
  const session = storage()
  const local = storage()
  let runs = 0
  const name = () => `run-${++runs}`
  assert.deepEqual(found(await readAppLaunch({ session, local, name })), [true, 'run-1'])
  assert.deepEqual(found(await readAppLaunch({ session, local, name })), [false, 'run-1'])
  const blocked = { getItem: (): string => { throw new Error('SecurityError') }, setItem: (): void => { throw new Error('SecurityError') } }
  assert.deepEqual(found(await readAppLaunch({ session: blocked, local: blocked, name })), [true, 'run-2'])
})

test('a run is named apart from every other, with nothing that would split a kept record\'s id', async () => {
  const names = new Set<string>()
  for (let i = 0; i < 50; i++) names.add((await readAppLaunch({ session: storage(), local: storage() })).run())
  assert.equal(names.size, 50)
  for (const name of names) assert.match(name, /^[a-z0-9-]+$/)
})

// ── Coming back to a tab that had the app ────────────────────────────────────

/** An address typed, or a bookmark: a navigation with no page behind it. */
const typed = { type: 'navigate', referrer: '', fromHere: false }

/** A tab that had the app open and has gone on elsewhere, with no other page of the app. */
async function left() {
  const app = browser()
  const first = await app.load()
  first.close()
  return { app, session: first.session }
}

test('an address typed or a bookmark, in a tab that had gone elsewhere, opens the app again', async () => {
  const { app, session } = await left()
  assert.deepEqual(found(await app.load(session, { arrival: typed })), [true, 'run-2'])
})

test('a reload, a step back, a step between the app\'s pages, a link from another site and an unknown way are not that', async () => {
  for (const arrival of [
    { ...typed, type: 'reload' },
    { ...typed, type: 'back_forward' },
    { ...typed, type: undefined },
    { ...typed, fromHere: true },
    { ...typed, referrer: 'https://account.example/' },
    { ...typed, referrer: 'https://scan.example/editor' },
    undefined,
  ]) {
    const { app, session } = await left()
    assert.equal((await app.load(session, { arrival })).opened, false, JSON.stringify(arrival))
  }
})

test('nor is coming back to it while another page of the app is open', async () => {
  const app = browser()
  const first = await app.load()
  await app.load()
  first.close()
  assert.equal((await app.load(first.session, { arrival: typed })).opened, false)
})

test('nor the return from a sign-in, which is excused once and not for ever', async () => {
  const { app, session } = await left()
  session.setItem(APP_SIGN_IN_KEY, String(1_000))
  assert.equal((await app.load(session, { arrival: typed, now: () => 1_000 + SIGN_IN_RETURN_MS - 1 })).opened, false)
  app.held.length = 0
  assert.equal((await app.load(session, { arrival: typed, now: () => 1_000 + SIGN_IN_RETURN_MS - 1 })).opened, true)
  const stale = await left()
  stale.session.setItem(APP_SIGN_IN_KEY, String(1_000))
  assert.equal((await stale.app.load(stale.session, { arrival: typed, now: () => 1_000 + SIGN_IN_RETURN_MS })).opened, true)
})

test('how a page was come to is read from the browser, and not at all in an app\'s own window', (t) => {
  const real = { performance: Object.getOwnPropertyDescriptor(globalThis, 'performance')! }
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  put('performance', { getEntriesByType: (type: string) => type === 'navigation' ? [{ type: 'back_forward' }] : [] })
  put('document', { referrer: 'https://scan.example/editor' })
  put('navigation', { currentEntry: { index: 2 } })
  t.after(() => {
    Object.defineProperty(globalThis, 'performance', real.performance)
    for (const name of ['document', 'navigation', 'Capacitor']) delete (globalThis as unknown as Record<string, unknown>)[name]
  })
  assert.deepEqual(arrivalHere(), { type: 'back_forward', referrer: 'https://scan.example/editor', fromHere: true })
  put('navigation', { currentEntry: { index: 0 } })
  put('document', { referrer: '' })
  assert.deepEqual(arrivalHere(), { type: 'back_forward', referrer: '', fromHere: false })
  put('Capacitor', { isNativePlatform: () => true })
  assert.equal(arrivalHere(), undefined)
})

test("a page's own answer takes how it was come to", async (t) => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'performance')!
  const session = storage()
  session.setItem(APP_RUN_SESSION_KEY, '1')
  const local = storage()
  local.setItem(APP_RUN_ID_KEY, 'run-before')
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  put('performance', { getEntriesByType: () => [{ type: 'navigate' }] })
  put('document', { referrer: '' })
  put('sessionStorage', session)
  put('localStorage', local)
  t.after(() => {
    Object.defineProperty(globalThis, 'performance', real)
    for (const name of ['document', 'sessionStorage', 'localStorage']) delete (globalThis as unknown as Record<string, unknown>)[name]
  })
  // A module of its own: a page works its answer out once.
  const page = await import('../../../src/shared/app-launch.ts?typed' as string) as typeof import('../../../src/shared/app-launch.ts')
  const launch = await page.appLaunch()
  assert.equal(launch.opened, true)
  assert.notEqual(launch.run(), 'run-before')
})

test("a page that is being left can read the run it is in without waiting: appLaunchNow is the page's own answer once it is worked out, and nothing before", async (t) => {
  const session = storage()
  session.setItem(APP_RUN_SESSION_KEY, '1')
  const local = storage()
  local.setItem(APP_RUN_ID_KEY, 'run-there-is')
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  put('document', { referrer: '' })
  put('sessionStorage', session)
  put('localStorage', local)
  t.after(() => { for (const name of ['document', 'sessionStorage', 'localStorage']) delete (globalThis as unknown as Record<string, unknown>)[name] })
  // A module of its own: a page works its answer out once.
  const page = await import('../../../src/shared/app-launch.ts?now' as string) as typeof import('../../../src/shared/app-launch.ts')
  assert.equal(page.appLaunchNow(), undefined, 'not worked out yet')
  const launch = await page.appLaunch()
  assert.equal(page.appLaunchNow(), launch)
  assert.equal(page.appLaunchNow()!.run(), 'run-there-is', 'read at once, from storage, as a page that is closing must')
})

test("a page's own answer asks the browser's locks and storage, and marks a link to sign in as it is taken", async (t) => {
  const asked: unknown[][] = []
  const locks = {
    query: async () => ({ held: [{ name: APP_OPEN_LOCK }] }),
    request: async (name: string, options: unknown) => { asked.push([name, options]) },
  }
  const session = storage()
  const local = storage()
  local.setItem(APP_RUN_ID_KEY, 'run-there-is')
  const clicks: Array<[string, (event: unknown) => void, unknown]> = []
  const document = { referrer: '', addEventListener: (type: string, fn: (event: unknown) => void, capture: unknown) => clicks.push([type, fn, capture]) }
  const globals: Array<[object, string, unknown]> = [[navigator, 'locks', locks], [globalThis, 'sessionStorage', session], [globalThis, 'localStorage', local], [globalThis, 'document', document]]
  const saved = globals.map(([on, name]) => Object.getOwnPropertyDescriptor(on, name))
  for (const [on, name, value] of globals) Object.defineProperty(on, name, { value, configurable: true, writable: true })
  t.after(() => globals.forEach(([on, name], i) => {
    if (saved[i]) Object.defineProperty(on, name, saved[i]!)
    else delete (on as Record<string, unknown>)[name]
  }))
  const launch = await appLaunch()
  assert.deepEqual([launch.opened, launch.run()], [false, 'run-there-is'], 'another page holds the app open')
  assert.deepEqual(asked, [[APP_OPEN_LOCK, { mode: 'shared' }]])
  // Ahead of the link's own handler, which copies this tab's storage into the tab it opens.
  assert.deepEqual(clicks.map(([type, , capture]) => [type, capture]), [['click', true]])
  const on = (selector: string | null) => ({ target: { closest: (asked: string) => asked === selector ? {} : null } })
  clicks[0]![1](on(null))
  assert.equal(session.getItem(APP_SIGN_IN_KEY), null)
  clicks[0]![1](on('a[href*="/authenticate/oidc"]'))
  assert.ok(Number(session.getItem(APP_SIGN_IN_KEY)) > 0)
})

test('a click with a key held down on a sign-in link that stays in this tab leaves this tab unmarked; a link to a new tab is marked as it always was', async (t) => {
  const session = storage()
  const document = { referrer: '', handlers: [] as Array<(event: unknown) => void>, addEventListener(_type: string, fn: (event: unknown) => void) { this.handlers.push(fn) } }
  const globals: Array<[object, string, unknown]> = [[globalThis, 'sessionStorage', session], [globalThis, 'document', document]]
  const saved = globals.map(([on, name]) => Object.getOwnPropertyDescriptor(on, name))
  for (const [on, name, value] of globals) Object.defineProperty(on, name, { value, configurable: true, writable: true })
  t.after(() => globals.forEach(([on, name], i) => {
    if (saved[i]) Object.defineProperty(on, name, saved[i]!)
    else delete (on as Record<string, unknown>)[name]
  }))
  const { appLaunch: fresh } = await import('../../../src/shared/app-launch.ts?modifier-click')
  await fresh()
  const [click] = document.handlers
  assert.ok(click, 'the page listens for clicks')
  const signIn = (target: string) => ({ target: { closest: (selector: string) => selector.includes('/authenticate/oidc') ? { target } : null } })
  for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
    click({ ...signIn(''), [key]: true })
    assert.ok(!session.getItem(APP_SIGN_IN_KEY), `${key}: the browser opens another tab or window`)
    // A link that opens a tab of its own is followed from script (keepRunInNewTab), which copies this tab's mark into it.
    click({ ...signIn('_blank'), [key]: true })
    assert.ok(Number(session.getItem(APP_SIGN_IN_KEY)) > 0, `${key} on a link to a new tab`)
    session.setItem(APP_SIGN_IN_KEY, '')
  }
  click(signIn(''))
  assert.ok(Number(session.getItem(APP_SIGN_IN_KEY)) > 0, 'a plain click on a link that stays marks it')
})

test('source shape: the editor\'s Sign in button, which is no link, marks the tab before it leaves', () => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assert.match(viewer, /leavingToSignIn\(\)\n +location\.assign\(apiUrl\(`\/authenticate\/oidc/)
})

// ── A sign-in in a tab of its own ────────────────────────────────────────────

function link(rel: string, target = '_blank') {
  let onClick: ((event: unknown) => void) | undefined
  const element = { href: 'https://account.example/', rel, target, addEventListener: (_type: string, fn: (event: unknown) => void) => { onClick = fn } }
  keepRunInNewTab(element as unknown as HTMLAnchorElement)
  return {
    click(defaultPrevented = false): boolean {
      let prevented = defaultPrevented
      onClick!({ defaultPrevented, preventDefault: () => { prevented = true } })
      return prevented
    },
  }
}

/** window.open, returning a tab that records where it was sent, or nothing at all. */
function opening(t: { after(fn: () => void): void }, blocked = false) {
  const followed: Array<{ href: string, rel: string }> = []
  const tab = {
    opener: {} as unknown,
    location: { href: '' },
    document: {
      createElement: () => {
        const anchor = { href: '', rel: '', click: () => followed.push({ href: anchor.href, rel: anchor.rel }) }
        return anchor
      },
      body: { append(): void {} },
    },
  }
  const opened: unknown[][] = []
  const real = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = { open: (...args: unknown[]) => { opened.push(args); return blocked ? null : tab } }
  t.after(() => { (globalThis as { window?: unknown }).window = real })
  return { tab, opened, followed }
}

test('the new tab is opened from here, so that it starts with this one\'s mark, and is given no way back', (t) => {
  const win = opening(t)
  assert.equal(link('noopener').click(), true)
  assert.deepEqual(win.opened, [['', '_blank']])
  assert.equal(win.tab.opener, null)
  assert.equal(win.tab.location.href, 'https://account.example/')
})

test('a link that said noreferrer is followed from the new tab, naming no page', (t) => {
  const win = opening(t)
  link('noopener noreferrer').click()
  assert.equal(win.tab.location.href, '', 'not sent from this page, which would be named')
  assert.deepEqual(win.followed, [{ href: 'https://account.example/', rel: 'noreferrer' }])
})

test('the link is left alone where no window comes back, where it opens no new tab, or where the click was taken', (t) => {
  const win = opening(t, true)
  assert.equal(link('noopener').click(), false, 'the link opens the tab itself')
  win.opened.length = 0
  assert.equal(link('noopener', '').click(), false)
  link('noopener').click(true)
  assert.deepEqual(win.opened, [])
})

// ── A page in the browser's back/forward cache ───────────────────────────────

/** A page's own events: the browser fires these as the page goes into its back/forward cache and comes out of it. */
function pageEvents() {
  const listeners = new Map<string, Array<(event: { persisted?: boolean }) => void>>()
  return {
    addEventListener: (type: string, fn: (event: { persisted?: boolean }) => void) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]) },
    fire: (type: string, event: { persisted?: boolean } = {}) => listeners.get(type)?.forEach((fn) => fn(event)),
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

test('a page the browser keeps in its back/forward cache does not hold the app open, and holds it again when it comes back', async () => {
  const app = browser()
  const events = pageEvents()
  await app.load(undefined, { page: events } as Partial<LaunchDeps>)
  assert.equal(app.held.length, 1)
  events.fire('pageshow', { persisted: false })
  assert.equal(app.held.length, 1, 'a page that has only loaded takes no second hold')
  events.fire('pagehide', { persisted: true })
  await tick()
  assert.equal(app.held.length, 0, 'it is on screen no more')
  // The app is opened again, in a tab of its own, while that page waits in the cache.
  const again = await app.load()
  assert.deepEqual(found(again), [true, 'run-2'])
  again.close()
  events.fire('pageshow', { persisted: true })
  assert.deepEqual(app.held.map(({ name, mode }) => [name, mode]), [[APP_OPEN_LOCK, 'shared']], 'back on screen, it holds the app open')
  assert.equal((await app.load()).opened, false, 'and a tab beside it does not open it')
})

test('a page that goes into the cache before its hold is granted holds nothing', async () => {
  let grant: (() => Promise<unknown>) | undefined
  const locks = {
    query: async () => ({ held: [] }),
    request: (_name: string, _options: unknown, callback: () => Promise<unknown>) => new Promise((resolve) => {
      grant = () => {
        const held = callback()
        resolve(held)
        return held
      }
    }),
  }
  const events = pageEvents()
  await readAppLaunch({ session: storage(), local: storage(), locks, page: events } as unknown as LaunchDeps)
  events.fire('pagehide', { persisted: true })
  let released = false
  void grant!().then(() => { released = true })
  await tick()
  assert.equal(released, true)
})

// ── A sign-in's window, in figures ───────────────────────────────────────────

test('a sign-in is come back from within an hour, and not after it', async () => {
  assert.equal(SIGN_IN_RETURN_MS, 60 * 60 * 1000, 'docs/operations/PRIVACY.md says an hour')
  const minutes = (count: number) => count * 60 * 1000
  for (const [after, opened] of [[59, false], [61, true]] as const) {
    const { app, session } = await left()
    session.setItem(APP_SIGN_IN_KEY, String(minutes(10)))
    assert.equal((await app.load(session, { arrival: typed, now: () => minutes(10 + after) })).opened, opened, `${after} minutes`)
  }
})

// ── How a page was come to ───────────────────────────────────────────────────

function globalsFor(t: { after(fn: () => void): void }) {
  const saved = new Map<string, PropertyDescriptor | undefined>()
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete (globalThis as unknown as Record<string, unknown>)[name]
    }
  })
  return (name: string, value: unknown): void => {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
}

/** A browser page at `https://scan.example`, come to by `type` from `referrer`. */
function arrivingAt(t: { after(fn: () => void): void }, how: { type?: string, referrer?: string, index?: number, activation?: unknown, entry?: unknown }) {
  const put = globalsFor(t)
  const session = storage()
  put('performance', { getEntriesByType: (name: string) => name === 'navigation' && how.type ? [{ type: how.type }] : [] })
  put('document', { referrer: how.referrer ?? '' })
  put('location', { origin: 'https://scan.example' })
  put('navigation', { currentEntry: { index: how.index ?? 0 }, ...('activation' in how ? { activation: how.activation } : {}) })
  put('sessionStorage', session)
  if (how.entry !== undefined) session.setItem(APP_ENTRY_KEY, JSON.stringify(how.entry))
  return session
}

test('a navigation the browser says came from a page of ours is a step within the app, though the tab\'s history starts here', (t) => {
  // An address typed or a bookmark of the page on screen replaces its entry, and so comes to index 0: the browser's own
  // account of where it came from is what tells it from a return from another site.
  arrivingAt(t, { type: 'navigate', activation: { from: { index: 0 } } })
  assert.deepEqual(arrivalHere(), { type: 'navigate', referrer: '', fromHere: true })
  arrivingAt(t, { type: 'navigate', activation: { from: null } })
  assert.deepEqual(arrivalHere(), { type: 'navigate', referrer: '', fromHere: false }, 'from another site')
  arrivingAt(t, { type: 'navigate', activation: null })
  assert.equal(arrivalHere()!.fromHere, false, 'a first document has no earlier one')
  arrivingAt(t, { type: 'navigate' })
  assert.equal(arrivalHere()!.fromHere, false, 'a browser with no such account')
})

const entered = (referrer: string, fromHere = false, type: string | undefined = 'navigate') => ({ page: '/webxr.html', arrival: { ...(type ? { type } : {}), referrer, fromHere } })

test('a page an entry page forwarded to was come to as the entry page was, and the record is read once', (t) => {
  const session = arrivingAt(t, { type: 'navigate', referrer: 'https://scan.example/webxr.html', entry: entered('') })
  assert.deepEqual(arrivalHere(), { type: 'navigate', referrer: '', fromHere: false })
  assert.equal(session.getItem(APP_ENTRY_KEY), '')
  assert.deepEqual(arrivalHere(), { type: 'navigate', referrer: 'https://scan.example/webxr.html', fromHere: false }, 'the next page is come to as it is')
})

test('an entry page reached by a link in the app, or from another site, is no return', (t) => {
  arrivingAt(t, { type: 'navigate', referrer: 'https://scan.example/webxr.html', entry: entered('https://scan.example/editor', true) })
  assert.deepEqual(arrivalHere(), { type: 'navigate', referrer: 'https://scan.example/editor', fromHere: true })
  arrivingAt(t, { type: 'navigate', referrer: 'https://scan.example/webxr.html', entry: entered('https://elsewhere.example/') })
  assert.equal(arrivalHere()!.referrer, 'https://elsewhere.example/')
})

test('a record is used only by the page the entry page led to, and only for a navigation', (t) => {
  for (const how of [
    { type: 'navigate', referrer: 'https://scan.example/editor' },
    { type: 'navigate', referrer: 'https://elsewhere.example/webxr.html' },
    { type: 'navigate', referrer: '' },
    { type: 'reload', referrer: 'https://scan.example/webxr.html' },
    { type: 'back_forward', referrer: 'https://scan.example/webxr.html' },
    { referrer: 'https://scan.example/webxr.html' },
  ]) {
    const session = arrivingAt(t, { ...how, entry: entered('') })
    assert.deepEqual(arrivalHere(), { type: how.type, referrer: how.referrer, fromHere: false }, JSON.stringify(how))
    assert.equal(session.getItem(APP_ENTRY_KEY), '', 'and not left for a later page')
  }
  for (const entry of ['not json', '{}', '{"page":"/webxr.html"}', '{"page":7,"arrival":{}}']) {
    const session = arrivingAt(t, { type: 'navigate', referrer: 'https://scan.example/webxr.html' })
    session.setItem(APP_ENTRY_KEY, entry)
    assert.equal(arrivalHere()!.referrer, 'https://scan.example/webxr.html', entry)
  }
})

test('coming back by an entry page counts as opening the app when it was typed, and not when it was a link in the app', async (t) => {
  for (const [entry, opened] of [[entered(''), true], [entered('https://scan.example/viewer.html', true), false], [entered('https://account.example/'), false]] as const) {
    const session = arrivingAt(t, { type: 'navigate', referrer: 'https://scan.example/webxr.html', entry })
    const { app, session: tab } = await left()
    assert.equal((await app.load(tab, { arrival: arrivalHere() })).opened, opened, JSON.stringify(entry))
    assert.equal(session.getItem(APP_ENTRY_KEY), '')
  }
})

// ── The entry pages' own record ──────────────────────────────────────────────

const entryPages = ['webxr.html', 'scanner.html', 'quest.html']

function snippetOf(name: string): string {
  const html = readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8')
  const found = html.match(/<script>\n(\s*\/\/ Writes down how this page was come to[\s\S]*?)<\/script>/)
  assert.ok(found, `${name} writes down how it was come to`)
  return found[1]!
}

/** An entry page's script, run in a browser page that has `path`, was come to as `how`. */
function runEntryPage(session: ReturnType<typeof storage>, path: string, how: { type?: string, referrer?: string, index?: number }) {
  vm.runInNewContext(snippetOf('webxr.html'), {
    URL,
    sessionStorage: session,
    performance: { getEntriesByType: () => how.type ? [{ type: how.type }] : [] },
    document: { referrer: how.referrer ?? '' },
    location: { origin: 'https://scan.example', pathname: path },
    window: { navigation: { currentEntry: { index: how.index ?? 0 } } },
  })
  return JSON.parse(session.getItem(APP_ENTRY_KEY)!) as unknown
}

test('the three entry pages carry the same script, with the key the app reads', () => {
  const snippets = entryPages.map(snippetOf)
  for (const snippet of snippets) assert.equal(snippet, snippets[0])
  assert.ok(snippets[0]!.includes(`'${APP_ENTRY_KEY}'`))
  // It runs ahead of the page's own forwarding.
  for (const name of entryPages) {
    const html = readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8')
    assert.ok(html.indexOf('// Writes down how this page was come to') < html.search(/location\.(replace|assign)\(/), name)
  }
})

test('an entry page writes down how it was come to, and what the app reads back is that', (t) => {
  const session = storage()
  assert.deepEqual(runEntryPage(session, '/webxr.html', { type: 'navigate' }), { page: '/webxr.html', arrival: { type: 'navigate', referrer: '', fromHere: false } })
  const put = globalsFor(t)
  put('performance', { getEntriesByType: () => [{ type: 'navigate' }] })
  put('document', { referrer: 'https://scan.example/webxr.html' })
  put('location', { origin: 'https://scan.example' })
  put('sessionStorage', session)
  assert.deepEqual(arrivalHere(), { type: 'navigate', referrer: '', fromHere: false })
})

test('an entry page reached from another keeps how the first was come to, and one left alone is not taken for it', () => {
  const session = storage()
  runEntryPage(session, '/quest.html', { type: 'navigate' })
  assert.deepEqual(runEntryPage(session, '/webxr.html', { type: 'navigate', referrer: 'https://scan.example/quest.html', index: 1 }), {
    page: '/webxr.html', arrival: { type: 'navigate', referrer: '', fromHere: false },
  })
  // A record left by a page that led nowhere: this one was typed, and says so.
  assert.deepEqual(runEntryPage(session, '/quest.html', { type: 'navigate' }), { page: '/quest.html', arrival: { type: 'navigate', referrer: '', fromHere: false } })
  // And one that was reached by a link in the app says that.
  assert.deepEqual(runEntryPage(session, '/webxr.html', { type: 'navigate', referrer: 'https://scan.example/viewer.html', index: 3 }), {
    page: '/webxr.html', arrival: { type: 'navigate', referrer: 'https://scan.example/viewer.html', fromHere: true },
  })
})

test('an entry page in a browser that blocks its storage still leads on', () => {
  const blocked = { getItem: (): string => { throw new Error('SecurityError') }, setItem: (): void => { throw new Error('SecurityError') } }
  assert.doesNotThrow(() => vm.runInNewContext(snippetOf('scanner.html'), {
    URL, sessionStorage: blocked, performance: { getEntriesByType: () => [] }, document: { referrer: '' }, location: { origin: 'https://scan.example', pathname: '/scanner.html' }, window: {},
  }))
})

// ── A sign-in in a new tab ───────────────────────────────────────────────────

test('the tab that opens a sign-in in a new one is not left marked as going to sign in, and the new one has the mark', (t) => {
  const put = globalsFor(t)
  const session = storage()
  put('sessionStorage', session)
  const win = opening(t)
  const copied: Array<string | null> = []
  const open = (globalThis as unknown as { window: { open: (...args: unknown[]) => unknown } }).window.open
  ;(globalThis as unknown as { window: { open: (...args: unknown[]) => unknown } }).window.open = (...args) => {
    copied.push(session.getItem(APP_SIGN_IN_KEY))
    return open(...args)
  }
  // Marked as the click is taken, ahead of the link's own handler: that is what the new tab starts with.
  session.setItem(APP_SIGN_IN_KEY, String(1_000))
  link('noopener').click()
  assert.deepEqual(copied, ['1000'], 'the new tab is opened with it')
  assert.equal(session.getItem(APP_SIGN_IN_KEY), '', 'this tab stays')
  assert.equal(win.tab.location.href, 'https://account.example/')
})
