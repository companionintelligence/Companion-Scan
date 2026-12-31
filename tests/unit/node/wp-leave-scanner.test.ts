/**
 * Leaving the scanner page without End scan: the AR session has to end with the page, however the page goes, and the page has
 * to let go of the plugin's events in an order the plugin cannot trip over.
 *
 *   - The pagehide teardown (src/capture/scan-teardown.ts) runs every step, each in its own try, and src/main.ts makes the AR
 *     provider's stop() its last step, as End scan stops it last. A page shown again from the back/forward cache reloads.
 *   - On the native provider that stop reaches the plugin before stop() returns, which is all a page that is going away is
 *     sure to run (the order inside the provider is tests/unit/node/native_ar_provider.test.ts's).
 *   - The iOS plugin (ScanARPlugin.swift) ends its session itself when Capacitor resets the bridge for a new page or a dead
 *     web content process, through the same teardown as stop(), sends no event of a session that is ending, and lets no
 *     late callback of an ended session act on the next one. What Capacitor does, which that rests on, is read from
 *     mobile/node_modules where it is installed, and skipped where not.
 *   - ARKit can end the session itself too. A failure ends it through the same teardown and tells the page why; a saved map
 *     ARKit refuses starts the session again without it; an unnamed session ARKit starts again in a new frame says so with
 *     a `reset` event. The geo view opens only over nothing, and its call is always answered.
 *   - The Android plugin (ScanARPlugin.java) ends its session when Capacitor's Android bridge resets for a new page.
 *
 * Nothing here runs on a device: the Swift and the Java are read, not compiled, and the plugin is the fake one
 * (support/fake-scan-ar.ts). The checks are on a phone, in docs/testing/DEVICE_TESTING.md. Checklist D row 14: leave a scan
 * by the viewer link mid-walk, then open the geo view and the on-phone splat, and watch the camera indicator go off. Rows 16
 * to 18: a failed session, a refused map, the geo view over a sheet. Checklist E row 15: the same leaving on Android.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-leave-scanner.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { armScanTeardown, runTeardown, type PageLifecycleTarget, type TeardownStep } from '../../../src/capture/scan-teardown.ts'
import { NativeARProvider, worldMapNameFor } from '../../../src/ar/native.ts'
import { WAYS } from '../../../src/ui/fp/home-copy.ts'
import { fakeCanvas, fakePlugin, providerOptions } from './support/fake-scan-ar.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
/** Source without its `//` comments, so a comment that names a call is not taken for the call. */
const code = (source: string) => source.replace(/\/\/[^\n]*/g, '')

// The provider logs its tracking status when it changes; not output of these tests.
console.log = () => undefined

/** A stand-in window that keeps its pagehide and pageshow listeners, so a test can fire them. */
function fakeWindow(): PageLifecycleTarget & { hide(): void; show(persisted: boolean): void } {
  const hides: Array<() => void> = []
  const shows: Array<(event: { persisted: boolean }) => void> = []
  return {
    addEventListener(type: string, listener: (event: { persisted: boolean }) => void) {
      if (type === 'pagehide') hides.push(listener as () => void)
      else if (type === 'pageshow') shows.push(listener)
    },
    hide: () => hides.forEach((listener) => listener()),
    show: (persisted: boolean) => shows.forEach((listener) => listener({ persisted })),
  } as PageLifecycleTarget & { hide(): void; show(persisted: boolean): void }
}

// ─── The teardown ──────────────────────────────────────────────────────────

test('the teardown runs every step in order, and a step that throws is logged and does not skip the next', () => {
  const ran: string[] = []
  const logged: Array<[string, unknown]> = []
  const failure = new Error('rtc already closed')
  const steps: TeardownStep[] = [
    ['rtc', () => { ran.push('rtc'); throw failure }],
    ['keyframes', () => { ran.push('keyframes') }],
    ['AR', () => { ran.push('AR') }],
  ]
  runTeardown(steps, (message, error) => logged.push([message, error]))
  assert.deepEqual(ran, ['rtc', 'keyframes', 'AR'])
  assert.deepEqual(logged, [['[teardown] rtc', failure]])
})

test('pagehide runs the teardown; pageshow runs `restored` only for a page brought back from the back/forward cache', () => {
  const win = fakeWindow()
  const ran: string[] = []
  let restored = 0
  armScanTeardown(win, [['AR', () => { ran.push('AR') }]], () => { restored += 1 })
  assert.deepEqual(ran, [], 'nothing runs until the page goes')
  win.show(false)
  assert.equal(restored, 0, 'a first load is not a page coming back')
  win.hide()
  assert.deepEqual(ran, ['AR'])
  win.show(true)
  assert.equal(restored, 1)
})

test('a pagehide with a native scan running asks the plugin to stop before the handler returns, after a step that threw', async () => {
  const plugin = fakePlugin()
  const provider = new NativeARProvider(providerOptions(plugin))
  await provider.start(fakeCanvas())
  const win = fakeWindow()
  const warn = console.warn
  console.warn = () => undefined
  try {
    armScanTeardown(win, [
      ['keyframes', () => { throw new Error('the stream is gone') }],
      ['AR', () => provider.stop()],
    ], () => undefined)
    win.hide()
  } finally {
    console.warn = warn
  }
  assert.equal(plugin.stopped, 1, 'asked within the pagehide handler: a page going away may run nothing after it')
})

// ─── src/main.ts ───────────────────────────────────────────────────────────

