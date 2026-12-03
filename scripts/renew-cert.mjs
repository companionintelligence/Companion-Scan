#!/usr/bin/env node
/**
 * renew-cert.mjs — renews this box's Tailscale HTTPS certificate into the working folder, then says which pair Vite
 * serves now.
 *
 *   node scripts/renew-cert.mjs
 *
 * What the cscan-cert LaunchAgent runs on a Mac (deploy/launchd/), the way deploy/systemd/cscan-cert.service runs
 * `tailscale cert` on a Linux box: at log-in, once a week, and an hour after a run that failed. `tailscale cert` asks
 * Let's Encrypt for a new certificate only when the one it holds nears its end, so a run costs nothing otherwise.
 *
 * Tailscale is asked for the pair on stdout (`--cert-file - --key-file -`), and this writes it as `<host>.crt` and
 * `<host>.key` in the working folder, the repo root when the agent runs it: the last of the places Vite reads
 * (certificateLocations). The Tailscale app from the App Store runs its CLI in a sandbox that writes every file into
 * the app's container, and a process launchd starts may not be let into that container. The pair is written only when
 * it is new, the key readable by this user alone, each file whole before it takes the old one's place. A running Vite
 * serves it without a restart (watchCertificate). A pair that is not fit to serve (another host's, a key that does not
 * match) is not written.
 *
 * The host is TAILSCALE_HOSTNAME, then VITE_HOSTNAME, as for check-cert.mjs. The command is `tailscale` on PATH, then
 * the Tailscale app's own binary, as vite.config.ts tries them. Prints the `https certificate` row device:preflight
 * prints. Exit 1 when the renewal failed or no pair is fit to serve, else 0.
 *
 * tests/unit/node/wp-launchd-services.test.ts runs it against a stand-in `tailscale`.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { assessCertificate, certificateRow, describePair, selectCertificate } from './lib/tailscale-cert.mjs'

const TAILSCALE_COMMANDS = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']

const say = (/** @type {string} */ line) => console.log(`[renew-cert] ${line}`)
const complain = (/** @type {string} */ line) => console.error(`[renew-cert] ${line}`)

/**
 * The certificate chain and the key in what `tailscale cert --cert-file - --key-file -` printed: every block before
 * the first private key, then that key. Null when either is missing.
 * @param {string} printed
 */
function splitPair(printed) {
  const keyAt = printed.search(/-----BEGIN [A-Z ]*PRIVATE KEY-----/)
  if (keyAt <= 0) return null
  const cert = printed.slice(0, keyAt).trim()
  const key = printed.slice(keyAt).trim()
  return cert.includes('-----BEGIN CERTIFICATE-----') ? { cert: Buffer.from(`${cert}\n`), key: Buffer.from(`${key}\n`) } : null
}

/**
 * Puts `bytes` at `file` unless it holds them already: written whole to a file beside it, then renamed into place.
 * The file beside it keeps the extension last (`<host>.<pid>.tmp.key`): a run stopped before the rename (launchd's
 * SIGTERM, a power cut) leaves it in the repo root, where .gitignore's `*.key` and Vite's deny list (vite.config.ts)
 * must still match it.
 * @param {string} file
 * @param {Buffer} bytes
 * @param {number} mode
 */
function replaceIfChanged(file, bytes, mode) {
  try {
    if (fs.readFileSync(file).equals(bytes)) return false
  } catch { /* not there yet */ }
  const extension = path.extname(file)
  const temporary = `${file.slice(0, file.length - extension.length)}.${process.pid}.tmp${extension}`
  fs.writeFileSync(temporary, bytes, { mode, flag: 'wx' })
  try {
    fs.chmodSync(temporary, mode)
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
  return true
}

/** Runs the first tailscale command there is with `args`, its stdout captured. */
function tailscale(/** @type {string[]} */ args) {
  for (const command of TAILSCALE_COMMANDS) {
    const run = spawnSync(command, args, { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] })
    if (/** @type {NodeJS.ErrnoException | undefined} */ (run.error)?.code === 'ENOENT') continue
    return { command, ...run }
  }
  return null
}

const host = process.env.TAILSCALE_HOSTNAME || process.env.VITE_HOSTNAME
if (!host) {
  complain('TAILSCALE_HOSTNAME and VITE_HOSTNAME are unset, so there is no host to renew. Set TAILSCALE_HOSTNAME in the env file.')
  process.exit(1)
}

let renewed = false
const run = tailscale(['cert', '--cert-file', '-', '--key-file', '-', host])
if (!run) {
  complain(`No tailscale command found (tried ${TAILSCALE_COMMANDS.join(', ')}). Install Tailscale, or put its CLI on PATH.`)
} else if (run.status !== 0) {
  const why = (run.stderr || run.error?.message || `exit ${run.status ?? run.signal}`).trim()
  complain(`${run.command} cert ${host} failed: ${why}`)
} else {
  const pair = splitPair(run.stdout)
  const fit = pair && assessCertificate(pair, host)
  if (!pair || !fit) {
    complain(`${run.command} cert ${host} printed no certificate and key, so nothing was written.`)
  } else if (fit.status !== 'valid' && fit.status !== 'expiring') {
    complain(`The pair ${run.command} handed over is not fit to serve, so it was not written: ` +
      describePair({ ...fit, certFile: 'its certificate', keyFile: 'its key' }, host))
  } else {
    const base = path.join(process.cwd(), host)
    const changed = [replaceIfChanged(`${base}.crt`, pair.cert, 0o644), replaceIfChanged(`${base}.key`, pair.key, 0o600)]
    say(changed.some(Boolean) ? `Wrote the pair to ${base}.crt and ${base}.key` : `${base}.crt and ${base}.key are current`)
    renewed = true
  }
}

// What Vite serves now, renewed or not: the row names the command that renews the pair when it is due.
const [status, detail] = certificateRow(selectCertificate(host))
const line = `${status} https certificate  ${detail}`
if (status === 'FAIL') complain(line)
else say(line)
process.exitCode = renewed && status !== 'FAIL' ? 0 : 1
