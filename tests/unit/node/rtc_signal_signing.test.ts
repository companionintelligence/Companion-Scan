/**
 * The live preview's signal sockets in a native shell (A-03): the phone's (src/rtc/broadcaster.ts) and the editor's
 * (src/viewer/livefeed.ts). A socket sends no header, so its URL is signed first with a URL token
 * (src/shared/url-token.ts), and the token takes a request to the server. The person can stop the stream, or close the
 * panel, while that request is out. Then no socket may open when the token comes, and of two connects made while it is
 * out, only the later one opens a socket. Storage, Capacitor, location, document, fetch and WebSocket are stand-ins, so
 * this runs in Node; the Playwright specs of the live preview run without a shell session, so their URLs are never
 * signed.
 *
 * Run: npm run test:shell-session
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { RtcBroadcaster } from '../../../src/rtc/broadcaster.ts'
import { LiveFeed } from '../../../src/viewer/livefeed.ts'
import { SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../../../src/shared/storage-keys.ts'

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

let servers = 0

/**
 * A signed-in Android shell (no Keychain plugin, so its session is read at once) on a server of its own, so no test
 * sees a token another was given. The server answers POST /authenticate/url-token only when the test says:
 * `release()` answers every ask made so far. `sockets` are the URLs of the sockets the page opened.
 */
function installShell() {
  const server = `https://rtc-${++servers}.example`
  const storage = new Map([[SCAN_SERVER_KEY, server], [SHELL_SESSION_KEY, 'session-token']])
  const sockets: string[] = []
  const held: Array<() => void> = []
  let minted = 0
  class CountingSocket {
    static readonly OPEN = 1
    readonly readyState = 0
    constructor(url: string) { sockets.push(url) }
    addEventListener(): void {}
    send(): void {}
    close(): void {}
  }
  const restores = [
    stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    }),
    stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} }),
    stubGlobal('location', { protocol: 'https:', host: 'localhost' }),
    // The editor's panel writes its status into the page; it has none here.
    stubGlobal('document', { getElementById: () => null }),
    stubGlobal('WebSocket', CountingSocket),
    stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = String(input)
      if (url !== `${server}/authenticate/url-token`) throw new Error(`unexpected request to ${url}`)
      await new Promise<void>((answer) => { held.push(answer) })
      return Response.json({ token: `t${++minted}`, expiresIn: 300 })
    }),
  ]
  return {
    signal: `${server.replace('https', 'wss')}/rtc-signal`,
    sockets,
    /** How many token asks wait for an answer. */
    waiting: () => held.length,
    release: () => { for (const answer of held.splice(0)) answer() },
    restore: () => restores.forEach((put) => put()),
  }
}

/** A canvas the phone streams from: its capture is a stream with no tracks. */
const canvas = { captureStream: () => ({ getTracks: () => [] }) } as unknown as HTMLCanvasElement

/** Lets the work a call started without awaiting it run on. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !done(); i++) await settle()
  assert.ok(done(), 'the page got there')
}

test('the phone stopped while its signal URL is signed opens no socket', async () => {
  const shell = installShell()
  try {
    const broadcaster = new RtcBroadcaster('room-1')
    const started = broadcaster.start(canvas)
    await until(() => shell.waiting() === 1)
    broadcaster.stop()
    shell.release()
    await started
    for (let i = 0; i < 5; i++) await settle()
    assert.deepEqual(shell.sockets, [])
  } finally {
    shell.restore()
  }
})

test('the phone started again while its signal URL is signed opens one socket, for the later start', async () => {
  const shell = installShell()
  try {
    const broadcaster = new RtcBroadcaster('room-1')
    const first = broadcaster.start(canvas)
    await until(() => shell.waiting() === 1)
    broadcaster.stop()
    const second = broadcaster.start(canvas)
    shell.release()
    await Promise.all([first, second])
    for (let i = 0; i < 5; i++) await settle()
    assert.deepEqual(shell.sockets, [`${shell.signal}?role=phone&room=room-1&token=t1`], 'the first start, running again by the time its token came, opened none')
    broadcaster.stop()
  } finally {
    shell.restore()
  }
})

test('the editor disconnected while its signal URL is signed opens no socket', async () => {
  const shell = installShell()
  try {
    const feed = new LiveFeed('room-2')
    feed.connect()
    await until(() => shell.waiting() === 1)
    feed.disconnect()
    shell.release()
    for (let i = 0; i < 5; i++) await settle()
    assert.deepEqual(shell.sockets, [])
  } finally {
    shell.restore()
  }
})

test('the editor connected again while its signal URL is signed opens one socket, for the later connect', async () => {
  const shell = installShell()
  try {
    const feed = new LiveFeed('room-3')
    feed.connect()
    await until(() => shell.waiting() === 1)
    feed.disconnect()
    feed.connect()
    shell.release()
    await until(() => shell.sockets.length > 0)
    for (let i = 0; i < 5; i++) await settle()
    assert.deepEqual(shell.sockets, [`${shell.signal}?role=viewer&room=room-3&token=t1`], 'the first connect, connected again by the time its token came, opened none')
    feed.disconnect()
  } finally {
    shell.restore()
  }
})
