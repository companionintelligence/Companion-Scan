#!/usr/bin/env node
// Runs only local fixtures. No installed app, credentials, signing or store traffic.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, androidVersionCode, appVersions, versionProblems } from '../native/check-versions.mjs'
import { drafts, reviewFields } from './store-copy.mjs'

const node = (...names) => names.map(n => 'tests/unit/node/' + n + '.test.ts')
const server = (...names) => names.map(n => 'tests/unit/server/' + n + '.test.ts')

export const suites = {
  packaging: [
    'desktop/tests/native-config.test.mjs', 'mobile/tests/native-config.test.mjs',
    ...node('native_release', 'native_build', 'wp-docker-server-imports', 'store_builds', 'mobile_shell_config', 'native_art',
      'scan_release_materials', 'release_rehearsal', 'release_plan', 'release_run', 'xr_engine', 'third_party_notices', 'spec_gate'),
  ],
  privacy: node('wp-walk-location', 'geo_session_seed', 'geo_session_export', 'wp-geo-map-bearing-reference', 'geo_tracker_compass', 'wp-capture-core-geo-privacy', 'probe_log',
    'scan-diagnostics', 'footprint_settings', 'footprint_place_settings'),
  access: [...node('phone_pair', 'browser_pair', 'portal_device_sign_in', 'shell_sign_in', 'account_chip'),
    ...server('account_reviews', 'account_source', 'account_tools', 'library_login')],
  walk: node('native_ar_runtime_select', 'native_ar_room_plan', 'native_ar_bridge', 'native_provider', 'wp-leave-scanner', 'room_sync',
    'footprint_finish', 'footprint_room_marks', 'footprint_upload', 'footprint_walk',
    'continuous_walk', 'rescan_guide', 'rescan_patches', 'wp-keyframe-depth'),
  immersive: node('quest_entry', 'frame_epoch_webxr', 'webxr_camera_image',
    'webxr_scene_mode', 'wp-c-webxr-teardown'),
  review: node('desktop_phone_server', 'desktop_engine_state', 'splat_object_review', 'scene_client',
    'companion_focus', 'companion_spatial', 'store_tag_edits'),
  evidence: server('health_version', 'scene_agent_conversation', 'scene_agent_checks', 'agent_mcp_keys',
    'agent_mcp_place_facts', 'agent_mcp_spatial', 'scan_owner', 'scene_agent_routes', 'recorded_telemetry'),
  solve: server('scan_upload_replay', 'quest_room', 'room_coverage', 'room_plan', 'combine_tracked_rooms',
    'splat_finish', 'splat_holdout', 'splat_align'),
}

const version = Object.values(appVersions())[0]
const build = androidVersionCode()
export function checkInputs() {
  const errors = versionProblems()
  try { reviewFields(drafts) } catch { errors.push('Listing fields failed validation. Run node scripts/release/store-copy.mjs --check') }
  for (const [name, files] of Object.entries(suites)) {
    if (!files.length) errors.push('No tests for ' + name)
    for (const file of files) if (!existsSync(resolve(ROOT, file))) errors.push('Missing ' + file)
  }
  const guide = readFileSync(resolve(ROOT, 'docs/release/README.md'), 'utf8')
  if (!guide.includes('## ' + version + ' build ' + build + '\n')) errors.push('Update the release guide for ' + version + ' build ' + build)
  const copy = readFileSync(resolve(ROOT, 'docs/release/store-copy.md'), 'utf8')
  if (!copy.includes('English · ' + version + ' build ' + build + ' · ')) errors.push('Update the listing guide for ' + version + ' build ' + build)
  return errors
}

// Only the harness emits these unindented lines. Never copy application logs into the receipt.
export function summarize(result) {
  const counts = {}
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const rows = [...(result.stdout || '').matchAll(new RegExp('^# ' + key + ' (\\d+)\\r?$', 'gm'))]
    counts[key] = rows.length === 1 ? Number(rows[0][1]) : null
  }
  const ok = result.status === 0 && !result.error && counts.tests > 0 && counts.pass === counts.tests &&
    ['fail', 'cancelled', 'skipped', 'todo'].every(key => counts[key] === 0)
  return { ...counts, ok }
}

function run(args) {
  const [mode, output] = args
  if (!(args.length === 1 && mode === '--check' || args.length === 2 && mode === '--run' && output.endsWith('.json')))
    throw new Error('Use --check or --run path/to/new-receipt.json')
  const errors = checkInputs()
  if (errors.length) throw new Error(errors.join('\n'))
  console.log('Scan', version, 'build', build, '·', Object.values(suites).flat().length, 'release test files')
  if (mode === '--check') return
  if (existsSync(output)) throw new Error('Choose a new receipt path')
  const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout?.trim()
  const changes = git('status', '--porcelain')
  const report = { version, build, commit: git('rev-parse', 'HEAD') || null,
    dirty: changes === undefined ? null : Boolean(changes), platform: process.platform, node: process.version,
    started: new Date().toISOString(), kind: 'local-fixtures', groups: {} }
  for (const [name, files] of Object.entries(suites)) {
    const start = Date.now()
    const result = spawnSync(process.execPath, ['--no-warnings', '--test', '--test-concurrency=2',
      '--test-reporter=tap', ...files], { cwd: ROOT, timeout: 240_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' })
    const group = report.groups[name] = { files: files.length, ms: Date.now() - start, ...summarize(result) }
    console.log(name, group.pass, '/', group.tests, group.ok ? 'pass' : 'incomplete')
    if (!group.ok) {
      console.error(result.error?.message || result.signal || result.stderr?.slice(-1200) || '')
      console.error(result.stdout?.split('\n').filter(l => /^(not ok |  error: )/.test(l)).join('\n').slice(0, 2000))
      process.exitCode = 1
    }
  }
  report.ok = Object.values(report.groups).every(g => g.ok)
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) run(process.argv.slice(2))
