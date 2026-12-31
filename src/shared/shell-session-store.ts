/**
 * Where a native shell keeps its Companion session token (A-03).
 *
 * On iOS the token is in the Keychain, through the app's ScanKeychain plugin (mobile/ios/App/App/ScanKeychainPlugin.swift).
 * It is readable after the phone's first unlock and bound to this phone
 * (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`). It is not in the web view's storage, and a backup carries the
 * Keychain item only encrypted to this phone: a backup restored to another iPhone holds no usable session, and the app
 * there asks the person to sign in. Restored to the same phone, the session comes back. The Keychain value keeps the
 * server that issued the session beside the token. A Keychain item outlives the app, so a session read back for any
 * other server (a reinstall that has not saved its server yet, say) is dropped, never sent.
 *
 * On Android the app's ScanKeystore plugin (ScanKeystorePlugin.java) seals the same value with a key of the Android
 * Keystore, in a file in the app's no-backup folder, as it does the Companion Portal sign-in (src/shared/portal-session.ts).
 * On a phone whose Keystore refuses the token it stays in localStorage under SHELL_SESSION_KEY, as Android builds before
 * this one kept every token, outside the app's backups (mobile/android, `allowBackup="false"`, tested in
 * tests/unit/node/mobile_shell_config.test.ts). In the desktop app the token stays in localStorage, as before.
 *
 * Both stores answer asynchronously, so a page reads its phone's store once ({@link loadShellSession}) and keeps the
 * session in memory, where the request wrappers in src/shared/shell-sign-in.ts read it. A build from before this kept the
 * token in localStorage. That first read moves it into the phone's store, then removes the old key. A move that fails
 * leaves the old key where it was, and it is still read, so nobody is signed out by it.
 */
import { stopNativeDeliveries } from './field-dispatch.ts'
import { forgetPlaceAccess } from './place-access.ts'
// portal-session.ts reads the Keychain through this file, too. Neither calls the other while it is being loaded.
import { keystore } from './portal-session.ts'
import { SHELL_SESSION_KEY } from './storage-keys.ts'

/** The ScanKeychain plugin's methods, as Capacitor exposes them to the web app. */
export interface KeychainPlugin {
  get(options: { key: string }): Promise<{ value?: string }>
  set(options: { key: string; value: string }): Promise<void>
  remove(options: { key: string }): Promise<void>
}

/** The session as the phone's store keeps it: the token, and the Scan server that issued it. */
interface KeptSession {
  server: string
  token: string
}

/** What this page has read from its phone's store. */
interface KeychainState {
  plugin: KeychainPlugin
  /** Settles once the read (and any move of an old token) is done. Never rejects. */
  ready: Promise<void>
  session: KeptSession | null
  /** The phone's store refused the token, so it is still read from localStorage. */
  legacy: boolean
}

/** How long one Keychain call may take before the page goes on without it, so a stuck plugin cannot hold every request. */
const KEYCHAIN_TIMEOUT_MS = 5_000

let state: KeychainState | null = null

/**
 * The Keychain plugin, or null outside the iOS app: the Android and desktop apps register none. The Portal sign-in keeps
 * its tokens in it too (src/shared/portal-session.ts), and in the Android app's ScanKeystore plugin there.
 */
export function keychain(): KeychainPlugin | null {
  const cap = (globalThis as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { ScanKeychain?: KeychainPlugin } }
  }).Capacitor
  if (cap?.isNativePlatform?.() !== true) return null
  return cap.Plugins?.ScanKeychain ?? null
}

/** The store a phone keeps the session in: the Keychain on iOS, the ScanKeystore plugin on Android. Null elsewhere. */
function phoneStore(): KeychainPlugin | null {
  return keychain() ?? keystore()
}

/** What this page has read from `plugin`, or null when it has not started reading it. */
function stateFor(plugin: KeychainPlugin): KeychainState | null {
  return state?.plugin === plugin ? state : null
}

/** Storage can be blocked (private windows, cleared site data). A blocked read is no token. */
function readWebStorage(): string | null {
  try {
    return globalThis.localStorage?.getItem(SHELL_SESSION_KEY) ?? null
  } catch {
    return null
  }
}

/** Returns false when the value was not written: storage is blocked, full, or absent. */
function writeWebStorage(value: string | null): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    if (value === null) storage.removeItem(SHELL_SESSION_KEY)
    else storage.setItem(SHELL_SESSION_KEY, value)
    return true
  } catch {
    return false
  }
}

/** `call`'s answer, or a rejection once KEYCHAIN_TIMEOUT_MS has passed without one. */
export function inTime<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The Keychain did not answer')), KEYCHAIN_TIMEOUT_MS)
  })
  return Promise.race([call, late]).finally(() => clearTimeout(timer))
}

function parseKept(value: string | undefined): KeptSession | null {
  if (!value) return null
  try {
    const kept = JSON.parse(value) as { server?: unknown; token?: unknown }
    return typeof kept.server === 'string' && typeof kept.token === 'string' && kept.token !== ''
      ? { server: kept.server, token: kept.token }
      : null
  } catch {
    return null
  }
}

