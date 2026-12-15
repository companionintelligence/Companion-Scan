// Measure the pieces involved in reaching a Scan server and retaining a scan.
// Use the full suites in npm run verify for regression testing.
import { spawnSync } from 'node:child_process'

function measure(files, tests) {
  const child = spawnSync(process.execPath, [
    '--no-warnings', '--experimental-test-coverage',
    ...files.map(pattern => '--test-coverage-include=' + pattern),
    '--test', '--test-concurrency=1', ...tests,
  ], { stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) process.exitCode = 1
}

measure(['server/{browser_device_grant,capabilities,hub_link,portal_auth,qr_sign_in,origin,session_revocations}.ts'], [
  'tests/unit/server/{capabilities*,hub_link*,origin_allowlist,portal_*,qr_sign_in,scan_session_guard,server_core_portal,session_revocations}.test.ts',
])
measure([
  'src/shared/{portal-device-sign-in,portal-http,portal-session,shell-sign-in}.ts',
  'src/ui/{ftue-status,account-chip,browser-pair,scan-pair,server-setting}.ts',
  'src/capture/scan-outbox.ts',
], [
  'tests/unit/node/{account_chip,browser_pair,ftue_status,phone_pair,portal_*,scan_outbox*,server_setting,shell_session*,shell_sign_in}.test.ts',
  'tests/unit/node/wp-{e*-ftue-*,e*-shell-sign-in*,held-uploads}.test.ts',
])
// These units run with deterministic poses. Hardware permissions and the
// presence of an immersive session still need emulator and device checks.
measure([
  'src/capture/{capture-intent,room-sweep}.ts',
  'src/ar/{xr-session-features,xr-panel-layout}.ts',
], [
  'tests/unit/node/{capture_intent,room_sweep,webxr_scene_mode,wp-19-xr-session-panel,xr_session_panel_scene}.test.ts',
])
