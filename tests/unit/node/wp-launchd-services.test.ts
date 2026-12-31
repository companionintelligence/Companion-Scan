/**
 * A Mac runs the Scan as LaunchAgents: the API server, the built web app and the weekly certificate renewal start at
 * log-in by themselves (S-05 of the 2026-12-02 iOS review).
 *
 * deploy/ and scripts/install-services.sh set up systemd units only, with no check of the OS, so on a Mac nothing
 * brought the server back after a restart, and nothing renewed the certificate. Now install-services.sh hands a Mac to
 * scripts/install-services-macos.sh, which fills in the agent templates in deploy/launchd/ (the repo, nvm's Node of
 * .node-version, the env file, the logs under ~/Library/Logs/cscan) and loads them with `launchctl bootstrap gui/<uid>`;
 * --dry-run prints all that and does none of it, and --uninstall takes the agents away. Each agent runs
 * scripts/launchd-service.sh, which reads the env file as systemd does and runs the steps of the matching unit; the
 * certificate agent runs scripts/renew-cert.mjs, which asks Tailscale for the pair on stdout and writes it into the repo
 * root, where Vite reads it.
 *
 * Nothing here loads an agent or writes outside a scratch folder. The installer runs under a scratch HOME with
 * stand-in programs first on PATH: `uname`, and `launchctl`, `plutil` and `sleep`, which record each call. In dry-run
 * mode there must be no call. For real, it writes the env file and the agents into the scratch HOME, and the calls
 * must load each agent in turn; the stand-in launchctl can refuse a bootstrap, as launchd does while an agent it just
 * unloaded is still going. The stand-in plutil hands the file on to the real one where there is one (macOS), and passes
 * it otherwise. With a .env in a copy of the repo, the installer must name the settings in it the agents will not get,
 * and print none of their values. The agent steps run with stand-in node and npm programs that record what they were
 * asked to do, and renew-cert.mjs runs against a stand-in `tailscale` that hands over the fixture certificates of
 * tests/fixtures/tailscale-cert/; stopped at the rename, it must leave its key under a name .gitignore and Vite's deny
 * list cover. The plists are checked with plutil where there is one.
 *
 * Runs with `npm run test:wave` (the wp- prefix), or alone:
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-launchd-services.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'launchd-services-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

const HOST = 'box.example.ts.net'
const AGENTS = ['cscan-server', 'cscan-web', 'cscan-cert'] as const
const label = (agent: string) => `com.companionintelligence.${agent}`
const roleOf = (agent: string) => agent.replace('cscan-', '')
const HAS_PLUTIL = existsSync('/usr/bin/plutil')
const SYSTEM_PATH = '/usr/bin:/bin'
/** For what runs the macOS service scripts, or renew-cert.mjs against a stand-in `tailscale`, which is a shell script too. */
const needsShell = { skip: process.platform === 'win32' && 'needs bash and sh: these are the services of a Mac' }
/** Whether this is a git checkout git can read, so its .gitignore can be asked. An exported tree has none. */
const GIT = spawnSync('git', ['-C', ROOT, 'rev-parse', '--git-dir'], { stdio: 'ignore' }).status === 0
/** `text` as a regular expression that matches it literally. */
const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

let folders = 0
/** A fresh scratch folder. */
const folder = (name: string) => {
  const made = join(SCRATCH, `${name}-${++folders}`)
  mkdirSync(made, { recursive: true })
  return made
}

/** An executable shell script at `file`. */
function script(file: string, body: string): string {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

/** Every file under `dir`, relative to it. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort()
}

// ── The installer ───────────────────────────────────────────────────────────

interface Installer {
  status: number | null
  out: string
  home: string
  node: string
  npm: string
  /** Each call to a stand-in launchctl, plutil or sleep, in order, as `<program> <arguments>`. */
  calls: string[]
  /** The launchctl calls among them, without the program's name. Empty: never called. */
  launchctl: string[]
  /** Each plist the dry run printed, by the path it would write. */
  plists: Map<string, string>
}

/**
 * scripts/install-services.sh (or `repo`'s copy) run as on a Mac, `uname` saying `os`, under a scratch HOME with nvm's
 * Node of .node-version in it (a link to the Node running this test) and `envFile`, if given, as ~/.config/cscan/env.
 * The stand-in launchctl answers bootout as launchctl does for an agent that is not loaded (nothing is, in a scratch
 * HOME), and refuses the first `bootstrapFailures` bootstraps.
 */
