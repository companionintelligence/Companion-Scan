/**
 * The HTTPS certificate Vite serves is checked before it is served, and the preflight checks the same one (S-04 of
 * the 2026-12-02 iOS review).
 *
 * vite.config.ts used to serve the first `<host>.crt`/`<host>.key` pair it could read, read once at startup, with no
 * look at its dates, its host name or its key, and `npm run device:preflight` checked nothing about it. Now
 * scripts/lib/tailscale-cert.mjs picks the pair for both: the newest pair for the host that is valid now and whose key
 * matches, with a warning inside 30 days; with only unfit pairs for the host, `vite` and `vite preview` refuse to start
 * and print the command that renews them, `tailscale cert <host>` run in the working folder they read (named in words
 * on Windows); pairs for other names are left out; with none, Vite keeps its self-signed fallback. A pair issued or
 * renewed while Vite runs is served without a restart, the first one too when Vite started on its self-signed
 * certificate. Every hour Vite chooses again, so a renewal not yet valid by this machine's clock is said once and
 * served once it is valid, and a pair that expires while served gives way to another fit to serve; a pair that choice
 * picks and the server cannot load is said once. A Vite left running warns when its pair enters its last 30 days and
 * when it expires. From another machine the preflight judges the certificate the box hands out, and says to renew it
 * on the box, from its repo root, as it does where it finds no pair. On a Linux box cscan-web checks the pair before it
 * builds (scripts/check-cert.mjs), and `npm run test:box` names its Vite localhost, so this machine's certificate
 * cannot stop a run that needs none.
 *
 * The certificates are fixed files in tests/fixtures/tailscale-cert/ (see its README): one valid until 2099, a newer
 * one, one that expired on 2026-11-06, one for another host name, and a key that belongs to none of them. All name
 * box.example.ts.net and 127.0.0.1, so the preflight and Vite can be run against 127.0.0.1 with no network.
 *
 * Runs with `npm run test:wave` (the wp- prefix), or alone:
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-tailscale-cert.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { connect } from 'node:tls'
import { fileURLToPath } from 'node:url'
import { createServer, loadConfigFromFile, preview, type InlineConfig, type Logger } from 'vite'
import {
  EXPIRY_WARNING_DAYS,
  assessCertificate,
  certificateLocations,
  certificateRow,
  refusal,
  renewCommand,
  renewServiceCommand,
  selectCertificate,
  watchCertificate,
} from '../../../scripts/lib/tailscale-cert.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'tailscale-cert-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

const DAY_MS = 24 * 60 * 60 * 1000
/** The review's date: the expired certificate ended 26 days before it. */
const NOW = Date.UTC(2026, 11, 2)
const HOST = 'box.example.ts.net'
const OTHER_HOST = 'other-box.example.ts.net'

const fixture = (name: string) => readFileSync(join(ROOT, 'tests/fixtures/tailscale-cert', name))
type Pair = readonly [cert: string, key: string]
const VALID: Pair = ['valid-cert.pem', 'valid-key.pem'] // 2026-01-01 to 2099-12-31, serial 5CA1
const NEWER: Pair = ['newer-cert.pem', 'newer-key.pem'] // 2026-06-01 to 2096-06-01, serial 5CA2
const EXPIRED: Pair = ['expired-cert.pem', 'expired-key.pem'] // 2026-08-08 to 2026-11-06, serial 5CA3
const WRONG_HOST: Pair = ['wrong-host-cert.pem', 'wrong-host-key.pem'] // for other-box.example.ts.net only
const MISMATCHED: Pair = ['valid-cert.pem', 'other-key.pem']

const read = ([cert, key]: Pair) => ({ cert: fixture(cert), key: fixture(key) })

/** Writes a fixture pair as `<base>.crt` and `<base>.key`, the names `tailscale cert` gives them. */
function place(base: string, [cert, key]: Pair): string {
  mkdirSync(dirname(base), { recursive: true })
  writeFileSync(`${base}.crt`, fixture(cert))
  writeFileSync(`${base}.key`, fixture(key))
  return base
}

/** A fresh scratch folder. */
const folder = (prefix: string) => mkdtempSync(join(SCRATCH, `${prefix}-`))

/** Lets `ms` pass, for the timers a watcher sets. */
const pause = (ms: number) => new Promise((wait) => setTimeout(wait, ms))

async function until(what: string, check: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) assert.fail(`waited ${timeoutMs} ms for ${what}`)
    await pause(100)
  }
}

// ── One pair, and the choice between pairs ──────────────────────────────────

test('a pair is judged by the host it names, its dates and its key', () => {
  assert.equal(assessCertificate(read(VALID), HOST, NOW).status, 'valid')
  assert.equal(assessCertificate(read(VALID), '127.0.0.1', NOW).status, 'valid', 'an IP host is matched against the IP names')
  assert.equal(assessCertificate(read(VALID), OTHER_HOST, NOW).status, 'other-host')
  assert.equal(assessCertificate(read(WRONG_HOST), HOST, NOW).status, 'other-host')
  assert.equal(assessCertificate(read(EXPIRED), HOST, NOW).status, 'expired')
  assert.equal(assessCertificate(read(VALID), HOST, Date.UTC(2025, 11, 31)).status, 'not-yet-valid')
  assert.equal(assessCertificate(read(MISMATCHED), HOST, NOW).status, 'key-mismatch')
  assert.equal(assessCertificate({ cert: fixture('valid-cert.pem'), key: Buffer.from('not a key') }, HOST, NOW).status, 'key-mismatch')
  assert.equal(assessCertificate({ cert: fixture('valid-key.pem'), key: fixture('valid-key.pem') }, HOST, NOW).status, 'unreadable')
  // A certificate a server handed out comes without its key: all the rest is judged.
  assert.equal(assessCertificate({ cert: fixture('valid-cert.pem') }, HOST, NOW).status, 'valid')
  assert.equal(assessCertificate({ cert: fixture('expired-cert.pem') }, HOST, NOW).status, 'expired')

  // The warning starts inside EXPIRY_WARNING_DAYS (30) of the end, 2099-12-31.
  const end = Date.UTC(2099, 11, 31)
  assert.equal(EXPIRY_WARNING_DAYS, 30)
  assert.equal(assessCertificate(read(VALID), HOST, end - 31 * DAY_MS).status, 'valid')
  const expiring = assessCertificate(read(VALID), HOST, end - 29 * DAY_MS)
  assert.deepEqual([expiring.status, expiring.daysLeft], ['expiring', 29])
  assert.equal(assessCertificate(read(VALID), HOST, end + 1).status, 'expired')
})

