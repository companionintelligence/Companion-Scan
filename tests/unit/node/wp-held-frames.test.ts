/**
 * Camera frames that cannot be sent are kept on the device and sent once the server takes them.
 *
 * The streamer used to drop a frame answered 401: it is not worth another try at once, so it counted as failed and was
 * gone, and a sign-in that ran out in the middle of a walk lost every frame after it. A frame the server gave no answer
 * to went to the offline queue, which sends from a worker, after the app may have been closed. Both now go to
 * src/capture/held-frames.ts, and so does the finalize of their session. They are photographs of a home, so what is kept
 * is bounded, is kept only for the run of the app that captured it, goes only to the server it was taken for while the
 * yes to that server holds, and is deleted when the yes is withdrawn.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-held-frames.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DENSE_KEYFRAMES_HELD, KeyframeStreamer, SignInRequiredError, type HeldFramePort } from '../../../src/capture/keyframes.ts'
import { HeldFrames, MAX_HELD_FRAMES, dropFramesOfEarlierRuns, type FrameToHold, type HeldRecord, type HeldStore, type HeldSummary } from '../../../src/capture/held-frames.ts'
import { KeyframeConsent, KeyframeSessionLedger, confirmDeleteText, deleteSentFrames, keyframeStatusText, waitingDeletedText, type ConsentStorage } from '../../../src/capture/keyframe-consent.ts'
import { KeyframeConsentController } from '../../../src/capture/keyframe-consent-controller.ts'
import { heldBannerText, mergedHeld, queueNoticeLines } from '../../../src/ui/queue-notice.ts'
import { MAX_HELD_AGE_MS } from '../../../src/page-upload-queue.ts'
import type { ScanDestination } from '../../../src/shared/scan-destination.ts'
import type { ARProvider, Pose, RawFrame } from '../../../src/ar/provider.ts'

// ─── Browser globals the streamer touches ──────────────────────────────────

const pageEvents = new Map<string, Array<() => void>>()
const page = {
  visibilityState: 'visible',
  addEventListener(type: string, listener: () => void): void { pageEvents.set(type, [...(pageEvents.get(type) ?? []), listener]) },
}
// The window the streamer listens to for a page being left (`pagehide`), and for one shown again (`pageshow`).
const windowEvents = new Map<string, Array<() => void>>()
;(globalThis as { addEventListener?: unknown }).addEventListener = (type: string, listener: () => void): void => {
  windowEvents.set(type, [...(windowEvents.get(type) ?? []), listener])
}
/** What a browser does as a page is left, each step on its own: hidden, then gone (or shown again). Listeners run in the turn it is called in. */
const setVisibility = (state: 'hidden' | 'visible'): void => {
  page.visibilityState = state
  for (const listener of pageEvents.get('visibilitychange') ?? []) listener()
}
const pagehide = (): void => { for (const listener of windowEvents.get('pagehide') ?? []) listener() }
const beforeunload = (): void => { for (const listener of windowEvents.get('beforeunload') ?? []) listener() }
;(globalThis as { document?: unknown }).document = page
;(globalThis as { ImageData?: unknown }).ImageData = class {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
}
;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close(): void {} })
;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
  getContext(): { drawImage(): void } {
    return { drawImage(): void {} }
  }
  async convertToBlob(): Promise<Blob> {
    return new Blob(['jpeg'], { type: 'image/jpeg' })
  }
}

// ─── A server ──────────────────────────────────────────────────────────────

interface Call { url: string, body: unknown, headers: Record<string, string> }

const QUEUED = (): Response => new Response('{}', { status: 202, headers: { 'X-Companion-Queued-Offline': '1' } })

const server = {
  calls: [] as Call[],
  open: 201,
  frame: 200,
  /** What a refused frame's answer says: the route's own, or a proxy's. */
  frameBody: {} as object,
  finalize: 200,
  /** What a refused finalize's answer says: the route's own, or a proxy's. */
  finalizeBody: {} as object,
  sessions: 0,
  /** While set, a frame and a finalize get no answer, or the offline queue's. */
  down: false as false | 'no answer' | 'queued',
  /** While set, a frame's answer waits here. */
  gate: null as Promise<void> | null,
  reset(): void {
    this.calls = []
    this.open = 201
    this.frame = 200
    this.frameBody = {}
    this.finalize = 200
    this.finalizeBody = {}
    this.sessions = 0
    this.down = false
    this.gate = null
  },
  frames(): Call[] { return this.calls.filter((call) => call.url.endsWith('/keyframes')) },
  finalizes(): Call[] { return this.calls.filter((call) => call.url.endsWith('/finalize')) },
}

const answer = (status: number, body: unknown = {}): Response => new Response(JSON.stringify(body), { status })

;(globalThis as { fetch?: unknown }).fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  server.calls.push({ url, body: init?.body, headers: { ...(init?.headers as Record<string, string> | undefined) } })
  if (url === '/sessions') return answer(server.open, { sessionId: `sess-${++server.sessions}` })
  const finalize = url.endsWith('/finalize')
  if (server.gate && !finalize) await server.gate
  if (server.down === 'no answer') throw new TypeError('Failed to fetch')
  if (server.down === 'queued') return QUEUED()
  return answer(finalize ? server.finalize : server.frame, finalize ? server.finalizeBody : server.frameBody)
}

const settle = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function gate(): { promise: Promise<void>, open: () => void } {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

// ─── A streamer with a fake place to keep frames ───────────────────────────

interface Kept extends HeldFramePort {
  frames: FrameToHold[]
  finalizes: Array<{ sessionId: string, body: object }>
  released: Array<[string, number]>
  sends: number
  result: 'held' | 'full' | 'failed'
  gate: Promise<void> | null
}

/** The finalizes kept, one of each: the store keeps one a session, however often it is asked. */
const distinct = (finalizes: Kept['finalizes']): Kept['finalizes'] => [...new Map(finalizes.map((entry) => [JSON.stringify(entry), entry])).values()]

function kept(): Kept {
  return {
    frames: [],
    finalizes: [],
    released: [],
    sends: 0,
    result: 'held',
    gate: null,
    async holdFrame(frame) {
      if (this.gate) await this.gate
      this.frames.push(frame)
      return this.result
    },
    async holdFinalize(sessionId, body) {
      this.finalizes.push({ sessionId, body })
      return true
    },
    async release(sessionId, index) {
      this.released.push([sessionId, index])
    },
    async send() {
      this.sends++
    },
  }
}

/** A place to keep frames that can also start a write in this turn, as the real one does. */
interface KeptNow extends Kept {
  /** In the order they were started, and what the turn held when each was. */
  started: Array<{ index: number, session: string, image: Blob, imageBytes?: ArrayBuffer, at?: number, finalize?: undefined } | { session: string, finalize: object }>
  canStart: boolean
}

function keptNow(): KeptNow {
  const port: KeptNow = Object.assign(kept(), {
    started: [] as KeptNow['started'],
    canStart: true,
    holdFrameNow(frame: FrameToHold): boolean {
      if (!port.canStart) return false
      port.started.push({ index: frame.index, session: frame.sessionId, image: frame.image, at: frame.at, ...(frame.imageBytes ? { imageBytes: frame.imageBytes } : {}) })
      return true
    },
    holdFinalizeNow(sessionId: string, body: object): boolean {
      if (!port.canStart) return false
      port.started.push({ session: sessionId, finalize: body })
      return true
    },
  })
  return port
}

function camera(): { captures: number, x: number } & ARProvider {
  const p = { captures: 0, x: 0 }
  const pose = (): Pose => ({ position: { x: p.x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
  return Object.assign(p, {
    isTracking: () => true,
    trackingStatus: () => 'NORMAL',
    getPose: pose,
    captureFrame: async (): Promise<RawFrame> => {
      p.captures++
      return { pixels: new Uint8ClampedArray(64), width: 4, height: 4, pose: pose(), timestamp: 1 }
    },
    getCameraFovY: () => 60,
    getCameraAspect: () => 1,
  }) as unknown as { captures: number, x: number } & ARProvider
}

interface Status { sent: number, failed: number, skipped: number, signInNeeded: boolean, offline: boolean }

interface Rig {
  stream: KeyframeStreamer
  held: Kept
  provider: { captures: number, x: number }
  status: () => Status
  /** Moves the camera and lets the frame it takes be dealt with. */
  walk: (frames?: number) => Promise<void>
  /** As if the wait had passed: the next frame is sent. */
  wait: () => void
  /** Until when capture is paused. */
  paused: () => number
}

async function streaming(t: { after(fn: () => unknown): void }, port: Kept | null = kept()): Promise<Rig> {
  server.reset()
  page.visibilityState = 'visible'
  const provider = camera()
  const stream = new KeyframeStreamer(provider, { minIntervalMs: 0, pollIntervalMs: 3_600_000, maxQueue: 3 })
  stream.held = port
  let last: Status = { sent: 0, failed: 0, skipped: 0, signInNeeded: false, offline: false }
  stream.onStatus = (status) => { last = status }
  t.after(() => stream.stop())
  await stream.start()
  const inner = stream as unknown as { _offlineUntil: number, _refusedUntil: number, _unreachableUntil: number, _tick(): Promise<void> }
  return {
    stream,
    held: port ?? kept(),
    provider,
    status: () => last,
    async walk(frames = 1) {
      for (let i = 0; i < frames; i++) {
        provider.x += 1
        // A failed upload pauses capture for a while; a test does not wait it out.
        inner._offlineUntil = 0
        await inner._tick()
        await settle()
      }
    },
    wait: () => { inner._refusedUntil = 0; inner._unreachableUntil = 0 },
    paused: () => inner._offlineUntil,
  }
}

for (const status of [401, 403]) {
  test(`a frame answered ${status} is kept, and the frames after it are kept without being sent`, async (t) => {
    const rig = await streaming(t)
    server.frame = status
    await rig.walk(3)
    assert.equal(server.frames().length, 1, 'one frame asked; the others were not sent to hear the same answer')
    assert.deepEqual(rig.held.frames.map((frame) => [frame.sessionId, frame.index, frame.why]), [['sess-1', 0, 'sign-in'], ['sess-1', 1, 'sign-in'], ['sess-1', 2, 'sign-in']])
    assert.equal(rig.status().failed, 0, 'kept is not failed')
    assert.equal(rig.status().signInNeeded, true)
    assert.equal((rig.held.frames[0]!.meta as { index: number }).index, 0, 'the meta goes with the picture')
    assert.equal(await rig.held.frames[0]!.image.text(), 'jpeg')
  })
}

for (const down of ['no answer', 'queued'] as const) {
  test(`a frame met by ${down === 'queued' ? 'the offline queue' : 'no answer'} is kept, and the walk goes on being photographed`, async (t) => {
    const rig = await streaming(t)
    const opened = rig.held.sends
    server.down = down
    await rig.walk(3)
    assert.equal(server.frames().length, 1, 'one was tried; the others are kept without waiting out a timeout each')
    assert.deepEqual(rig.held.frames.map((frame) => [frame.index, frame.why]), [[0, 'offline'], [1, 'offline'], [2, 'offline']])
    assert.equal(rig.paused(), 0, 'capture is not paused')
    assert.deepEqual([rig.status().failed, rig.status().offline, rig.status().signInNeeded], [0, true, false])
    server.down = false
    rig.wait()
    await rig.walk()
    assert.equal(server.frames().length, 2)
    assert.equal(rig.status().offline, false)
    assert.equal(rig.held.sends, opened + 1, 'and what waited is sent')
  })
}

test('a frame is sent again after the wait, and once one is taken the stream goes on and what is kept is sent', async (t) => {
  const rig = await streaming(t)
  const opened = rig.held.sends
  server.frame = 401
  await rig.walk(2)
  rig.wait()
  await rig.walk()
  assert.equal(server.frames().length, 2, 'it asked once more, and heard the same')
  assert.equal(rig.held.frames.length, 3)

  server.frame = 200
  rig.wait()
  await rig.walk(2)
  assert.equal(server.frames().length, 4, 'every frame is sent again')
  assert.equal(rig.held.frames.length, 3)
  assert.equal(rig.status().sent, 2)
  assert.equal(rig.status().signInNeeded, false)
  assert.equal(rig.held.sends, opened + 1, 'and what waited is sent')
})

test('no request for a frame or a session is one the offline queue may take', async (t) => {
  // The header is sent only where a worker would read it (noQueueHeaders).
  Object.defineProperty(navigator, 'serviceWorker', { value: { controller: {} }, configurable: true })
  t.after(() => { delete (navigator as { serviceWorker?: unknown }).serviceWorker })
  const rig = await streaming(t)
  await rig.walk()
  assert.deepEqual(server.calls.map((call) => [call.url, call.headers['X-Companion-No-Queue']]), [['/sessions', '1'], ['/sessions/sess-1/keyframes', '1']])
})

test('another refusal is not a sign-in: a frame answered 400 is failed, not kept', async (t) => {
  const rig = await streaming(t)
  server.frame = 400
  await rig.walk()
  assert.equal(rig.held.frames.length, 0)
  assert.equal(rig.status().failed, 1)
  assert.equal(rig.status().signInNeeded, false)
})

// A server restarting behind a gateway answers for it, and the frame never reached the server.
for (const status of [408, 429, 502, 503, 504]) {
  test(`a frame answered ${status} is kept at once, as one that got no answer is, and the walk goes on being photographed`, async (t) => {
    const rig = await streaming(t)
    server.frame = status
    await rig.walk(3)
    assert.equal(server.frames().length, 1, 'one was tried; the others are kept without being sent to hear it again')
    assert.deepEqual(rig.held.frames.map((frame) => [frame.index, frame.why]), [[0, 'offline'], [1, 'offline'], [2, 'offline']])
    assert.deepEqual([rig.status().failed, rig.status().offline, rig.status().signInNeeded], [0, true, false])
    server.frame = 200
    rig.wait()
    await rig.walk()
    assert.equal(server.frames().length, 2, 'and the next one asks again')
  })
}

test('a 404 is the server\'s only with the route\'s own words: a proxy\'s is a server out of reach, and a session it no longer has is failed', async (t) => {
  const rig = await streaming(t)
  server.frame = 404
  server.frameBody = { error: 'Session not found' }
  await rig.walk()
  assert.equal(rig.held.frames.length, 0)
  assert.equal(rig.status().failed, 1)
  server.frameBody = { message: 'no route matched' }
  await rig.walk()
  assert.deepEqual(rig.held.frames.map((frame) => frame.index), [1], 'a gateway that has no route for it: the server is not there')
  assert.equal(rig.status().failed, 1)
})

test('with nowhere to keep it, a frame a gateway answered for the server is failed as before', async (t) => {
  const rig = await streaming(t, null)
  server.frame = 404
  await rig.walk()
  assert.equal(server.frames().length, 1)
  assert.equal(rig.status().failed, 1)
})

test('with nowhere to keep it, a refused frame is failed as before', async (t) => {
  const rig = await streaming(t, null)
  server.frame = 401
  await rig.walk(2)
  assert.equal(server.frames().length, 2)
  assert.equal(rig.status().failed, 2)
})

for (const why of ['sign-in', 'offline'] as const) {
  test(`when the device keeps no more, no more frames are taken until the server is asked again (${why})`, async (t) => {
    const rig = await streaming(t)
    rig.held.result = 'full'
    if (why === 'sign-in') server.frame = 401
    else server.down = 'no answer'
    await rig.walk()
    assert.equal(rig.status().skipped, 1, 'the frame that did not fit is counted')
    const taken = rig.provider.captures
    await rig.walk(2)
    assert.equal(rig.provider.captures, taken, 'no picture is taken that could go nowhere')
    assert.equal(rig.status().skipped, 3)
    server.frame = 200
    server.down = false
    rig.wait()
    await rig.walk()
    assert.equal(rig.provider.captures, taken + 1)
  })
}

// ─── A page that is left with frames waiting ───────────────────────────────

test('a page that is left keeps every frame still waiting, the one on its way included, in the turn it is left in', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(3)
  setVisibility('hidden')
  assert.deepEqual(port.started.map((entry) => 'index' in entry ? entry.index : 'end'), [0, 1, 2], 'started before anything was waited for')
  assert.equal(await (port.started[0] as { image: Blob }).image.text(), 'jpeg')
  assert.equal(new TextDecoder().decode((port.started[0] as { imageBytes?: ArrayBuffer }).imageBytes), 'jpeg', 'and as bytes, read when it was queued, so that the store has nothing to wait for')
  assert.deepEqual(port.frames, [], 'and none by the way that waits')
  pagehide()
  // Each event starts the write again, for a browser that keeps one begun in one of them and not in another: the same record.
  assert.deepEqual(port.started.map((entry) => 'index' in entry ? entry.index : 'end'), [0, 1, 2, 0, 1, 2])
  const writes = port.started as Array<{ index: number, at: number }>
  assert.deepEqual(writes.slice(3).map((entry) => entry.at), writes.slice(0, 3).map((entry) => entry.at), 'under the id it had the first time, so that it is one record and not two')
  answered.open()
  await settle()
  assert.deepEqual(port.released, [['sess-1', 0], ['sess-1', 1], ['sess-1', 2]], 'the server has them after all: each kept copy is let go of')
})

test('a frame is kept on beforeunload alone, which is the one event Chromium keeps a write begun in when a page goes by navigation', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(2)
  beforeunload()
  assert.deepEqual(port.started.map((entry) => 'index' in entry ? entry.index : 'end'), [0, 1])
  answered.open()
  await settle()
  assert.deepEqual(port.released, [['sess-1', 0], ['sess-1', 1]], 'and a person who stayed has them let go of as the server takes them')
})

test('a frame is kept on pagehide alone, as iOS Safari may fire it with no hide before', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(2)
  pagehide()
  assert.deepEqual(port.started.map((entry) => 'index' in entry ? entry.index : 'end'), [0, 1])
  answered.open()
  await settle()
})

test('the stop a leaving page makes keeps the finalize in the same turn, and the frames under the ids they had', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  server.frame = 401
  await rig.walk(2)
  pagehide()
  const first = port.started.map((entry) => ('index' in entry ? entry.at : undefined))
  void rig.stream.stop({ glbFilename: 'walk.glb' })
  // Nothing has been waited for since pagehide: the finalize is already started.
  assert.deepEqual(port.started.at(-1), { session: 'sess-1', finalize: { glbFilename: 'walk.glb' } })
  const frames = port.started.filter((entry): entry is Extract<typeof entry, { index: number }> => 'index' in entry)
  assert.deepEqual([...new Set(frames.map((entry) => entry.index))].sort(), [0, 1])
  for (const entry of frames) assert.equal(entry.at, first[entry.index], 'each write of a frame is the same record')
  answered.open()
  await settle()
  await settle()
  assert.equal(port.frames.length, 0, 'none by the way that waits: they are kept already')
})