function installer({ args = ['--dry-run'], os = 'Darwin', envFile, repo = ROOT, prepare, bootstrapFailures = 0, umask, env = {} }: {
  args?: string[]
  os?: string
  envFile?: string
  repo?: string
  /** Runs first, with the scratch HOME, for files a test wants there. */
  prepare?: (home: string) => void
  bootstrapFailures?: number
  /** The umask the installer starts with, as a shell sets it (`002`). Unset: this test's. */
  umask?: string
  /** More of the environment it runs in. */
  env?: Record<string, string>
} = {}): Installer {
  const home = folder('home')
  const bin = folder('bin')
  const log = folder('calls')
  const calls = join(log, 'calls')
  const bootstraps = join(log, 'bootstraps')
  script(join(bin, 'uname'), `echo ${os}`)
  script(join(bin, 'launchctl'), [
    `echo "launchctl $*" >> '${calls}'`,
    'case "$1" in',
    '  bootout) echo "Boot-out failed: 3: No such process" >&2; exit 3 ;;',
    '  bootstrap)',
    `    tries=$(( $(cat '${bootstraps}' 2>/dev/null || echo 0) + 1 )); echo "$tries" > '${bootstraps}'`,
    `    if [ "$tries" -le ${bootstrapFailures} ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi ;;`,
    'esac',
  ].join('\n'))
  script(join(bin, 'plutil'), [`echo "plutil $*" >> '${calls}'`, HAS_PLUTIL ? 'exec /usr/bin/plutil "$@"' : 'exit 0'].join('\n'))
  script(join(bin, 'sleep'), `echo "sleep $*" >> '${calls}'`)
  const nodeVersion = readFileSync(join(ROOT, '.node-version'), 'utf8').trim()
  const nvmBin = join(home, '.nvm', 'versions', 'node', `v${nodeVersion}`, 'bin')
  mkdirSync(nvmBin, { recursive: true })
  symlinkSync(process.execPath, join(nvmBin, 'node'))
  script(join(nvmBin, 'npm'), 'exit 0')
  if (envFile !== undefined) {
    mkdirSync(join(home, '.config', 'cscan'), { recursive: true })
    writeFileSync(join(home, '.config', 'cscan', 'env'), envFile)
  }
  prepare?.(home)
  const command = [join(repo, 'scripts', 'install-services.sh'), ...args]
  const run = spawnSync('/bin/bash', umask === undefined ? command : ['-c', `umask ${umask} && exec /bin/bash "$@"`, 'bash', ...command], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { HOME: home, PATH: `${bin}:${SYSTEM_PATH}`, TAILSCALE_HOSTNAME: HOST, ...env },
  })
  const out = `${run.stdout}${run.stderr}`
  const plists = new Map<string, string>()
  for (const match of out.matchAll(/^----- begin (.+)\n([\s\S]*?)\n----- end \1$/gm)) plists.set(match[1]!, `${match[2]}\n`)
  const called = existsSync(calls) ? readFileSync(calls, 'utf8').trimEnd().split('\n') : []
  return {
    status: run.status,
    out,
    home,
    node: join(nvmBin, 'node'),
    npm: join(nvmBin, 'npm'),
    calls: called,
    launchctl: called.filter((call) => call.startsWith('launchctl ')).map((call) => call.slice('launchctl '.length)),
    plists,
  }
}

/** A copy of the repo's parts the installer reads, in a scratch folder named `name`, for a test to add files to. */
function repoCopy(name: string): string {
  const repo = join(folder('repo'), name)
  for (const part of ['scripts/install-services.sh', 'scripts/install-services-macos.sh', 'deploy/launchd', 'deploy/cscan.env.example', '.node-version']) {
    cpSync(join(ROOT, part), join(repo, part), { recursive: true })
  }
  return repo
}

const modeOf = (file: string) => statSync(file).mode & 0o777

/** A plist as JSON, from plutil, after plutil -lint passes it. */
function plistJson(text: string): Record<string, unknown> {
  const file = join(folder('plist'), 'agent.plist')
  writeFileSync(file, text)
  const lint = spawnSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' })
  assert.equal(lint.status, 0, `plutil -lint: ${lint.stdout}${lint.stderr}`)
  const json = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })
  assert.equal(json.status, 0, json.stderr)
  return JSON.parse(json.stdout) as Record<string, unknown>
}

test('the templates: one per agent, each named for its label, starting launchd-service.sh with its role', () => {
  for (const agent of AGENTS) {
    const file = join(ROOT, 'deploy', 'launchd', `${label(agent)}.plist`)
    const text = readFileSync(file, 'utf8')
    assert.match(text, new RegExp(`<key>Label</key>\\s*<string>${label(agent).replace(/\./g, '\\.')}</string>`))
    assert.match(text, new RegExp(`<string>__REPO__/scripts/launchd-service\\.sh</string>\\s*<string>${roleOf(agent)}</string>`))
    for (const placeholder of ['__REPO__', '__NODE__', '__NPM__', '__ENV_FILE__', '__PATH__', '__LOGS__']) {
      assert.ok(text.includes(placeholder), `${agent}: ${placeholder}`)
    }
    // A placeholder in a comment would be filled in too, and say something else there.
    for (const comment of text.match(/<!--[\s\S]*?-->/g) ?? []) assert.doesNotMatch(comment, /__[A-Z_]+__/, `${agent}: a comment`)
    if (HAS_PLUTIL) assert.equal(spawnSync('/usr/bin/plutil', ['-lint', file]).status, 0, `${agent}: plutil -lint`)
  }
})

