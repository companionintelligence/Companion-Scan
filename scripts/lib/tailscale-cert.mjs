/**
 * The HTTPS certificate the Vite server gives phones: which pair of files it serves, whether that pair is fit to
 * serve, and serving a renewed pair without a restart. vite.config.ts serves the pair selectCertificate picks, and
 * the `https certificate` row of `npm run device:preflight` (scripts/device-preflight.mjs) reports on the same pick,
 * so on the box the row speaks for the files Vite serves; from another machine it judges the certificate the box hands
 * out (servedCertificateRow).
 *
 * `tailscale cert <host>` writes a Let's Encrypt certificate, good for 90 days, and its key as `<host>.crt` and
 * `<host>.key`. Vite used to serve the first pair it could read, read it once at startup, and look at nothing in it:
 * an expired certificate, one issued for another name, or a key from another pair went to phones as it was, and
 * nothing on the box said so. Now:
 * - every place is read, and a certificate that does not name the host is left out;
 * - of the rest, the newest one valid now whose key matches is served, with a warning when it ends within
 *   EXPIRY_WARNING_DAYS;
 * - when the host has certificate files and none is fit to serve (expired, not valid yet, a key that does not match,
 *   a file that is not a certificate), Vite does not start, and prints the command that renews the pair and the folder
 *   to run it in;
 * - with no pair for the host, Vite serves its self-signed certificate, as before;
 * - while Vite runs, that choice is made again whenever a file in those places changes, and every hour, so the pair
 *   served is still the newest one valid then: a pair issued or renewed in any of the places is served without a
 *   restart, also when Vite started on its self-signed certificate, as soon as it is fit to serve (a renewal not yet
 *   valid on this machine's clock is reported once, and served at the first hourly check after it becomes valid), and
 *   when the pair served expires, another one fit to serve takes its place. A Vite left running warns when the pair it
 *   serves enters its last EXPIRY_WARNING_DAYS, and again when it expires (watchCertificate).
 *
 * Renewing on a schedule is not done here: on a Linux box deploy/systemd/cscan-cert.timer does it, on a Mac the
 * cscan-cert LaunchAgent runs scripts/renew-cert.mjs, and scripts/check-cert.mjs stops cscan-web before its build when
 * no pair is fit to serve.
 * tests/unit/node/wp-tailscale-cert.test.ts holds this, with fixed certificates in tests/fixtures/tailscale-cert/.
 */
import { X509Certificate, createPrivateKey } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'

/** A certificate that ends within this many days is still served, with a warning to renew it. */
export const EXPIRY_WARNING_DAYS = 30

/**
 * @typedef {object} Assessment
 * @property {'valid' | 'expiring' | 'expired' | 'not-yet-valid' | 'key-mismatch' | 'other-host' | 'unreadable'} status
 * @property {Date} [validFrom]
 * @property {Date} [validTo]
 * @property {number} [daysLeft]
 * @property {string} [names]
 *
 * @typedef {Assessment & { certFile: string, keyFile: string, cert: Buffer, key: Buffer }} Pair
 *
 * @typedef {object} Selection
 * @property {string} host
 * @property {string[]} locations
 * @property {'ok' | 'expiring' | 'blocked' | 'none'} state
 * @property {Pair | null} chosen
 * @property {Pair[]} pairs
 */

const DAY_MS = 24 * 60 * 60 * 1000
/** How often the files of a served pair are checked for a change. */
const RELOAD_POLL_MS = 2_000
/** How long a change is left to settle before the pair is read: a renewal writes two files. */
const RELOAD_SETTLE_MS = 500
/** How often a running Vite looks at the dates of the pair it serves. */
const DATE_CHECK_MS = 60 * 60 * 1000

/**
 * The command that writes a fresh pair for `host` into `cwd`, the working folder Vite reads, which is the last place
 * certificateLocations names. On Linux `tailscale cert` writes into the folder it runs in, so the command goes there
 * first, written for a POSIX shell. On a Mac the App Store build writes into its container wherever it runs, so the
 * command is scripts/renew-cert.mjs, which asks either build for the pair on stdout and writes it into the folder it
 * runs in, the repo root, as the cscan-cert LaunchAgent does. On Windows neither cmd, which takes single quotes as they
 * are, nor Windows PowerShell, which has no &&, runs a `cd`, so the folder is named in words. `cwd` null gives the bare
 * command, for a box whose folder is not known here.
 * @param {string} host
 * @param {string | null} [cwd]
 * @param {string} [platform]
 */
