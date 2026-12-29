#!/usr/bin/env node
/**
 * Asks every place a Companion Scan release goes which version it has and prints one table.
 *
 *   node scripts/release/release-check.mjs                    # the version the checkout is at
 *   node scripts/release/release-check.mjs --version 0.2.9
 *   node scripts/release/release-check.mjs --format markdown  # for a job summary, a PR or an issue
 *   node scripts/release/release-check.mjs --format json
 *   node scripts/release/release-check.mjs --pin              # the image reference for the CI-Marketplace pin PR
 *
 * release.yml runs it as its last job. Nothing here writes anywhere: the Play lookup opens an edit, reads the tracks
 * and deletes the edit. What each row needs:
 *
 *   GitHub Release, git tags   `gh` signed in, or GH_TOKEN (the repository is public, so a workflow's token is enough)
 *   GHCR image                 nothing: an anonymous pull token
 *   Google Play                a Play service-account key, as JSON text in PLAY_KEY_JSON or a file in PLAY_KEY_FILE
 *   App Store                  nothing: Apple's public lookup. TestFlight has none, so it isn't checked
 *   CI-Marketplace pins        `gh` with access to the private CI-Marketplace repository, so a workflow shows SKIP
 *   Hub stores                 nothing: /api/store/ci-web-xr-scan
 *   Public site                CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID with read access to Pages
 *
 * A row the release run does itself (the GitHub Release, the image, Play internal testing and TestFlight when the
 * android-v or ios-v tag says that app shipped) fails the check when it's BEHIND, MISSING or ERROR. The steps that stay
 * by hand (Play production, App Store review, the Marketplace pin, the store deploys and the public site) are marked
 * "by hand" and never fail it. Exit code 0 when nothing fails; 1 when a release row does; 2 on a usage error; 3 when
 * the script itself crashed.
 */