test('install-services.sh hands a Mac to the macOS installer, keeps Linux on its own path, and refuses any other OS', needsShell, () => {
  const mac = installer()
  assert.equal(mac.status, 0, mac.out)
  assert.match(mac.out, /dry run: nothing is written, and launchctl is not run/)

  // Linux keeps its options: --dry-run is not one of them, and the refusal is the Linux parser's, before it does anything.
  const linux = installer({ os: 'Linux' })
  assert.equal(linux.status, 1)
  assert.match(linux.out, /unknown option: --dry-run \(expected --no-enable or --with-gdino\)/)
  assert.deepEqual(filesUnder(linux.home).filter((file) => !file.startsWith('.nvm/')), [])

  const other = installer({ os: 'FreeBSD' })
  assert.equal(other.status, 1)
  assert.match(other.out, /FreeBSD is neither/)

  const unknown = installer({ args: ['--no-enable'] })
  assert.equal(unknown.status, 1)
  assert.match(unknown.out, /unknown option: --no-enable \(expected --dry-run or --uninstall/)
  for (const run of [mac, linux, other, unknown]) assert.deepEqual(run.calls, [], 'launchctl, plutil and sleep are never run')
})

test('a dry run writes nothing and runs no launchctl, and prints the three agents filled in and the commands that load them', needsShell, () => {
  const run = installer()
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.calls, [], 'launchctl, plutil and sleep are never run')
  assert.deepEqual(filesUnder(run.home).filter((file) => !file.startsWith('.nvm/')), [], 'nothing is written under HOME')
  assert.match(run.out, new RegExp(`would write ${literally(run.home)}/\\.config/cscan/env from deploy/cscan\\.env\\.example \\(TAILSCALE_HOSTNAME=${literally(HOST)}, OLLAMA_MODEL=qwen3-vl:4b\\)`))
  assert.match(run.out, new RegExp(`node: ${literally(run.node)} \\(v`), 'nvm\'s Node of .node-version')

  const uid = process.getuid!()
  const agentDir = `${run.home}/Library/LaunchAgents`
  const logs = `${run.home}/Library/Logs/cscan`
  assert.deepEqual([...run.plists.keys()], AGENTS.map((agent) => `${agentDir}/${label(agent)}.plist`))
  for (const agent of AGENTS) {
    const plist = `${agentDir}/${label(agent)}.plist`
    const text = run.plists.get(plist)!
    assert.doesNotMatch(text, /__[A-Z_]+__/, `${agent}: every placeholder filled in`)
    // The order it loads them in: an older copy unloaded, a disable cleared, then bootstrapped.
    const lines = [
      `would run: launchctl bootout gui/${uid}/${label(agent)}`,
      `would run: launchctl enable gui/${uid}/${label(agent)}`,
      `would run: launchctl bootstrap gui/${uid} ${plist}`,
    ]
    const at = lines.map((line) => run.out.indexOf(line))
    assert.ok(at.every((index, i) => index >= 0 && (i === 0 || index > at[i - 1]!)), `${agent}: ${lines.join(' / ')}`)
    if (!HAS_PLUTIL) continue
    const json = plistJson(text)
    assert.equal(json.Label, label(agent))
    assert.deepEqual(json.ProgramArguments, ['/bin/sh', `${ROOT}/scripts/launchd-service.sh`, roleOf(agent)])
    assert.equal(json.WorkingDirectory, ROOT)
    const env = json.EnvironmentVariables as Record<string, string>
    assert.equal(env.CSCAN_ENV_FILE, `${run.home}/.config/cscan/env`)
    assert.equal(env.CSCAN_NODE, run.node)
    assert.equal(env.CSCAN_NPM, run.npm)
    assert.ok(env.PATH!.startsWith(`${dirname(run.node)}:`), `${agent}: Node's folder first on PATH`)
    assert.equal(json.RunAtLoad, true, `${agent}: starts at log-in`)
    assert.deepEqual(json.KeepAlive, { SuccessfulExit: false }, `${agent}: started again after a failure, not after a clean stop`)
    assert.equal(json.StandardOutPath, `${logs}/${roleOf(agent)}.log`)
    assert.equal(json.StandardErrorPath, `${logs}/${roleOf(agent)}.log`)
    if (agent === 'cscan-cert') {
      const when = json.StartCalendarInterval as Record<string, number>
      assert.deepEqual(Object.keys(when).sort(), ['Hour', 'Minute', 'Weekday'], 'once a week')
      assert.equal(json.ThrottleInterval, 3600, 'a failed renewal is tried again an hour later')
      assert.equal(json.ProcessType, 'Background')
    } else {
      assert.equal(json.StartCalendarInterval, undefined)
      assert.equal(json.ProcessType, 'Interactive')
      // check-cert.mjs's refusal says cscan-web starts again within 30 s once its pair is renewed (renewServiceCommand).
      if (agent === 'cscan-web') assert.equal(json.ThrottleInterval, 30, 'a refused start is tried again 30 s later')
    }
  }
})

test('the dry run warns when the env file turns on ALLOW_DEV_ORIGINS or CLIENT_LOGS_BROADCAST, and only then', needsShell, () => {
  const on = installer({ envFile: `TAILSCALE_HOSTNAME=${HOST}\n  ALLOW_DEV_ORIGINS = 1\nCLIENT_LOGS_BROADCAST="1"\r\n` })
  assert.equal(on.status, 0, on.out)
  assert.match(on.out, /keeping existing .*\/\.config\/cscan\/env/)
  assert.match(on.out, /WARNING: .* sets ALLOW_DEV_ORIGINS=1, which is for dev machines only: the API then admits pages on localhost/)
  assert.match(on.out, /WARNING: .* sets CLIENT_LOGS_BROADCAST=1, which is for dev machines only: every phone's console records/)

  const off = installer({ envFile: `TAILSCALE_HOSTNAME=${HOST}\n#ALLOW_DEV_ORIGINS=1\nCLIENT_LOGS_BROADCAST=0\nNOT_ALLOW_DEV_ORIGINS=1\n` })
  assert.equal(off.status, 0, off.out)
  assert.doesNotMatch(off.out, /WARNING/)
})

test('an uninstall dry run says it would unload and remove each agent, and removes nothing', needsShell, () => {
  const installed = (home: string) => AGENTS.map((agent) => join(home, 'Library', 'LaunchAgents', `${label(agent)}.plist`))
  const run = installer({
    args: ['--uninstall', '--dry-run'],
    prepare: (home) => {
      for (const file of installed(home)) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, 'an installed agent')
      }
    },
  })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.calls, [], 'launchctl is never run')
  const uid = process.getuid!()
  for (const [i, agent] of AGENTS.entries()) {
    assert.ok(run.out.includes(`would run: launchctl bootout gui/${uid}/${label(agent)}`), agent)
    assert.ok(run.out.includes(`would run: rm -f ${installed(run.home)[i]}`), agent)
  }
  assert.match(run.out, /Kept: .*\.config\/cscan\/env/)
  for (const file of installed(run.home)) assert.equal(readFileSync(file, 'utf8'), 'an installed agent', `${file} is still there`)
})

