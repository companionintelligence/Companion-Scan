/**
 * The Capacitor shell's configuration (mobile/capacitor.config.ts): HTTPS only,
 * pinch-zoom on in both shells, the bundle from mobile/www, and the app id the
 * native projects build with. Also how each app keeps its session token from
 * reaching another phone through a backup, the iOS app's privacy manifest,
 * which must declare what docs/operations/PRIVACY.md section 9 answers Apple,
 * and why neither app shows a motion prompt.
 *
 * Run: npm run test:mobile-config
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import config from '../../../mobile/capacitor.config.ts'
import { WEBVIEW_UPDATE_PAGE } from '../../../scripts/native/build-web.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

test('the shell serves its bundle over HTTPS only', () => {
  assert.equal(config.server?.cleartext, false)
  assert.equal(config.server?.androidScheme, 'https')
  assert.equal(config.server?.url, undefined, 'a remote url would replace the bundled app')
  assert.equal(config.android?.allowMixedContent, false)
  assert.equal(config.plugins?.CapacitorHttp?.enabled, false, 'fetch and XHR go straight to the WebView')
})

test('pinch-zoom stays on in both shells (WCAG 1.4.4)', () => {
  assert.equal(config.ios?.zoomEnabled, true)
  assert.equal(config.android?.zoomEnabled, true)
})

test('both shells name the app to a tile host: one distinct, stable token in the User-Agent, with no version', () => {
  // OpenStreetMap's tile policy asks apps for a distinct, stable User-Agent that names the app. The top-level
  // option reaches iOS and Android, and a platform's own option would override it, so neither sets one.
  assert.equal(config.appendUserAgent, 'CompanionScan')
  assert.doesNotMatch(config.appendUserAgent ?? '', /\d|Mozilla|Safari|Chrome|AppleWebKit/, 'no version that changes with releases, and no browser it could be mistaken for')
  assert.equal(config.ios?.appendUserAgent, undefined)
  assert.equal(config.android?.appendUserAgent, undefined)
  assert.equal(config.ios?.overrideUserAgent, undefined, 'an override would make appendUserAgent disregarded')
  assert.equal(config.android?.overrideUserAgent, undefined)
})

test('the Android app has Capacitor log no plugin call, in a debuggable build too: ScanKeystore\'s carry the Portal sign-in\'s tokens', () => {
  // Capacitor's default, `debug`, logs each call's data and each answer to logcat in a debuggable build. CapConfig.java
  // reads android.loggingBehavior before the top-level one, so `none` here turns that off in every Android build.
  // mobile/README.md says how a developer turns it on for a build that stays on their own phone.
  assert.equal(config.android?.loggingBehavior, 'none')
})

test('the iOS app has Capacitor log no plugin call either: ScanKeychain\'s answers carry the sign-ins\' tokens', () => {
  // Capacitor's default, `debug`, prints the first 256 characters of each answer to Xcode's console in a debug build
  // (CapacitorBridge.swift, "TO JS"). CAPInstanceDescriptor.swift reads ios.loggingBehavior before the top-level one,
  // so `none` here turns that off in every iOS build.
  assert.equal(config.ios?.loggingBehavior, 'none')
})

test('the bundle is the one scripts build into mobile/www', () => {
  assert.equal(config.webDir, 'www')
})

// The 8th Wall build is for old phones, and an old phone's WebView may never have been updated. The web bundle is
// written for Vite's default target, so below it the app says to update instead of opening to a blank screen.
test('an old Android WebView gets a page that says to update it, not a blank screen', async () => {
  const { resolveConfig } = await import('vite')
  const { build } = await resolveConfig({ configFile: false, logLevel: 'silent' }, 'build')
  const chrome = [build.target].flat().map(String).find((target) => target.startsWith('chrome'))
  assert.ok(chrome, `Vite names the oldest Chrome it builds for: ${String(build.target)}`)
  assert.equal(config.android?.minWebViewVersion, Number(chrome.slice('chrome'.length)), "the app asks for that Chrome")
  assert.doesNotMatch(read('vite.config.ts'), /\btarget:\s*\[?\s*['"](?:chrome|es\d|baseline|safari)/, 'and vite.config.ts does not build for another')

  assert.equal(config.server?.errorPath, WEBVIEW_UPDATE_PAGE, 'the page the build puts in www/')
  const page = read(`mobile/${WEBVIEW_UPDATE_PAGE}`)
  assert.doesNotMatch(page, /<script/i, 'it renders in the old engine it is about')
  // The same page shows when a new enough engine failed to load the app, so the engine picks the words by color-mix().
  assert.match(page, /@supports \(color: color-mix\(/)
  assert.equal(config.android?.minWebViewVersion, 111, 'color-mix() came with Chrome 111: a later minimum needs a later feature in the page')
  const [update, again] = ['update', 'again'].map((kind) => page.match(new RegExp(`<div class="${kind}">([\\s\\S]*?)</div>`))?.[1] ?? '')
  assert.match(update!, /Companion Scan can't run on this phone yet[\s\S]*<p class="webview">It needs a newer Android System WebView\. Update it from Google Play, then open the app again\.<\/p>/)
  assert.match(again!, /Companion Scan didn't open[\s\S]*Close it, then open it again\./)
  assert.match(page, /<div class="foot update">\s*<a class="webview" href="https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.google\.android\.webview">Open Google Play<\/a>/)

  // On most phones with Android 7 to 9 the WebView is Chrome's, and a newer Android System WebView changes nothing there (#966).
  // The app opens the page at #chrome then, which names Chrome (WebViewUpdatePageTest.java, mock-webview-update.spec.ts).
  assert.match(update!, /<p class="chrome">It needs a newer version of Chrome\. Update it from Google Play, then open the app again\.<\/p>/)
  assert.match(page, /<a class="chrome" href="https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.android\.chrome">Open Google Play<\/a>/)
  assert.match(page, /<div class="page" id="chrome">/)
  const activity = read('mobile/android/app/src/main/java/com/companionintelligence/scan/MainActivity.java')
  assert.match(activity, /WebViewUpdatePage\.addressFor\(bridge\.getErrorUrl\(\), bridge\.isMinimumWebViewInstalled\(\), webViewPackage\(\)\)/)
  assert.ok(activity.indexOf('WebViewUpdatePage.addressFor') > activity.indexOf('super.onCreate'), 'after Capacitor opened its own page')
  // Back closes the app from that page. Everywhere else the callback steps aside for the web app's own Back.
  assert.match(activity, /WebViewUpdatePage\.isShown\(bridge\.getWebView\(\)\.getUrl\(\), bridge\.getErrorUrl\(\)\)\) \{\s*finish\(\);\s*return;/)
  assert.match(activity, /setEnabled\(false\);\s*getOnBackPressedDispatcher\(\)\.onBackPressed\(\);\s*setEnabled\(true\);/)

  // Asking for the camera implies a required autofocus, which would hide the app from fixed-focus phones.
  assert.match(read('mobile/android/app/src/main/AndroidManifest.xml'), /<uses-feature android:name="android\.hardware\.camera\.autofocus" android:required="false" \/>/)
})

for (const [app, dir] of [
  ['the Android app stays out of backup and device-to-device transfer, which would copy its session token', 'mobile/android/app'],
  ['the Quest app stays out of backup and device-to-device transfer, with its sign-in and unsent walks', 'meta/app'],
  ['the Android XR scanner stays out of backup and device-to-device transfer, with its walks', 'android-xr/scanner'],
] as const) test(app, () => {
  const manifest = read(`${dir}/src/main/AndroidManifest.xml`)
  const application = manifest.match(/<application\b([^>]*)>/)?.[1] ?? ''
  assert.match(application, /android:allowBackup="false"/, 'Android 11 and earlier')
  assert.match(application, /android:dataExtractionRules="@xml\/data_extraction_rules"/, 'Android 12 and later')
  const rules = read(`${dir}/src/main/res/xml/data_extraction_rules.xml`).replace(/<!--[\s\S]*?-->/g, '')
  assert.doesNotMatch(rules, /<include\b/, 'nothing is opted back in')
  const domains = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']
  for (const section of ['cloud-backup', 'device-transfer']) {
    const body = rules.match(new RegExp(`<${section}>([\\s\\S]*?)</${section}>`))?.[1]
    assert.ok(body !== undefined, `${section} is configured`)
    const excluded = [...body.matchAll(/<exclude domain="([a-z_]+)" path="\." \/>/g)].map((m) => m[1])
    assert.deepEqual(excluded, domains, `${section}: every domain is excluded whole`)
  }
})

// GLSurfaceView makes its GL thread in setRenderer. setRenderMode before it throws a NullPointerException, startAR fails on
// every phone and the app falls back to the web runtime (8th Wall), so native ARCore never runs. No unit test reaches the
// plugin's GL setup, so the order is read from the source.
test('the Android AR view gets its renderer before its render mode, so native ARCore can start', () => {
  const plugin = read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java')
  const renderer = plugin.indexOf('view.setRenderer(renderer);')
  assert.ok(renderer > 0, 'the plugin gives its GLSurfaceView a renderer')
  const mode = plugin.indexOf('.setRenderMode(')
  assert.ok(mode === -1 || mode > renderer, 'no setRenderMode call comes before setRenderer')
})

// The iOS counterpart (A-03). An iPhone backup holds the app's web storage, which stays in it: the saved server, Places and
// the upload queue are the person's own work, and none of it holds a token (the queue never stores Authorization:
// tests/unit/node/wp-14-scanner-ui-page-queue.test.ts). The session token is a Keychain item bound to this device
// (ThisDeviceOnly). A backup carries it only encrypted to this phone, so a backup restored to another phone, or a move to a
// new one, holds no usable session, and the app there asks the person to sign in
// (tests/unit/node/shell_session_keychain.test.ts); restored to the same phone, the session comes back.
// docs/operations/PRIVACY.md and mobile/README.md say so, and Checklist D's row S3 checks it on a phone.
test('the iOS app keeps its session token in the Keychain, ThisDeviceOnly: a backup restored to another phone holds no usable session', () => {
  const plugin = read('mobile/ios/App/App/ScanKeychainPlugin.swift')
  assert.match(plugin, /kSecClass as String: kSecClassGenericPassword/)
  const accessibility = [...plugin.matchAll(/\bkSecAttrAccessible\w*/g)].map((m) => m[0])
  assert.deepEqual(
    [...new Set(accessibility)],
    ['kSecAttrAccessible', 'kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly'],
    'every item it writes is ThisDeviceOnly: unusable on any other phone',
  )
  assert.doesNotMatch(plugin, /kSecAttrSynchronizable/, 'not synced through iCloud Keychain')
  assert.match(plugin, /public let jsName = "ScanKeychain"/)
  assert.deepEqual([...plugin.matchAll(/CAPPluginMethod\(name: "([A-Za-z]+)"/g)].map((m) => m[1]), ['get', 'set', 'remove'])

  // Registered by the bridge, as ScanAR is, and compiled into the app target.
  assert.match(read('mobile/ios/App/App/ScanBridgeViewController.swift'), /bridge\?\.registerPluginInstance\(ScanKeychainPlugin\(\)\)/)
  const project = read('mobile/ios/App/App.xcodeproj/project.pbxproj')
  const buildFile = project.match(/(\w{24}) \/\* ScanKeychainPlugin\.swift in Sources \*\/ = \{isa = PBXBuildFile; fileRef = (\w{24}) /)
  assert.ok(buildFile, 'a build file for the plugin')
  assert.match(project, new RegExp(`${buildFile[2]} /\\* ScanKeychainPlugin\\.swift \\*/ = \\{isa = PBXFileReference; [^}]*path = ScanKeychainPlugin\\.swift;`))
  const sources = project.match(/\/\* Sources \*\/ = \{\s*isa = PBXSourcesBuildPhase;[\s\S]*?files = \(([\s\S]*?)\);/)?.[1] ?? ''
  assert.match(sources, /ScanARPlugin\.swift in Sources/, "the app target's Sources phase was read")
  assert.ok(sources.includes(`${buildFile[1]} /* ScanKeychainPlugin.swift in Sources */`), "in the app target's Sources phase")

  // The web side asks that plugin for the session, under the key the session has always had.
  const store = read('src/shared/shell-session-store.ts')
  assert.match(store, /Plugins\?: \{ ScanKeychain\?: KeychainPlugin \}/)
  assert.match(store, /plugin\.set\(\{ key: SHELL_SESSION_KEY/)
})

// docs/operations/PRIVACY.md (sections 2, 5 and 10) says the app never deletes an ARKit world map (ADR 0010). If this
// fails because a way to delete one was added, that page and its open item change with it.
test('the iOS app never deletes a saved world map: it only rotates the previous copy of one', () => {
  const appDir = 'mobile/ios/App/App'
  const swift = readdirSync(join(ROOT, appDir)).filter((name) => name.endsWith('.swift'))
  const source = new Map(swift.map((name) => [name, read(`${appDir}/${name}`)]))
  const plugin = source.get('ScanARPlugin.swift')!

  for (const [name, text] of source) {
    if (name !== 'ScanARPlugin.swift') assert.doesNotMatch(text, /ScanWorldMaps|worldMapURL|\.worldmap/, `${name} does not touch the maps`)
  }
  const removals = [...plugin.matchAll(/\b(?:removeItem|trashItem|unlink|rmdir)\b[^\n]*/g)].map((m) => m[0])
  assert.deepEqual(removals, ['removeItem(at: previous)'], 'the one removal is of the older copy, before the current map is copied over it')
  assert.match(plugin, /let previous = url\.appendingPathExtension\("previous"\)/)

  const methods = [...plugin.matchAll(/CAPPluginMethod\(name: "([A-Za-z]+)"/g)].map((m) => m[1]!)
  assert.ok(methods.includes('saveWorldMap'), 'the plugin method list was read')
  assert.deepEqual(methods.filter((method) => /(delete|remove|clear|forget|reset).*map/i.test(method)), [], 'the page is given no way to delete one')
})

/** One method of the iOS plugin, to the closing brace the source indents by four spaces, without its `//` comments. */
function swiftMethod(source: string, declaration: string): string {
  const from = source.indexOf(declaration)
  assert.notEqual(from, -1, `the plugin declares ${declaration}`)
  return source.slice(from, source.indexOf('\n    }\n', from)).replace(/\/\/[^\n]*/g, '')
}

// A map can be tens of megabytes, and the app keeps one previous copy of it (above). Two saves at once would race on the file and
// on that copy, and a save the app's leaving the front cuts off would wait, suspended, for the app to come back. Read, not run:
// the check is on an iPhone, Checklist D row 19 in docs/testing/DEVICE_TESTING.md.
test('the iOS app saves a world map one save at a time, off the main queue, with time to finish once the app has left the front', () => {
  const plugin = read('mobile/ios/App/App/ScanARPlugin.swift')
  const save = swiftMethod(plugin, 'private func saveCurrentWorldMap(named name: String, completion: @escaping (String?, Int) -> Void) {')
  // A save asked for while one runs waits for it, then runs from the top, so it looks at the session afresh.
  assert.match(save, /\{\n\s*guard !isSavingWorldMap else \{\s*savesWaiting\.append \{ \[weak self\] in\s*self\?\.saveCurrentWorldMap\(named: name, completion: completion\)\s*\}\s*return\s*\}/)
  const begins = save.indexOf('isSavingWorldMap = true')
  assert.ok(begins > save.indexOf('switch frame.worldMappingStatus'), 'it is under way once the session allows it')
  assert.ok(save.indexOf('let backgroundTime = BackgroundTime(named: "ScanAR world map")') > begins, 'with background time from then')
  // Every way a save that has begun ends goes through finish(): the flag cleared, the time given back, the caller told, the next
  // save started.
  assert.match(save, /let finish: \(String\?, Int\) -> Void = \{ error, bytes in\s*self\.isSavingWorldMap = false\s*backgroundTime\.end\(\)\s*completion\(error, bytes\)\s*self\.runWaitingSaves\(\)\s*\}/)
  assert.doesNotMatch(save.slice(begins), /\bcompletion\("/, 'once begun, a save answers through finish() only')
  assert.match(swiftMethod(plugin, 'private func runWaitingSaves() {'), /while !isSavingWorldMap, !savesWaiting\.isEmpty \{\s*savesWaiting\.removeFirst\(\)\(\)\s*\}/)
  const time = plugin.slice(plugin.indexOf('private final class BackgroundTime {'), plugin.indexOf('private static func loadWorldMap('))
  assert.match(time, /task = UIApplication\.shared\.beginBackgroundTask\(withName: name\) \{[^}]*self\.end\(\)\s*\}/, 'iOS ends it when the time is up')
  assert.match(time, /guard task != \.invalid else \{ return \}\s*UIApplication\.shared\.endBackgroundTask\(task\)\s*task = \.invalid/, 'and it is ended once')
  // A map ARKit never hands over holds nothing up for ever: after the wait the save answers that it failed, and the saves and the
  // stop() behind it go on.
  assert.match(save, /DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ saveTimeout\) \{\s*guard !answered else \{ return \}\s*answered = true\s*finish\(/)
  // ARKit's answer is read on the main queue, as the wait is. A map that comes after the wait is still written, unless a save has
  // begun since (writeLateWorldMap): a slow handover costs the wait, and not the scan's map, which stop() would otherwise lose.
  assert.match(save, /session\.getCurrentWorldMap \{ map, error in\s*DispatchQueue\.main\.async \{\s*let seconds = Date\(\)\.timeIntervalSince\(askedAt\)\s*guard !answered else \{\s*self\.writeLateWorldMap\(map, named: name, save: number, after: seconds\)\s*return\s*\}\s*answered = true/)
  assert.match(save, /isSavingWorldMap = true\s*savesBegun \+= 1\s*let number = savesBegun\n/, 'each save that asks ARKit for a map is counted')
  const swift = plugin.replace(/\/\/[^\n]*/g, '')
  assert.equal([...swift.matchAll(/savesBegun \+= 1/g)].length, 1, 'there alone')
  const late = swiftMethod(plugin, 'private func writeLateWorldMap(_ map: ARWorldMap?, named name: String, save number: Int, after seconds: TimeInterval) {')
  assert.match(late, /\{\n\s*guard let map = map, savesBegun == number else \{[^}]*return\s*\}/, 'not written over a newer save, nor when ARKit gave none')
  assert.match(late, /let backgroundTime = BackgroundTime\(named: "ScanAR late world map"\)\s*worldMapQueue\.async \{\s*let written = ScanARPlugin\.writeWorldMap\(map, named: name\)\s*DispatchQueue\.main\.async \{[^}]*backgroundTime\.end\(\)\s*\}/, 'written on worldMapQueue, with background time of its own')
  assert.doesNotMatch(late, /isSavingWorldMap|finish\(|completion\(/, 'the save it came for has answered already, and the next has gone on')
  // Archived and written on the queue every save and load uses, and told on the main queue.
  const queued = save.indexOf('self.worldMapQueue.async {')
  assert.ok(queued > 0, 'written on worldMapQueue')
  assert.doesNotMatch(save.slice(0, queued), /NSKeyedArchiver|data\.write|writeWorldMap/, 'nothing is archived or written before')
  assert.match(save.slice(queued), /^self\.worldMapQueue\.async \{\s*let written = ScanARPlugin\.writeWorldMap\(map, named: name\)\s*DispatchQueue\.main\.async \{\s*ScanARPlugin\.logHandover\(after: seconds, written: written\)\s*finish\(written\.error, written\.bytes\)/, 'the written map and a failed write are both told on the main queue')
  const write = swiftMethod(plugin, 'private static func writeWorldMap(_ map: ARWorldMap, named name: String) -> (error: String?, bytes: Int) {')
  assert.match(write, /NSKeyedArchiver\.archivedData\([\s\S]*try data\.write\(to: url, options: \.atomic\)\s*return \(nil, data\.count\)/)
  assert.match(write, /\} catch \{\s*return \("Could not save the world map: /)
  assert.equal([...swift.matchAll(/\bwriteWorldMap\(/g)].length, 3, 'declared once, and called by a save and by a late map')

  // The autosave also runs as the app is about to leave the front, while the session still tracks, and skips while a save runs:
  // leaving sends willResignActive and didEnterBackground, and ARKit's interruption follows, all of the same moment.
  assert.match(swiftMethod(plugin, 'private func startAutosave() {'), /\[UIApplication\.willResignActiveNotification, UIApplication\.didEnterBackgroundNotification\]\.map \{ name in/)
  assert.match(swiftMethod(plugin, 'private func autosaveNow() {'), /\{\n\s*guard !isSavingWorldMap, let name = autosaveName else \{ return \}/)
  // stop() saves through the same function, so its save waits for the autosave under way instead of racing it.
  assert.match(swiftMethod(plugin, 'private func endSession(then completion: @escaping () -> Void) {'), /saveCurrentWorldMap\(named: name\) \{ _, _ in\s*self\.finishEndingSession\(\)/)
})

test('the iOS app reads a saved world map off the main queue, and a start with other options saves the running map before it ends it', () => {
  const plugin = read('mobile/ios/App/App/ScanARPlugin.swift')
  const begin = swiftMethod(plugin, 'private func beginStart(_ call: CAPPluginCall, _ request: StartRequest) {')
  assert.equal([...plugin.replace(/\/\/[^\n]*/g, '').matchAll(/\bloadWorldMap\(/g)].length, 2, 'declared once and read in one place')
  assert.match(begin, /isStartingSession = true\s*let ends = sessionEnds\s*worldMapQueue\.async \{\s*let map = ScanARPlugin\.loadWorldMap\(named: name\)\s*DispatchQueue\.main\.async \{/, 'read on the world-map queue, after any save of it')
  assert.match(plugin, /\n {4}private static func loadWorldMap\(named name: String\) -> WorldMapLoad \{/, 'static, so it touches no state of the plugin off the main queue')
  // A stop, or a page that went, while the map was read: the session is not started.
  assert.match(begin, /self\.isStartingSession = false\s*if self\.sessionEnds == ends \{\s*self\.runSession\(call, request, map: map\)\s*\} else \{\s*call\.reject\("The scan was stopped before it started\."\)\s*\}\s*self\.runAfterEnd\(\)/)
  // A running session with other options ends as stop() ends it, which saves a named Place's map first, and the start waits.
  assert.match(begin, /if arView != nil \{[\s\S]*?call\.resolve\(startResult\(\)\)\s*return\s*\}\s*endSession \{\}\s*afterSessionEnds\(call\) \{\s*self\.beginStart\(call, request\)\s*\}\s*return\s*\}/)
  assert.doesNotMatch(begin, /tearDown\(\)|\.pause\(\)/, 'with no teardown of its own that would skip the save')
})

// A walk goes long stretches without a touch. The splat capture keeps the screen awake itself (SplatSolveModel.keepAwake).
// Read, not run: no walk has been timed on a phone with this.
test('an iOS ARKit walk keeps the screen awake, and the end of its session puts the idle timer back', () => {
  const plugin = read('mobile/ios/App/App/ScanARPlugin.swift')
  const run = swiftMethod(plugin, 'private func runSession(_ call: CAPPluginCall, _ request: StartRequest, map: WorldMapLoad?) {')
  assert.match(run, /view\.session\.run\([\s\S]*self\.savedIdleTimerDisabled = UIApplication\.shared\.isIdleTimerDisabled\s+UIApplication\.shared\.isIdleTimerDisabled = true/)
  const tearDown = swiftMethod(plugin, 'private func tearDown() {')
  // Restored only past the guard that finds a running view: a stop with no walk leaves the timer alone, such as while a splat captures.
  assert.match(tearDown, /guard let view = arView else \{ return \}[\s\S]*view\.session\.pause\(\)[\s\S]*arView = nil\s+UIApplication\.shared\.isIdleTimerDisabled = savedIdleTimerDisabled/)
  assert.match(read('mobile/ios/SplatKit/Sources/SplatSolve/UI/SplatSolveModel.swift'), /screen = \.capturing\s+keepAwake\(true\)/, 'the splat capture does so too')
})

// Read, not run: no iPhone has been timed on this. A page that goes cannot ask for the stop itself.
test('an iOS page that goes stops Core Location’s heading updates with its location feed', () => {
  const plugin = read('mobile/ios/App/App/ScanARPlugin.swift')
  const gone = swiftMethod(plugin, 'public override func removeAllListeners(_ call: CAPPluginCall) {')
  assert.match(gone, /self\.stopLocationFeed\(\)(\s*\/\/[^\n]*)*\s+self\.headingStream\?\.stop\(\)\s+self\.endSession \{\}/)
})

test('the Capacitor app id matches the Android applicationId and the iOS bundle id', () => {
  assert.equal(config.appId, 'com.companionintelligence.scan')
  assert.match(read('mobile/android/app/build.gradle'), /applicationId "com\.companionintelligence\.scan"/)
  assert.match(read('mobile/ios/App/App.xcodeproj/project.pbxproj'), /PRODUCT_BUNDLE_IDENTIFIER = com\.companionintelligence\.scan;/)
})

// ── The iOS privacy manifest ─────────────────────────────────────────────────

type PlistValue = string | boolean | PlistValue[] | { [key: string]: PlistValue }

/**
 * Reads a property list of dict, array, key, string, true and false, which is all a privacy manifest or the app's Info.plist holds. Anything else
 * (a number, a date, data) fails the test rather than being read wrong.
 */
function parsePlist(xml: string): PlistValue {
  const body = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/g, '')
  const tags = [...body.matchAll(/<(\/?)(\w+)[^>]*?(\/?)>([^<]*)/g)]
    .map((m) => ({ close: m[1] === '/', name: m[2]!, empty: m[3] === '/', text: m[4]! }))
  let at = 0
  const next = () => {
    const tag = tags[at++]
    assert.ok(tag, 'the plist ends early')
    return tag
  }
  const closes = (name: string) => {
    const tag = next()
    assert.ok(tag.close && tag.name === name, `</${name}> expected, found <${tag.close ? '/' : ''}${tag.name}>`)
  }
  const value = (): PlistValue => {
    const tag = next()
    assert.ok(!tag.close, `a value expected, found </${tag.name}>`)
    switch (tag.name) {
      case 'true':
      case 'false':
        assert.ok(tag.empty, `<${tag.name}/> holds nothing`)
        return tag.name === 'true'
      case 'string':
        if (tag.empty) return ''
        closes('string')
        return tag.text
      case 'array': {
        const items: PlistValue[] = []
        if (tag.empty) return items
        while (!tags[at]?.close) items.push(value())
        closes('array')
        return items
      }
      case 'dict': {
        const dict: { [key: string]: PlistValue } = {}
        if (tag.empty) return dict
        while (!tags[at]?.close) {
          const key = next()
          assert.equal(key.name, 'key', 'a dict holds keys and values')
          closes('key')
          assert.ok(!(key.text in dict), `${key.text} is given once`)
          dict[key.text] = value()
        }
        closes('dict')
        return dict
      }
      default:
        assert.fail(`<${tag.name}> is not read here`)
    }
  }
  assert.equal(next().name, 'plist')
  const root = value()
  closes('plist')
  assert.equal(at, tags.length, 'nothing follows </plist>')
  return root
}

const privacyManifest = () => parsePlist(read('mobile/ios/App/App/PrivacyInfo.xcprivacy')) as { [key: string]: PlistValue }

/** PRIVACY.md section 9's Apple rows, by the words each starts with, and Apple's identifier for each in a privacy manifest. */
const APPLE_DATA_TYPES: ReadonlyArray<readonly [string, string]> = [
  ['Photos or videos', 'NSPrivacyCollectedDataTypePhotosorVideos'],
  ['Audio data', 'NSPrivacyCollectedDataTypeAudioData'],
  ['Precise location', 'NSPrivacyCollectedDataTypePreciseLocation'],
  ['Coarse location', 'NSPrivacyCollectedDataTypeCoarseLocation'],
  ['Physical address', 'NSPrivacyCollectedDataTypePhysicalAddress'],
  ['Other diagnostic data', 'NSPrivacyCollectedDataTypeOtherDiagnosticData'],
  ['Environment scanning', 'NSPrivacyCollectedDataTypeEnvironmentScanning'],
  ['Other user content', 'NSPrivacyCollectedDataTypeOtherUserContent'],
  ['Other data', 'NSPrivacyCollectedDataTypeOtherDataTypes'],
  ['Email address', 'NSPrivacyCollectedDataTypeEmailAddress'],
  ['Name', 'NSPrivacyCollectedDataTypeName'],
  ['User ID', 'NSPrivacyCollectedDataTypeUserID'],
]
const APPLE_PURPOSES: Readonly<Record<string, string>> = {
  'App functionality': 'NSPrivacyCollectedDataTypePurposeAppFunctionality',
}

// If this fails, the manifest and PRIVACY.md's answers change together, and App Store Connect's App Privacy answers with them.
test('the iOS privacy manifest declares the data PRIVACY.md section 9 tells Apple is collected, as it says, and no tracking', () => {
  const manifest = privacyManifest()
  assert.deepEqual(Object.keys(manifest).sort(), ['NSPrivacyAccessedAPITypes', 'NSPrivacyCollectedDataTypes', 'NSPrivacyTracking', 'NSPrivacyTrackingDomains'])
  assert.equal(manifest.NSPrivacyTracking, false)
  assert.deepEqual(manifest.NSPrivacyTrackingDomains, [])

  const privacy = read('docs/operations/PRIVACY.md')
  const apple = privacy.slice(privacy.indexOf('**Apple App Privacy**'), privacy.indexOf('**Google Play Data safety:**'))
  const rows = apple.split('\n').filter((line) => /^\| [A-Z]/.test(line) && !line.startsWith('| Data type |'))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))
  assert.ok(rows.length >= 5, `the Apple table was read: ${rows.length} rows`)
  assert.deepEqual([...new Set(rows.map(([, collected]) => collected))].sort(), ['No', 'Yes'], 'each row says Yes or No')

  const answered = rows.filter(([, collected]) => collected === 'Yes').map(([type, , linked, tracking, purpose]) => {
    const known = APPLE_DATA_TYPES.filter(([words]) => type!.startsWith(words))
    assert.equal(known.length, 1, `one Apple data type for the row "${type}"`)
    assert.ok(purpose! in APPLE_PURPOSES, `the purpose of "${type}" has an Apple identifier here: ${purpose}`)
    return {
      NSPrivacyCollectedDataType: known[0]![1],
      NSPrivacyCollectedDataTypeLinked: linked === 'Yes',
      NSPrivacyCollectedDataTypeTracking: tracking === 'Yes',
      NSPrivacyCollectedDataTypePurposes: [APPLE_PURPOSES[purpose!]!],
    }
  })
  const byType = (entries: PlistValue) => [...(entries as Array<{ NSPrivacyCollectedDataType: string }>)]
    .sort((a, b) => a.NSPrivacyCollectedDataType.localeCompare(b.NSPrivacyCollectedDataType))
  assert.deepEqual(byType(manifest.NSPrivacyCollectedDataTypes!), byType(answered))
  assert.ok(answered.every((entry) => !entry.NSPrivacyCollectedDataTypeTracking), 'nothing is used for tracking')
})

// Pin the operator-hosted release profile separately from the documentation comparison above.
test('the iOS privacy manifest declares the twelve data types in the proposed operator-hosted profile', () => {
  const declared = (privacyManifest().NSPrivacyCollectedDataTypes as Array<{ NSPrivacyCollectedDataType: string }>)
    .map((entry) => entry.NSPrivacyCollectedDataType.replace('NSPrivacyCollectedDataType', ''))
  assert.deepEqual(declared.sort(), [
    'AudioData', 'CoarseLocation', 'EmailAddress', 'EnvironmentScanning', 'Name', 'OtherDataTypes', 'OtherDiagnosticData',
    'OtherUserContent', 'PhotosorVideos', 'PhysicalAddress', 'PreciseLocation', 'UserID',
  ])
})

test("the iOS privacy manifest's required-reason APIs are the splat solve's, as PRIVACY.md section 9 lists them", () => {
  assert.deepEqual(privacyManifest().NSPrivacyAccessedAPITypes, [
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
  ])
  const privacy = read('docs/operations/PRIVACY.md').replace(/\s+/g, ' ')
  assert.match(privacy, /system boot time 35F9\.1, file timestamps C617\.1, disk space E174\.1/)
})

test('the iOS prompts explain local QR reading, optional depth, geocoding, voice notes and sound on upload', () => {
  const info = parsePlist(read('mobile/ios/App/App/Info.plist')) as { [key: string]: PlistValue }
  assert.match(String(info.NSCameraUsageDescription), /QR.*on this device.*LiDAR.*depth points.*server/i)
  assert.match(String(info.NSLocationWhenInUseUsageDescription), /server.*if you agree.*rounded to about 11 m.*OpenCage/i)
  // Everything in the app that records sound: Quick capture's Voice (src/ui/fp/observation-media.ts), and a video the person
  // records in the file picker. A new use belongs in the prompt, and in PRIVACY.md sections 2, 8 and 9.
  const microphone = String(info.NSMicrophoneUsageDescription)
  for (const use of [/voice notes in Quick capture/, /videos you record can include sound/, /when you send.*server/i]) assert.match(microphone, use)
  const privacy = read('docs/operations/PRIVACY.md').replace(/\s+/g, ' ')
  assert.match(privacy, /The microphone prompt describes voice notes in Quick capture and sound in recorded videos\./)
  assert.match(privacy, / ### Quick capture .*a voice note: at most 45 seconds, recorded with the microphone once the person taps \*\*Voice\*\*/, 'what it sends')
  assert.match(privacy, /\| Audio data \([^|]*voice notes in Quick capture\) \|/, 'the App Store answers')
})

// ── No motion prompt on iOS ──────────────────────────────────────────────────

const CAPACITOR_IOS = 'mobile/node_modules/@capacitor/ios'
/** The native sources of Capacitor and of the three plugins the app links from mobile/node_modules (CapApp-SPM's Package.swift). */
const CAPACITOR_NATIVE = [`${CAPACITOR_IOS}/Capacitor`, `${CAPACITOR_IOS}/CapacitorCordova`, 'mobile/node_modules/@capacitor/app/ios', 'mobile/node_modules/@capacitor/browser/ios', 'mobile/node_modules/@capacitor/share/ios']

/** The Swift and Objective-C files under `dir`, from the repo root. A hidden folder, such as SwiftPM's .build, is not the app's. */
function nativeSources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return entry.name.startsWith('.') ? [] : nativeSources(path)
    return /\.(?:swift|m|h)$/.test(entry.name) ? [path] : []
  })
}

/**
 * Core Motion: an import of it on a line that is not a comment (Swift's `import`, with or without attributes, and Objective-C's
 * `@import` and `#import <CoreMotion/…>`), or one of its classes that read motion.
 */
const CORE_MOTION = /^[^\n/]*\bimport\b[^\n]*\bCoreMotion\b|\bCM(?:MotionManager|MotionActivityManager|Pedometer|Altimeter|HeadphoneMotionManager)\b/m

// docs/targets/ios.md (Run, step 2), mobile/README.md (iOS purpose strings, and Not done) and docs/testing/DEVICE_TEST_KIT.md (the
// iPhone's step 4) say no motion prompt comes on iOS, so the Info.plist motion string is never shown. That holds while Capacitor's
// web view answers WebKit's motion request itself (the next test) and no native code reads Core Motion. A Capacitor bump fails
// this test on purpose: read WebViewDelegationHandler.swift again, then those docs, and only then the version here.
test("the iOS app links Capacitor 8.6.0, and none of its own native code uses Core Motion or takes WebKit's motion request from Capacitor", () => {
  assert.match(
    read('mobile/ios/App/CapApp-SPM/Package.swift'),
    /\.package\(url: "https:\/\/github\.com\/ionic-team\/capacitor-swift-pm\.git", exact: "8\.6\.0"\)/,
    'the Capacitor the app is built with',
  )
  const lock = JSON.parse(read('mobile/package-lock.json')) as { packages: Record<string, { version?: string }> }
  assert.equal(lock.packages['node_modules/@capacitor/ios']?.version, '8.6.0', 'the Capacitor whose sources the next test reads')

  const own = [...nativeSources('mobile/ios/App/App'), ...nativeSources('mobile/ios/SplatKit')]
  for (const file of ['mobile/ios/App/App/ScanBridgeViewController.swift', 'mobile/ios/App/App/ScanARPlugin.swift', 'mobile/ios/SplatKit/Sources/Capture/ARKitCaptureSession.swift']) {
    assert.ok(own.includes(file), `the app's sources were read: ${file}`)
  }
  assert.deepEqual(
    own.filter((path) => CORE_MOTION.test(read(path))),
    [],
    "the docs say no native code uses Core Motion: its activity, pedometer and altimeter data come with a prompt that shows the Info.plist string",
  )
  assert.deepEqual(
    own.filter((path) => /\buiDelegate\s*=|requestDeviceOrientationAndMotionPermission/.test(read(path))),
    [],
    "WebKit's motion request stays with Capacitor's delegate",
  )
})

const capacitorMissing = CAPACITOR_NATIVE.filter((dir) => !existsSync(join(ROOT, dir)))

test("Capacitor's web view grants WebKit's request for device orientation and motion without a prompt, and nothing it links uses Core Motion", {
  skip: capacitorMissing.length ? `not installed: ${capacitorMissing.join(', ')} (run npm ci in mobile/)` : false,
}, () => {
  assert.equal((JSON.parse(read(`${CAPACITOR_IOS}/package.json`)) as { version?: string }).version, '8.6.0')
  const handler = read(`${CAPACITOR_IOS}/Capacitor/Capacitor/WebViewDelegationHandler.swift`)
  const at = handler.indexOf('requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,')
  assert.ok(at > 0, 'WebViewDelegationHandler answers the request')
  assert.match(handler.slice(at, handler.indexOf('\n    }\n', at)), /\) \{\s*decisionHandler\(\.grant\)$/, 'with a grant, and nothing else')
  assert.match(
    read(`${CAPACITOR_IOS}/Capacitor/Capacitor/CAPBridgeViewController.swift`),
    /\baWebView\.uiDelegate = delegationHandler\b/,
    "and the handler is the web view's UI delegate, which WebKit asks",
  )
  const linked = CAPACITOR_NATIVE.flatMap(nativeSources)
  for (const file of [`${CAPACITOR_IOS}/Capacitor/Capacitor/WebViewDelegationHandler.swift`, 'mobile/node_modules/@capacitor/app/ios/Sources/AppPlugin/AppPlugin.swift', 'mobile/node_modules/@capacitor/browser/ios/Sources/BrowserPlugin/BrowserPlugin.swift', 'mobile/node_modules/@capacitor/share/ios/Sources/SharePlugin/SharePlugin.swift']) {
    assert.ok(linked.includes(file), `Capacitor's sources were read: ${file}`)
  }
  assert.deepEqual(linked.filter((path) => CORE_MOTION.test(read(path))), [])
})

// ── The encryption export question ───────────────────────────────────────────

/**
 * Cryptography in native code: an import of a cryptography library on a line that is not a comment (CryptoKit, swift-crypto's
 * Crypto, CommonCrypto, CryptoSwift, OpenSSL, libsodium), or a call that encrypts with CommonCrypto or a Security key. The
 * Keychain is not on the list: it is the system's own encryption.
 */
const NATIVE_CRYPTOGRAPHY = /^[^\n/]*(?:\bimport\b|#include\b)[^\n/]*\b(?:CryptoKit|Crypto|CommonCrypto|CryptoSwift|OpenSSL|openssl|Sodium|sodium)\b|\bCCCrypt\w*\s*\(|\bSecKey(?:CreateEncryptedData|CreateDecryptedData|Encrypt|Decrypt)\b/m

/** The page's own TypeScript and JavaScript under `dir`, from the repo root. */
function pageSources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return pageSources(path)
    return /\.(?:ts|js|mjs)$/.test(entry.name) ? [path] : []
  })
}

// Record the declared setting and actual call sites separately. The release owner
// must review the system CryptoKit use in docs/targets/ios.md before submission.
test('iOS encryption inventory covers native delivery and local whole-home records', () => {
  const info = parsePlist(read('mobile/ios/App/App/Info.plist')) as { [key: string]: PlistValue }
  assert.equal(info.ITSAppUsesNonExemptEncryption, false, 'review any changed declaration with the release owner')

  const own = [...nativeSources('mobile/ios/App/App'), ...nativeSources('mobile/ios/SplatKit')]
  assert.ok(own.includes('mobile/ios/App/App/ScanARPlugin.swift'), "the app's native sources were read")
  const packet = 'mobile/ios/App/App/FieldDeliveryPacket.swift'
  const plugin = 'mobile/ios/App/App/ScanDeliveryPlugin.swift'
  assert.deepEqual(own.filter((path) => NATIVE_CRYPTOGRAPHY.test(read(path))).sort(), [packet, plugin])
  for (const path of [packet, plugin]) {
    const text = read(path)
    assert.match(text, /^import CryptoKit$/m)
    assert.doesNotMatch(text.replace(/^import CryptoKit$/m, ''), NATIVE_CRYPTOGRAPHY)
    assert.doesNotMatch(text, /\b(?:ChaChaPoly|SwiftCrypto|CryptoSwift|HPKE)\b/)
  }
  assert.deepEqual(read(packet).match(/\bAES\.\w+\.\w+/g), ['AES.GCM.seal', 'AES.GCM.SealedBox', 'AES.GCM.open'])
  assert.doesNotMatch(read(plugin), /\bAES\b/)
  assert.match(read(plugin), /SymmetricKey\(size: \.bits256\)/)

  const page = [...pageSources('src'), ...readdirSync(ROOT).filter((name) => name.endsWith('.html'))]
  const webCrypto = page.flatMap((path) => [...read(path).matchAll(/\bsubtle\s*\.\s*(\w+)/g)].map((m) => `${path}: ${m[1]}`))
  assert.ok(webCrypto.length > 0, 'the WebCrypto calls were found (the sign-in hashes its PKCE verifier)')
  const vault = 'src/scene/home-vault.ts'
  assert.deepEqual(webCrypto.filter((use) => !use.endsWith(': digest')).sort(), [
    vault + ': decrypt', vault + ': encrypt', vault + ': generateKey',
  ], 'only the local home checkpoint module uses WebCrypto beyond hashing')
  const script = read(vault)
  assert.match(script, /subtle\.generateKey\(\{ name: 'AES-GCM', length: 256 \}, false, \['encrypt', 'decrypt'\]\)/)
  assert.equal(script.match(/name: 'AES-GCM', iv, additionalData: context\((?:slot|row)\)/g)?.length, 2)
  assert.match(script, /crypto\.getRandomValues\(new Uint8Array\(12\)\)/)
})

test('the Capacitor the app links has no cryptography but the SHA-256 hash of its app id', {
  skip: capacitorMissing.length ? `not installed: ${capacitorMissing.join(', ')} (run npm ci in mobile/)` : false,
}, () => {
  const appUUID = `${CAPACITOR_IOS}/Capacitor/Capacitor/AppUUID.swift`
  assert.deepEqual(CAPACITOR_NATIVE.flatMap(nativeSources).filter((path) => NATIVE_CRYPTOGRAPHY.test(read(path))), [appUUID], 'one file imports CommonCrypto')
  assert.deepEqual([...new Set(read(appUUID).match(/\bCC_\w+/g))].sort(), ['CC_LONG', 'CC_SHA256', 'CC_SHA256_DIGEST_LENGTH'], 'to hash, which is not encryption')
})

// scripts/device-preflight.mjs fails without any of these. The motion string stays although no motion prompt comes (above).
test('Info.plist keeps the purpose strings device:preflight checks, the motion one included', () => {
  const info = parsePlist(read('mobile/ios/App/App/Info.plist')) as { [key: string]: PlistValue }
  const preflight = read('scripts/device-preflight.mjs')
  for (const key of ['NSCameraUsageDescription', 'NSLocationWhenInUseUsageDescription', 'NSMicrophoneUsageDescription', 'NSPhotoLibraryAddUsageDescription', 'NSMotionUsageDescription']) {
    assert.ok(preflight.includes(`'${key}'`), `device:preflight checks ${key}`)
    const purpose = info[key]
    assert.ok(typeof purpose === 'string' && purpose.trim().length > 0, `${key} is in Info.plist, with words`)
  }
})

// The Video page's picker takes video/* (src/ui/fp/upload-page.ts) and iOS offers "Take Photo or Video" there. A recorded video has
// sound, so iOS needs this string, and ends an app that has none (not run on a device).
test('the Video page\'s picker can record a video, so Info.plist says why the microphone is used', () => {
  assert.match(read('src/ui/fp/upload-page.ts'), /UPLOAD_ACCEPT[^=]*= \{ video: 'video\/\*'/)
  const info = parsePlist(read('mobile/ios/App/App/Info.plist')) as { [key: string]: PlistValue }
  const purpose = info['NSMicrophoneUsageDescription']
  assert.ok(typeof purpose === 'string' && /microphone|sound/i.test(purpose), 'NSMicrophoneUsageDescription is in Info.plist, saying why')
})

// Its message for a missing string said the app crashes on "that permission prompt", the motion string's included.
test("device:preflight's reason for the motion string names no prompt that shows it", () => {
  const preflight = read('scripts/device-preflight.mjs')
  const motion = /\['NSMotionUsageDescription', "([^"]+)"\]/.exec(preflight)?.[1]
  assert.ok(motion, 'the motion string has a reason of its own')
  assert.match(motion, /^no prompt\b/)
  assert.doesNotMatch(preflight, /crashes on that permission prompt/)
})

// docs/targets/android-arcore.md (Run, step 3) and docs/testing/DEVICE_TEST_KIT.md (the Android phone's step 4) say no motion
// prompt comes in the Android app: it asks for no permission but these, and the page asks for motion only where the browser
// offers requestPermission. Android's WebView offers it too since Chromium added it (seen in 158) and answers "granted"
// with no prompt, so the first run doesn't speak of one there (motionAsked, src/ui/fp/first-run.ts).
test('the Android app asks for no motion permission, and the page asks for motion only where requestPermission exists', () => {
  // Every permission the manifest asks for, in any form (uses-permission-sdk-23, attributes in any order), comments aside.
  const manifest = read('mobile/android/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '')
  assert.deepEqual([...manifest.matchAll(/<uses-permission[\w-]*\b[^>]*\bandroid:name="([^"]+)"/g)].map((m) => m[1]).sort(),
    ['android.permission.ACCESS_COARSE_LOCATION', 'android.permission.ACCESS_FINE_LOCATION', 'android.permission.ACCESS_NETWORK_STATE', 'android.permission.CAMERA', 'android.permission.INTERNET', 'android.permission.MODIFY_AUDIO_SETTINGS', 'android.permission.RECORD_AUDIO'])
  assert.match(manifest, /android:name="android.hardware.microphone" android:required="false"/)
  const main = read('src/main.ts')
  for (const event of ['DeviceOrientationEvent', 'DeviceMotionEvent']) {
    assert.ok(main.includes(`(${event} as unknown as PermAPI).requestPermission?.()`), `${event}'s request is made only where it exists`)
  }
  // And no other request, guarded or not, outside comments.
  const code = main.split('\n').filter((line) => !/^\s*(\/\/|\*)/.test(line)).join('\n')
  assert.deepEqual([...code.matchAll(/\brequestPermission(\?\.)?\(/g)].map((m) => m[1] ?? 'unguarded'), ['?.', '?.'])
})

// Quick capture's Voice records in the page. On a phone, Android's WebView opens the microphone only for an app that holds
// both permissions (Chromium's AudioManagerAndroid.java). Without MODIFY_AUDIO_SETTINGS the person allows the microphone and
// the recording still can't start. Android grants that one at install and asks nothing, so no Java here requests it.
test('the Android app holds both permissions its WebView needs to record a voice note', () => {
  assert.match(read('src/ui/fp/observation-media.ts'), /getUserMedia\(\{ audio: true, video: false \}\)/)
  const manifest = read('mobile/android/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '')
  for (const name of ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS']) {
    assert.ok(manifest.includes(`<uses-permission android:name="android.permission.${name}" />`), name)
  }
})

test('Android dictation requires another tap after granting permission, including a late grant', () => {
  const source = read('mobile/android/app/src/main/java/com/companionintelligence/scan/ScanDictationPlugin.java')
  const permission = source.slice(source.indexOf('@PermissionCallback'), source.indexOf('private void begin'))
  assert.match(permission, /call == null \|\| pending != call/)
  assert.match(permission, /put\("enabled", true\)/)
  assert.doesNotMatch(permission, /\bbegin\(|startListening\(/)
  assert.match(source, /SpeechRecognizer\.createOnDeviceSpeechRecognizer\(/)
  assert.doesNotMatch(source, /SpeechRecognizer\.createSpeechRecognizer\(/)
})

// Capacitor 8's BridgeWebChromeClient keeps one listener for every permission question the WebView asks. A page that asked
// for location and the camera at once had the location answer grant the camera a second time, which closed the app. The app's
// own client puts the questions to Android in turn; its queue's JVM tests are app/src/test's WebPermissionQueueTest.
test('the Android app answers the WebView\'s permission questions with its own client, never Capacitor\'s shared listener', () => {
  const dir = 'mobile/android/app/src/main/java/com/companionintelligence/scan/'
  const activity = read(dir + 'MainActivity.java')
  const created = activity.indexOf('super.onCreate(savedInstanceState);')
  const installed = activity.indexOf('setWebChromeClient(new ScanWebChromeClient(bridge))')
  assert.ok(created > 0 && installed > created, 'the client replaces Capacitor\'s once the bridge exists')
  const client = read(dir + 'ScanWebChromeClient.java')
  assert.match(client, /public class ScanWebChromeClient extends BridgeWebChromeClient/)
  assert.equal(config.server?.hostname ?? 'localhost', 'localhost', 'the bundled host matches WebPermissionPolicy')
  assert.match(client, /request\.getOrigin\(\)/)
  assert.match(client, /if \(!WebPermissionPolicy\.appOrigin\(origin\)\)\s*\{\s*callback\.invoke\(origin, false, false\)/)
  assert.doesNotMatch(client, /request\.grant\(request\.getResources\(/, 'neither grant path passes through unknown resources')
  for (const method of ['onPermissionRequest', 'onGeolocationPermissionsShowPrompt']) {
    assert.match(client, new RegExp(`public void ${method}\\(`), method)
    assert.doesNotMatch(client, new RegExp(`super\\.${method}\\(`), `${method} never reaches Capacitor's shared listener`)
  }
  // Asked for both with approximate location allowed, Android asks to change it to precise, over the walk's camera.
  assert.match(client, /if \(locationEnough\(\)\) \{\s+callback\.invoke\(origin, true, false\);\s+return;/, 'approximate location alone is answered at once, without another question')
  assert.match(client, /queue\.cancel\(request\)/, 'a question the WebView takes back is not answered')
  assert.match(client, /public void onGeolocationPermissionsHidePrompt\(\)[^}]*queue\.cancel\(locationAsked\)/, 'a location question the WebView takes back is not put to Android')
  // WebView 124 doesn't take the old page's location question back when a new page starts. It shows only its first open
  // location question, so a waiting one is answered no there: dropped, it would hold back every later one.
  assert.match(client, /bridge\.addWebViewListener\(new WebViewListener\(\) \{\s+@Override\s+public void onPageStarted\(WebView webView\) \{\s+pageStarted\(\);/, 'a new page ends the old page\'s waiting location question')
  assert.match(client, /private void pageStarted\(\) \{[^}]*queue\.withdraw\(callback\)[^}]*callback\.invoke\(origin, false, false\);/, 'answered no without asking Android, not dropped')
})
