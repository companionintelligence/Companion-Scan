/** JVM tests and assembly run in the manual Android XR job. Also inspect its exact APK asset there. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { ARCORE_NOTICE, ROOT, lockedLibraries } from '../../../scripts/native/third-party-notices.mjs'

const scanner = join(ROOT, 'android-xr/scanner')
const script = readFileSync(join(scanner, 'build.gradle.kts'), 'utf8')
const lock = readFileSync(join(scanner, 'gradle.lockfile'), 'utf8')
const libraries = lockedLibraries(lock)
  .filter((lib: { artifact: string }) => !lib.artifact.endsWith('-bom'))
  .map(({ group, artifact, version }: { group: string; artifact: string; version: string }) =>
    [group, artifact, version].join(':')).sort()

test('Home Space gates the exact reviewed release graph and keeps its notices in the APK', () => {
  assert.match(script, /releaseRuntimeClasspath"[\s\S]*resolutionStrategy\.activateDependencyLocking\(\)/)
  assert.equal(libraries.length, 68)
  assert.equal(new Set(libraries).size, libraries.length)
  const fingerprint = createHash('sha256').update(libraries.join('\n')).digest('hex')
  assert.ok(script.includes('fingerprint == "' + fingerprint + '"'), 'review the changed dependency licences')
  assert.ok(script.includes('variant.sources.assets?.addGeneratedSourceDirectory(scannerNotices'))
  const workflow = readFileSync(join(ROOT, '.github/workflows/quest-build.yml'), 'utf8')
  assert.match(workflow, /:scanner:dependencies --configuration releaseRuntimeClasspath --write-locks[\s\S]*?git diff --exit-code -- scanner\/gradle.lockfile/)
  assert.match(workflow, /unzip -p .*scanner-debug\.apk assets\/THIRD-PARTY-NOTICES\.txt[\s\S]*?AURA_NOTICES_FILE=.*node --test .*aura_notices\.test\.ts/)
})

test('the scanner links Google disclosures from Home and reads the notices offline in Settings', () => {
  const activity = readFileSync(join(scanner, 'src/main/java/com/companionintelligence/scan/aura/ScanActivity.kt'), 'utf8')
  assert.ok(activity.replace(/<\/?a(?: href="[^"]*")?>/g, '').includes(ARCORE_NOTICE.split('\n')[0]))
  for (const url of ['https://play.google.com/store/apps/details?id=com.google.ar.core',
    'https://policies.google.com/privacy', 'https://policies.google.com/terms']) assert.ok(activity.includes('href="' + url + '"'))
  assert.match(activity, /action\("Third-party notices"\)[\s\S]*?assets.open\("THIRD-PARTY-NOTICES.txt"\)/)
})

if (process.env.AURA_NOTICES_FILE) {
  const notices = readFileSync(process.env.AURA_NOTICES_FILE, 'utf8')
  test('APK lists each release module once and includes the complete ARCore and Apache texts', () => {
    const lines = notices.split(/\r?\n/)
    assert.deepEqual(lines.filter(line => /^[\w.-]+:[\w.-]+:[\w.-]+$/.test(line)).sort(), libraries)
    assert.ok(notices.includes('Copyright LifeScope INC, DBA Companion Intelligence (https://ci.computer)'))
    assert.ok(notices.includes('https://polyformproject.org/licenses/noncommercial/1.0.0'))
    const apache = notices.indexOf('\nApache License 2.0\n')
    assert.ok(apache > 0)
    assert.ok(notices.slice(0, apache).includes('com.google.ar:core:'))
    assert.ok(notices.slice(apache).includes('com.google.ar:impress:'))
    assert.ok(notices.slice(0, apache).includes(readFileSync(join(ROOT, 'scripts/native/licence-texts/arcore-additional-terms.txt'), 'utf8').trim()))
    assert.ok(notices.slice(apache).includes(readFileSync(join(ROOT, 'meta/app/src/main/cpp/third_party/openxr/LICENSE'), 'utf8').trim()))
  })
}
