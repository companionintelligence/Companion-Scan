/** The PICO runner must fail before touching a shared ADB host, camera, or microphone. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const runner = fileURLToPath(new URL('../../../scripts/pico-guest-ask.sh', import.meta.url))
const safe = ['hw.audioInput = no', 'hw.camera.back = virtualscene', 'hw.camera.front = emulated']

for (const [description, config, message] of [
  ['rear webcam', [safe[0], 'hw.camera.back = webcam0', safe[2]], /rear camera/],
  ['duplicate front camera', [...safe, 'hw.camera.front = webcam0'], /front camera/],
  ['microphone enabled', ['hw.audioInput = yes', ...safe.slice(1)], /microphone/],
  ['microphone unspecified', safe.slice(1), /microphone/],
  ['occupied private port', safe, /Port 26347 is already in use/],
] as const) {
  test('PICO guest rejects ' + description + ' before opening ADB', { skip: process.platform === 'win32' }, t => {
    const home = mkdtempSync(join(tmpdir(), 'scan-pico-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const bin = join(home, 'bin')
    const avd = join(home, '.pico/avd/Test.avd')
    const bundle = join(home, '.pico/6.3/emulator')
    for (const dir of [bin, avd, bundle]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(avd, 'config.ini'), config.join('\n') + '\n')
    const tool = (name: string, command: string) =>
      writeFileSync(name, '#!/bin/sh\n' + command + '\n', { mode: 0o700 })
    const forbidden = 'echo attempted > "$HOME/attempted"\nexit 1'
    for (const name of ['adb', 'pico-cli', 'jq']) tool(join(bin, name), forbidden)
    tool(join(bundle, 'emulator'), forbidden)
    tool(join(bin, 'uname'), 'echo Darwin')
    tool(join(bin, 'lsof'), 'echo 1234')
    tool(join(bin, 'node'), 'exit 0')
    const result = spawnSync('bash', [runner, 'Test', join(home, 'out')], {
      encoding: 'utf8', env: { HOME: home, PATH: bin + ':/usr/bin:/bin' },
    })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, message)
    assert.equal(existsSync(join(home, 'attempted')), false)
  })
}