export function renewCommand(host, cwd = process.cwd(), platform = process.platform) {
  const command = `tailscale cert ${host}`
  if (cwd === null) return command
  if (platform === 'darwin') return `cd ${shellWord(cwd)} && TAILSCALE_HOSTNAME=${shellWord(host)} node scripts/renew-cert.mjs`
  return platform === 'win32' ? `${command}, run in ${cwd}` : `cd ${shellWord(cwd)} && ${command}`
}

/**
 * What renews the pair of a box that runs the services and brings a refused cscan-web back, as check-cert.mjs says it
 * after a refusal: the cscan-cert unit on Linux (deploy/systemd), which starts a failed cscan-web again; on a Mac the
 * cscan-cert LaunchAgent (deploy/launchd), after which launchd starts cscan-web again within its 30 s ThrottleInterval.
 * @param {string} [platform]
 */
export function renewServiceCommand(platform = process.platform) {
  return platform === 'darwin'
    ? 'launchctl kickstart gui/$(id -u)/com.companionintelligence.cscan-cert, which renews it; cscan-web starts again within 30 s'
    : 'systemctl --user start cscan-cert, which renews it and starts cscan-web again if it has failed'
}

/**
 * renewCommand for `selection`'s host, run in the folder of its last place: the working folder as it was when
 * certificateLocations named the places, whatever it is when the command is printed.
 * @param {Selection} selection
 */
export function renewCommandFor({ host, locations }) {
  const last = locations.at(-1)
  return renewCommand(host, last === undefined ? null : path.dirname(last))
}

/**
 * Where and how to renew `host`'s pair, for a machine that does not know the box's folder: from the box's repo root,
 * or through cscan-cert on a box that runs the systemd units.
 * @param {string} host
 */
function renewOnTheBox(host) {
  return `on the box that serves the app, from its repo root: ${renewCommand(host, null)}, or ` +
    'systemctl --user start cscan-cert on a systemd box'
}

/**
 * `text` as one word of a POSIX shell command: as it is when a shell reads each of its characters as itself, else in
 * single quotes, a single quote in it written as '\''.
 * @param {string} text
 */