test('the newest pair fit to serve is chosen, wherever it was found', () => {
  const a = place(join(folder('a'), HOST), VALID)
  const b = place(join(folder('b'), HOST), NEWER)
  for (const locations of [[a, b], [b, a]]) {
    const picked = selectCertificate(HOST, { locations, now: NOW })
    assert.equal(picked.state, 'ok')
    assert.equal(picked.chosen?.certFile, `${b}.crt`, 'the pair issued last wins, in either order')
  }
  const expired = place(join(folder('expired'), HOST), EXPIRED)
  const otherName = place(join(folder('other-name'), HOST), WRONG_HOST)
  const picked = selectCertificate(HOST, { locations: [expired, otherName, a], now: NOW })
  assert.equal(picked.chosen?.certFile, `${a}.crt`, 'an expired pair and a pair for another name are passed over')
  assert.deepEqual(picked.pairs.map((pair: { status: string }) => pair.status).sort(), ['expired', 'other-host', 'valid'])

  const late = selectCertificate(HOST, { locations: [a], now: Date.UTC(2099, 11, 21) })
  assert.equal(late.state, 'expiring', 'a pair inside its last 30 days is still served, with a warning')
  assert.equal(late.chosen?.certFile, `${a}.crt`)
})

test('a host whose pairs are all unfit is blocked, and the refusal names the command that renews them', () => {
  const expired = place(join(folder('expired'), HOST), EXPIRED)
  const picked = selectCertificate(HOST, { locations: [expired], now: NOW })
  assert.deepEqual([picked.state, picked.chosen], ['blocked', null])
  const message = refusal(picked)
  assert.match(message, /expired 2026-11-06/)
  assert.ok(message.includes(`${expired}.crt`), 'it names the file')
  // The folder is that of the last place read, which certificateLocations makes the working folder: the one Vite reads,
  // whatever the working folder is when the refusal is printed.
  assert.ok(message.endsWith(`Renew it, then start again: ${renewCommand(HOST, dirname(expired))}`), 'and ends with the exact command')
  // On Linux `tailscale cert` writes into the folder it runs in, the last place Vite reads, so the command goes there.
  assert.equal(renewCommand(HOST, '/srv/scan', 'linux'), `cd /srv/scan && tailscale cert ${HOST}`)
  // On a Mac the App Store build writes the files of `tailscale cert` into its container wherever it runs, so the command
  // is renew-cert.mjs, which writes the pair it is given on stdout into the folder it runs in, as the cscan-cert agent does.
  assert.equal(renewCommand(HOST, '/Users/me/Companion-Scan', 'darwin'),
    `cd /Users/me/Companion-Scan && TAILSCALE_HOSTNAME=${HOST} node scripts/renew-cert.mjs`)
  assert.equal(renewCommand(HOST, null, 'darwin'), `tailscale cert ${HOST}`, 'the box whose folder is not known may be any box')
  assert.equal(renewCommand(HOST), renewCommand(HOST, process.cwd(), process.platform), 'the working folder unless told otherwise')
  assert.equal(renewCommand(HOST, null), `tailscale cert ${HOST}`, 'with the folder unknown, the bare command')
  // Neither cmd nor Windows PowerShell runs `cd … && …`: on Windows the folder is named in words.
  assert.equal(renewCommand(HOST, 'C:\\Users\\me\\Companion Scan', 'win32'), `tailscale cert ${HOST}, run in C:\\Users\\me\\Companion Scan`)
  assert.equal(renewCommand(HOST, null, 'win32'), `tailscale cert ${HOST}`)

  const mismatched = place(join(folder('mismatched'), HOST), MISMATCHED)
  const broken = selectCertificate(HOST, { locations: [mismatched], now: NOW })
  assert.equal(broken.state, 'blocked', 'a key that is not the certificate\'s blocks too')
  assert.match(refusal(broken), /is not the key of/)
})

test('a shell runs the renew command in its folder, whatever the folder is called', {
  skip: process.platform === 'win32' && 'the command is for a POSIX shell',
}, () => {
  // A space, a quote, a variable, a command substitution and a control operator: a shell acts on each unless quoted.
  const awkward = join(folder('renew'), "it's $HOME `id` & co")
  mkdirSync(awkward)
  // A stand-in tailscale that says where it ran and with what.
  const bin = folder('renew-path')
  writeFileSync(join(bin, 'tailscale'), '#!/bin/sh\npwd\necho "$@"\n', { mode: 0o755 })
  const run = spawnSync('/bin/sh', ['-c', renewCommand(HOST, awkward, 'linux')], { encoding: 'utf8', env: { PATH: bin } })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, `${awkward}\ncert ${HOST}\n`)
  // A Mac's: a stand-in node that says where it ran, with what, and for which host.
  writeFileSync(join(bin, 'node'), '#!/bin/sh\npwd\necho "$@"\necho "$TAILSCALE_HOSTNAME"\n', { mode: 0o755 })
  const mac = spawnSync('/bin/sh', ['-c', renewCommand(HOST, awkward, 'darwin')], { encoding: 'utf8', env: { PATH: bin } })
  assert.equal(mac.status, 0, mac.stderr)
  assert.equal(mac.stdout, `${awkward}\nscripts/renew-cert.mjs\n${HOST}\n`)
})

test('no pair for the host is the self-signed fallback: pairs for other names do not count, and half a pair is passed over', () => {
  const otherName = place(join(folder('other-name'), HOST), WRONG_HOST)
  const picked = selectCertificate(HOST, { locations: [otherName], now: NOW })
  assert.deepEqual([picked.state, picked.chosen], ['none', null])
  assert.equal(picked.pairs[0]?.status, 'other-host', 'the pair left out is still listed, so Vite can say why')

  const half = join(folder('half'), HOST)
  writeFileSync(`${half}.crt`, fixture('valid-cert.pem'))
  assert.deepEqual(selectCertificate(HOST, { locations: [half, join(folder('empty'), HOST)], now: NOW }).pairs, [])
  assert.equal(selectCertificate(HOST, { locations: [half], now: NOW }).state, 'none')
})

