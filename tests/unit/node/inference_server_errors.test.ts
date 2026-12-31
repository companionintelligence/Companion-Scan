/**
 * How the server inference client names a failed /infer call (src/inference/server.ts).
 * A plain proxy 502 means it could not reach the server, which the person reads as
 * "Server unreachable", so it must come out as a network failure, not a generic
 * HTTP error. Then what the walk says of each photo where no Scan server answers
 * (NoServerPhotoLines in src/capture/quality-monitor.ts, read by src/main.ts).
 *
 * Run: npm run test:inference-errors
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NoServerPhotoLines, type FrameQuality } from '../../../src/capture/quality-monitor.ts'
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

const KEPT = '✓ Photo kept on this phone\n• Naming objects needs a Scan server'
const REFLECTIVE = '⚠ Reflective surface\n• Shift the angle'
const LOW_LIGHT = '⚠ Low light\n• Add lighting'
/** A frame the quality check reads as too shiny, with light enough: what the test camera's room gives. */
const SHINY: FrameQuality = { lowLight: false, lighting: 'ok', reflective: true, uniformFrame: false, meanLuminance: 0.5, luminanceStddev: 0.4 }
/** A frame at the 'dim' tier: the coach's "It's a bit dark" line is a low one that others outrank. */
const DIM: FrameQuality = { lowLight: true, lighting: 'dim', reflective: false, uniformFrame: false, meanLuminance: 0.15, luminanceStddev: 0.1 }
/** A frame at the 'too-dark' tier: the coach blocks on it ("Too dark to scan"). */
const DARK: FrameQuality = { lowLight: true, lighting: 'too-dark', reflective: false, uniformFrame: false, meanLuminance: 0.03, luminanceStddev: 0.02 }
/** A frame the check passes. */
const CLEAR: FrameQuality = { lowLight: false, lighting: 'ok', reflective: false, uniformFrame: false, meanLuminance: 0.5, luminanceStddev: 0.1 }
/** A photo the walk took by itself, with auto-capture on. */
const AUTO = false
/** A photo the person took with the shutter, with auto-capture off. */
const TAPPED = true

test('with no Scan server every photo whose image stays says it is kept on this phone', () => {
  const lines = new NoServerPhotoLines()
  for (let photo = 0; photo < 3; photo++) assert.equal(lines.line(CLEAR, AUTO), KEPT)
  assert.equal(lines.line(null, AUTO), KEPT, 'a photo that could not be analysed keeps its image')
  lines.line(SHINY, AUTO)
  assert.equal(lines.line(CLEAR, AUTO), KEPT, 'a dropped photo before it changes nothing')
  assert.equal(lines.line(CLEAR, TAPPED), KEPT)
  assert.equal(lines.line(null, TAPPED), KEPT)
})

test('on auto only the first photo of a walk dropped as reflective says why', () => {
  const lines = new NoServerPhotoLines()
  assert.equal(lines.line(SHINY, AUTO), REFLECTIVE)
  assert.equal(lines.line(SHINY, AUTO), null)
  assert.equal(lines.line(CLEAR, AUTO), KEPT)
  assert.equal(lines.line(SHINY, AUTO), null)
})

test('on auto only the first photo of a walk dropped for low light says why', () => {
  const lines = new NoServerPhotoLines()
  assert.equal(lines.line(DIM, AUTO), LOW_LIGHT)
  assert.equal(lines.line(DIM, AUTO), null)
  assert.equal(lines.line(SHINY, AUTO), REFLECTIVE, 'each reason is said once, apart from the other')
  assert.equal(lines.line(DIM, AUTO), null)
})

test('a photo dropped as too dark gets no line (the coach blocks on it) and leaves the low light line for a dim one', () => {
  const lines = new NoServerPhotoLines()
  assert.equal(lines.line(DARK, AUTO), null)
  assert.equal(lines.line(DIM, AUTO), LOW_LIGHT)
})

test('a photo both shiny and dim says the reflective line first and the low light line the next time', () => {
  const lines = new NoServerPhotoLines()
  const both: FrameQuality = { ...DIM, reflective: true }
  assert.equal(lines.line(both, AUTO), REFLECTIVE)
  assert.equal(lines.line(both, AUTO), LOW_LIGHT)
  assert.equal(lines.line(both, AUTO), null)
})

test('a new walk says why a photo is dropped again', () => {
  const lines = new NoServerPhotoLines()
  lines.line(SHINY, AUTO)
  lines.line(DIM, AUTO)
  lines.reset()
  assert.equal(lines.line(SHINY, AUTO), REFLECTIVE)
  assert.equal(lines.line(DIM, AUTO), LOW_LIGHT)
})

test('every tap of the shutter whose photo is dropped as reflective says why', () => {
  const lines = new NoServerPhotoLines()
  for (let tap = 0; tap < 3; tap++) assert.equal(lines.line(SHINY, TAPPED), REFLECTIVE, `tap ${tap + 1}`)
  assert.equal(lines.line(CLEAR, TAPPED), KEPT)
  assert.equal(lines.line(SHINY, TAPPED), REFLECTIVE)
  assert.equal(lines.line(SHINY, AUTO), null, 'a photo on auto after it follows the once a walk rule')
})