function shellWord(text) {
  return /^[\w./:@%+,-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`
}

/**
 * The places `tailscale cert` leaves `<host>.crt` and `<host>.key`, each without its extension.
 *
 * Where it leaves them differs per platform, and a miss here is not cosmetic: without a trusted certificate a phone
 * cannot use getUserMedia, so the whole capture path is dead on that device. These are Let's Encrypt certificates and
 * are trusted by every Tailscale device, unlike the self-signed fallback.
 *
 * The list was macOS + one Linux path until it was measured on Windows and on a systemd distro, where both missed.
 * Every place is read; the order only settles which of two equally new pairs is served. The working folder comes
 * last: it is what a plain `tailscale cert <host>` in the repo root writes, and what deploy/systemd/cscan-cert.service
 * renews.
 * @param {string} host
 * @param {{ home?: string, cwd?: string, platform?: string, programData?: string }} [where]
 * @returns {string[]}
 */
export function certificateLocations(host, {
  home = os.homedir(),
  cwd = process.cwd(),
  platform = process.platform,
  programData = process.env.ProgramData,
} = {}) {
  return [
    // macOS: the App Store build is sandboxed and writes into its container.
    `${home}/Library/Containers/io.tailscale.ipn.macos/Data/${host}`,
    // Linux/BSD: the historical state dir, still used by the static packages.
    `/var/db/tailscale/certs/${host}`,
    // Linux: the systemd/deb/rpm default since 1.34. Distro installs once fell through to the self-signed cert
    // because this place was missing.
    `/var/lib/tailscale/certs/${host}`,
    // Windows: the service writes under ProgramData. Resolved from the env var rather than hardcoding C:\ProgramData,
    // which is wrong on relocated installs.
    ...(platform === 'win32' && programData ? [`${programData}\\Tailscale\\certs\\${host}`] : []),
    // Anywhere: whatever `tailscale cert <host>` wrote into the working dir.
    `${cwd}/${host}`,
  ]
}

/**
 * What one pair is worth to `host` at `now` (ms since the epoch), as `status`:
 * - `other-host`: the certificate does not name `host`, so the pair is left out;
 * - `unreadable`: the .crt file is not a certificate;
 * - `not-yet-valid` or `expired`: `now` is outside the certificate's dates;
 * - `key-mismatch`: the .key file does not hold the certificate's key;
 * - `expiring`: fit to serve, and it ends within EXPIRY_WARNING_DAYS;
 * - `valid`: fit to serve.
 * With the certificate's dates (`validFrom`, `validTo`), the whole days it has left, and the names it is for. Without
 * a key (a certificate a server handed out, which keeps its key to itself), everything but the key is judged.
 * @param {{ cert: Buffer, key?: Buffer }} pair
 * @param {string} host
 * @param {number} [now]
 * @returns {Assessment}
 */
export function assessCertificate({ cert, key }, host, now = Date.now()) {
  let x509
  try {
    x509 = new X509Certificate(cert)
  } catch {
    return { status: 'unreadable' }
  }
  const facts = {
    validFrom: x509.validFromDate,
    validTo: x509.validToDate,
    daysLeft: Math.floor((x509.validToDate.getTime() - now) / DAY_MS),
    names: x509.subjectAltName ?? x509.subject,
  }
  const named = net.isIP(host) ? x509.checkIP(host) : x509.checkHost(host)
  if (named === undefined) return { status: 'other-host', ...facts }
  if (now < facts.validFrom.getTime()) return { status: 'not-yet-valid', ...facts }
  if (now >= facts.validTo.getTime()) return { status: 'expired', ...facts }
  if (key !== undefined && !holdsKeyOf(x509, key)) return { status: 'key-mismatch', ...facts }
  return { status: facts.validTo.getTime() - now < EXPIRY_WARNING_DAYS * DAY_MS ? 'expiring' : 'valid', ...facts }
}

/**
 * @param {X509Certificate} x509
 * @param {Buffer} key
 */
function holdsKeyOf(x509, key) {
  try {
    return x509.checkPrivateKey(createPrivateKey(key))
  } catch {
    return false
  }
}

/**
 * Reads the pair at each of `locations` and picks the one to serve for `host`. `state` is:
 * - `ok`, or `expiring` (it ends within EXPIRY_WARNING_DAYS), with that pair as `chosen`;
 * - `blocked`: the host has pairs, and none is fit to serve, so Vite will not start with HTTPS;
 * - `none`: the host has no pair (pairs for other names do not count), so Vite serves a self-signed certificate.
 * `pairs` is every pair read, newest first, each with its files, its bytes and its assessment. A place where either
 * file is missing or cannot be read is passed over, as it always was.
 * @param {string} host
 * @param {{ locations?: string[], now?: number }} [options]
 * @returns {Selection}
 */
export function selectCertificate(host, { locations = certificateLocations(host), now = Date.now() } = {}) {
  const pairs = []
  for (const base of locations) {
    const certFile = `${base}.crt`
    const keyFile = `${base}.key`
    let cert
    let key
    try {
      cert = fs.readFileSync(certFile)
      key = fs.readFileSync(keyFile)
    } catch {
      continue
    }
    pairs.push({ certFile, keyFile, cert, key, ...assessCertificate({ cert, key }, host, now) })
  }
  // Newest is the latest issued, then the latest to end. The sort is stable, so on a tie the earlier place wins.
  const time = (/** @type {Date | undefined} */ date) => date?.getTime() ?? 0
  pairs.sort((a, b) => time(b.validFrom) - time(a.validFrom) || time(b.validTo) - time(a.validTo))
  const chosen = pairs.find((pair) => pair.status === 'valid' || pair.status === 'expiring') ?? null
  const state = chosen
    ? (chosen.status === 'expiring' ? 'expiring' : 'ok')
    : (pairs.some((pair) => pair.status !== 'other-host') ? 'blocked' : 'none')
  return { host, locations, state, chosen, pairs }
}

const day = (/** @type {Date | undefined} */ date) => date?.toISOString().slice(0, 10)

/**
 * One line on what a pair is, for `host`: when it ends, or why it is not served.
 * @param {Assessment & { certFile: string, keyFile?: string }} pair
 * @param {string} host
 */
export function describePair(pair, host) {
  switch (pair.status) {
    case 'valid': return `valid until ${day(pair.validTo)}: ${pair.certFile}`
    case 'expiring': return `ends ${day(pair.validTo)}, in ${pair.daysLeft} day(s): ${pair.certFile}`
    case 'expired': return `expired ${day(pair.validTo)}: ${pair.certFile}`
    case 'not-yet-valid': return `not valid until ${day(pair.validFrom)} (is this machine's clock right?): ${pair.certFile}`
    case 'key-mismatch': return `${pair.keyFile} is not the key of ${pair.certFile}`
    case 'unreadable': return `${pair.certFile} is not a certificate`
    default: return `${pair.certFile} is for ${pair.names}, not ${host}`
  }
}

/**
 * What is wrong with each pair `selection` read for its host, in one line.
 * @param {Selection} selection
 */
function unfitPairs(selection) {
  return selection.pairs.filter((pair) => pair.status !== 'other-host').map((pair) => describePair(pair, selection.host)).join('; ')
}

/**
 * Why `vite` and `vite preview` will not start with a `blocked` selection, and the command that fixes it.
 * @param {Selection} selection
 */
export function refusal(selection) {
  return `No HTTPS certificate for ${selection.host} is fit to serve (${unfitPairs(selection)}), and phones refuse one ` +
    `that is not, so \`vite\` and \`vite preview\` will not start. Renew it, then start again: ${renewCommandFor(selection)}`
}

/**
 * The `https certificate` row of `npm run device:preflight`, as [status, detail]: PASS for a pair fit to serve; WARN
 * for one that ends within EXPIRY_WARNING_DAYS, or for no pair at all (Vite then serves a self-signed certificate,
 * which iOS does not trust); FAIL when Vite will not start. Where pairs were read, the command that renews them runs in
 * this machine's working folder, the last of the places (renewCommandFor). With none, this may not be the box (the
 * preflight reads the files here when it cannot tell), so the row says how to issue one on the box, as
 * servedCertificateRow does.
 * @param {Selection} selection
 * @returns {['PASS' | 'WARN' | 'FAIL', string]}
 */
export function certificateRow(selection) {
  const { host, state, chosen, pairs } = selection
  if (chosen && state === 'expiring') return ['WARN', `${describePair(chosen, host)}. Renew it: ${renewCommandFor(selection)}`]
  if (chosen) return ['PASS', describePair(chosen, host)]
  if (state === 'blocked') return ['FAIL', refusal(selection)]
  const leftOut = pairs.map((pair) => ` (${describePair(pair, host)})`).join('')
  return ['WARN', `none for ${host} where Vite looks on this machine${leftOut}: Vite serves a self-signed one, ` +
    `which iOS does not trust. Issue one ${renewOnTheBox(host)}`]
}

/**
 * The certificate the HTTPS server at `host`:`port` hands out, as DER, from a TLS handshake that accepts any
 * certificate (the caller judges it). Rejects when no handshake completes within `timeout` ms.
 * @param {string} host
 * @param {number} port
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<Buffer>}
 */
export function servedCertificate(host, port, { timeout = 8_000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      // The name a phone asks for, so a server with a certificate per name hands out the phone's. An address is never
      // sent as a name (RFC 6066).
      ...(net.isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: false,
    }, () => {
      const peer = socket.getPeerX509Certificate()
      socket.destroy()
      if (peer) resolve(peer.raw)
      else reject(new Error('the handshake carried no certificate'))
    })
    socket.setTimeout(timeout, () => socket.destroy(new Error(`no TLS handshake within ${timeout} ms`)))
    socket.on('error', reject)
  })
}

