/**
 * What a native release depends on in the repository: one version across the desktop and Android
 * apps (scripts/native/check-versions.mjs), and an Android release build that is signed only from
 * the environment or the git-ignored keystore.properties, and is never debuggable. Also the test
 * steps of the workflows, Server CI's pipeline smoke test among them.
 *
 * Run: npm run test:native-release
 */
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { androidVersionCode, apkVersionProblems, auraVersionCode, appVersions, iosBuildNumber, questVersionCode, versionProblems } from '../../../scripts/native/check-versions.mjs'
import { runStep, stepScript } from './support/workflow-steps.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const releaseVersion = '0.2.11'
const releaseBuild = 45
const releaseTag = 'v' + releaseVersion
const badging = (suffix = '') => `package: name='com.companionintelligence.scan${suffix}' versionCode='${releaseBuild}' versionName='${releaseVersion}' compileSdkVersion='36'`

test('server, desktop, Android, Quest, Aura, iOS and diagnostics agree on the release version and build', () => {
  const versions = appVersions()
  for (const [file, version] of Object.entries(versions)) assert.equal(version, releaseVersion, file)
  assert.equal(androidVersionCode(), releaseBuild)
  assert.equal(questVersionCode(), androidVersionCode())
  assert.equal(auraVersionCode(), androidVersionCode())
  assert.equal(iosBuildNumber(), androidVersionCode())
  assert.deepEqual(versionProblems(), [])
})