test('a repo path with &, < and > in it is written into the plists as XML text', needsShell, () => {
  const repo = repoCopy('odd & <repo> name')
  const run = installer({ repo })
  assert.equal(run.status, 0, run.out)
  assert.equal(run.plists.size, 3)
  for (const text of run.plists.values()) {
    assert.ok(text.includes('<string>' + repo.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;') + '</string>'), text)
    if (HAS_PLUTIL) assert.equal(plistJson(text).WorkingDirectory, repo)
  }
})

// ── The installer, for real: under a scratch HOME, with stand-in launchctl, plutil and sleep ──

const agentPlist = (home: string, agent: string) => join(home, 'Library', 'LaunchAgents', `${label(agent)}.plist`)
const domain = () => `gui/${process.getuid!()}`

test('an install writes the env file for you alone and the agents as the dry run prints them, checks each, and loads each in turn', needsShell, () => {
  // Under umask 002, as some setups have, a new file is group-writable, and launchd refuses a plist that is.
  const run = installer({ args: [], umask: '002' })
  assert.equal(run.status, 0, run.out)

  const envFile = join(run.home, '.config', 'cscan', 'env')
  assert.equal(modeOf(envFile), 0o600, 'the env file is readable by you alone: it can hold tokens')
  const env = readFileSync(envFile, 'utf8')
  assert.match(env, new RegExp(`^TAILSCALE_HOSTNAME=${literally(HOST)}$`, 'm'))
  assert.match(env, new RegExp(`^ALLOWED_ORIGIN_PREFIX=https://${literally(HOST)}$`, 'm'))
  assert.match(env, /^OLLAMA_MODEL=qwen3-vl:4b$/m, 'the default model, with no OLLAMA_MODEL given')
  assert.match(env, new RegExp(`^PATH=${literally(dirname(run.node))}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin$`, 'm'))
  assert.doesNotMatch(env, /__[A-Z_]+__/, 'every placeholder filled in')
  assert.match(run.out, new RegExp(`seeded ${literally(envFile)} \\(TAILSCALE_HOSTNAME=${literally(HOST)}, OLLAMA_MODEL=qwen3-vl:4b\\)`))

  const dry = installer()
  assert.equal(dry.status, 0, dry.out)
  for (const agent of AGENTS) {
    const file = agentPlist(run.home, agent)
    assert.equal(modeOf(file), 0o644, `${agent}: no group or world write, or launchd refuses it`)
    const printed = dry.plists.get(agentPlist(dry.home, agent))
    assert.ok(printed, `${agent}: the dry run printed it`)
    assert.equal(readFileSync(file, 'utf8'), printed.replaceAll(dry.home, run.home), `${agent}: as the dry run printed it`)
  }
  assert.ok(statSync(join(run.home, 'Library', 'Logs', 'cscan')).isDirectory(), 'the log folder is made')

  // Each plist checked, then each agent: an older copy unloaded (none is loaded here, so launchctl says so and the
  // installer goes on), a `launchctl disable` cleared, and the agent loaded.
  assert.deepEqual(run.calls, [
    ...AGENTS.map((agent) => `plutil -lint -s ${agentPlist(run.home, agent)}`),
    ...AGENTS.flatMap((agent) => [
      `launchctl bootout ${domain()}/${label(agent)}`,
      `launchctl enable ${domain()}/${label(agent)}`,
      `launchctl bootstrap ${domain()} ${agentPlist(run.home, agent)}`,
    ]),
  ])
  for (const agent of AGENTS) assert.match(run.out, new RegExp(`loaded ${literally(label(agent))}$`, 'm'))
  assert.match(run.out, /agents loaded: they run now, and at every log-in/)
})

test('a bootstrap launchd refuses is tried again a second later; refused five times, the install stops and says which', needsShell, () => {
  const twice = installer({ args: [], bootstrapFailures: 2 })
  assert.equal(twice.status, 0, twice.out)
  const server = agentPlist(twice.home, 'cscan-server')
  assert.deepEqual(twice.calls.filter((call) => !call.startsWith('plutil ')), [
    `launchctl bootout ${domain()}/${label('cscan-server')}`,
    `launchctl enable ${domain()}/${label('cscan-server')}`,
    `launchctl bootstrap ${domain()} ${server}`,
    'sleep 1',
    `launchctl bootstrap ${domain()} ${server}`,
    'sleep 1',
    `launchctl bootstrap ${domain()} ${server}`,
    ...(['cscan-web', 'cscan-cert'] as const).flatMap((agent) => [
      `launchctl bootout ${domain()}/${label(agent)}`,
      `launchctl enable ${domain()}/${label(agent)}`,
      `launchctl bootstrap ${domain()} ${agentPlist(twice.home, agent)}`,
    ]),
  ])
  for (const agent of AGENTS) assert.match(twice.out, new RegExp(`loaded ${literally(label(agent))}$`, 'm'))

  const never = installer({ args: [], bootstrapFailures: 99 })
  assert.equal(never.status, 1, never.out)
  const neverServer = agentPlist(never.home, 'cscan-server')
  assert.match(never.out, new RegExp(`ERROR: launchctl bootstrap ${literally(domain())} ${literally(neverServer)} failed`))
  assert.deepEqual(never.launchctl.filter((call) => call.startsWith('bootstrap ')), Array(5).fill(`bootstrap ${domain()} ${neverServer}`))
  assert.equal(never.calls.filter((call) => call === 'sleep 1').length, 4, 'a second between tries')
  assert.doesNotMatch(never.out, /loaded com\./, 'no agent is said to be loaded')
})

test('an install over an earlier one keeps the env file byte for byte, and writes an agent again without the group write it had', needsShell, () => {
  const kept = `TAILSCALE_HOSTNAME=${HOST}\nOLLAMA_MODEL=gemma4:e4b\n# edited by hand\n`
  const run = installer({
    args: [],
    envFile: kept,
    prepare: (home) => {
      const older = agentPlist(home, 'cscan-web')
      mkdirSync(dirname(older), { recursive: true })
      writeFileSync(older, 'an older agent')
      chmodSync(older, 0o664)
    },
  })
  assert.equal(run.status, 0, run.out)
  assert.match(run.out, /keeping existing .*\/\.config\/cscan\/env/)
  assert.equal(readFileSync(join(run.home, '.config', 'cscan', 'env'), 'utf8'), kept)
  const web = agentPlist(run.home, 'cscan-web')
  assert.match(readFileSync(web, 'utf8'), /<string>com\.companionintelligence\.cscan-web<\/string>/)
  assert.equal(modeOf(web), 0o644, 'a file written over keeps its mode, and launchd refuses 0664')
})

test('an uninstall unloads and removes the three agents, and keeps the env file, the logs and any other agent', needsShell, () => {
  const other = (home: string) => join(home, 'Library', 'LaunchAgents', 'com.example.other.plist')
  const log = (home: string) => join(home, 'Library', 'Logs', 'cscan', 'server.log')
  const run = installer({
    args: ['--uninstall'],
    envFile: `TAILSCALE_HOSTNAME=${HOST}\n`,
    prepare: (home) => {
      for (const file of [...AGENTS.map((agent) => agentPlist(home, agent)), other(home), log(home)]) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, 'kept?')
      }
    },
  })
  assert.equal(run.status, 0, run.out)
  for (const agent of AGENTS) assert.equal(existsSync(agentPlist(run.home, agent)), false, `${agent} is removed`)
  assert.deepEqual(run.calls, AGENTS.map((agent) => `launchctl bootout ${domain()}/${label(agent)}`))
  assert.equal(readFileSync(join(run.home, '.config', 'cscan', 'env'), 'utf8'), `TAILSCALE_HOSTNAME=${HOST}\n`)
  assert.equal(readFileSync(log(run.home), 'utf8'), 'kept?')
  assert.equal(readFileSync(other(run.home), 'utf8'), 'kept?')
})

