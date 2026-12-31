#!/usr/bin/env node
/**
 * device-preflight.mjs — the checks a phone or tablet test silently depends on.
 *
 * Run it before a device test starts, on the box that serves the app or from another machine:
 *
 *   npm run device:preflight
 *   TAILSCALE_HOSTNAME=my-box.example.ts.net npm run device:preflight   # when `tailscale` is not on PATH
 *   TAILSCALE_HOSTNAME=my-box.example.ts.net API_URL=http://my-box.example.ts.net:8000 npm run device:preflight
 *                                                                       # from a dev machine: that box's API, directly
 *
 * Off the box without API_URL, the direct API check warns instead of failing when the proxy check reached
 * the box's API (scripts/lib/preflight-api.mjs). The box's port 8000 answers another machine only when the box
 * sets LISTEN_HOST: its API listens on 127.0.0.1 by default (server/listen_host.ts).
 *
 * The host is named the way the server, vite.config.ts and `npm run qr` name it: TAILSCALE_HOSTNAME,
 * then VITE_HOSTNAME, then the Tailscale CLI's own DNS name.
 *
 * Every check goes through the same path a phone takes: Tailscale host, the Vite
 * HTTPS origin, and the Vite proxy into the API server. The CORS answer the two phone shells'
 * origins get there (the API server's: Vite answers none of its own), and the built mobile bundle,
 * are checked too.
 *
 * So is the HTTPS certificate Vite serves (scripts/lib/tailscale-cert.mjs). On the box it is read from
 * the files vite.config.ts reads, through the same choice. From another machine, which the Tailscale CLI
 * says this is when it names a machine other than the host, those files are out of reach, and the
 * certificate the box's Vite port hands out is judged instead. A certificate that ends within 30 days
 * warns; one Vite will not start with (expired, say), or one phones refuse, fails.
 *
 * Exit 1 if any check FAILs. WARN means the test can still run, but a result may
 * mislead (for example, a shell bundle built against a different host).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { directApiTarget, directApiVerdict, ownTailscaleName, projectsVerdict } from './lib/preflight-api.mjs'
import { certificateRow, selectCertificate, servedCertificateRow } from './lib/tailscale-cert.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VITE_PORT = process.env.VITE_PORT ?? '5173'
const API_PORT = process.env.PORT ?? '8000'

const results = []
const record = (status, name, detail) => results.push({ status, name, detail })

function tailscaleStatus() {
  try {
    return JSON.parse(execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 5000 }))
  } catch {
    return null
  }
}

function resolveHost(ts) {
  // The same two variables, in the same order, as server/main.ts and vite.config.ts (CLAUDE.md,
  // "Known contradictions"), so this names the host the server admits origins for.
  const fromEnv = process.env.TAILSCALE_HOSTNAME ?? process.env.VITE_HOSTNAME
  if (fromEnv) return fromEnv
  const dns = ts?.Self?.DNSName
  return dns ? dns.replace(/\.$/, '') : null
}

async function checkHttp(name, url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    record(res.status === 200 ? 'PASS' : 'FAIL', name, `${res.status}  ${url}`)
    return res
  } catch (err) {
    record('FAIL', name, `${url}: ${err.cause?.code ?? err.message}`)
    return null
  }
}

/** Only Scan's own challenge from a server with sign-in enabled is expected here. */
async function checkProjects(base) {
  const name = 'projects api (via proxy)'
  const url = `${base}/projects`
  const get = (target) => fetch(target, { redirect: 'error', signal: AbortSignal.timeout(8000) })
  try {
    const response = await get(url)
    const body = await response.json().catch(() => null)
    let enabled = false
    if (response.status === 401 && body?.code === 'needs-session') {
      const auth = await get(`${base}/authenticate/status`)
      enabled = auth.ok && (await auth.json())?.enabled === true
    }
    const verdict = projectsVerdict(response.status, body, enabled)
    const advice = verdict === 'WARN' ? ' — sign in and check that Places load' :
      response.status === 200 && verdict === 'FAIL' ? ' — expected a list of Places' : ''
    record(verdict, name, `${response.status}  ${url}${advice}`)
  } catch (err) {
    record('FAIL', name, `${url}: ${err.cause?.code ?? err.message}`)
  }
}

/**
 * The API server checked directly, not through the proxy: at `API_URL` when it is set, else on this
 * machine. Off the box, with the proxy check passing, nothing on localhost is a warning, not a failure
 * (scripts/lib/preflight-api.mjs).
 */