import { execFileSync } from 'node:child_process'
import { createSign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { androidVersionCode, appVersions } from '../native/check-versions.mjs'
import { assetName } from '../native/release-notes.mjs'

const ORG = 'companionintelligence'
export const SCAN_REPO = `${ORG}/Companion-Scan`
const MARKETPLACE_REPO = `${ORG}/CI-Marketplace`
export const IMAGE = `${ORG}/ci-web-xr-scan`
const SLUG = 'ci-web-xr-scan'
const PACKAGE = 'com.companionintelligence.scan'
const PAGES_PROJECT = 'ci-spatial-scan'
export const STORES = [
  ['dev', 'dev', 'hub.companionintelligence.com'],
  ['staging', 'staging', 'hub.companionintel.com'],
  ['production', 'main', 'hub.ci.computer'],
]

// ---------------------------------------------------------------------------------------------
// Pure helpers

export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

export function versionStatus(expected, found) {
  if (found == null || found === '') return 'MISSING'
  const cmp = compareVersions(found, expected)
  if (cmp === 0) return 'OK'
  return cmp < 0 ? 'BEHIND' : 'AHEAD'
}

/** The files a release of `version` holds, apart from the APK, whose name says how it was signed. */
export function expectedAssets(version) {
  return [
    ...['windows-setup', 'windows-msi', 'macos-dmg', 'linux-deb', 'linux-rpm'].map((kind) => assetName(kind, version)),
    'SHA256SUMS.txt',
    'LICENSE',
    'THIRD-PARTY-NOTICES.txt',
  ]
}

/** What a GitHub Release lacks: the expected files, an Android APK and, when Quest shipped, the Quest APK. */
export function missingAssets(names, version, { quest = false } = {}) {
  const missing = expectedAssets(version).filter((name) => !names.includes(name))
  if (!names.some((name) => name.startsWith(`companion-scan_${version}_android-`) && name.endsWith('.apk'))) missing.push('the Android APK')
  if (quest && !names.some((name) => name.startsWith(`companion-scan-quest_${version}-`) && name.endsWith('.apk'))) missing.push('the Quest APK')
  return missing
}

/** The newest release serving on each Play track, as Companion Hub's release-check reads them. */
export function livePlayReleases(releases) {
  const live = []
  for (const track of ['production', 'beta', 'alpha', 'internal']) {
    const serving = releases.filter((r) => r.track === track && ['completed', 'inProgress'].includes(r.status))
    if (serving.length) live.push(serving.reduce((a, b) => (Math.max(...a.codes.map(Number)) >= Math.max(...b.codes.map(Number)) ? a : b)))
  }
  return live
}

export const playVersion = (release) => release?.name?.match(/\d+\.\d+\.\d+/)?.[0] ?? null

/** The tag and digest of the ci-web-xr-scan image in a CI-Marketplace docker-compose.json. */
export function pinnedImage(composeText) {
  const images = [...composeText.matchAll(/"image":\s*"ghcr\.io\/companionintelligence\/ci-web-xr-scan:([^"@]+)(?:@(sha256:[0-9a-f]{64}))?"/g)]
  if (!images.length) return null
  const [, tag, digest = null] = images[0]
  const same = images.every((m) => m[1] === tag && (m[2] ?? null) === digest)
  return { tag, digest, same }
}

// ---------------------------------------------------------------------------------------------
// Lookups

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

const ghJson = (path) => JSON.parse(gh(['api', path]))
const ghFile = (repo, path, ref) => gh(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/${path}?ref=${ref}`])

async function fetchJson(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.json()
}

const INDEX_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ')

let ghcrToken = null
/** A public GHCR tag's digest and platforms, or null when the tag doesn't exist. */
export async function ghcrImage(tag) {
  ghcrToken ??= fetchJson(`https://ghcr.io/token?scope=repository:${IMAGE}:pull`).then((r) => r.token)
  const res = await fetch(`https://ghcr.io/v2/${IMAGE}/manifests/${tag}`, {
    headers: { Authorization: `Bearer ${await ghcrToken}`, Accept: INDEX_ACCEPT },
    signal: AbortSignal.timeout(60_000),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`ghcr.io/${IMAGE}:${tag}: HTTP ${res.status}`)
  const body = await res.json()
  const platforms = (body.manifests ?? []).map((m) => m.platform).filter((p) => p && p.os !== 'unknown').map((p) => `${p.os}/${p.architecture}`)
  return { digest: res.headers.get('docker-content-digest'), platforms }
}

function readPlayKey() {
  if (process.env.PLAY_KEY_JSON) return JSON.parse(process.env.PLAY_KEY_JSON)
  if (process.env.PLAY_KEY_FILE) return JSON.parse(readFileSync(process.env.PLAY_KEY_FILE, 'utf8'))
  return null
}

async function playTracks(key) {
  const now = Math.floor(Date.now() / 1000)
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: key.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: key.token_uri, iat: now, exp: now + 600,
  })}`
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url')
  const { access_token: token } = await fetchJson(key.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  })
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/edits`
  const call = async (method, url) => {
    const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`Play ${method}: HTTP ${res.status} ${(await res.text()).slice(0, 160)}`)
    const text = await res.text()
    return text ? JSON.parse(text) : {}
  }
  const { id } = await call('POST', base)
  try {
    const { tracks = [] } = await call('GET', `${base}/${id}/tracks`)
    return tracks.flatMap((t) => (t.releases ?? []).map((r) => ({ track: t.track, status: r.status, name: r.name ?? null, codes: r.versionCodes ?? [] })))
  } finally {
    // An edit nobody commits expires by itself, so a failed delete changes nothing.
    await call('DELETE', `${base}/${id}`).catch(() => {})
  }
}

// ---------------------------------------------------------------------------------------------
// Rows. A lookup that throws becomes an ERROR row instead of stopping the run.

const FAILING = new Set(['BEHIND', 'MISSING', 'ERROR'])

class Rows {
  list = []
  add(where, expected, found, status, note = '', { manual = false } = {}) {
    this.list.push({ where, expected: expected ?? '', found: found ?? '', status, note: manual ? ['by hand', note].filter(Boolean).join('; ') : note, manual })
  }
  async try(where, fn, { manual = false, privateRepo = false } = {}) {
    try {
      await fn()
    } catch (error) {
      const message = String(error.stderr || error.message || error).trim().split('\n')[0].slice(0, 200)
      if (privateRepo && process.env.GITHUB_ACTIONS === 'true' && /HTTP 40[34]|Not Found/.test(message)) {
        this.add(where, '', '', 'SKIP', 'a workflow token cannot read CI-Marketplace; run the script locally for this row', { manual })
      } else {
        this.add(where, '', '', 'ERROR', message, { manual })
      }
    }
  }
}

