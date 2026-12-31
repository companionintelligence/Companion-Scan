/**
 * How the pages wire the kept camera frames: the scanner's mount and the editor's (src/ui/keyframe-consent-ui.ts), over
 * the real store (src/capture/held-frames.ts) in a small IndexedDB, and what each then shows. What the store itself does
 * is held by wp-held-frames.test.ts; here it is which page sends, when it tries, what it deletes and what it says.
 *
 * This page belongs to the run of the app named RUN (src/shared/app-launch.ts reads that once, so one answer serves the
 * whole file): a frame kept under another name is from before the app was opened.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-held-frames-mount.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FakeIndexedDB } from './support/fake-indexeddb.ts'
import { FakeWindow, type FakeElement } from './support/fake-event-dom.ts'
import { forgetFramesFromBeforeLaunch, HELD_FRAMES_RETRY_MS, indexedDbHeldStore, MAX_HELD_FRAMES } from '../../../src/capture/held-frames.ts'
import { KEYFRAME_CONSENT_COPY, KEYFRAME_CONSENT_COPY_VERSION, KeyframeConsent, KeyframeSessionLedger } from '../../../src/capture/keyframe-consent.ts'
import { KeyframeConsentController, type StreamerPort } from '../../../src/capture/keyframe-consent-controller.ts'
import { SignInRequiredError } from '../../../src/capture/keyframes.ts'
import { mountConsentRow, mountKeptFrames, mountKeyframeFrames } from '../../../src/ui/keyframe-consent-ui.ts'
import { sayFramesFromBeforeLaunch, showQueueNotice } from '../../../src/ui/queue-notice.ts'
import { startFailedNotice, startRefusedNotice } from '../../../src/ui/stream-status.ts'
import { MAX_HELD_AGE_MS, RETRY_HELD_EVENT, indexedDbQueueStore } from '../../../src/page-upload-queue.ts'
import { SCAN_SERVER_CHANGE_EVENT } from '../../../src/shared/api-base.ts'
import { APP_RUN_ID_KEY, APP_RUN_SESSION_KEY, HELD_FRAMES_DB_NAME, KEYFRAME_CONSENT_KEY, OFFLINE_QUEUE_DB_NAME, UNSAID_DELETED_FRAMES_KEY } from '../../../src/shared/storage-keys.ts'

const ORIGIN = 'https://scan.example'
const RUN = 'run-now'

function memory() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  }
}

const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
const local = memory()
const session = memory()
session.setItem(APP_RUN_SESSION_KEY, '1')
local.setItem(APP_RUN_ID_KEY, RUN)
const location = { origin: ORIGIN, host: 'scan.example', pathname: '/viewer.html', search: '' }
const listeners = new Map<string, Array<(event: unknown) => void>>()
const intervals: Array<[() => void, number]> = []
const idb = new FakeIndexedDB()
put('localStorage', local)
put('sessionStorage', session)
put('location', location)
put('indexedDB', idb.factory)
put('addEventListener', (type: string, listener: (event: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener]))
// Kept, not run: a real one would keep the test process alive.
put('setInterval', (fn: () => void, ms: number) => intervals.push([fn, ms]))

const server = { status: 200, sent: [] as string[], signals: [] as AbortSignal[], gate: null as Promise<void> | null }
put('fetch', async (url: string, init: RequestInit) => {
  // Who is signed in is asked before anything is sent: nobody, on a server with no accounts.
  if (url === '/authenticate/whoami?optional=1') return new Response(null, { status: 204 })
  if (url === '/authenticate/status') return Response.json({ enabled: false })
  server.sent.push(url)
  server.signals.push(init.signal!)
  if (server.gate) await server.gate
  return new Response('{}', { status: server.status })
})

const store = indexedDbHeldStore()
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 30))
const emit = (type: string, event: unknown = {}) => { for (const listener of listeners.get(type) ?? []) listener(event) }
const answer = (state: 'granted' | 'withdrawn' | 'unset') => {
  if (state === 'unset') return local.removeItem(KEYFRAME_CONSENT_KEY)
  local.setItem(KEYFRAME_CONSENT_KEY, JSON.stringify({ state, at: '2026-12-12T00:00:00.000Z', copyVersion: KEYFRAME_CONSENT_COPY_VERSION, server: ORIGIN }))
}

/** A frame kept `age` milliseconds ago, in this run of the app or in another. */
async function keep(index: number, { run = RUN, age = 0 } = {}): Promise<void> {
  await store.put({ id: `${Date.now() - age}|frame|sess-a.${index}|${run}|${ORIGIN}`, sessionId: 'sess-a', index, image: new TextEncoder().encode('jpeg').buffer as ArrayBuffer, meta: JSON.stringify({ index }) })
}

