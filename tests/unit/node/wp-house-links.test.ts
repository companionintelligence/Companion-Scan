/**
 * `npm run links:house` prints the links a tester takes from the laptop into the house
 * (docs/testing/HOUSE_VALIDATION.md, Phase 0). Its "Server health" row and its `--qr health` code
 * named `https://<host>:8000/health`: the API's own port, which speaks plain HTTP and, since
 * LISTEN_HOST (server/listen_host.ts), answers its own machine only. So the one link printed for
 * another machine could never answer there. Now every link is on the HTTPS page port, which forwards
 * /health to the API.
 *
 * The script runs for real here, on a temporary world file, with the host named by TAILSCALE_HOSTNAME
 * and an empty directory as PATH, so it asks no tailscale CLI.
 *
 * Runs with `npm run test:wave` (the wp- prefix), or alone:
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-house-links.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const HOST = 'house-box.example.ts.net'

/** A world with a share link for two roles, and a revoked third that must not be printed. */
const WORLD = {
  shareSlug: 'house',
  members: [
    { role: 'owner', token: 'owner-token' },
    { role: 'scanner', token: 'scanner-token' },
    { role: 'viewer', token: 'viewer-token', revokedAt: '2026-12-01T00:00:00Z' },
  ],
}

/** The script's output for `args`, with only `env` beside an empty PATH, run on a temporary copy of WORLD. */
function houseLinks(args: string[], env: Record<string, string> = {}): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'house-links-'))
  try {
    const worldFile = join(dir, 'world.json')
    writeFileSync(worldFile, JSON.stringify(WORLD))
    const emptyBin = join(dir, 'bin')
    const run = spawnSync(process.execPath, ['scripts/house-links.mjs', worldFile, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
      env: { PATH: emptyBin, TAILSCALE_HOSTNAME: HOST, ...env },
    })
    return { status: run.status, out: `${run.stdout}${run.stderr}` }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('the health row is on the HTTPS page port, as every other link is, and nothing names port 8000', () => {
  const { status, out } = houseLinks([])
  assert.equal(status, 0, out)
  assert.match(out, new RegExp(`^\\| Server health \\| https://${HOST.replaceAll('.', '\\.')}:5173/health \\|$`, 'm'))
  assert.doesNotMatch(out, /:8000\b/)
  const urls = out.match(/https?:\/\/[^\s|)]+/g) ?? []
  assert.ok(urls.length >= 6, out)
  for (const url of urls) assert.equal(new URL(url).port, '5173', url)
  // The tokens are the two live share links; the revoked viewer's is not printed.
  assert.match(out, /scanner\.html\?world=house&token=scanner-token/)
  assert.doesNotMatch(out, /viewer-token/)
})

test('the health link follows VITE_PORT, the port the page is served on', () => {
  const { status, out } = houseLinks([], { VITE_PORT: '5199' })
  assert.equal(status, 0, out)
  assert.match(out, new RegExp(`^\\| Server health \\| https://${HOST.replaceAll('.', '\\.')}:5199/health \\|$`, 'm'))
})

test('the health QR encodes the same page-port link', () => {
  const { status, out } = houseLinks(['--qr', 'health'])
  assert.equal(status, 0, out)
  assert.match(out, new RegExp(`^https://${HOST.replaceAll('.', '\\.')}:5173/health {3}\\(hostname via env\\)$`, 'm'))
  assert.doesNotMatch(out, /:8000\b/)
})

test('Vite forwards /health to the API, so the page-port link reaches the server', () => {
  const config = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8')
  const routes = /const PROXIED_ROUTES = \[([\s\S]*?)\]/.exec(config)?.[1]
  assert.ok(routes, 'vite.config.ts no longer lists PROXIED_ROUTES in the shape this test reads')
  assert.match(routes, /^\s*'\/health',/m)
})