test('the places are the ones tailscale cert writes to, the working folder last', () => {
  assert.deepEqual(certificateLocations(HOST, { home: '/home/me', cwd: '/repo', platform: 'linux' }), [
    `/home/me/Library/Containers/io.tailscale.ipn.macos/Data/${HOST}`,
    `/var/db/tailscale/certs/${HOST}`,
    `/var/lib/tailscale/certs/${HOST}`,
    `/repo/${HOST}`,
  ])
  const windows = certificateLocations(HOST, { home: 'C:/Users/me', cwd: 'C:/repo', platform: 'win32', programData: 'D:\\ProgramData' })
  assert.equal(windows.at(-2), `D:\\ProgramData\\Tailscale\\certs\\${HOST}`)
  assert.equal(windows.at(-1), `C:/repo/${HOST}`)
})

test('the preflight row: PASS for a pair fit to serve, WARN inside 30 days or with none, FAIL when Vite will not start', () => {
  const base = place(join(folder('row'), HOST), VALID)
  const row = (now: number) => certificateRow(selectCertificate(HOST, { locations: [base], now }))
  assert.deepEqual(row(NOW), ['PASS', `valid until 2099-12-31: ${base}.crt`])
  const [late, lateDetail] = row(Date.UTC(2099, 11, 21))
  assert.equal(late, 'WARN')
  assert.ok(lateDetail.includes('ends 2099-12-31, in 10 day(s)') && lateDetail.endsWith(`Renew it: ${renewCommand(HOST, dirname(base))}`), lateDetail)

  const expired = place(join(folder('row-expired'), HOST), EXPIRED)
  const [failed, failedDetail] = certificateRow(selectCertificate(HOST, { locations: [expired], now: NOW }))
  assert.equal(failed, 'FAIL')
  assert.ok(failedDetail.endsWith(renewCommand(HOST, dirname(expired))), failedDetail)

  // With no pair here, this may not be the box (the preflight reads the files here when it cannot tell), so the row
  // does not name this machine's folder.
  const nowhere = join(folder('row-none'), HOST)
  const [none, noneDetail] = certificateRow(selectCertificate(HOST, { locations: [nowhere], now: NOW }))
  assert.equal(none, 'WARN')
  assert.match(noneDetail, /self-signed/)
  assert.ok(noneDetail.endsWith(`Issue one on the box that serves the app, from its repo root: ${renewCommand(HOST, null)}, ` +
    'or systemctl --user start cscan-cert on a systemd box'), noneDetail)
  assert.ok(!noneDetail.includes(dirname(nowhere)), noneDetail)
})

// ── A server left running ───────────────────────────────────────────────────

/**
 * Watches `selection` with `clock` as the time, its dates checked every 10 ms and its files every 20 ms, and keeps
 * what it says, the files of each pair it hands over (`tried`) and of each the server took (`swapped`). With `refuse`,
 * the server takes none, and throws that message, as setSecureContext does for a pair it cannot use.
 */
function watching(selection: ReturnType<typeof selectCertificate>, clock: () => number, { refuse }: { refuse?: string } = {}) {
  const infos: string[] = []
  const warnings: string[] = []
  const tried: string[] = []
  const swapped: string[] = []
  const stop = watchCertificate(selection, (pair: { certFile: string }) => {
    tried.push(pair.certFile)
    if (refuse) throw new Error(refuse)
    swapped.push(pair.certFile)
  }, {
    interval: 20,
    settle: 10,
    dateCheck: 10,
    now: clock,
    log: { info: (message: string) => { infos.push(message) }, warn: (message: string) => { warnings.push(message) } },
  })
  return { infos, warnings, tried, swapped, stop }
}

test('a server left running warns once when its pair enters the last 30 days, and once more when it expires', async () => {
  const base = place(join(folder('dates'), HOST), VALID)
  const end = Date.UTC(2099, 11, 31)
  let clock = end - 40 * DAY_MS
  const { warnings, swapped, stop } = watching(selectCertificate(HOST, { locations: [base], now: clock }), () => clock)
  try {
    await pause(100)
    assert.deepEqual(warnings, [], '40 days before the end there is nothing to say')

    clock = end - 29 * DAY_MS
    await until('the 30-day warning', () => warnings.length > 0, 5_000)
    clock = end - 28 * DAY_MS
    await pause(100)
    assert.deepEqual(warnings, [
      `[vite] The HTTPS certificate being served ends soon (ends 2099-12-31, in 29 day(s): ${base}.crt). Renew it: ${renewCommand(HOST, dirname(base))}`,
    ], 'given once')

    clock = end + 1
    await until('the expiry warning', () => warnings.length > 1, 5_000)
    clock = end + 2 * DAY_MS
    await pause(100)
    // The hourly choice finds no pair fit to serve, and says nothing of it: this warning is the one that counts.
    assert.equal(warnings.length, 2, `given once: ${warnings.join('\n')}`)
    assert.equal(warnings[1], `[vite] The HTTPS certificate being served has expired, and phones refuse it (expired 2099-12-31: ${base}.crt). ` +
      `Renew it: ${renewCommand(HOST, dirname(base))}`)
    assert.deepEqual(swapped, [], 'with one place, there is no other pair to swap in')
  } finally {
    stop()
  }
})

test('a pair already in its last 30 days when Vite started is not warned about again until it expires', async () => {
  const base = place(join(folder('dates-late'), HOST), VALID)
  const end = Date.UTC(2099, 11, 31)
  let clock = end - 10 * DAY_MS
  const selection = selectCertificate(HOST, { locations: [base], now: clock })
  assert.equal(selection.state, 'expiring', 'vite.config.ts warns about this one as it starts')
  const { warnings, swapped, stop } = watching(selection, () => clock)
  try {
    await pause(100)
    assert.deepEqual(warnings, [], 'the startup warning is not repeated')
    clock = end
    await until('the expiry warning', () => warnings.length > 0, 5_000)
    await pause(100)
    assert.deepEqual(warnings, [
      `[vite] The HTTPS certificate being served has expired, and phones refuse it (expired 2099-12-31: ${base}.crt). Renew it: ${renewCommand(HOST, dirname(base))}`,
    ])
    assert.deepEqual(swapped, [])
  } finally {
    stop()
  }
})