/** An empty store, a server that takes what it is sent, the yes given, and nothing listening. */
async function fresh(): Promise<void> {
  for (const id of await store.keys()) await store.delete(id)
  server.status = 200
  server.sent = []
  server.signals = []
  server.gate = null
  location.origin = ORIGIN
  listeners.clear()
  intervals.length = 0
  answer('granted')
}

/** A document with what the notices write into: the scanner's start screen and status line, or neither (the editor). */
function dom(t: { after(fn: () => void): void }, page: 'scanner' | 'editor' = 'scanner') {
  const { document } = new FakeWindow()
  const add = (id: string, parent: FakeElement = document.body): FakeElement => {
    const element = document.createElement('div')
    element.id = id
    parent.append(element)
    return element
  }
  if (page === 'scanner') {
    add('upload-video-progress', add('start-screen'))
    add('status-text')
  }
  const footer = add('footer')
  put('document', document)
  t.after(() => { delete (globalThis as { document?: unknown }).document })
  const byId = (id: string): FakeElement | null => document.getElementById(id)
  return { document, footer, byId, text: (id: string) => byId(id)?.textContent }
}

function streamer() {
  const heard = { sent: [] as Array<Record<string, number>>, waiting: [] as Array<Record<string, number>>, retried: [] as boolean[] }
  const port: StreamerPort = {
    active: false,
    isTransitioning: false,
    start: async () => {},
    abandon: async () => {},
    heldSent: (bySession) => heard.sent.push({ ...bySession }),
    heldWaiting: (bySession) => heard.waiting.push({ ...bySession }),
    retryNow: (serverChanged = false) => heard.retried.push(serverChanged),
  }
  return { port, heard }
}

const scanner = (port: StreamerPort, readOnly = false, footer: FakeElement | null = null) =>
  mountKeyframeFrames({ streamer: port, footer: footer as unknown as HTMLElement | null, readOnly, finalizePayload: () => ({}), canStreamNow: () => false })

/** A store as slow as a phone's can be: every opening of it takes a moment. */
function slowStore(t: { after(fn: () => void): void }): void {
  const open = idb.factory.open
  idb.factory.open = (name: string, version: number) => {
    const request = open(name, version)
    let handler: (() => void) | null = null
    Object.defineProperty(request, 'onsuccess', { configurable: true, get: () => handler && (() => setTimeout(handler!, 2)), set: (fn: () => void) => { handler = fn } })
    return request
  }
  t.after(() => { idb.factory.open = open })
}

async function until(holds: () => boolean | Promise<boolean>): Promise<void> {
  for (let turn = 0; turn < 500 && !await holds(); turn++) await new Promise((resolve) => setTimeout(resolve, 2))
  assert.ok(await holds())
}

// First in the file: the deletion at a page's start happens once a page.
test('frames of an earlier run are deleted as a page starts, and one line says how many', async (t) => {
  const page = dom(t)
  await fresh()
  for (let i = 0; i < 30; i++) await keep(i, { run: 'run-before' })
  await keep(30)
  // And one an earlier build left in the offline queue, under the id it gave then.
  await indexedDbQueueStore().put({ id: '1-old', url: `${ORIGIN}/sessions/sess-0/keyframes`, method: 'POST', headers: [], attempts: 0, body: new ArrayBuffer(1) })
  const said: string[] = []
  let line = ''
  Object.defineProperty(page.byId('status-text')!, 'textContent', { get: () => line, set: (value: string) => { line = value; said.push(value) } })
  slowStore(t)
  // As in main(): the page's own deletion first, and the mount while it is still going, as its send then starts.
  const forgotten = forgetFramesFromBeforeLaunch()
  void forgotten.then(sayFramesFromBeforeLaunch)
  await until(async () => (await store.keys()).length < 31)
  const { port, heard } = streamer()
  scanner(port)
  assert.equal(await forgotten, 31)
  await until(async () => (await store.keys()).length === 0)
  await settle()
  assert.deepEqual(await indexedDbQueueStore().keys(), [])
  assert.deepEqual(said.filter((words) => words.startsWith('Deleted')), ['Deleted 31 camera frames not sent before the app closed.'])
  assert.deepEqual(server.sent, ['/sessions/sess-a/keyframes'])
  assert.deepEqual(heard.sent, [{ 'sess-a': 1 }])
})