/**
 * The `https certificate` row of `npm run device:preflight` run from another machine, where the box's files are out
 * of reach, as [status, detail]: the certificate `host`:`port` hands out, judged as a pair on the box is, its key aside
 * (the box keeps that). PASS for one fit to serve; WARN for one that ends within EXPIRY_WARNING_DAYS, or for one that
 * does not name `host` (as Vite's self-signed one does not, which it serves when it has no pair for the host); FAIL
 * for one outside its dates, which phones refuse, or when no handshake completes.
 * @param {string} host
 * @param {number | string} port
 * @param {{ now?: number, timeout?: number }} [options]
 * @returns {Promise<['PASS' | 'WARN' | 'FAIL', string]>}
 */
export async function servedCertificateRow(host, port, { now = Date.now(), timeout } = {}) {
  const where = `${host}:${port}`
  let cert
  try {
    cert = await servedCertificate(host, Number(port), { timeout })
  } catch (err) {
    const why = err instanceof Error ? (/** @type {NodeJS.ErrnoException} */ (err).code ?? err.message) : String(err)
    return ['FAIL', `no certificate read from ${where}: ${why}`]
  }
  const served = { ...assessCertificate({ cert }, host, now), certFile: `the certificate ${where} serves` }
  const said = describePair(served, host)
  // The box's folder is not known from here.
  const renew = `Renew it ${renewOnTheBox(host)}`
  switch (served.status) {
    case 'valid': return ['PASS', said]
    case 'expiring': return ['WARN', `${said}. ${renew}`]
    case 'other-host': return ['WARN', `${said}, so phones do not trust it. ${renew}`]
    default: return ['FAIL', `${said}, and phones refuse it. ${renew}`]
  }
}