test('a page that is going keeps its session\'s finalize beside the frames, once, so that the server counts the frames when they are sent; one that is only hidden keeps none', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  rig.stream.leaveFinalize = () => ({ glbFilename: 'walk.glb', pointCount: 9 })
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(2)
  setVisibility('hidden')
  assert.equal(port.started.some((entry) => 'finalize' in entry), false, 'hidden is not gone: the session goes on')
  beforeunload()
  pagehide()
  const finalizes = port.started.filter((entry): entry is { session: string, finalize: object, at?: number } => 'finalize' in entry)
  assert.deepEqual(finalizes.map((entry) => [entry.session, entry.finalize]), Array(2).fill(['sess-1', { glbFilename: 'walk.glb', pointCount: 9 }]), 'written again by the second event, the same record')
  answered.open()
  await settle()
})

test('with no frame of the session kept, a page that is going keeps no finalize: the stop it makes sends its own', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  rig.stream.leaveFinalize = () => ({ glbFilename: 'walk.glb' })
  beforeunload()
  assert.deepEqual(port.started, [])
})

test('the finalize kept as a page goes, and the one its stop keeps, are one record, and name the scan the stream last exported', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  rig.stream.leaveFinalize = () => ({})
  const answered = gate()
  server.gate = answered.promise
  server.frame = 401
  await rig.walk(1)
  // An earlier session of this stream exported a scan: this one has none of its own, so it follows that.
  ;(rig.stream as unknown as { _walkScan: string })._walkScan = 'earlier.glb'
  beforeunload()
  void rig.stream.stop()
  const finalizes = port.started.filter((entry): entry is { session: string, finalize: object, at?: number } => 'finalize' in entry)
  assert.deepEqual(finalizes.map((entry) => entry.finalize), Array(2).fill({ followsGlbFilename: 'earlier.glb' }))
  answered.open()
  await settle()
})

test('a page that comes back after being hidden goes on, and what it kept is let go of as the server takes it', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(2)
  setVisibility('hidden')
  setVisibility('visible')
  answered.open()
  await settle()
  assert.deepEqual(port.released, [['sess-1', 0], ['sess-1', 1]])
  assert.equal(rig.status().failed, 0)
  assert.equal(rig.status().sent, 2)
})

test('a page hidden while a frame fails keeps it once: it was kept already, and is not counted as failed', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  server.down = 'no answer'
  await rig.walk(1)
  setVisibility('hidden')
  answered.open()
  await settle()
  assert.deepEqual(port.started.map((entry) => 'index' in entry ? entry.index : 'end'), [0])
  assert.deepEqual(port.frames, [], 'the ordinary way does not write it again')
  assert.equal(rig.status().failed, 0)
  assert.deepEqual(port.released, [])
})

test('a frame the store could not start is left to the ordinary way, which keeps it when the server does not answer', async (t) => {
  const port = keptNow()
  port.canStart = false
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  server.down = 'no answer'
  await rig.walk(1)
  setVisibility('hidden')
  assert.deepEqual(port.started, [])
  answered.open()
  await settle()
  assert.deepEqual(port.frames.map((frame) => frame.index), [0])
})

test('nothing is kept as the page is left once the yes has been withdrawn', async (t) => {
  const port = keptNow()
  const rig = await streaming(t, port)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(2)
  const abandoned = rig.stream.abandon()
  setVisibility('hidden')
  pagehide()
  answered.open()
  await abandoned
  assert.deepEqual(port.started, [])
})

test('a page with no place that can start a write keeps what it did before', async (t) => {
  const rig = await streaming(t)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(2)
  setVisibility('hidden')
  pagehide()
  answered.open()
  await settle()
  assert.deepEqual(rig.held.frames, [])
})

test('stop keeps the frames still queued behind a refused one, and the finalize of their session', async (t) => {
  const rig = await streaming(t)
  const answered = gate()
  server.gate = answered.promise
  server.frame = 401
  server.finalize = 401
  await rig.walk(3)
  const stopped = rig.stream.stop({ glbFilename: 'walk.glb', pointCount: 7 })
  answered.open()
  await stopped
  assert.deepEqual(rig.held.frames.map((frame) => frame.index), [0, 1, 2])
  assert.deepEqual(distinct(rig.held.finalizes), [{ sessionId: 'sess-1', body: { glbFilename: 'walk.glb', pointCount: 7 } }])
})

test('stop keeps every frame a slow server has not had yet, the one on its way included, and lets go of it if it arrives', async (t) => {
  const rig = await streaming(t)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(3)
  const opened = rig.held.sends
  page.visibilityState = 'hidden'
  await rig.stream.stop({ glbFilename: 'walk.glb' })
  // The one on its way too: the page may be gone before it arrives or fails.
  assert.deepEqual(rig.held.frames.map((frame) => [frame.index, frame.why]), [[0, 'offline'], [1, 'offline'], [2, 'offline']])
  assert.deepEqual(distinct(rig.held.finalizes).length, 1, 'closed again after them, to count them')
  assert.equal(rig.held.sends, opened + 1)
  assert.deepEqual(rig.held.released, [])
  answered.open()
  await settle()
  assert.deepEqual(rig.held.released, [['sess-1', 0]], 'the server has it after all')
})

test('the finalize is sent before anything is kept, for a page going away gets nothing done after a wait', async (t) => {
  const rig = await streaming(t)
  const answered = gate()
  server.gate = answered.promise
  await rig.walk(2)
  // A store that does not answer until the test is done, as IndexedDB does not while a page unloads.
  const stored = gate()
  rig.held.gate = stored.promise
  page.visibilityState = 'hidden'
  const stopped = rig.stream.stop({ glbFilename: 'walk.glb' })
  await settle()
  // Looked at before the store answers, and checked after, so that a failure does not leave the stop waiting.
  const meanwhile = { finalizes: server.finalizes().map((call) => call.url), frames: [...rig.held.frames] }
  stored.open()
  answered.open()
  await stopped
  assert.deepEqual(meanwhile, { finalizes: ['/sessions/sess-1/finalize'], frames: [] })
})

