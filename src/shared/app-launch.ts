/**
 * Which run of the app this is. A camera frame kept on this device belongs to the run that captured it
 * (../capture/held-frames.ts): once the app has been opened again, it is deleted, unsent.
 *
 * The app is open while its scanner, editor, agent setup or VR editor is. Each of those pages holds APP_OPEN_LOCK,
 * shared, for as long as it is on screen: not while the browser keeps it in its back/forward cache, where a page that was
 * left still lives, and would otherwise keep the app open for ever. A page load opens the app when no other page holds
 * that lock and either its tab did not have it open already, or the person came back to it there: in a browser, an address
 * typed or a bookmark, in a tab that had gone somewhere else. So a reload, a sign-in that leaves and comes back, a step
 * between its own pages, and a second tab beside a running one do not open it. A browser that restores its tabs after
 * being quit restores their marks in sessionStorage with them and reloads them, so that does not either; nor does a link
 * on another site that opens the app in a tab that had it.
 *
 * The WebXR and headset entry pages (/webxr.html, /scanner.html, /quest.html) lead on to the scanner and hold nothing, but
 * each writes down how it was come to (APP_ENTRY_KEY): the scanner would otherwise see the entry page as the page that
 * led there, and an address typed for it as a step inside the app.
 *
 * A run is named, not timed: the page that opens the app writes a new name to localStorage, and a kept frame carries the
 * name there was when it was kept. So a device clock that is set back changes nothing.
 */
import { isNativeShell } from './api-base.ts'
import { APP_ENTRY_KEY, APP_RUN_ID_KEY, APP_RUN_SESSION_KEY, APP_SIGN_IN_KEY } from './storage-keys.ts'

/** The Web Lock every page of the app holds, shared. */
export const APP_OPEN_LOCK = 'companion-scan-app-open'

/** How long a sign-in may take and still be come back from. */
export const SIGN_IN_RETURN_MS = 60 * 60 * 1000

/** How the browser got to a page. */
export interface Arrival {
  /** The kind of navigation, where the browser says. */
  type?: string
  /** The page that led here: empty for an address typed or a bookmark. */
  referrer: string
  /** Whether the page before this one in the tab was one of this app's. */
  fromHere: boolean
}

export interface AppLaunch {
  /** True on the page load that opened the app. */
  opened: boolean
  /** The name of the run there is now. A frame kept under another is from before the app was last opened. */
  run: () => string
}

export interface LaunchDeps {
  session?: Pick<Storage, 'getItem' | 'setItem'>
  local?: Pick<Storage, 'getItem' | 'setItem'>
  locks?: Pick<LockManager, 'query' | 'request'>
  /** The page, for the moments it goes into the back/forward cache and comes out of it. */
  page?: { addEventListener: (type: 'pagehide' | 'pageshow', listener: (event: { persisted?: boolean }) => void) => void }
  /** A new run's name. It holds no "|", which separates the parts of a kept record's id. */
  name?: () => string
  /** Absent in an app's own window, which has no address to type and no bookmarks. */
  arrival?: Arrival
  now?: () => number
}