/**
 * Serves a renewed pair without a restart, and says when the pair being served nears its end. Polls the files at
 * every place `selection` was read from, and when one changes (or appears), selects again from those places and hands
 * the pair it picks to `apply` (vite.config.ts passes the server's setSecureContext; connections already open keep the
 * old certificate). That holds when Vite started with no pair (`selection.state` none) too: the first pair fit to serve
 * then takes the place of Vite's self-signed certificate, as when cscan-cert.timer issues the first one. A pick that
 * is not fit to serve is not handed over: the certificate being served stays, and `log.warn` says why. A newer pair
 * passed over because it is not valid yet is reported once, since that points at this machine's clock.
 *
 * Every `dateCheck` ms it selects again as well, because a pair turns fit, or the one served unfit, with no file
 * changing: a renewal that was not valid yet when it landed is served once it is, and when the pair served expires,
 * the newest other pair fit to serve takes its place. That selection says nothing when it keeps the pair it has, but
 * for a pick that does not load, which it says once. Then the dates of the pair being served are read against `now`
 * (ms since the epoch), and `log.warn` says once when it enters its last EXPIRY_WARNING_DAYS and once when it expires,
 * each time with the command that renews it in the folder the places were read from: a Vite left running, as
 * `npm start` is on a Mac where nothing renews the pair, would otherwise pass both in silence. Returns a function that
 * stops the polling.
 * @param {Selection} selection
 * @param {(pair: Pair) => void} apply
 * @param {{
 *   interval?: number,
 *   settle?: number,
 *   dateCheck?: number,
 *   now?: () => number,
 *   log?: { info: (message: string) => void, warn: (message: string) => void },
 * }} [options]
 * @returns {() => void}
 */