test('when the pair served expires, the hourly choice serves another fit to serve from another place, with no file changing', async () => {
  // The pair issued last (2026-08-08) ends 2026-11-06; the one in the other place runs to 2099.
  const a = place(join(folder('clock-a'), HOST), EXPIRED)
  const b = place(join(folder('clock-b'), HOST), VALID)
  let clock = Date.UTC(2026, 8, 1)
  const selection = selectCertificate(HOST, { locations: [a, b], now: clock })
  assert.equal(selection.chosen?.certFile, `${a}.crt`, 'on 2026-09-01 the pair issued last is served')
  const { infos, warnings, swapped, stop } = watching(selection, () => clock)
  try {
    await pause(100)
    assert.deepEqual([infos, warnings, swapped], [[], [], []], 'while it is valid, the hourly choice keeps it and says nothing')

    clock = Date.UTC(2026, 10, 7)
    await until('the other pair to be served', () => swapped.length > 0, 5_000)
    await pause(100)
    assert.deepEqual(swapped, [`${b}.crt`], 'served once')
    assert.deepEqual(infos, [`[vite] Now serving the newest HTTPS certificate fit to serve today, valid until 2099-12-31: ${b}.crt`])
    assert.deepEqual(warnings, [], 'the pair that expired is no longer served, so there is no expiry to warn of')
  } finally {
    stop()
  }
})

test('a renewal not yet valid by this machine\'s clock is said once, and served at the first hourly choice after it is valid', async () => {
  // The renewal (valid from 2026-06-01) is in place when Vite starts on 2026-03-01, by a clock that is behind. No file
  // changes after that, so what serves it is the clock.
  const a = place(join(folder('early-a'), HOST), VALID)
  const b = place(join(folder('early-b'), HOST), NEWER)
  let clock = Date.UTC(2026, 2, 1)
  const selection = selectCertificate(HOST, { locations: [a, b], now: clock })
  assert.equal(selection.chosen?.certFile, `${a}.crt`, 'the older pair is the one valid now')
  const { infos, warnings, swapped, stop } = watching(selection, () => clock)
  const early = `[vite] Serving the older HTTPS certificate until the newer one is valid: not valid until 2026-06-01 ` +
    `(is this machine's clock right?): ${b}.crt`
  try {
    await pause(100)
    assert.deepEqual(warnings, [early], 'said once, though each hourly choice passes it over again')
    assert.deepEqual(swapped, [], 'and not served')

    clock = Date.UTC(2026, 6, 1)
    await until('the renewal to be served', () => swapped.length > 0, 5_000)
    await pause(100)
    assert.deepEqual(swapped, [`${b}.crt`])
    assert.deepEqual(infos, [`[vite] Now serving the newest HTTPS certificate fit to serve today, valid until 2096-06-01: ${b}.crt`])
    assert.deepEqual(warnings, [early], 'with nothing more to say')
  } finally {
    stop()
  }
})

test('a renewal that lands while Vite runs, not yet valid by its clock, is said once as it lands, and served once valid', async () => {
  const a = place(join(folder('landing-a'), HOST), VALID)
  const b = join(folder('landing-b'), HOST)
  let clock = Date.UTC(2026, 2, 1)
  const { infos, warnings, swapped, stop } = watching(selectCertificate(HOST, { locations: [a, b], now: clock }), () => clock)
  try {
    await pause(100)
    assert.deepEqual(warnings, [], 'nothing waits yet')

    place(b, NEWER)
    await until('the renewal to be said', () => warnings.length > 0, 5_000)
    // The file change and each hourly choice both see it.
    await pause(300)
    assert.deepEqual(warnings, [
      `[vite] Serving the older HTTPS certificate until the newer one is valid: not valid until 2026-06-01 (is this machine's clock right?): ${b}.crt`,
    ], 'said once')
    assert.deepEqual([infos, swapped], [[], []], 'and not served')

    // From here only the clock changes.
    clock = Date.UTC(2026, 6, 1)
    await until('the renewal to be served', () => swapped.length > 0, 5_000)
    await pause(100)
    assert.deepEqual(swapped, [`${b}.crt`])
    assert.equal(infos.length, 1, infos.join('\n'))
    assert.ok(infos[0]!.endsWith(`, valid until 2096-06-01: ${b}.crt`), infos[0])
    assert.equal(warnings.length, 1, warnings.join('\n'))
  } finally {
    stop()
  }
})

test('a pair the hourly choice picks and the server cannot load is said once, and the pair being served stays', async () => {
  // As above, the renewal waits on the clock, so only the clock's choice picks it. Then the server refuses it.
  const a = place(join(folder('unloadable-a'), HOST), VALID)
  const b = place(join(folder('unloadable-b'), HOST), NEWER)
  let clock = Date.UTC(2026, 2, 1)
  const selection = selectCertificate(HOST, { locations: [a, b], now: clock })
  const { infos, warnings, tried, swapped, stop } = watching(selection, () => clock, { refuse: 'no usable key' })
  try {
    await pause(100)
    assert.equal(warnings.length, 1, `the renewal that waits: ${warnings.join('\n')}`)

    clock = Date.UTC(2026, 6, 1)
    await until('the hourly choice to try the renewal again', () => tried.length > 2, 5_000)
    await pause(100)
    assert.deepEqual(warnings.slice(1), [`[vite] Kept the HTTPS certificate being served: ${b}.crt did not load (no usable key)`],
      'said once, though each hourly choice tries it again')
    assert.deepEqual([infos, swapped], [[], []], 'and the pair being served stays')
  } finally {
    stop()
  }
})

// ── npm run device:preflight ────────────────────────────────────────────────