test('the scanner arms the teardown once, stops the AR provider last, and reloads a page brought back from the cache', () => {
  const main = read('src/main.ts')
  assert.equal([...main.matchAll(/armScanTeardown\(/g)].length, 1)
  const from = main.indexOf('armScanTeardown(window, [')
  assert.notEqual(from, -1, 'armed on the window')
  const call = main.slice(from, main.indexOf('\n  })\n', from))
  const steps = [...call.matchAll(/^ {4}\['(\w+)', /gm)].map((match) => match[1])
  assert.deepEqual(steps, ['location', 'rtc', 'autoCapture', 'keyframes', 'AR'], 'the AR session is the last step, as End scan stops it last')
  assert.match(call, /\['AR', \(\) => provider\.stop\(\)\]/)
  assert.match(call, /\], \(\) => \{[\s\S]*endingScan = true\n\s*window\.location\.reload\(\)/, 'the leave guard is told the scan has ended before the reload')
  // Finish keeps its own stop, before its reload: closeWalk stops AR after the stream, and goHome waits for it (wave 29, 0009).
  const close = main.slice(main.indexOf('function closeWalk('), main.indexOf('async function goHome('))
  assert.match(close, /kfStreamer\.stop\([\s\S]*try \{ provider\.stop\(\) \} catch/)
  // The point sampler stops with AR. Nothing else stops it. Under Saved on this phone the page stays.
  assert.match(close, /\n\s*scanner\.stop\(\)\n\s*try \{ provider\.stop\(\) \} catch/)
  assert.match(main.slice(main.indexOf('async function goHome('), main.indexOf('async function leaveSending(')), /await closeWalk\(end\)[\s\S]*reopenHome\(\)/)
  // Home is a fresh page. A helper's goes to this phone's own Home, not back to the question (0015).
  const home = main.slice(main.indexOf('function reopenHome('), main.indexOf('\n}\n', main.indexOf('function reopenHome(')))
  assert.match(home, /if \(helperProjectId === null\) leavePage\(\(\) => window\.location\.reload\(\)\)\n\s*else leaveHelper\(\)/)
  // With no place kept, "no place" is kept before it goes, so that Home doesn't open the one it helped with (0004).
  const leave = main.slice(main.indexOf('function leaveHelper('), main.indexOf('\n}\n', main.indexOf('function leaveHelper(')))
  assert.match(leave, /if \(storedPlaceSelection\(\) === null\) rememberPlaceSelection\(null\)\n\s*window\.location\.replace\('\/'\)/)
})

test('when AR stops under a scan, the scanner says why, and its answer ends the scan as Stop does, asked once', () => {
  const main = read('src/main.ts')
  const from = main.indexOf('const onSessionFailed = (failure')
  assert.notEqual(from, -1, 'the scanner has one answer to it')
  const handler = code(main.slice(from, main.indexOf('\n  }\n', from)))
  // ARKit's session (NativeARProvider.onSessionFailed), and a camera 8th Wall could not open again after the phone was locked
  // (EighthWallProvider.onCameraLost; frame_epoch_eighthwall.test.ts), on the engine that runs once AR has started.
  const start = main.indexOf('    await provider.start(canvas)\n')
  const onNative = main.indexOf('  if (provider instanceof NativeARProvider) provider.onSessionFailed(onSessionFailed)\n')
  const onEighthWall = main.indexOf("  activeXR8(provider)?.onCameraLost(() => onSessionFailed({ message: 'the camera did not start again.', beforeFirstPose: false }))\n")
  assert.ok(from < onNative && onNative < start && start < onEighthWall, 'the scanner listens for both')
  // Before the first pose the verdict has said why (applyPreflightVerdict). After it, AR has stopped whatever else is going on.
  assert.match(handler, /\{\n\s*if \(failure\.beforeFirstPose\) return\n\s*arStopped = true\n\s*locationWatch\.end\(\)\n\s*autoCapture\.paused = true\n/)
  assert.match(handler, /title: 'AR stopped',\s*lines: \[`The phone stopped tracking the room: \$\{failure\.message\}`/, 'the person is told why')
  assert.match(handler, /\}\)\.then\(\(end\) => \{\s*if \(end\) void stopScan\(\)\s*\}\)/, '"Save and end" ends the scan as Stop does')
  // A scan already ending keeps its sheet and opens no other. With the Finish sheet up, the status says AR stopped, and no
  // sheet opens over Finish: stopScan() returns at once while it is up, so that sheet's "Save and end" would end nothing,
  // and Finish's own Save room ends the scan already.
  const at = (step: string) => {
    const index = handler.indexOf(step)
    assert.ok(index > 0, `the handler has ${step}`)
    return index
  }
  const steps = ['arStopped = true', 'if (endingScan) return', "overlay.setStatus(AR_STOPPED_TEXT, 'sticky')", 'if (finishSheet?.open) return', 'void askSheet({']
  const order = steps.map(at)
  assert.deepEqual([...order].sort((a, b) => a - b), order, `in that order: ${steps.join(', ')}`)
  assert.equal([...handler.matchAll(/\breturn\b/g)].length, 3, 'and returns at those three checks only')
  // Finish opens its sheet after AR stopped too: the room is named and saved there. "Stop scanning?" is gone (0009).
  assert.doesNotMatch(main, /Stop scanning\?/)
  // A failure stops tracking. Room capture and Finish & exit both release the session before review.
  const setters = [...main.matchAll(/\barStopped = true\b/g)].map((match) => match.index)
  const roomCapture = main.indexOf('async function captureRoomForScan(): Promise<void> {')
  assert.notEqual(roomCapture, -1, 'the scanner has the room capture')
  const roomCaptureEnd = main.indexOf('\n  }\n', roomCapture)
  assert.equal(setters.length, 3, 'only failure, room capture and explicit XR exit stop tracking')
  assert.equal(setters.filter((index) => index > roomCapture && index < roomCaptureEnd).length, 1, "one of them is the room capture's")
  const stopButton = main.indexOf("endScanBtn.addEventListener('click', () => {")
  assert.notEqual(stopButton, -1)
  const onStop = code(main.slice(stopButton, main.indexOf('\n  })', stopButton)))
  assert.match(onStop, /if \(pressedByXrPanel\(endScanBtn\)\) leaveXr\(\)\s*void stopScan\(\)\s*$/,
    'only the XR panel marks tracking ended, then every Stop opens the same review as the failure sheet')
  const leaveXr = code(main.slice(main.indexOf('function leaveXr('), stopButton))
  assert.match(leaveXr, /xrEnded = true\s[\s\S]*arStopped = true\s*locationWatch\.end\(\)\s*autoCapture\.paused = true\s*disableCaptureControls\([^\n]+\)\s*\}\s*$/)
  // Home, Back or the device ends a WebXR session: the same mark, then the review, unless the scan is already being saved.
  const lost = main.indexOf('activeWebXR(provider)?.onSessionLost((handheld) => {')
  assert.ok(lost > main.indexOf('    await provider.start(canvas)\n'), 'on the runtime that did start')
  assert.match(code(main.slice(lost, main.indexOf('\n  })', lost))),
    /=> \{\s*leaveXr\(handheld\)\s*if \(endingScan\) return\s*finishSheet\?\.close\(\)\s*void stopScan\(\)\s*$/)
  // Keep scanning after AR stopped under Finish goes back paused, and Keep the scan open after AR stopped while the scan was
  // saving says so then, since the handler said nothing.
  const stopScan = code(main.slice(main.indexOf('async function stopScan(): Promise<void> {'), stopButton))
  assert.match(stopScan, /closed: \(draft\) => \{\n\s*if \(finishSheet === sheet\) finishSheet = null\n\s*if \(!endingScan && draft\) finishDraft = \{ name: draft\.name, place \}\n\s*if \(!endingScan && !arStopped\) locationWatch\.review\(false\)\n\s*if \(!endingScan\) autoCapture\.paused = arStopped\n/)
  const reopen = code(main.slice(main.indexOf('function reopenWalk(): void {'), main.indexOf('\n  }\n', main.indexOf('function reopenWalk(): void {'))))
  for (const part of [stopScan, reopen]) assert.doesNotMatch(part, /autoCapture\.paused = false/, 'nothing in the ending unpauses auto-capture under a stopped AR')
  assert.match(reopen, /autoCapture\.paused = arStopped\n\s*if \(arStopped\) overlay\.setStatus\(AR_STOPPED_TEXT, 'sticky'\)/)
  assert.match(main, /\n {2}const AR_STOPPED_TEXT = 'AR stopped\. Tap Stop to save the scan\.'\n/)
})

// ─── The iOS plugin ────────────────────────────────────────────────────────

const swift = read('mobile/ios/App/App/ScanARPlugin.swift')
const splat = read('mobile/ios/App/App/ScanARPlugin+SplatSolve.swift')

/** One method's body, to the closing brace the source indents by four spaces. */
function body(source: string, declaration: string): string {
  const from = source.indexOf(declaration)
  assert.notEqual(from, -1, `the plugin declares ${declaration}`)
  return source.slice(from, source.indexOf('\n    }\n', from))
}

test('the plugin ends its session when the bridge lets the page go, through the teardown stop() uses', () => {
  // The exact signature of CAPPlugin's method (CAPPlugin.h), so it overrides it; public, as the class is.
  const hook = body(swift, 'public override func removeAllListeners(_ call: CAPPluginCall) {')
  const order = ['super.removeAllListeners(call)', 'self.pageGeneration += 1', 'self.endSession {}']
  const at = order.map((step) => hook.indexOf(step))
  assert.ok(at.every((index) => index > 0), `the hook does ${order.join(', ')}`)
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in that order: Capacitor drops the listeners first')
  assert.match(hook, /if Thread\.isMainThread \{\s*endForGonePage\(\)\s*\} else \{\s*DispatchQueue\.main\.async\(execute: endForGonePage\)/, 'on the main queue')

  const stop = body(swift, '@objc func stop(_ call: CAPPluginCall) {')
  assert.match(stop, /self\.endSession \{\s*call\.resolve\(\)/, 'stop() answers once the session is ended')
  assert.doesNotMatch(stop, /tearDown\(\)|saveCurrentWorldMap/, 'and has no teardown of its own')

  const end = body(swift, 'private func endSession(then completion: @escaping () -> Void) {')
  assert.match(end, /\{\n\s*suspendLocation\(\)\n\s*sendsSessionEvents = false\n/, 'location and then events stop first, before the map is saved')
  assert.match(end, /guard !isEndingSession else \{ return \}/, 'a second end joins the first')
  assert.match(end, /saveCurrentWorldMap\(named: name\)/, "a named Place's map is saved before the session is paused")
  assert.match(body(swift, 'private func finishEndingSession() {'), /tearDown\(\)\n\s*isEndingSession = false/)

  // What isScanRunning reads, and what the camera indicator follows.
  assert.match(swift, /var isScanRunning: Bool \{ arView != nil \}/)
  const tearDown = body(swift, 'private func tearDown() {')
  for (const step of ['unlockCamera()', 'stopAutosave()', 'view.session.pause()', 'view.removeFromSuperview()', 'arView = nil']) {
    assert.ok(tearDown.includes(step), `tearDown() does ${step}`)
  }
})

test('a start, a geo view or a splat solve asked for while a session is being ended waits for it, for the page that asked', () => {
  const wait = body(swift, 'func afterSessionEnds(_ call: CAPPluginCall, _ work: @escaping () -> Void) {')
  // A start still reading its saved map is waited for too: the session it is about to run is in the way as much.
  assert.match(wait, /guard isEndingSession \|\| isStartingSession else \{\s*work\(\)/)
  assert.match(wait, /self\.pageGeneration == generation else \{\s*call\.reject\(/, 'a page that went meanwhile is refused')
  const start = body(swift, '@objc func start(_ call: CAPPluginCall) {')
  assert.match(start, /self\.afterSessionEnds\(call\) \{\s*self\.beginStart\(call, request\)/, 'start() waits before it looks for a running session')
  assert.ok(body(swift, 'private func beginStart(_ call: CAPPluginCall, _ request: StartRequest) {').includes('if arView != nil {'), 'and beginStart() looks')
  assert.match(body(swift, 'private func runSession('), /self\.arView = view\n\s*self\.sendsSessionEvents = true/)
  const geo = body(swift, '@objc func openGeoView(_ call: CAPPluginCall) {')
  assert.ok(geo.indexOf('self.afterSessionEnds(call) {') < geo.indexOf('guard self.arView == nil else'))
  const solve = body(splat, '@objc func openSplatSolve(_ call: CAPPluginCall) {')
  assert.ok(solve.indexOf('self.afterSessionEnds(call) {') < solve.indexOf('guard !self.isScanRunning else'))
})

test('no event of the scan session is sent once the session has begun to end, and no callback of an ended session acts', () => {
  const sessionEvents = ['pose', 'points', 'hits', 'planes', 'tracking', 'failed', 'reset']
  const declarations = [...swift.matchAll(/\n {4}(?:[@a-z]+ )*func [^\n]+/g)].map((match) => ({ at: match.index!, line: match[0].trim() }))
  const senders = new Set<string>()
  for (const send of swift.matchAll(/notifyListeners\("(\w+)"/g)) {
    if (!sessionEvents.includes(send[1]!)) continue
    senders.add(declarations.filter((declaration) => declaration.at < send.index!).at(-1)!.line)
  }
  const gated = [
    'public func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {',
    'public func sessionWasInterrupted(_ session: ARSession) {',
    'public func session(_ session: ARSession, didUpdate frame: ARFrame) {',
  ]
  const failed = 'public func session(_ session: ARSession, didFailWithError error: Error) {'
  const relocalize = 'public func sessionShouldAttemptRelocalization(_ session: ARSession) -> Bool {'
  const planes = 'private func sendPlanes(_ anchors: [ARAnchor], timestamp: TimeInterval) {'
  const tellFailure = 'private func tellFailure(_ error: NSError) {'
  const castHitGrid = 'private func castHitGrid(from frame: ARFrame, in session: ARSession) {'
  assert.deepEqual([...senders].sort(), [...gated, planes, tellFailure, castHitGrid].sort(), 'the session events are sent from these methods only')
  // What a callback can do to the running session and the page: send, unlock or relock the camera, save the map, keep a pose,
  // record the planes sent, end or restart the session, answer a start, cast the hit grid, or mark the next frame a reset.
  const effects = [
    'notifyListeners(', 'unlockCamera()', 'updateCameraLock(', 'autosaveNow()', 'recentPoses', 'sendPlanes(', 'tellFailure(', 'endSession',
    'restartWithoutMap(', 'answerPendingStart()', 'castHitGrid(', 'pendingReset', 'failure =',
  ]
  const firstEffect = (method: string) => Math.min(...effects.map((effect) => method.indexOf(effect)).filter((at) => at !== -1))
  for (const declaration of [...gated, failed, relocalize]) {
    const method = code(body(swift, declaration))
    // The flag is the plugin's, not the session's. ARKit queues its callbacks on the main queue, and a start that waited for an
    // end runs in the turn of the teardown: a callback of the ended session would find the flag set for the next one. So each
    // checks that its session is the running one, before it does anything.
    const sessionAt = method.search(/guard [^\n]*\bsession === arView\?\.session\b[^\n]* else \{ return (?:false )?\}/)
    assert.ok(sessionAt > 0 && sessionAt < firstEffect(method), `${declaration} checks its session before it does anything`)
  }
  for (const declaration of gated) {
    const method = code(body(swift, declaration))
    const flagAt = method.search(/guard [^\n]*\bsendsSessionEvents\b[^\n]* else \{ return \}/)
    assert.ok(flagAt > 0 && flagAt < method.indexOf('notifyListeners('), `${declaration} checks the flag before it sends`)
  }
  // The failure is told from tellFailure, which checks the flag itself, and is called from the failure callback alone, after its
  // session check.
  assert.match(code(body(swift, tellFailure)), /NSError\) \{\n\s*guard sendsSessionEvents else \{ return \}\n\s*notifyListeners\(/)
  assert.equal([...swift.matchAll(/\btellFailure\(/g)].length, 2, 'declared once and called once')
  // The hit grid is sent from the main queue once its raycasts are back, and only if the page still listens to that session, in
  // that coordinate frame: the session may have ended, or started again, while they were cast.
  assert.match(
    code(body(swift, castHitGrid)),
    /DispatchQueue\.main\.async \{[^}]*guard self\.sendsSessionEvents, session === self\.arView\?\.session, number == self\.sessionNumber else \{ return \}\s*guard self\.pendingReset == nil, let latest = session\.currentFrame, case \.normal = latest\.camera\.trackingState,\s*latest\.timestamp >= timestamp, latest\.timestamp - timestamp <= self\.hitsInterval else \{ return \}\s*self\.notifyListeners\("hits"/,
  )
  assert.equal([...swift.matchAll(/\bcastHitGrid\(/g)].length, 2, 'declared once and called once')
  // sendPlanes and castHitGrid are called from the frame update alone, after its checks.
  assert.equal([...swift.matchAll(/\bsendPlanes\(/g)].length, 2, 'declared once and called once')
  const update = body(swift, gated[2]!)
  assert.match(update, /guard sendsSessionEvents, session === arView\?\.session else \{ return \}[\s\S]*castHitGrid\(from: frame, in: session\)[\s\S]*sendPlanes\(frame\.anchors/)
  // The session is the running one while arView holds its view: tearDown() lets go of it, and runSession() sets it with the session it runs.
  assert.match(body(swift, 'private func tearDown() {'), /view\.session\.pause\(\)\n\s*view\.removeFromSuperview\(\)\n\s*arView = nil/)
  assert.match(body(swift, 'private func runSession('), /view\.session\.run\(configuration[^\n]*\n\s*self\.arView = view\n/)
})

// ─── ARKit ending a session itself ─────────────────────────────────────────

test('a session ARKit fails ends as stop() ends it: the page hears why, a map is kept only when worth it, and nothing more is answered from it', () => {
  const failed = code(body(swift, 'public func session(_ session: ARSession, didFailWithError error: Error) {'))
  // A refused saved map is the one failure the session comes back from (the next test); every other ends the scan.
  const restart = failed.indexOf('restartWithoutMap(session, configuration)')
  const order = ['failure = error.localizedDescription', 'autosaveName = nil', 'answerPendingStart()', 'tellFailure(error as NSError)', 'endSession {}']
  const at = order.map((step) => failed.indexOf(step))
  assert.ok(restart > 0 && at.every((index) => index > restart), `after the map's case: ${order.join(', ')}`)
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in that order: the page hears why before the session ends')
  assert.match(failed, /if !ScanARPlugin\.keepsMap\(after: code\) \{\s*autosaveName = nil\s*\}/, 'a map is saved on the way out only when the failure leaves it worth keeping')
  assert.match(body(swift, 'private static func keepsMap(after code: ARError.Code?) -> Bool {'), /return code != \.worldTrackingFailed && code != \.invalidWorldMap/)
  // What the page hears: no more poses, then why, with ARKit's code.
  assert.match(code(body(swift, 'private func tellFailure(_ error: NSError) {')), /notifyListeners\("tracking", data: \["state": "notAvailable"\]\)\s*notifyListeners\("failed", data: \["code": error\.code, "domain": error\.domain, "message": error\.localizedDescription\]\)/)
  // captureFrame() and hitTest() answer nothing from a failed session until the next start clears the failure.
  const capture = code(body(swift, '@objc func captureFrame(_ call: CAPPluginCall) {'))
  assert.ok(capture.indexOf('if let failure = self.failure {') > 0 && capture.indexOf('if let failure = self.failure {') < capture.indexOf('self.arView?.session.currentFrame'), 'captureFrame refuses before it reads a frame')
  assert.match(capture, /if let failure = self\.failure \{\s*call\.reject\("AR stopped: \\\(failure\)"\)\s*return/)
  assert.match(code(body(swift, '@objc func hitTest(_ call: CAPPluginCall) {')), /guard self\.failure == nil, let view = self\.arView/)
  assert.match(code(body(swift, 'private func runSession(')), /self\.failure = nil/)
})

test('a saved map ARKit refuses is not tried again: the session runs without it, says `rejected`, and its first frame is a reset', () => {
  const failed = code(body(swift, 'public func session(_ session: ARSession, didFailWithError error: Error) {'))
  assert.match(failed, /if code == \.invalidWorldMap, worldMapState == "loaded",\s*let configuration = session\.configuration\?\.copy\(\) as\? ARWorldTrackingConfiguration \{\s*restartWithoutMap\(session, configuration\)\s*return\s*\}/)
  const restart = code(body(swift, 'private func restartWithoutMap(_ session: ARSession, _ configuration: ARWorldTrackingConfiguration) {'))
  const order = ['configuration.initialWorldMap = nil', 'worldMapState = "rejected"', 'pendingReset = "worldMapRejected"', 'session.run(configuration, options: [.resetTracking, .removeExistingAnchors])', 'answerPendingStart()']
  const at = order.map((step) => restart.indexOf(step))
  assert.ok(at.every((index) => index >= 0), `the restart does ${order.join(', ')}`)
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in that order: a start still waiting is told `rejected`')
  // A start given a map answers when ARKit has taken the map or refused it: the first frame, a refusal, a failure, an end, or the wait.
  const run = code(body(swift, 'private func runSession('))
  assert.match(run, /guard self\.worldMapState == "loaded" else \{\s*call\.resolve\(self\.startResult\(\)\)\s*return\s*\}\s*self\.pendingStart = call\s*DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ mapAnswerTimeout\)/)
  assert.match(swift, /private let mapAnswerTimeout: TimeInterval = 3\n/)
  assert.match(code(body(swift, 'private func startResult() -> [String: Any] {')), /result\["worldMap"\] = worldMapState/)
  const update = code(body(swift, 'public func session(_ session: ARSession, didUpdate frame: ARFrame) {'))
  assert.ok(update.indexOf('answerPendingStart()') > 0 && update.indexOf('answerPendingStart()') < update.indexOf('notifyListeners("pose"'), 'the first frame answers before its pose is sent')
  assert.match(code(body(swift, 'private func endSession(then completion: @escaping () -> Void) {')), /sessionEnds \+= 1\s*answerPendingStart\(\)/, 'an end answers a waiting start at once')
})

test('an unnamed session that ARKit restarts after an interruption sends `reset`, with its new number, before the first pose of the new frame', () => {
  const relocalize = code(body(swift, 'public func sessionShouldAttemptRelocalization(_ session: ARSession) -> Bool {'))
  assert.match(relocalize, /if autosaveName != nil \{ return true \}\s*pendingReset = "interruption"\s*return false/, "a named Place relocalizes into its map; any other session restarts at once, and says so")
  const update = code(body(swift, 'public func session(_ session: ARSession, didUpdate frame: ARFrame) {'))
  const reset = update.indexOf('if let reason = pendingReset {')
  assert.ok(reset > 0 && reset < update.indexOf('notifyListeners("pose"'), 'the reset goes before the frame\'s pose')
  assert.match(update, /if let reason = pendingReset \{\s*pendingReset = nil\s*sessionNumber \+= 1\s*var reset: \[String: Any\] = \["timestamp": now, "session": sessionNumber, "reason": reason\]\s*if worldMapState == "rejected" \{ reset\["worldMap"\] = "rejected" \}\s*notifyListeners\("reset", data: reset\)\s*lastPoseAt = 0\s*\}/)
  // Each session counts from 1, and an ended one leaves no reset behind for the next.
  assert.match(code(body(swift, 'private func runSession(')), /self\.sessionNumber = 1\s*self\.pendingReset = nil/)
  assert.match(code(body(swift, 'private func tearDown() {')), /pendingReset = nil/)
})

// ─── The geo view after a scan ─────────────────────────────────────────────

test('the geo view opens only over nothing, counts as open while UIKit presents it, and its call is never left unanswered', () => {
  const open = code(body(swift, '@objc func openGeoView(_ call: CAPPluginCall) {'))
  // Over a sheet (the sign-in browser, a share sheet) UIKit refuses the presentation without a word and never calls the completion.
  const covered = open.indexOf('guard presenter.presentedViewController == nil else {')
  const present = open.indexOf('presenter.present(controller, animated: true) {')
  assert.ok(covered > 0 && covered < present, 'it refuses while something is shown over the app')
  assert.match(open, /guard presenter\.presentedViewController == nil else \{\s*call\.reject\("Close what is open over the app before opening the geo view\."\)/)
  // Open from the moment it is presented, so no scan starts under it, and shown (geoView) only in the completion.
  assert.ok(open.indexOf('self.presentingGeoView = controller') < present)
  assert.doesNotMatch(open.slice(0, present), /self\.geoView = controller/, 'the geo view is not taken as shown before UIKit has shown it')
  // A view UIKit shows only after the call was refused below is closed again at once: nothing tracks it, so it would hold ARKit
  // under a scan that starts, and closeGeoView() could not reach it.
  assert.match(open, /presenter\.present\(controller, animated: true\) \{\s*guard self\.presentingGeoView === controller else \{\s*controller\.dismiss\(animated: false\)\s*return\s*\}\s*self\.presentingGeoView = nil\s*self\.geoView = controller\s*call\.resolve\(/)
  // A presentation UIKit did not take is refused at once, and leaves nothing open.
  assert.match(open, /guard presenter\.presentedViewController === controller else \{\s*self\.presentingGeoView = nil\s*call\.reject\("The geo view could not be shown over the app\."\)/)
  assert.match(swift, /var isGeoViewOpen: Bool \{ geoView != nil \|\| presentingGeoView != nil \}/)
  assert.match(code(body(swift, 'private func beginStart(_ call: CAPPluginCall, _ request: StartRequest) {')), /guard !isGeoViewOpen else \{\s*call\.reject\("Close the geo view before starting a scan/)
  // A close while it is being presented waits for it to be up, and closes it then.
  assert.match(code(body(swift, '@objc func closeGeoView(_ call: CAPPluginCall) {')), /if self\.presentingGeoView != nil \{\s*self\.closesWaiting\.append\(call\)\s*return\s*\}/)
  assert.equal([...swift.matchAll(/self\.closeGeoViewForWaitingCalls\(\)/g)].length, 2, 'answered when it is shown, and when it could not be')
})

test('the geo-view page says why the plugin refused the view, and offers it again with the pins it read', () => {
  const viewer = code(read('src/ar/locar-viewer.ts'))
  const native = viewer.slice(viewer.indexOf('function startNative('), viewer.indexOf('function startLocar('))
  // A refused open says why and mounts the button that opens the view again, which retries the same way.
  assert.match(native, /const openOrOfferAgain = \(places: PinnedPlace\[\]\): Promise<void> =>\s*showGeoView\(places\)\.catch\(\(error: unknown\) => \{\s*showError\(error\)\s*mountReopenButton\(\(\) => \{\s*void openOrOfferAgain\(hook\.places\)\s*\}\)\s*\}\)/)
  // The first open, and the one after the view's Close, both go through it; pins that could not be read are only said.
  assert.match(native, /loadPins\(\)\s*\.then\(\(places\) => \{\s*hook\.places = places\s*return openOrOfferAgain\(places\)\s*\}\)\s*\.catch\(showError\)/)
  assert.match(native, /addListener\?\.\('geoViewClosed', \(\) => \{[\s\S]*?render\(\)\s*mountReopenButton\(\(\) => \{\s*void openOrOfferAgain\(hook\.places\)\s*\}\)/)
  // The iOS bridge answers with the listener's handle itself, so nothing is chained on the call: a .then or .catch there throws.
  assert.match(native, /void Promise\.resolve\(plugin\.addListener\?\.\('geoViewClosed',/)
  assert.equal([...native.matchAll(/\bshowGeoView\(/g)].length, 1, 'every open of the view goes through openOrOfferAgain')
  assert.match(viewer, /button\.textContent = 'Show Places again'/)
})

// ─── The Android plugin ────────────────────────────────────────────────────

const java = read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java')

/** One Java method's body, to the closing brace the source indents by four spaces. */
function javaBody(declaration: string): string {
  const from = java.indexOf(declaration)
  assert.notEqual(from, -1, `the plugin declares ${declaration}`)
  return java.slice(from, java.indexOf('\n    }\n', from))
}

test('the Android plugin ends its session when the bridge lets the page go, as stop() ends it', () => {
  // The no-argument method Bridge.reset() calls on each plugin. The method of the same name that takes a call is the page's own,
  // exported with @PluginMethod, and left as Capacitor has it.
  const hook = javaBody('    @Override\n    public void removeAllListeners() {')
  assert.doesNotMatch(java, /@PluginMethod[^\n]*\n\s*public void removeAllListeners\(/, 'the page\'s method is not overridden')
  const order = ['super.removeAllListeners();', 'getActivity().runOnUiThread(() -> {', 'rejectWaitingInstall(', 'releaseAR();']
  const at = order.map((step) => hook.indexOf(step))
  assert.ok(at.every((index) => index > 0), `the hook does ${order.join(', ')}`)
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in that order: Capacitor drops the listeners first, and the session ends on the UI thread')
  // What stop() does, the same two steps.
  assert.match(javaBody('    public void stop(PluginCall call) {'), /rejectWaitingInstall\([^)]*\);\s*releaseAR\(\);\s*call\.resolve\(\);/)
  // A camera prompt answered after the page went has no call to start a session for.
  assert.match(javaBody('    private void cameraPermissionCallback(PluginCall call) {'), /\{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(call == null\) \{\s*return;\s*\}/)
})

test('a start the Android plugin was still handing to the UI thread when the page went starts nothing', () => {
  // start() runs on the plugin's thread and posts the start to the UI thread. The reset runs on the UI thread, where runOnUiThread
  // releases AR at once, so a start posted before it would otherwise run after the release and open ARCore for no page.
  assert.match(java, /\n {4}private volatile int pageGeneration;\n/)
  const hook = javaBody('    @Override\n    public void removeAllListeners() {')
  const counted = hook.indexOf('pageGeneration++;')
  assert.ok(counted > hook.indexOf('super.removeAllListeners();') && counted < hook.indexOf('getActivity().runOnUiThread('), 'counted before the release')
  assert.equal([...java.matchAll(/pageGeneration\+\+/g)].length, 1, 'only a page reset moves it')
  assert.match(javaBody('    public void start(PluginCall call) {'), /final int generation = pageGeneration;\s*getActivity\(\)\.runOnUiThread\(\(\) -> startOnUiThread\(call, wantDepth, hitGrid, generation\)\);/)
  // Checked first, before anything is reused, released or opened.
  assert.match(
    javaBody('    private void startOnUiThread(PluginCall call, boolean wantDepth, int hitGrid, int generation) {'),
    /int generation\) \{\s*if \(generation != pageGeneration\) \{\s*call\.reject\("The page that started AR has gone\."\);\s*return;\s*\}\s*ScanARRenderer current = renderer;/,
  )
})

test('Android checks the page, renderer and pause generation on UI before accepting a camera frame', () => {
  const capture = javaBody('    public void captureFrame(PluginCall call) {')
  assert.match(capture, /final int page = pageGeneration;\s*final ScanARRenderer current = renderer;/)
  assert.match(capture, /final int run = current\.captureGeneration\(\);[^]*mainHandler\.post\(\(\) -> \{\s*if \(!acceptCapture\(call, current, page, run\)\) return;[^]*current\.capture\(/)
  assert.match(capture, /\(result, error\) -> mainHandler\.post\(\(\) -> \{\s*if \(!acceptCapture\(call, current, page, run\)\) return;[^]*call\.resolve\(result\)/)
  const guard = javaBody('    private boolean acceptCapture(PluginCall call, ScanARRenderer current, int page, int run) {')
  assert.match(guard, /if \(page != pageGeneration\) return false;\s*if \(renderer != current \|\| current\.captureGeneration\(\) != run \|\| !activityResumed\) \{\s*call\.reject\([^)]*\);\s*return false;/)
  const renderer = read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARRenderer.java')
  assert.match(renderer, /void pauseSession\(\) \{\s*captureGeneration\+\+;/)
})

const CAPACITOR_ANDROID = 'mobile/node_modules/@capacitor/android/capacitor/src/main/java/com/getcapacitor'

test("Capacitor's Android bridge resets on each page load and calls each plugin's no-argument removeAllListeners", {
  skip: existsSync(join(ROOT, CAPACITOR_ANDROID)) ? false : `not installed: ${CAPACITOR_ANDROID} (run npm ci in mobile/)`,
}, () => {
  const client = read(`${CAPACITOR_ANDROID}/BridgeWebViewClient.java`)
  assert.match(client, /public void onPageStarted\(WebView view, String url, Bitmap favicon\) \{\s*super\.onPageStarted\(view, url, favicon\);\s*bridge\.reset\(\);/)
  assert.match(read(`${CAPACITOR_ANDROID}/Bridge.java`), /public void reset\(\) \{\s*savedCalls = new HashMap<>\(\);\s*for \(PluginHandle handle : this\.plugins\.values\(\)\) \{\s*handle\.getInstance\(\)\.removeAllListeners\(\);/)
  const plugin = read(`${CAPACITOR_ANDROID}/Plugin.java`)
  assert.match(plugin, /\n {4}public void removeAllListeners\(\) \{\s*eventListeners\.clear\(\);\s*\}/, 'the method the Android plugin overrides, with its signature')
  // The permission result reaches the callback with the call the bridge saved, which the reset has dropped: null.
  assert.match(plugin, /PluginCall savedCall = bridge\.getPermissionCall\(handle\.getId\(\)\);[\s\S]*?method\.invoke\(this, savedCall\);/)
})

// ─── The device check ──────────────────────────────────────────────────────

test('Checklist D row 14 is the device check of leaving a scan, and what it names is what the app has', () => {
  const doc = read('docs/testing/DEVICE_TESTING.md')
  const from = doc.indexOf('## Checklist D — native ARKit (Scan iOS shell)')
  assert.notEqual(from, -1, 'DEVICE_TESTING.md has Checklist D')
  const checklist = doc.slice(from, doc.indexOf('\n## ', from + 1))
  const row = checklist.split('\n').find((line) => line.startsWith('| 14 |'))
  assert.ok(row, 'Checklist D has row 14')
  assert.ok(checklist.includes('Row 14 checks on the phone what `tests/unit/node/wp-leave-scanner.test.ts` reads in the code'))
  assert.match(read('mobile/README.md'), /not run on a device: Checklist D row 14 in \[DEVICE_TESTING\.md\]\(\.\.\/docs\/testing\/DEVICE_TESTING\.md#checklist-d--native-arkit-scan-ios-shell\)/)

  // The Place name comes from the page address, and the row's names are ones the plugin keeps a map under.
  assert.ok(read('src/ar/native.ts').includes("return worldMapNameFor(new URLSearchParams(location.search).get('world'))"))
  assert.ok(row.includes("`location.assign('/?world=leave-1')`") && row.includes('with `leave-2`'))
  assert.equal(worldMapNameFor('leave-1'), 'leave-1')
  assert.equal(worldMapNameFor('leave-2'), 'leave-2')
  // The way out: a page load from the console. The walk has no link off the page (the rail's 3D went with it), and its
  // own ways out, Finish and Discard scan, end the scan first.
  const index = read('index.html')
  assert.ok(row.includes("Leave the page from the console with `location.assign('/viewer.html')`"))
  assert.ok(!index.includes('id="viewer-link"'))
  // The geo view's page is in the app's bundle and hands the Places to the plugin in the iOS app.
  assert.ok(row.includes("`location.assign('/locar-viewer.html')`"))
  assert.ok(read('vite.config.ts').includes("locarViewer: path.resolve(process.cwd(), 'locar-viewer.html')"))
  assert.match(read('src/ar/locar-viewer.ts'), /if \(isCapacitorShell\(\) && !isAndroidShell\(\) && plugin && typeof plugin\.openGeoView === 'function'\) \{\s*startNative\(plugin\)/)
  assert.ok(row.includes('"Photo-real on this iPhone" under Ways to scan') && WAYS.some((way) => way.id === 'iphone' && way.title === 'Photo-real on this iPhone'))
  assert.ok(row.includes('Tap Scan a room and walk the room') && index.includes('<span class="fp-btn-label">Scan a room</span>'))
  // What it must not see is what the plugin says when it refuses, and what it must see is what a start from a saved map says.
  assert.ok(row.includes('neither is refused with "Stop the scan before…"'))
  assert.ok(swift.includes('call.reject("Stop the scan before opening the geo view: ARKit runs one session at a time.")'))
  assert.ok(splat.includes('call.reject("Stop the scan before making a splat: ARKit runs one session at a time.")'))
  assert.ok(row.includes('`worldMap: "loaded"`') && swift.includes('self.worldMapState = "loaded"'))
  assert.ok(row.includes("`await Capacitor.Plugins.ScanAR.start({ depth: false, hitGrid: 20, worldMap: 'leave-1' })`"))
})

test('Checklist D rows 15 to 19 and Checklist E row 15 quote what the app says, and the pages that describe the code cite them', () => {
  const doc = read('docs/testing/DEVICE_TESTING.md')
  const checklist = (title: string) => {
    const from = doc.indexOf(title)
    assert.notEqual(from, -1, `DEVICE_TESTING.md has ${title}`)
    return doc.slice(from, doc.indexOf('\n## ', from + 1))
  }
  const rowOf = (rows: string, n: number) => {
    const row = rows.split('\n').find((line) => line.startsWith(`| ${n} |`))
    assert.ok(row, `the checklist has row ${n}`)
    return row
  }
  const d = checklist('## Checklist D — native ARKit (Scan iOS shell)')
  const main = read('src/main.ts')

  // Row 15: the queue the raycasts run on, by its label, and the grid cell that is the hit test's point: in the page's reading of
  // the grid (NativeARProvider.hitTest), row 10 and column 10 of 20 are centred on 0.525.
  const hits = rowOf(d, 15)
  assert.ok(hits.includes('`com.companionintelligence.scan.hits` queue') && swift.includes('DispatchQueue(label: "com.companionintelligence.scan.hits"'))
  assert.ok(hits.includes('`grid.samples[10 * grid.cols + 10]`') && hits.includes('hitTest({ x: 0.525, y: 0.525 })'))
  assert.equal((10 + 0.5) / 20, 0.525)
  assert.ok(read('src/ar/native.ts').includes('const HIT_GRID = 20'), 'the page asks for a 20 x 20 grid')
  // Row 16: what the page and the plugin say of a failed session.
  const failed = rowOf(d, 16)
  assert.ok(failed.includes('"Camera access is blocked"') && read('src/ar/preflight.ts').includes("headline: 'Camera access is blocked',"))
  assert.ok(failed.includes('"AR stopped: …"') && swift.includes('call.reject("AR stopped: \\(failure)")'))
  assert.ok(failed.includes('the "AR stopped" sheet; "Save and end"') && main.includes("title: 'AR stopped',") && main.includes("confirm: 'Save and end',"))
  // Row 17: a refused map, by the reason the plugin gives and what start() answers.
  const refused = rowOf(d, 17)
  assert.ok(refused.includes('in a new frame: worldMapRejected`') && swift.includes('pendingReset = "worldMapRejected"'))
  assert.ok(refused.includes('`worldMap: "rejected"`') && swift.includes('worldMapState = "rejected"'))
  // The page starts an epoch on the reset only once tracking has read NORMAL (FrameEpochTracker.noteReset;
  // native_ar_provider.test.ts runs both cases), so the row expects the discontinuity line in that case alone.
  const discontinuity = '`[native-ar] frame discontinuity <n>: reset`'
  assert.equal(refused.split(discontinuity).length, 2, 'the row names the discontinuity line once')
  assert.ok(refused.includes(`Only when ARKit refuses the map after tracking has read NORMAL does the console also log ${discontinuity}`))
  assert.ok(refused.includes('the scan stays in its first epoch'))
  assert.match(read('src/ar/frame-epoch.ts'), /noteReset\(tMs: number, transform: FrameTransform \| null\): FrameDiscontinuity \| null \{\s*if \(!this\._established/)
  // Row 18: the geo view's answers, and the sheet the row opens, which is the one sign-in opens.
  const geo = rowOf(d, 18)
  assert.ok(geo.includes('"Close what is open over the app before opening the geo view."') && swift.includes('call.reject("Close what is open over the app before opening the geo view.")'))
  assert.ok(geo.includes('`{ shown: 0 }`') && swift.includes('call.resolve(["shown": places.count])'))
  assert.ok(geo.includes('"Close the geo view before starting a scan"') && swift.includes('call.reject("Close the geo view before starting a scan:'))
  assert.ok(geo.includes('`await Capacitor.Plugins.Browser.open(') && read('mobile/package.json').includes('"@capacitor/browser"'))
  assert.ok(read('src/shared/shell-sign-in.ts').includes('const browser = plugins().Browser'))
  // The geo-view page's own words for a refusal, and its button.
  const viewer = read('src/ar/locar-viewer.ts')
  assert.ok(geo.includes('"could not open the native geo view (Close what is open over the app before opening the geo view.)"') && viewer.includes('flags.places = `could not open the native geo view (${'))
  assert.ok(geo.includes('**Show Places again**') && viewer.includes("button.textContent = 'Show Places again'"))
  // Row 19: what the plugin logs when iOS takes the time back, when an autosave is skipped, and how long each save waited for ARKit.
  const leaving = rowOf(d, 19)
  assert.ok(leaving.includes('`out of background time`') && swift.includes('print("[ScanAR] \\(name): out of background time")'))
  assert.ok(leaving.includes('`[ScanAR] autosave skipped:`') && swift.includes('print("[ScanAR] autosave skipped: \\(error)")'))
  assert.ok(leaving.includes('`[ScanAR] world map handed over in <s> s: <n> bytes written`'))
  assert.ok(swift.includes('"[ScanAR] world map handed over in %.1f s%@: %@"') && swift.includes('"\\(written.bytes) bytes written"'))
  assert.ok(leaving.includes('logs `after the wait`') && swift.includes('late ? ", after the wait" : ""'))
  assert.ok(leaving.includes('the 10 s wait') && swift.includes('private let saveTimeout: TimeInterval = 10\n'))
  // Row 4: an unnamed session's restart, by the reason the plugin gives.
  assert.ok(rowOf(d, 4).includes('in a new frame: interruption`') && swift.includes('pendingReset = "interruption"'))
  assert.ok(rowOf(checklist('## Checklist E — native ARCore (Scan Android app)'), 15).includes('`location.reload()`'))

  // The pages that describe the code send a person to the rows.
  const flat = (path: string) => read(path).replace(/\s+/g, ' ')
  const readme = flat('mobile/README.md')
  for (const row of [4, 15, 16, 17, 18, 19]) assert.ok(readme.includes(`Checklist D row ${row}`), `mobile/README.md cites Checklist D row ${row}`)
  assert.ok(readme.includes('Checklist E row 15'))
  const ios = flat('docs/targets/ios.md')
  for (const row of [4, 15, 16, 18, 19]) assert.ok(ios.includes(`Checklist D row ${row}`), `docs/targets/ios.md cites Checklist D row ${row}`)
  assert.ok(ios.includes('rows 1 to 19'))
})

// ─── What Capacitor does ───────────────────────────────────────────────────

const CAPACITOR = 'mobile/node_modules/@capacitor/ios/Capacitor/Capacitor'

test("Capacitor resets the bridge on every new page and on a dead web process, and the reset calls each plugin's removeAllListeners", {
  skip: existsSync(join(ROOT, CAPACITOR)) ? false : `not installed: ${CAPACITOR} (run npm ci in mobile/)`,
}, () => {
  const delegation = read(`${CAPACITOR}/WebViewDelegationHandler.swift`)
  const bridge = read(`${CAPACITOR}/CapacitorBridge.swift`)
  const navigation = body(delegation, 'open func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {')
  assert.match(navigation, /bridge\?\.reset\(\)/, 'a new page, a reload and the back button start a provisional navigation; a hash or pushState does not')
  assert.match(body(delegation, 'open func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {'), /bridge\?\.reset\(\)/)
  assert.match(body(bridge, 'func reset() {'), /removeAllPluginListeners\(\)/)
  assert.match(
    body(bridge, 'func removeAllPluginListeners() {'),
    /for plugin in plugins\.values \{\s*plugin\.perform\(#selector\(CAPPlugin\.removeAllListeners\(_:\)\), with: nil\)/,
    'every registered plugin, with no call',
  )
  // The Objective-C declaration the Swift override matches, and the method that messages the nil call harmlessly.
  assert.match(read(`${CAPACITOR}/CAPPlugin.h`), /- \(void\)removeAllListeners:\(CAPPluginCall\* _Nonnull\)call;/)
  assert.match(read(`${CAPACITOR}/CAPPlugin.m`), /- \(void\)removeAllListeners:\(CAPPluginCall \*\)call \{\s*\[self\.eventListeners removeAllObjects\];\s*\[call resolve\];\s*\}/)
})