test('every tap of the shutter whose photo is dropped for low light says why', () => {
  const lines = new NoServerPhotoLines()
  for (let tap = 0; tap < 3; tap++) assert.equal(lines.line(DIM, TAPPED), LOW_LIGHT, `tap ${tap + 1}`)
  const both: FrameQuality = { ...DIM, reflective: true }
  assert.equal(lines.line(both, TAPPED), REFLECTIVE, 'shiny and dim says the reflective line, as on auto')
  assert.equal(lines.line(both, TAPPED), REFLECTIVE)
})

test('a tap of the shutter on a photo too dark gets no line either: the coach blocks on it ("Too dark to scan")', () => {
  const lines = new NoServerPhotoLines()
  for (let tap = 0; tap < 3; tap++) assert.equal(lines.line(DARK, TAPPED), null, `tap ${tap + 1}`)
  assert.equal(lines.line(DIM, TAPPED), LOW_LIGHT, 'once the light is only dim, the tap says so')
})

test('the walk takes its line for every site with no Scan server from NoServerPhotoLines, with its toast, not "Capture failed"', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const noServer = main.slice(main.indexOf("case 'no-server':"), main.indexOf("case 'timeout':"))
  assert.match(noServer, /if \(appHasNoServer\(\) \|\| staticScanSite\(\) \|\| \(e\.status !== undefined && !awayServer\)\) \{[^}]*const said = noServerPhotoLines\.line\(quality, photoTapped\)\n\s+if \(said\) overlay\.setStatus\(said, 'sticky'\)\n/)
  assert.doesNotMatch(noServer, /Photo kept on this phone/, 'the line is NoServerPhotoLines\'s alone')
})

test('a photo that detection on the phone fails for is said to be kept, unless it was dropped, and not "Capture failed"', () => {
  const lines = new NoServerPhotoLines()
  const local = 'Photo kept · Local detection unavailable'
  for (const quality of [CLEAR, null]) assert.equal(lines.line(quality, TAPPED, local), local)
  assert.equal(lines.line(DIM, TAPPED, local), LOW_LIGHT)
  assert.equal(lines.line(DARK, TAPPED, local), null)
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const failed = main.slice(main.indexOf('async function captureFailed('), main.indexOf("console.error('[capture]', e)"))
  assert.match(failed, /\} else if \(e instanceof LocalDetectionError\) \{[^}]*const said = noServerPhotoLines\.line\(quality, photoTapped, 'Photo kept · Local detection unavailable'\)\n\s+if \(said\) overlay\.setStatus\(said, 'sticky'\)\n/)
})

test('whether the person pressed the shutter is read as the photo is taken, not when it fails', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const capture = main.slice(main.indexOf('async function doCapture()'), main.indexOf('async function captureFailed('))
  // Finish turns auto-capture off (autoCapture.disable()) while a photo it took may still be on its way. Read when that
  // photo fails, it would count as a tap.
  const read = capture.indexOf('const photoTapped = !autoCapture.enabled')
  assert.ok(read > 0 && read < capture.indexOf('await '), 'read before the first await, as the shutter fires')
  assert.equal(main.match(/photoTapped/g)?.length, 4, 'bound once, and read by detection on the phone, its line when it fails and the no-server line')
})

test('a new walk starts NoServerPhotoLines over where the camera\'s walk begins', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.equal(main.match(/new NoServerPhotoLines\(\)/g)?.length, 1)
  assert.match(main, /store\.startArRun\(\)[\s\S]{0,700}roomSweep\.reset\(\)\n\s+roomPhotoViews\.reset\(\)\n\s+noServerPhotoLines\.reset\(\)\n\s+walkStartedAt = performance\.now\(\)/)
})

test('a 404 or 405 from a server that has answered here before, or from a server saved in an app, says the server is away', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const noServer = main.slice(main.indexOf("case 'no-server':"), main.indexOf("case 'timeout':"))
  assert.match(noServer, /const awayServer = e\.status !== undefined && \(isNativeShell\(\) \|\| serverAnsweredAt\(scanServerOrigin\(\)\) !== null\)/)
  assert.match(noServer, /\} else if \(awayServer\) \{[^}]*overlay\.setStatus\(serverNotAnswering\(serverName\(server\), server, true\), 'sticky'\)/)
})

test('the line reads the same quality verdict that drops the image, after the image is dropped', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  const failed = main.slice(main.indexOf('async function captureFailed('), main.indexOf("case 'timeout':"))
  // The verdict decides, not whether this write was the one that dropped the image: one released for room a moment
  // before is gone too. A photo too shiny to keep is never said to be kept.
  const drop = failed.indexOf("isFrameUnusable(q) && stillThisCapture(id) ? store.discardFrame(id, 'quality') : undefined")
  const read = failed.indexOf('const quality = frameQuality ? await frameQuality.catch(() => null) : null')
  assert.ok(drop > 0 && read > drop, 'read after the drop')
  assert.ok(read < failed.indexOf('noServerPhotoLines.line(quality, photoTapped)'), 'read before the line is chosen')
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