async function checkDirectApi(host, ts, proxyHealthy) {
  const { url, explicit } = directApiTarget(process.env, API_PORT)
  let reached = false
  let detail
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    reached = res.status === 200
    detail = `${res.status}  ${url}`
  } catch (err) {
    detail = `${url}: ${err.cause?.code ?? err.message}`
  }
  const onThisBox = ownTailscaleName(ts) === host
  const verdict = directApiVerdict({ reached, explicit, onThisBox, proxyHealthy })
  if (verdict === 'WARN') {
    detail = `nothing answers ${url}, and ${host} is not this machine: the proxy check above reached its API. ` +
      `To check that API directly, run this on ${host}, or set API_URL (for example API_URL=http://${host}:8000) ` +
      'once that box sets LISTEN_HOST: its API listens on 127.0.0.1 by default'
  }
  record(verdict, 'api server (direct)', detail)
}

/** The Access-Control-Allow-Origin a preflight from `origin` gets back, or null. */
function corsAllowOrigin(url, origin) {
  try {
    const out = execFileSync(
      'curl',
      ['-sk', '-m', '8', '-X', 'OPTIONS', '-H', `Origin: ${origin}`,
        '-H', 'Access-Control-Request-Method: POST', '-D', '-', '-o', '/dev/null', url],
      { encoding: 'utf8' },
    )
    const line = out.split(/\r?\n/).find((l) => /^access-control-allow-origin:/i.test(l))
    return line ? line.split(':').slice(1).join(':').trim() : null
  } catch {
    return null
  }
}

function swiftParses(file) {
  try {
    execFileSync('swiftc', ['-parse', file], { stdio: 'ignore', timeout: 60000 })
    return true
  } catch {
    return false
  }
}

