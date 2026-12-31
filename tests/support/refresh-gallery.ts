/** Refresh the documented screens with local, disposable data only. Run from the repo root. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { createServer } from 'vite'
import { startServer } from '../unit/server/server_core_harness.ts'

// Only the named captures are publishable. Never include traces, browser state or failure attachments.
const gallery: Record<string, string> = {
  'a07-light': 'home', 'a08-dark': 'places', 'a08-more-dark': 'place-menu',
  'a31-place-light': 'place-settings', 'a31-light': 'settings', 'account-access': 'account',
  'phone-camera': 'camera', 'wide-camera': 'landscape', 'phone-map': 'coverage',
  'phone-sync-direction': 'sync', 'scanner-ideas': 'ask', 'highlight-04-office-inventory': 'find',
  'editor-overview': 'editor', 'editor-evidence': 'evidence', 'editor-found': 'result',
  'editor-ask-320': 'narrow',
  'local-filter': 'tag-filter', 'defer-ceiling': 'defer-ceiling', 'editor-landscape': 'editor-landscape',
  'switch-account': 'switch-account', 'library-consent': 'library-consent',
}
const home = ['glance', 'glance-picked', 'glance-ways', 'glance-things', 'glance-places', 'glance-ask']
const cases = [
  'paired phone can reopen', 'saved Place • review', 'toolbar and assistant', 'a tap sends counts',
  'live phone coverage', 'preview stays unobstructed', 'arkit sync ring blocks',
  'A06, A07 and A08 are drawn', 'Settings and Your server are drawn', 'A place\'s menu and its Details are drawn',
  'rehearse a live walk • Office inventory', 'settings keep icon', 'every row with its value',
  'A09 to A10', 'desktop walk keeps actions together', 'library consent offers photos',
  'filter new tags', 'Skip moves past', 'landscape keeps the room list', 'Quick capture keeps an offline mark',
]

async function run(...args: string[]) {
  const child = spawn(process.execPath, args, { stdio: 'inherit' })
  const [exit] = await once(child, 'exit')
  if (exit !== 0) throw new Error('Failed to run ' + args[0])
}

const port = Number(process.env.SCAN_GALLERY_PORT ?? 5475)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid SCAN_GALLERY_PORT')
await mkdir('.test-run', { recursive: true })
const stage = await mkdtemp(resolve('.test-run/gallery-'))
const flow = join(stage, 'flow')
const screens = join(stage, 'screens')
const layouts = join(stage, 'layouts')
console.log('Staging screenshots in', stage)
if (!existsSync('test-data/homes/index.json')) await run('scripts/generate-test-homes.mjs')
const api = await startServer({ VITE_PORT: String(port), INFERENCE_MODE: 'mock', MAP_TILE_SOURCE: 'none', ALLOW_DEV_ORIGINS: '1' })
try {
  const target = 'http://127.0.0.1:' + api.port
  delete process.env.SHOTS
  delete process.env.UI_FLOW_SHOTS
  Object.assign(process.env, {
    API_TARGET: target, API_URL: target, SERVER_URL: target, HOMES: '', COUNT: '8',
    VITE_PORT: String(port), VITE_URL: 'https://localhost:' + port, TAILSCALE_HOSTNAME: 'localhost',
    SCAN_SCREENSHOT_DIR: flow,
  })
  await run('scripts/seed-test-homes.mjs')
  const app = await createServer({ cacheDir: join(stage, 'cache'),
    server: { host: '127.0.0.1', port, strictPort: true, open: false, hmr: false } })
  try {
    await app.listen()
    const playwright = ['node_modules/@playwright/test/cli.js', 'test', '--project=chromium-mock',
      '--workers=1', '--retries=0', '--reporter=list']
    await run(...playwright, '--output=' + join(stage, 'ui'), 'mock-ui-mobile', 'mock-ui-desktop')
    await run(...playwright, '--output=' + screens, 'mock-footprint-camera', 'mock-footprint-desktop',
      'mock-scan-library-consent', 'mock-pair-entry', 'mock-scene-companion', 'mock-quick-capture',
      'mock-footprint-home', 'mock-native-ar', 'mock-companion-rehearsal', 'mock-footprint-settings',
      'mock-rescan-guide', 'mock-editor-navigation',
      '-g', cases.join('|'))
    await mkdir(layouts, { recursive: true })
    process.env.SHOTS = layouts
    await run(...playwright, '--output=' + join(stage, 'touch'), 'mock-footprint-home',
      '-g', 'Home at a glance|A24: Look around in 3D|A24: a tap on a room|A24: Plan draws')
  } finally { await app.close() }
} finally { await api.stop() }

// Validate the complete set before changing any tracked files.
const copies = new Map<string, string>()
for (const [folder, count] of [['mobile', 22], ['desktop', 9], ['tablet', 3]] as const) {
  const images = (await readdir(join(flow, folder))).filter(name => /^\d\d-[a-z0-9-]+\.png$/.test(name))
  if (images.length !== count || images.sort().some((image, index) => parseInt(image, 10) !== index + 1)) {
    throw new Error('Incomplete screenshot series for ' + folder)
  }
  if (folder === 'mobile') images.push('measurements.json')
  for (const image of images) copies.set(join('docs/ui-flow', folder, image), join(flow, folder, image))
}
for (const name of home) {
  for (const device of ['phone', 'tablet']) {
    const folder = device === 'phone' ? 'mobile' : 'tablet'
    copies.set(join('docs/ui-flow', folder, name + '.png'), join(layouts, name + '-' + device + '.png'))
  }
}
for (const name of ['home-in-3d', 'room-picked', 'plan', 'plan-zoomed']) {
  copies.set(join('docs/ui-flow/mobile', name + '.png'), join(layouts, 'A24-' + name + '.png'))
}
const assets = await readdir(screens, { recursive: true })
const current = 'docs/images/screens/current'
const controls = 'docs/images/screens/scan-controls'
const destinations = [
  ...Object.entries(gallery).map(([source, name]) => [source, join(current, name + '.png')] as const),
  ['desktop-walk', join(controls, 'browser.png')] as const,
  ['a10-walk', join(controls, 'phone.png')] as const,
  ['quick', join('docs/ui-flow/mobile', 'quick-capture.png')] as const,
  ['receipt', join('docs/ui-flow/mobile', 'quick-receipt.png')] as const,
]
for (const [source, path] of destinations) {
  const matches = assets.filter(file => basename(file) === source + '.png')
  if (matches.length !== 1) throw new Error('Expected one capture of ' + source + ', got ' + matches.length)
  copies.set(path, join(screens, matches[0]!))
}
for (const source of copies.values()) if (!existsSync(source)) throw new Error('Missing ' + source)
await mkdir('docs/ui-flow/tablet', { recursive: true })
await mkdir(controls, { recursive: true })
await mkdir(current, { recursive: true })
for (const [path, source] of copies) await copyFile(source, path)
console.log('Updated ' + (copies.size - 1) + ' screens and the mobile layout measurements.')
await rm(stage, { recursive: true, force: true })