/** A port nothing listens on. */
function closedPort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createNetServer()
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => done(port))
    })
  })
}

/** A stand-in `tailscale` in the folder `bin`, whose `status --json` names this machine `name`. */
function fakeTailscale(bin: string, name: string): void {
  const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${name}.` } })
  writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\necho '${status}'\n`, { mode: 0o755 })
}

/**
 * Node running `args` to its end, without blocking this process: a server the test runs here must go on answering.
 * Resolves to the exit status and what it printed, stdout then stderr.
 */
function runNode(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }): Promise<{ status: number | null; out: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    child.once('error', fail)
    child.once('close', (status) => done({ status, out: `${stdout}${stderr}` }))
  })
}

/**
 * The preflight run for host 127.0.0.1 in a scratch working folder, where `place` puts a pair, with a scratch HOME,
 * closed ports and a PATH with no tailscale CLI, or with one that says this machine is `thisMachine`. `clockAt`, when
 * given, is the time the script's clock reads; `vitePort`, when given, is the box's Vite port. Returns the working
 * folder with the run.
 */
async function preflight({ place: setUp, clockAt, thisMachine, vitePort }: {
  place?: (cwd: string, home: string) => void
  clockAt?: number
  thisMachine?: string
  vitePort?: number
} = {}) {
  const cwd = folder('preflight-cwd')
  const home = folder('preflight-home')
  const bin = folder('preflight-path')
  setUp?.(cwd, home)
  if (thisMachine) fakeTailscale(bin, thisMachine)
  const clock = clockAt === undefined ? [] : ['--import', `data:text/javascript,const now=Date.now;Date.now=()=>now()+${clockAt - Date.now()}`]
  const { status, out } = await runNode([...clock, join(ROOT, 'scripts/device-preflight.mjs')], {
    cwd,
    timeout: 60_000,
    env: {
      PATH: bin,
      HOME: home,
      USERPROFILE: home, // where Windows keeps it
      TAILSCALE_HOSTNAME: '127.0.0.1',
      VITE_PORT: String(vitePort ?? await closedPort()),
      PORT: String(await closedPort()),
    },
  })
  const line = out.match(/^(PASS|FAIL|WARN)\s+https certificate\s+(.*)$/m)
  return { status, row: line?.[1], detail: line?.[2] ?? '', out, cwd }
}

test('the preflight fails on an expired certificate, with the command that renews it in the folder it read', async () => {
  const { status, row, detail, out, cwd } = await preflight({ place: (cwd) => place(join(cwd, '127.0.0.1'), EXPIRED) })
  assert.equal(row, 'FAIL', out)
  assert.match(detail, /expired 2026-11-06/)
  assert.ok(detail.endsWith(`Renew it, then start again: ${renewCommand('127.0.0.1', cwd)}`), detail)
  assert.equal(status, 1)
})

test('the preflight warns inside 30 days of the end, and passes before that', async () => {
  const atCwd = (cwd: string) => place(join(cwd, '127.0.0.1'), VALID)
  // Midday, 10.5 days before the end: the script starts a moment after the clock is set, and days are counted whole.
  const late = await preflight({ place: atCwd, clockAt: Date.UTC(2099, 11, 20, 12) })
  assert.equal(late.row, 'WARN', late.out)
  assert.match(late.detail, /ends 2099-12-31, in 10 day\(s\)/)
  assert.ok(late.detail.endsWith(`Renew it: ${renewCommand('127.0.0.1', late.cwd)}`), late.detail)

  const now = await preflight({ place: atCwd })
  assert.equal(now.row, 'PASS', now.out)
  assert.match(now.detail, /^valid until 2099-12-31: /)
})

test('the preflight reads the places Vite reads, and warns when it finds no pair', async () => {
  const container = await preflight({
    place: (_cwd, home) => place(join(home, 'Library/Containers/io.tailscale.ipn.macos/Data/127.0.0.1'), VALID),
  })
  assert.equal(container.row, 'PASS', container.out)

  // With no pair here, and no CLI to say whether this is the box, the row says to issue one on the box, not here.
  const none = await preflight()
  assert.equal(none.row, 'WARN', none.out)
  assert.match(none.detail, /^none for 127\.0\.0\.1 .*self-signed/)
  assert.ok(none.detail.endsWith('Issue one on the box that serves the app, from its repo root: tailscale cert 127.0.0.1, or ' +
    'systemctl --user start cscan-cert on a systemd box'), none.detail)
  assert.ok(!none.detail.includes(none.cwd), none.detail)
})

/** An HTTPS server on 127.0.0.1 that hands out `pair`, as the box's Vite does, and answers every request 404. */
async function boxServing(pair: Pair): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createHttpsServer(read(pair), (_request, response) => { response.writeHead(404).end() })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise((done) => {
      server.closeAllConnections()
      server.close(() => done())
    }),
  }
}