test('a frame that fails after its session closed is kept once, and the finalize with it to count it', async (t) => {
  const rig = await streaming(t)
  const answered = gate()
  server.gate = answered.promise
  server.frame = 401
  await rig.walk()
  page.visibilityState = 'hidden'
  await rig.stream.stop({ glbFilename: 'walk.glb' })
  answered.open()
  await settle()
  assert.deepEqual(rig.held.frames.map((frame) => frame.index), [0])
  assert.deepEqual(rig.held.released, [])
  assert.deepEqual(distinct(rig.held.finalizes), [{ sessionId: 'sess-1', body: { glbFilename: 'walk.glb' } }])
})

test('a stop as the page goes away keeps the queued frames too, and none twice', async (t) => {
  const rig = await streaming(t)
  const stored = gate()
  rig.held.gate = stored.promise
  server.frame = 401
  await rig.walk(3)
  page.visibilityState = 'hidden'
  const stopped = rig.stream.stop()
  stored.open()
  await stopped
  await settle()
  assert.deepEqual(rig.held.frames.map((frame) => frame.index).sort(), [0, 1, 2])
})

test('the finalize of a session with kept frames is kept even when the server takes it, to count them', async (t) => {
  const rig = await streaming(t)
  server.frame = 401
  await rig.walk()
  await rig.stream.stop({ glbFilename: 'walk.glb' })
  assert.equal(server.finalizes().length, 1)
  assert.deepEqual(distinct(rig.held.finalizes), [{ sessionId: 'sess-1', body: { glbFilename: 'walk.glb' } }])
})

test('a finalize refused for sign-in is kept; one accepted, with nothing kept, is not', async (t) => {
  const refused = await streaming(t)
  server.finalize = 401
  await refused.stream.stop({ poseCount: 2 })
  assert.deepEqual(refused.held.finalizes, [{ sessionId: 'sess-1', body: { poseCount: 2 } }])

  const accepted = await streaming(t)
  await accepted.walk()
  await accepted.stream.stop()
  assert.deepEqual(accepted.held.finalizes, [])
})

for (const [what, fail] of [
  ['answered 500', () => { server.finalize = 500 }],
  ['answered 502', () => { server.finalize = 502 }],
  ['answered 503', () => { server.finalize = 503 }],
  ['answered with a proxy\'s 404', () => { server.finalize = 404 }],
  ['not answered', () => { server.down = 'no answer' }],
] as Array<[string, () => void]>) {
  test(`a walk's last finalize that is ${what} is kept, so that deleting the scan still takes the frames after its last export`, async (t) => {
    const rig = await streaming(t)
    await rig.walk()
    await rig.stream.rotate({ glbFilename: 'walk.glb' })
    await rig.walk()
    assert.deepEqual(rig.held.finalizes, [], 'the first session was closed with its scan')
    fail()
    await rig.stream.stop()
    assert.deepEqual(rig.held.finalizes, [{ sessionId: 'sess-2', body: { followsGlbFilename: 'walk.glb' } }])
    assert.deepEqual(rig.held.frames, [], 'the server has every frame')
  })
}

test('a finalize the server refused itself is not kept: the session is gone, or its body would be refused again', async (t) => {
  for (const [status, body] of [[404, { error: 'Session not found' }], [400, { error: 'Invalid sessionId' }]] as Array<[number, object]>) {
    const rig = await streaming(t)
    await rig.walk()
    server.finalize = status
    server.finalizeBody = body
    await rig.stream.stop({ glbFilename: 'walk.glb' })
    assert.deepEqual(rig.held.finalizes, [], String(status))
  }
})

test('a finalize the offline queue took is that queue\'s to send, and is not kept here as well', async (t) => {
  const rig = await streaming(t)
  await rig.walk()
  server.down = 'queued'
  await rig.stream.stop({ glbFilename: 'walk.glb' })
  assert.deepEqual(rig.held.finalizes, [])
})

test('a stop for a withdrawn yes keeps no picture, and keeps the close the server refused', async (t) => {
  const rig = await streaming(t)
  const answered = gate()
  server.gate = answered.promise
  server.frame = 401
  server.finalize = 401
  await rig.walk(3)
  const stopped = rig.stream.abandon({ glbFilename: 'walk.glb' })
  answered.open()
  await stopped
  await settle()
  assert.deepEqual(rig.held.frames, [])
  // It holds no picture, and ties what the server has of the session to its scan, so that deleting the scan takes it.
  assert.deepEqual(distinct(rig.held.finalizes), [{ sessionId: 'sess-1', body: { glbFilename: 'walk.glb' } }])
})

test('only a refused start says it is one: not a stop after refused frames', async (t) => {
  const rig = await streaming(t)
  const said: unknown[] = []
  const heard = rig.stream.onStatus!
  rig.stream.onStatus = (status) => { said.push(status.startRefused); heard(status) }
  server.frame = 401
  server.finalize = 401
  await rig.walk(2)
  await rig.stream.stop()
  assert.ok(said.length > 0 && said.every((flag) => flag === undefined), 'no status of that walk is a refused start')
  server.open = 401
  await assert.rejects(rig.stream.start(), SignInRequiredError)
  assert.equal(said.at(-1), true)
})

test('a start refused for sign-in says so, and opens nothing', async (t) => {
  server.reset()
  server.open = 401
  const stream = new KeyframeStreamer(camera(), { pollIntervalMs: 3_600_000 })
  t.after(() => stream.stop())
  const statuses: Array<{ active: boolean, signInNeeded: boolean }> = []
  stream.onStatus = (status) => statuses.push({ active: status.active, signInNeeded: status.signInNeeded })
  await assert.rejects(stream.start(), SignInRequiredError)
  assert.deepEqual(statuses, [{ active: false, signInNeeded: true }])
  assert.equal(stream.active, false)

  server.open = 201
  await stream.start()
  assert.deepEqual(statuses.at(-1), { active: true, signInNeeded: false })
})

test('kept frames of this session that have gone count as sent, and what may have changed is asked about at once', async (t) => {
  const rig = await streaming(t)
  server.frame = 401
  await rig.walk()
  rig.stream.heldWaiting({ 'sess-1': 1, 'sess-earlier': 30 })
  assert.equal(rig.stream.waiting, 1, 'what an earlier page kept is not this scan\'s')

  server.frame = 200
  rig.stream.retryNow()
  assert.equal(rig.status().signInNeeded, true, 'until the server has said otherwise')
  await rig.walk()
  assert.deepEqual([server.frames().length, rig.status().sent, rig.status().signInNeeded], [2, 1, false])

  server.frame = 401
  await rig.walk()
  rig.stream.heldSent({ 'sess-1': 2, 'sess-earlier': 30 })
  assert.deepEqual([rig.status().sent, rig.status().signInNeeded], [3, false])

  await rig.walk()
  rig.stream.retryNow(true)
  assert.equal(rig.status().signInNeeded, false, 'the server now set has refused nothing')

  // Closed, the session is still the one the scan is told of.
  await rig.stream.stop()
  rig.stream.heldSent({ 'sess-1': 1 })
  assert.equal(rig.status().sent, 4)
})

test('each session of this page is counted as waiting, and only the one being streamed as sent', async (t) => {
  const rig = await streaming(t)
  await rig.walk()
  await rig.stream.rotate({ glbFilename: 'walk.glb' })
  rig.stream.heldWaiting({ 'sess-1': 2, 'sess-2': 1 })
  assert.equal(rig.stream.waiting, 3)
  rig.stream.heldSent({ 'sess-1': 2 })
  assert.equal(rig.status().sent, 0, 'the count starts again with each session, as it always has')
})

test('a frame is kept for the server its session was opened on', async (t) => {
  let set = 'https://a.example'
  const port = Object.assign(kept(), { serverNow: () => set })
  const rig = await streaming(t, port)
  set = 'https://b.example'
  server.frame = 401
  await rig.walk()
  await rig.stream.stop()
  assert.deepEqual(port.frames.map((frame) => frame.server), ['https://a.example'])
})

// ─── What is kept, and when it goes ────────────────────────────────────────

function memoryStore(): HeldStore & { rows: Map<string, HeldRecord>, putGate: Promise<void> | null, putFails: boolean } {
  const rows = new Map<string, HeldRecord>()
  return {
    rows,
    putGate: null,
    putFails: false,
    async put(record) {
      if (this.putGate) await this.putGate
      if (this.putFails) throw new Error('QuotaExceededError')
      rows.set(record.id, record)
    },
    async get(id) { return rows.get(id) },
    async keys() { return [...rows.keys()] },
    async delete(id) { rows.delete(id) },
    putNow(record) {
      rows.set(record.id, record)
      return true
    },
  }
}

interface Sent { url: string, form?: FormData, json?: unknown, headers: Record<string, string>, signal: AbortSignal }

/** What a server with no accounts says of whoever is signed in. */
const NO_ACCOUNTS: ScanDestination = { server: 'https://scan.example', subject: null }
const signedIn = (account: () => ScanDestination | null) => ({ walk: async () => account(), now: async () => account(), last: account })

/** One page's store: `run` is the run of the app it belongs to, and `account` whoever is signed in. */
function holder(store = memoryStore(), ledger?: KeyframeSessionLedger) {
  const state = {
    account: NO_ACCOUNTS as ScanDestination | null,
    consent: 'granted' as 'granted' | 'withdrawn' | 'unset',
    server: 'https://scan.example',
    now: 1_000_000,
    run: 'run-1',
    reply: (_sent: Sent): Response | Promise<Response> => answer(200),
  }
  const sent: Sent[] = []
  const summaries: HeldSummary[] = []
  const dropped: Array<[number, string]> = []
  const arrived: Array<Readonly<Record<string, number>>> = []
  const full: true[] = []
  const progress: Array<{ here: number, accepted: number }> = []
  const held = new HeldFrames({
    store,
    consent: () => state.consent,
    server: () => state.server,
    account: signedIn(() => state.account),
    ledger,
    run: async () => state.run,
    runNow: () => state.run,
    url: (path) => `${state.server}${path}`,
    headers: () => ({ 'X-Test': '1' }),
    now: () => state.now,
    onChange: (summary) => summaries.push(summary),
    onSent: (bySession) => arrived.push(bySession),
    onFull: () => full.push(true),
    onDropped: (count, why) => dropped.push([count, why]),
    onProgress: ({ here, accepted }) => progress.push({ here, accepted }),
    fetch: async (url, init) => {
      const request: Sent = {
        url,
        headers: init.headers as Record<string, string>,
        signal: init.signal!,
        ...(typeof init.body === 'string' ? { json: JSON.parse(init.body) as unknown } : { form: init.body as FormData }),
      }
      sent.push(request)
      return state.reply(request)
    },
  })
  return { held, store, state, sent, summaries, dropped, arrived, full, progress }
}

const frame = (index: number, sessionId = 'sess-a', depth = false): FrameToHold => ({
  sessionId,
  index,
  image: new Blob([`jpeg ${index}`]),
  meta: { index, timestamp: 9 },
  ...(depth ? { depth: { blob: new Blob(['depth']), meta: { width: 2 } } } : {}),
})

test('a walk the server takes nothing of now holds no other walk up: its record there is damaged, or it is another account\'s', async () => {
  for (const status of [500, 503, 403]) {
    const { held, store, state, sent } = holder()
    for (const [sessionId, frames] of [['sess-a', 2], ['sess-b', 1], ['sess-c', 0]] as const) {
      for (let index = 0; index < frames; index++) await held.holdFrame(frame(index, sessionId))
      await held.holdFinalize(sessionId, {})
      state.now += 1000
    }
    // For as long as that is so.
    state.reply = ({ url }) => url.includes('/sess-a/') ? Response.json({ error: 'Not now.' }, { status }) : answer(200)
    await held.send()
    assert.deepEqual([...store.rows.values()].map((record) => record.sessionId), ['sess-a', 'sess-a', 'sess-a'], `${status}: the other walks are sent and closed`)
    assert.equal(sent.filter(({ url }) => url.includes('/sess-a/')).length, 1, `${status}: it is asked once`)
  }
})