/** A blocked or full store keeps nothing: the page that opens the app still knows when it did. */
function read(storage: LaunchDeps['session'], key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(storage: LaunchDeps['session'], key: string, value: string): void {
  try {
    storage?.setItem(key, value)
  } catch { /* as above */ }
}

/**
 * Holds the app open for as long as the page is on screen. The browser lets go of a lock when its page is destroyed, but a
 * page that was left can live on, in the back/forward cache, for minutes: it lets go as the page goes into the cache, and
 * takes the lock again if the person comes back to it there.
 */
function holdOpen(locks: LaunchDeps['locks'], page: LaunchDeps['page']): void {
  if (!locks) return
  const releases: Array<() => void> = []
  let hidden = false
  const take = (): void => {
    locks.request(APP_OPEN_LOCK, { mode: 'shared' }, () => new Promise<void>((resolve) => {
      // The page went into the cache before the lock was granted: it holds nothing.
      if (hidden) resolve()
      else releases.push(resolve)
    })).catch(() => {})
  }
  take()
  page?.addEventListener('pagehide', () => {
    hidden = true
    for (const release of releases.splice(0)) release()
  })
  page?.addEventListener('pageshow', (event) => {
    if (!event.persisted) return
    hidden = false
    take()
  })
}

export async function readAppLaunch(deps: LaunchDeps): Promise<AppLaunch> {
  const marked = read(deps.session, APP_RUN_SESSION_KEY) !== null
  // Asked before this page takes its own hold.
  let others = false
  try {
    others = (await deps.locks?.query())?.held?.some((lock) => lock.name === APP_OPEN_LOCK) === true
  } catch { /* unknown: the tab's own mark decides */ }
  holdOpen(deps.locks, deps.page)
  write(deps.session, APP_RUN_SESSION_KEY, '1')
  // Read once: a sign-in excuses the page that comes back from it, and no later one.
  const left = Number(read(deps.session, APP_SIGN_IN_KEY) ?? '')
  if (left) write(deps.session, APP_SIGN_IN_KEY, '')
  const signingIn = left > 0 && (deps.now ?? Date.now)() - left < SIGN_IN_RETURN_MS
  const { arrival } = deps
  // The tab had the app, went elsewhere, and the person has come back to it by its address or a bookmark.
  const cameBack = arrival?.type === 'navigate' && !arrival.referrer && !arrival.fromHere && !signingIn
  const opened = !others && (!marked || cameBack)
  const named = opened ? (deps.name ?? newRunName)() : ''
  if (opened) write(deps.local, APP_RUN_ID_KEY, named)
  // Read each time it is asked: of two pages that open the app at once, the one that wrote last names the run for both.
  return { opened, run: () => read(deps.local, APP_RUN_ID_KEY) ?? named }
}

const newRunName = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

function storageNamed(name: 'sessionStorage' | 'localStorage'): Storage | undefined {
  try {
    return globalThis[name]
  } catch {
    return undefined
  }
}

/**
 * How an entry page was come to, as it wrote it down: `page` is the entry page's path, and `arrival` how it was reached,
 * or for an entry page reached from another (/quest.html's link to /webxr.html) how the first was.
 */
function readEntry(storage: LaunchDeps['session'], referrer: string): Arrival | undefined {
  const text = read(storage, APP_ENTRY_KEY)
  // Read once, and not left for a page that is not the one it led to.
  if (text !== null) write(storage, APP_ENTRY_KEY, '')
  try {
    const entry = JSON.parse(text || 'null') as { page?: unknown, arrival?: { type?: unknown, referrer?: unknown, fromHere?: unknown } } | null
    const from = new URL(referrer)
    // Only the page it forwarded to: a record left by an entry page that went nowhere says nothing of a later arrival.
    if (!entry?.arrival || typeof entry.page !== 'string' || from.pathname !== entry.page || from.origin !== globalThis.location?.origin) return undefined
    const { type, referrer: before, fromHere } = entry.arrival
    return { ...(typeof type === 'string' ? { type } : {}), referrer: typeof before === 'string' ? before : 'unknown', fromHere: fromHere !== false }
  } catch {
    return undefined
  }
}

/**
 * How this page was come to, in a browser. A page an entry page forwarded to was come to as the entry page was: that page
 * is the referrer, and the entry before it in the tab, whatever the person did to reach the entry page.
 */
export function arrivalHere(): Arrival | undefined {
  if (isNativeShell()) return undefined
  const entry = globalThis.performance?.getEntriesByType?.('navigation')[0] as { type?: string } | undefined
  const { navigation } = globalThis as { navigation?: { currentEntry?: { index: number } | null, activation?: { from?: unknown } | null } }
  const referrer = globalThis.document?.referrer ?? ''
  const forwarded = readEntry(storageNamed('sessionStorage'), referrer)
  if (forwarded && entry?.type === 'navigate') return forwarded
  // A navigation the browser says came from a page of ours is a step within the app, whatever the history holds: a bookmark
  // of the page on screen replaces its entry, and comes to index 0.
  return { type: entry?.type, referrer, fromHere: (navigation?.currentEntry?.index ?? 0) > 0 || navigation?.activation?.from != null }
}

/** Says that this tab is leaving to sign in, so that the page it comes back to does not open the app. */
export function leavingToSignIn(): void {
  write(storageNamed('sessionStorage'), APP_SIGN_IN_KEY, String(Date.now()))
}

let here: Promise<AppLaunch> | undefined
let known: AppLaunch | undefined

/**
 * This page's answer once it is worked out, and undefined before. For a page that is being left, which cannot wait for
 * `appLaunch()`: what it has to write it writes in the same turn (../capture/held-frames.ts).
 */
export function appLaunchNow(): AppLaunch | undefined {
  return known
}

/** This page's answer, worked out once, as it starts. */
export function appLaunch(): Promise<AppLaunch> {
  if (here) return here
  // Every link to the server's sign-in, those added later too: taken before the link's own handlers, one of which
  // copies this tab's sessionStorage into the tab it opens. Not a click with a key held down on a link that stays in this
  // tab: the browser opens that one in another tab or window, and this tab is not the one going to sign in.
  globalThis.document?.addEventListener?.('click', (event) => {
    const link = (event.target as Element | null)?.closest?.('a[href*="/authenticate/oidc"]') as HTMLAnchorElement | null | undefined
    if (!link) return
    const elsewhere = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
    if (elsewhere && link.target !== '_blank') return
    leavingToSignIn()
  }, true)
  return here = readAppLaunch({
    session: storageNamed('sessionStorage'),
    local: storageNamed('localStorage'),
    locks: globalThis.navigator?.locks,
    page: typeof globalThis.addEventListener === 'function' ? globalThis : undefined,
    arrival: arrivalHere(),
  }).then((launch) => (known = launch))
}

/**
 * For a link that opens a sign-in in a tab of its own. A tab opened from script, rather than by the link, starts with
 * this one's sessionStorage, which says the app is open: returning from the sign-in there does not open it again, even
 * where this tab has been let go of meanwhile. The new tab is given no way back to this one.
 */
export function keepRunInNewTab(link: HTMLAnchorElement): void {
  link.addEventListener('click', (event) => {
    if (event.defaultPrevented || link.target !== '_blank') return
    // Where no window comes back, the link opens one as it always did.
    const opened = globalThis.window?.open('', '_blank')
    if (!opened) return
    event.preventDefault()
    // The new tab has its own copy of the mark, taken as it opened: this one is not going to sign in.
    write(storageNamed('sessionStorage'), APP_SIGN_IN_KEY, '')
    opened.opener = null
    if (!link.rel.includes('noreferrer')) {
      opened.location.href = link.href
      return
    }
    // Followed from inside the new tab, so that "noreferrer" still holds: set from here, this page would be named.
    const through = opened.document.createElement('a')
    through.href = link.href
    through.rel = 'noreferrer'
    opened.document.body.append(through)
    through.click()
  })
}
