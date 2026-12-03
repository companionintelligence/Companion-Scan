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
 *
 * Nothing here runs on a device: the Swift is read, not compiled, and the plugin is the fake one (support/fake-scan-ar.ts).
 * The check is on an iPhone, Checklist D row 14 in docs/testing/DEVICE_TESTING.md: leave a scan by the viewer link mid-walk,
 * then open the geo view and the on-phone splat, and watch the camera indicator go off.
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
import { fakeCanvas, fakePlugin, providerOptions } from './support/fake-scan-ar.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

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
  assert.deepEqual(steps, ['rtc', 'autoCapture', 'keyframes', 'AR'], 'the AR session is the last step, as End scan stops it last')
  assert.match(call, /\['AR', \(\) => provider\.stop\(\)\]/)
  assert.match(call, /\], \(\) => \{[\s\S]*endingScan = true\n\s*window\.location\.reload\(\)/, 'the leave guard is told the scan has ended before the reload')
  // End scan keeps its own stop, before its reload.
  const endScan = main.slice(main.indexOf("endScanBtn.addEventListener('click'"), from)
  assert.match(endScan, /try \{ provider\.stop\(\) \} catch[\s\S]*window\.location\.reload\(\)/)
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
  assert.match(end, /\{\n\s*sendsSessionEvents = false\n/, 'events stop first, before the map is saved')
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
  assert.match(wait, /guard isEndingSession else \{\s*work\(\)/)
  assert.match(wait, /self\.pageGeneration == generation else \{\s*call\.reject\(/, 'a page that went meanwhile is refused')
  const start = body(swift, '@objc func start(_ call: CAPPluginCall) {')
  assert.ok(start.indexOf('self.afterSessionEnds(call) {') < start.indexOf('if self.arView != nil {'), 'start() waits before it looks for a running session')
  assert.match(start, /self\.arView = view\n\s*self\.sendsSessionEvents = true/)
  const geo = body(swift, '@objc func openGeoView(_ call: CAPPluginCall) {')
  assert.ok(geo.indexOf('self.afterSessionEnds(call) {') < geo.indexOf('guard self.arView == nil else'))
  const solve = body(splat, '@objc func openSplatSolve(_ call: CAPPluginCall) {')
  assert.ok(solve.indexOf('self.afterSessionEnds(call) {') < solve.indexOf('guard !self.isScanRunning else'))
})

/** Swift without its `//` comments, so a comment that names a call is not taken for the call. */
const code = (source: string) => source.replace(/\/\/[^\n]*/g, '')

test('no event of the scan session is sent once the session has begun to end, and no callback of an ended session acts', () => {
  const sessionEvents = ['pose', 'points', 'hits', 'planes', 'tracking', 'error']
  const declarations = [...swift.matchAll(/\n {4}(?:[@a-z]+ )*func [^\n]+/g)].map((match) => ({ at: match.index!, line: match[0].trim() }))
  const senders = new Set<string>()
  for (const send of swift.matchAll(/notifyListeners\("(\w+)"/g)) {
    if (!sessionEvents.includes(send[1]!)) continue
    senders.add(declarations.filter((declaration) => declaration.at < send.index!).at(-1)!.line)
  }
  const gated = [
    'public func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {',
    'public func session(_ session: ARSession, didFailWithError error: Error) {',
    'public func sessionWasInterrupted(_ session: ARSession) {',
    'public func session(_ session: ARSession, didUpdate frame: ARFrame) {',
  ]
  const planes = 'private func sendPlanes(_ anchors: [ARAnchor], timestamp: TimeInterval) {'
  assert.deepEqual([...senders].sort(), [...gated, planes].sort(), 'the session events are sent from these methods only')
  // What a callback can do to the running session and the page: send, unlock or relock the camera, save the map, keep a pose,
  // record the planes sent.
  const effects = ['notifyListeners(', 'unlockCamera()', 'updateCameraLock(', 'autosaveNow()', 'recentPoses', 'sendPlanes(']
  for (const declaration of gated) {
    const method = code(body(swift, declaration))
    const flagAt = method.search(/guard [^\n]*\bsendsSessionEvents\b[^\n]* else \{ return \}/)
    assert.ok(flagAt > 0 && flagAt < method.indexOf('notifyListeners('), `${declaration} checks the flag before it sends`)
    // The flag is the plugin's, not the session's. ARKit queues its callbacks on the main queue, and a start that waited for an
    // end runs in the turn of the teardown: a callback of the ended session would find the flag set for the next one. So each
    // checks that its session is the running one, before it does anything.
    const sessionAt = method.search(/guard [^\n]*\bsession === arView\?\.session\b[^\n]* else \{ return \}/)
    const firstEffect = Math.min(...effects.map((effect) => method.indexOf(effect)).filter((at) => at !== -1))
    assert.ok(sessionAt > 0 && sessionAt < firstEffect, `${declaration} checks its session before it does anything`)
  }
  // sendPlanes is called from the frame update alone, after its checks.
  assert.equal([...swift.matchAll(/\bsendPlanes\(/g)].length, 2, 'declared once and called once')
  assert.match(body(swift, gated[3]!), /guard sendsSessionEvents, session === arView\?\.session else \{ return \}[\s\S]*sendPlanes\(frame\.anchors/)
  // The session is the running one while arView holds its view: tearDown() lets go of it, and start() sets it with the session it runs.
  assert.match(body(swift, 'private func tearDown() {'), /view\.session\.pause\(\)\n\s*view\.removeFromSuperview\(\)\n\s*arView = nil/)
  assert.match(body(swift, '@objc func start(_ call: CAPPluginCall) {'), /view\.session\.run\(configuration[^\n]*\n\s*self\.arView = view\n/)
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
  // The way out: the rail's 3D link, behind the leave guard's question.
  const index = read('index.html')
  const main = read('src/main.ts')
  assert.match(index, /<a href="\/viewer\.html" id="viewer-link"[^>]*>[\s\S]*?<span class="rail-caption" aria-hidden="true">3D<\/span><\/a>/)
  assert.ok(row.includes('Tap **3D** in the rail and confirm "Leave scan?"'))
  assert.ok(main.includes("const navLinks = ['xr-mode-link', 'viewer-link']") && main.includes("confirm('Leave scan? Unsaved progress will be lost.')"))
  // The geo view's page is in the app's bundle and hands the Places to the plugin in the iOS app.
  assert.ok(row.includes("`location.assign('/locar-viewer.html')`"))
  assert.ok(read('vite.config.ts').includes("locarViewer: path.resolve(process.cwd(), 'locar-viewer.html')"))
  assert.match(read('src/ar/locar-viewer.ts'), /if \(isCapacitorShell\(\) && !isAndroidShell\(\) && plugin && typeof plugin\.openGeoView === 'function'\) \{\s*startNative\(plugin\)/)
  assert.ok(row.includes('"Make a splat on this iPhone"') && index.includes('<span class="start-path-title">Make a splat on this iPhone</span>'))
  // What it must not see is what the plugin says when it refuses, and what it must see is what a start from a saved map says.
  assert.ok(row.includes('neither is refused with "Stop the scan before…"'))
  assert.ok(swift.includes('call.reject("Stop the scan before opening the geo view: ARKit runs one session at a time.")'))
  assert.ok(splat.includes('call.reject("Stop the scan before making a splat: ARKit runs one session at a time.")'))
  assert.ok(row.includes('`worldMap: "loaded"`') && swift.includes('self.worldMapState = "loaded"'))
  assert.ok(row.includes("`await Capacitor.Plugins.ScanAR.start({ depth: false, hitGrid: 20, worldMap: 'leave-1' })`"))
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
