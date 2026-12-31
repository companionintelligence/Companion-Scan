/**
 * A device's answer to "may this app send something of yours to that host?", kept in localStorage as JSON
 * `{ "host": string, "allowed": boolean }`: one answer for one host under one key. The basemap's question
 * ("show map tiles from this host?", ./basemap-layer.ts) was the first; the address question ("may the Scan server
 * look up the street address?", ./geocode-consent.ts) is the second, under its own key (wave 14, ticket 0004; F-08). An answer
 * belongs to the host it named: a different host is asked again.
 *
 * There is one answer on a page, whichever of its maps asked: a save tells the others (`onConsent`), so a no stops them all at
 * once. Nothing here throws: unreadable or blocked storage reads as no answer, and an answer storage refuses to keep (a
 * private window) is kept here until the page closes.
 */

/** What an answer needs of localStorage. */
export interface ConsentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** A device's answer for one host. */
export interface ConsentAnswer {
  host: string
  allowed: boolean
}

/** The answers storage refused to keep, by key. Each is newer than what storage still holds, so an old yes there never beats a no. */
const unkept = new Map<string, { storage: ConsentStorage | null; answer: ConsentAnswer }>()
const listeners = new Set<{ storage: ConsentStorage | null; key: string; heard: () => void }>()

/** The answer given under `key`, or null when there is none, it is unreadable, or storage is blocked. */
export function readConsent(storage: ConsentStorage | null, key: string): ConsentAnswer | null {
  const held = unkept.get(key)
  if (held && held.storage === storage) return held.answer
  try {
    const raw = storage?.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw) as { host?: unknown; allowed?: unknown } | null
    return typeof saved?.host === 'string' && typeof saved.allowed === 'boolean' ? { host: saved.host, allowed: saved.allowed } : null
  } catch {
    return null
  }
}

/** Saves the answer under `key` and tells whoever listens. Blocked storage (a private window) loses it: the page keeps it until it closes. */
export function writeConsent(storage: ConsentStorage | null, key: string, answer: ConsentAnswer): void {
  let kept = false
  try {
    storage?.setItem(key, JSON.stringify(answer))
    kept = storage !== null
  } catch { /* blocked or full */ }
  if (kept) unkept.delete(key)
  else unkept.set(key, { storage, answer })
  for (const listener of [...listeners]) if (listener.storage === storage && listener.key === key) listener.heard()
}

/** Calls `heard` after every answer saved under `key`, on this page or in another tab. Returns what stops it. */
export function onConsent(storage: ConsentStorage | null, key: string, heard: () => void): () => void {
  const listener = { storage, key, heard }
  const inAnotherTab = (event: StorageEvent): void => {
    if (event.key !== key) return
    // Storage has it, and it is newer than an answer this page could not keep.
    unkept.delete(key)
    heard()
  }
  listeners.add(listener)
  globalThis.addEventListener?.('storage', inAnotherTab)
  return () => {
    listeners.delete(listener)
    globalThis.removeEventListener?.('storage', inAnotherTab)
  }
}

/** localStorage, or null where reading it throws (blocked storage) or there is none (a test, a worker). */
export function browserConsentStorage(): ConsentStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}