test('a server that takes nothing of any walk now is asked once, not for each of them', async () => {
  for (const reply of [() => answer(401), () => answer(502), () => new Response('404 page not found', { status: 404 }), () => { throw new TypeError('Failed to fetch') }]) {
    const { held, store, state, sent } = holder()
    for (const sessionId of ['sess-a', 'sess-b']) await held.holdFinalize(sessionId, {})
    state.reply = reply
    await held.send()
    assert.deepEqual([sent.length, store.rows.size], [1, 2])
  }
})

// ─── Kept in the turn a page is left in ────────────────────────────────────

test('a frame kept as the page is left is a record like any other, written in that turn and sent later as it was taken', async () => {
  const { held, store, state, sent } = holder()
  assert.equal(held.holdFrameNow(frame(0, 'sess-a', true)), true)
  // Looked at with nothing waited for since the call.
  const [id] = [...store.rows.keys()]
  assert.equal(id, '1000000|frame|sess-a.0|run-1|https://scan.example', 'the id every kept frame has: when, which frame, which run, which server')
  const record = store.rows.get(id!) as Extract<HeldRecord, { index: number }>
  assert.ok(record.image instanceof Blob, 'with no bytes to hand, the picture is kept as it was: the next page sends it')
  assert.ok(record.depth!.bytes instanceof Blob)
  assert.equal(record.meta, JSON.stringify({ index: 0, timestamp: 9 }))

  await held.send()
  assert.deepEqual(sent.map((request) => request.url), ['https://scan.example/sessions/sess-a/keyframes'])
  assert.equal(await (sent[0]!.form!.get('image') as File).text(), 'jpeg 0')
  assert.equal(await (sent[0]!.form!.get('depth') as File).text(), 'depth')
  assert.equal(store.rows.size, 0)
  assert.equal(state.run, 'run-1')
})

test('a frame whose bytes were read as it was queued is kept as bytes, depth included', async () => {
  const { held, store, sent } = holder()
  const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer
  assert.equal(held.holdFrameNow({ ...frame(0, 'sess-a', true), imageBytes: bytes('jpeg 0'), depth: { blob: new Blob(['depth']), meta: { width: 2 }, bytes: bytes('depth') } }), true)
  const record = [...store.rows.values()][0] as Extract<HeldRecord, { index: number }>
  assert.ok(record.image instanceof ArrayBuffer && record.depth!.bytes instanceof ArrayBuffer)
  await held.send()
  assert.equal(await (sent[0]!.form!.get('image') as File).text(), 'jpeg 0')
  assert.equal(await (sent[0]!.form!.get('depth') as File).text(), 'depth')
})

test('a frame kept as the page is left is kept for the server its session was opened on, not the one set when the page goes', () => {
  const { held, store, state } = holder()
  state.server = 'https://other.example'
  held.holdFrameNow({ ...frame(0), server: 'https://scan.example', at: 7000 })
  held.holdFinalizeNow('sess-a', {}, 'https://scan.example', 7000)
  assert.deepEqual([...store.rows.keys()].sort(), ['7000|end|sess-a|run-1|https://scan.example', '7000|frame|sess-a.0|run-1|https://scan.example'])
})

test('a frame written again as another event fires is the same record: one id, whatever the clock says now', () => {
  const { held, store, state } = holder()
  held.holdFrameNow({ ...frame(0), at: 5000 })
  state.now += 10_000
  held.holdFrameNow({ ...frame(0), at: 5000 })
  held.holdFinalizeNow('sess-a', { glbFilename: 'walk.glb' }, undefined, 5000)
  held.holdFinalizeNow('sess-a', { glbFilename: 'walk.glb' }, undefined, 5000)
  assert.deepEqual([...store.rows.keys()].sort(), ['5000|end|sess-a|run-1|https://scan.example', '5000|frame|sess-a.0|run-1|https://scan.example'])
})

test('such a frame follows the rule of any other: for the run of the app, deleted unsent once the app is opened again', async () => {
  const { held, store, state, sent, dropped } = holder()
  assert.equal(held.holdFrameNow(frame(0)), true)
  assert.equal(held.holdFrameNow(frame(1)), true)
  assert.equal(held.holdFinalizeNow('sess-a', { glbFilename: 'walk.glb' }), true)
  state.run = 'run-2'
  await held.send()
  assert.deepEqual(sent.map((request) => request.url), ['https://scan.example/sessions/sess-a/finalize'], 'only the close, which holds no picture')
  assert.deepEqual(dropped, [[2, 'closed']])
  assert.equal(store.rows.size, 0)

  const again = holder()
  again.held.holdFrameNow(frame(0))
  assert.equal(await dropFramesOfEarlierRuns(again.store, 'run-2'), 1, 'and by the launch cleanup that runs before the page does anything else')
})

test('the finalize kept as the page is left goes after the frames, with its session', async () => {
  const { held, state, sent } = holder()
  held.holdFinalizeNow('sess-a', { glbFilename: 'walk.glb' })
  state.now++
  held.holdFrameNow(frame(0))
  await held.send()
  assert.deepEqual(sent.map((request) => request.url.split('/').pop()), ['keyframes', 'finalize'])
  assert.deepEqual(sent[1]!.json, { glbFilename: 'walk.glb' })
})

test('nothing is kept as the page is left where the run is not known yet, or the store cannot start a write', () => {
  const store = memoryStore()
  const options = { store, consent: () => 'granted' as const, server: () => 'https://scan.example', account: signedIn(() => NO_ACCOUNTS), run: async () => 'run-1', url: (path: string) => path }
  assert.equal(new HeldFrames({ ...options, runNow: () => null }).holdFrameNow(frame(0)), false, 'the run is not worked out yet')
  assert.equal(new HeldFrames(options).holdFrameNow(frame(0)), false, 'a page that cannot say it')
  const without: HeldStore = { ...store, putNow: undefined }
  assert.equal(new HeldFrames({ ...options, store: without, runNow: () => 'run-1' }).holdFrameNow(frame(0)), false)
  assert.equal(new HeldFrames({ ...options, store: without, runNow: () => 'run-1' }).holdFinalizeNow('sess-a', {}), false)
  assert.equal(store.rows.size, 0)
})

test('the store is asked to get ready when the page is, so that a write can start when it is left', () => {
  let warmed = 0
  const store = Object.assign(memoryStore(), { warm: () => { warmed++ } })
  new HeldFrames({ store, consent: () => 'granted', server: () => '', account: signedIn(() => NO_ACCOUNTS), run: async () => 'run-1', url: (path) => path })
  assert.equal(warmed, 1)
})

test('what is kept is sent as the streamer sends it, every frame before the finalize, and then deleted', async () => {
  const { held, store, state, sent, summaries, arrived } = holder()
  assert.equal(await held.holdFrame(frame(0)), 'held')
  state.now++
  await held.holdFinalize('sess-a', { glbFilename: 'walk.glb' })
  state.now++
  await held.holdFrame(frame(1, 'sess-a', true))
  await held.send()
  assert.deepEqual(sent.map((request) => request.url), [
    'https://scan.example/sessions/sess-a/keyframes',
    'https://scan.example/sessions/sess-a/keyframes',
    'https://scan.example/sessions/sess-a/finalize',
  ])
  const first = sent[0]!.form!
  assert.equal(await (first.get('image') as File).text(), 'jpeg 0')
  assert.equal((first.get('image') as File).name, 'kf-0.jpg')
  assert.deepEqual(JSON.parse(String(first.get('meta'))), { index: 0, timestamp: 9 })
  assert.equal(first.get('depth'), null)
  assert.equal(await (sent[1]!.form!.get('depth') as File).text(), 'depth')
  assert.equal(sent[1]!.form!.get('depthMeta'), '{"width":2}')
  assert.deepEqual(sent[2]!.json, { glbFilename: 'walk.glb' })
  assert.equal(sent[2]!.headers['Content-Type'], 'application/json')
  assert.equal(sent[0]!.headers['X-Test'], '1')
  assert.equal(store.rows.size, 0)
  assert.deepEqual(arrived, [{ 'sess-a': 2 }])
  assert.deepEqual(summaries.at(-1), { count: 0, here: 0, elsewhere: [], added: false, why: 'sign-in', sessions: {} })
})

test('a wait is said once, not for every frame of it, and again when it turns into one for a sign-in', async () => {
  const { held, state, summaries } = holder()
  await held.holdFrame({ ...frame(0), why: 'offline' })
  await held.holdFrame({ ...frame(1), why: 'offline' })
  assert.deepEqual(summaries.map((summary) => [summary.count, summary.added, summary.why]), [[1, true, 'offline'], [2, false, 'offline']])
  state.reply = () => answer(401)
  await held.send()
  await held.send()
  assert.deepEqual(summaries.slice(2).map((summary) => [summary.added, summary.why]), [[true, 'sign-in'], [false, 'sign-in']])
})

for (const [status, why] of [[401, 'sign-in'], [403, 'sign-in'], [408, 'server'], [429, 'server'], [500, 'server'], [502, 'server'], [404, 'server']] as const) {
  test(`an answer of ${status} keeps everything for a later pass`, async () => {
    const { held, store, state, sent, summaries } = holder()
    await held.holdFrame(frame(0))
    await held.holdFrame(frame(1))
    await held.holdFinalize('sess-a', {})
    state.reply = () => answer(status, { error: 'Not Found' })
    await held.send()
    assert.equal(sent.length, 1, 'the first answer ends the pass')
    assert.equal(store.rows.size, 3)
    assert.equal(summaries.at(-1)!.why, why)
  })
}

test('a network failure keeps everything', async () => {
  const { held, store, state, summaries } = holder()
  await held.holdFrame(frame(0))
  state.reply = () => { throw new TypeError('Failed to fetch') }
  await held.send()
  assert.equal(store.rows.size, 1)
  assert.equal(summaries.at(-1)!.why, 'offline')
})

test('a finalize the offline queue took is handed over to it; a frame it took stays, for the queue sends none', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0))
  await held.holdFinalize('sess-a', {})
  state.reply = () => QUEUED()
  await held.send()
  assert.equal(store.rows.size, 2)
  state.reply = (request) => request.url.endsWith('/finalize') ? QUEUED() : answer(200)
  await held.send()
  assert.equal(store.rows.size, 0, 'kept here as well, it would be queued again at every pass')
  await held.send()
  assert.equal(sent.length, 3)
})

test('frames of a session the server no longer has are deleted', async () => {
  const { held, store, state, dropped } = holder()
  await held.holdFrame(frame(0))
  await held.holdFinalize('sess-a', {})
  state.reply = () => answer(404, { error: 'Session not found' })
  await held.send()
  assert.equal(store.rows.size, 0)
  assert.deepEqual(dropped, [], 'it was deleted, on purpose: nothing to report')
})

test('a frame the server will never take is given up and reported, and the rest still go', async () => {
  const { held, store, state, sent, dropped, arrived } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  state.reply = (request) => answer(request.form!.get('meta') === '{"index":0,"timestamp":9}' ? 400 : 200)
  await held.send()
  assert.equal(sent.length, 2)
  assert.equal(store.rows.size, 0)
  assert.deepEqual(dropped, [[1, 'rejected']])
  assert.deepEqual(arrived, [{ 'sess-a': 1 }])
})

test('a frame too large with its depth map goes without it', async () => {
  const { held, store, state, sent, dropped } = holder()
  await held.holdFrame(frame(0, 'sess-a', true))
  state.reply = (request) => answer(request.form!.get('depth') ? 413 : 200)
  await held.send()
  assert.deepEqual(sent.map((request) => request.form!.get('depth') !== null), [true, false])
  assert.equal(store.rows.size, 0)
  assert.deepEqual(dropped, [])
})

test('nothing is sent without the yes, and a withdrawal deletes what is kept', async () => {
  const { held, store, state, sent, summaries } = holder()
  await held.holdFrame(frame(0))
  state.consent = 'unset'
  await held.send()
  assert.equal(sent.length, 0)
  assert.equal(store.rows.size, 1, 'kept: the question has not been answered no')
  assert.equal(summaries.at(-1)!.why, 'consent')
  state.consent = 'withdrawn'
  await held.send()
  assert.equal(sent.length, 0)
  assert.equal(store.rows.size, 0)
})

