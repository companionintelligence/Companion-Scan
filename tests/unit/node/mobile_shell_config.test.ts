/**
 * The Capacitor shell's configuration (mobile/capacitor.config.ts): HTTPS only,
 * pinch-zoom on in both shells, the bundle from mobile/www, and the app id the
 * native projects build with.
 *
 * Run: npm run test:mobile-config
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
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