test('from another machine the preflight judges the certificate the box serves, not the files where it runs', {
  skip: process.platform === 'win32' && 'the stand-in tailscale CLI is a sh script',
}, async () => {
  // The CLI says this machine is dev-mac, not the host. Its working folder holds an expired pair for the host, which
  // the row on the box would FAIL (the test above): from here it is not read.
  const offTheBox = { thisMachine: 'dev-mac.example.ts.net', place: (cwd: string) => { place(join(cwd, '127.0.0.1'), EXPIRED) } }
  const served = /the certificate 127\.0\.0\.1:\d+ serves/.source
  // This machine's folder means nothing on the box: the row names the box's repo root, and the unit that renews there.
  const renew = /Renew it on the box that serves the app, from its repo root: tailscale cert 127\.0\.0\.1, or systemctl --user start cscan-cert on a systemd box$/.source
  const cases: Array<[Pair, string, RegExp]> = [
    [VALID, 'PASS', new RegExp(`^valid until 2099-12-31: ${served}$`)],
    [EXPIRED, 'FAIL', new RegExp(`^expired 2026-11-06: ${served}, and phones refuse it\\. ${renew}`)],
    // Vite's own self-signed certificate does not name the host either: phones do not trust it.
    [WRONG_HOST, 'WARN', new RegExp(`^${served} is for DNS:other-box\\.example\\.ts\\.net, not 127\\.0\\.0\\.1, so phones do not trust it\\. ${renew}`)],
  ]
  for (const [pair, row, detail] of cases) {
    const box = await boxServing(pair)
    try {
      const run = await preflight({ ...offTheBox, vitePort: box.port })
      assert.equal(run.row, row, run.out)
      assert.match(run.detail, detail)
    } finally {
      await box.close()
    }
  }

  const box = await boxServing(VALID)
  try {
    const late = await preflight({ ...offTheBox, vitePort: box.port, clockAt: Date.UTC(2099, 11, 20, 12) })
    assert.equal(late.row, 'WARN', late.out)
    assert.match(late.detail, new RegExp(`^ends 2099-12-31, in 10 day\\(s\\): ${served}\\. ${renew}`))

    // On the box, which the CLI names as the host itself, the files are read as before, whatever the port serves.
    const onTheBox = await preflight({ ...offTheBox, thisMachine: '127.0.0.1', vitePort: box.port })
    assert.equal(onTheBox.row, 'FAIL', onTheBox.out)
    assert.match(onTheBox.detail, /^No HTTPS certificate for 127\.0\.0\.1 is fit to serve \(expired 2026-11-06: /)
  } finally {
    await box.close()
  }

  // Nothing answers on the box's port: no certificate was read, which fails as the page checks do.
  const nothing = await preflight({ ...offTheBox })
  assert.equal(nothing.row, 'FAIL', nothing.out)
  assert.match(nothing.detail, /^no certificate read from 127\.0\.0\.1:\d+: ECONNREFUSED$/)
})

// ── scripts/check-cert.mjs and the systemd units ────────────────────────────

/**
 * check-cert.mjs run in a scratch working folder, where `place` puts a pair, with a scratch HOME and `env`; returns
 * the folder with the run.
 */
function checkCert({ place: setUp, env = { TAILSCALE_HOSTNAME: '127.0.0.1' } }: {
  place?: (cwd: string) => void
  env?: Record<string, string>
} = {}) {
  const cwd = folder('check-cwd')
  const home = folder('check-home')
  setUp?.(cwd)
  const run = spawnSync(process.execPath, [join(ROOT, 'scripts/check-cert.mjs')], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: folder('check-path'), HOME: home, USERPROFILE: home, ...env },
  })
  return { status: run.status, out: `${run.stdout}${run.stderr}`, cwd }
}

