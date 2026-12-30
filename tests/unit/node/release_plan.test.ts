import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, appVersions } from '../../../scripts/native/check-versions.mjs'
import { releaseNotes } from '../../../scripts/native/release-notes.mjs'
import {
  APP_STORE_LIMIT, PHONES, PLAY_LIMIT, decidePhone, lastStoreTag, notesFiles, notesProblems, onlyVersionChanged, phonePlan,
} from '../../../scripts/release/release-plan.mjs'

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n')
const version = Object.values(appVersions())[0] as string

// ── The notes a release needs before it builds ────────────────────────────────────────────────

const files = (texts: Record<string, string>) => (file: string) => texts[file] ?? null
const good = 'The rescan guide keeps one spot marked while you take a second photo. Tried on a Galaxy Z Fold7.'

test('the GitHub notes are needed for every release and each store text only when its app ships', () => {
  const f = notesFiles('0.2.9')
  assert.deepEqual(f, { whatsNew: 'docs/release/notes/0.2.9.md', play: 'docs/release/notes/0.2.9.play.txt', appStore: 'docs/release/notes/0.2.9.app-store.txt' })
  assert.deepEqual(notesProblems({ version: '0.2.9', android: false, ios: false, read: files({ [f.whatsNew]: good }) }), [])
  const none = notesProblems({ version: '0.2.9', android: true, ios: true, read: files({}) })
  assert.equal(none.length, 3)
  for (const [i, file] of [f.whatsNew, f.play, f.appStore].entries()) assert.match(none[i]!, new RegExp(`^${file.replaceAll('.', '\\.')} is missing: write .* and commit it before the release`))
  assert.deepEqual(notesProblems({ version: '0.2.9', android: true, ios: false, read: files({ [f.whatsNew]: good, [f.play]: good }) }), [], 'no App Store text when iOS stays home')
})

