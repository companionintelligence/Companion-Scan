/**
 * A walk that can't start (A32) and the server's and its jobs' problems (A33) under their screens: the words, which
 * failure gets which page, which card Home shows, what a job's message says of it and what a page loaded again opens.
 * The screens are driven in tests/mock-footprint-problems.spec.ts. Ticket:
 * docs/factory/29-footprint-redesign/0016-cant-start-and-server-problems.md.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_problems.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cameraAllowed } from '../../../src/ar/camera-access.ts'
import { firstFrameVerdict, FIRST_POSE_TIMEOUT_MS, startFailureVerdict, startProblem } from '../../../src/ar/preflight.ts'
import { jobProblem } from '../../../src/project/job-problem.ts'
import { noteServerAnswered, serverAnswered, serverAnsweredAt, serverProblem, type ServerProblem, type ServerReading } from '../../../src/project/server-problem.ts'
import { openFirstHref, readOpenFirst } from '../../../src/shared/open-first.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { openCantStart, type CantStartOptions } from '../../../src/ui/fp/cant-start.ts'
import { NO_SERVER_COPY } from '../../../src/ui/fp/first-run.ts'
import {
  CANT_START_COPY, cantStartWords, jobProblemText, notAnsweringDetails, SERVER_PROBLEM_COPY, serverProblemText, triedLines,
} from '../../../src/ui/fp/problem-copy.ts'
import { asDocument, FakeDocument, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

// ── A32: the words ───────────────────────────────────────────────────────────

test('A32: the camera\'s line is the platform\'s, word for word', () => {
  for (const shell of ['android', 'ios', 'desktop', null] as const) {
    assert.equal(cantStartWords('camera', shell).title, 'Companion Scan can\'t use the camera')
    assert.equal(cantStartWords('camera', shell).icon, 'camera-off')
  }
  assert.equal(cantStartWords('camera', 'android').body, 'Turn it on in Settings > Apps > Companion Scan > Permissions, then come back.')
  assert.equal(cantStartWords('camera', 'ios').body, 'Turn it on in Settings > Companion Scan > Camera, then come back.')
  assert.equal(cantStartWords('camera', 'desktop', 'MacIntel').body, 'Turn it on in System Settings > Privacy & Security > Camera, then open Companion Scan again.')
  assert.equal(cantStartWords('camera', 'desktop', 'Win32').body, 'Turn it on in Settings > Privacy & security > Camera, then open Companion Scan again.')
  assert.doesNotMatch(cantStartWords('camera', null).body, /Settings > Apps/, 'a browser isn\'t sent to the app\'s page')
})

test('A32: motion, no live scanning and didn\'t start', () => {
  assert.deepEqual(cantStartWords('motion', 'ios'), {
    icon: 'move-3d', title: 'Motion access is off',
    body: 'The scan can\'t follow your phone without it. Turn it on in Settings for Companion Scan, then come back.',
  })
  assert.match(cantStartWords('motion', null).body, /^The scan can't follow your phone without it\. Turn it on in Settings > Safari/)
  for (const shell of [null, 'desktop'] as const) assert.doesNotMatch(cantStartWords('no-live', shell).title, /phone/i)
  assert.deepEqual(cantStartWords('no-live', 'android'), {
    icon: 'circle-alert', title: 'This phone can\'t scan as you walk',
    body: 'You can still get the room\'s shape from a tripod, a video or photos.',
  })
  assert.deepEqual(cantStartWords('didnt-start', null), {
    icon: 'circle-alert', title: 'Live scanning didn\'t start', body: 'On some phones it takes a second try.',
  })
})

test('A32: Details says what was tried, a line each', () => {
  assert.deepEqual(triedLines({ native: { engine: 'arcore', supported: false }, browser: true }), ['ARCore isn\'t supported on this phone.', 'The browser engine didn\'t start.'])
  assert.deepEqual(triedLines({ native: { engine: 'arkit', supported: true }, browser: false }), ['ARKit didn\'t start.'])
  assert.deepEqual(triedLines({ native: null, browser: true }), ['The browser engine didn\'t start.'])
  assert.deepEqual(triedLines({ native: null, browser: false }), [])
})

// ── A32: which failure gets which page ───────────────────────────────────────

test('A32: each way a start can fail has its page and the verdict and the page agree', () => {
  const named = (name: string, message = '') => Object.assign(new Error(message), { name })
  const pages: [Error, ReturnType<typeof startProblem>][] = [
    [named('NotAllowedError', 'Permission denied'), 'camera'],
    [named('NotSupportedError', 'The specified session configuration is not supported.'), 'no-live'],
    [named('NotReadableError', 'Could not start video source'), 'didnt-start'],
    [new Error('anything else'), 'didnt-start'],
  ]
  for (const [error, page] of pages) {
    assert.equal(startProblem(error), page, error.name)
    assert.equal(startFailureVerdict(error).problem, page, `${error.name}: the verdict carries the same one`)
  }
})

test('A32: a camera that opened and gave no picture didn\'t start and one that is still warming up has no page', () => {
  const late = firstFrameVerdict({ elapsedMs: FIRST_POSE_TIMEOUT_MS + 1, posesSeen: 0 } as never)
  assert.equal(late.problem, 'didnt-start')
  const early = firstFrameVerdict({ elapsedMs: 1, posesSeen: 0 } as never)
  assert.equal(early.problem, undefined)
})

// ── A32: the page ────────────────────────────────────────────────────────────

function drawCantStart(over: Partial<CantStartOptions>) {
  const doc = new FakeDocument()
  const history = new FakeHistory()
  const ran: string[] = []
  const note = (name: string) => () => { ran.push(name) }
  const page = openCantStart(asDocument(doc), {
    problem: 'camera', shell: 'android', tried: [], openSettings: note('settings'), tryAgain: note('again'), tripod: note('tripod'),
    video: note('video'), photos: note('photos'), otherWays: note('ways'), onClose: note('closed'), ...over,
  }, createBackStack(history, history))
  const acts = () => doc.body.querySelectorAll('.fp-cant-start-acts button').map((button) => button.textContent.trim())
  return { doc, history, ran, page, acts, press: (id: string) => (doc.getElementById(`cant-start-${id}`) as FakeElement).click() }
}

test('A32: the camera refused: Open Settings first in an app, Try again in a browser and a way round it', () => {
  const app = drawCantStart({})
  assert.deepEqual(app.acts(), [CANT_START_COPY.openSettings, CANT_START_COPY.uploadInstead])
  app.press('settings')
  app.press('other')
  assert.deepEqual(app.ran, ['settings', 'ways'])
  const browser = drawCantStart({ shell: null, openSettings: null })
  assert.deepEqual(browser.acts(), [CANT_START_COPY.tryAgain, CANT_START_COPY.uploadInstead])
  assert.equal(drawCantStart({ problem: 'motion', shell: 'ios' }).acts()[0], 'Open Settings')
})

test('A32: no live scanning offers the three ways that need none, with what was tried under Details', () => {
  const { doc, acts, press, ran } = drawCantStart({ problem: 'no-live', tried: ['ARCore isn\'t supported on this phone.', 'The browser engine didn\'t start.'] })
  assert.deepEqual(acts(), ['Use a tripod', 'Film a video', 'Choose photos', 'Details'])
  const details = doc.getElementById('cant-start-details')!
  const tried = doc.getElementById(details.getAttribute('aria-controls')!)!
  const hidden = () => (tried as unknown as { hidden: boolean }).hidden
  assert.equal(details.getAttribute('aria-expanded'), 'false')
  assert.ok(hidden())
  press('details')
  assert.equal(details.getAttribute('aria-expanded'), 'true')
  assert.equal(tried.textContent, 'ARCore isn\'t supported on this phone.The browser engine didn\'t start.')
  for (const id of ['tripod', 'video', 'photos']) press(id)
  assert.deepEqual(ran, ['tripod', 'video', 'photos'])
  assert.deepEqual(drawCantStart({ problem: 'no-live', tried: [] }).acts(), ['Use a tripod', 'Film a video', 'Choose photos'], 'nothing was tried: no Details')
})

test('A32: didn\'t start offers Try again first and Back closes the page once', () => {
  const { acts, history, ran, page } = drawCantStart({ problem: 'didnt-start' })
  assert.deepEqual(acts(), ['Try again', 'Use a tripod instead'])
  assert.equal(page.element.dataset['problem'], 'didnt-start')
  history.back()
  history.flush()
  assert.deepEqual(ran, ['closed'])
})

// ── Opening again ────────────────────────────────────────────────────────────

test('a page loaded again opens what was asked for, in the same place and only once', () => {
  const href = openFirstHref('https://scan.example/?place=home&open=tripod&name=Old#x', { open: 'walk', kind: 'object', name: 'Reading nook' })
  assert.equal(href, 'https://scan.example/?place=home&open=walk&kind=object&name=Reading+nook#x')
  assert.deepEqual(readOpenFirst(href), { request: { open: 'walk', kind: 'object', name: 'Reading nook' }, rest: 'https://scan.example/?place=home#x' })
  assert.equal(readOpenFirst('https://scan.example/?place=home#x'), null)
  assert.equal(readOpenFirst('https://scan.example/?open=settings'), null, 'nothing but the five it knows')
  // It is taken off the address before anything else on the page reads it, so a reload shows Home.
  assert.match(read('src/main.ts'), /history\.replaceState\(history\.state, '', read\.rest\)/)
})

test('Video and Photos in place of a walk that couldn\'t start send into the room it was asked for, also on a page loaded again', () => {
  const main = read('src/main.ts')
  assert.match(main, /video: round\('video', \(\) => homeWays\.upload\?\.\('video', walkRoomName\)\)/)
  assert.match(main, /photos: round\('photos', \(\) => homeWays\.upload\?\.\('photos', walkRoomName\)\)/)
  // The page loaded again (A32's round, when Home is gone) is asked for them with the room's name. It opens them on that room.
  const again = main.slice(main.indexOf('async function reopenAt('))
  assert.match(again.slice(0, again.indexOf('\n}\n')), /request\.open === 'video' \|\| request\.open === 'photos' \? room : \{\}/)
  assert.match(main, /homeWays\.upload\(openFirst\.open, openFirst\.name\)/)
  const href = openFirstHref('https://scan.example/?project=home', { open: 'video', name: 'Hall' })
  assert.deepEqual(readOpenFirst(href)?.request, { open: 'video', name: 'Hall' })
  // The upload page is given it. Home's own Video and Photos give none (runWay).
  assert.match(main, /homeWays\.upload = \(kind, room\) => openWay\(\(\) => openUpload\(kind, room\)\)/)
  assert.match(main, /kind,\n\s*\.\.\.\(room \? \{ room \} : \{\}\),/)
})

test('the camera is allowed only when the phone or the browser says so', async () => {
  const plugin = (camera: string) => ({ checkPermissions: async () => ({ camera }) }) as never
  const browser = (state: string) => ({ query: async () => ({ state }) }) as never
  assert.equal(await cameraAllowed(plugin('granted'), undefined), true)
  assert.equal(await cameraAllowed(plugin('prompt'), browser('granted')), false, 'an app asks its own plugin, not the web view')
  assert.equal(await cameraAllowed(null, browser('granted')), true)
  assert.equal(await cameraAllowed(null, browser('denied')), false)
  assert.equal(await cameraAllowed(null, undefined), false, 'a browser that can\'t say counts as no')
  assert.equal(await cameraAllowed(null, { query: () => Promise.reject(new TypeError('camera is not a permission here')) } as never), false)
})

test('the page that is leaving takes its layers off the history first and never waits for long', async () => {
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  const closed: string[] = []
  stack.push({ close: () => closed.push('camera') })
  stack.push({ close: () => closed.push('page') })
  let left = false
  const leaving = stack.clear().then(() => { left = true })
  assert.deepEqual(closed, ['page', 'camera'], 'both close at once, without asking')
  await Promise.resolve()
  assert.equal(left, false, 'the step back has not landed')
  history.flush()
  await leaving
  assert.equal(history.depth, 0)
  await stack.clear()
  assert.equal(history.pendingTraversals, 0, 'with nothing open there is nothing to wait for')
  // A history that never answers holds the page for half a second at most.
  stack.push({ close: () => {} })
  const started = Date.now()
  await stack.clear()
  assert.ok(Date.now() - started >= 400)
})

// ── A33: Home's card ─────────────────────────────────────────────────────────

const CLEAR: ServerReading = { noServer: false, failure: null, online: true, check: null, addressCanChange: true, lastAnswerAt: null, waiting: 0 }
const problem = (over: Partial<ServerReading>): ServerProblem | null => serverProblem({ ...CLEAR, ...over })

test('A33: one card at a time, the first that is true', () => {
  const down = { status: null }
  assert.equal(problem({}), null)
  assert.deepEqual(problem({ noServer: true, waiting: 3, online: false }), { kind: 'no-server' })
  assert.deepEqual(problem({ failure: { status: 401 }, check: 'no-answer', waiting: 3 }), { kind: 'sign-in' }, 'a 401 is never Not answering')
  assert.deepEqual(problem({ failure: down, check: 'no-answer', lastAnswerAt: 5, waiting: 3 }), { kind: 'not-answering', status: null, lastAnswerAt: 5 })
  assert.deepEqual(problem({ failure: down, check: 'not-scan' }), { kind: 'wrong-server' })
  assert.deepEqual(problem({ failure: down, check: 'not-scan', addressCanChange: false }), { kind: 'not-answering', status: null, lastAnswerAt: null }, 'a browser has no address to check')
  assert.deepEqual(problem({ failure: down, check: 'redirected', lastAnswerAt: 5, waiting: 3 }), { kind: 'sign-in', redirected: true }, 'a Hub\'s login is in front of it, and it won\'t answer again by itself')
  assert.deepEqual(problem({ failure: down, check: 'redirected', addressCanChange: false }), { kind: 'sign-in', redirected: true }, 'a browser asks with that login\'s cookie, so its session there has ended')
  assert.deepEqual(problem({ failure: { status: 503 }, check: 'ok' }), { kind: 'not-answering', status: 503, lastAnswerAt: null }, 'up and it can\'t list the places')
  assert.deepEqual(problem({ failure: down, online: false, check: null, waiting: 3 }), { kind: 'offline' })
  assert.deepEqual(problem({ online: false }), { kind: 'offline' }, 'the places were read before the phone went offline')
  assert.deepEqual(problem({ waiting: 3 }), { kind: 'waiting', scans: 3 })
  assert.equal(problem({ failure: down }), null, 'nothing is said until the server\'s health has been asked')
})

test('A33: a site that answers 404 and never had a server has none. A server that is away is only away', () => {
  const site: Partial<ServerReading> = { failure: { status: 404 }, check: 'not-scan', addressCanChange: false }
  assert.deepEqual(problem(site), { kind: 'site-without-server' })
  assert.deepEqual(problem({ ...site, failure: { status: 405 } }), { kind: 'site-without-server' })
  assert.deepEqual(problem({ ...site, failure: { status: 405 }, lastAnswerAt: 5 }), { kind: 'not-answering', status: 405, lastAnswerAt: 5 })
  assert.deepEqual(problem({ ...site, waiting: 2 }), { kind: 'site-without-server' }, 'nothing sends from here')
  // A Hub's proxy answers 404 for the app while it restarts. Its page is still open, or kept by the service worker.
  assert.deepEqual(problem({ ...site, lastAnswerAt: 5 }), { kind: 'not-answering', status: 404, lastAnswerAt: 5 })
  assert.deepEqual(problem({ ...site, check: 'ok' }), { kind: 'not-answering', status: 404, lastAnswerAt: null }, 'its /health is a Scan server\'s')
  assert.deepEqual(problem({ ...site, failure: { status: 502 } }), { kind: 'not-answering', status: 502, lastAnswerAt: null }, 'a proxy that can\'t reach it')
  assert.deepEqual(problem({ ...site, addressCanChange: true }), { kind: 'wrong-server' }, 'a phone app has an address to check')
  assert.deepEqual(problem({ ...site, online: false }), { kind: 'offline' })
})

test('A33: a 404 for the places is not the server\'s own answer. Every other one is', () => {
  assert.equal(serverAnswered(null), true)
  assert.equal(serverAnswered({ status: 401 }), true)
  assert.equal(serverAnswered({ status: 503 }), true)
  assert.equal(serverAnswered({ status: 404 }), false)
  assert.equal(serverAnswered({ status: 405 }), false)
  assert.equal(serverAnswered({ status: null }), false)
})

test('A33: the cards\' words are the design\'s', () => {
  const say = (each: Exclude<ServerProblem, { kind: 'no-server' }>) => serverProblemText(each, 'beta-red')
  assert.equal(say({ kind: 'not-answering', status: null, lastAnswerAt: null }), 'beta-red isn\'t answering. Scans save on this phone and send when it\'s back.')
  assert.equal(say({ kind: 'offline' }), 'You\'re offline. Scans save on this phone and send when you\'re back online.')
  // A scan that could not be sent later is not promised to be.
  assert.equal(serverProblemText({ kind: 'not-answering', status: null, lastAnswerAt: null }, 'beta-red', 'phone', false), 'beta-red isn\'t answering. Scans made now stay on this phone.')
  assert.equal(serverProblemText({ kind: 'offline' }, 'beta-red', 'headset', false), 'You\'re offline. Scans made now stay on this headset.')
  assert.equal(say({ kind: 'sign-in' }), 'beta-red asks you to sign in again.')
  assert.equal(say({ kind: 'wrong-server' }), 'Something answered at beta-red\'s address, but it isn\'t a Companion Scan server. Check the address in Settings.')
  assert.equal(say({ kind: 'site-without-server' }), 'No server here. Scans stay on this phone and nothing gets named.')
  assert.equal(SERVER_PROBLEM_COPY.setUpServer, NO_SERVER_COPY.setUp, 'the same button as on No server yet?')
  assert.equal(say({ kind: 'waiting', scans: 3 }), '3 scans are waiting to send. They go when beta-red answers.')
  assert.equal(say({ kind: 'waiting', scans: 1 }), '1 scan is waiting to send. It goes when beta-red answers.')
  assert.deepEqual(
    [SERVER_PROBLEM_COPY.tryAgain, SERVER_PROBLEM_COPY.details, SERVER_PROBLEM_COPY.signIn, SERVER_PROBLEM_COPY.openSettings, SERVER_PROBLEM_COPY.sendNow],
    ['Try again', 'Details', 'Sign in', 'Open Settings', 'Send now'],
  )
})

test('A33: Not answering\'s Details says when the server last answered and what was asked', () => {
  const now = new Date(2026, 11, 14, 21, 40).getTime()
  const address = 'https://beta-red.example:18443'
  assert.equal(notAnsweringDetails({ status: null, lastAnswerAt: new Date(2026, 11, 14, 21, 14).getTime() }, address, now), `Last answer at 21:14. Tried ${address}/health.`)
  assert.equal(notAnsweringDetails({ status: null, lastAnswerAt: new Date(2026, 11, 13, 9, 5).getTime() }, address, now), `Last answer 13 Dec at 09:05. Tried ${address}/health.`)
  assert.equal(notAnsweringDetails({ status: null, lastAnswerAt: null }, address, now), `Tried ${address}/health.`)
  assert.equal(notAnsweringDetails({ status: 503, lastAnswerAt: null }, address, now), `It answered 503 to ${address}/projects.`)
})

test('A33: the last answer is kept for that server alone and blocked storage only leaves it out', () => {
  const kept = new Map<string, string>()
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } }
  noteServerAnswered('https://a.example', 7, storage)
  assert.equal(serverAnsweredAt('https://a.example', storage), 7)
  assert.equal(serverAnsweredAt('https://b.example', storage), null)
  kept.set([...kept.keys()][0]!, 'not json')
  assert.equal(serverAnsweredAt('https://a.example', storage), null)
  const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
  assert.doesNotThrow(() => noteServerAnswered('https://a.example', 7, blocked))
  assert.equal(serverAnsweredAt('https://a.example', blocked), null)
})

// ── A33c: a job that didn't build ────────────────────────────────────────────

test('A33c: the reason is read from the message the server writes, which its own source still has', () => {
  // Each message as it reaches the page and the words its source writes it with, so a change there fails here.
  const written: [string, string, string, 'few-photos' | 'unclear-views' | 'no-baseline' | 'stopped'][] = [
    ['server/main.ts', 'requires RGB keyframe observations', 'splat-train requires RGB keyframe observations, and the server has none for this scan.', 'few-photos'],
    ['server/splat/splat_train_dataset.ts', 'no keyframes found in session', 'no keyframes found in session (keyframes.jsonl empty or missing)', 'few-photos'],
    ['server/splat/splat_train_dataset.ts', 'no usable keyframes', 'no usable keyframes (all images missing/unreadable)', 'few-photos'],
    ['mobile/ios/SplatKit/Sources/SplatSolve/Core/SessionFolder.swift', 'Only \\(usable) usable frames', 'scan-splat-solve exited 1: Only 8 usable frames, and at least 12 are needed. Capture more of the scene.', 'few-photos'],
    ['mobile/ios/SplatKit/Sources/SplatSolve/Core/CaptureSummary.swift', 'Capture at least \\(Self.minimumFrames) frames', 'scan-splat-solve exited 1: Capture at least 12 frames. Move slowly around the subject.', 'few-photos'],
    ['mobile/ios/SplatKit/Sources/SplatSolve/Core/CaptureSummary.swift', 'Aim for \\(Self.minimumViews) clear views.', 'Aim for 10 clear views. Slow down and steady the phone at each angle.', 'unclear-views'],
    ['mobile/ios/SplatKit/Sources/SplatSolve/Core/CaptureSummary.swift', 'Aim for \\(Self.minimumViews) different positions.', 'Aim for 10 different positions. If clear, step sideways and keep the subject centered.', 'no-baseline'],
    ['server/main.ts', 'could not record how this job ended', 'The server could not record how this job ended, so it is shown as failed. Queue it again.', 'stopped'],
    ['server/main.ts', 'ran past its time limit', 'Stopped after it ran past its time limit.', 'stopped'],
    // The job deadline, as the photo-real finish and LingBot-Map record it once it stopped their tool.
    ['server/world/world_job_pump.ts', 'exceeded its ${describeBudget(deadlineMs)} deadline', 'splat-transform (sog) aborted by its job (WorldJob job-1798047388820-7b4eab49 exceeded its 30 s deadline) and was stopped', 'stopped'],
    ['server/run_with_deadline.ts', 'aborted by its job (${text})', 'worker aborted by its job (WorldJob job-1 exceeded its 1 min deadline) and was stopped', 'stopped'],
    ['server/world/world_job_pump.ts', 'The server stopped ${MAX_INTERRUPTED_RUNS} times while this job was running', 'The server stopped 3 times while this job was running, so it was not run again.', 'stopped'],
  ]
  for (const [file, source, message, reason] of written) {
    assert.ok(read(file).includes(source), `${file} still writes "${source}"`)
    assert.deepEqual(jobProblem(message), { reason, message })
  }
  assert.equal(jobProblem('Only 5 frames were captured. Capture again.').reason, 'few-photos', 'older SplatKit')
  assert.match(jobProblemText('photoReal', 'unclear-views', 'hub'), /even light/)
  assert.match(jobProblemText('photoReal', 'no-baseline', 'hub'), /Walk around/)
  assert.deepEqual(jobProblem('CUDA out of memory'), { reason: 'failed', message: 'CUDA out of memory' })
  assert.deepEqual(jobProblem(null), { reason: 'failed', message: null })
  assert.deepEqual(jobProblem('  '), { reason: 'failed', message: null }, 'no message: no Details')
})

test('A33c: the row says what beta-red couldn\'t build and why, never the tool\'s message', () => {
  assert.equal(jobProblemText('model', 'few-photos', 'beta-red'), 'beta-red couldn\'t build the 3D model. The walk sent too few photos for 3D. Scan the room again with Photos for 3D on.')
  // A video, photos or a tripod had no walk and no Photos for 3D to turn on.
  assert.equal(jobProblemText('model', 'few-photos', 'beta-red', true), 'beta-red couldn\'t build the 3D model. Too few photos were usable for 3D. Scan the room again.')
  assert.equal(jobProblemText('photoReal', 'unclear-views', 'beta-red', true), jobProblemText('photoReal', 'unclear-views', 'beta-red'))
  assert.equal(jobProblemText('model', 'stopped', 'beta-red'), 'beta-red stopped while building the 3D model.')
  assert.equal(jobProblemText('model', 'failed', 'beta-red'), 'beta-red couldn\'t build the 3D model.')
  assert.equal(jobProblemText('photoReal', 'stopped', 'beta-red'), 'beta-red stopped while building the photo-real 3D.')
  assert.equal(jobProblemText('floorPlan', 'failed', 'beta-red'), 'beta-red couldn\'t draw the floor plan.')
  assert.equal(jobProblemText('deeper', 'failed', 'beta-red'), 'beta-red couldn\'t finish the deeper analysis.')
})

// ── Wiring ───────────────────────────────────────────────────────────────────

test('the apps open their own page in the phone\'s settings and main.ts offers it only where the plugin has it', () => {
  const android = read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java')
  assert.match(android, /@PluginMethod\s+public void openSettings\(PluginCall call\)/)
  assert.match(android, /Settings\.ACTION_APPLICATION_DETAILS_SETTINGS/)
  const ios = read('mobile/ios/App/App/ScanARPlugin.swift')
  assert.match(ios, /CAPPluginMethod\(name: "openSettings", returnType: CAPPluginReturnPromise\)/)
  assert.match(ios, /UIApplication\.openSettingsURLString/)
  assert.match(read('src/main.ts'), /typeof plugin\?\.openSettings === 'function'/)
})

test('a walk that could not follow the phone does not open the camera', () => {
  const main = read('src/main.ts')
  const start = main.indexOf('const beginArSession = async (tapped = true) => {')
  const body = main.slice(start, main.indexOf('const startArPressed = new Promise', start))
  const refused = body.indexOf("if (motion !== 'allowed')")
  assert.ok(refused > 0 && refused < body.indexOf('resolveStartAr()'), 'the check comes before the camera opens')
  assert.match(body.slice(refused, refused + 220), /startPressed = false[\s\S]*showCantStart\('motion'\)[\s\S]*return/)
})

test('PICO server messages say where the headset keeps scans', () => {
  for (const problem of [
    { kind: 'site-without-server' },
    { kind: 'offline' },
    { kind: 'not-answering', status: null, lastAnswerAt: null },
  ] as const) {
    const line = serverProblemText(problem, 'studio', 'headset')
    assert.match(line, /this headset/)
    assert.doesNotMatch(line, /phone/)
  }
})
