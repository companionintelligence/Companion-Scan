/**
 * "Solve on this Mac" in the editor (src/viewer/mac-splat-plan.ts, mac-splat-solve.ts, mac-splat-panel.ts): which
 * frames it takes from a server it does not trust, what it sends the desktop app, how it stops, and what its block says.
 *
 * Run: npm run test:mac-splat
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  keyframeFileName,
  keyframePath,
  MacSolveRefusal,
  planMacSolve,
  readFrame,
} from '../../../src/viewer/mac-splat-plan.ts'
import {
  macSolveAvailability,
  MacSolveCancelled,
  MAX_FRAME_BYTES,
  macSplatPly,
  readCapped,
  runMacSolve,
  saveMacSplat,
  type MacSolveProgress,
  type TauriCore,
} from '../../../src/viewer/mac-splat-solve.ts'
import { IDLE_TEXT, macSplatView, overallProgress, durationText, sendMacSplat } from '../../../src/viewer/mac-splat-panel.ts'
import { SENDING_SPLAT_TEXT, type SplatLayerUpload } from '../../../src/viewer/device-splat-send.ts'

const SESSION = 'sess-0f3c1d2e-1111-2222-3333-444455556666'

type Frame = Record<string, unknown>

function frame(i: number, over: Frame = {}): Frame {
  return {
    frameId: `${SESSION}-${i}`,
    rgbUrl: `/sessions/${SESSION}/keyframes/${keyframeFileName(i)}`,
    pose: { position: { x: i * 0.1, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    posed: true,
    epoch: 0,
    intrinsics: { width: 960, height: 1280, fx: 900, fy: 900, cx: 480, cy: 640 },
    ...over,
  }
}

const frames = (n: number, over: (i: number) => Frame = () => ({})) => ({ frames: Array.from({ length: n }, (_, i) => frame(i, over(i))) })

const refusal = (payload: unknown, pattern: RegExp) =>
  assert.throws(() => planMacSolve(payload, SESSION), (error: unknown) => error instanceof MacSolveRefusal && pattern.test(error.message))

test('only this session\'s keyframes are taken, and the app fetches the path it builds', () => {
  for (const url of [
    `/sessions/sess-other/keyframes/kf-00001.jpg`,
    `https://evil.example/sessions/${SESSION}/keyframes/kf-00001.jpg`,
    `//evil.example/sessions/${SESSION}/keyframes/kf-00001.jpg`,
    `/sessions/${SESSION}/keyframes/../../../etc/passwd`,
    `/sessions/${SESSION}/keyframes/kf-00001.jpg?token=x`,
    `/sessions/${SESSION}/keyframes/kf-1.jpg`,
    `/sessions/${SESSION}/keyframes/kf-00001.jpeg`,
  ]) {
    assert.equal(readFrame(frame(1, { rgbUrl: url }), SESSION), null, url)
  }
  assert.equal(readFrame(frame(7), SESSION)!.index, 7)
  assert.equal(keyframePath(SESSION, 7), `/sessions/${SESSION}/keyframes/kf-00007.jpg`)
  assert.throws(() => keyframePath('sess-/../x', 1), MacSolveRefusal)
  assert.throws(() => planMacSolve(frames(20), '../../x'), MacSolveRefusal)
})

test('numbers that are not finite and bounded are dropped, never passed on', () => {
  const read = readFrame(frame(0, {
    pose: { position: { x: Number.POSITIVE_INFINITY, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { width: '960', height: 1280, fx: -1, fy: Number.NaN, fovYDeg: 400, cx: 1e9, extra: 'x' },
  }), SESSION)!
  assert.equal(read.posed, false, 'a pose with a missing or infinite number is no pose')
  assert.deepEqual(read.intrinsics, {})
  // The server's 1 x 1 stands for no size.
  assert.deepEqual(readFrame(frame(0, { intrinsics: { width: 1, height: 1, fovYDeg: 55 } }), SESSION)!.intrinsics, { fovYDeg: 55 })
})

test('one tracking epoch: the one with the most frames, and the rest are said', () => {
  const plan = planMacSolve(frames(40, (i) => ({ epoch: i < 25 ? 1 : 3 })), SESSION)
  assert.equal(plan.frames.length, 25)
  assert.ok(plan.frames.every((f) => f.epoch === 1))
  assert.ok(plan.warnings.some((w) => w.startsWith('15 frames from another stretch of tracking')))
  // On a tie, the lower epoch (server/register/session_priors.ts).
  assert.ok(planMacSolve(frames(40, (i) => ({ epoch: i % 2 })), SESSION).frames.every((f) => f.epoch === 0))
})

test('frames without a pose are left out, and a session with none is refused', () => {
  refusal(frames(20, () => ({ posed: false })), /posed on the server instead/)
  // An older server says neither posed nor epoch: a frame reported at the origin, unturned, has no pose.
  const old = frames(20, (i) => ({
    posed: undefined, epoch: undefined,
    ...(i < 3 ? { pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } } : {}),
  }))
  const plan = planMacSolve(old, SESSION)
  assert.equal(plan.frames.length, 17)
  assert.ok(plan.warnings.some((w) => w.includes('without a camera position')))
  assert.ok(plan.warnings.some((w) => w.includes('does not say which stretch of tracking')))
})

test('a lens is needed: fx and fy, or a measured field of view', () => {
  refusal(frames(20, () => ({ intrinsics: { width: 960, height: 1280 } })), /no focal length or field of view/)
  refusal(frames(20, () => ({ intrinsics: { width: 960, height: 1280, fovYDeg: 60 } })), /placeholder field of view of 60/)
  const fov = planMacSolve(frames(20, (i) => ({ intrinsics: { fovYDeg: i < 4 ? 60 : 63.5 } })), SESSION)
  assert.equal(fov.frames.length, 16, 'the placeholders before the lens was measured are left out')
  assert.ok(fov.warnings.some((w) => w.startsWith('16 frames had no measured focal length')))
  refusal(frames(11), /Only 11 usable frames, and at least 12/)
  refusal({ frames: [] }, /no camera frames/)
  refusal({ error: 'x' }, /no camera frames/)
  refusal(null, /no camera frames/)
})

test('at most the solver\'s cap, spread evenly, with the first and last', () => {
  const plan = planMacSolve(frames(1500), SESSION)
  assert.equal(plan.frames.length, 600)
  assert.equal(plan.frames[0]!.index, 0)
  assert.equal(plan.frames.at(-1)!.index, 1499)
  assert.ok(plan.warnings.some((w) => w.includes('600 of 1,500 frames')))
  assert.ok(planMacSolve({ frames: Array.from({ length: 5000 }, (_, i) => frame(i)) }, SESSION).frames.every((f) => f.index < 2000))
})

test('a long pause cannot consume the Mac solve budget when distinct viewpoints are available', () => {
  const capture = frames(100, i => i < 75 ? { pose: frame(0).pose } : {})
  const plan = planMacSolve(capture, SESSION, { maxFrames: 12 })
  assert.equal(plan.frames.length, 12)
  assert.equal(plan.frames[0]!.index, 0)
  assert.equal(plan.frames.at(-1)!.index, 99)
  assert.equal(new Set(plan.frames.map(f => f.pose.position.x)).size, 12)
  refusal(frames(20, i => ({ pose: { position: { x: i, y: 0, z: 0 }, rotation: { x:0, y:0, z:0, w:1.8 } } })), /where the camera was/)
})

// ── The controller, with the desktop app's commands and the server stood in ──

interface Call { command: string, args: unknown, headers?: Record<string, string> }

interface FakeOptions {
  frameCount?: number
  frameBytes?: number
  missing?: number[]
  listStatus?: number
  summary?: Record<string, unknown>
  events?: unknown[]
  runError?: unknown
  onFrame?: (index: string) => void
}

function fake(options: FakeOptions = {}) {
  const calls: Call[] = []
  let channel: { onmessage: (m: unknown) => void } | null = null
  class Channel {
    onmessage: (m: unknown) => void = () => {}
    constructor() { channel = this }
  }
  const core: TauriCore = {
    Channel,
    async invoke(command, args, opts) {
      calls.push({ command, args, headers: opts?.headers })
      if (command === 'splat_solve_begin') return 'job-1'
      if (command === 'splat_solve_frame') options.onFrame?.(opts!.headers['x-frame-index']!)
      if (command === 'splat_solve_run') {
        for (const event of options.events ?? []) channel!.onmessage(event)
        if (options.runError) throw options.runError
        return options.summary ?? { gaussians: 1000, frames: 20, iterations: 500, seconds: 12.4 }
      }
      if (command === 'splat_solve_output') return new ArrayBuffer((args as { format?: string }).format === 'ply' ? 24 : 8)
      if (command === 'splat_solve_save') return true
      return null
    },
  }
  const fetched: string[] = []
  const serverFetch = async (path: string) => {
    fetched.push(path)
    if (path.startsWith('/worlds/')) {
      return new Response(JSON.stringify(frames(options.frameCount ?? 20)), { status: options.listStatus ?? 200 })
    }
    const index = Number(/kf-(\d{5})\.jpg$/.exec(path)![1])
    if (options.missing?.includes(index)) return new Response('', { status: 404 })
    return new Response(new Uint8Array(options.frameBytes ?? 100))
  }
  return { core, calls, fetched, serverFetch }
}

function run(f: ReturnType<typeof fake>, extra: Partial<Parameters<typeof runMacSolve>[0]> = {}) {
  const progress: MacSolveProgress[] = []
  const warnings: string[] = []
  const done = runMacSolve({
    core: f.core, sessionId: SESSION, framesPath: '/worlds/default/frames/scan-1', serverFetch: f.serverFetch,
    signal: new AbortController().signal, onProgress: (p) => progress.push(p), onWarning: (w) => warnings.push(w), ...extra,
  })
  return { done, progress, warnings }
}

test('the frames go to the app by index and bytes, then it solves and hands back the splat', async () => {
  const f = fake({
    events: [
      { event: 'progress', stage: 'training', label: 'Training', fraction: 0.5 },
      { event: 'warning', message: 'a warning from the solver' },
    ],
    missing: [3],
  })
  const { done, progress, warnings } = run(f)
  const result = await done
  assert.equal(result.job, 'job-1')
  assert.equal(result.gaussians, 1000)
  assert.equal(result.view.byteLength, 8)
  assert.equal(f.fetched[0], '/worlds/default/frames/scan-1?limit=2000')
  const begin = f.calls.find((c) => c.command === 'splat_solve_begin')!
  const sent = (begin.args as { frames: Array<Record<string, unknown>> }).frames
  assert.equal(sent.length, 20)
  assert.deepEqual(Object.keys(sent[0]!).sort(), ['epoch', 'index', 'intrinsics', 'pose'], 'no names and no URLs')
  const uploads = f.calls.filter((c) => c.command === 'splat_solve_frame')
  assert.equal(uploads.length, 19, 'the missing frame is left out')
  assert.ok(uploads.every((c) => c.headers!['x-solve-job'] === 'job-1' && /^\d+$/.test(c.headers!['x-frame-index']!)))
  assert.ok(uploads.every((c) => c.args instanceof Uint8Array && (c.args as Uint8Array).byteLength === 100))
  assert.deepEqual(f.calls.slice(-2).map((c) => c.command), ['splat_solve_run', 'splat_solve_output'])
  assert.ok(progress.some((p) => p.phase === 'frames' && p.done === 20))
  assert.ok(progress.some((p) => p.phase === 'solving' && p.fraction === 0.5))
  assert.deepEqual(warnings, ['1 frames are no longer on the server and are left out.', 'a warning from the solver'])
  assert.equal(await saveMacSplat(f.core, result.job, 'ply'), true)
})

test('a server that no longer has the frames, or sends a huge one, stops the solve and the app discards the job', async () => {
  const gone = fake({ missing: Array.from({ length: 15 }, (_, i) => i) })
  await assert.rejects(run(gone).done, /only 5 of these frames/)
  assert.ok(gone.calls.some((c) => c.command === 'splat_solve_discard'))
  assert.ok(!gone.calls.some((c) => c.command === 'splat_solve_run'))

  const huge = fake({ frameBytes: MAX_FRAME_BYTES + 1 })
  await assert.rejects(run(huge).done, /larger than the app accepts/)
  assert.ok(huge.calls.some((c) => c.command === 'splat_solve_discard'))

  const refused = fake({ listStatus: 401 })
  await assert.rejects(run(refused).done, /refused the list of frames/)
  assert.ok(!refused.calls.some((c) => c.command === 'splat_solve_begin'))

  const failed = fake({ runError: { code: 'solve-failed', message: 'the GPU gave up' } })
  await assert.rejects(run(failed).done, /the GPU gave up/)
  assert.ok(failed.calls.some((c) => c.command === 'splat_solve_discard'))
})

test('a cancel stops the downloads and tells the app', async () => {
  const controller = new AbortController()
  const f = fake({ frameCount: 60, onFrame: (index) => { if (index === '5') controller.abort() } })
  await assert.rejects(run(f, { signal: controller.signal }).done, MacSolveCancelled)
  assert.deepEqual(f.calls.filter((c) => c.command === 'splat_solve_cancel').map((c) => c.args), [{ job: 'job-1' }])
  assert.ok(f.calls.filter((c) => c.command === 'splat_solve_frame').length < 12)
  assert.ok(!f.calls.some((c) => c.command === 'splat_solve_run'))
  assert.ok(f.calls.some((c) => c.command === 'splat_solve_discard'))
})

test('an abort that comes as the solve finishes still discards its splat', async () => {
  const controller = new AbortController()
  const f = fake()
  const invoke = f.core.invoke
  f.core.invoke = async (command, args, options) => {
    const result = await invoke(command, args, options)
    if (command === 'splat_solve_run') controller.abort()
    return result
  }
  await assert.rejects(run(f, { signal: controller.signal }).done, MacSolveCancelled)
  assert.ok(f.calls.some((c) => c.command === 'splat_solve_discard'))
  assert.ok(!f.calls.some((c) => c.command === 'splat_solve_output'))
})

test('a response is read only up to the limit it is given', async () => {
  await assert.rejects(readCapped(new Response(new Uint8Array(11)), 10, 'A file'), /larger than the app accepts/)
  const lying = new Response(new Uint8Array(4), { headers: { 'content-length': '100' } })
  await assert.rejects(readCapped(lying, 10, 'A file'), /larger/)
  assert.equal((await readCapped(new Response(new Uint8Array([1, 2, 3])), 10, 'A file')).byteLength, 3)
})

test('only a Mac desktop app whose command answers shows the block', async () => {
  const answering = (answer: unknown): TauriCore => ({ Channel: class { onmessage = () => {} }, invoke: async () => answer })
  assert.equal(await macSolveAvailability(null, true), null)
  assert.equal(await macSolveAvailability(answering({ available: true }), false), null)
  assert.deepEqual(await macSolveAvailability(answering({ available: true }), true), { available: true })
  assert.deepEqual(await macSolveAvailability(answering({ available: false, reason: 'Needs macOS 15.' }), true),
    { available: false, reason: 'Needs macOS 15.' })
  const without: TauriCore = { Channel: class { onmessage = () => {} }, invoke: async () => { throw new Error('unknown command') } }
  assert.equal(await macSolveAvailability(without, true), null)
})

// ── What the block says ──

const scan = { scanId: 's1', sessionId: SESSION, name: 'Kitchen', framesPath: '/worlds/default/frames/s1' }
const result = { job: 'j', view: new ArrayBuffer(0), gaussians: 293793, background: 6000, frames: 60, iterations: 500, seconds: 75 }

test('the block is hidden, off or idle as the app and the scan allow', () => {
  assert.equal(macSplatView({ kind: 'idle' }, null, scan).hidden, true)
  const off = macSplatView({ kind: 'idle' }, { available: false, reason: 'Needs Apple silicon.' }, scan)
  assert.deepEqual([off.status, off.solveEnabled], ['Needs Apple silicon.', false])
  const idle = macSplatView({ kind: 'idle' }, { available: true }, scan)
  assert.deepEqual([idle.status, idle.solveEnabled, idle.result], [IDLE_TEXT, true, false])
  assert.match(macSplatView({ kind: 'idle' }, { available: true }, { ...scan, sessionId: null }).status, /no captured session/)
  assert.equal(macSplatView({ kind: 'idle' }, { available: true }, null).solveEnabled, false)
})

test('a running solve can be cancelled from any scan, and a finished one is offered to save', () => {
  const running = {
    kind: 'running' as const, scanId: 's1', name: 'Kitchen', warnings: ['w'], cancelling: false,
    progress: { phase: 'solving' as const, stage: 'training', label: 'Training', fraction: 0.5 },
  }
  const here = macSplatView(running, { available: true }, scan)
  assert.deepEqual([here.status, here.cancel, here.solveEnabled, here.solveHidden, here.warnings], ['Training…', true, false, true, ['w']])
  assert.equal(here.progress, 0.15 + 0.85 * 0.5)
  assert.match(macSplatView(running, { available: true }, { ...scan, scanId: 's2' }).status, /Solving Kitchen: 57%/)
  assert.equal(overallProgress({ phase: 'frames', done: 30, total: 60 }), 0.075)

  const done = { kind: 'done' as const, scanId: 's1', name: 'Kitchen', warnings: [], result, visible: true, saved: false }
  const view = macSplatView(done, { available: true }, scan)
  assert.equal(view.status, 'Solved on this Mac: 293,793 Gaussians from 60 frames in 1 min 15 s. Save it to keep it.')
  assert.deepEqual([view.result, view.solveLabel], [true, 'Solve again'])
  assert.match(macSplatView(done, { available: true }, { ...scan, scanId: 's2' }).status, /splat of Kitchen is not saved/)
  assert.equal(durationText(9.6), '10 s')
})

// ── Send to server (src/viewer/device-splat-send.ts) ──

test('the app\'s background count comes back with the splat, and its PLY is what is read to send', async () => {
  const f = fake({ summary: { gaussians: 1000, background: 120, frames: 20, iterations: 500, seconds: 12.4 } })
  const solved = await run(f).done
  assert.equal(solved.background, 120)
  assert.equal(solved.gaussians, 1000)
  assert.equal((await run(fake()).done).background, 0, 'an app that does not say has none')
  assert.equal((await macSplatPly(f.core, 'job-1')).byteLength, 24)
  assert.deepEqual(f.calls.at(-1), { command: 'splat_solve_output', args: { job: 'job-1', format: 'ply' }, headers: undefined })
})

test('the block says the splat stays on this Mac until it is sent, and offers to send it where the server has the scan', () => {
  assert.match(IDLE_TEXT, /stays on this Mac unless you send it there/)
  assert.doesNotMatch(IDLE_TEXT, /Nothing is uploaded/)
  const layer = { scanFile: 's1.glb' }
  const done = { kind: 'done' as const, scanId: 's1', name: 'Kitchen', warnings: [], result, visible: true, saved: false }
  const offered = macSplatView(done, { available: true }, { ...scan, layer })
  assert.deepEqual([offered.send, offered.sendEnabled], [true, true])
  assert.deepEqual([macSplatView(done, { available: true }, scan).send], [false], 'no server scan, nothing to send to')
  const sending = macSplatView({ ...done, sending: true, note: SENDING_SPLAT_TEXT }, { available: true }, { ...scan, layer })
  assert.deepEqual([sending.send, sending.sendEnabled], [true, false])
  assert.equal(sending.status, `Solved on this Mac: 293,793 Gaussians from 60 frames in 1 min 15 s. ${SENDING_SPLAT_TEXT}`)
  const sent = { ...done, sent: true, note: 'Sent: the scan\'s splat layer now holds 287,793 Gaussians.' }
  assert.match(macSplatView(sent, { available: true }, { ...scan, layer }).status, /Sent: the scan's splat layer now holds 287,793 Gaussians\.$/)
  // Sent is kept: another scan's view no longer warns that this splat is not saved.
  assert.doesNotMatch(macSplatView(sent, { available: true }, { ...scan, scanId: 's2' }).status, /not saved/)
})

test('sending takes the PLY from the app, solved from this scan\'s frames, with its background and session', async () => {
  const f = fake()
  const asked: Array<{ upload: SplatLayerUpload, size: number }> = []
  const host = {
    sendSplat: async (upload: SplatLayerUpload, ply: Blob) => {
      asked.push({ upload, size: ply.size })
      return { ok: true as const, replaced: false, gaussians: 1, text: 'Sent.' }
    },
  }
  const layer = { scanFile: 's1.glb' }
  assert.deepEqual(await sendMacSplat(f.core, host, { ...scan, layer }, result), { ok: true, replaced: false, gaussians: 1, text: 'Sent.' })
  assert.deepEqual(asked, [{
    upload: { scanFile: 's1.glb', trained: 'scan-session', background: 6000, sessionId: SESSION },
    size: 24,
  }])
  assert.deepEqual(await sendMacSplat(f.core, host, scan, result),
    { ok: false, text: 'This scan is not one the server has, so its splat cannot be sent there.' })
  const failing = { ...f.core, invoke: async () => { throw { message: 'That solve has not finished.' } } }
  assert.deepEqual(await sendMacSplat(failing, host, { ...scan, layer }, result),
    { ok: false, text: 'Could not send the splat: That solve has not finished.' })
})
