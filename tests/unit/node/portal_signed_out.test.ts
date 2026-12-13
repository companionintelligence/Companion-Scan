/**
 * With no sign-in, the phone apps behave as they did before the Companion Portal's code sign-in, whatever the Portal can
 * or cannot do yet: a request to the Scan server goes as the page wrote it, with no Authorization header, no Portal is
 * asked anything, the Portal's Keychain item is not read, and no sign-in screen opens by itself. Web storage, the
 * Keychain, Capacitor and fetch are stand-ins, so this runs in Node.
 *
 * Alone in its file: installShellSession() wraps the page's fetch once per process.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/portal_signed_out.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { shellSessionToken } from '../../../src/shared/api-base.ts'
import { installShellSession } from '../../../src/shared/shell-sign-in.ts'
import type { KeychainPlugin } from '../../../src/shared/shell-session-store.ts'
import { PORTAL_SESSION_KEY, SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'
import { readAccountState } from '../../../src/ui/account-chip.ts'
import { resumePortalSignIn } from '../../../src/ui/portal-sign-in-dialog.ts'

const SCAN = 'https://scan.example.org'

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

test('never signed in: capture, upload and editor requests go as written, and nothing asks the person to sign in', async () => {
  const storage = new Map<string, string>([[SCAN_SERVER_KEY, SCAN]])
  const keychainCalls: string[] = []
  const keychain: KeychainPlugin = {
    get: async ({ key }) => { keychainCalls.push(`get ${key}`); return {} },
    set: async ({ key }) => { keychainCalls.push(`set ${key}`) },
    remove: async ({ key }) => { keychainCalls.push(`remove ${key}`) },
  }
  const portalRequests: unknown[] = []
  const sent: Array<{ input: string; init: RequestInit | undefined }> = []
  const restores = [
    stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    }),
    stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: {
        ScanKeychain: keychain,
        // The phone apps reach the Portal through this plugin: nothing may.
        CapacitorHttp: { request: async (call: unknown) => { portalRequests.push(call); throw new Error('no Portal here') } },
      },
    }),
    stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({ input: String(input), init })
      return new Response('{}', { status: String(input).endsWith('/authenticate/whoami') ? 404 : 200 })
    }),
  ]
  try {
    installShellSession(SCAN)

    const requests: Array<[string, RequestInit | undefined]> = [
      [`${SCAN}/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
      [`${SCAN}/upload-scan`, { method: 'POST', body: new FormData() }],
      [`${SCAN}/scans`, undefined],
      [`${SCAN}/worlds/default`, { method: 'PATCH', body: '{}' }],
    ]
    for (const [url, init] of requests) await fetch(url, init)
    assert.equal(sent.length, requests.length)
    for (const [index, [url, init]] of requests.entries()) {
      assert.equal(sent[index]!.input, url)
      assert.equal(sent[index]!.init, init, `${url} goes as the page wrote it: the same object, with nothing added`)
      assert.equal(new Headers(sent[index]!.init?.headers).get('Authorization'), null)
    }
    assert.equal(shellSessionToken(), null)

    // The account chip reads a server with sign-in off (a Scan server with no sign-in): hidden, so nothing is offered.
    assert.deepEqual(await readAccountState(), { state: 'hidden' })
    // No code was on screen, so no sign-in screen opens as the page loads.
    assert.equal(resumePortalSignIn(), false)

    assert.deepEqual(portalRequests, [], 'no Portal is asked anything')
    assert.ok(sent.every((request) => request.input.startsWith(`${SCAN}/`)), 'no other origin is asked anything')
    assert.equal(keychainCalls.includes(`get ${PORTAL_SESSION_KEY}`), false, 'the Portal sign-in is not looked for')
    assert.equal(keychainCalls.some((call) => call.startsWith('set ')), false)
  } finally {
    restores.forEach((put) => put())
  }
})