test('check-cert fails, with the command that renews the pair and the unit that does, exactly when Vite would refuse to start', () => {
  const expiredHere = (cwd: string) => { place(join(cwd, '127.0.0.1'), EXPIRED) }
  const expired = checkCert({ place: expiredHere })
  assert.equal(expired.status, 1, expired.out)
  const [failLine, orLine] = expired.out.trimEnd().split('\n')
  assert.match(failLine!, /^\[check-cert\] FAIL https certificate {2}No HTTPS certificate for 127\.0\.0\.1 is fit to serve \(expired 2026-11-06: /)
  // cscan-web runs it in the repo root, where cscan-cert writes the pair and Vite reads it.
  assert.ok(failLine!.endsWith(`Renew it, then start again: ${renewCommand('127.0.0.1', expired.cwd)}`), failLine)
  assert.equal(orLine, `[check-cert] Or: ${renewServiceCommand()}`, 'the service of this platform')
  assert.equal(renewServiceCommand('linux'), 'systemctl --user start cscan-cert, which renews it and starts cscan-web again if it has failed')
  // A Mac has no systemctl: the cscan-cert LaunchAgent renews the pair, and launchd starts the refused cscan-web again.
  assert.equal(renewServiceCommand('darwin'),
    'launchctl kickstart gui/$(id -u)/com.companionintelligence.cscan-cert, which renews it; cscan-web starts again within 30 s')
  assert.equal(checkCert({ place: expiredHere, env: { VITE_HOSTNAME: '127.0.0.1' } }).status, 1, 'VITE_HOSTNAME names the host when TAILSCALE_HOSTNAME is unset')

  const valid = checkCert({ place: (cwd) => { place(join(cwd, '127.0.0.1'), VALID) } })
  assert.equal(valid.status, 0, valid.out)
  assert.match(valid.out, /^\[check-cert\] PASS https certificate {2}valid until 2099-12-31: /m)

  const none = checkCert()
  assert.equal(none.status, 0, `with no pair, Vite starts on its self-signed certificate: ${none.out}`)
  assert.match(none.out, /WARN https certificate {2}none for 127\.0\.0\.1/)

  const unnamed = checkCert({ place: expiredHere, env: {} })
  assert.equal(unnamed.status, 0, `with no host named, Vite checks as it starts: ${unnamed.out}`)
  assert.match(unnamed.out, /nothing checked here/)
})

const unit = (name: string) => readFileSync(join(ROOT, 'deploy/systemd', name), 'utf8')
/** The values `text` gives `key`, in order. */
const values = (text: string, key: string) => [...text.matchAll(new RegExp(`^${key}=(.*)$`, 'gm'))].map((match) => match[1]!)

test('cscan-web checks the certificate before it builds, and refused starts leave it failed instead of retrying for ever', () => {
  const web = unit('cscan-web.service')
  const [first, ...rest] = values(web, 'ExecStartPre')
  assert.equal(first, '__NODE__ __REPO__/scripts/check-cert.mjs', 'the check is the first thing a start does')
  assert.ok(existsSync(join(ROOT, 'scripts/check-cert.mjs')))
  assert.ok(rest.some((line) => line.includes('run build')), 'the build comes after it')
  const installer = readFileSync(join(ROOT, 'scripts/install-services.sh'), 'utf8')
  for (const placeholder of ['__NODE__', '__REPO__']) assert.ok(installer.includes(`s|${placeholder}|`), `install-services.sh fills in ${placeholder}`)

  // systemd reads the start limit in [Unit]. A refused start takes about a second, then RestartSec: a burst of them
  // must fit in the interval, or the unit retries for ever, as it did when each retry rebuilt the app first.
  const [unitSection] = web.split(/^\[Service\]$/m)
  const interval = Number(values(unitSection!, 'StartLimitIntervalSec')[0])
  const burst = Number(values(unitSection!, 'StartLimitBurst')[0])
  const restartSec = Number(values(web, 'RestartSec')[0])
  assert.deepEqual(values(web, 'Restart'), ['on-failure'])
  assert.ok(burst > 1 && interval > 0, `a start limit is set: ${burst} in ${interval} s`)
  assert.ok(burst * (restartSec + 1) < interval, `${burst} refused starts, each a second and ${restartSec} s apart, fit in ${interval} s`)
})

test('cscan-cert starts again a cscan-web that failed, and leaves a running or stopped one alone', () => {
  const [post, ...more] = values(unit('cscan-cert.service'), 'ExecStartPost')
  assert.deepEqual(more, [])
  // The start limit would refuse a start that comes too soon after the refused ones: reset-failed clears it first.
  assert.match(post!, /is-failed --quiet cscan-web\.service && \S+ --user reset-failed cscan-web\.service && \S+ --user restart cscan-web\.service'$/)
  // A running unit takes the renewed certificate without a restart (the Vite tests below).
  assert.doesNotMatch(post!, /try-restart/)
})

// ── Vite itself ─────────────────────────────────────────────────────────────

/**
 * The repo's vite.config.ts evaluated for `host` (127.0.0.1 unless named) with `home` as HOME and `cwd` as the working
 * folder, so the pairs it finds are the ones placed in that HOME's Tailscale folder or in that folder, never one in
 * this checkout. With `clockAt`, Date.now reads that time while the config is evaluated; with `said`, what it prints
 * goes there instead of the console. HOME, the host name, the working folder, the clock and the console are put back
 * afterwards.
 */
async function repoConfigFor({ home, cwd, host = '127.0.0.1', clockAt, said }: {
  home: string
  cwd: string
  host?: string
  clockAt?: number
  said?: string[]
}): Promise<InlineConfig> {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, TAILSCALE_HOSTNAME: process.env.TAILSCALE_HOSTNAME }
  const before = process.cwd()
  const { now } = Date
  const { log, warn } = console
  process.env.HOME = home
  process.env.USERPROFILE = home // Windows
  process.env.TAILSCALE_HOSTNAME = host
  process.chdir(cwd)
  if (clockAt !== undefined) {
    const shift = clockAt - now()
    Date.now = () => now() + shift
  }
  if (said) {
    console.log = (...parts: unknown[]) => { said.push(parts.join(' ')) }
    console.warn = console.log
  }
  try {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, join(ROOT, 'vite.config.ts'), ROOT, 'silent')
    assert.ok(loaded, 'vite.config.ts loads')
    return loaded.config
  } finally {
    Date.now = now
    console.log = log
    console.warn = warn
    process.chdir(before)
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

/**
 * A HOME whose Tailscale folder holds `pair` for 127.0.0.1, and an empty working folder; returns both and the pair's
 * base path.
 */
function homeWith(pair: Pair): { home: string; cwd: string; base: string } {
  const home = folder('home')
  return { home, cwd: folder('cwd'), base: place(`${home}/Library/Containers/io.tailscale.ipn.macos/Data/127.0.0.1`, pair) }
}

/**
 * The dev server options for `config`: a free port on 127.0.0.1, no watcher, no HMR, a scratch cache. The port is one
 * nothing listens on (closedPort), with strictPort: given port 0 itself, Vite's dev server reads it as no port and takes
 * 5173 (`startServer` in Vite's node chunk), the port a Mac's own Scan server serves on.
 */
async function devOptions(config: InlineConfig, extra: InlineConfig = {}): Promise<InlineConfig> {
  const port = await closedPort()
  return {
    ...config,
    configFile: false,
    cacheDir: folder('cache'),
    logLevel: 'silent',
    clearScreen: false,
    optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
    ...extra,
    server: { ...config.server, host: '127.0.0.1', port, strictPort: true, watch: null, hmr: false, ...extra.server },
  }
}

/** `vite preview`'s options for `config`: a built page in a scratch folder, a free port on 127.0.0.1, a scratch cache. */
function previewOptions(config: InlineConfig, extra: InlineConfig = {}): InlineConfig {
  const outDir = folder('dist')
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><title>built</title>\n')
  return {
    ...config,
    configFile: false,
    cacheDir: folder('cache'),
    logLevel: 'silent',
    build: { ...config.build, outDir },
    ...extra,
    preview: { ...config.preview, host: '127.0.0.1', port: 0, strictPort: false },
  }
}

test('vite and vite preview refuse to start on an expired certificate and print the command; with HTTPS off they start', async () => {
  const expired = homeWith(EXPIRED)
  const config = await repoConfigFor(expired)
  // This platform's command (renewCommand): on a Mac renew-cert.mjs, elsewhere `tailscale cert`.
  const renew = renewCommand('127.0.0.1', expired.cwd).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await assert.rejects(createServer(await devOptions(config)), new RegExp(`expired 2026-11-06[\\s\\S]*Renew it, then start again: ${renew}$`))
  await assert.rejects(preview(previewOptions(config)), new RegExp(`Renew it, then start again: ${renew}$`))

  // vite.http.config.ts turns HTTPS off: no certificate is served, so none is in the way. Its `https: false` is a value
  // Vite's types leave out and its code reads, as there.
  const plain = await createServer(await devOptions(config, { server: { https: false } } as unknown as InlineConfig))
  await plain.listen()
  await plain.close()
})

test('vite warns as it starts when the pair it chose ends within 30 days, with the command that renews it', async () => {
  const { home, cwd, base } = homeWith(VALID)
  const late: string[] = []
  await repoConfigFor({ home, cwd, clockAt: Date.UTC(2099, 11, 20, 12), said: late })
  assert.ok(late.includes(`[vite] The cert ends 2099-12-31, in 10 day(s): ${base}.crt. Renew it: ${renewCommand('127.0.0.1', cwd)}`), late.join('\n'))

  const early: string[] = []
  await repoConfigFor({ home, cwd, said: early })
  assert.ok(early.includes('[vite] Using Tailscale HTTPS cert — trusted on all Tailscale devices'), early.join('\n'))
  assert.ok(!early.some((line) => line.includes('The cert ends')), early.join('\n'))
})

/** The serial number of the certificate a TLS handshake with `port` gets. */
function servedSerial(port: number): Promise<string> {
  return new Promise((done, fail) => {
    const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
      const serial = socket.getPeerCertificate().serialNumber
      socket.end()
      done(serial)
    })
    socket.on('error', fail)
  })
}