async function writeKeychain(plugin: KeychainPlugin, session: KeptSession): Promise<boolean> {
  try {
    await inTime(plugin.set({ key: SHELL_SESSION_KEY, value: JSON.stringify(session) }))
    return true
  } catch {
    return false
  }
}

/**
 * The session token for `server`, or null: none kept, one kept for another server, or, on a phone, its store not read
 * yet on this page ({@link loadShellSession}). In the desktop app it is the localStorage token, read on every call.
 */
export function storedShellToken(server: string): string | null {
  const plugin = phoneStore()
  if (!plugin) return readWebStorage()
  const known = stateFor(plugin)
  if (!known) return null
  if (known.legacy) return readWebStorage()
  return known.session && known.session.server === server ? known.session.token : null
}

/**
 * Reads the phone's store, once per page, and moves an older build's localStorage token into it. `server` is the Scan
 * server the page talks to: the old token belongs to it, and a session the store kept for any other server is dropped.
 * An Android page that talks to no server reads and moves nothing: the session waits for a page that has one. A Keychain
 * item outlives the app, so iOS drops it then. Settles at once in the desktop app. Never rejects.
 */
export function loadShellSession(server: string): Promise<void> {
  const plugin = phoneStore()
  if (!plugin || (!server && !keychain())) return Promise.resolve()
  const known = stateFor(plugin)
  if (known) return known.ready
  const reading: KeychainState = { plugin, ready: Promise.resolve(), session: null, legacy: false }
  state = reading
  reading.ready = (async () => {
    let session: KeptSession | null = null
    try {
      session = parseKept((await inTime(plugin.get({ key: SHELL_SESSION_KEY })))?.value)
    } catch {
      // A store that cannot be read holds no session for this page. The person can sign in again.
    }
    const old = readWebStorage()
    if (old) {
      // Kept in web storage by an older build (where iOS backs it up), or by a phone whose store refused it. Moved, then
      // removed there.
      const moved = { server, token: old }
      if (!(await writeKeychain(plugin, moved))) {
        reading.legacy = true
        // Android: an earlier sign-in that is still sealed must not come back once this one has ended.
        if (session && !keychain()) await inTime(plugin.remove({ key: SHELL_SESSION_KEY })).catch(() => undefined)
        return
      }
      writeWebStorage(null)
      session = moved
    }
    if (session && session.server !== server) {
      session = null
      await inTime(plugin.remove({ key: SHELL_SESSION_KEY })).catch(() => undefined)
    }
    reading.session = session
  })()
  return reading.ready
}

/**
 * Keeps `token` as the session `server` issued. False when it was not kept. On iOS that is a Keychain that refused it:
 * the token is then not put in web storage instead, and the sign-in has not finished. On an Android phone whose Keystore
 * refuses it, web storage keeps it, as it did before the Keystore held it, and the next page tries the Keystore again.
 */
export async function keepShellSession(server: string, token: string): Promise<boolean> {
  const plugin = phoneStore()
  if (plugin) {
    await loadShellSession(server)
    const session = { server, token }
    if (await writeKeychain(plugin, session)) {
      forgetPlaceAccess()
      const known = stateFor(plugin)
      if (known) {
        known.session = session
        known.legacy = false
      }
      // An old token that could not be moved is replaced by this one.
      writeWebStorage(null)
      return true
    }
    if (keychain()) return false
  }
  if (!writeWebStorage(token)) return false
  forgetPlaceAccess()
  if (plugin) {
    const known = stateFor(plugin)
    if (known) {
      known.session = null
      known.legacy = true
    }
    // An earlier sign-in that is still sealed must not come back once this one has ended.
    await inTime(plugin.remove({ key: SHELL_SESSION_KEY })).catch(() => undefined)
  }
  // The ScanKeystore plugin stops Android's native delivery when the token it seals changes. A token in the WebView has no
  // such callback, and the delivery must also stop when no draft watcher is mounted.
  const stopped = stopNativeDeliveries()
  if (stopped) await stopped
  return true
}

/**
 * Forgets the session. With `token`, only while that is still the session kept, so a refusal of an older token never
 * erases a newer sign-in's. The web storage copy goes at once; what a phone's store keeps goes once the page has read it.
 */
export async function dropShellSession(token?: string): Promise<void> {
  const mine = (value: string | null | undefined) => token === undefined || value === token
  const previous = readWebStorage()
  if (mine(previous)) writeWebStorage(null)
  // Explicit logout already waits for cancellation. A refusal of a specific
  // token can also arrive outside that flow, including from a stale request.
  if (!keychain() && token !== undefined && previous === token) await stopNativeDeliveries()
  const plugin = phoneStore()
  if (!plugin) return
  const known = stateFor(plugin)
  if (known) {
    await known.ready
    if (!mine(known.session?.token)) return
    known.session = null
  } else if (token !== undefined) {
    // This page has not read the phone's store, so `token` was not read from it: what it holds is not known to be it.
    return
  }
  await inTime(plugin.remove({ key: SHELL_SESSION_KEY })).catch(() => undefined)
}
