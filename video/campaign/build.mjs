import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { external, render } from './draw.mjs'
import { prepare, sha } from './audio.mjs'
import { capture } from './capture.mjs'
import { recheck } from './recheck.mjs'
import { playback, verifyMovies } from './verify.mjs'

const task = process.argv[2] || 'preflight'
const tasks = ['preflight', 'capture', 'audio', 'proof', 'render', 'check', 'recheck', 'all']
if (!tasks.includes(task)) throw Error('Choose ' + tasks.join(', '))
function configured(name) {
  if (!process.env[name]) throw Error('Set ' + name + ' first. See video/campaign/README.md.')
  return resolve(process.env[name])
}
const scan = resolve(import.meta.dirname, '../..')
const output = configured('SCAN_FILMS')
const inputs = configured('SCAN_PLATES')
const common = configured('CI_COMMON_ROOT')
const engine = join(configured('CI_BRAND_ROOT'), 'asset-engine')
const config = { scan, output, inputs, common, engine }
mkdirSync(output, { recursive: true })
for (const path of [scan, inputs, common, engine]) {
  const root = realpathSync(path) + sep
  if ((realpathSync(output) + sep).startsWith(root))
    throw Error('Use a separate output folder outside the inputs and checkouts.')
}
const hashes = JSON.parse(readFileSync(new URL('plates.json', import.meta.url)))
assert.deepEqual(Object.keys(hashes).sort(), external.map((x) => x + '.png').sort())
for (const [name, digest] of Object.entries(hashes))
  assert.equal(sha(join(inputs, name)), digest, name + ' does not match the reviewed plate')
for (const cmd of ['ffmpeg', 'ffprobe']) execFileSync(cmd, ['-version'], { stdio: 'ignore' })
for (const file of [
  join(common, 'packages/video-kit/src/promo.ts'),
  join(engine, 'tools/product-video/promos/render.mjs'),
])
  assert.ok(existsSync(file), file + ' missing')
if (['preflight', 'all', 'audio'].includes(task)) {
  const cache = process.env.CI_VIDEO_KOKORO_HOME || join(homedir(), '.cache/ci-video-kit/kokoro')
  process.env.HF_HUB_OFFLINE = '1'
  process.env.TRANSFORMERS_OFFLINE = '1'
  execFileSync(join(cache, 'venv/bin/python'), ['-B', '-c', 'import kokoro, torch, soundfile, numpy'])
  execFileSync('python3', ['-B', '-c', 'import numpy'])
}
const local = createRequire(join(output, 'render.cjs'))
assert.equal(local('@napi-rs/canvas/package.json').version, '0.1.80')
const app = createRequire(join(scan, 'package.json'))
for (const name of ['vite', 'playwright']) app.resolve(name)
console.log('Preflight OK. Local production requires final rights review.')
if (task === 'recheck') await recheck(output, configured('SCAN_RECHECK'))
if (task === 'capture' || task === 'all') await capture(config)
if (task === 'audio' || task === 'all') await prepare(config)
if (['proof', 'render', 'all'].includes(task)) await render(config, true)
if (['render', 'all'].includes(task)) await render(config)
if (['check', 'render', 'all'].includes(task)) {
  const report = await verifyMovies(config)
  await playback(config)
  console.log(
    report.frames +
      ' frames. Private review. Confirm rights for ' +
      report.rights.blocked.map((r) => r.id).join(', ') +
      '.',
  )
}
