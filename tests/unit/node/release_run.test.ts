import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../../../scripts/native/check-versions.mjs'
import { PHONES } from '../../../scripts/release/release-plan.mjs'
import { STORE_HOLDS } from '../../../scripts/release/store-copy.mjs'
import {
  failingRows, livePlayReleases, missingAssets, pinInstructions, pinnedImage, playVersion, versionStatus,
} from '../../../scripts/release/release-check.mjs'

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n')

// ── The check after a release ─────────────────────────────────────────────────────────────────

test('the release check names what a GitHub Release lacks', () => {
  const all = ['companion-scan_0.2.9_windows-x64-setup.exe', 'companion-scan_0.2.9_windows-x64.msi', 'companion-scan_0.2.9_macos-universal.dmg',
    'companion-scan_0.2.9_linux-amd64.deb', 'companion-scan_0.2.9_linux-x86_64.rpm', 'companion-scan_0.2.9_android-release-key.apk',
    'SHA256SUMS.txt', 'LICENSE', 'THIRD-PARTY-NOTICES.txt']
  assert.deepEqual(missingAssets(all, '0.2.9'), [])
  assert.deepEqual(missingAssets(all.filter((n) => !n.endsWith('.dmg') && !n.endsWith('.apk')), '0.2.9'), ['companion-scan_0.2.9_macos-universal.dmg', 'the Android APK'])
  assert.deepEqual(missingAssets(all, '0.2.9', { quest: true }), ['the Quest APK'])
  assert.deepEqual(missingAssets([...all, 'companion-scan-quest_0.2.9-39-release-key.apk'], '0.2.9', { quest: true }), [])
  assert.deepEqual(missingAssets(all, '0.2.10').length, 6, 'files of another version do not count')
})

test('the release check reads the Marketplace pin, the Play tracks and versions as Hub\'s does', () => {
  const digest = 'sha256:' + 'ab'.repeat(32)
  const compose = (tag: string, d = digest) => JSON.stringify({ services: [{ image: `ghcr.io/companionintelligence/ci-web-xr-scan:${tag}@${d}` }, { image: `ghcr.io/companionintelligence/ci-web-xr-scan:${tag}@${d}` }] }, null, 2)
  assert.deepEqual(pinnedImage(compose('0.2.9')), { tag: '0.2.9', digest, same: true })
  const mixed = compose('0.2.9').replace(/0\.2\.9@/, 'sha-1234567@')
  assert.equal(pinnedImage(mixed)?.same, false)
  assert.equal(pinnedImage('{}'), null)
  const releases = [
    { track: 'production', status: 'completed', name: '0.2.8', codes: ['38'] },
    { track: 'internal', status: 'draft', name: '0.2.10', codes: ['40'] },
    { track: 'internal', status: 'completed', name: '0.2.9', codes: ['39'] },
  ]
  assert.deepEqual(livePlayReleases(releases).map(playVersion), ['0.2.8', '0.2.9'], 'a draft serves nobody')
  assert.equal(versionStatus('0.2.9', '0.2.10'), 'AHEAD', 'versions compare as numbers')
  assert.equal(versionStatus('0.2.10', '0.2.9'), 'BEHIND')
  assert.equal(versionStatus('0.2.9', null), 'MISSING')
  const rows = [
    { where: 'GitHub Release', status: 'OK', manual: false },
    { where: 'Play production', status: 'BEHIND', manual: true },
    { where: 'GHCR image', status: 'MISSING', manual: false },
  ]
  assert.deepEqual(failingRows(rows).map((r: { where: string }) => r.where), ['GHCR image'], 'a step done by hand never fails the release')
  const pin = pinInstructions('0.2.9', digest)
  assert.ok(pin.includes(`ghcr.io/companionintelligence/ci-web-xr-scan:0.2.9@${digest}`))
  assert.match(pin, /check-image-pins\.ts --slugs ci-web-xr-scan --verify-pinned --tag-drift --require-pinned-resolved/)
})

// ── release.yml ───────────────────────────────────────────────────────────────────────────────

const workflow = (name: string) => read(`.github/workflows/${name}.yml`)
function jobsOf(wf: string): Record<string, string> {
  const jobs = wf.split(/^jobs:\n/m)[1] ?? ''
  return Object.fromEntries(jobs.split(/^ {2}(?=[\w-]+:\n)/m).filter(Boolean).map((job) => [job.slice(0, job.indexOf(':')), job]))
}

const TESTS = ['server-ci', 'subsystem-tests', 'desktop-build', 'mobile-build']
const LANES: Record<string, string> = { image: 'docker-publish', 'github-release': 'native-release', android: 'android-release', ios: 'ios-release', quest: 'quest-release' }