test('with a .env in the repo, the installer names the settings in it the agents will not get, and never a value', needsShell, () => {
  const repo = repoCopy('with-dotenv')
  writeFileSync(join(repo, '.env'), [
    `TAILSCALE_HOSTNAME=${HOST}`, // the same as in the env file: not named
    'PORT=8000',
    'OLLAMA_MODEL=gemma4:e4b', // pulled on this Mac, unlike the default
    'PORTAL_OIDC_ENABLED=1',
    'SESSION_SECRET="dotenv-session-value"',
    'export EXPORTED_NAME=1',
    '# COMMENTED_OUT=1',
    'ALLOW_DEV_ORIGINS=1', // dev-only: never to be carried over
    'CLIENT_LOGS_BROADCAST=1',
    'VITE_SOMETHING=1', // the app build reads .env itself
  ].join('\n'))
  const values = ['gemma4:e4b', 'dotenv-session-value']

  // A first install's dry run: against the env file it would write.
  const first = installer({ repo })
  assert.equal(first.status, 0, first.out)
  assert.match(first.out, new RegExp(
    `NOTE: the agents read ${literally(first.home)}/\\.config/cscan/env alone, not ${literally(repo)}/\\.env, which \`npm run server\` reads`))
  assert.match(first.out, /\.env sets, and the env file does not: EXPORTED_NAME, PORTAL_OIDC_ENABLED, SESSION_SECRET$/m)
  assert.match(first.out, /\.env sets to another value: OLLAMA_MODEL$/m)
  assert.match(first.out, new RegExp(`launchctl kickstart -k ${literally(domain())}/com\\.companionintelligence\\.cscan-server`))
  for (const value of values) assert.ok(!first.out.includes(value), `${value} is never printed`)

  // The model it has pulled, named when installing: the env file gets it, so it is no longer named.
  const pulled = installer({ repo, env: { OLLAMA_MODEL: 'gemma4:e4b' } })
  assert.equal(pulled.status, 0, pulled.out)
  assert.match(pulled.out, /OLLAMA_MODEL=gemma4:e4b\), readable by you alone/)
  assert.doesNotMatch(pulled.out, /another value/)

  // An env file there already, read as launchd-service.sh reads it: blanks around the = and one pair of quotes go.
  const kept = installer({
    repo,
    envFile: `TAILSCALE_HOSTNAME=${HOST}\nPORT = 8000\nOLLAMA_MODEL='gemma4:e4b'\nPORTAL_OIDC_ENABLED=1\nSESSION_SECRET=env-file-session-value\nEXPORTED_NAME=1\n`,
  })
  assert.equal(kept.status, 0, kept.out)
  assert.match(kept.out, /\.env sets to another value: SESSION_SECRET$/m)
  assert.doesNotMatch(kept.out, /\.env sets, and the env file does not/)
  for (const value of [...values, 'env-file-session-value']) assert.ok(!kept.out.includes(value), `${value} is never printed`)

  // No .env, or one with nothing the env file lacks: no note.
  assert.doesNotMatch(installer().out, /NOTE/)
  const same = repoCopy('same-dotenv')
  writeFileSync(join(same, '.env'), `TAILSCALE_HOSTNAME=${HOST}\nALLOW_DEV_ORIGINS=1\n`)
  assert.doesNotMatch(installer({ repo: same }).out, /NOTE/)
})