test('Home can report a deletion before the camera status line has mounted', (t) => {
  t.after(() => { local.removeItem(UNSAID_DELETED_FRAMES_KEY) })
  const page = dom(t)
  page.byId('status-text')!.remove()
  assert.equal(page.byId('status-text'), null)
  sayFramesFromBeforeLaunch(2)
  assert.equal(page.text('upload-video-progress'), 'Deleted 2 camera frames not sent before the app closed.')
  assert.equal(local.getItem(UNSAID_DELETED_FRAMES_KEY), null)
  const again = dom(t)
  sayFramesFromBeforeLaunch(0)
  assert.ok(!again.text('upload-video-progress'))
})

test('a page with no line to say a deletion on keeps the count, and the next one that has one says it once', (t) => {
  const editor = dom(t, 'editor')
  sayFramesFromBeforeLaunch(2)
  sayFramesFromBeforeLaunch(0)
  sayFramesFromBeforeLaunch(1)
  assert.equal(local.getItem(UNSAID_DELETED_FRAMES_KEY), '3')
  assert.equal(editor.byId('status-text'), null)
  const page = dom(t)
  sayFramesFromBeforeLaunch(1)
  const line = 'Deleted 4 camera frames not sent before the app closed.'
  assert.deepEqual([page.text('status-text'), page.text('upload-video-progress')], [line, line])
  assert.equal(local.getItem(UNSAID_DELETED_FRAMES_KEY), null)
  // Said once: a later page with none of its own has nothing to say.
  const again = dom(t)
  sayFramesFromBeforeLaunch(0)
  assert.ok(!again.text('status-text'))
})

test('the scanner sends what this run of the app kept, and deletes unsent what an earlier one did', async () => {
  await fresh()
  await keep(0, { run: 'run-before' })
  await keep(1)
  const { port, heard } = streamer()
  scanner(port)
  await settle()
  assert.deepEqual(server.sent, ['/sessions/sess-a/keyframes'])
  assert.deepEqual(await store.keys(), [])
  assert.ok(port.held, 'the streamer has somewhere to keep what it cannot send')
  assert.deepEqual(heard.sent, [{ 'sess-a': 1 }], 'the streamer counts it as sent')
})

test('the scanner tries again when the network or the person is back, when another server is set, and every minute', async () => {
  await fresh()
  server.status = 401
  await keep(0)
  const { port, heard } = streamer()
  scanner(port)
  await settle()
  assert.equal(server.sent.length, 1)
  assert.deepEqual(heard.waiting.at(-1), { 'sess-a': 1 })

  const minute = intervals.find(([, ms]) => ms === HELD_FRAMES_RETRY_MS)
  assert.ok(minute, 'a try every minute')
  const tries: Array<[string, () => void]> = [
    ['online', () => emit('online')],
    ['retry', () => emit(RETRY_HELD_EVENT)],
    ['the minute', minute[0]],
  ]
  for (const [name, fire] of tries) {
    const before = server.sent.length
    fire()
    await settle()
    assert.equal(server.sent.length, before + 1, name)
  }
  assert.deepEqual(heard.retried, [false, false], 'the next frame goes at once after the network or a sign-in')

  // Another server: the frame stays for the one it was taken for, and the streamer asks the new one at once.
  location.origin = 'https://other.example'
  const before = server.sent.length
  emit(SCAN_SERVER_CHANGE_EVENT)
  await settle()
  assert.equal(server.sent.length, before)
  assert.equal(heard.retried.at(-1), true)
  assert.equal((await store.keys()).length, 1)

  // Set back to it, the yes given for it counts again and the frame goes to it.
  location.origin = ORIGIN
  server.status = 200
  emit(SCAN_SERVER_CHANGE_EVENT)
  await settle()
  assert.equal(server.sent.at(-1), '/sessions/sess-a/keyframes')
  assert.deepEqual(await store.keys(), [])
  assert.deepEqual(heard.waiting.at(-1), {})
})

test('a read-only page sends nothing, deletes nothing and gives the streamer nowhere to keep', async () => {
  await fresh()
  await keep(0, { run: 'run-before' })
  await keep(1)
  const { port } = streamer()
  scanner(port, true)
  await settle()
  emit('online')
  emit(RETRY_HELD_EVENT)
  await settle()
  assert.deepEqual(server.sent, [])
  assert.equal((await store.keys()).length, 2)
  assert.equal(port.held, undefined)
})

