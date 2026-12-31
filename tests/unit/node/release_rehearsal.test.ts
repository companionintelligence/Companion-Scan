import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkInputs, summarize, suites } from '../../../scripts/release/rehearse.mjs'

const stdout = ['tests 2', 'pass 2', 'fail 0', 'cancelled 0', 'skipped 0', 'todo 0'].map(s => '# ' + s).join('\n')
test('the release receipt requires an unambiguous complete run', () => {
  assert.equal(summarize({ status: 0, stdout: stdout.replaceAll('\n', '\r\n') }).ok, true)
  for (const invalid of ['', stdout + '\n# pass 2', stdout.replace('pass 2', 'pass 1'),
    stdout.replaceAll(' 2', ' 0'), stdout.replace('fail 0', 'fail 1'), stdout.replace('todo 0','todo 1'),
    stdout.replace('skipped 0', 'skipped 1'), stdout.replace('cancelled 0', 'cancelled 1')]) {
    assert.equal(summarize({ status: 0, stdout: invalid }).ok, false)
  }
  for (const status of [1, null]) assert.equal(summarize({ status, stdout }).ok, false)
  assert.equal(summarize({ status: 0, stdout, error: Error('timeout') }).ok, false)
})

test('each fixture belongs to exactly one group and all inputs exist', () => {
  assert.deepEqual(checkInputs(), [])
  const files = Object.values(suites).flat()
  assert.equal(new Set(files).size, files.length)
  for (const shell of ['desktop', 'mobile']) {
    const config = shell + '/tests/native-config.test.mjs'
    assert.ok(suites.packaging.includes(config), config)
  }
  for (const fixture of ['rescan_patches', 'continuous_walk', 'wp-keyframe-depth', 'recorded_telemetry',
    'scene_agent_routes', 'library_login', 'account_source', 'account_tools', 'account_reviews',
    'mobile_shell_config', 'native_provider', 'wp-leave-scanner', 'third_party_notices', 'spec_gate']) {
    assert.ok(files.some(path => path.endsWith('/' + fixture + '.test.ts')), fixture)
  }
  assert.deepEqual(Object.keys(suites).sort(), ['access', 'evidence', 'immersive', 'packaging', 'privacy', 'review', 'solve', 'walk'])
})