// ── What each agent runs: scripts/launchd-service.sh ────────────────────────

/** A stand-in program `name` that records its arguments, working folder and environment, as JSON lines in `log`. */
function recorder(bin: string, name: string, log: string): string {
  const program = join(SCRATCH, 'recorder.mjs')
  if (!existsSync(program)) {
    writeFileSync(program, [
      "import { appendFileSync } from 'node:fs'",
      'const [name, log, ...args] = process.argv.slice(2)',
      'appendFileSync(log, JSON.stringify({ name, args, cwd: process.cwd(), env: process.env }) + "\\n")',
      'process.exitCode = process.env.FAKE_FAIL === `${name} ${args.join(" ")}` ? 1 : 0',
    ].join('\n'))
  }
  return script(join(bin, name), `exec '${process.execPath}' '${program}' ${name} '${log}' "$@"`)
}

interface Step { name: string; args: string[]; cwd: string; env: Record<string, string> }

/** An HTTP server that answers 200 to anything: Ollama's /api/tags and the API's /health, so the soft waits pass at once. */
async function answering(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer((_req, res) => res.end('{}'))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return { port: (server.address() as AddressInfo).port, close: () => new Promise((done) => server.close(() => done())) }
}

/** launchd-service.sh `role`, as an agent starts it: the env file `envText`, stand-in node and npm, nothing else. */
async function service(role: string, envText: string | null, extraEnv: Record<string, string> = {}) {
  const bin = folder('service-bin')
  const log = join(folder('service-log'), 'steps.jsonl')
  const node = recorder(bin, 'node', log)
  const npm = recorder(bin, 'npm', log)
  const envFile = join(folder('service-env'), 'env')
  if (envText !== null) writeFileSync(envFile, envText)
  const child = spawn('/bin/sh', [join(ROOT, 'scripts', 'launchd-service.sh'), role], {
    cwd: folder('launchd-cwd'),
    env: { HOME: folder('service-home'), PATH: SYSTEM_PATH, CSCAN_ENV_FILE: envFile, CSCAN_NODE: node, CSCAN_NPM: npm, ...extraEnv },
  })
  let out = ''
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { out += chunk })
  const status = await new Promise<number | null>((done, fail) => child.on('close', done).on('error', fail))
  const steps: Step[] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Step) : []
  return { status, out, steps, bin }
}

test('the env file is read as systemd reads one: nothing in a value is expanded or run, and the file wins over the plist', needsShell, async () => {
  const marker = join(folder('marker'), 'ran')
  const http = await answering()
  try {
    const envText = [
      '# a comment',
      '; another comment',
      '',
      `TAILSCALE_HOSTNAME=${HOST}`,
      '   SPACED   =   a value with spaces inside   ',
      'BRUSH_DEVICE=DiscreteGpu(1)',
      `MAP_TILE_SOURCE='{"urlTemplate":"https://tiles.example.com/{z}/{x}/{y}.png","attribution":[{"text":"© OSM"}]}'`,
      'DOUBLE="a "quoted" word"',
      'EQUALS=a=b=c',
      'NOT_EXPANDED=$HOME/x',
      `NOT_RUN=$(touch ${marker})`,
      `BACKTICKS=\`touch ${marker}\``,
      'export EXPORTED=1',
      'BAD-NAME=1',
      '9LIVES=1',
      'NOEQUALS',
      'EMPTY=',
      'CRLF=crlf value\r',
      `OLLAMA_HOST=http://127.0.0.1:${http.port}`,
      'CSCAN_NPM=/from/the/env/file/npm',
      `PATH=${SYSTEM_PATH}`,
      'LAST=no newline at the end',
    ].join('\n')
    const run = await service('server', envText, { CSCAN_NPM: '/from/the/plist/npm' })
    assert.equal(run.status, 0, run.out)
    assert.equal(run.steps.length, 1, run.out)
    const [server] = run.steps
    assert.equal(server!.name, 'node')
    assert.deepEqual(server!.args, ['server/main.ts'])
    assert.equal(realpathSync(server!.cwd), realpathSync(ROOT), 'from the repo root')
    const env = server!.env
    assert.equal(env.TAILSCALE_HOSTNAME, HOST)
    assert.equal(env.SPACED, 'a value with spaces inside')
    assert.equal(env.BRUSH_DEVICE, 'DiscreteGpu(1)')
    assert.equal(env.MAP_TILE_SOURCE, '{"urlTemplate":"https://tiles.example.com/{z}/{x}/{y}.png","attribution":[{"text":"© OSM"}]}')
    assert.equal(env.DOUBLE, 'a "quoted" word')
    assert.equal(env.EQUALS, 'a=b=c')
    assert.equal(env.NOT_EXPANDED, '$HOME/x')
    assert.equal(env.NOT_RUN, `$(touch ${marker})`)
    assert.equal(env.BACKTICKS, `\`touch ${marker}\``)
    assert.ok(!existsSync(marker), 'no value was run')
    for (const name of ['EXPORTED', 'export EXPORTED', 'BAD-NAME', '9LIVES', 'NOEQUALS']) assert.equal(env[name], undefined, name)
    assert.match(run.out, /skipped a line of .* that names no variable/)
    assert.equal(env.EMPTY, '')
    assert.equal(env.CRLF, 'crlf value')
    assert.equal(env.LAST, 'no newline at the end')
    assert.equal(env.CSCAN_NPM, '/from/the/env/file/npm', 'the file wins over the plist')
    assert.equal(env.PATH, `${run.bin}:${SYSTEM_PATH}`, 'Node\'s folder goes first on the PATH the file sets')
    assert.match(run.out, /\[wait-for-url\] http:\/\/127\.0\.0\.1:\d+\/api\/tags is up/, 'the soft wait for Ollama, as cscan-server.service has it')
  } finally {
    await http.close()
  }
})