test('a page that opened in Local mode starts sending and keeping once it connects its first server', async (t) => {
  const page = dom(t)
  await fresh()
  await keep(0)
  const { port } = streamer()
  let local = true
  let starts = 0
  port.start = async () => { starts += 1 }
  const frames = mountKeyframeFrames({
    streamer: port,
    get footer() { return local ? null : page.footer as unknown as HTMLElement },
    get readOnly() { return local },
    finalizePayload: () => ({}),
    canStreamNow: () => true,
  })
  await settle()
  assert.equal(frames.autoStart(), false, 'Local mode sends nothing, whatever was answered for a server')
  assert.deepEqual([server.sent, port.held, page.byId('keyframe-consent-switch')], [[], undefined, null])

  local = false
  emit(SCAN_SERVER_CHANGE_EVENT)
  await settle()
  assert.ok(port.held, 'the streamer has somewhere to keep what it cannot send')
  assert.deepEqual(server.sent, ['/sessions/sess-a/keyframes'])
  assert.equal(page.byId('keyframe-consent-switch')!.getAttribute('aria-checked'), 'true')
  assert.equal(frames.autoStart(), true)
  assert.equal(starts, 1)

  // A later change of server mounts nothing twice.
  const { held } = port
  const timers = intervals.length
  emit(SCAN_SERVER_CHANGE_EVENT)
  await settle()
  assert.equal(port.held, held)
  assert.equal(intervals.length, timers)
  assert.equal(page.footer.children.length, 1)
})

test('the editor sends what is kept with the yes, and nothing without it', async () => {
  await fresh()
  answer('unset')
  await keep(0)
  mountKeptFrames()
  await settle()
  assert.deepEqual(server.sent, [])
  answer('granted')
  emit('storage', { key: KEYFRAME_CONSENT_KEY })
  emit(RETRY_HELD_EVENT)
  await settle()
  assert.deepEqual(server.sent, ['/sessions/sess-a/keyframes'])
  assert.deepEqual(await store.keys(), [])
})

test('a yes withdrawn in another tab stops the editor at once: the upload is cancelled, what is kept deleted, the banner gone', async (t) => {
  const page = dom(t, 'editor')
  await fresh()
  server.status = 401
  await keep(0)
  mountKeptFrames()
  await settle()
  assert.match(page.text('queue-held-banner')!, /^1 camera frame is waiting on this device: the server asked you to sign in\./)

  // The next try is answered late, and the yes is withdrawn while it waits.
  let answerIt!: () => void
  server.gate = new Promise<void>((resolve) => { answerIt = resolve })
  server.status = 200
  emit(RETRY_HELD_EVENT)
  await settle()
  answer('withdrawn')
  emit('storage', { key: KEYFRAME_CONSENT_KEY })
  await settle()
  assert.equal(server.signals.at(-1)!.aborted, true)
  assert.deepEqual(await store.keys(), [])
  assert.equal(page.byId('queue-held-banner'), null)
  answerIt()
  await settle()
})

test('what a refused pass says: the row, the banner on the start screen and the status line; and what turning it off says', async (t) => {
  const page = dom(t)
  await fresh()
  server.status = 401
  await keep(0)
  const frames = scanner(streamer().port, false, page.footer)
  await settle()
  const kept = '1 frame is waiting, deleted unsent the next time you open the app.'
  assert.equal(page.text('keyframe-consent-status'), `On. Not sending right now. ${kept}`)
  assert.match(page.text('queue-held-banner')!, /^1 camera frame is waiting on this device: the server asked you to sign in\./)
  assert.equal(page.byId('queue-held-banner')!.parentElement!.id, 'start-screen')
  assert.equal(page.text('status-text'), 'The server asked you to sign in\n• Camera frames are kept while the app stays open')

  frames.onStatus({ active: false, sessionId: null, sent: 0, queued: 0, skipped: 0, failed: 0, offline: false, signInNeeded: true })
  assert.equal(page.text('keyframe-consent-status'), `On. Not sending: sign in to send camera frames. ${kept}`)

  page.byId('keyframe-consent-switch')!.click()
  await settle()
  assert.deepEqual(await store.keys(), [])
  assert.equal(page.text('keyframe-consent-result'), `${KEYFRAME_CONSENT_COPY.stopped} 1 camera frame still waiting on this phone was deleted, unsent.`)
  assert.equal(page.byId('queue-held-banner'), null)
})

