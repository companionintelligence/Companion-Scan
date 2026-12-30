/**
 * The env file the Linux installer writes (scripts/install-services.sh) holds the server's tokens and secrets, so it is
 * readable by the user the systemd units run as and nobody else: mode 600, owned by that user. A first install seeds
 * it that way under any umask. A re-run closes a file an older installer left world-readable (0644 under the
 * usual umask 022), without changing a line of it.
 *
 * The installer runs for real with --no-enable under a scratch HOME, with stand-in programs first on PATH: `uname`
 * saying Linux, `loginctl` saying lingering is on, `systemctl` and `npm` recording their calls and `node` this test's
 * own Node. Nothing is written outside the scratch folder.
 *
 *   node --no-warnings --test tests/unit/node/install_services_env_file.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'install-services-env-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

const HOST = 'box.example.ts.net'
const ON_LINUX = process.platform === 'linux'

let homes = 0

/** An executable shell script at `file`. */
function script(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}

/**
 * scripts/install-services.sh --no-enable, as on Linux, under a scratch HOME and umask `umask`. `prepare` runs first,
 * with that HOME, for the files a test wants there.
 */
function install({ umask, prepare }: { umask: string; prepare?: (home: string) => void }) {
  const home = join(SCRATCH, `home-${++homes}`)
  const bin = join(SCRATCH, `bin-${homes}`)
  mkdirSync(home, { recursive: true })
  script(join(bin, 'uname'), 'echo Linux')
  script(join(bin, 'loginctl'), 'echo Linger=yes')
  script(join(bin, 'systemctl'), `echo "systemctl $*" >> '${join(bin, 'calls')}'`)
  script(join(bin, 'npm'), 'exit 0')
  symlinkSync(process.execPath, join(bin, 'node'))
  prepare?.(home)
  const run = spawnSync('/bin/bash', ['-c', `umask ${umask} && exec /bin/bash "$@"`, 'bash', join(ROOT, 'scripts', 'install-services.sh'), '--no-enable'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { HOME: home, USER: 'scan', PATH: `${bin}:/usr/bin:/bin`, TAILSCALE_HOSTNAME: HOST },
  })
  const envFile = join(home, '.config', 'cscan', 'env')
  return { status: run.status, out: `${run.stdout}${run.stderr}`, envFile }
}

const modeOf = (file: string) => statSync(file).mode & 0o777

test('a first install seeds the env file readable by its owner alone, under a umask that would leave it world-readable', { skip: !ON_LINUX && 'the Linux installer uses GNU stat' }, () => {
  for (const umask of ['022', '002']) {
    const run = install({ umask })
    assert.equal(run.status, 0, run.out)
    assert.match(run.out, /seeded .*\/\.config\/cscan\/env/)
    assert.equal(modeOf(run.envFile), 0o600, `umask ${umask}: the env file can hold tokens, so it is 600`)
    assert.equal(statSync(run.envFile).uid, process.getuid!(), 'owned by the user the units run as')
    assert.match(readFileSync(run.envFile, 'utf8'), new RegExp(`^TAILSCALE_HOSTNAME=${HOST.replaceAll('.', '\\.')}$`, 'm'), 'seeded from the template')
  }
})

test('a re-run closes an env file an older installer left world-readable and keeps every line of it', { skip: !ON_LINUX && 'the Linux installer uses GNU stat' }, () => {
  const kept = 'TAILSCALE_HOSTNAME=box.example.ts.net\nCI_SERVER_TOKEN=secret-token\n'
  const run = install({
    umask: '022',
    prepare: (home) => {
      const dir = join(home, '.config', 'cscan')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'env'), kept)
      chmodSync(join(dir, 'env'), 0o644)
    },
  })
  assert.equal(run.status, 0, run.out)
  assert.match(run.out, /keeping existing .*\/\.config\/cscan\/env/)
  assert.equal(modeOf(run.envFile), 0o600, 'the world-readable file is closed on the re-run')
  assert.equal(readFileSync(run.envFile, 'utf8'), kept, 'and its settings are left as they were')
})

test('a re-run closes the folder too, so a backup DEPLOY.md had you make of a world-readable env file is closed with it', { skip: !ON_LINUX && 'the Linux installer uses GNU stat' }, () => {
  const run = install({
    umask: '022',
    prepare: (home) => {
      const dir = join(home, '.config', 'cscan')
      mkdirSync(dir, { recursive: true, mode: 0o755 })
      chmodSync(dir, 0o755)
      writeFileSync(join(dir, 'env'), 'CI_SERVER_TOKEN=secret-token\n', { mode: 0o644 })
      // `cp ~/.config/cscan/env ~/.config/cscan/env.bak-<date>` (DEPLOY.md, switching the vision model) keeps 644.
      writeFileSync(join(dir, 'env.bak-20261201'), 'CI_SERVER_TOKEN=secret-token\n', { mode: 0o644 })
    },
  })
  assert.equal(run.status, 0, run.out)
  assert.equal(modeOf(dirname(run.envFile)), 0o700, 'only the owner can reach anything in ~/.config/cscan')
  assert.equal(readFileSync(join(dirname(run.envFile), 'env.bak-20261201'), 'utf8'), 'CI_SERVER_TOKEN=secret-token\n', 'the backup is kept')
})

test('the LingBot-Map settings merged into the env file leave it at 600', { skip: !ON_LINUX && 'the Linux installer uses GNU stat' }, () => {
  const run = install({
    umask: '022',
    prepare: (home) => {
      const dir = join(home, '.config', 'cscan')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'env.lingbot'), 'LINGBOT_MAP_PYTHON=/opt/lingbot/bin/python\n')
    },
  })
  assert.equal(run.status, 0, run.out)
  assert.match(run.out, /merged env\.lingbot into/)
  assert.match(readFileSync(run.envFile, 'utf8'), /^LINGBOT_MAP_PYTHON=\/opt\/lingbot\/bin\/python$/m)
  assert.equal(modeOf(run.envFile), 0o600)
  assert.ok(existsSync(join(dirname(dirname(run.envFile)), 'systemd', 'user', 'cscan-server.service')), 'the units were installed too')
})
