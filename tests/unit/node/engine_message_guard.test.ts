/**
 * The 8th Wall engine's sensor channel takes no readings from another origin (public/engine-message-guard.js). The
 * engine's SLAM chunk feeds deviceOrientation8w, deviceMotion8w and gps8w from any window message into tracking. Its
 * bytes may not be changed (tests/unit/node/xr_engine.test.ts), so the app loads its own listener first, in the head of
 * every page that loads the engine. That listener stops such a message from another origin before the engine's
 * listener runs.
 *
 * The window here is a Node EventTarget, which runs the listeners at its target in the order they were added whatever
 * their capture flag. That is the oldest browser order, the one in which only being added first puts the guard first.
 *
 * Run: node --no-warnings --test tests/unit/node/engine_message_guard.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const GUARD = readFileSync(join(ROOT, 'public/engine-message-guard.js'), 'utf8')
const SCAN = 'https://scan.example'
const OTHER = 'https://other.example'
const SENSOR_KEYS = ['deviceOrientation8w', 'deviceMotion8w', 'gps8w'] as const

/** A window at `origin` that has run the guard `runs` times, then had a listener added the way the engine adds its own. */
function page(runs = 1, origin = SCAN) {
  const target = new EventTarget()
  let messageListeners = 0
  const win: Record<string, unknown> = {
    location: { origin },
    addEventListener: (type: string, listener: EventListener, options?: AddEventListenerOptions | boolean) => {
      if (type === 'message') messageListeners += 1
      target.addEventListener(type, listener, options)
    },
  }
  for (let i = 0; i < runs; i += 1) new Function('window', GUARD)(win)
  const taken: unknown[] = []
  // xr-slam.js: UA("message", handler, !1), a bubbling listener on window added once the SLAM chunk has loaded.
  target.addEventListener('message', (event) => taken.push((event as MessageEvent).data), false)
  return {
    taken,
    guards: messageListeners,
    post: (data: unknown, origin: string) => target.dispatchEvent(new MessageEvent('message', { data, origin })),
  }
}

const reading = {
  deviceOrientation8w: { alpha: 123, beta: 45, gamma: 6, timeStamp: 1 },
  deviceMotion8w: { acceleration: { x: 9, y: 9, z: 9 }, timeStamp: 1, interval: 16 },
  gps8w: { latitude: 1.5, longitude: 2.5, accuracy: 3 },
}

test('a sensor reading posted from another origin never reaches a listener added after the guard', () => {
  const { taken, post } = page()
  for (const key of SENSOR_KEYS) post({ [key]: reading[key] }, OTHER)
  post(reading, OTHER)
  // A reading with an unrelated field beside it. Then one from an opaque origin (a sandboxed frame, a data: page).
  post({ type: 'loadMesh', gps8w: reading.gps8w }, OTHER)
  post({ deviceOrientation8w: reading.deviceOrientation8w }, 'null')
  // No data at all: the engine's listener reads A.data.deviceOrientation8w off it and throws.
  post(null, OTHER)
  post(undefined, OTHER)
  assert.deepEqual(taken, [])
})

test('on a page whose own origin is opaque, a reading from another opaque origin is still stopped', () => {
  const { taken, post } = page(1, 'null')
  post(reading, 'null')
  post(null, 'null')
  assert.deepEqual(taken, [])
})

test('a reading from this origin passes, as does every message from another origin with data and no sensor key', () => {
  const { taken, post } = page()
  post(reading, SCAN)
  // The engine posts its own mesh messages to itself (window.postMessage({type}, window.location.origin)).
  post({ type: 'loadMesh', encodedBase64Mesh: 'AA==', meshId: 1 }, SCAN)
  const foreign = [{ type: 'hello' }, 'deviceOrientation8w', 0, 7, ['gps8w'], { device: 'Orientation8w' }]
  for (const data of foreign) post(data, OTHER)
  assert.deepEqual(taken, [reading, { type: 'loadMesh', encodedBase64Mesh: 'AA==', meshId: 1 }, ...foreign])
})

test('running the guard twice adds one listener', () => {
  assert.equal(page(1).guards, 1)
  assert.equal(page(2).guards, 1)
  const { taken, post } = page(2)
  post(reading, SCAN)
  post(reading, OTHER)
  assert.deepEqual(taken, [reading])
})

test('the guard stops the keys the engine reads, no more and no fewer', () => {
  const engine = readFileSync(join(ROOT, 'public/xr-slam.js'), 'utf8')
  const start = engine.indexOf('UA("message",(A=>{if(A.data.deviceOrientation8w)')
  assert.ok(start > 0, "the SLAM chunk's sensor listener is where the guard expects it")
  const listener = engine.slice(start, engine.indexOf('}),!1)', start))
  const read = [...new Set([...listener.matchAll(/A\.data\.(\w+)/g)].map((match) => match[1]))]
  assert.deepEqual(read, [...SENSOR_KEYS])
  // It still asks no origin, which is why the guard exists. An engine that starts asking makes this fail: look again then.
  assert.ok(!listener.includes('origin'))
  assert.match(GUARD, /var SENSOR_KEYS = \['deviceOrientation8w', 'deviceMotion8w', 'gps8w'\]/)
})

/** Where a page loads the engine: a script tag whose src ends in /xr.js, or index.html's loader setting that src. */
const ENGINE_LOAD = /<script\b[^>]*\bsrc="[^"]*\/xr\.js"|\.src = '\/xr\.js'/
const GUARD_TAG = '<script src="/engine-message-guard.js"></script>'

test('every page that loads the engine runs the guard first, as a plain script in its head', () => {
  const pages = readdirSync(ROOT).filter((name) => name.endsWith('.html'))
  const loading = pages.filter((name) => ENGINE_LOAD.test(readFileSync(join(ROOT, name), 'utf8')))
  assert.deepEqual(loading.sort(), ['ar-ground-anchor.html', 'ar-hittest-sphere.html', 'index.html'])
  for (const name of loading) {
    const html = readFileSync(join(ROOT, name), 'utf8')
    const head = html.slice(0, html.indexOf('</head>'))
    const guard = head.indexOf(GUARD_TAG)
    // No async, defer or module: the parser runs it before it reaches the engine's script.
    assert.ok(guard > 0, `${name} asks for the guard in its head`)
    assert.ok(guard < head.search(ENGINE_LOAD), `${name} runs the guard before it loads the engine`)
  }
})

test('the service worker precaches the guard with the engine, so an offline scanner has it too', () => {
  const sw = readFileSync(join(ROOT, 'public/sw.js'), 'utf8')
  const shell = sw.slice(sw.indexOf('const APP_SHELL = ['), sw.indexOf(']', sw.indexOf('const APP_SHELL = [')))
  for (const path of ['/xr.js', '/xr-slam.js', '/engine-message-guard.js']) assert.ok(shell.includes(`'${path}'`), path)
})