async function checkScan(version) {
  const rows = new Rows()
  const tag = `v${version}`
  const tags = new Map()
  let releaseCommit = null

  await rows.try('Git tags', async () => {
    for (const name of [tag, `android-v${version}`, `ios-v${version}`]) {
      try {
        tags.set(name, ghJson(`repos/${SCAN_REPO}/git/ref/tags/${name}`).object.sha)
      } catch (error) {
        if (!/HTTP 404|Not Found/.test(String(error.stderr || error.message))) throw error
      }
    }
    releaseCommit = tags.get(tag) ?? null
    const found = [...tags.keys()].join(', ')
    rows.add('Git tags', tag, found || '(none)', tags.has(tag) ? 'OK' : 'MISSING', tags.has(tag) ? `at ${releaseCommit.slice(0, 8)}` : '')
  })
  const android = tags.has(`android-v${version}`)
  const ios = tags.has(`ios-v${version}`)

  await rows.try('GitHub Release', async () => {
    let release
    try {
      release = ghJson(`repos/${SCAN_REPO}/releases/tags/${tag}`)
    } catch (error) {
      if (/HTTP 404|Not Found/.test(String(error.stderr || error.message))) return rows.add('GitHub Release', tag, '', 'MISSING')
      throw error
    }
    const names = (release.assets ?? []).map((a) => a.name)
    const quest = names.some((name) => name.startsWith('companion-scan-quest_'))
    const missing = missingAssets(names, version, { quest })
    const kind = release.draft ? 'draft' : release.prerelease ? 'pre-release' : 'release'
    rows.add('GitHub Release', tag, `${tag} (${kind}, ${names.length} files${quest ? ', Quest APK' : ''})`,
      release.draft || missing.length ? 'MISSING' : 'OK', missing.length ? `lacks ${missing.join(', ')}` : '')
  })

  let image = null
  await rows.try('GHCR image', async () => {
    image = await ghcrImage(version)
    if (!image) return rows.add('GHCR image', `:${version}`, '', 'MISSING', `ghcr.io/${IMAGE}`)
    const both = ['linux/amd64', 'linux/arm64'].every((p) => image.platforms.includes(p))
    rows.add('GHCR image', `:${version}`, `${image.digest?.slice(0, 19)} (${image.platforms.join(', ')})`, both ? 'OK' : 'MISSING', both ? '' : 'needs linux/amd64 and linux/arm64')
    const latest = await ghcrImage('latest')
    rows.add('GHCR :latest', `:${version}`, latest?.digest === image.digest ? `:${version}` : latest ? latest.digest?.slice(0, 19) : '',
      latest?.digest === image.digest ? 'OK' : 'INFO', latest?.digest === image.digest ? '' : 'a later publish from main moved it')
  })

  const key = readPlayKey()
  if (!key) {
    rows.add('Google Play', version, '', 'SKIP', 'set PLAY_KEY_FILE or PLAY_KEY_JSON to a Play service-account key')
  } else {
    await rows.try('Google Play', async () => {
      const live = livePlayReleases(await playTracks(key))
      const internal = live.find((r) => r.track === 'internal')
      const production = live.find((r) => r.track === 'production')
      const code = (r) => (r ? ` (${r.codes.join(', ')})` : '')
      if (android) rows.add('Play internal testing', version, internal ? `${playVersion(internal)}${code(internal)}` : '', versionStatus(version, playVersion(internal)))
      else rows.add('Play internal testing', version, internal ? `${playVersion(internal)}${code(internal)}` : '', 'INFO', `no android-v${version} tag: Android didn't ship in this release`)
      rows.add('Play production', version, production ? `${playVersion(production)}${code(production)}` : '', versionStatus(version, playVersion(production)), 'promote in the Play Console', { manual: true })
    })
  }

  await rows.try('App Store', async () => {
    const data = await fetchJson(`https://itunes.apple.com/lookup?bundleId=${PACKAGE}&country=us`)
    const found = data.results?.[0]?.version ?? null
    const note = ios ? 'TestFlight has no public lookup: see App Store Connect' : `no ios-v${version} tag: iOS didn't ship in this release`
    rows.add('App Store', version, found ?? '(not listed)', versionStatus(version, found), note, { manual: true })
  })

  for (const [env, branch, host] of STORES) {
    await rows.try(`Marketplace pin (${branch})`, async () => {
      const pin = pinnedImage(ghFile(MARKETPLACE_REPO, `apps/${SLUG}/docker-compose.json`, branch))
      if (!pin) return rows.add(`Marketplace pin (${branch})`, `:${version}`, '', 'MISSING', 'no ci-web-xr-scan image in docker-compose.json', { manual: true })
      const ok = image?.digest && pin.digest === image.digest
      rows.add(`Marketplace pin (${branch})`, `:${version}`, `:${pin.tag}${pin.digest ? ` ${pin.digest.slice(0, 19)}` : ''}`,
        ok ? 'OK' : 'BEHIND', pin.same ? '' : 'the services pin different images', { manual: true })
    }, { manual: true, privateRepo: true })
    await rows.try(`Hub store (${env})`, async () => {
      const data = await fetchJson(`https://${host}/api/store/${SLUG}`)
      const listed = data.versions?.[0]?.version ?? null
      rows.add(`Hub store (${env})`, '', listed ?? '(none)', 'INFO', `${host}: deploy.yml in CI-Marketplace serves the pin above`, { manual: true })
    }, { manual: true })
  }

  if (process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID) {
    await rows.try('Public site', async () => {
      const data = await fetchJson(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/pages/projects/${PAGES_PROJECT}/deployments?env=production`, {
        headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
      })
      const commit = data.result?.[0]?.deployment_trigger?.metadata?.commit_hash ?? null
      const ok = commit && releaseCommit && commit === releaseCommit
      rows.add('Public site', releaseCommit?.slice(0, 8) ?? tag, commit?.slice(0, 8) ?? '(unknown)', ok ? 'OK' : 'INFO', 'scan.ci.computer; deployed with wrangler (docs/operations/DEPLOY.md)', { manual: true })
    }, { manual: true })
  } else {
    rows.add('Public site', '', '', 'SKIP', 'set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID to read its deployed commit', { manual: true })
  }
  rows.add('Meta Horizon Store', version, '', 'SKIP', 'upload the signed Quest APK in the Meta Horizon Developer Dashboard', { manual: true })
  return { rows: rows.list, image }
}

// ---------------------------------------------------------------------------------------------
// Output

const COLUMNS = [['where', 'Where'], ['expected', 'Expected'], ['found', 'Found'], ['status', 'Status'], ['note', 'Note']]

export const failingRows = (rows) => rows.filter((r) => !r.manual && FAILING.has(r.status))

export function formatTable(rows) {
  const widths = COLUMNS.map(([key, title]) => Math.max(title.length, ...rows.map((r) => String(r[key]).length)))
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join('  ').trimEnd()
  return [line(COLUMNS.map(([, t]) => t)), line(widths.map((w) => '-'.repeat(w))), ...rows.map((r) => line(COLUMNS.map(([k]) => r[k])))].join('\n')
}

export function formatMarkdown(rows) {
  const esc = (v) => String(v).replaceAll('|', '\\|')
  return [
    `| ${COLUMNS.map(([, t]) => t).join(' | ')} |`,
    `|${COLUMNS.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${COLUMNS.map(([k]) => (k === 'status' && FAILING.has(r[k]) && !r.manual ? `**${r[k]}**` : esc(r[k]))).join(' | ')} |`),
  ].join('\n')
}

/** What the CI-Marketplace pin PR changes, for the image a release published. */
export function pinInstructions(version, digest) {
  const ref = `ghcr.io/${IMAGE}:${version}@${digest}`
  return [
    `Pin ${ref} in CI-Marketplace, in a PR into dev:`,
    `- apps/${SLUG}/docker-compose.json: every "image" of the ci-web-xr-scan services`,
    `- apps/${SLUG}/config.json: "updated_at" to the time of the change and "cihub_app_version" one up`,
    `- then: pnpm test && npx -y deno@2 run -A scripts/check-image-pins.ts --slugs ${SLUG} --verify-pinned --tag-drift --require-pinned-resolved`,
    `- after the merge: gh workflow run deploy.yml -R ${MARKETPLACE_REPO} --ref <branch> -f environment=<dev|staging|production> for each store`,
  ].join('\n')
}

const USAGE = 'usage: release-check.mjs [--version x.y.z] [--format table|markdown|json] [--pin]'

async function main(argv) {
  let format = 'table'
  let version = Object.values(appVersions())[0]
  let pin = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--format') format = argv[++i]
    else if (argv[i] === '--version') version = argv[++i]
    else if (argv[i] === '--pin') pin = true
    else if (argv[i] === '-h' || argv[i] === '--help') return console.log(USAGE), 0
    else return console.error(USAGE), 2
  }
  if (!['table', 'markdown', 'json'].includes(format) || !/^\d+\.\d+\.\d+$/.test(version ?? '')) return console.error(USAGE), 2
  if (pin) {
    const image = await ghcrImage(version)
    if (!image?.digest) return console.error(`ghcr.io/${IMAGE}:${version} is not published`), 1
    console.log(pinInstructions(version, image.digest))
    return 0
  }
  const { rows } = await checkScan(version)
  if (format === 'json') console.log(JSON.stringify(rows, null, 2))
  else console.log(format === 'markdown' ? formatMarkdown(rows) : formatTable(rows))
  const failing = failingRows(rows).length
  if (format !== 'json') {
    const build = version === Object.values(appVersions())[0] ? ` build ${androidVersionCode()}` : ''
    console.log(`\nCompanion Scan ${version}${build}: ${failing ? `${failing} row(s) of the release itself behind, missing or failed.` : 'everything the release run does is there.'}`)
  }
  return failing ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code },
    (error) => {
      console.error(`release-check crashed: ${error?.stack ?? error}`)
      process.exitCode = 3
    },
  )
}