test('web: the certificate check, the build, then `npm run preview`; CSCAN_SKIP_BUILD=1 skips the build; a refused check stops it all', needsShell, async () => {
  const http = await answering()
  try {
    const envText = `TAILSCALE_HOSTNAME=${HOST}\nPORT=${http.port}\n`
    const full = await service('web', envText)
    assert.equal(full.status, 0, full.out)
    assert.deepEqual(full.steps.map((step) => `${step.name} ${step.args.join(' ')}`), [
      'node scripts/check-cert.mjs',
      'npm run build',
      'npm run preview',
    ])
    assert.equal(full.steps[0]!.env.TAILSCALE_HOSTNAME, HOST, 'the check reads the env file\'s host')
    assert.match(full.out, /\[wait-for-url\] http:\/\/127\.0\.0\.1:\d+\/health is up/, 'the soft wait for the API')

    const quick = await service('web', `${envText}CSCAN_SKIP_BUILD=1\n`)
    assert.deepEqual(quick.steps.map((step) => `${step.name} ${step.args.join(' ')}`), ['node scripts/check-cert.mjs', 'npm run preview'])

    const refused = await service('web', envText, { FAKE_FAIL: 'node scripts/check-cert.mjs' })
    assert.equal(refused.status, 1, 'launchd starts it again after ThrottleInterval')
    assert.deepEqual(refused.steps.map((step) => `${step.name} ${step.args.join(' ')}`), ['node scripts/check-cert.mjs'], 'no build, no preview')
  } finally {
    await http.close()
  }
})

test('cert runs renew-cert.mjs; no env file stops a start, as a unit whose EnvironmentFile is missing; an unknown role is refused', needsShell, async () => {
  const cert = await service('cert', `TAILSCALE_HOSTNAME=${HOST}\n`)
  assert.equal(cert.status, 0, cert.out)
  assert.deepEqual(cert.steps.map((step) => `${step.name} ${step.args.join(' ')}`), ['node scripts/renew-cert.mjs'])

  const missing = await service('server', null)
  assert.equal(missing.status, 1)
  assert.match(missing.out, /no env file at .*: run scripts\/install-services\.sh/)
  assert.deepEqual(missing.steps, [])

  const unknown = await service('gdino', '')
  assert.equal(unknown.status, 2)
  assert.match(unknown.out, /usage: launchd-service\.sh server\|web\|cert/)
})

// ── The certificate agent: scripts/renew-cert.mjs ──────────────────────────

const FIXTURES = join(ROOT, 'tests', 'fixtures', 'tailscale-cert')

/**
 * renew-cert.mjs in a scratch working folder `cwd`, against a stand-in `tailscale` that prints `cert` and `key` (fixture
 * names) or fails with `fail`, with a scratch HOME so no pair of this machine's is read.
 */
function renew(cwd: string, { cert = 'valid-cert.pem', key = 'valid-key.pem', fail = '', host = HOST, nodeArgs = [] }: {
  cert?: string
  key?: string
  fail?: string
  host?: string
  /** Options for Node, before the script. */
  nodeArgs?: string[]
} = {}) {
  const bin = folder('renew-bin')
  const asked = join(folder('renew-args'), 'args')
  script(join(bin, 'tailscale'), [
    `printf '%s\\n' "$@" > '${asked}'`,
    fail ? `echo '${fail}' >&2; exit 1` : `cat '${join(FIXTURES, cert)}' '${join(FIXTURES, key)}'`,
  ].join('\n'))
  const run = spawnSync(process.execPath, [...nodeArgs, join(ROOT, 'scripts', 'renew-cert.mjs')], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    env: { HOME: folder('renew-home'), PATH: `${bin}:${SYSTEM_PATH}`, ...(host ? { TAILSCALE_HOSTNAME: host } : {}) },
  })
  return {
    status: run.status,
    signal: run.signal,
    out: `${run.stdout}${run.stderr}`,
    asked: existsSync(asked) ? readFileSync(asked, 'utf8').trim().split('\n') : null,
  }
}