/** A Vite logger that keeps what it is given. */
function keepingLogger(lines: string[]): Logger {
  const keep = (message: string) => { lines.push(message) }
  return { info: keep, warn: keep, warnOnce: keep, error: keep, clearScreen: () => {}, hasErrorLogged: () => false, hasWarned: false }
}

/** The two ways the repo's config serves: `vite` (npm start) and `vite preview` (deploy/systemd/cscan-web.service). */
const STARTERS = ['vite', 'vite preview'] as const
type Starter = (typeof STARTERS)[number]

/** `starter` run from `config` on a free port of 127.0.0.1, with what it logs kept in `lines`. */
async function start(starter: Starter, config: InlineConfig, lines: string[]): Promise<{ port: number; close: () => Promise<void> }> {
  const customLogger = keepingLogger(lines)
  if (starter === 'vite') {
    const server = await createServer(await devOptions(config, { customLogger }))
    await server.listen()
    return { port: (server.httpServer!.address() as AddressInfo).port, close: () => server.close() }
  }
  const server = await preview(previewOptions(config, { customLogger }))
  return { port: (server.httpServer.address() as AddressInfo).port, close: () => server.close() }
}

/** For each starter, a config evaluated for a HOME and working folder of its own; one at a time, as each moves the working folder. */
async function configsFor(setUp: () => { home: string; cwd: string; base?: string }) {
  const runs = []
  for (const starter of STARTERS) {
    const { home, cwd, base } = setUp()
    runs.push({ starter, cwd, base, config: await repoConfigFor({ home, cwd }) })
  }
  return runs
}

test('vite and vite preview serve a pair renewed in its place or in another without a restart, and keep theirs when the next one is expired', async () => {
  await Promise.all((await configsFor(() => homeWith(VALID))).map(async ({ starter, cwd, base, config }) => {
    const lines: string[] = []
    const vite = await start(starter, config, lines)
    try {
      assert.equal(await servedSerial(vite.port), '5CA1', `${starter}: the valid pair is served`)

      place(base!, NEWER)
      await until(`${starter}: the renewed pair`, async () => (await servedSerial(vite.port)) === '5CA2')
      assert.ok(lines.some((line) => line.includes('Now serving the renewed HTTPS certificate')), lines.join('\n'))

      place(base!, EXPIRED)
      const turnedDown = (line: string) => line.startsWith('[vite] Kept the HTTPS certificate being served: none for 127.0.0.1 is fit to serve (expired 2026-11-06: ') &&
        line.endsWith(`). Renew it: ${renewCommand('127.0.0.1', cwd)}`)
      await until(`${starter}: the expired pair to be turned down`, () => lines.some(turnedDown))
      assert.equal(await servedSerial(vite.port), '5CA2', `${starter}: an expired pair is not swapped in`)

      // The renewal lands in another of the places Vite read: a plain `tailscale cert` in the working folder, after the
      // pair in Tailscale's own folder expired. It is the one pair fit to serve, so it is served.
      place(join(cwd, '127.0.0.1'), VALID)
      await until(`${starter}: the pair renewed in the working folder`, async () => (await servedSerial(vite.port)) === '5CA1')
    } finally {
      await vite.close()
    }
  }))
})

test('vite and vite preview started on the self-signed certificate serve the first pair issued, without a restart', async () => {
  await Promise.all((await configsFor(() => ({ home: folder('home'), cwd: folder('cwd') }))).map(async ({ starter, cwd, config }) => {
    const lines: string[] = []
    const vite = await start(starter, config, lines)
    try {
      const selfSigned = await servedSerial(vite.port)
      assert.doesNotMatch(selfSigned, /^5CA\d$/, `${starter}: its self-signed certificate is served at first`)

      // An expired pair turns up first: the self-signed certificate stays, and the log says why.
      place(join(cwd, '127.0.0.1'), EXPIRED)
      const keptLine = '[vite] Kept the self-signed HTTPS certificate: none for 127.0.0.1 is fit to serve (expired 2026-11-06: '
      await until(`${starter}: the expired pair to be turned down`, () => lines.some((line) => line.startsWith(keptLine)))
      assert.equal(await servedSerial(vite.port), selfSigned, `${starter}: an expired pair does not take its place`)

      // Then the pair is issued where cscan-cert.service, or `tailscale cert` in the repo root, writes it.
      place(join(cwd, '127.0.0.1'), VALID)
      await until(`${starter}: the first pair issued`, async () => (await servedSerial(vite.port)) === '5CA1')
      const nowLine = `[vite] Now serving the Tailscale HTTPS certificate in place of the self-signed one, valid until 2099-12-31: ${cwd}/127.0.0.1.crt`
      assert.ok(lines.includes(nowLine), lines.join('\n'))
    } finally {
      await vite.close()
    }
  }))
})

test('test:box names its Vite localhost, so an expired certificate for this machine cannot stop a run that needs none', async () => {
  const source = readFileSync(join(ROOT, 'scripts/test-box.mjs'), 'utf8')
  const viteLaunch = source.match(/^launch\('vite',[\s\S]*?^\}\)$/m)?.[0] ?? ''
  assert.match(viteLaunch, /^ {2}TAILSCALE_HOSTNAME: 'localhost',$/m, 'test-box.mjs starts Vite named localhost')

  // This machine's own host (127.0.0.1 here) has only an expired pair, so Vite named for it does not start (the refusal
  // test above). Named localhost, as test:box names it, Vite starts on its self-signed certificate.
  const { home, cwd } = homeWith(EXPIRED)
  const vite = await start('vite', await repoConfigFor({ home, cwd, host: 'localhost' }), [])
  try {
    assert.doesNotMatch(await servedSerial(vite.port), /^5CA\d$/, 'the self-signed certificate is served')
  } finally {
    await vite.close()
  }
})