test('release.yml starts by hand, defaults to a dry run and runs the plan before anything builds', () => {
  const wf = workflow('release')
  assert.match(wf, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n/m)
  assert.doesNotMatch(wf, /^ {2}(push|pull_request|schedule|release|workflow_call):/m, 'nothing else starts it')
  assert.match(wf, /\n {6}dry_run:\n {8}description: [^\n]+\n {8}required: false\n {8}default: true\n {8}type: boolean\n/)
  for (const phone of ['android', 'ios']) assert.match(wf, new RegExp(`\\n {6}${phone}:\\n[^]*?default: auto\\n {8}type: choice\\n {8}options:\\n {10}- auto\\n {10}- always\\n {10}- skip\\n`), phone)
  assert.match(wf, /^permissions:\n {2}contents: read\n\n/m)
  assert.match(wf, /^concurrency:\n {2}group: scan-release\n {2}cancel-in-progress: false\n/m, 'one release at a time, never cancelled')
  const jobs = jobsOf(wf)
  assert.match(jobs.plan ?? '', /run: node scripts\/release\/release-plan\.mjs --tag "\$TAG" --android "\$ANDROID" --ios "\$IOS"\n/)
  assert.match(jobs.plan ?? '', /if \[ "\$DRY_RUN" != true \] && \[ "\$GITHUB_REF" != refs\/heads\/main \]; then/, 'a release ships from main only')
  assert.match(jobs.verify ?? '', /\n {4}needs: plan\n[\s\S]*run: npm run verify\n/)
  for (const id of TESTS) {
    assert.match(jobs[id] ?? '', new RegExp(`\\n {4}needs: plan\\n {4}uses: \\./\\.github/workflows/${id}\\.yml\\n`), id)
    assert.match(workflow(id), /^ {2}workflow_call:\n/m, `${id} can be called`)
    assert.match(workflow(id), /^ {2}workflow_dispatch:\n/m, `${id} still starts on its own`)
  }
  assert.match(jobs['desktop-build'] ?? '', /\n {6}sign: false\n/, 'the desktop test build signs nothing')
})

test('every lane waits for every test and in a dry run signs, uploads and publishes nothing', () => {
  const jobs = jobsOf(workflow('release'))
  for (const [id, file] of Object.entries(LANES)) {
    const job = jobs[id] ?? ''
    assert.ok(job.includes(`\n    needs: [plan, verify, ${TESTS.join(', ')}]\n`), `${id} waits for the tests`)
    assert.ok(job.includes(`\n    uses: ./.github/workflows/${file}.yml\n`), id)
    assert.match(workflow(file), /^ {2}workflow_call:\n/m, `${file} can be called`)
    const withs = Object.fromEntries([...(job.split('\n    with:\n')[1] ?? '').matchAll(/^ {6}(\w+): (.+)$/gm)].map((m) => [m[1]!, m[2]!]))
    for (const key of ['publish', 'sign', 'upload', 'strict']) if (key in withs) assert.equal(withs[key], '${{ !inputs.dry_run }}', `${id}: ${key}`)
    assert.ok(['publish', 'sign'].some((key) => key in withs), `${id}: publishes or signs only off a dry run`)
  }
  assert.equal(jobsOf(workflow('release')).android?.match(/release_status: completed\n/)?.length, 1, 'internal testers get the build')
  for (const id of ['quest-apk', 'store-tags']) assert.match(jobs[id] ?? '', /^ {4}if: .*!inputs\.dry_run/m, `${id} writes only off a dry run`)
  assert.match(jobs['store-tags'] ?? '', /\$app-v\$VERSION/, 'the tags auto reads')
  for (const [prefix] of Object.values(PHONES).map((p) => [p.tagPrefix])) assert.match(prefix, /^(android|ios)-v$/)
  assert.match(jobs.check ?? '', /node scripts\/release\/release-check\.mjs --version "\$VERSION" --format markdown/)
})

test('the lanes that sign receive the environment secrets, and no other job does', () => {
  // A called workflow sees no secret at all, not even its own job's environment secrets, unless the caller says inherit.
  // Without it the 0.2.10 run found no key: no build reached a store and the GitHub APK got a throwaway key.
  for (const [id, job] of Object.entries(jobsOf(workflow('release')))) {
    const signs = ['github-release', 'android', 'ios', 'quest'].includes(id)
    assert.equal(/^ {4}secrets: inherit$/m.test(job), signs, signs ? `${id} passes the secrets on` : `${id} passes no secret on`)
  }
})

test('a release leaves the Quest app out unless it is asked for, while its store is on hold', () => {
  assert.match(STORE_HOLDS.meta_horizon, /18\+/, 'once the hold is lifted, the default and this test go with it')
  const input = workflow('release').match(/\n {6}quest:\n((?: {8}[^\n]*\n)+)/)?.[1] ?? ''
  assert.match(input, /^ {8}default: false$/m, 'anyone can download what a GitHub Release holds')
  const jobs = jobsOf(workflow('release'))
  for (const id of ['quest', 'quest-apk']) assert.match(jobs[id] ?? '', /^ {4}if: inputs\.quest\b/m, `${id} runs only when asked for`)
  const guide = read('docs/release/README.md')
  for (const command of guide.match(/^gh workflow run release\.yml .*$/gm) ?? []) assert.doesNotMatch(command, /quest/, 'and the commands to copy do not ask')
  assert.ok(guide.includes('`-f quest=true`'), 'the guide says how to ask')
})

test('a called workflow\'s concurrency group names the caller, so a dispatch of it never cancels a release', () => {
  for (const file of [...TESTS, ...Object.values(LANES)]) {
    const group = workflow(file).match(/^concurrency:\n {2}group: (.+)$/m)?.[1] ?? ''
    assert.match(group, /\$\{\{ github\.workflow \}\}|\$\{\{ inputs\.tag \}\}/, `${file}: ${group}`)
  }
})

test('the release guide has the command for a real release, with dry_run off', () => {
  const guide = read('docs/release/README.md')
  assert.match(guide, /gh workflow run release\.yml -R companionintelligence\/Companion-Scan --ref main -f tag=v\d+\.\d+\.\d+ -f dry_run=false/)
  assert.ok(guide.includes('docs/release/notes') || guide.includes('(notes/README.md)'), 'and points at the notes')
})