test('"Delete frames this phone sent" asks with the number of frames still waiting here', async (t) => {
  const page = dom(t)
  await fresh()
  server.status = 401
  await keep(0)
  await keep(1)
  const asked: string[] = []
  put('confirm', (text: string) => { asked.push(text); return false })
  t.after(() => { delete (globalThis as { confirm?: unknown }).confirm })
  const frames = scanner(streamer().port, false, page.footer)
  await settle()
  frames.noteSession('sess-11111111-1111-4111-8111-111111111111')
  page.byId('keyframe-consent-delete')!.click()
  await settle()
  assert.match(asked[0]!, / The 2 camera frames still waiting on this phone are deleted too, unsent\.$/)
  assert.equal((await store.keys()).length, 2, 'a no deletes nothing')
})

test('Delete photos this phone sent, from Settings on Home, deletes the photos still waiting here first', async () => {
  await fresh()
  // A second copy of the module: no scanner has mounted in it, as on Home.
  const home = '../../../src/ui/keyframe-consent-ui.ts?home'
  const { settingsPhotos } = await import(home) as typeof import('../../../src/ui/keyframe-consent-ui.ts')
  const ledger = new KeyframeSessionLedger()
  ledger.remove(ledger.ids())
  await keep(0)
  await keep(1)
  await settingsPhotos().deleteSent()
  assert.equal((await store.keys()).length, 2, 'with no walk to name, Settings asked nothing and deletes nothing')

  ledger.add('sess-11111111-1111-4111-8111-111111111111')
  let waiting: number | undefined
  const { fetch } = globalThis
  put('fetch', async () => {
    waiting = (await store.keys()).length
    return Response.json({ ok: true, scans: [] })
  })
  try {
    assert.equal(
      await settingsPhotos().deleteSent(),
      'Deleted the frames and saved scans from 1 scan session on your server. 2 camera frames still waiting on this phone were deleted, unsent.',
    )
  } finally {
    put('fetch', fetch)
  }
  assert.equal(waiting, 0, 'before the server is asked, so that none is sent once it has deleted the rest')
})

test('frames that are given up are said, on the start screen too', async (t) => {
  const page = dom(t)
  const said = () => [page.text('status-text'), page.text('upload-video-progress')]
  const run = async (frames: () => Promise<void>, status = 200) => {
    await fresh()
    server.status = status
    await frames()
    scanner(streamer().port)
    await settle()
  }
  await run(() => keep(0), 400)
  assert.deepEqual(said(), Array(2).fill('The server did not accept 1 camera frame.'))
  await run(() => keep(0, { age: MAX_HELD_AGE_MS + 1000 }))
  assert.deepEqual(said(), Array(2).fill('Dropped 1 camera frame — it waited 30 days to be sent.'))
  await run(async () => { await keep(0, { run: 'run-before' }); await keep(1, { run: 'run-before' }) })
  assert.deepEqual(said(), Array(2).fill('Deleted 2 camera frames not sent before the app closed.'))
})

test('a device that keeps no more says so', async (t) => {
  const page = dom(t)
  await fresh()
  answer('unset')
  for (let i = 0; i < MAX_HELD_FRAMES; i++) await keep(i)
  const { port } = streamer()
  scanner(port)
  await settle()
  assert.equal(await port.held!.holdFrame({ sessionId: 'sess-a', index: MAX_HELD_FRAMES, image: new Blob(['jpeg']), meta: {} }), 'full')
  assert.equal(page.text('status-text'), 'This device keeps no more camera frames\n• New ones are not kept until these are sent')
})

test('photos turned off in Settings on Home are deleted there, whoever they were kept for: nobody is signed in', async () => {
  await fresh()
  // A second copy of the module: no scanner has mounted in it, as on Home.
  const home = '../../../src/ui/keyframe-consent-ui.ts?home'
  const { settingsPhotos } = await import(home) as typeof import('../../../src/ui/keyframe-consent-ui.ts')
  await keep(0)
  await store.put({ id: `${Date.now()}|frame|sess-b.0|${RUN}|${ORIGIN}|${encodeURIComponent('["anna",null]')}`, sessionId: 'sess-b', index: 0, image: new ArrayBuffer(4), meta: '{}' })
  await settingsPhotos().set(true)
  assert.equal((await store.keys()).length, 2)
  // A server with accounts, and nobody signed in to it.
  const { fetch } = globalThis
  put('fetch', async (url: string) => url === '/authenticate/status' ? Response.json({ enabled: true }) : new Response(null, { status: 204 }))
  try {
    await settingsPhotos().set(false)
  } finally {
    put('fetch', fetch)
  }
  assert.deepEqual(await store.keys(), [])
})

