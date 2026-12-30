/**
 * A web page for the live preview's unit tests (tests/unit/node/live_room.test.ts, live_feed_panel.test.ts): on
 * scan.example with no session, so its signal URLs are not signed. Location, storage, document and WebSocket are
 * stand-ins, put back by `restore()`. `sockets` are the URLs of the sockets the page opened, and `connectButton` is the
 * Live view panel's Connect button as `document.getElementById` finds it.
 */
import assert from 'node:assert/strict'

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

export function installRtcPage() {
  const sockets: string[] = []
  const connectButton = { textContent: 'Connect' }
  class RecordingSocket {
    static readonly OPEN = 1
    readonly readyState = 0
    constructor(url: string) { sockets.push(url) }
    addEventListener(): void {}
    send(): void {}
    close(): void {}
  }
  const storage = new Map<string, string>()
  const restores = [
    stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    }),
    stubGlobal('location', { protocol: 'https:', host: 'scan.example', search: '' }),
    stubGlobal('document', { getElementById: (id: string) => (id === 'livefeed-connect-btn' ? connectButton : null) }),
    stubGlobal('WebSocket', RecordingSocket),
  ]
  return { sockets, connectButton, restore: () => restores.forEach((put) => put()) }
}

/** Lets the work a call started without awaiting it run on, until `done`. */
export async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(done(), 'the page got there')
}
