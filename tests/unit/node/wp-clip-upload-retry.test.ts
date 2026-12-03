/**
 * A person clip upload that fails for a reason that may pass is sent again (src/capture/clip-upload.ts).
 *
 * The server answers 503 with Retry-After once INGEST_MAX_CONCURRENT uploads are being taken (server/ingest_slots.ts),
 * and the page gave up on the clip there, though a take cannot be shot again. These tests run the uploader against a
 * stand-in XMLHttpRequest that answers as planned, with waits that return at once.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-clip-upload-retry.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  CLIP_BUSY_WAIT_S,
  CLIP_MAX_WAIT_S,
  CLIP_UPLOAD_ATTEMPTS,
  type ClipTryFailure,
  type ClipUploadRetry,
  clipRetryWaitSeconds,
  uploadPersonClip,
} from '../../../src/capture/clip-upload.ts'
import type { RecordedClip } from '../../../src/capture/clip-recorder.ts'

/** How the stand-in answers one try: a status with a body and headers, no answer at all, or a cancel. */
type Answer = { status: number; body?: string; headers?: Record<string, string> } | 'network-error' | 'abort'

const ACCEPTED = { sessionId: 'clip-session', scanId: 'scan-1', jobId: null, clipUrl: '/sessions/clip-session/clip/clip.mp4' }
const BUSY = JSON.stringify({ error: 'The server is already taking 16 uploads, its most at once. Try again in 30 seconds.', code: 'busy', retryAfterSeconds: 30 })

/** Installs a stand-in XMLHttpRequest that answers each send with the next of `answers`, and records what was sent. */
function serverAnswering(answers: Answer[]) {
  const plan = [...answers]
  const sent: Array<{ method: string; url: string; body: FormData }> = []
  class FakeXHR {
    status = 0
    responseText = ''
    upload = { addEventListener: () => {} }
    #method = ''
    #url = ''
    #headers: Record<string, string> = {}
    #listeners = new Map<string, Array<() => void>>()
    open(method: string, url: string) {
      this.#method = method
      this.#url = url
    }
    addEventListener(type: string, listener: () => void) {
      this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener])
    }
    getResponseHeader(name: string): string | null {
      return this.#headers[name.toLowerCase()] ?? null
    }
    send(body: FormData) {
      sent.push({ method: this.#method, url: this.#url, body })
      const answer = plan.shift() ?? 'network-error'
      queueMicrotask(() => {
        if (answer === 'network-error') return this.#fire('error')
        if (answer === 'abort') return this.#fire('abort')
        this.status = answer.status
        this.responseText = answer.body ?? ''
        for (const [name, value] of Object.entries(answer.headers ?? {})) this.#headers[name.toLowerCase()] = value
        this.#fire('load')
      })
    }
    #fire(type: string) {
      for (const listener of this.#listeners.get(type) ?? []) listener()
    }
  }
  const g = globalThis as unknown as Record<string, unknown>
  const before = g.XMLHttpRequest
  g.XMLHttpRequest = FakeXHR
  return {
    sent,
    unanswered: () => plan.length,
    restore: () => {
      if (before === undefined) delete g.XMLHttpRequest
      else g.XMLHttpRequest = before
    },
  }
}

function recordedClip(): RecordedClip {
  return {
    blob: new Blob([new Uint8Array(4096)], { type: 'video/mp4' }),
    mimeType: 'video/mp4',
    fileName: 'clip.mp4',
    durationMs: 4000,
    width: 1080,
    height: 1920,
    nominalFps: 30,
    poseTrack: { hasArSession: true } as unknown as RecordedClip['poseTrack'],
    recordedAt: '2026-12-03T10:00:00.000Z',
  }
}

/** Uploads a clip against `answers`: what it came to, the waits it was told of and slept, and what was sent. */
async function upload(answers: Answer[]) {
  const server = serverAnswering(answers)
  const retries: ClipUploadRetry[] = []
  const slept: number[] = []
  try {
    const outcome = await uploadPersonClip(recordedClip(), {
      takeId: 'take-1',
      onRetry: (retry) => retries.push(retry),
      sleep: async (ms) => {
        slept.push(ms)
      },
    }).then((result) => ({ result, error: null }), (error: Error) => ({ result: null, error }))
    return { ...outcome, retries, slept, sent: server.sent, unanswered: server.unanswered() }
  } finally {
    server.restore()
  }
}

test('a clip refused 503 waits out Retry-After, is sent again from the same form, and lands', async () => {
  const run = await upload([
    { status: 503, body: BUSY, headers: { 'Retry-After': '30' } },
    { status: 202, body: JSON.stringify(ACCEPTED) },
  ])
  assert.equal(run.error, null)
  assert.deepEqual(run.result, ACCEPTED)
  assert.deepEqual(run.retries, [{ attempt: 2, attempts: CLIP_UPLOAD_ATTEMPTS, waitSeconds: 30, reason: JSON.parse(BUSY).error }])
  assert.deepEqual(run.slept, [30_000])
  assert.equal(run.sent.length, 2)
  assert.equal(run.sent[1]?.body, run.sent[0]?.body, 'the second try sends the form, and the clip in it, again')
  assert.deepEqual(run.sent.map((s) => [s.method, s.url]), [['POST', '/ingest-video'], ['POST', '/ingest-video']])
  const video = run.sent[1]?.body.get('video')
  assert.ok(video instanceof Blob && video.size === 4096, 'the clip is still in the form')
  assert.equal(run.sent[1]?.body.get('takeId'), 'take-1')
})