test('a yes that stops counting while a pass runs stops the pass', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  state.reply = () => {
    state.consent = 'unset'
    return answer(200)
  }
  await held.send()
  assert.equal(sent.length, 1, 'the second frame stays on the device')
  assert.equal(store.rows.size, 1)
})

test('frames go only to the server they were taken for', async () => {
  const { held, store, state, sent, summaries } = holder()
  await held.holdFrame(frame(0))
  await held.holdFinalize('sess-a', {})
  state.server = 'https://other.example'
  await held.send()
  assert.equal(sent.length, 0)
  assert.equal(store.rows.size, 2)
  assert.deepEqual(summaries.at(-1), { count: 1, here: 0, elsewhere: ['scan.example'], added: false, why: 'sign-in', sessions: { 'sess-a': 1 } })
  state.server = 'https://scan.example'
  await held.send()
  assert.equal(sent.length, 2)
})

test('another server set while a pass runs gets none of what was kept for the first', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  state.reply = () => {
    state.server = 'https://other.example'
    return answer(200)
  }
  await held.send()
  assert.deepEqual(sent.map((request) => request.url), ['https://scan.example/sessions/sess-a/keyframes'])
  assert.equal(store.rows.size, 1)
})

// ─── A walk that begins with no server ─────────────────────────────────────

const ID = /^sess-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The real store under a stream whose start finds no server, as a phone offline does. `up` brings one back. */
async function offlineWalk(t: { after(fn: () => unknown): void }, opened: (asked: string) => string = (asked) => asked, account: ScanDestination = NO_ACCOUNTS) {
  const page = holder()
  page.state.account = account
  let up = false
  page.state.reply = (sent) => {
    if (!up) throw new TypeError('Failed to fetch')
    return sent.url.endsWith('/sessions') ? answer(201, { sessionId: opened((sent.json as { sessionId: string }).sessionId) }) : answer(200)
  }
  const real = globalThis.fetch
  const live: string[] = []
  const stub = (async (input: unknown, init?: RequestInit) => {
    if (!up) throw new TypeError('Failed to fetch')
    live.push(String(input))
    return real(input as string, init)
  }) as typeof fetch
  t.after(() => { globalThis.fetch = real })
  server.reset()
  const provider = camera()
  const stream = new KeyframeStreamer(provider, { minIntervalMs: 0, pollIntervalMs: 3_600_000 })
  stream.held = page.held
  t.after(() => stream.stop())
  globalThis.fetch = stub
  await stream.start()
  const inner = stream as unknown as { _unreachableUntil: number, _tick(): Promise<void> }
  return {
    ...page, stream, live,
    up: () => { up = true },
    walk: async (frames: number) => {
      for (let i = 0; i < frames; i++) {
        provider.x += 1
        await inner._tick()
        await settle()
      }
    },
    wait: () => { inner._unreachableUntil = 0 },
  }
}

test('a walk that begins with no server keeps its photos, and the server gets the session, the photos and the close in that order', async (t) => {
  const walk = await offlineWalk(t)
  assert.equal(walk.stream.active, true)
  const id = walk.stream.sessionId!
  assert.match(id, ID, 'the walk has an id the server will take')
  await walk.walk(3)
  await walk.stream.stop({ glbFilename: 'room.glb' })
  assert.equal(walk.store.rows.size, 4, 'three photos and the close')
  assert.equal(walk.live.length, 0)
  walk.up()
  walk.sent.length = 0
  await walk.held.send()
  assert.deepEqual(walk.sent.map((sent) => new URL(sent.url).pathname), [
    '/sessions', `/sessions/${id}/keyframes`, `/sessions/${id}/keyframes`, `/sessions/${id}/keyframes`, `/sessions/${id}/finalize`,
  ])
  assert.deepEqual(walk.sent[0]!.json, { sessionId: id })
  assert.deepEqual(walk.sent.at(-1)!.json, { glbFilename: 'room.glb' })
  assert.equal(walk.store.rows.size, 0)
})

test('all that is kept of a walk names the account the walk began under, whoever signs in while it goes on', async (t) => {
  const walk = await offlineWalk(t, undefined, { server: 'https://scan.example', subject: 'anna' })
  await walk.walk(2)
  walk.state.account = { server: 'https://scan.example', subject: 'ben' }
  await walk.walk(1)
  await walk.stream.stop({ glbFilename: 'room.glb' })
  assert.equal(walk.store.rows.size, 4)
  for (const id of walk.store.rows.keys()) assert.equal(id.split('|').slice(4).join(' for '), `https://scan.example for ${encodeURIComponent('["anna",null]')}`)
  walk.up()
  walk.sent.length = 0
  await walk.held.send()
  assert.deepEqual([walk.sent.length, walk.store.rows.size], [0, 4])
})

test('a server that comes back during the walk is found by the next photo, and the ones after it are sent live', async (t) => {
  const walk = await offlineWalk(t)
  walk.stream.held = Object.assign(walk.held, {})
  await walk.walk(2)
  walk.up()
  walk.wait()
  await walk.walk(1)
  await settle(40)
  assert.equal(walk.store.rows.size, 0, 'what was kept has gone, the photo that found it included')
  walk.wait()
  await walk.walk(1)
  assert.deepEqual(walk.live, [`/sessions/${walk.stream.sessionId}/keyframes`])
})

test('a server too old to be told an id opens its own, and the photos and the close go there', async (t) => {
  const walk = await offlineWalk(t, () => 'sess-its-own')
  await walk.walk(2)
  walk.up()
  await walk.held.send()
  walk.wait()
  await walk.walk(1)
  await walk.stream.stop({ glbFilename: 'room.glb' })
  assert.equal(walk.sent.filter((sent) => sent.url.endsWith('/sessions') && sent.json).length >= 1, true)
  assert.deepEqual(walk.sent.slice(-2).map((sent) => new URL(sent.url).pathname), ['/sessions/sess-its-own/keyframes', '/sessions/sess-its-own/keyframes'])
  assert.deepEqual(walk.live, ['/sessions/sess-its-own/keyframes', '/sessions/sess-its-own/finalize'])
})

test('a page opened again goes on in the session an old server made of its own, and what this phone sent is deleted there', async () => {
  const [own, theirs] = ['sess-11111111-1111-4111-8111-111111111111', 'sess-99999999-9999-4999-8999-999999999999']
  const data = new Map<string, string>()
  const storage: ConsentStorage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) }
  const ledger = () => new KeyframeSessionLedger({ storage, server: () => 'https://scan.example' })
  // As the scanner notes it when the walk begins.
  ledger().add(own)
  const store = memoryStore()
  const page = () => {
    const opened = holder(store, ledger())
    opened.state.reply = (sent) => sent.url.endsWith('/sessions') ? answer(201, { sessionId: theirs }) : answer(200)
    return opened
  }
  const first = page()
  await first.held.holdFrame({ ...frame(0, own), unopened: true })
  await first.held.send()
  await first.held.holdFrame({ ...frame(1, own), unopened: true })
  await first.held.holdFinalize(own, { glbFilename: 'room.glb' })

  const again = page()
  await again.held.send()
  assert.deepEqual(again.sent.map((sent) => new URL(sent.url).pathname), [`/sessions/${theirs}/keyframes`, `/sessions/${theirs}/finalize`], 'no second session')
  assert.equal(store.rows.size, 0)

  assert.equal(ledger().count, 1, 'one walk, though it has two ids')
  const asked: string[] = []
  const deleted = await deleteSentFrames(ledger(), (async (input: string) => {
    asked.push(input)
    return input.includes(theirs) ? answer(200, { ok: true }) : answer(404, { error: 'Session not found' })
  }) as typeof fetch)
  assert.deepEqual(asked, [`/sessions/${own}`, `/sessions/${theirs}`])
  assert.deepEqual([deleted.deleted, deleted.alreadyGone, ledger().ids()], [1, 0, []])
})

for (const status of [500, 503, 403]) {
  test(`a walk whose photos the server answers with ${status} keeps them here, and those of the other walks go`, async () => {
    const { held, store, state, sent, dropped } = holder()
    for (const walk of ['sess-a', 'sess-b']) {
      for (const index of [0, 1]) {
        await held.holdFrame({ ...frame(index, walk), unopened: true })
        state.now++
      }
      await held.holdFinalize(walk, {})
      state.now++
    }
    let damaged = true
    state.reply = (request) => {
      if (request.url.endsWith('/sessions')) return answer(200, request.json)
      return answer(damaged && request.url.includes('sess-a') ? status : 200)
    }
    const paths = () => sent.splice(0).map((request) => new URL(request.url).pathname.replace('/sessions', '') + (request.json && request.url.endsWith('/sessions') ? (request.json as { sessionId: string }).sessionId : ''))
    await held.send()
    assert.deepEqual(paths(), ['sess-a', '/sess-a/keyframes', 'sess-b', '/sess-b/keyframes', '/sess-b/keyframes', '/sess-b/finalize'], 'asked once for the first walk')
    assert.equal([...store.rows.keys()].filter((id) => id.includes('sess-a')).length, 3)
    // It is opened again before its photos are tried: that is where the server puts a damaged record right.
    damaged = false
    await held.send()
    assert.deepEqual(paths(), ['sess-a', '/sess-a/keyframes', '/sess-a/keyframes', '/sess-a/finalize'])
    assert.equal(store.rows.size, 0)
    assert.deepEqual(dropped, [])
  })
}

test('a walk with no server and no yes opens no session, and its close waits for its photos', async (t) => {
  const walk = await offlineWalk(t)
  await walk.walk(2)
  await walk.stream.stop({})
  walk.up()
  walk.state.consent = 'unset'
  walk.sent.length = 0
  await walk.held.send()
  assert.equal(walk.sent.length, 0)
  assert.equal(walk.store.rows.size, 3)
  walk.state.consent = 'withdrawn'
  await walk.held.send()
  assert.equal([...walk.store.rows.keys()].filter((id) => id.includes('|frame|')).length, 0, 'and a withdrawal deletes them')
})

test('photos that are kept, not sent, are thinned once half of what this device keeps is waiting', async (t) => {
  assert.equal(DENSE_KEYFRAMES_HELD * 2, MAX_HELD_FRAMES)
  const walk = await offlineWalk(t)
  const cadence = () => (walk.stream as unknown as { _cadence(): { minDistanceM: number } })._cadence().minDistanceM
  assert.equal(cadence(), 0.15)
  walk.stream.heldWaiting({ [walk.stream.sessionId!]: DENSE_KEYFRAMES_HELD })
  assert.equal(cadence(), 0.3)
})

test('with nowhere to keep a photo, or a server that refuses, a walk with no session still fails to start', async (t) => {
  server.reset()
  const real = globalThis.fetch
  t.after(() => { globalThis.fetch = real })
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
  await assert.rejects(new KeyframeStreamer(camera()).start(), /No answer/)
  globalThis.fetch = (async () => answer(500)) as typeof fetch
  const stream = new KeyframeStreamer(camera())
  stream.held = holder().held
  await assert.rejects(stream.start(), /500/)
  assert.equal(stream.active, false)
})

test('no more than MAX_HELD_FRAMES are kept, which is said once, and the finalize does not count against them', async () => {
  const { held, store, full } = holder()
  await held.holdFinalize('sess-a', {})
  for (let i = 0; i < MAX_HELD_FRAMES; i++) assert.equal(await held.holdFrame(frame(i)), 'held')
  assert.equal(await held.holdFrame(frame(MAX_HELD_FRAMES)), 'full')
  assert.equal(await held.holdFrame(frame(MAX_HELD_FRAMES + 1)), 'full')
  assert.equal(store.rows.size, MAX_HELD_FRAMES + 1)
  assert.equal(full.length, 1)
})

test('what has waited 30 days is deleted, unsent, and reported', async () => {
  const { held, store, state, sent, dropped } = holder()
  await held.holdFrame(frame(0))
  state.now += MAX_HELD_AGE_MS + 1
  state.consent = 'unset'
  await held.send()
  assert.equal(sent.length, 0)
  assert.equal(store.rows.size, 0)
  assert.deepEqual(dropped, [[1, 'expired']])
})