test('a note that is empty, a placeholder or under its own top heading stops the release', () => {
  const f = notesFiles('0.2.9')
  const problem = (text: string) => notesProblems({ version: '0.2.9', android: false, ios: false, read: files({ [f.whatsNew]: text }) })
  assert.match(problem(' \n\n').join(), /is empty/)
  for (const placeholder of ['TODO: write this', 'TBD', 'Fixed {{THING}}', 'FIXME later']) assert.match(problem(placeholder).join(), /still has a placeholder/, placeholder)
  assert.match(problem('# 0.2.9\n\nSomething').join(), /has a # heading/)
  assert.deepEqual(problem('## Scanning\n\nSomething changed.\r\n'), [], 'a ## heading and Windows line ends are fine')
})

test('the store texts keep to the store limit and to the listing rules', () => {
  const f = notesFiles('0.2.9')
  const store = (play: string, appStore = good) =>
    notesProblems({ version: '0.2.9', android: true, ios: true, read: files({ [f.whatsNew]: good, [f.play]: play, [f.appStore]: appStore }) })
  assert.equal(PLAY_LIMIT, 500)
  assert.equal(APP_STORE_LIMIT, 4000)
  assert.deepEqual(store('é'.repeat(500)), [], '500 characters, not bytes')
  assert.match(store('a'.repeat(501)).join(), /0\.2\.9\.play\.txt is 501 characters, over the store's 500/)
  assert.match(store(good, 'a'.repeat(4001)).join(), /app-store\.txt is 4001 characters, over the store's 4000/)
  assert.match(store('See https://scan.ci.computer for more').join(), /an address/)
  assert.match(store('Connect to our hosted server').join(), /offers a hosted server/)
  assert.deepEqual(store('Connect to your self-hosted Scan server.'), [])
})

test('the committed notes of the version main is at pass the checks for both phone apps', () => {
  const f = notesFiles(version)
  const exists = (file: string) => { try { return read(file) } catch { return null } }
  assert.deepEqual(notesProblems({ version, android: true, ios: true, read: exists }), [], 'docs/release/notes holds this version')
  assert.ok(read('docs/release/notes/README.md').includes('release-plan.mjs --tag'), 'the notes README says how to check them')
  assert.ok(exists(f.whatsNew))
})

test('the GitHub Release puts the version\'s notes on top of the template and leaves the template alone without them', () => {
  const plain = releaseNotes({ version: '0.2.9', signing: 'keystore', commit: 'deadbeef' })
  const withNews = releaseNotes({ version: '0.2.9', signing: 'keystore', commit: 'deadbeef', whatsNew: '\nGuide rescan keeps the spot.\r\n\n' })
  assert.equal(withNews, `## What's new\n\nGuide rescan keeps the spot.\n\n${plain}`)
  assert.ok(plain.startsWith('Companion Scan 0.2.9 for desktop and Android.'))
  assert.equal(releaseNotes({ version: '0.2.9', signing: 'keystore', whatsNew: '  ' }), releaseNotes({ version: '0.2.9', signing: 'keystore' }))
})

// ── Which phone apps ship ─────────────────────────────────────────────────────────────────────

test('the last store tag is the newest one at or below this version, whatever the order git lists them in', () => {
  const tags = ['android-v0.2.3', 'android-v0.2.10', 'android-v0.2.9', 'android-v1.0.0', 'android-vbad', 'ios-v0.2.12', '']
  assert.equal(lastStoreTag(tags, 'android-v', '0.2.11'), 'android-v0.2.10')
  assert.equal(lastStoreTag(tags, 'android-v', '0.2.9'), 'android-v0.2.9', 'the same version counts')
  assert.equal(lastStoreTag(tags, 'android-v', '0.2.2'), null)
  assert.equal(lastStoreTag(tags, 'ios-v', '0.2.11'), null, 'only its own prefix')
})

test('a version bump alone is no change to a phone app but anything beside it is', () => {
  const pkg = (v: string, dep = '1.0.0') => JSON.stringify({ name: 'scan', version: v, dependencies: { three: dep } }, null, 2)
  assert.equal(onlyVersionChanged('package.json', pkg('0.2.8'), pkg('0.2.9')), true)
  assert.equal(onlyVersionChanged('package.json', pkg('0.2.8'), pkg('0.2.9', '1.0.1')), false)
  assert.equal(onlyVersionChanged('mobile/package.json', pkg('0.2.8'), pkg('0.2.9')), true)
  const lock = (v: string, dep = '1.0.0') => JSON.stringify({ name: 'scan', version: v, packages: { '': { version: v }, 'node_modules/three': { version: dep } } })
  assert.equal(onlyVersionChanged('package-lock.json', lock('0.2.8'), lock('0.2.9')), true)
  assert.equal(onlyVersionChanged('mobile/package-lock.json', lock('0.2.8'), lock('0.2.9', '1.0.1')), false, 'a dependency\'s version still counts')
  const gradle = (v: string, code: number, extra = '') => `android {\n    defaultConfig {\n        versionCode ${code}\n        versionName "${v}"\n${extra}    }\n}\n`
  assert.equal(onlyVersionChanged('mobile/android/app/build.gradle', gradle('0.2.8', 38), gradle('0.2.9', 39)), true)
  assert.equal(onlyVersionChanged('mobile/android/app/build.gradle', gradle('0.2.8', 38), gradle('0.2.9', 39, '        minSdkVersion 26\n')), false)
  const pbx = (v: string, code: number) => `\t\t\t\tCURRENT_PROJECT_VERSION = ${code};\n\t\t\t\tMARKETING_VERSION = ${v};\n`.repeat(2)
  assert.equal(onlyVersionChanged('mobile/ios/App/App.xcodeproj/project.pbxproj', pbx('0.2.8', 38), pbx('0.2.9', 39)), true)
  const diag = (v: string) => `export const RELEASE = import.meta.env.VITE_SCAN_RELEASE ?? '${v}'\n`
  assert.equal(onlyVersionChanged('src/shared/diagnostics.ts', diag('0.2.8'), diag('0.2.9')), true)
  assert.equal(onlyVersionChanged('src/main.ts', 'a', 'a'), false, 'a file with no version in it is a change when git says so')
  assert.equal(onlyVersionChanged('package.json', null, pkg('0.2.9')), false, 'a new file is a change')
  assert.equal(onlyVersionChanged('package.json', '{', pkg('0.2.9')), false, 'a file that does not parse is a change')
})

test('each phone app is built from the shared web build and its own native project, never from the notes', () => {
  for (const [platform, own, other] of [['android', 'mobile/android', 'mobile/ios'], ['ios', 'mobile/ios', 'mobile/android']] as const) {
    const paths: string[] = PHONES[platform].paths
    for (const path of ['src', 'public', 'package-lock.json', 'scripts/native/build-web.mjs', own, `.github/workflows/${platform}-release.yml`]) assert.ok(paths.includes(path), `${platform}: ${path}`)
    assert.ok(!paths.includes(other), `${platform} leaves out ${other}`)
    assert.ok(!paths.some((path) => path.startsWith('docs')), `${platform}: writing the notes changes nothing it ships`)
  }
})

test('auto ships an app with no store tag yet, or with a real change since its tag; skip and always say so', () => {
  assert.deepEqual(decidePhone({ platform: 'android', mode: 'skip', lastTag: 'android-v0.2.8', changedFiles: ['src/a.ts'] }), { ship: false, reason: 'android=skip was chosen for this run' })
  assert.deepEqual(decidePhone({ platform: 'ios', mode: 'always', lastTag: 'ios-v0.2.8', changedFiles: [] }), { ship: true, reason: 'ios=always was chosen for this run' })
  assert.match(decidePhone({ platform: 'ios', mode: 'auto', lastTag: null, changedFiles: [] }).reason, /no ios-v\* tag marks an earlier iOS release/)
  assert.deepEqual(decidePhone({ platform: 'android', mode: 'auto', lastTag: 'android-v0.2.8', changedFiles: [] }), { ship: false, reason: 'nothing the Android app contains changed since android-v0.2.8' })
  assert.deepEqual(decidePhone({ platform: 'android', mode: 'auto', lastTag: 'android-v0.2.8', changedFiles: ['src/a.ts', 'public/b.png'] }), { ship: true, reason: 'src/a.ts and 1 more changed since android-v0.2.8' })
})

test('the plan diffs the app\'s paths from its last tag to this commit and drops files where only the version moved', () => {
  const calls: string[][] = []
  const shown: Record<string, string> = {
    'android-v0.2.8:package.json': JSON.stringify({ version: '0.2.8' }),
    'HEAD:package.json': JSON.stringify({ version: '0.2.9' }),
  }
  const git = (args: string[]) => {
    calls.push(args)
    if (args[0] === 'tag') return 'android-v0.2.7\nandroid-v0.2.8\n'
    if (args[0] === 'diff') return 'package.json\nmobile/android/app/src/main/java/A.java\n'
    if (args[0] === 'show') { const text = shown[args[1]!]; if (text === undefined) throw new Error('no such file'); return text }
    throw new Error(args.join(' '))
  }
  const plan = phonePlan({ platform: 'android', mode: 'auto', version: '0.2.9', git })
  assert.deepEqual(plan, { ship: true, reason: 'mobile/android/app/src/main/java/A.java changed since android-v0.2.8', lastTag: 'android-v0.2.8' })
  const diff = calls.find((args) => args[0] === 'diff')!
  assert.deepEqual(diff.slice(0, 5), ['diff', '--name-only', 'android-v0.2.8^{commit}', 'HEAD', '--'])
  assert.deepEqual(diff.slice(5), PHONES.android.paths)
  assert.ok(!calls.some((args) => args[0] === 'show' && args[1]!.endsWith('A.java')), 'only version files are read')
  assert.deepEqual(phonePlan({ platform: 'android', mode: 'skip', version: '0.2.9', git: () => { throw new Error('git is not needed') } }).ship, false)
  assert.throws(() => phonePlan({ platform: 'ios', mode: 'sometimes', version: '0.2.9', git }), /ios must be one of auto, always, skip/)
})
