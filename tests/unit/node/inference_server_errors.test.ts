/**
 * How the server inference client names a failed /infer call (src/inference/server.ts).
 * A plain proxy 502 means it could not reach the server, which the person reads as
 * "Server unreachable", so it must come out as a network failure, not a generic
 * HTTP error.
 *
 * Run: npm run test:inference-errors
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inferViaServer } from '../../../src/inference/server.ts'
import { SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'

/** Answers every /infer request with the same status and body, and counts the attempts. */
function stubFetch(status: number, body: string) {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return new Response(body, { status })
  }) as typeof fetch
  return {
    calls: () => calls,
    restore: () => { globalThis.fetch = original },
  }
}

test('a 502 from the proxy is a network failure: retried, then reported as unreachable', async () => {
  const stub = stubFetch(502, 'Bad Gateway')
  try {
    await assert.rejects(inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'network')
      assert.equal((error as { status?: number }).status, 502)
      return true
    })
    assert.equal(stub.calls(), 3, 'three attempts, as for the other transient failures')
  } finally {
    stub.restore()
  }
})

test('an unusable model reply is not a network failure and does not keep Finish waiting on three identical photos', async () => {
  const stub = stubFetch(502, JSON.stringify({ code: 'invalid-reply', error: 'Recognition returned no usable answer.' }))
  try {
    await assert.rejects(inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), { code: 'invalid-reply', status: 502 })
    assert.equal(stub.calls(), 1)
  } finally {
    stub.restore()
  }
})

test('other failure statuses keep their own code and are not retried', async () => {
  const stub = stubFetch(400, JSON.stringify({ error: 'bad frame' }))
  try {
    await assert.rejects(inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'http')
      return true
    })
    assert.equal(stub.calls(), 1)
  } finally {
    stub.restore()
  }
})

test('a 404 is a site that runs no Scan server, as the public site is: said once and not retried', async () => {
  const stub = stubFetch(404, '<!doctype html><title>Not found</title>')
  try {
    await assert.rejects(inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), { code: 'no-server', status: 404 })
    assert.equal(stub.calls(), 1)
  } finally {
    stub.restore()
  }
})

test('a 405 is a site that runs no Scan server too, as Cloudflare Pages refuses a POST: said once and not retried', async () => {
  const stub = stubFetch(405, '')
  try {
    await assert.rejects(inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), { code: 'no-server', status: 405 })
    assert.equal(stub.calls(), 1)
  } finally {
    stub.restore()
  }
})

test('the walk says a photo is kept on this phone for every site with no Scan server, not "Capture failed"', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const noServer = main.slice(main.indexOf("case 'no-server':"), main.indexOf("case 'timeout':"))
  assert.match(noServer, /if \(appHasNoServer\(\) \|\| staticScanSite\(\) \|\| \(e\.status !== undefined && !awayServer\)\) \{[^}]*if \(!frameDropped\) overlay\.setStatus\('✓ Photo kept on this phone/)
})

test('a 404 or 405 from a server that has answered here before, or from a server saved in an app, says the server is away', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const noServer = main.slice(main.indexOf("case 'no-server':"), main.indexOf("case 'timeout':"))
  assert.match(noServer, /const awayServer = e\.status !== undefined && \(isNativeShell\(\) \|\| serverAnsweredAt\(scanServerOrigin\(\)\) !== null\)/)
  assert.match(noServer, /\} else if \(awayServer\) \{[^}]*overlay\.setStatus\(serverNotAnswering\(serverName\(server\), server, true\), 'sticky'\)/)
})

test('a photo dropped as too dark or too shiny on a site with no Scan server is not said to be kept on this phone', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const failed = main.slice(main.indexOf('async function captureFailed('), main.indexOf("case 'timeout':"))
  // The image goes when the quality check flags the frame (discardFrame answers true): that answer is what the line reads.
  assert.match(failed, /frameDropped = \(await frameQuality\s*\.then\(\(q\) => \(isFrameUnusable\(q\) && stillThisCapture\(id\) \? store\.discardFrame\(id, 'quality'\) : undefined\)\)/)
  assert.match(failed, /\.catch\(\(\) => \{[^}]*\}\)\) === true/)
  assert.ok(failed.indexOf('frameDropped = (await frameQuality') < failed.indexOf('if (!frameDropped)'), 'read before the line is chosen')
})

/** The page as a native shell has it: Capacitor's bridge, and what the person saved on the device. */
function asShell(t: TestContext, saved: string | null): void {
  for (const [name, value] of [
    ['Capacitor', { isNativePlatform: () => true }],
    ['localStorage', { getItem: (key: string) => (key === SCAN_SERVER_KEY ? saved : null) }],
  ] as const) {
    const had = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
    t.after(() => {
      if (had) Object.defineProperty(globalThis, name, had)
      else delete (globalThis as Record<string, unknown>)[name]
    })
  }
}

test('in an app with no Scan server saved, a failed request says that', async (t) => {
  asShell(t, null)
  // The app answers any path with its own start page, which is not JSON.
  t.mock.method(globalThis, 'fetch', async () => new Response('<!doctype html>'))
  await assert.rejects(inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), { code: 'no-server' })
})

test('a shell with no Scan server saved still takes an answer, as from the dev server behind its pages', async (t) => {
  asShell(t, null)
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('[]'))
  t.mock.method(console, 'log', () => {})
  assert.deepEqual(await inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), [])
  assert.equal(String(request.mock.calls[0]?.arguments[0]), '/infer')
})

test('a shell with a Scan server saved asks that server, and keeps the error it gives', async (t) => {
  asShell(t, 'https://scan.example.ts.net')
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('no', { status: 400 }))
  await assert.rejects(inferViaServer(new Blob(['frame'], { type: 'image/jpeg' })), { code: 'http' })
  assert.equal(String(request.mock.calls[0]?.arguments[0]), 'https://scan.example.ts.net/infer')
})

test('a transport retry cannot send the captured image to a newly selected server', async (t) => {
  asShell(t, 'https://one.example')
  const request = t.mock.method(globalThis, 'fetch', async () => {
    t.mock.method(globalThis.localStorage, 'getItem', () => 'https://two.example')
    return new Response('gateway down', { status: 502 })
  })
  await assert.rejects(inferViaServer(new Blob(['photo'])), /Scan server changed/)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(String(request.mock.calls[0].arguments[0]), 'https://one.example/infer')
})

test('a busy pool gets a single bounded retry, including when Retry-After is hidden by CORS', async (t) => {
  const waits: number[] = []
  t.mock.method(globalThis, 'setTimeout', (resume: () => void, delay: number) => {
    waits.push(delay)
    resume()
  })
  for (const [header, expected, recovers] of [['3', 3000, true], ['0', 1000, false], ['9999999', 10000, false], [null, 5000, true]] as const) {
    let attempts = 0
    const send = t.mock.method(globalThis, 'fetch', async () => {
      if (++attempts > 1 && recovers) return Response.json([])
      return Response.json({ code: 'busy' }, { status: 503, headers: header ? { 'Retry-After': header } : {} })
    })
    const outcome = inferViaServer(new Blob(['photo']))
    if (recovers) assert.deepEqual(await outcome, [])
    else await assert.rejects(outcome, { code: 'unavailable', status: 503 })
    assert.equal(attempts, 2)
    for (const call of send.mock.calls) {
      assert.equal((call.arguments[1] as RequestInit).redirect, 'error')
    }
    assert.deepEqual(waits.splice(0), [expected])
    send.mock.restore()
  }
})