test('a frame being stored when everything is deleted does not stay', async () => {
  const store = memoryStore()
  const { held } = holder(store)
  const written = gate()
  store.putGate = written.promise
  const holding = held.holdFrame(frame(0))
  await settle(5)
  const cleared = held.clear()
  written.open()
  assert.equal(await holding, 'failed')
  await cleared
  assert.equal(store.rows.size, 0)
})

test('a deletion cancels the frame being sent, and no other is sent after it', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  const answered = gate()
  state.reply = async () => { await answered.promise; return answer(200) }
  const sending = held.send()
  await settle(5)
  await held.clear()
  assert.equal(sent[0]!.signal.aborted, true)
  answered.open()
  await sending
  assert.equal(sent.length, 1)
  assert.equal(store.rows.size, 0)
})

test('a send asked for while one runs has another pass after it', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0))
  const answered = gate()
  let refuse = true
  state.reply = async () => {
    const status = refuse ? 401 : 200
    refuse = false
    await answered.promise
    return answer(status)
  }
  const first = held.send()
  await settle(5)
  const second = held.send()
  answered.open()
  await Promise.all([first, second])
  assert.equal(sent.length, 2, 'the sign-in may have happened while the first pass heard 401')
  assert.equal(store.rows.size, 0)
})

test('a page of the same run of the app, after a reload, keeps what waits', async () => {
  const first = holder()
  await first.held.holdFrame(frame(0))
  const reloaded = holder(first.store)
  await reloaded.held.send()
  assert.equal(reloaded.sent.length, 1)
  assert.deepEqual(reloaded.dropped, [])
})

test('the next opening of the app deletes the frames unsent, says so, and still closes their session', async () => {
  const first = holder()
  await first.held.holdFrame(frame(0))
  await first.held.holdFrame(frame(1))
  await first.held.holdFinalize('sess-a', { glbFilename: 'walk.glb' })
  const next = holder(first.store)
  next.state.run = 'run-2'
  await next.held.send()
  assert.deepEqual(next.sent.map((request) => request.url), ['https://scan.example/sessions/sess-a/finalize'])
  assert.deepEqual(next.dropped, [[2, 'closed']])
  assert.equal(first.store.rows.size, 0)
})

test('the next opening deletes them before it can send them, whatever the consent and the server', async () => {
  for (const change of [{ consent: 'unset' as const }, { server: 'https://other.example' }]) {
    const first = holder()
    await first.held.holdFrame(frame(0))
    const next = holder(first.store)
    Object.assign(next.state, { run: 'run-2' }, change)
    await next.held.send()
    assert.equal(next.sent.length, 0)
    assert.equal(first.store.rows.size, 0)
  }
})

test('frames of an earlier run take no room from this one and are not counted as waiting', async () => {
  const first = holder()
  for (let i = 0; i < MAX_HELD_FRAMES; i++) await first.held.holdFrame(frame(i))
  const next = holder(first.store)
  next.state.run = 'run-2'
  assert.equal(await next.held.holdFrame(frame(0, 'sess-b')), 'held')
  assert.deepEqual(next.summaries.at(-1), { count: 1, here: 1, elsewhere: [], added: true, why: 'sign-in', sessions: { 'sess-b': 1 } })
})

test('the frames of an earlier run are deleted without a server or a yes, and a finalize stays', async () => {
  const { held, store } = holder()
  await held.holdFrame(frame(0))
  await held.holdFinalize('sess-a', {})
  assert.equal(await dropFramesOfEarlierRuns(store, 'run-1'), 0, 'of this run')
  assert.equal(await dropFramesOfEarlierRuns(store, 'run-2'), 1)
  assert.equal(store.rows.size, 1)
})

test('a clock set back changes nothing: what is of this run is kept, and what is not is deleted', async () => {
  const first = holder()
  await first.held.holdFrame(frame(0))
  const next = holder(first.store)
  Object.assign(next.state, { run: 'run-2', now: first.state.now - 3_600_000 })
  await next.held.holdFrame(frame(1, 'sess-b'))
  await next.held.send()
  assert.deepEqual(next.sent.map((request) => request.url), ['https://scan.example/sessions/sess-b/keyframes'])
  assert.deepEqual(next.dropped, [[1, 'closed']])
})

test('one finalize is kept for a session, the latest, and one being sent is not the one a later keep replaces', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFinalize('sess-a', { poseCount: 1 })
  state.now++
  await held.holdFinalize('sess-a', { poseCount: 2 })
  await held.holdFinalize('sess-b', {})
  assert.equal(store.rows.size, 2)

  const answered = gate()
  state.reply = async () => { await answered.promise; return answer(200) }
  const sending = held.send()
  await settle(5)
  state.now++
  await held.holdFinalize('sess-a', { poseCount: 3 })
  answered.open()
  await sending
  assert.deepEqual([...store.rows.values()].map((record) => 'finalize' in record && record.finalize), ['{"poseCount":3}'])
  await held.send()
  assert.deepEqual(sent.map((request) => request.json), [{ poseCount: 2 }, {}, { poseCount: 3 }])
})

test('a kept frame the server has after all is let go of, and said', async () => {
  const { held, store, summaries } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(10))
  await held.holdFrame(frame(1, 'sess-a.1'))
  await held.release('sess-a', 1)
  assert.equal(store.rows.size, 3, 'no such frame')
  await held.release('sess-a', 0)
  assert.deepEqual([...store.rows.values()].map((record) => 'index' in record && [record.sessionId, record.index]), [['sess-a', 10], ['sess-a.1', 1]])
  assert.equal(summaries.at(-1)!.count, 2)
  assert.deepEqual(summaries.at(-1)!.sessions, { 'sess-a': 1, 'sess-a.1': 1 })
  assert.equal(await held.waitingCount(), 2)
  const elsewhere = 'https://other.example'
  await held.holdFrame({ ...frame(10), server: elsewhere })
  await held.holdFinalize('sess-a', {}, elsewhere)
  await held.holdFinalize('sess-a', {})
  await held.release('sess-a', 10)
  assert.equal([...store.rows.keys()].filter(id => id.endsWith(elsewhere)).length, 2, 'both records on the other server stay')
})

test('a frame is for the server named with it, or the one in use when it was handed over', async () => {
  const { held, state, sent } = holder()
  await held.holdFrame({ ...frame(0), server: 'https://scan.example' })
  // Set while the frame is being kept: the frame was taken for the one before.
  const holding = held.holdFrame(frame(1))
  state.server = 'https://other.example'
  await holding
  await held.send()
  assert.equal(sent.length, 0, 'neither is for this one')
  state.server = 'https://scan.example'
  await held.send()
  assert.equal(sent.length, 2)
})

test('deleted by the page where the yes was withdrawn, what was said of them here goes too', async () => {
  const first = holder()
  await first.held.holdFrame(frame(0))
  const editor = holder(first.store)
  editor.state.reply = () => answer(401)
  await editor.held.send()
  assert.equal(editor.summaries.at(-1)?.count, 1)
  // Turned off in the other page, which deletes what was kept.
  await first.held.clear()
  editor.state.consent = 'withdrawn'
  await editor.held.send()
  assert.equal(editor.summaries.at(-1)?.count, 0)
})

test('deleting the frames says how many went, and leaves the close of their session', async () => {
  const { held, store } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  await held.holdFinalize('sess-a', { glbFilename: 'walk.glb' })
  assert.equal(await held.clear(), 2)
  assert.equal(store.rows.size, 1, 'the close holds no picture')
  assert.equal(await held.clear(), 0)
})

test('after a withdrawal the close of a session is still sent, and no frame', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0))
  await held.holdFinalize('sess-a', { glbFilename: 'walk.glb' })
  state.consent = 'withdrawn'
  await held.send()
  assert.deepEqual(sent.map((call) => new URL(call.url).pathname), ['/sessions/sess-a/finalize'])
  assert.equal(store.rows.size, 0)
})

test('a close goes without the yes, which it needs nothing of: it holds no picture', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFinalize('sess-a', { glbFilename: 'walk.glb' })
  state.consent = 'unset'
  await held.send()
  assert.deepEqual(sent.map((call) => new URL(call.url).pathname), ['/sessions/sess-a/finalize'])
  assert.equal(store.rows.size, 0)
})

test('a close sent while its session\'s frames still wait for a yes is kept, and sent again after them so that the server counts them', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  await held.holdFinalize('sess-a', { glbFilename: 'walk.glb' })
  state.consent = 'unset'
  const paths = () => sent.map((call) => new URL(call.url).pathname)
  await held.send()
  assert.deepEqual(paths(), ['/sessions/sess-a/finalize'], 'the close goes, with no picture')
  assert.equal(store.rows.size, 3, 'and stays, with the frames')
  await held.send()
  assert.equal(sent.length, 1, 'not sent again for every pass of the wait')
  state.consent = 'granted'
  await held.send()
  assert.deepEqual(paths(), [
    '/sessions/sess-a/finalize', '/sessions/sess-a/keyframes', '/sessions/sess-a/keyframes', '/sessions/sess-a/finalize',
  ], 'the frames, and then the close that counts them')
  assert.equal(store.rows.size, 0)
})

test('the frames of another session or server do not keep a close back, and a withdrawal that deletes them lets it go', async () => {
  const { held, store, state, sent } = holder()
  await held.holdFrame(frame(0, 'sess-b'))
  await held.holdFrame({ ...frame(0), server: 'https://other.example' })
  await held.holdFinalize('sess-a', {})
  state.consent = 'unset'
  await held.send()
  assert.deepEqual(sent.map((call) => new URL(call.url).pathname), ['/sessions/sess-a/finalize'])
  assert.equal(store.rows.size, 2, 'the close is gone; the frames wait')
  await held.holdFinalize('sess-b', {})
  await held.send()
  assert.equal(store.rows.size, 3, 'sess-b\'s frame waits, so its close does too')
  state.consent = 'withdrawn'
  await held.send()
  assert.deepEqual(sent.map((call) => new URL(call.url).pathname), ['/sessions/sess-a/finalize', '/sessions/sess-b/finalize', '/sessions/sess-b/finalize'], 'sess-b\'s close, sent once ahead of its frame, once more with none')
  assert.equal(store.rows.size, 0)
})

test('a close the server no longer has a session for is deleted even where its frames wait', async () => {
  const { held, store, state } = holder()
  await held.holdFrame(frame(0))
  await held.holdFinalize('sess-a', {})
  state.consent = 'unset'
  state.reply = () => answer(404, { error: 'Session not found' })
  await held.send()
  assert.equal(store.rows.size, 1)
})

test('while a pass sends, the count it gives is of this server\'s frames, and the sessions are of every one', async () => {
  const { held, progress, state } = holder()
  await held.holdFrame({ ...frame(0, 'sess-x'), server: 'https://other.example' })
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  await held.send()
  assert.deepEqual(progress, [{ here: 2, accepted: 0 }, { here: 1, accepted: 1 }, { here: 0, accepted: 2 }])
  assert.equal(state.server, 'https://scan.example')
})

test('what is said of the frames that wait is brought up to date when a pass fails part of the way', async (t) => {
  const { held, store, summaries } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  const warn = console.warn
  console.warn = () => {}
  t.after(() => { console.warn = warn })
  const get = store.get.bind(store)
  let reads = 0
  store.get = async (id) => {
    if (++reads === 2) throw new Error('the database went away')
    return get(id)
  }
  assert.equal(summaries.at(-1)!.count, 2)
  await held.send()
  assert.equal(summaries.at(-1)!.count, 1, 'one went before the failure, and that is said')
})

test('a close being kept as the frames are deleted is still written', async () => {
  const store = memoryStore()
  const { held } = holder(store)
  const written = gate()
  store.putGate = written.promise
  const keeping = held.holdFinalize('sess-a', { glbFilename: 'walk.glb' })
  await held.clear()
  written.open()
  assert.equal(await keeping, true)
  assert.equal(store.rows.size, 1)
})

test('while a pass sends, what still waits is said after each frame, with how many the server has taken', async () => {
  const { held, progress, summaries } = holder()
  await held.holdFrame(frame(0))
  await held.holdFrame(frame(1))
  await held.send()
  assert.deepEqual(progress, [{ here: 2, accepted: 0 }, { here: 1, accepted: 1 }, { here: 0, accepted: 2 }])
  assert.equal(summaries.at(-1)!.count, 0, 'and the count when it ends')
})