test('"Delete photos this phone sent" in Settings on Home deletes those that still wait too, and says so', async (t) => {
  await fresh()
  const home = '../../../src/ui/keyframe-consent-ui.ts?home'
  const { settingsPhotos } = await import(home) as typeof import('../../../src/ui/keyframe-consent-ui.ts')
  const ledger = new KeyframeSessionLedger()
  const walk = 'sess-11111111-1111-4111-8111-111111111111'
  t.after(() => ledger.remove([walk]))
  await keep(0)
  await keep(1)
  answer('granted')
  ledger.add(walk)
  const said = await settingsPhotos().deleteSent()
  assert.deepEqual(await store.keys(), [])
  assert.match(said, /^Deleted the frames .*from 1 scan session on your server\./)
  assert.match(said, / 2 camera frames still waiting on this phone were deleted, unsent\.$/)
})

test('the sign-in link over the editor opens a tab that starts with this run', (t) => {
  const page = dom(t, 'editor')
  const tab = { opener: {} as unknown, location: { href: '' } }
  const calls: unknown[][] = []
  put('window', { open: (...args: unknown[]) => { calls.push(args); return tab } })
  t.after(() => { delete (globalThis as { window?: unknown }).window })
  showQueueNotice({ type: 'offline-held', count: 1, what: '1 scan upload', here: 1, elsewhere: [], added: true })
  page.document.body.findAll((element) => element.tagName === 'A')[0]!.click()
  assert.deepEqual(calls, [['', '_blank']])
  assert.equal(tab.opener, null)
  assert.match(tab.location.href, /\/authenticate\/oidc\?/)
  showQueueNotice({ type: 'offline-held', count: 0 })
})

test('the words for the stream: a refused start and a start that failed', () => {
  assert.equal(startRefusedNotice({ startRefused: true }), '⚠ Camera frames are not being sent\n• Sign in, then turn on Photos for 3D under More')
  assert.equal(startRefusedNotice({}), null, 'a stop after refused frames')
  assert.equal(startFailedNotice(new SignInRequiredError(401)), null, 'not a server that is down')
  assert.equal(startFailedNotice(new Error('POST /sessions → 500')), '✕ Streaming failed\n• Is the server up?')
  // A login in front of the server, whose answer a phone's page can't read.
  assert.equal(startFailedNotice(new TypeError('Failed to fetch'), true), startRefusedNotice({ startRefused: true }))
})

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

test('source shape: every page of the app deletes what was kept before the app was opened as it starts', () => {
  const main = read('src/main.ts')
  const body = main.slice(main.indexOf('async function main() {'))
  const forgets = body.search(/^  void forgetFramesFromBeforeLaunch\(\)\.then\(sayFramesFromBeforeLaunch\)$/m)
  // Before the first thing main() waits for, so that no failure and no early return of the boot comes first.
  assert.ok(forgets > 0 && forgets < body.search(/^ +(?!\/\/|\*).*\bawait /m), 'the scanner, before it waits for anything')
  assert.match(read('src/viewer/viewer.ts'), /^void forgetFramesFromBeforeLaunch\(\)\.then\(sayFramesFromBeforeLaunch\)\nmountKeptFrames\(\)$/m, 'and the editor')
  // These two hold the app open too (src/shared/app-launch.ts).
  for (const page of ['src/agents/agents-page.ts', 'src/viewer/xr-world.ts']) {
    assert.match(read(page), /^void forgetFramesFromBeforeLaunch\(\)\.then\(sayFramesFromBeforeLaunch\)$/m, page)
  }
})