test('release rehearsal uses read-only access, no signing or upload credentials and isolated browser fixtures', () => {
  const workflow = (name: string) => readFileSync('.github/workflows/' + name + '.yml', 'utf8').replaceAll('\r', '')
  const plan = workflow('release-rehearsal')
  assert.match(plan, /on:\n  workflow_dispatch:\n\npermissions:\n  contents: read\n/)
  assert.doesNotMatch(plan, /secrets\.|write-all|: write\b|persist-credentials: true/)
  const fixtures = plan.slice(plan.indexOf('  fixtures:'), plan.indexOf('  browser:'))
  assert.match(fixtures, /runs-on: macos-latest/)
  const run = fixtures.indexOf('node scripts/release/rehearse.mjs --run')
  assert.ok(run > 0)
  for (const prefix of ['mobile', 'spec']) {
    assert.ok(fixtures.slice(0, run).includes('- run: npm ci --prefix ' + prefix + ' --include=dev --ignore-scripts'), prefix)
  }
  const quest = workflow('quest-release')
  assert.match(quest, /:app:assembleRelease[\s\S]*quest_notices\.test\.ts[\s\S]*# skipped 0/)
  assert.match(plan, /suite: \[companion, webxr\]/)
  assert.match(plan, /\n  browser:\n    runs-on: ubuntu-24\.04\n/, 'Lock the browser runner to a distribution supported by the pinned Playwright binaries')
  const access = plan.slice(plan.indexOf('- name: Check server access')).split('\n      - ', 1)[0]!
  assert.match(access, /shell: bash\s+run: \|\s+node --test --test-concurrency=1 --test-reporter=tap/)
  assert.match(access, /tee "\$RUNNER_TEMP\/scan-access.tap"\s+grep -qx '# skipped 0' "\$RUNNER_TEMP\/scan-access.tap"/)
  for (const suite of ['streamed_downloads', 'streamed_clip_and_cloud', 'http_range', 'cross_origin_cookie_writes',
    'place_write_roles', 'server_world_create_claims', 'server_core_world_access']) {
    const path = 'tests/unit/server/' + suite + '.test.ts'
    assert.ok(access.includes(path), path)
  }
  assert.match(plan, /--run "\$RUNNER_TEMP\/fixture-receipt.json"/)
  for (const name of ['ios-release', 'android-release', 'quest-release', 'desktop-build', 'native-release', 'docker-publish']) {
    assert.match(workflow(name), /node scripts\/release\/rehearse.mjs --check/, name)
  }
})

test('the actual Play module must match the release, permission boundary and package', async () => {
  const { spawnSync } = await import('node:child_process')
  const base = '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.companionintelligence.scan" android:versionName="0.2.5" android:versionCode="35">' +
    '<uses-sdk android:targetSdkVersion="36"/><uses-permission android:name="android.permission.CAMERA"/>' +
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/><uses-permission android:name="android.permission.INTERNET"/><uses-permission android:name="android.permission.RECORD_AUDIO"/>' +
    '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION"/><uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION"/>' +
    '<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS"/>' +
    '<uses-permission android:name="com.companionintelligence.scan.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"/><application/></manifest>'
  const run = (input: string) => spawnSync(process.execPath, ['scripts/python.mjs', 'scripts/release/play-manifest.py', '-', '0.2.5', '35'], { input, encoding: 'utf8' })
  const valid = run(base)
  assert.equal(valid.status, 0, valid.stderr)
  for (const invalid of [
    base.replace('scan"', 'scan.webxr"'), base.replace('0.2.5', '0.2.4'), base.replace('35', '34'),
    base.replace('36', '35'), base.replace('CAMERA', 'RECORD_AUDIO'), base.replace('ACCESS_NETWORK_STATE', 'INTERNET'),
    base.replace('<application', '<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION"/><application'),
    base.replace('ACCESS_COARSE_LOCATION', 'FOREGROUND_SERVICE_LOCATION'),
    base.replace('ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION'),
    base.replace('<application/>', '<application><service android:foregroundServiceType="dataSync|location"/></application>'),
    base.replace('<application', '<application android:debuggable="true"'),
    base.replace('<application', '<application android:testOnly="true"'),
  ]) assert.equal(run(invalid).status, 1)
})

// An Android release checks its finished bundle with play-manifest.py, at the end of the build. This compares the app's own
// manifest with the same set earlier, in npm run verify: the pre-push hook runs that, and a release runs it before it builds
// for Google Play. When it fails, compare the permission with the Play Data safety answers (docs/operations/PRIVACY.md,
// section 9) and the store pages first, and change the set after that.
// A permission that a library's manifest adds is not in this file: only the bundle shows a new one of those.
test('the Android manifest asks for the permissions play-manifest.py accepts, no more and no fewer', () => {
  const names = (text: string, name: RegExp) => [...text.matchAll(name)].map((m) => m[1])
  // As XML and Python read them: a name in a comment does not count, and either quote will do.
  const read = (file: string, comments: RegExp) => readFileSync(file, 'utf8').replace(comments, '').replace(/\s*=\s*/g, '=').replaceAll("'", '"')
  // Without a library's permission that the app takes out again, as the Quest app does.
  const manifest = read('mobile/android/app/src/main/AndroidManifest.xml', /<!--[\s\S]*?-->/g)
    .replace(/<uses-permission[^>]*tools:node="remove"[^>]*>/g, '')
  const accepted = /expected_permissions=\{([^}]*)\}/.exec(read('scripts/release/play-manifest.py', /#.*/g))?.[1] ?? ''
  // The one permission a library adds today: androidx.core's, under the app's own name.
  const merged = 'com.companionintelligence.scan.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
  assert.deepEqual([...names(manifest, /<uses-permission[\w-]*\b[^>]*\bandroid:name="([^"]+)"/g), merged].sort(),
    names(accepted, /"([^"]+)"/g).sort())
})

test('draft campaign copy maps each edit to its captions and rejects unsafe or duplicate rows', async () => {
  const { campaign, rows, csv } = await import('../../../scripts/release/campaign.mjs')
  const all = rows()
  assert.equal(all.length, 14)
  assert.equal(new Set(all.map((p: Record<string, string>) => p.link)).size, all.length)
  for (const p of all) {
    assert.equal(p.status, 'draft')
    assert.ok(p.video.startsWith(p.captions.replace('.srt', '-')))
  }
  assert.equal(csv().trim().split('\r\n').length, all.length + 1)
  for (const bad of [{ copy: '  =1+1' }, { orientation: 'square' }, { time: '25:00' }, { day: -1 }, { film: 'other' }]) {
    const altered = structuredClone(campaign)
    Object.assign(altered.posts[0], bad)
    assert.throws(() => rows(altered))
  }
  assert.throws(() => rows({ ...campaign, posts: campaign.posts.concat(campaign.posts[0]) }))
  assert.throws(() => rows({ ...campaign, status: 'scheduled' }))
})