test('a 503 whose Retry-After cannot be read waits the body\'s retryAfterSeconds, or 30 s when it names none', async () => {
  const fromBody = await upload([
    { status: 503, body: JSON.stringify({ error: 'busy', retryAfterSeconds: 12 }) },
    { status: 202, body: JSON.stringify(ACCEPTED) },
  ])
  assert.deepEqual(fromBody.slept, [12_000])
  const unnamed = await upload([{ status: 503, body: 'Service Unavailable' }, { status: 202, body: JSON.stringify(ACCEPTED) }])
  assert.deepEqual(unnamed.slept, [CLIP_BUSY_WAIT_S * 1000])
  assert.equal(unnamed.retries[0]?.reason, 'HTTP 503')
})

test('a dropped connection is tried again after a back-off', async () => {
  const run = await upload(['network-error', 'network-error', { status: 202, body: JSON.stringify(ACCEPTED) }])
  assert.deepEqual(run.result, ACCEPTED)
  assert.deepEqual(run.slept, [5_000, 10_000])
  assert.deepEqual(run.retries.map((r) => [r.attempt, r.reason]), [[2, 'Network error during upload'], [3, 'Network error during upload']])
})

test('a server that stays busy is tried CLIP_UPLOAD_ATTEMPTS times in all, and the last answer is the error', async () => {
  const busy: Answer = { status: 503, body: BUSY, headers: { 'Retry-After': '30' } }
  const run = await upload([busy, busy, busy, busy, busy, { status: 202, body: JSON.stringify(ACCEPTED) }])
  assert.equal(run.result, null)
  assert.equal(run.error?.message, JSON.parse(BUSY).error)
  assert.equal(run.sent.length, CLIP_UPLOAD_ATTEMPTS)
  assert.deepEqual(run.retries.map((r) => r.attempt), [2, 3, 4, 5])
  assert.equal(run.unanswered, 1, 'no sixth try')
})

test('a refusal that is the request\'s own, such as 413, is not tried again', async () => {
  const run = await upload([{ status: 413, body: JSON.stringify({ error: 'video exceeds 1500000000 bytes' }) }])
  assert.equal(run.error?.message, 'video exceeds 1500000000 bytes')
  assert.equal(run.sent.length, 1)
  assert.deepEqual(run.retries, [])
})

test('an accepted upload whose answer cannot be read, and a cancelled one, are not sent again', async () => {
  const unreadable = await upload([{ status: 202, body: 'not json' }])
  assert.equal(unreadable.error?.message, 'Upload succeeded but the response could not be read')
  assert.equal(unreadable.sent.length, 1)
  const cancelled = await upload(['abort'])
  assert.equal(cancelled.error?.message, 'Upload cancelled')
  assert.equal(cancelled.sent.length, 1)
})

test('the waits: Retry-After within 1 s and CLIP_MAX_WAIT_S, a doubling back-off otherwise, and none past the last try', () => {
  const failure = (status: number, retryAfter: string | null = null, retryAfterSeconds: unknown = null): ClipTryFailure =>
    ({ status, retryAfter, retryAfterSeconds, reason: '' })
  assert.equal(clipRetryWaitSeconds(failure(503, '600'), 1), CLIP_MAX_WAIT_S)
  assert.equal(clipRetryWaitSeconds(failure(503, '0'), 1), 1)
  assert.equal(clipRetryWaitSeconds(failure(429, ' 7 '), 1), 7)
  assert.equal(clipRetryWaitSeconds(failure(503, 'Wed, 21 Oct 2026 07:28:00 GMT', 9), 1), 9, 'a date is not read; the body is')
  assert.equal(clipRetryWaitSeconds(failure(503, null, 'soon'), 1), CLIP_BUSY_WAIT_S)
  assert.deepEqual([1, 2, 3, 4].map((tried) => clipRetryWaitSeconds(failure(502), tried)), [5, 10, 20, 40])
  assert.equal(clipRetryWaitSeconds(failure(408), 1), 5, 'an upload the server timed out is sent again')
  assert.equal(clipRetryWaitSeconds(failure(0), CLIP_UPLOAD_ATTEMPTS), null)
  for (const status of [400, 401, 403, 404, 413, 415]) assert.equal(clipRetryWaitSeconds(failure(status), 1), null, String(status))
})

test('the page shows the wait while a person clip waits to be sent again', () => {
  const source = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(source, /uploadPersonClip\(clip, \{[\s\S]*?onRetry: r => overlay\.setStatus\(`[^`]*\$\{r\.waitSeconds\} s/)
})
