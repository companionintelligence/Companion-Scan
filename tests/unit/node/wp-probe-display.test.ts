/**
 * Scan Probe on a see-through display. Dark pixels add no light there, so the room shows through them: with the platform's
 * default light theme the probe's text could hardly be read (seen on 2026-12-08 in the Android XR glasses emulator).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-probe-display.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

test('Scan Probe draws white text on black', () => {
  const manifest = read('android-xr/probe/src/main/AndroidManifest.xml')
  assert.match(manifest, /<application\b[^>]*\bandroid:theme="@style\/Theme\.ScanProbe"/)

  const themes = read('android-xr/probe/src/main/res/values/themes.xml')
  assert.match(themes, /<style name="Theme\.ScanProbe" parent="android:Theme\.Material\.NoActionBar">/)
  assert.match(themes, /<item name="android:windowBackground">@android:color\/black<\/item>/)
  assert.match(themes, /<item name="android:textColorSecondary">@android:color\/white<\/item>/)
})
