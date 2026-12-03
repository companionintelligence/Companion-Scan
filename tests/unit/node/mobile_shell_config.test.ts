/**
 * The Capacitor shell's configuration (mobile/capacitor.config.ts): HTTPS only,
 * pinch-zoom on in both shells, the bundle from mobile/www, and the app id the
 * native projects build with. Also how each app keeps its session token from
 * reaching another phone through a backup, the iOS app's privacy manifest,
 * which must declare what docs/operations/PRIVACY.md section 9 answers Apple,
 * and why the iOS app shows no motion prompt.
 *
 * Run: npm run test:mobile-config
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import config from '../../../mobile/capacitor.config.ts'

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

test('the bundle is the one scripts build into mobile/www', () => {
  assert.equal(config.webDir, 'www')
})

test('the Android app stays out of backup and device-to-device transfer, which would copy its session token', () => {
  const manifest = read('mobile/android/app/src/main/AndroidManifest.xml')
  const application = manifest.match(/<application\b([^>]*)>/)?.[1] ?? ''
  assert.match(application, /android:allowBackup="false"/, 'Android 11 and earlier')
  assert.match(application, /android:dataExtractionRules="@xml\/data_extraction_rules"/, 'Android 12 and later')
  const rules = read('mobile/android/app/src/main/res/xml/data_extraction_rules.xml').replace(/<!--[\s\S]*?-->/g, '')
  assert.doesNotMatch(rules, /<include\b/, 'nothing is opted back in')
  const domains = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']
  for (const section of ['cloud-backup', 'device-transfer']) {
    const body = rules.match(new RegExp(`<${section}>([\\s\\S]*?)</${section}>`))?.[1]
    assert.ok(body !== undefined, `${section} is configured`)
    const excluded = [...body.matchAll(/<exclude domain="([a-z_]+)" path="\." \/>/g)].map((m) => m[1])
    assert.deepEqual(excluded, domains, `${section}: every domain is excluded whole`)
  }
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

test('the Capacitor app id matches the Android applicationId and the iOS bundle id', () => {
  assert.equal(config.appId, 'com.companionintelligence.scan')
  assert.match(read('mobile/android/app/build.gradle'), /applicationId "com\.companionintelligence\.scan"/)
  assert.match(read('mobile/ios/App/App.xcodeproj/project.pbxproj'), /PRODUCT_BUNDLE_IDENTIFIER = com\.companionintelligence\.scan;/)
})

// ── The iOS privacy manifest ─────────────────────────────────────────────────

type PlistValue = string | boolean | PlistValue[] | { [key: string]: PlistValue }

/**
 * Reads a property list of dict, array, key, string, true and false, which is all a privacy manifest holds. Anything else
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
  ['Precise location', 'NSPrivacyCollectedDataTypePreciseLocation'],
  ['Environment scanning', 'NSPrivacyCollectedDataTypeEnvironmentScanning'],
  ['Other user content', 'NSPrivacyCollectedDataTypeOtherUserContent'],
  ['Other data', 'NSPrivacyCollectedDataTypeOtherDataTypes'],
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

test("the iOS privacy manifest's required-reason APIs are the splat solve's, as PRIVACY.md section 9 lists them", () => {
  assert.deepEqual(privacyManifest().NSPrivacyAccessedAPITypes, [
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
    { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
  ])
  const privacy = read('docs/operations/PRIVACY.md').replace(/\s+/g, ' ')
  assert.match(privacy, /system boot time 35F9\.1, file timestamps C617\.1, disk space E174\.1/)
})

// ── No motion prompt on iOS ──────────────────────────────────────────────────

const CAPACITOR_IOS = 'mobile/node_modules/@capacitor/ios'
/** The native sources of Capacitor and of the two plugins the app links from mobile/node_modules (CapApp-SPM's Package.swift). */
const CAPACITOR_NATIVE = [`${CAPACITOR_IOS}/Capacitor`, `${CAPACITOR_IOS}/CapacitorCordova`, 'mobile/node_modules/@capacitor/app/ios', 'mobile/node_modules/@capacitor/browser/ios']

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
  for (const file of [`${CAPACITOR_IOS}/Capacitor/Capacitor/WebViewDelegationHandler.swift`, 'mobile/node_modules/@capacitor/app/ios/Sources/AppPlugin/AppPlugin.swift', 'mobile/node_modules/@capacitor/browser/ios/Sources/BrowserPlugin/BrowserPlugin.swift']) {
    assert.ok(linked.includes(file), `Capacitor's sources were read: ${file}`)
  }
  assert.deepEqual(linked.filter((path) => CORE_MOTION.test(read(path))), [])
})
