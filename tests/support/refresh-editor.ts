/** Regenerate the Memory review tour without a Memory server, photos or account. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { createServer } from 'vite'
import { startServer } from '../unit/server/server_core_harness.ts'

// These captures come from existing Place-editor tests with generated models.
const place = [
  'Ask-pair',
  'Ask-sources',
  'Compare',
  'Earlier',
  'Later',
  'phone-review',
  'overlay',
  'two-plans',
  'assistant-in-scene-1440',
  'assistant-in-scene-390',
  'editor-with-added-things',
  'details-page',
].map((name) => name + '.png')
const expected = [
  'import',
  'compact',
  'phone',
  'tablet',
  'desktop',
  'landscape',
  'small-landscape',
  'plan',
  'points',
  'top',
  'consent',
  'furnished',
  'voice',
  ...['oscar', 'june', 'iris'].flatMap((name) => ['meet-' + name, 'answer-' + name]),
]
  .map((name) => name + '.png')
  .sort()
const port = Number(process.env.SCAN_EDITOR_PORT || 48767)
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 52681)
  throw Error('Invalid SCAN_EDITOR_PORT')
await mkdir('.test-run', { recursive: true })
const stage = await mkdtemp(resolve('.test-run/editor-'))
const screens = join(stage, 'screens')
console.log('Staging editor screenshots in', stage)
const api = await startServer({
  VITE_PORT: String(port),
  INFERENCE_MODE: 'mock',
  MAP_TILE_SOURCE: 'none',
  ALLOW_DEV_ORIGINS: '1',
})
try {
  const target = 'http://127.0.0.1:' + api.port
  Object.assign(process.env, {
    API_TARGET: target,
    API_URL: target,
    SERVER_URL: target,
    VITE_PORT: String(port),
    VITE_URL: 'https://127.0.0.1:' + port,
    TAILSCALE_HOSTNAME: 'localhost',
    SCAN_EDITOR_SCREENS: screens,
  })
  const app = await createServer({
    cacheDir: join(stage, 'cache'),
    server: { host: '127.0.0.1', port, strictPort: true, open: false, hmr: false },
  })
  try {
    await app.listen()
    const child = spawn(
      process.execPath,
      [
        'node_modules/@playwright/test/cli.js',
        'test',
        'mock-guide-(layout|editor)|mock-editor-(ask-sightings|visit-memory|paired-walks|map).spec',
        '-g',
        [
          'mock-guide-(layout|editor).spec',
          'Ask leads from a saved measurement',
          'dated visits pick',
          'a stale mark keeps',
          'combine measured models',
          'details: badges',
          'objects added by hand, on Plan',
        ].join('|'),
        '--project=chromium-mock',
        '--workers=1',
        '--retries=0',
        '--reporter=list',
        '--output=' + join(stage, 'test'),
      ],
      { stdio: 'inherit' },
    )
    const [code] = await once(child, 'exit')
    if (code !== 0) throw Error('Editor tests failed. Check ' + stage)
  } finally {
    await app.close()
  }
} finally {
  await api.stop()
}
// Keep traces, other tests, incomplete runs and unexpected attachments out of docs.
if (JSON.stringify((await readdir(screens)).sort()) !== JSON.stringify(expected))
  throw Error('Unexpected editor screenshot set')
const results = await readdir(join(stage, 'test'), { recursive: true })
for (const name of place) {
  const matches = results.filter((path) => basename(path) === name)
  if (matches.length !== 1) throw Error('Expected one capture of ' + name)
  await copyFile(join(stage, 'test', matches[0]!), join(screens, name))
}
const dest = resolve('docs/images/screens/editor')
await mkdir(dest, { recursive: true })
for (const name of [...expected, ...place]) await copyFile(join(screens, name), join(dest, name))
await rm(stage, { recursive: true, force: true })
console.log('Updated', expected.length + place.length, 'editor screenshots.')