test('a device that will not store says failed', async () => {
  const store = memoryStore()
  const { held } = holder(store)
  store.putFails = true
  assert.equal(await held.holdFrame(frame(0)), 'failed')
  assert.equal(await held.holdFinalize('sess-a', {}), false)
})

for (const stopped of ['a sign-in ran out', 'the server was out of reach'] as const) {
  test(`a walk during which ${stopped} arrives whole afterwards`, async (t) => {
    const store = memoryStore()
    const sender = new HeldFrames({ store, consent: () => 'granted', server: () => '', account: signedIn(() => NO_ACCOUNTS), run: async () => 'run-1', url: (path) => path })
    server.reset()
    page.visibilityState = 'visible'
    const provider = camera()
    const stream = new KeyframeStreamer(provider, { minIntervalMs: 0, pollIntervalMs: 3_600_000 })
    stream.held = sender
    t.after(() => stream.stop())
    await stream.start()
    if (stopped === 'a sign-in ran out') server.frame = server.finalize = 401
    else server.down = 'no answer'
    for (let i = 0; i < 3; i++) {
      provider.x += 1
      await (stream as unknown as { _tick(): Promise<void> })._tick()
      await settle()
    }
    await stream.stop({ glbFilename: 'walk.glb' })
    await sender.send()
    assert.equal(store.rows.size, 4, 'three frames and the finalize, still waiting')

    server.calls = []
    server.down = false
    server.frame = 200
    server.finalize = 200
    await sender.send()
    assert.deepEqual(server.calls.map((call) => call.url), [
      '/sessions/sess-1/keyframes', '/sessions/sess-1/keyframes', '/sessions/sess-1/keyframes', '/sessions/sess-1/finalize',
    ])
    assert.deepEqual(server.frames().map((call) => JSON.parse(String((call.body as FormData).get('meta'))).index), [0, 1, 2])
    assert.equal(server.finalizes()[0]!.body, '{"glbFilename":"walk.glb"}')
    assert.equal(store.rows.size, 0)
  })
}

// ─── Consent, and what the person is told ──────────────────────────────────

function controller() {
  const data = new Map<string, string>()
  const storage: ConsentStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  }
  let server = 'https://scan.example'
  const consent = new KeyframeConsent({ storage, server: () => server })
  consent.grant()
  const ledger = new KeyframeSessionLedger({ storage, server: () => server })
  let dropped = 0
  const asked: unknown[][] = []
  const streamer = { active: false, isTransitioning: false, start: async () => {}, abandon: async () => {} }
  /** What each deletion finds: three at first, and nothing after. */
  const kept = [3]
  const it = new KeyframeConsentController({
    consent,
    ledger,
    streamer,
    finalizePayload: () => ({}),
    ask: async () => true,
    confirmDelete: (...args) => { asked.push(args); return true },
    waitingFrames: async () => 3,
    readOnly: false,
    canStreamNow: () => false,
    dropQueued: async () => 0,
    dropHeld: async () => { dropped++; return kept.shift() ?? 0 },
    deleteSent: async () => ({ deleted: 1, alreadyGone: 0, pending: 0, failed: 0, offline: false, elsewhere: 0, forgotten: 0 }),
  })
  return { it, consent, ledger, asked, streamer, kept, dropped: () => dropped, move: () => { server = 'https://other.example'; consent.refresh() } }
}

test('turning camera frames off deletes what is kept', async () => {
  const c = controller()
  await c.it.setSwitch(false)
  assert.ok(c.dropped() >= 1)
})

test('another Scan server stops sending and keeps what waits for the first', async () => {
  const c = controller()
  c.move()
  await settle()
  assert.equal(c.consent.state, 'unset')
  assert.equal(c.dropped(), 0)
})

test('"Delete frames this phone sent" deletes what is kept too', async () => {
  const c = controller()
  c.ledger.add('sess-11111111-1111-4111-8111-111111111111')
  const said = await c.it.deleteSent()
  assert.ok(c.dropped() >= 1)
  assert.deepEqual(c.asked, [[false, 1, 3]], 'the question is told how many wait')
  assert.match(said, /^Deleted the frames from 1 scan session on your server\. 3 camera frames still waiting on this phone were deleted, unsent\./)
})

test('the kept frames go before a running stream is waited for, and what its stop keeps goes after it', async () => {
  const c = controller()
  c.ledger.add('sess-11111111-1111-4111-8111-111111111111')
  c.streamer.active = true
  const stopped = gate()
  c.streamer.abandon = () => stopped.promise
  c.kept.splice(0, Infinity, 2, 1)
  const deleting = c.it.deleteSent()
  await settle()
  assert.equal(c.dropped(), 1, 'deleted, which cancels a send under way, while the stop is still waiting')
  stopped.open()
  const said = await deleting
  assert.equal(c.dropped(), 2)
  assert.match(said, / 3 camera frames still waiting on this phone were deleted, unsent\./)
})

test('"Delete frames this phone sent" says how many it deleted, which is not always how many waited when it asked', async () => {
  const c = controller()
  c.ledger.add('sess-11111111-1111-4111-8111-111111111111')
  c.kept.splice(0, Infinity, 1)
  const said = await c.it.deleteSent()
  assert.deepEqual(c.asked, [[false, 1, 3]])
  assert.match(said, / 1 camera frame still waiting on this phone was deleted, unsent\./)
})

test('the switch says what it really deleted, and claims nothing where the deletion failed', async () => {
  const c = controller()
  const told: number[] = []
  assert.equal(await c.it.setSwitch(false, (frames) => told.push(frames)), 'off')
  assert.deepEqual(told, [3])
  const failed = controller()
  const it = new KeyframeConsentController({
    consent: failed.consent,
    ledger: failed.ledger,
    streamer: failed.streamer,
    finalizePayload: () => ({}),
    ask: async () => true,
    confirmDelete: () => true,
    waitingFrames: async () => 3,
    readOnly: false,
    canStreamNow: () => false,
    dropQueued: async () => 0,
    dropHeld: async () => { throw new Error('the database would not open') },
  })
  await it.setSwitch(false, (frames) => told.push(frames))
  assert.deepEqual(told, [3, 0])
})

const walkOf = async (it: ReturnType<typeof holder>, sessionId = 'sess-a'): Promise<void> => {
  const server = await it.held.serverNow()
  for (const index of [0, 1, 2]) assert.equal(await it.held.holdFrame({ ...frame(index, sessionId), server }), 'held')
}

test('in an app, photos turned off are deleted at once, before the server says who is signed in', async (t) => {
  const world = globalThis as { Capacitor?: unknown }
  world.Capacitor = { isNativePlatform: () => true }
  t.after(() => { delete world.Capacitor })
  const store = memoryStore()
  const anna: ScanDestination = { server: 'https://scan.example', subject: 'anna' }
  const never = gate()
  const held = new HeldFrames({
    store, consent: () => 'granted', server: () => anna.server, run: async () => 'run-1', url: (path) => path, fetch: async () => answer(200),
    account: { walk: async () => anna, now: async () => { await never.promise; return anna }, last: () => anna },
  })
  const server = await held.serverNow()
  assert.equal(await held.holdFrame({ ...frame(0), server }), 'held')
  const clearing = held.clear()
  await settle()
  assert.equal(store.rows.size, 0, 'a page left now leaves nothing to be sent after a later yes')
  never.open()
  assert.equal(await clearing, 1)
})

test('photos of a sign-in behind a Hub that ran out are not sent under the next one, and the person is told and can delete them', async () => {
  const it = holder()
  it.state.account = { server: 'https://scan.example', subject: null, hubScope: 'login-a' }
  await walkOf(it)
  it.state.account = { server: 'https://scan.example', subject: null, hubScope: 'login-b' }
  await it.held.send()
  assert.deepEqual([it.sent.length, it.summaries.at(-1)?.count, it.summaries.at(-1)?.why], [0, 3, 'account'])
  assert.equal(await it.held.waitingCount(), 3)
  assert.equal(await it.held.clear(), 3)
})

test('photos shown as waiting for another server go when photos are turned off', async () => {
  const it = holder()
  it.state.account = { server: 'https://scan.example', subject: 'anna' }
  await walkOf(it)
  it.state.server = 'https://other.example'
  it.state.account = { server: 'https://other.example', subject: 'anna' }
  await it.held.send()
  assert.deepEqual([it.sent.length, it.summaries.at(-1)?.elsewhere], [0, ['scan.example']])
  assert.equal(await it.held.waitingCount(), 3)
  assert.equal(await it.held.clear(), 3)
})

test('the delete question and its result say the frames that wait here go too', () => {
  assert.match(confirmDeleteText({ sessions: 1, streaming: false, waiting: 1 }), / The 1 camera frame still waiting on this phone is deleted too, unsent\.$/)
  assert.match(confirmDeleteText({ sessions: 2, streaming: true, waiting: 30 }), / The 30 camera frames still waiting on this phone are deleted too, unsent\. Sending stops now\.$/)
  assert.doesNotMatch(confirmDeleteText({ sessions: 1, streaming: false, waiting: 0 }), /waiting/)
  assert.equal(waitingDeletedText(0), '')
  assert.equal(waitingDeletedText(1), '1 camera frame still waiting on this phone was deleted, unsent.')
})

test('the row says frames wait, how long they are kept, and that a sign-in is wanted', () => {
  const counts = { sent: 2, skipped: 0, failed: 0 }
  const row = (more: object) => keyframeStatusText({ state: 'granted', streaming: true, counts, offline: false, ...more })
  const thirty = '30 frames are waiting, deleted unsent the next time you open the app.'
  assert.equal(row({}), 'Sending frames. 2 sent.')
  assert.equal(row({ offline: true }), 'Sending frames (server not answering). 2 sent.')
  assert.equal(row({ signInNeeded: true, held: 30 }), `Sign in to send frames. 2 sent. ${thirty}`)
  assert.equal(row({ streaming: false, held: 1 }), 'On. Not sending right now. 1 frame is waiting, deleted unsent the next time you open the app.')
  assert.equal(row({ streaming: false, signInNeeded: true }), 'On. Not sending: sign in to send camera frames.')
  assert.equal(row({ streaming: false, signInNeeded: true, held: 30 }), `On. Not sending: sign in to send camera frames. ${thirty}`)
  assert.equal(row({ streaming: false, held: 30, sending: true }), `On. Sending the frames kept on this phone. ${thirty}`)
  assert.equal(row({ streaming: false, held: 0, sending: true }), 'On. Not sending right now.')
  assert.equal(row({ state: 'withdrawn', held: 3 }), 'Keyframe sharing is off. Server recognition can still send images when enabled.')
})

test('one banner says what the upload queue holds and what frames a sign-in would send', () => {
  const uploads = { type: 'offline-held', count: 1, what: '1 scan upload', here: 1, elsewhere: [] as string[] }
  const frames = { type: 'frames-held', count: 30, here: 30, elsewhere: [] as string[], why: 'sign-in' }
  const asked = 'waiting on this device: the server asked you to sign in. Sign in to send'
  const mixed = 'Camera frames are deleted, unsent, the next time you open the app. Everything else is kept, and you are asked after 30 days.'
  assert.equal(heldBannerText(mergedHeld(uploads, frames, false)), `1 scan upload and 30 camera frames are ${asked} them. ${mixed}`)
  assert.equal(heldBannerText(mergedHeld(undefined, frames, false)), `30 camera frames are ${asked} them. They are deleted, unsent, the next time you open the app.`)
  assert.equal(heldBannerText(mergedHeld(undefined, { ...frames, count: 1, here: 1 }, false)), `1 camera frame is ${asked} it. It is deleted, unsent, the next time you open the app.`)
  assert.equal(heldBannerText(mergedHeld(uploads, undefined, false)), `1 scan upload is ${asked} it. Kept, and you are asked after 30 days.`)
  assert.equal(mergedHeld(uploads, { ...frames, count: 0 }, true).what, '1 scan upload', 'frames all sent: the uploads stay')
  assert.equal(mergedHeld(undefined, { ...frames, count: 0 }, false).count, 0)
  // Frames waiting for a server that has not answered ask nothing of the person, so they raise no banner...
  for (const why of ['offline', 'server']) assert.equal(mergedHeld(undefined, { ...frames, why }, false).count, 0, why)
  // ...and those kept for another server are named whatever the reason.
  assert.equal(mergedHeld(undefined, { ...frames, why: 'offline', here: 0, elsewhere: ['scan.example'] }, false).count, 30)
})

