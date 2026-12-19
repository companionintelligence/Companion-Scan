import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createPhotoPreview } from '../../../src/inference/preview.ts'
import { CAPABILITIES_PATH, forgetBuilds3d } from '../../../src/shared/server-capabilities.ts'
import { SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../../../src/shared/storage-keys.ts'

afterEach(forgetBuilds3d)
const photo = {
  blob: new Blob(['photo'], { type: 'image/jpeg' }), mode: 'server' as const, base: '', stillCurrent: () => true,
}
const available = () => Response.json({ inferencePreview: 'nanodet' })
const detections = () => Response.json(['person', 'free text', 'chair', 'chair', 'cup', 'sink'].map((label) => ({
  label, confidence: 0.8,
  bbox: label === 'cup' ? [0.51, 0.2, 0.61, 0.3] : label === 'sink' ? [0.55, 0.4, 0.93, 0.79] : [0.1, 0.1, 0.5, 0.5],
})))
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

test('device mode, stale captures and other origins never request a preview, even discovery', async () => {
  let calls = 0
  const preview = createPhotoPreview(async () => { calls++; return available() })
  const params = { ...photo, show: () => {} }
  await preview({ ...params, mode: 'webgpu' })
  await preview({ ...params, base: 'https://other.example' })
  await preview({ ...params, stillCurrent: () => false })
  assert.equal(calls, 0)
})

test('only an explicit nanodet capability enables previews', async () => {
  for (const report of [{}, null, { inferencePreview: true }, { inferencePreview: 'other' }]) {
    forgetBuilds3d()
    const calls: string[] = []
    const preview = createPhotoPreview(async (url) => { calls.push(String(url)); return Response.json(report) })
    await preview({ ...photo, show: () => calls.push('shown') })
    assert.deepEqual(calls, [CAPABILITIES_PATH])
  }
})

test('only sequential camera previews opt in to weak candidates, associating locally across adjacent hints', async () => {
  const shown: string[][] = []
  const replies = [0.8, 0.42, 0.42, 0.8, 0.42, 0.8, 0.42, 0.42]
  const requests: FormData[] = []
  const preview = createPhotoPreview(async (_, init) => {
    if (init?.method !== 'POST') return available()
    requests.push(init.body as FormData)
    return Response.json([
      { label: 'chair', bbox: [0.1, 0.1, 0.4, 0.4], confidence: replies.shift() },
      { label: 'bed', bbox: [0.4, 0.4, 0.6, 0.6], confidence: 0.44 },
    ])
  })
  const params = { ...photo, show: (labels: string[]) => shown.push(labels) }
  const camera = {}
  for (let index = 0; index < 7; index++) {
    if (index === 6) preview.reset()
    await preview({ ...params, frame: {
      camera, session: 'one', run: 'walk', epoch: index >= 4 ? 1 : 0, width: 640, height: 480, index, timeMs: index * 2_500,
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    } })
  }
  await preview(params)
  assert.deepEqual(shown, [['chair'], ['chair'], ['chair'], ['chair']])
  assert.deepEqual(requests.map(body => body.get('tracking')), [...Array(7).fill('two-pass'), null])
  assert.deepEqual([...requests[0].keys()], ['image', 'mode', 'tracking'])
})

test('the preview uses the same JPEG and cookie session, returning only two distinct labels', async () => {
  const calls: Array<[string, RequestInit | undefined]> = []
  const preview = createPhotoPreview(async (url, init) => {
    calls.push([String(url), init])
    return init?.method === 'POST' ? detections() : available()
  })
  const shown: string[][] = []
  await preview({ ...photo, show: (labels) => shown.push(labels) })
  assert.deepEqual(shown, [['chair', 'cup']])
  assert.deepEqual(calls.map(([url]) => url), [CAPABILITIES_PATH, '/infer'])
  const request = calls[1][1]!
  assert.equal(request.credentials, 'same-origin')
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers, undefined)
  assert.ok(request.body instanceof FormData)
  assert.equal(request.body.get('mode'), 'preview')
  assert.equal(await (request.body.get('image') as Blob).text(), 'photo')
  assert.equal(request.body.has('profile'), false)
})

test('a native preview needs a paired session and cannot follow a changed server', async () => {
  const globals = globalThis as unknown as Record<string, unknown>
  const base = 'https://scan.example'
  let server = base
  let session: string | null = null
  const posted: Array<[string, string | null]> = []
  let calls = 0
  globals.Capacitor = { isNativePlatform: () => true }
  globals.localStorage = {
    getItem: (key: string) => key === SCAN_SERVER_KEY ? server : key === SHELL_SESSION_KEY ? session : null,
  }
  try {
    const preview = createPhotoPreview(async (url, init) => {
      calls++
      if (init?.method !== 'POST') return available()
      posted.push([String(url), new Headers(init.headers).get('Authorization')])
      return detections()
    })
    const params = { ...photo, base, show: () => {} }
    await preview(params)
    assert.equal(calls, 0)
    session = 'test-session'
    const changed = preview(params)
    server = 'https://another.example'
    await changed
    assert.equal(posted.length, 0)
    server = base
    await preview(params)
    assert.deepEqual(posted, [[base + '/infer', 'Bearer test-session']])
  } finally {
    delete globals.Capacitor
    delete globals.localStorage
  }
})

test('a newer photo aborts the previous preview, stale replies and failures are silent and never retried', async () => {
  let previous: AbortSignal | null | undefined
  let answer!: (response: Response) => void
  let posts = 0
  let current = true
  const shown: string[][] = []
  const preview = createPhotoPreview(async (_, init) => {
    if (init?.method !== 'POST') return available()
    posts++
    if (posts === 1) {
      previous = init.signal
      return new Promise<Response>((resolve) => { answer = resolve })
    }
    if (posts === 3) return new Response(null, { status: 503 })
    if (posts === 4) current = false
    return detections()
  })
  const params = { ...photo, stillCurrent: () => current, show: (labels: string[]) => shown.push(labels) }
  const old = preview(params)
  await tick()
  await preview(params)
  assert.equal(previous?.aborted, true)
  answer(detections())
  await old
  await preview(params)
  await preview(params)
  assert.equal(posts, 4)
  assert.deepEqual(shown, [['chair', 'cup']])
})

test('the two-second budget covers discovery and the POST, including a late reply ignoring abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let signal: AbortSignal | null | undefined
  let answer!: (response: Response) => void
  let shown = false
  const preview = createPhotoPreview(async (_, init) => {
    if (init?.method !== 'POST') return new Promise<Response>((resolve) => setTimeout(() => resolve(available()), 800))
    signal = init.signal
    return new Promise<Response>((resolve) => { answer = resolve })
  })
  const pending = preview({ ...photo, show: () => { shown = true } })
  t.mock.timers.tick(1_999)
  await tick()
  assert.equal(signal?.aborted, false)
  t.mock.timers.tick(1)
  await pending
  assert.equal(signal?.aborted, true)
  answer(detections())
  await tick()
  assert.equal(shown, false)
})