test('source shape: the scanner says what is not sent, and what waits', () => {
  const main = read('src/main.ts')
  const handler = main.slice(main.indexOf('kfStreamer.onStatus = (s) => {'), main.indexOf('kfStreamer.onSessionId = '))
  assert.match(handler, /const refused = startRefusedNotice\(s\)\n +if \(refused\) overlay\.setStatus\(refused, 'sticky'\)/)
  // More's Photos for 3D row says the rest: its line, redrawn on each status.
  assert.match(handler, /walkMore\?\.refresh\(\)/)
  assert.match(main, /const failed = startFailedNotice\(e, await loginAsks\(0\)\)\n +if \(failed\) overlay\.setStatus\(failed\)/)
  // What the page says after a save is written again once the stream has stopped: the stop keeps frames the first writing missed.
  const remember = main.slice(main.indexOf('function rememberSave('), main.indexOf('function closeWalk('))
  assert.match(remember, /held: keyframes\?\.waiting \?\? 0,/)
  // Home only once the stream has stopped (closeWalk waits for it, bounded). What the page says is written once more then.
  assert.match(main.slice(main.indexOf('function closeWalk('), main.indexOf('async function goHome(')), /draining = kfStreamer\.stop\([\s\S]*provider\.stop\(\)[\s\S]*await Promise\.race\(\[draining,[\s\S]*setTimeout\(resolve, 10_000\)/)
  assert.match(main.slice(main.indexOf('async function goHome('), main.indexOf('async function leaveSending(')), /await closeWalk\(end\)\n +remember\?\.\(\)\n/)
})

test('the row says kept frames are sending once the server takes them, and not over a standing sign-in before that', (t) => {
  const page = dom(t)
  answer('granted')
  const consent = new KeyframeConsent()
  const controller = new KeyframeConsentController({
    consent, ledger: new KeyframeSessionLedger(), streamer: streamer().port, finalizePayload: () => ({}), ask: async () => true,
    confirmDelete: () => true, readOnly: false, canStreamNow: () => false,
  })
  const row = mountConsentRow({ container: page.footer as unknown as HTMLElement, consent, ledger: new KeyframeSessionLedger(), controller, streaming: () => false }, page.document as unknown as Document)
  const said = () => page.footer.findAll((element) => element.getAttribute('aria-live') === 'polite')[0]!.textContent
  const signedOut = { active: false, sent: 0, skipped: 0, failed: 0, offline: false, signInNeeded: true }
  row.update(signedOut)
  row.setHeld(2, 'trying')
  assert.match(said(), /^On\. Not sending: sign in to send camera frames\./)
  row.setHeld(1, 'sending')
  assert.match(said(), /^On\. Sending the frames kept on this phone\./)
  row.setHeld(1)
  assert.match(said(), /^On\. Not sending: sign in/)
  row.update({ ...signedOut, signInNeeded: false })
  row.setHeld(1, 'trying')
  assert.match(said(), /^On\. Sending the frames kept on this phone\./)
})

test('while kept frames are sent, the row and the streamer hear after each one how many are taken and how many wait', async (t) => {
  const page = dom(t)
  await fresh()
  await keep(0)
  await keep(1)
  const real = globalThis.fetch
  t.after(() => { put('fetch', real) })
  const turns: Array<() => void> = []
  const holds = [0, 1].map(() => new Promise<void>((resolve) => turns.push(resolve)))
  let asked = 0
  put('fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('/authenticate/')) return real(url, init)
    server.sent.push(url)
    server.signals.push(init.signal!)
    await holds[asked++]
    return new Response('{}', { status: 200 })
  })
  const { port, heard } = streamer()
  const frames = scanner(port, false, page.footer)
  // Signed out as far as the stream knows: the row says so over a pass that has not been answered.
  frames.onStatus({ active: false, sessionId: null, sent: 0, queued: 0, skipped: 0, failed: 0, offline: false, signInNeeded: true })
  const row = () => page.text('keyframe-consent-status')
  await until(() => server.sent.length === 1)
  assert.match(row()!, /^On\. Not sending: sign in to send camera frames\. 2 frames are waiting/)
  assert.deepEqual(heard.waiting.at(-1), { 'sess-a': 2 })
  turns[0]!()
  await until(() => server.sent.length === 2)
  assert.match(row()!, /^On\. Sending the frames kept on this phone\. 1 frame is waiting/)
  assert.deepEqual(heard.waiting.at(-1), { 'sess-a': 1 })
  turns[1]!()
  await until(async () => (await store.keys()).length === 0)
  assert.deepEqual(heard.sent, [{ 'sess-a': 2 }])
})

test('what could not be deleted from one place does not hide what was deleted from the other', async (t) => {
  await fresh()
  await keep(0, { run: 'run-before' })
  await keep(1, { run: 'run-before' })
  await keep(2)
  const open = idb.factory.open
  idb.factory.open = (name: string, version: number) => {
    if (name === OFFLINE_QUEUE_DB_NAME) throw new Error('the queue would not open')
    return open(name, version)
  }
  const warn = console.warn
  console.warn = () => {}
  t.after(() => {
    idb.factory.open = open
    console.warn = warn
  })
  // A module of its own: a page deletes once.
  const page = await import('../../../src/capture/held-frames.ts?queue-blocked' as string) as typeof import('../../../src/capture/held-frames.ts')
  assert.equal(await page.forgetFramesFromBeforeLaunch(), 2)
  assert.equal((await store.keys()).length, 1, 'the frame of this run stays')
})

// ── A write started as the page is left ──────────────────────────────────────────────────────────

/** How many transactions the store's connections have started, counted as they are asked for. */
function countTransactions(): { count: () => number } {
  let started = 0
  const seen = new WeakSet<object>()
  const watch = (): void => {
    for (const connection of idb.connections.get(HELD_FRAMES_DB_NAME) ?? []) {
      if (seen.has(connection)) continue
      seen.add(connection)
      const transaction = connection.transaction.bind(connection)
      connection.transaction = ((...args: Parameters<typeof transaction>) => { started++; return transaction(...args) }) as typeof connection.transaction
    }
  }
  return { count: () => { watch(); return started } }
}

const leftBehind = (id: string) => ({ id, sessionId: 'sess-a', index: 0, image: new Blob(['jpeg']), meta: JSON.stringify({ index: 0 }) })

test('a write can be started in the turn a page is left in, once the store has a connection open, and not before', async () => {
  await fresh()
  const own = indexedDbHeldStore(idb.factory as unknown as IDBFactory)
  const id = `${Date.now()}|frame|sess-a.0|${RUN}|${ORIGIN}`
  assert.equal(own.putNow!(leftBehind(id)), false, 'nothing is open yet, and opening is a wait')
  own.warm!()
  await settle()
  const transactions = countTransactions()
  assert.equal(transactions.count(), 0)
  assert.equal(own.putNow!(leftBehind(id)), true)
  assert.equal(transactions.count(), 1, 'the transaction was asked for in the same turn')
  await until(async () => (await own.keys()).includes(id))
  const kept = await own.get(id) as { image: Blob }
  assert.equal(await kept.image.text(), 'jpeg', 'the Blob came through the database as it went in')
})

test('one connection serves every call, and it is let go of when another page wants to change the database', async () => {
  await fresh()
  const open = idb.factory.open
  const opened: string[] = []
  idb.factory.open = (name: string, version: number) => { opened.push(name); return open(name, version) }
  try {
    const own = indexedDbHeldStore(idb.factory as unknown as IDBFactory)
    await own.keys()
    await own.put({ ...leftBehind(`${Date.now()}|frame|sess-a.1|${RUN}|${ORIGIN}`), index: 1 })
    await own.keys()
    assert.equal(opened.filter((name) => name === HELD_FRAMES_DB_NAME).length, 1, 'opened once')
    assert.equal(own.putNow!(leftBehind(`${Date.now()}|frame|sess-a.2|${RUN}|${ORIGIN}`)), true)

    for (const connection of idb.connections.get(HELD_FRAMES_DB_NAME) ?? []) connection.onversionchange?.({ oldVersion: 1, newVersion: 2 })
    assert.equal(own.putNow!(leftBehind(`${Date.now()}|frame|sess-a.3|${RUN}|${ORIGIN}`)), false, 'it let go, and there is nothing to write on')
    await own.keys()
    assert.equal(opened.filter((name) => name === HELD_FRAMES_DB_NAME).length, 2, 'the next call opens another')
    assert.equal(own.putNow!(leftBehind(`${Date.now()}|frame|sess-a.4|${RUN}|${ORIGIN}`)), true)
  } finally {
    idb.factory.open = open
  }
})

test('the scanner\'s store gets ready as the page does, and the page reads its run without waiting', () => {
  const ui = readFileSync(new URL('../../../src/ui/keyframe-consent-ui.ts', import.meta.url), 'utf8')
  assert.match(ui, /runNow: \(\) => appLaunchNow\(\)\?\.run\(\) \?\? null/)
  const held = readFileSync(new URL('../../../src/capture/held-frames.ts', import.meta.url), 'utf8')
  assert.match(held, /options\.store\.warm\?\.\(\)/)
})