test('the status line says a wait when it begins, and that the device keeps no more', () => {
  const frames = { type: 'frames-held', count: 30, here: 30, elsewhere: [] as string[], added: true }
  assert.equal(queueNoticeLines({ ...frames, why: 'sign-in' })?.status, 'The server asked you to sign in\n• Camera frames are kept while the app stays open')
  assert.equal(queueNoticeLines({ ...frames, why: 'offline' })?.status, 'Offline — camera frames kept on this device\n• Sent when you are back online, if the app is still open')
  for (const why of ['server', 'consent']) assert.equal(queueNoticeLines({ ...frames, why }), null, why)
  assert.equal(queueNoticeLines({ ...frames, why: 'sign-in', added: false }), null, 'said once, when the wait begins')
  assert.equal(queueNoticeLines({ type: 'frames-full' })?.status, 'This device keeps no more camera frames\n• New ones are not kept until these are sent')
  assert.equal(queueNoticeLines({ type: 'frames-dropped', message: 'Dropped 2 camera frames.' })?.status, 'Dropped 2 camera frames.')
})

test('a signed-in lost JPEG reply is recovered on replay without resending or confirming live geometry', async t => {
  const { createHash } = await import('node:crypto')
  const sha = (value: string) => createHash('sha256').update(value).digest('hex')
  const { held, sent, state, store, arrived } = holder()
  const sessionId = 'sess-lost'
  const sub = 'local-test-owner'
  const arRunId = 'walk.2'
  const stream = new KeyframeStreamer(camera(), { runId: () => arRunId, minIntervalMs: 0, pollIntervalMs: 3_600_000 })
  stream.held = held
  let confirmations = 0
  stream.onAcceptedView = () => confirmations++
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/sessions') return answer(201, { sessionId, frameReceipt: 1, owner: { sub, email: 'private@example.com' } })
    if (url.endsWith('/keyframes')) throw new TypeError('Lost response')
    return answer(200)
  })
  t.after(() => stream.stop())
  await stream.start()
  await (stream as unknown as { _tick(): Promise<void> })._tick()
  for (let i = 0; i < 100 && !store.rows.size; i++) await settle(5)
  assert.equal(store.rows.size, 1)
  assert.doesNotMatch(JSON.stringify([...store.rows.values()]), /local-test-owner|private@example/)
  const proof = { index: 0, epoch: 0, imageSha256: sha('jpeg'), arRunSha256: sha(arRunId) }
  state.reply = ({ url }) => {
    if (url.endsWith('/api/scan/v1')) return answer(200, { captureProtocol: { frameReceipt: 1 } })
    if (url.endsWith('/authenticate/whoami')) return answer(200, { sub })
    if (url.endsWith('/capture/receipts/sess-lost?frameIndex=0')) return answer(200, { id: sessionId, acceptedFrame: proof })
    return answer(500)
  }
  await held.send()
  assert.equal(store.rows.size, 0)
  assert.deepEqual(arrived, [{ [sessionId]: 1 }])
  assert.equal(confirmations, 0)
  assert.equal(sent.length, 3)
  assert.ok(sent.every(r => !r.form && !r.json && !r.url.includes(sub)))
})

test('a signed-in walk without the receipt flag retries directly without a stored owner digest', async t => {
  const { held, sent, store, arrived } = holder()
  const stream = new KeyframeStreamer(camera(), { runId: () => 'walk.2', minIntervalMs: 0, pollIntervalMs: 3_600_000 })
  stream.held = held
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/sessions') return answer(201, { sessionId: 'sess-default', owner: { sub: 'local-test-owner' } })
    if (url.endsWith('/keyframes')) throw new TypeError('Lost response')
    return answer(200)
  })
  t.after(() => stream.stop())
  await stream.start()
  await (stream as unknown as { _tick(): Promise<void> })._tick()
  for (let i = 0; i < 100 && !store.rows.size; i++) await settle(5)
  assert.equal(store.rows.size, 1)
  assert.doesNotMatch(JSON.stringify([...store.rows.values()]), /local-test-owner|receiptOwner/)
  await held.send()
  assert.equal(sent.length, 1)
  assert.ok(sent[0].form?.has('image'))
  assert.deepEqual(arrived, [{ 'sess-default': 1 }])
  assert.equal(store.rows.size, 0)
})

test('receipt replay requires matching identity, tracking, bytes and current consent', async () => {
  const { createHash } = await import('node:crypto')
  const sha = (value: string) => createHash('sha256').update(value).digest('hex')
  for (const scenario of ['match', 'image', 'run', 'index', 'epoch', 'unknown', 'session', 'account', 'server',
                          'withdraw', 'clear', 'offline', 'missing', 'disabled', 'depth', 'depth-account',
                          'deferred', 'deferred-account', 'missing-walk']) {
    const { held, state, sent, store, arrived } = holder()
    const original = frame(3, 'sess-a', scenario.startsWith('depth'))
    const receiptOwner = sha(JSON.stringify([state.server, original.sessionId, 'owner']))
    const candidate = { ...original, receiptOwner, uploadOnly: scenario.startsWith('deferred'),
      meta: { ...original.meta, epoch: 7, arRunId: 'run' } }
    assert.ok(held.holdFrameNow(candidate))
    let post = 0
    state.reply = async ({ url, signal, form }) => {
      if (form) { post++; return answer(200) }
      if (url.endsWith('/api/scan/v1')) return answer(200, { captureProtocol: { frameReceipt: scenario === 'disabled' ? 0 : 1 } })
      if (url.endsWith('/authenticate/whoami')) return answer(200, { sub: scenario.endsWith('account') ? 'other' : 'owner' })
      if (scenario === 'server') state.server = 'https://another.example'
      if (scenario === 'withdraw') state.consent = 'withdrawn'
      if (scenario === 'clear') { await held.clear(); assert.equal(signal.aborted, true) }
      if (scenario === 'offline') return QUEUED()
      if (scenario === 'missing-walk') return answer(404)
      if (scenario === 'missing') return url.endsWith('/sess-a') ? answer(200, { id: 'sess-a' }) : answer(404)
      return answer(200, { id: scenario === 'session' ? 'sess-b' : 'sess-a', acceptedFrame: {
        index: scenario === 'index' ? 0 : 3,
        epoch: scenario === 'unknown' ? null : scenario === 'epoch' ? 8 : 7,
        imageSha256: sha(scenario === 'image' ? 'different' : 'jpeg 3'),
        arRunSha256: sha(scenario === 'run' ? 'different' : 'run'),
      } })
    }
    await held.send()
    const resend = ['depth', 'disabled', 'missing', 'deferred'].includes(scenario)
    assert.equal(post, resend ? 1 : 0, scenario)
    assert.equal(arrived.length, resend || scenario === 'match' ? 1 : 0, scenario)
    assert.equal(store.rows.size, resend || scenario === 'match' || scenario === 'clear' ? 0 : 1, scenario)
    if (scenario === 'depth' || scenario === 'deferred') {
      assert.equal(sent.at(-1)?.form?.has('depth'), scenario === 'depth')
      assert.ok(sent.every(r => !r.url.includes('receipts')))
    }
    if (scenario.endsWith('account')) assert.ok(sent.every(r => !r.url.includes('sess-a')))
  }
})

test('a hybrid receipt stays on one native sign-in, including a change while reading the receipt', async () => {
  const { createHash } = await import('node:crypto')
  const { SCAN_SERVER_KEY, SHELL_SESSION_KEY } = await import('../../../src/shared/storage-keys.ts')
  const sha = (value: string) => createHash('sha256').update(value).digest('hex')
  const saved = new Map([[SCAN_SERVER_KEY, 'https://scan.example']])
  const stand = {
    location: new URL('https://localhost/'),
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
    localStorage: { getItem: (key: string) => saved.get(key) ?? null },
  }
  const before = Object.keys(stand).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(stand)) Object.defineProperty(globalThis, name, { value, configurable: true })
  try {
    for (const changed of [false, true]) {
      saved.set(SHELL_SESSION_KEY, 'synthetic-first')
      const { held, state, sent, store, arrived } = holder()
      const receiptOwner = sha(JSON.stringify([state.server, 'sess-a', 'owner']))
      assert.ok(held.holdFrameNow({ ...frame(3), receiptOwner, meta: { index: 3, epoch: 2, arRunId: 'run' } }))
      state.reply = ({ url }) => {
        if (url.endsWith('/api/scan/v1')) return answer(200, { captureProtocol: { frameReceipt: 1 } })
        if (url.endsWith('/authenticate/whoami')) return answer(200, { sub: 'owner' })
        if (changed) saved.set(SHELL_SESSION_KEY, 'synthetic-second')
        return answer(200, { id: 'sess-a', acceptedFrame: {
          index: 3, epoch: 2, imageSha256: sha('jpeg 3'), arRunSha256: sha('run'),
        } })
      }
      await held.send()
      assert.equal(sent.length, 3)
      assert.ok(sent.every(r => new Headers(r.headers).get('Authorization') === 'Bearer synthetic-first' && !r.form))
      assert.equal(arrived.length, changed ? 0 : 1)
      assert.equal(store.rows.size, changed ? 1 : 0)
      assert.ok(!JSON.stringify([...store.rows.values()]).includes('synthetic-'))
    }
  } finally {
    for (const [name, had] of before) {
      if (had) Object.defineProperty(globalThis, name, had)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('an account switch during a fallback POST cannot consume the photo or hand its finalize to another owner', async () => {
  const { createHash } = await import('node:crypto')
  const { forgetPlaceAccess } = await import('../../../src/shared/place-access.ts')
  const sha = (value: string) => createHash('sha256').update(value).digest('hex')
  const { held, state, sent, store, arrived } = holder()
  const receiptOwner = sha(JSON.stringify([state.server, 'sess-a', 'owner']))
  const photo = { ...frame(3), receiptOwner, meta: { index: 3, epoch: 2, arRunId: 'run' } }
  assert.equal(await held.holdFrame(photo), 'held')
  assert.ok(await held.holdFinalize('sess-a', { glbFilename: 'walk.glb' }, state.server, receiptOwner))
  let sub = 'owner'
  let uploads = 0
  let closes = 0
  const switchAccount = () => { sub = 'other'; forgetPlaceAccess() }
  state.reply = ({ url, form, json }) => {
    if (url.endsWith('/authenticate/whoami')) return answer(200, { sub })
    if (url.endsWith('/api/scan/v1')) return answer(200, { captureProtocol: { frameReceipt: 1 } })
    if (url.endsWith('?frameIndex=3')) {
      return uploads === 0 ? answer(404) : answer(200, { id: 'sess-a', acceptedFrame: {
        index: 3, epoch: 2, imageSha256: sha('jpeg 3'), arRunSha256: sha('run'),
      } })
    }
    if (url.endsWith('/capture/receipts/sess-a')) return answer(200, { id: 'sess-a' })
    if (form) { uploads++; switchAccount() }
    if (json && ++closes === 1) switchAccount()
    return answer(200)
  }
  await held.send()
  assert.deepEqual([uploads, closes, store.rows.size, arrived.length], [1, 0, 2, 0])
  await held.send()
  assert.ok(sent.at(-1)?.url.endsWith('/authenticate/whoami'))
  sub = 'owner'
  await held.send()
  assert.deepEqual([uploads, closes, store.rows.size, arrived.length], [1, 1, 1, 1])
  await held.send()
  assert.ok(sent.at(-1)?.url.endsWith('/authenticate/whoami'))
  assert.equal(closes, 1, 'a pending finalize is owner-bound even after its frames have gone')
  sub = 'owner'
  await held.send()
  assert.deepEqual([uploads, closes, store.rows.size, arrived], [1, 2, 0, [{ 'sess-a': 1 }]])
  assert.deepEqual(sent.at(-1)?.json, { glbFilename: 'walk.glb' })
})