async function main() {
  // ── Host and Tailscale ────────────────────────────────────────────────────
  const ts = tailscaleStatus()
  if (ts) {
    record(ts.BackendState === 'Running' ? 'PASS' : 'FAIL', 'tailscale running', ts.BackendState)
  } else {
    record('WARN', 'tailscale CLI', 'not on PATH; set TAILSCALE_HOSTNAME to test a specific host')
  }
  const host = resolveHost(ts)
  if (!host) {
    record('FAIL', 'host', 'no TAILSCALE_HOSTNAME or VITE_HOSTNAME in the environment, and no Tailscale DNS name')
    return
  }
  record('PASS', 'host', host)
  // On the box, the pair Vite serves for this host, chosen the way vite.config.ts chooses it, from the same places.
  // From another machine, the certificate the box's Vite port hands out. Without the CLI there is no telling, and the
  // files here are read, as on the box.
  const ownName = ownTailscaleName(ts)
  const offTheBox = ownName !== null && ownName.toLowerCase() !== host.toLowerCase()
  const [certificateStatus, certificateDetail] = offTheBox
    ? await servedCertificateRow(host, VITE_PORT)
    : certificateRow(selectCertificate(host))
  record(certificateStatus, 'https certificate', certificateDetail)
  const base = `https://${host}:${VITE_PORT}`

  // ── Pages a phone or laptop opens ─────────────────────────────────────────
  await checkHttp('scanner page', `${base}/scanner.html?world=default`)
  await checkHttp('smoke page', `${base}/smoke.html`)
  await checkHttp('editor', `${base}/editor?world=default`)
  await checkHttp('webxr page', `${base}/webxr.html`)

  // ── Server, through the Vite proxy (the path a phone takes) ───────────────
  const health = await checkHttp('api health (via proxy)', `${base}/health`)
  if (health) {
    const body = await health.json().catch(() => null)
    const ready = body?.engineLoadState === 'ready'
    record(ready ? 'PASS' : 'FAIL', 'inference engine', ready ? `${body.model} ready` : `engineLoadState=${body?.engineLoadState ?? 'unknown'}`)
  }
  await checkProjects(base)
  await checkDirectApi(host, ts, health?.status === 200)

  // ── Native shells: CORS origins the server must allow ─────────────────────
  for (const origin of ['capacitor://localhost', 'https://localhost']) {
    const allowed = corsAllowOrigin(`${base}/projects`, origin)
    record(allowed === origin ? 'PASS' : 'FAIL', `CORS for ${origin}`, allowed ?? 'no Access-Control-Allow-Origin in the preflight answer')
  }

  // ── Native shells: built against this host ────────────────────────────────
  const www = path.join(ROOT, 'mobile', 'www', 'assets')
  if (fs.existsSync(www)) {
    const built = fs.readdirSync(www)
      .filter((f) => f.endsWith('.js'))
      .some((f) => fs.readFileSync(path.join(www, f), 'utf8').includes(base))
    record(built ? 'PASS' : 'WARN', 'shell bundle host', built
      ? `built for ${base}`
      : `No preset for this server found in mobile/www. Choose it in the app, or build with: (cd mobile && VITE_API_BASE=${base} npm run build:web)`)
  } else {
    record('WARN', 'shell bundle', `mobile/www missing; build: (cd mobile && VITE_API_BASE=${base} npm run build:web)`)
  }

  // ── Android ───────────────────────────────────────────────────────────────
  const apk = path.join(ROOT, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk')
  record(fs.existsSync(apk) ? 'PASS' : 'WARN', 'android debug APK', fs.existsSync(apk)
    ? `${(fs.statSync(apk).size / 1048576).toFixed(1)} MB`
    : 'not built; (cd mobile/android && ./gradlew assembleDebug)')

  // ── iOS ───────────────────────────────────────────────────────────────────
  const spm = path.join(ROOT, 'mobile', 'ios', 'App', 'CapApp-SPM', 'Package.swift')
  record(fs.existsSync(spm) ? 'PASS' : 'FAIL', 'iOS package manifest', fs.existsSync(spm)
    ? 'CapApp-SPM/Package.swift present'
    : 'missing; (cd mobile && mkdir -p ios/App/CapApp-SPM && npx cap sync ios)')
  const plistPath = path.join(ROOT, 'mobile', 'ios', 'App', 'App', 'Info.plist')
  const plist = fs.existsSync(plistPath) ? fs.readFileSync(plistPath, 'utf8') : ''
  // What each purpose string is for. The camera's and the location's reasons are from the iOS SDK's headers; the
  // microphone's from Apple's page on authorization for media capture. No prompt is known to show the motion one:
  // Capacitor's web view grants the page motion itself, and no native code reads Core Motion (mobile/README.md, iOS
  // purpose strings; tests/unit/node/mobile_shell_config.test.ts). The iOS 27.2 SDK adds
  // CMMotionManager.authorizationStatus; whether WebKit's motion events then ask has not been seen on a device.
  const purposeStrings = [
    ['NSCameraUsageDescription', 'ARKit fails every AR session without it (ARError.h)'],
    ['NSLocationWhenInUseUsageDescription', 'a location request does nothing without it (CLLocationManager.h)'],
    ['NSMicrophoneUsageDescription', 'iOS ends the app when a video is recorded with sound in the file picker (not run on a device)'],
    ['NSPhotoLibraryAddUsageDescription', 'iOS ends the app when the person picks Save Image or Save Video in the share sheet (not run on a device)'],
    ['NSMotionUsageDescription', "no prompt is known to show it (not yet seen on a device; the iOS 27.2 SDK adds CMMotionManager.authorizationStatus); native code that read Core Motion's activity, steps or altitude would need it"],
  ]
  for (const [key, without] of purposeStrings) {
    record(plist.includes(`<key>${key}</key>`) ? 'PASS' : 'FAIL', `iOS ${key}`,
      plist.includes(`<key>${key}</key>`) ? 'in Info.plist' : `missing from Info.plist: ${without}`)
  }
  const swiftDir = path.join(ROOT, 'mobile', 'ios', 'App', 'App')
  if (fs.existsSync(swiftDir)) {
    const files = fs.readdirSync(swiftDir).filter((f) => f.endsWith('.swift')).map((f) => path.join(swiftDir, f))
    if (files.length === 0) {
      record('WARN', 'iOS Swift sources', 'none found')
    } else if (!shell('command -v swiftc')) {
      record('WARN', 'iOS Swift sources', 'swiftc not installed; syntax not checked')
    } else {
      const bad = files.filter((f) => !swiftParses(f))
      record(bad.length === 0 ? 'PASS' : 'FAIL', 'iOS Swift sources parse', bad.length === 0 ? `${files.length} file(s)` : `failed: ${bad.map((f) => path.basename(f)).join(', ')}`)
    }
  }
}

function shell(cmd) {
  try {
    execFileSync('sh', ['-c', cmd], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

await main()

const width = Math.max(...results.map((r) => r.name.length), 10)
for (const r of results) {
  console.log(`${r.status.padEnd(5)} ${r.name.padEnd(width)}  ${r.detail}`)
}
const fails = results.filter((r) => r.status === 'FAIL').length
const warns = results.filter((r) => r.status === 'WARN').length
console.log(`\n${results.length - fails - warns} passed, ${warns} warning(s), ${fails} failed`)

const host = results.find((r) => r.name === 'host')?.detail
if (host && fails === 0) {
  const b = `https://${host}:${VITE_PORT}`
  console.log('\nPhone and laptop URLs:')
  console.log(`  scanner   ${b}/scanner.html?world=default`)
  console.log(`  smoke     ${b}/smoke.html?debug=remote        (run this first: 60-second triage)`)
  console.log(`  editor    ${b}/editor?world=default         (desktop Place Scan Editor)`)
  console.log(`  webxr     ${b}/webxr.html                     (Android Chrome, Quest)`)
  console.log('\nQR for a phone: npm run qr -- "/smoke.html?debug=remote"')
}
process.exitCode = fails > 0 ? 1 : 0