test('renew-cert asks Tailscale for the pair on stdout and writes it into the working folder, the key for this user alone', needsShell, () => {
  const cwd = folder('renew-cwd')
  const first = renew(cwd)
  assert.equal(first.status, 0, first.out)
  assert.deepEqual(first.asked, ['cert', '--cert-file', '-', '--key-file', '-', HOST])
  const crt = join(cwd, `${HOST}.crt`)
  const key = join(cwd, `${HOST}.key`)
  assert.deepEqual(readFileSync(crt), readFileSync(join(FIXTURES, 'valid-cert.pem')))
  assert.deepEqual(readFileSync(key), readFileSync(join(FIXTURES, 'valid-key.pem')))
  assert.equal(statSync(key).mode & 0o777, 0o600)
  assert.equal(statSync(crt).mode & 0o777, 0o644)
  assert.match(first.out, /Wrote the pair to /)
  assert.match(first.out, new RegExp(`\\[renew-cert\\] PASS https certificate {2}valid until 2099-12-31: ${crt.replace(/[.]/g, '\\.')}`))

  // The same pair again: nothing is written, so a running Vite has nothing to reload.
  const before = [statSync(crt), statSync(key)].map((stat) => `${stat.ino}:${stat.mtimeMs}`)
  const again = renew(cwd)
  assert.equal(again.status, 0, again.out)
  assert.match(again.out, /are current/)
  assert.deepEqual([statSync(crt), statSync(key)].map((stat) => `${stat.ino}:${stat.mtimeMs}`), before)
  assert.deepEqual(readdirSync(cwd).sort(), [`${HOST}.crt`, `${HOST}.key`], 'no file left beside them')
})

test('renew-cert writes no pair that is not fit to serve, says why when Tailscale fails, and keeps the pair there was', needsShell, () => {
  const cwd = folder('renew-unfit')
  assert.equal(renew(cwd).status, 0)
  const kept = readFileSync(join(cwd, `${HOST}.crt`))

  const otherHost = renew(cwd, { cert: 'wrong-host-cert.pem', key: 'wrong-host-key.pem' })
  assert.equal(otherHost.status, 1, otherHost.out)
  assert.match(otherHost.out, /is not fit to serve, so it was not written: its certificate is for DNS:other-box\.example\.ts\.net/)
  const mismatched = renew(cwd, { key: 'other-key.pem' })
  assert.equal(mismatched.status, 1, mismatched.out)
  assert.match(mismatched.out, /not written: its key is not the key of its certificate/)
  const failed = renew(cwd, { fail: 'not logged in' })
  assert.equal(failed.status, 1, failed.out)
  assert.match(failed.out, new RegExp(`tailscale cert ${HOST.replace(/\./g, '\\.')} failed: not logged in`))
  assert.deepEqual(readFileSync(join(cwd, `${HOST}.crt`)), kept, 'the pair there was is kept')
  // What Vite serves meanwhile is still said.
  assert.match(failed.out, /PASS https certificate {2}valid until 2099-12-31/)

  const none = renew(folder('renew-none'), { host: '' })
  assert.equal(none.status, 1)
  assert.match(none.out, /TAILSCALE_HOSTNAME and VITE_HOSTNAME are unset/)
  assert.equal(none.asked, null, 'tailscale is not asked without a host')
})

test('a renewal stopped between writing the key and putting it in place leaves a file git ignores and Vite will not serve', needsShell, () => {
  const cwd = folder('renew-stopped')
  // Node stopped at once, as by launchd's SIGTERM or a power cut, after the key is written beside its place.
  const hook = join(folder('renew-hook'), 'stop-at-rename.mjs')
  writeFileSync(hook, [
    "import fs from 'node:fs'",
    'const rename = fs.renameSync',
    "fs.renameSync = (from, to) => String(to).endsWith('.key') ? process.kill(process.pid, 'SIGKILL') : rename(from, to)",
  ].join('\n'))
  const run = renew(cwd, { nodeArgs: ['--import', pathToFileURL(hook).href] })
  assert.equal(run.signal, 'SIGKILL', run.out)
  const left = readdirSync(cwd).filter((name) => name !== `${HOST}.crt`)
  assert.equal(left.length, 1, readdirSync(cwd).join(', '))
  const [stray] = left as [string]
  // The extension stays last, so .gitignore's *.key and the *.key of Vite's deny list (vite.config.ts) match it, as
  // they did not match <host>.key.<pid>.tmp. tests/unit/node/wp-vite-file-server.test.ts asks Vite for such a file.
  assert.match(stray, new RegExp(`^${literally(HOST)}\\.\\d+\\.tmp\\.key$`))
  assert.equal(modeOf(join(cwd, stray)), 0o600, 'the key is for this user alone there too')
  if (GIT) assert.equal(spawnSync('git', ['-C', ROOT, 'check-ignore', '--no-index', '-q', stray]).status, 0, `git ignores ${stray}`)
})

// ── The docs ────────────────────────────────────────────────────────────────

test('DEPLOY.md\'s macOS section names the agents, the logs, the installer\'s options and this test', () => {
  const deploy = readFileSync(join(ROOT, 'docs', 'operations', 'DEPLOY.md'), 'utf8')
  const section = deploy.match(/\n## macOS[^\n]*\n([\s\S]*?)(?=\n## |$)/)?.[1] ?? ''
  assert.ok(section, 'DEPLOY.md has a macOS section')
  for (const needed of [
    ...AGENTS.map(label),
    '~/Library/Logs/cscan',
    '--dry-run',
    '--uninstall',
    'ALLOW_DEV_ORIGINS',
    'CLIENT_LOGS_BROADCAST',
    '.env',
    'OLLAMA_MODEL=',
    'launchctl kickstart -k',
    'tests/unit/node/wp-launchd-services.test.ts',
    'tests/unit/server/session_secret.test.ts',
  ]) assert.ok(section.includes(needed), `the macOS section mentions ${needed}`)
})