export function watchCertificate(selection, apply, {
  interval = RELOAD_POLL_MS,
  settle = RELOAD_SETTLE_MS,
  dateCheck = DATE_CHECK_MS,
  now = Date.now,
  log = console,
} = {}) {
  const { host, locations } = selection
  const renew = renewCommandFor(selection)
  /** The pair being served, or null while Vite serves its self-signed certificate. */
  let served = selection.chosen
  /**
   * What the dates of the pair being served were last reported as, so each warning is given once: vite.config.ts has
   * warned about a pair that was expiring when it started, and reload() about one that was when it came in.
   */
  let reported = served?.status
  /** A pair by its file and start date, so what is said of it once is not said again. */
  const keyOf = (/** @type {Pair} */ pair) => `${pair.certFile} ${pair.validFrom?.toISOString()}`
  /** The newer pairs reported as not valid yet. */
  const early = new Set()
  /** The pairs reported as not loading. */
  const unloadable = new Set()
  /**
   * Says, once for each, which pairs in `next` are not valid yet. Such a pair was issued after any pair fit to serve,
   * so it is a newer one passed over: a renewal waiting on this machine's clock, which is likely behind.
   * @param {Selection} next
   */
  function reportEarly(next) {
    for (const pair of next.pairs) {
      const key = keyOf(pair)
      if (pair.status !== 'not-yet-valid' || early.has(key)) continue
      early.add(key)
      log.warn(`[vite] Serving the older HTTPS certificate until the newer one is valid: ${describePair(pair, host)}`)
    }
  }
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /**
   * @param {fs.Stats} current
   * @param {fs.Stats} before
   */
  const changed = (current, before) => {
    if (current.mtimeMs === before.mtimeMs && current.ino === before.ino && current.size === before.size) return
    clearTimeout(timer)
    timer = setTimeout(reload, settle)
    timer.unref?.()
  }
  /**
   * Selects again, and serves the pick when it is not the pair being served. `quiet` is the clock's run (checkDates),
   * which comes back every hour: it says nothing when it keeps what it has, which checkDates goes on to warn about, and
   * says of a pick that does not load once, where a file change says it each time.
   * @param {{ quiet?: boolean }} [options]
   */
  function reload({ quiet = false } = {}) {
    const next = selectCertificate(host, { locations, now: now() })
    const kept = served ? 'Kept the HTTPS certificate being served' : 'Kept the self-signed HTTPS certificate'
    if (!next.chosen) {
      if (quiet) return
      const why = next.state === 'blocked'
        ? `none for ${host} is fit to serve (${unfitPairs(next)}). Renew it: ${renew}`
        : served
          ? `no pair for ${host} is left in the places it was read from`
          // With nothing served from these places, a change worth a line is a pair for another name.
          : next.pairs.map((pair) => describePair(pair, host)).join('; ')
      if (why) log.warn(`[vite] ${kept}: ${why}`)
      return
    }
    if (!served || !next.chosen.cert.equals(served.cert) || !next.chosen.key.equals(served.key)) {
      try {
        apply(next.chosen)
      } catch (err) {
        const key = keyOf(next.chosen)
        if (!quiet || !unloadable.has(key)) {
          log.warn(`[vite] ${kept}: ${next.chosen.certFile} did not load (${err instanceof Error ? err.message : err})`)
        }
        unloadable.add(key)
        return
      }
      // A file change brought a renewal; the clock brings a pair that became valid, or another in place of one that
      // expired.
      const what = !served
        ? 'the Tailscale HTTPS certificate in place of the self-signed one'
        : quiet ? 'the newest HTTPS certificate fit to serve today' : 'the renewed HTTPS certificate'
      served = next.chosen
      reported = served.status
      log.info(`[vite] Now serving ${what}, ${describePair(served, host)}`)
      if (next.state === 'expiring') log.warn(`[vite] Renew it: ${renew}`)
    }
    reportEarly(next)
  }
  function checkDates() {
    // A pair can turn fit, or the one served unfit, with no file changing: select again on the clock as well.
    reload({ quiet: true })
    if (!served) return
    const pair = { ...served, ...assessCertificate(served, host, now()) }
    if (pair.status === reported || (pair.status !== 'expiring' && pair.status !== 'expired')) return
    reported = pair.status
    log.warn(pair.status === 'expiring'
      ? `[vite] The HTTPS certificate being served ends soon (${describePair(pair, host)}). Renew it: ${renew}`
      : `[vite] The HTTPS certificate being served has expired, and phones refuse it (${describePair(pair, host)}). ` +
        `Renew it: ${renew}`)
  }
  // Every place, not only the served pair's: a renewal can land in another one, as a plain `tailscale cert <host>` in
  // the repo root does after the pair in Tailscale's own folder expired, and with no pair at the start these are where
  // the first one lands. A missing file is polled until it appears.
  const files = locations.flatMap((base) => [`${base}.crt`, `${base}.key`])
  for (const file of files) fs.watchFile(file, { interval, persistent: false }, changed)
  // vite.config.ts serves the pair it chose and says nothing of a newer one that waits: say it now, not at the first
  // check.
  if (served) reportEarly(selection)
  const dates = setInterval(checkDates, dateCheck)
  dates.unref?.()
  return () => {
    clearTimeout(timer)
    clearInterval(dates)
    for (const file of files) fs.unwatchFile(file, changed)
  }
}