test('a release tag must be v and the apps\' version, with no suffix the MSI installer would refuse', () => {
  assert.deepEqual(versionProblems(releaseTag), [])
  assert.match(versionProblems('v0.0.0').join(), /does not match the apps' version/)
  assert.match(versionProblems('0.2.0').join(), /is not v and a plain x\.y\.z version/)
  assert.match(versionProblems('v0.2.0-alpha.1').join(), /is not v and a plain x\.y\.z version/)
})

test('the preflight rejects a stale artifact source even if every other file agrees', () => {
  const ios = 'mobile/ios/App/App.xcodeproj/project.pbxproj'
  const quest = 'meta/app/build.gradle.kts'
  const aura = 'android-xr/scanner/build.gradle.kts'
  const drift = (file: string, pattern: RegExp, change: string) =>
    versionProblems(undefined, (path: string) => path === file ? read(path).replace(pattern, change) : read(path)).join()
  assert.match(drift(quest, /versionName = "[^"]+"/, 'versionName = "0.1.1"'), /meta\/app\/build.gradle.kts/)
  assert.match(drift(quest, /versionCode = \d+/, 'versionCode = 1'), /Quest versionCode/)
  assert.match(drift(aura, /versionCode = \d+/, 'versionCode = 4'), /Aura versionCode/)
  assert.match(drift(aura, /versionName = "[^"]+"/, 'versionName = "0.1.1"'), /android-xr\/scanner\/build.gradle.kts/)
  assert.match(drift(ios, /MARKETING_VERSION = [^;]+;/, ''), /MARKETING_VERSION/)
  assert.match(drift(ios, /CURRENT_PROJECT_VERSION = \d+;/, ''), /CURRENT_PROJECT_VERSION/)
  assert.match(drift(ios, /CURRENT_PROJECT_VERSION = \d+;/, 'CURRENT_PROJECT_VERSION = 1;'), /CURRENT_PROJECT_VERSION/)
  assert.match(drift('src/shared/diagnostics.ts', /VITE_SCAN_RELEASE [^)]*/, "VITE_SCAN_RELEASE ?? '0.0.0'"), /diagnostics.ts/)
  assert.match(drift('package.json', /"version": "[^"]+"/, '"version": "0.0.0"'), /package.json/)
  for (const app of ['', 'desktop', 'mobile']) {
    const lock = app ? app + '/package-lock.json' : 'package-lock.json'
    assert.match(drift(lock, /"version": "[^"]+"/, '"version": "0.0.0"'), /package-lock.json/)
    assert.match(drift(lock, /(""\s*:\s*\{[^}]+?"version": )"[^"]+"/, '$1"0.0.0"'), /root package/)
  }
})

test('the preflight CLI never silently skips a requested tag check', () => {
  const script = join(ROOT, 'scripts/native/check-versions.mjs')
  for (const args of [['v0.0.0'], ['--tag'], ['--tag', 'v0.0.0'], ['--tag', releaseTag, 'extra']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, /Usage:|does not match/)
  }
})

test('APK verification covers each Android ID, rejects stale and debug packages and only needs that Gradle project', () => {
  for (const [variant, suffix] of [['phone', ''], ['headset', '.webxr'], ['8thwall', '.eighthwall'], ['quest', '.quest'], ['aura', '.aura']] as const) {
    const source = (path: string) => {
      assert.equal(path, variant === 'quest' ? 'meta/app/build.gradle.kts' : variant === 'aura' ? 'android-xr/scanner/build.gradle.kts' : 'mobile/android/app/build.gradle')
      return read(path)
    }
    const badge = badging(suffix)
    const check = (text: string) => apkVersionProblems(variant, text, source).join()
    assert.equal(check(badge), '')
    assert.match(check(badge.replace('scan', 'scan.other')), /package/)
    assert.match(check(badge.replace(`versionCode='${releaseBuild}'`, "versionCode='1'")), /versionCode/)
    assert.match(check(badge.replace(releaseVersion, '0.0.0')), /versionName/)
    assert.match(check(badge + '\napplication-debuggable'), /debuggable/)
    assert.match(check(badge + '\n' + badge), /one package line/)
    assert.match(check(''), /one package line/)
  }
  assert.match(apkVersionProblems('unknown', '').join(), /unknown Android variant/)
})

test('the badging CLI checks the built artifact and fails a phone packaged for the headset channel', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-badging-'))
  try {
    const file = join(dir, 'badging.txt')
    writeFileSync(file, badging())
    const run = (variant: string) => spawnSync(process.execPath,
      [join(ROOT, 'scripts/native/check-versions.mjs'), '--badging', variant, file], { encoding: 'utf8' })
    assert.equal(run('phone').status, 0)
    const wrong = run('headset')
    assert.equal(wrong.status, 1)
    assert.match(wrong.stderr, /expected package .*\.webxr/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('release jobs compare aapt2 output against the version and target before staging an APK', () => {
  const check = 'node scripts/native/check-versions.mjs --badging '
  for (const [file, variant] of [['android-release', '"$VARIANT"'], ['native-release', 'phone']]) {
    const workflow = read(`.github/workflows/${file}.yml`)
    const dump = workflow.indexOf('dump badging "$apk" > badging.txt')
    assert.ok(dump >= 0 && workflow.indexOf(check + variant + ' badging.txt') > dump, file)
  }
})

test('the Android release build signs only from the environment or keystore.properties, all or nothing', () => {
  const gradle = read('mobile/android/app/build.gradle')
  for (const name of ['ANDROID_SIGNING_STORE_FILE', 'ANDROID_SIGNING_STORE_PASSWORD', 'ANDROID_SIGNING_KEY_ALIAS', 'ANDROID_SIGNING_KEY_PASSWORD']) {
    assert.ok(gradle.includes(`'${name}'`), name)
  }
  assert.match(gradle, /rootProject\.file\('keystore\.properties'\)/, 'the local path still works')
  assert.match(gradle, /throw new GradleException\("Release signing from the environment is incomplete/, 'half a configuration fails loudly')
  assert.match(gradle, /if \(releaseSigning\) \{\s*signingConfig signingConfigs\.release/, 'the config applies only when set')
  assert.doesNotMatch(gradle, /storePassword\s+['"][^'"]+['"]/, 'no password in the file')
  assert.match(read('mobile/.gitignore'), /^android\/keystore\.properties$/m)
  assert.match(read('mobile/.gitignore'), /^\*\.jks$/m)
})

test('the Android release build is not debuggable', () => {
  const release = read('mobile/android/app/build.gradle').match(/buildTypes \{\s*release \{([\s\S]*?)\n {8}\}/)?.[1] ?? ''
  assert.match(release, /debuggable false/)
  assert.doesNotMatch(read('mobile/android/app/src/main/AndroidManifest.xml'), /android:debuggable/)
})

// ── The release itself: file names, notes, and the workflow that publishes them ─────────────

test('release files are named for their platform, and the APK for how it is signed', async () => {
  const { assetName, SIGNING_MODES } = await import('../../../scripts/native/release-notes.mjs')
  assert.deepEqual(SIGNING_MODES, ['keystore', 'throwaway', 'skip'])
  assert.equal(assetName('windows-setup', '0.2.0'), 'companion-scan_0.2.0_windows-x64-setup.exe')
  assert.equal(assetName('macos-dmg', '0.2.0'), 'companion-scan_0.2.0_macos-universal.dmg')
  assert.deepEqual(SIGNING_MODES.map((mode: string) => assetName('android-apk', '0.2.0', mode)), [
    'companion-scan_0.2.0_android-release-key.apk',
    'companion-scan_0.2.0_android-throwaway-key.apk',
    'companion-scan_0.2.0_android-unsigned.apk',
  ])
  assert.throws(() => assetName('android-apk', '0.2.0', 'auto'), /unknown signing mode/, 'auto is resolved before naming')
})

test('the notes say everything the release policy asks, whatever signed the APK', async () => {
  const { releaseNotes, SIGNING_MODES } = await import('../../../scripts/native/release-notes.mjs')
  for (const signing of SIGNING_MODES) {
    const notes: string = releaseNotes({ version: '0.2.0', signing, cert: 'ab'.repeat(32), commit: 'deadbeef' })
    assert.doesNotMatch(notes, /\{\{/, `${signing}: every placeholder filled`)
    const policy: Array<[RegExp, string]> = [
      [/GitHub pre-release[\s\S]*Check availability in each store separately/, 'separate the download from a store release'],
      [/SmartScreen[\s\S]*More info\*\*, then \*\*Run anyway/, 'SmartScreen'],
      [/right-click \(or Control-click\)[\s\S]*\*\*Open\*\*[\s\S]*Open Anyway/, 'macOS Open and Open Anyway'],
      [/sudo apt install \.\/companion-scan_0\.2\.0_linux-amd64\.deb/, 'deb'],
      [/sudo dnf install \.\/companion-scan_0\.2\.0_linux-x86_64\.rpm/, 'rpm'],
      [/allow installs from the browser or file manager/, 'Android sideloading'],
      [/signed with a different key, uninstall this one first/, 'a differently signed build needs an uninstall'],
      [/need a compatible Scan server[\s\S]*docs\/operations\/COMPANION_HUB\.md/, 'the user\'s own Scan server, with the Hub docs'],
      [/AR capture in the Android app has been tried on one phone/, 'AR tried on one phone only'],
      [/desktop app is the editor and viewer only/, 'desktop is the editor and viewer'],
    ]
    for (const [pattern, what] of policy) assert.match(notes, pattern, `${signing}: ${what}`)
  }
})

test('the notes name every app that carries the 8th Wall engine', async () => {
  const { releaseNotes } = await import('../../../scripts/native/release-notes.mjs')
  const { shipsEngine } = await import('../../../scripts/native/build-web.mjs')
  assert.ok(shipsEngine('mobile') && shipsEngine('desktop'), 'the desktop app carries it in the scanner it serves to phones')
  const notes: string = releaseNotes({ version: '0.2.0', signing: 'keystore', commit: 'deadbeef' })
  assert.match(notes, /The Android app and the desktop app include the Niantic Spatial XR Engine \(8th Wall\)[^.]*XR Engine License Agreement/)
  assert.doesNotMatch(notes, /desktop app does not include/)
})

test('the release workflow: manual only, every build first, gh and no release action', () => {
  const wf = read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n')
  assert.match(wf, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n[\s\S]*?required: true/m)
  assert.match(wf, /android_signing:[\s\S]*?default: auto[\s\S]*?options:\n {10}- auto\n {10}- keystore\n {10}- throwaway\n {10}- skip\n/)
  assert.doesNotMatch(wf, /^ {2}(push|pull_request|schedule|release):/m, 'nothing but a dispatch starts it')
  assert.match(wf, /publish:\n[\s\S]*?needs: \[prepare, desktop, android\]/)
  assert.match(wf, /gh release create "\$TAG" out\/\*[\s\S]*?--prerelease[\s\S]*?--notes-file notes\.md/)
  const uses = [...wf.matchAll(/uses: (\S+)/g)].map((m) => m[1]!)
  assert.ok(uses.length > 0)
  for (const action of uses) assert.match(action, /^actions\/[\w-]+@[0-9a-f]{40}$/, `${action}: GitHub's own actions only, pinned to a commit`)
  const publicDsn = '  VITE_SENTRY_DSN: ${{ vars.SENTRY_DSN }}'
  assert.ok(wf.split('\n').includes(publicDsn), 'the optional public ingest DSN comes from the repository variable')
  assert.doesNotMatch(wf.replace(publicDsn, ''), /VITE_API_BASE|VITE_[A-Z0-9_]+\s*[:=]/, 'no server address or other VITE_ value is built in')
  const secretLines = wf.split('\n').filter((line) => line.includes('secrets.'))
  assert.equal(secretLines.length, 8, 'the four release-key secrets, whether each is set and its value, and nothing else')
  assert.ok(secretLines.every((line) => /\$\{\{ [^}]*\bsecrets\.ANDROID_KEY(STORE_BASE64|STORE_PASSWORD|_ALIAS|_PASSWORD)\b/.test(line)))
  assert.match(wf, /trap 'rm -f "\$keystore"' EXIT/, 'the keystore file is deleted when the step ends')
  assert.match(wf, /keytool -genkeypair/, 'a throwaway key is made in the job')
})

/** Each job's text under jobs:, by its id, in file order. */
function workflowJobs(wf: string): Record<string, string> {
  const jobs = wf.split(/^jobs:\n/m)[1] ?? ''
  return Object.fromEntries(jobs.split(/^ {2}(?=[\w-]+:\n)/m).filter(Boolean).map((job) => [job.slice(0, job.indexOf(':')), job]))
}

test('only the publish job can write, and no checkout keeps its token for the build code to read', () => {
  const wf = read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n')
  const jobs = workflowJobs(wf)
  assert.deepEqual(Object.keys(jobs), ['prepare', 'desktop', 'android', 'publish'])
  assert.match(wf, /^permissions:\n {2}contents: read\n\n/m, 'every job reads by default')
  assert.match(jobs.publish ?? '', /^ {4}permissions:\n {6}contents: write\n {4}\S/m, 'the publish job writes releases, and asks for nothing more')
  assert.equal(wf.match(/^ *permissions:/gm)?.length, 2, 'no other job sets its own permissions')
  assert.equal(wf.match(/^ +[\w-]+: write$/gm)?.length, 1, 'write is granted once, to the publish job')
  for (const [id, job] of Object.entries(jobs)) {
    const checkouts = [...job.matchAll(/^( +)- uses: actions\/checkout@.*\n((?:\1 {2}.*\n)*)/gm)]
    assert.equal(checkouts.length, 1, `${id}: one checkout`)
    assert.match(checkouts[0]?.[2] ?? '', /^ +with:\n +persist-credentials: false\n/m, `${id}: the checkout leaves no token in .git/config`)
  }
})

test('auto signing takes the release key with all four secrets, a throwaway key with none, and stops with only some', () => {
  const wf = read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n')
  const apk = wf.slice(wf.indexOf('        id: apk\n'), wf.indexOf('      - name: Check the APK'))
  const secrets: Array<[string, string]> = [
    ['KEYSTORE_BASE64', 'ANDROID_KEYSTORE_BASE64'],
    ['KEYSTORE_PASSWORD', 'ANDROID_KEYSTORE_PASSWORD'],
    ['KEY_ALIAS', 'ANDROID_KEY_ALIAS'],
    ['KEY_PASSWORD', 'ANDROID_KEY_PASSWORD'],
  ]
  const used = "(inputs.android_signing == 'keystore' || (inputs.android_signing == 'auto' && inputs.publish))"
  for (const [env, secret] of secrets) {
    assert.ok(apk.includes(`${env}: \${{ ${used} && secrets.${secret} || '' }}`), `${env} is ${secret}, only where it signs`)
    assert.ok(apk.includes(`HAS_${secret}: \${{ secrets.${secret} != '' }}`), `whether ${secret} is set`)
  }
  assert.ok(apk.includes(`for name in ${secrets.map(([, secret]) => secret).join(' ')}; do\n`), 'each of the four is looked at')
  assert.ok(apk.includes('[ "${!flag}" = true ] || missing+=("$name")'), 'an unset secret is named, never its value')
  assert.match(apk, /if \[ "\$mode" = auto \]; then\n +case "\$\{#missing\[@\]\}" in\n +0\) mode=keystore ;;\n +4\) mode=throwaway ;;\n/, 'all four or none decide')
  assert.match(apk, /\n +\*\) echo "::error::android_signing is auto, but only [^\n]*\$\{missing\[\*\]\}[^\n]*"\n +exit 1 ;;\n +esac\n/, 'one to three secrets set stops the run, naming the missing ones')
  assert.match(apk, /keystore\)\n +\[ "\$\{#missing\[@\]\}" -eq 0 \] \|\| \{ echo "::error::[^\n]*"; exit 1; \}/, 'keystore needs all four')
})

test('publishing takes publish on, and a dry run uses the release key only when keystore is chosen by name', () => {
  const wf = read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n')
  assert.match(wf, /\n {6}publish:\n {8}description: [^\n]+\n {8}required: false\n {8}default: false\n {8}type: boolean\n/, 'publish is off unless asked for')
  assert.match(workflowJobs(wf).publish ?? '', /^ {4}if: inputs\.publish\n/m, 'the publish job runs only with publish on')
  const apk = wf.slice(wf.indexOf('        id: apk\n'), wf.indexOf('      - name: Check the APK'))
  assert.ok(apk.includes('PUBLISH: ${{ inputs.publish }}'))
  assert.match(apk, /\n {10}if \[ "\$SIGNING" = auto \] && \[ "\$mode" = keystore \] && \[ "\$PUBLISH" != true \]; then\n {12}mode=throwaway\n/, 'auto in a dry run never uses the release key')
  assert.ok(apk.indexOf('"$SIGNING" = auto ] && [ "$mode" = keystore ]') < apk.indexOf('          case "$mode" in\n'), 'before the key is chosen')
})

/**
 * The step's environment as the runner would fill it from `context`. Its expressions use only inputs, secrets, text,
 * brackets, ||, &&, == and !=, which read the same in JavaScript.
 */
function stepEnv(job: string, name: string, context: { inputs: Record<string, unknown>; secrets: Record<string, string> }): Record<string, string> {
  const step = job.split(/^ {6}- /m).find((text) => text.startsWith(`name: ${name}\n`)) ?? ''
  const lines = (step.match(/^ {8}env:\n((?: {10}.*\n)+)/m)?.[1] ?? '').split('\n').filter((line) => line && !/^ *#/.test(line))
  return Object.fromEntries(lines.map((line) => {
    const [, key, expression] = line.match(/^ {10}(\w+): \$\{\{ (.+) \}\}$/) ?? []
    assert.ok(key && expression, line)
    assert.match(expression.replace(/(inputs|secrets)\.\w+|'\w*'|\|\||&&|[!=]=|[() ]/g, ''), /^$/, expression)
    return [key, String(Function('inputs', 'secrets', `return ${expression}`)(context.inputs, context.secrets))]
  }))
}

test('the release key reaches the step that runs Gradle only in a run that signs with it', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const android = workflowJobs(read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n')).android ?? ''
  const script = stepScript(android, 'Build the release APK')
  const key = {
    ANDROID_KEYSTORE_BASE64: Buffer.from('the release keystore').toString('base64'),
    ANDROID_KEYSTORE_PASSWORD: 'store-password-of-the-release',
    ANDROID_KEY_ALIAS: 'alias-of-the-release',
    ANDROID_KEY_PASSWORD: 'key-password-of-the-release',
  }
  const run = (signing: string, publish: boolean, secrets: Record<string, string>, ref = 'refs/heads/main') => {
    const dir = mkdtempSync(join(tmpdir(), 'apk-step-'))
    try {
      // Stand-ins: keytool makes an empty keystore, and Gradle notes its environment and the keystore it was given.
      const stubs = {
        keytool: '#!/bin/sh\nwhile [ "$1" != -keystore ]; do shift; done\n: > "$2"\n',
        gradlew: '#!/bin/sh\nenv > seen-env\n[ -z "$ANDROID_SIGNING_STORE_FILE" ] || cat "$ANDROID_SIGNING_STORE_FILE" > seen-keystore\n',
      }
      for (const [name, body] of Object.entries(stubs)) {
        writeFileSync(join(dir, name), body)
        chmodSync(join(dir, name), 0o755)
      }
      const env = stepEnv(android, 'Build the release APK', { inputs: { android_signing: signing, publish }, secrets })
      const result = runStep(script, { cwd: dir, env: { ...env, TAG: releaseTag, GITHUB_REF: ref, PATH: `${dir}:${process.env.PATH}` } })
      const seen = (file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : '')
      return { ...result, env, gradle: seen('seen-env'), keystore: seen('seen-keystore'), mode: result.outputs.match(/^mode=(\w+)$/m)?.[1] }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const dry: Array<[string, boolean, string]> = [['auto', false, 'throwaway'], ['throwaway', false, 'throwaway'], ['skip', false, 'skip'], ['throwaway', true, 'throwaway'], ['skip', true, 'skip']]
  for (const [signing, publish, mode] of dry) {
    const what = `${signing}, publish ${publish}`
    const result = run(signing, publish, key)
    assert.equal(result.status, 0, `${what}: ${result.log}`)
    assert.equal(result.mode, mode, what)
    assert.deepEqual(['KEYSTORE_BASE64', 'KEYSTORE_PASSWORD', 'KEY_ALIAS', 'KEY_PASSWORD'].map((name) => result.env[name]), ['', '', '', ''], what)
    for (const value of [...Object.values(key), 'the release keystore']) assert.ok(!(result.gradle + result.keystore).includes(value), `${what}: Gradle does not see the release key`)
  }
  for (const [signing, publish] of [['auto', true], ['keystore', false], ['keystore', true]] as const) {
    const what = `${signing}, publish ${publish}`
    const result = run(signing, publish, key)
    assert.equal(result.status, 0, `${what}: ${result.log}`)
    assert.equal(result.mode, 'keystore', what)
    assert.equal(result.keystore, 'the release keystore', what)
    assert.match(result.gradle, /^ANDROID_SIGNING_KEY_ALIAS=alias-of-the-release$/m, what)
  }
  const none = Object.fromEntries(Object.keys(key).map((name) => [name, '']))
  assert.equal(run('auto', true, none).mode, 'throwaway', 'publishing without a release key')
  // A partly set key stops auto in a dry run too, so that a misnamed secret shows before a run that publishes.
  for (const publish of [false, true]) {
    const partly = run('auto', publish, { ...key, ANDROID_KEY_ALIAS: '' })
    assert.equal(partly.status, 1, partly.log)
    assert.match(partly.log, /::error::android_signing is auto, but only 3 of the four release-key secrets are set \(missing: ANDROID_KEY_ALIAS\)/)
    assert.equal(partly.gradle, '')
  }
  // The release key signs only builds of main, as in android-release.yml: an environment that let another branch in
  // would otherwise hand it to that branch's Gradle build, with no reviewer to stop it.
  for (const [signing, publish] of [['auto', true], ['keystore', false], ['keystore', true]] as const) {
    const what = `${signing}, publish ${publish}, from a branch`
    const branch = run(signing, publish, key, 'refs/heads/feature')
    assert.equal(branch.status, 1, `${what}: ${branch.log}`)
    assert.match(branch.log, /::error::the release key signs only builds of main\. This run is on refs\/heads\/feature:/, what)
    assert.equal(branch.gradle + branch.keystore, '', `${what}: Gradle never runs`)
  }
  for (const [signing, publish, mode] of dry) assert.equal(run(signing, publish, key, 'refs/heads/feature').mode, mode, `${signing}, publish ${publish}, from a branch`)
})

test('the release APK is checked for 16 KB memory pages', () => {
  const wf = read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n')
  const android = workflowJobs(wf).android ?? ''
  assert.match(android, /"\$tools\/zipalign" -c -P 16 -v 4 "\$apk"/)
  assert.match(android, /\n {10}node scripts\/native\/check-page-size\.mjs --expect-libs "\$apk"\n/)
})

test('no git tag may have the name: prepare checks it, and publish again right before gh release create', () => {
  const wf = read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n')
  const jobs = workflowJobs(wf)
  const check = 'git ls-remote --exit-code --tags origin "refs/tags/$TAG" > /dev/null || status=$?'
  for (const id of ['prepare', 'publish']) {
    const job = jobs[id] ?? ''
    assert.equal(job.split(check).length - 1, 1, `${id}: one tag check`)
    const after = job.slice(job.indexOf(check))
    // Only exit code 2 means "no such ref"; 0 is a tag, and anything else is a failed check.
    assert.match(after, /^ +case "\$status" in\n +2\) ;;\n +0\) echo "::error::[^\n]*"; exit 1 ;;\n +\*\) echo "::error::[^\n]*"; exit 1 ;;\n +esac\n/m, `${id}: only exit code 2 lets the release go on`)
  }
  const publish = jobs.publish ?? ''
  const tagCheck = publish.indexOf(check)
  const create = publish.indexOf('gh release create "$TAG"')
  assert.ok(tagCheck > 0 && create > tagCheck, 'publish checks the tag first')
  assert.doesNotMatch(publish.slice(tagCheck, create), /^ +- (name|uses):/m, 'in the same step as gh release create, with nothing in between')
})

test('the desktop builds: Windows NSIS and MSI, a universal ad-hoc signed macOS dmg, Linux deb and rpm', () => {
  for (const file of ['.github/workflows/native-release.yml', '.github/workflows/desktop-build.yml']) {
    const wf = read(file).replace(/\r\n/g, '\n')
    assert.match(wf, /os: windows-latest\n.*\n {12}tauri-args: --bundles nsis,msi/, `${file}: Windows`)
    assert.match(wf, /os: macos-latest\n.*aarch64-apple-darwin x86_64-apple-darwin\n {12}tauri-args: --target universal-apple-darwin --bundles app,dmg/, `${file}: macOS universal`)
    assert.match(wf, /container: \$\{\{ startsWith\(matrix\.os, 'ubuntu-'\) && 'ubuntu:22\.04' \|\| null \}\}/, `${file}: Linux container glibc 2.35 floor`)
    assert.match(wf, /os: ubuntu-24\.04\n.*\n {12}tauri-args: --bundles deb,rpm/, `${file}: Linux`)
    assert.match(wf, /libwebkit2gtk-4\.1-dev/, `${file}: WebKitGTK 4.1`)
    assert.doesNotMatch(wf, /appimage/i, `${file}: no AppImage`)
    assertPinnedActions(file, wf)
  }
  const tauri = JSON.parse(read('desktop/src-tauri/tauri.conf.json'))
  assert.equal(tauri.bundle.macOS.signingIdentity, '-', 'ad-hoc signed, so Apple silicon offers Open Anyway')
  assert.deepEqual(tauri.bundle.targets, ['nsis', 'msi', 'app', 'dmg', 'deb', 'rpm'])
})

/**
 * Every action is GitHub's own, pinned to a commit, but for Azure's two in the desktop build's Windows sign job, pinned
 * the same way: Azure Artifact Signing, which Companion-Hub signs with, has no action of GitHub's. That job checks
 * nothing out.
 */
function assertPinnedActions(file: string, wf: string) {
  for (const [id, job] of Object.entries(workflowJobs(wf))) {
    const azure = file === '.github/workflows/desktop-build.yml' && ['sign-windows', 'sign-windows-program'].includes(id)
    const allowed = azure ? /^(actions\/[\w-]+|azure\/(login|artifact-signing-action))@[0-9a-f]{40}$/ : /^actions\/[\w-]+@[0-9a-f]{40}$/
    for (const m of job.matchAll(/uses: (\S+)/g)) assert.match(m[1]!, allowed, `${file}, ${id}: ${m[1]}`)
  }
}

test('the build workflows pin their actions, use no third-party action outside the Windows sign job, and bake no server in', () => {
  for (const file of ['.github/workflows/mobile-build.yml', '.github/workflows/desktop-build.yml', '.github/workflows/quest-build.yml', '.github/workflows/subsystem-tests.yml']) {
    const wf = read(file).replace(/\r\n/g, '\n')
    assertPinnedActions(file, wf)
    assert.doesNotMatch(wf, /^\s*VITE_API_BASE\s*:/m, `${file}: no server address built in`)
    assert.doesNotMatch(wf, /android-actions\/setup-android|dtolnay\/rust-toolchain/, `${file}: no third-party action`)
  }
})

/**
 * A step on Windows is a PowerShell script unless it names a shell. PowerShell goes on after a program that failed, and the
 * step ends with the exit code of its last one. The bash a step can ask for stops at the first.
 */
test('a step that can run on Windows fails when any of its programs fails, not only its last', () => {
  const program = /^ *(?:npm|npx|node|cargo|rustup|tar|git|gh|python3?) /
  const unchecked: string[] = []
  let checked = 0
  for (const file of readdirSync(join(ROOT, '.github/workflows')).filter((name) => /\.ya?ml$/.test(name)).sort()) {
    const wf = read(`.github/workflows/${file}`).replace(/\r\n/g, '\n')
    for (const [id, job] of Object.entries(workflowJobs(wf))) {
      const windows = /^ {4}runs-on: windows/m.test(job) || (/^ {4}runs-on: \$\{\{/m.test(job) && wf.includes('windows-latest'))
      if (!windows) continue
      for (const step of job.split(/^ {6}- /m).slice(1)) {
        if (/^(?: {8})?if: .*runner\.os == '(?:Linux|macOS)'/m.test(step) || /^ {8}shell: bash$/m.test(step)) continue
        const lines = (step.match(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m)?.[1] ?? '').split('\n').filter((line) => line.trim())
        for (const [at, line] of lines.entries()) {
          if (!program.test(line) || at === lines.length - 1) continue
          if (/^ *if \(\$LASTEXITCODE -ne 0\) \{ throw /.test(lines[at + 1]!)) checked++
          else unchecked.push(`${file}, ${id}: ${line.trim()}`)
        }
      }
    }
  }
  assert.deepEqual(unchecked, [])
  assert.ok(checked > 0, 'the steps that check for themselves were read')
})

/**
 * A workflow with a job that can write (to the repository, to packages or an OIDC token), that names an environment
 * or that reads a secret runs every action from a commit, never from a tag its owner can move. The release that commit
 * is stays in a comment beside it, as the full version: a major tag such as v3 moves, so the comment would stop being
 * true. Its read-only jobs too: the container workflow's build job fills the build cache its publish job builds from.
 */
test('a workflow that can write or read a secret runs every action from a commit, its tag beside it', () => {
  const workflows = readdirSync(join(ROOT, '.github/workflows')).filter((name) => /\.ya?ml$/.test(name)).sort()
    .map((name) => [name, read(`.github/workflows/${name}`).replace(/\r\n/g, '\n')] as const)
  // A write permission however it is spelled: quoted, in a flow mapping or with a comment after it.
  const writes = /^[^#\n]*\b[\w-]+: ['"]?write['"]?\s*(?:[,}#]|$)|^[^#\n]*\bwrite-all\b/m
  for (const line of ['      packages: write', "      contents: 'write'", '    permissions: { contents: read, packages: write }', '      id-token: write # Azure', 'permissions: write-all']) {
    assert.match(line, writes, line)
  }
  for (const line of ['      contents: read', '      # contents: write', '        description: Push and write nothing']) assert.doesNotMatch(line, writes, line)
  const privileged = workflows.filter(([, wf]) => writes.test(wf) || /^ {4}environment:|\bsecrets\./m.test(wf))
  for (const name of ['desktop-build.yml', 'docker-publish.yml', 'native-release.yml']) assert.ok(privileged.some(([file]) => file === name), `${name} is one`)
  for (const [name, wf] of privileged) {
    for (const [, action, rest] of wf.matchAll(/^[ -]*uses: (\S+)(.*)$/gm)) {
      if (action!.startsWith('./')) continue
      if (action!.startsWith('docker://')) {
        assert.match(action!, /@sha256:[0-9a-f]{64}$/, `${name}: ${action} runs from a digest`)
        continue
      }
      assert.match(action!, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${name}: ${action} runs from a commit`)
      assert.match(rest!, /^ # v\d+\.\d+\.\d+(?:\s|$)/, `${name}: ${action} says which release that commit is`)
    }
  }
})

test('native-release.yml reads the release key only in the Android job, through the environment android-signing', () => {
  const jobs = workflowJobs(read('.github/workflows/native-release.yml').replace(/\r\n/g, '\n'))
  assert.match(jobs.android ?? '', /^ {4}environment: android-signing\n/m, 'the release key is a secret of the environment, so its rules decide which runs read it')
  for (const [id, job] of Object.entries(jobs)) {
    if (id === 'android') continue
    assert.doesNotMatch(job, /^ {4}environment:/m, `${id}: names no environment`)
    assert.doesNotMatch(job, /\bsecrets\./, `${id}: reads no secret`)
  }
})

test('every native and subsystem test suite has a workflow job, and every such workflow runs only when started by hand (F-36, FN-166, FN-193)', () => {
  const read2 = (file: string) => read(file).replace(/\r\n/g, '\n')
  const mobile = read2('.github/workflows/mobile-build.yml')
  assert.match(mobile, /working-directory: mobile\/android\n {8}run: \.\/gradlew testDebugUnitTest :app:assembleDebugAndroidTest --no-daemon/, 'the Android JVM tests, and the instrumented tests compiled')
  assert.match(mobile, /working-directory: mobile\/android\n {8}run: \.\/gradlew :app:lintRelease --no-daemon/, 'and Android lint')
  assert.match(mobile, /npm run build:web:8thwall --prefix mobile[\s\S]*?name: scan-android-8thwall-debug-apk/, 'the 8th Wall variant is built and kept')
  const quest = read2('.github/workflows/quest-build.yml')
  assert.match(quest, /working-directory: meta\n {8}run: \.\/gradlew :app:testDebugUnitTest --no-daemon/, "the Quest app's JVM tests")
  assert.match(quest, /working-directory: meta\n {8}run: \.\/gradlew :app:assembleDebug --no-daemon/, 'and its build')
  // Both clients compile the same Quest sensor sources. Keep both on the existing manual runner.
  const xr = workflowJobs(quest)['android-xr'] ?? ''
  assert.match(xr, /run: node --test tests\/unit\/server\/wp-s-keyframe_queue\.test\.ts\n[\s\S]*?working-directory: android-xr\n {8}run: \.\/gradlew :probe:testDebugUnitTest :scanner:testDebugUnitTest --no-daemon/, 'check the server writer and both Android XR clients')
  assert.match(xr, /working-directory: android-xr\n {8}run: \.\/gradlew :probe:assembleDebug :scanner:assembleDebug --no-daemon/, 'build both debug APKs')
  for (const app of ['probe', 'scanner']) {
    assert.ok(xr.includes(`android-xr/${app}/build/reports/tests/`), `keep the ${app} test report on failure`)
    assert.ok(xr.includes(`name: scan-androidxr-${app}-debug-apk\n          path: android-xr/${app}/build/outputs/apk/debug/*.apk\n          if-no-files-found: error`), `keep the ${app} APK separately`)
  }
  assert.doesNotMatch(xr, /\bsecrets\.|^ {4}environment:|:assembleRelease/m, 'Android XR previews use no release signing')
  // In the developer build only. The release job gets them once a desktop-build run has passed them: until then a step that
  // has never run would sit between the installers and the release.
  assert.match(read2('.github/workflows/desktop-build.yml'), /run: npm run build --prefix desktop[^\n]*\n(?: +#[^\n]*\n)*(?: +- name: Desktop shell unit tests \(Rust\)\n {8}run: cargo test --locked --manifest-path desktop\/src-tauri\/Cargo\.toml)/, 'the Rust tests on every system, after the build that makes what they embed')
  const lints = stepScript(read2('.github/workflows/desktop-build.yml'), 'Rust formatting and lints')
  assert.match(lints, /^cargo fmt --check --manifest-path desktop\/src-tauri\/Cargo\.toml\ncargo clippy --locked --all-targets --manifest-path desktop\/src-tauri\/Cargo\.toml -- -D warnings\n$/)
  const subsystems = read2('.github/workflows/subsystem-tests.yml')
  assert.match(subsystems, /npm ci --ignore-scripts --prefix subsystems\/osmo-ble\n[\s\S]*?npm run test:protocol --prefix subsystems\/osmo-ble/, "the gimbal subsystem's own test script")
  for (const script of ['test:gimbal:stall', 'test:gimbal:control', 'test:gimbal:link']) {
    assert.match(subsystems, new RegExp(`npm run ${script}\\n`), `the root's ${script}`)
    assert.ok(JSON.parse(read('package.json')).scripts[script], `${script} is a root script`)
  }
  assert.match(subsystems, /npm test --prefix subsystems\/4d-capture/, "the 4D service's tests")
  assert.ok(JSON.parse(read('subsystems/osmo-ble/package.json')).scripts['test:protocol'], 'the gimbal script the job calls exists')
  assert.ok(JSON.parse(read('subsystems/4d-capture/package.json')).scripts.test, 'and the 4D one')
  assert.match(subsystems, /\n {2}aura-core:\n[\s\S]*?run: dotnet run --project unity\/aura-scanner\/Tests\/CoreHarness\n/, "the Aura scanner Core's harness")
  for (const file of ['.github/workflows/quest-build.yml', '.github/workflows/subsystem-tests.yml']) {
    const wf = read2(file)
    // workflow_call lets release.yml run it, which only a dispatch starts (release_plan.test.ts).
    assert.match(wf, /^on:\n {2}workflow_dispatch:\n(?: {2}#[^\n]*\n {2}workflow_call:\n)?\n/m, `${file}: started by hand only, as the other workflows are`)
    assert.match(wf, /^permissions:\n {2}contents: read\n/m, `${file}: read-only`)
    const checkouts = [...wf.matchAll(/- uses: actions\/checkout@[^\n]*\n {8}with:\n {10}persist-credentials: false\n/g)]
    assert.equal(checkouts.length, (wf.match(/- uses: actions\/checkout@/g) ?? []).length, `${file}: no checkout keeps its token`)
  }
})

test('a release of the desktop app is built with the compiler its tests ran on, an exact version', () => {
  const pinned = read('desktop/src-tauri/rust-toolchain.toml').match(/^channel = "(\d+\.\d+\.\d+)"$/m)?.[1]
  assert.ok(pinned, 'an exact version, not a channel that moves')
  for (const file of ['desktop-build', 'native-release']) {
    const step = stepScript(read(`.github/workflows/${file}.yml`).replace(/\r\n/g, '\n'), "Rust toolchain (the runner's rustup)")
    const script = 'rustup() { echo "rustup $*"; }\n' + step.replace('${{ matrix.rust-targets }}', 'a-target')
    const { status, log } = runStep(script, { cwd: ROOT })
    assert.equal(status, 0, log)
    const components = file === 'desktop-build' ? ' --component clippy,rustfmt' : ''
    assert.deepEqual(log.trim().split('\n'), [`rustup toolchain install ${pinned} --profile minimal${components}`, `rustup default ${pinned}`, 'rustup target add a-target'], file)
  }
  // The job that packages the signed program has no such step. Without a compiler of its own named, Tauri's call of cargo in
  // desktop/src-tauri would need the pinned one there too.
  assert.match(workflowJobs(read('.github/workflows/desktop-build.yml').replace(/\r\n/g, '\n'))['bundle-windows'] ?? '', /^ {10}RUSTUP_TOOLCHAIN: stable$/m)
})

test('the desktop build signs only when asked, on main, in jobs that build nothing', () => {
  const wf = read('.github/workflows/desktop-build.yml').replace(/\r\n/g, '\n')
  assert.match(wf, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}sign:\n {8}description: [^\n]+\n {8}required: false\n {8}default: false\n {8}type: boolean\n/m, 'signing is off unless asked for')
  assert.match(wf, /^permissions:\n {2}contents: read\n/m, 'every job reads by default')
  const jobs = workflowJobs(wf)
  assert.deepEqual(Object.keys(jobs), ['simulation', 'build', 'sign-macos', 'sign-windows-program', 'bundle-windows', 'sign-windows', 'verify-windows'])
  assert.doesNotMatch(jobs.simulation ?? '', /secrets\./, 'the simulation sees no secret')
  assert.doesNotMatch(jobs.build ?? '', /secrets\./, 'the build sees no secret')
  assert.match(jobs.build ?? '', /\n {8}if: inputs\.sign && github\.ref != 'refs\/heads\/main'\n[\s\S]*?exit 1\n/, 'signing off main stops the build')
  for (const id of ['sign-macos', 'sign-windows-program', 'sign-windows']) {
    const job = jobs[id] ?? ''
    assert.match(job, /^ {4}if: inputs\.sign && github\.ref == 'refs\/heads\/main'\n/m, `${id}: only with sign, on main`)
    assert.match(job, /^ {4}environment: desktop-signing\n/m, `${id}: behind the environment`)
    assert.doesNotMatch(job, /\bnpm (ci|install|run)\b|\bcargo\b|\btauri\b/, `${id}: builds nothing`)
    // Once the secrets are looked for, nothing runs unless they are there.
    const steps = job.split(/^ {6}- /m).slice(1)
    const asked = steps.findIndex((step) => step.includes('\n        id: secrets\n'))
    assert.ok(asked >= 0, `${id}: it looks for its secrets`)
    for (const step of steps.slice(asked + 1)) {
      assert.match(step, /\n {8}if: (always\(\) && )?steps\.secrets\.outputs\.sign == 'true'\n/, `${id}: ${step.split('\n')[0]}`)
    }
  }
  for (const id of ['sign-windows-program', 'sign-windows']) {
    assert.match(jobs[id]!, /^ {4}permissions:\n {6}id-token: write\n {4}\S/m)
    assert.doesNotMatch(jobs[id]!, /actions\/checkout/)
    assert.match(jobs[id]!, /::error::Missing signing credentials.*\n +exit 1/)
  }
  assert.equal(wf.match(/^ +[\w-]+: write$/gm)?.length, 2, 'only the two isolated Windows signatures use OIDC')
  for (const id of ['bundle-windows', 'verify-windows']) {
    assert.doesNotMatch(jobs[id]!, /secrets\.|id-token:|environment:/)
  }
  assert.match(jobs['bundle-windows']!, /windows-program-signed[\s\S]*Get-AuthenticodeSignature[\s\S]*bundle-windows\.ps1[\s\S]*windows-signed-payload-installers/)
  assert.match(jobs['sign-windows']!, /name: windows-signed-payload-installers/)
  assert.match(jobs['verify-windows']!, /kind: \[msi, nsis\][\s\S]*installed\.ps1/)
  assert.match(read('scripts/native/installed.ps1'), /Get-AuthenticodeSignature -LiteralPath \$component.FullName/)
  assert.equal(JSON.parse(read('desktop/src-tauri/tauri.windows.conf.json')).bundle.windows.webviewInstallMode.type, 'offlineInstaller')
  const mac = jobs['sign-macos'] ?? ''
  assert.match(mac, /bash scripts\/native\/developer-id-issuer\.sh "\$RUNNER_TEMP\/developer-id\.pem"\n/, 'says who issued the certificate')
  assert.match(mac, /if \[ "\$NOTARIZE" = true \]; then\n +args\+=\(--notarize\)\n/, 'notarizes only with the notary credentials')
  assert.match(mac, /if: always\(\) && steps\.secrets\.outputs\.sign == 'true'\n {8}run: security delete-keychain /, 'the keychain goes whatever happens')
  const script = read('scripts/native/sign-macos-app.sh')
  assert.match(script, /xcrun notarytool submit /)
  assert.match(script, /xcrun stapler staple "\$dmg"/)
  assert.doesNotMatch(script, /altool/)
})

test('both Windows installers preserve the exact program and NSIS uninstaller sent for signing', () => {
  const jobs = workflowJobs(read('.github/workflows/desktop-build.yml').replace(/\r\n/g, '\n'))
  const config = JSON.parse(read('desktop/src-tauri/tauri.payload.conf.json'))
  const hook = read('desktop/src-tauri/' + config.bundle.windows.nsis.installerHooks)
  assert.match(hook, /!uninstfinalize .*"%1" ".*uninstall\.exe".*= 0/)
  assert.match(hook, /!uninstfinalize .*"[^"]+uninstall\.exe" "%1".*= 0/)
  assert.match(jobs.build!, /--config src-tauri\/tauri\.payload\.conf\.json/)
  assert.match(jobs.build!, /!inputs\.sign && runner\.os == 'Windows'[\s\S]*bundle-windows\.ps1[\s\S]*installed\.ps1/)
  assert.match(jobs['sign-windows-program']!, /companion-scan-desktop\.exe.*uninstall\.exe[\s\S]*Sign in to Azure/)
  assert.match(read('scripts/native/bundle-windows.ps1'), /bundle --bundles nsis,msi .*--no-binary-patching .*--config src-tauri\/tauri\.payload\.conf\.json/)
  assert.match(jobs['verify-windows']!, /windows-program-signed[\s\S]*SCAN_EXPECTED_PAYLOAD:[\s\S]*installed\.ps1/)
  const install = read('scripts/native/installed.ps1')
  assert.match(install, /SCAN_EXPECTED_PAYLOAD[\s\S]*uninstall\.exe[\s\S]*Get-FileHash[\s\S]*-ne[\s\S]*Get-FileHash[\s\S]*throw/)
})

test('installed checks allow an independent platform without substituting another installer', () => {
  const script = stepScript(read('.github/workflows/desktop-installed.yml'), 'Select installer jobs')
  const packages = { windows: ['msi', 'nsis'], linux: ['deb', 'rpm'], macos: ['dmg'] }
  for (const [PLATFORM, kinds] of Object.entries({ ...packages, all: Object.values(packages).flat() })) {
    const result = runStep(script, { env: { PLATFORM } })
    assert.equal(result.status, 0, result.log)
    const { include } = JSON.parse(result.outputs.replace(/^matrix=/, ''))
    assert.deepEqual(include.map((p: { kind: string }) => p.kind), kinds)
  }
  for (const PLATFORM of ['unknown', 'constructor', '']) {
    assert.notEqual(runStep(script, { env: { PLATFORM } }).status, 0)
  }
})

test('the manual notary check reads only Apple history behind main approval and prints fixed codes', () => {
  const wf = read('.github/workflows/notary-check.yml').replace(/\r\n/g, '\n')
  assert.match(wf, /^on:\n  workflow_dispatch:\n\npermissions: \{\}\n/m)
  assert.deepEqual(Object.keys(workflowJobs(wf)), ['check'])
  assert.match(wf, /^    if: github\.ref == 'refs\/heads\/main'$/m)
  assert.match(wf, /^    environment: desktop-signing$/m)
  assert.doesNotMatch(wf, /uses:|submit|checkout|: write/)
  assert.deepEqual(wf.match(/secrets\.\w+/g), ['secrets.APPLE_ID', 'secrets.APPLE_PASSWORD', 'secrets.APPLE_TEAM_ID'])
  const script = stepScript(wf, 'Verify Apple notary access')
  // Simulate both streams. Neither account information nor Apple diagnostics may escape.
  const mock = `xcrun() {
    [[ "$*" == "notarytool history --apple-id test-user --password test-pass --team-id test-team --output-format json" ]] || return 8
    echo '{"history":[{"name":"private-file"}]}'
    echo "test-user test-pass test-team HTTP status code: $STATUS" >&2
    [[ "$STATUS" == 200 ]]
  }
  `
  const env = { APPLE_ID: 'test-user', APPLE_PASSWORD: 'test-pass', APPLE_TEAM_ID: 'test-team' }
  for (const [STATUS, code] of [['200', 'OK'], ['401', 'UNAUTHORIZED'], ['403', 'FORBIDDEN'], ['503', 'CHECK_FAILED']] as const) {
    const result = runStep(mock + script, { env: { ...env, STATUS } })
    assert.equal(result.status, STATUS === '200' ? 0 : 1)
    assert.equal(result.log.trim(), (STATUS === '200' ? '' : '::error::') + 'NOTARY_' + code)
  }
  for (const key of Object.keys(env)) {
    const result = runStep(mock + script, { env: { ...env, [key]: '', STATUS: '200' } })
    assert.equal(result.status, 1)
    assert.equal(result.log.trim(), '::error::NOTARY_MISSING_CREDENTIALS')
  }
})

test('notarization checks the selected account before touching the staged app', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-notary-'))
  try {
    const xcrun = join(dir, 'xcrun')
    writeFileSync(xcrun, '#!/bin/bash\nprintf "%s\\n" "$@" > preflight\nexit 1\n', { mode: 0o755 })
    const script = 'mkdir -p app/Contents\nbash "' + join(ROOT, 'scripts/native/sign-macos-app.sh') +
      '" --app app --dmg out.dmg --identity test --notarize'
    const env = { PATH: dir + ':' + process.env.PATH, APPLE_ID: 'user', APPLE_PASSWORD: 'test', APPLE_TEAM_ID: 'team' }
    for (const profile of [true, false]) {
      const result = runStep(script + (profile ? ' --keychain-profile "Test Profile"' : ''), { cwd: dir, env })
      assert.notEqual(result.status, 0)
      assert.match(result.log, /preflight failed/)
      const auth = profile ? ['--keychain-profile', 'Test Profile'] : ['--apple-id', 'user', '--password', 'test', '--team-id', 'team']
      assert.deepEqual(readFileSync(join(dir, 'preflight'), 'utf8').trim().split('\n'), ['notarytool', 'history', ...auth, '--output-format', 'json'])
    }
    const result = runStep(script.replace(' --notarize', '') + ' --keychain-profile Test', { cwd: dir, env })
    assert.match(result.log, /needs --notarize/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A workflow step, from its `- name:` line up to the next step, the comment above the next step, or the next job. */
function stepNamed(workflow: string, name: string): string {
  const start = workflow.indexOf(`\n      - name: ${name}\n`)
  assert.ok(start >= 0, `a step named "${name}"`)
  const rest = workflow.slice(start + 1)
  const end = rest.slice(1).search(/^ {6}[-#]|^ {2}\S/m)
  return end < 0 ? rest : rest.slice(0, end + 1)
}

test("the Android and Quest workflows check each release build's dependency lock against Gradle, since only the release builds are locked", () => {
  const lockSteps = [
    { file: '.github/workflows/mobile-build.yml', dir: 'mobile/android', table: 'ANDROID_LICENCES', before: 'Build debug APK' },
    { file: '.github/workflows/quest-build.yml', dir: 'meta', table: 'QUEST_LICENCES', before: 'Unit tests' },
  ]
  for (const { file, dir, table, before } of lockSteps) {
    const wf = read(file).replace(/\r\n/g, '\n')
    const step = stepNamed(wf, 'Check the release dependency lock against Gradle')
    assert.ok(step.includes(`\n        working-directory: ${dir}\n        run: |\n`), `${file}: run in ${dir}`)
    // In this order: the lockfile is tracked, so the diff cannot pass on a path that matches nothing; Gradle rewrites it
    // from what it resolves; any change is drift.
    const at = [
      'git ls-files --error-unmatch app/gradle.lockfile > /dev/null\n',
      './gradlew :app:dependencies --configuration releaseRuntimeClasspath --write-locks --no-daemon\n',
      'if ! git diff --exit-code -- app/gradle.lockfile; then\n',
    ].map((command) => step.indexOf(`\n          ${command}`))
    assert.ok(at.every((position, i) => position > 0 && (i === 0 || position > at[i - 1]!)), `${file}: the three commands, in order`)
    const failure = step.match(/\n {12}echo "::error::([^"\n]+)"\n {12}exit 1\n {10}fi\n/)
    assert.ok(failure, `${file}: drift stops the job with one ::error:: line`)
    const message = failure[1]!
    assert.ok(message.startsWith(`${dir}/app/gradle.lockfile is out of date`), `${file}: the message names the lockfile`)
    assert.ok(message.includes(`./gradlew :app:dependencies --configuration releaseRuntimeClasspath --write-locks in ${dir}`), `${file}: and how to regenerate it`)
    assert.ok(message.includes(`${table} in scripts/native/third-party-notices.mjs`), `${file}: and the licence table a new library needs an entry in`)
    assert.ok(read('scripts/native/third-party-notices.mjs').includes(`export const ${table} = [`), `${table} is the table the notices read`)
    assert.ok(wf.indexOf('\n      - name: Check the release dependency lock against Gradle\n') < wf.indexOf(`\n      - name: ${before}\n`), `${file}: before ${before}`)
  }
  const quest = read('.github/workflows/quest-build.yml').replace(/\r\n/g, '\n')
  assert.ok(quest.indexOf('\n      - name: Android SDK packages') < quest.indexOf('\n      - name: Check the release dependency lock against Gradle\n'),
    'the Quest step runs once the SDK packages its Gradle build needs are in')
  assert.doesNotMatch(stepNamed(quest, 'Check the release dependency lock against Gradle'), /Native Release/,
    'Native Release does not build the Quest app, so the message does not say it does')
})

// Nothing ran the pipeline smoke test (`npm run smoke:pipeline`, scripts/smoke-pipeline.mjs) until Server CI did, so it went on
// importing ../pipeline.ts for as long as that module had been in server/, and nobody saw. Server CI runs only when started by
// hand, so this test, which `npm run verify` runs, keeps the step in the workflow and the script's own imports where they resolve.
test('Server CI runs the pipeline smoke test after the server suite, and every file the smoke test imports by path exists', () => {
  const job = workflowJobs(read('.github/workflows/server-ci.yml').replace(/\r\n/g, '\n'))['server-test']
  assert.ok(job, 'Server CI has its server-test job')
  const suite = job.indexOf('\n        run: npm run test:server\n')
  const smoke = job.indexOf('\n      - name: Pipeline smoke test\n        run: npm run smoke:pipeline\n')
  assert.ok(suite > 0, 'the job runs the server suite')
  const workers = stepNamed(job.slice(0, suite), 'Prepare floor plans and video ingest')
  assert.doesNotMatch(workers, /continue-on-error|\n {8}if:/)
  assert.match(workers, /python3 -c 'import numpy;[\s\S]*\n +ffmpeg -version\n +ffprobe -version/)
  assert.ok(smoke > suite, 'and the pipeline smoke test after it')
  assert.doesNotMatch(stepNamed(job, 'Pipeline smoke test'), /continue-on-error|\n {8}if:/, 'whose failure fails the job')

  assert.equal(JSON.parse(read('package.json')).scripts['smoke:pipeline'], 'node scripts/smoke-pipeline.mjs')
  const script = join(ROOT, 'scripts/smoke-pipeline.mjs')
  const imports = [...readFileSync(script, 'utf8').matchAll(/\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]!)
  for (const specifier of imports) {
    assert.ok(existsSync(fileURLToPath(new URL(specifier, pathToFileURL(script)))), `scripts/smoke-pipeline.mjs imports ${specifier}, which is not there`)
  }
  assert.ok(imports.length > 0, 'the imports were read: the smoke test imports the pipeline by path')
})

test('Server CI enables the IFC export and dense magnetic grid comparisons with their actual workers', () => {
  const job = workflowJobs(read('.github/workflows/server-ci.yml').replace(/\r\n/g, '\n'))['server-test']!
  const suite = stepNamed(job, 'Run the server suite')
  const before = job.slice(0, job.indexOf(suite))
  const workers = stepNamed(before, 'Prepare floor plans and video ingest')
  const grid = stepNamed(before, 'Generate the independent magnetic reference grid')
  for (const step of [workers, grid, suite]) assert.doesNotMatch(step, /continue-on-error|\n {8}if:/)
  const pin = read('scripts/requirements-scan-tags.txt').match(/^ifcopenshell==\S+/m)?.[0]
  assert.ok(pin && workers.includes(pin), 'use the same IfcOpenShell release as Scan')
  assert.match(before, /actions\/setup-python@\S+[^\n]*\n +id: python\n/)
  assert.ok(grid.includes('python3 -I -B tests/unit/server/wmm_reference.py grid > "$RUNNER_TEMP/wmm-grid.json"'))
  assert.ok(suite.includes('SCAN_TAGS_PYTHON: ${{ steps.python.outputs.python-path }}'))
  assert.ok(suite.includes("SCAN_PLAN_REVIEW_E2E: '1'"))
  assert.ok(suite.includes('WMM_GRID_JSON: ${{ runner.temp }}/wmm-grid.json'))
})

test('one mandatory simulation precedes every release build, including every matrix leg', () => {
  const scripts = JSON.parse(read('package.json')).scripts
  assert.equal(scripts['test:simulation'], 'node scripts/check-simulation.mjs && node scripts/python.mjs -B scripts/check-simulation-poses.py && node scripts/test-simulation.mjs --server')
  assert.equal(scripts['prebuild:public-site'], 'npm run test:simulation', 'manual Pages deployment')
  // Explicit edges keep the simulation out of signing jobs and the package writer.
  const releases = [
    ['android-release', 'simulation', { build: 'simulation', sign: 'build', upload: 'sign' }],
    ['desktop-build', 'simulation', { build: 'simulation', 'sign-macos': 'build', 'sign-windows-program': 'build', 'bundle-windows': 'sign-windows-program', 'sign-windows': 'bundle-windows', 'verify-windows': 'sign-windows' }],
    ['ios-release', 'build', { sign: 'build' }],
    ['quest-release', 'build', { sign: 'build' }],
    ['native-release', 'prepare', { android: 'prepare', desktop: 'prepare', publish: '[prepare, desktop, android]' }],
    ['docker-publish', 'build', { arm64: 'build', publish: '[build, arm64]' }],
  ] as const
  for (const [file, gate, dependencies] of releases) {
    const wf = read(`.github/workflows/${file}.yml`).replace(/\r\n/g, '\n')
    const jobs = workflowJobs(wf)
    const job = jobs[gate] ?? ''
    assert.equal(wf.match(/run: npm run test:simulation\n/g)?.length, 1, file)
    assert.doesNotMatch(job, /^ {4}(?:if|continue-on-error|strategy):/m, file)
    assert.ok(job.includes('run: python3 -m pip install -r scripts/requirements-vps-cpu.txt'), file)
    assert.match(job, /node-version-file: \.node-version\n[\s\S]*?npm ci [^\n]*--include=dev[^\n]*\n[\s\S]*?- name: Install Playwright Chromium\n/, file)
    // Playwright 1.59.0 hangs unpacking the browser under Node 26: Node 24 installs it, within a time limit, and the app's own
    // Node is back before the simulations.
    assert.match(job, /node-version: '24'\n {6}- name: Install Playwright Chromium\n {8}timeout-minutes: \d+\n {8}run: npx playwright install --with-deps chromium\n {6}- uses: actions\/setup-node@[^\n]+\n {8}with:\n {10}node-version-file: \.node-version\n {6}- name: Run release simulations\n {8}run: npm run test:simulation\n/, file)
    assert.doesNotMatch(job.split('      - name: Run release simulations')[1]?.split('\n      - ')[0] ?? '', /continue-on-error|if:/, file)
    for (const [id, needed] of Object.entries(dependencies)) {
      const downstream = jobs[id] ?? ''
      assert.ok(downstream.includes(`\n    needs: ${needed}\n`), `${file}: ${id} requires ${needed}`)
      assert.doesNotMatch(downstream, /^ {4}if: .*\b(?:always|failure|cancelled)\(/m, file)
    }
  }
})
