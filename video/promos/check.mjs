// Compile the two private edits without a camera, a service, a voice model or any media files.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const read = file => JSON.parse(readFileSync(join(import.meta.dirname, file), 'utf8'))
const { values: { out } } = parseArgs({ options: { out: { type: 'string' } } })
const common = process.env.CI_COMMON_ROOT || (process.env.CI_WORKSPACE && join(process.env.CI_WORKSPACE, 'CI-Common'))
if (!common) throw Error('Set CI_COMMON_ROOT to a CI-Common checkout containing video-kit/src/promo.ts.')
const kit = pathToFileURL(resolve(common, 'packages/video-kit/src/promo.ts'))
const { compilePromo, promoCanvas, promoCaptions, PROMO_FPS } = await import(kit.href)
assert.equal(PROMO_FPS, 30)
const canvases = { portrait: promoCanvas('portrait'), landscape: promoCanvas('landscape') }
const cuts = read('edits.json')
const adapter = []
assert.deepEqual(cuts.map(c => c.id), ['desk-check', 'window-seat'])

for (const { id, title, voices, score, frames, shots } of cuts) {
  // Each generated scene has a virtual full-frame source. The compositor stages
  // it again for portrait. These bounds do not assert availability of any asset.
  const sources = {}
  const clips = shots.map(({ cue, ...shot }) => {
    assert.ok(shot.headline.trim() && shot.headline.split('\n').length <= 2, shot.id)
    const duration = shot.frames / PROMO_FPS
    const { w, h } = canvases.landscape
    sources[shot.source] = { width: w, height: h, duration }
    return {
      ...shot, read: shot.read ?? shot.text.replaceAll('\n', ' '),
      trimSyntheticTailMs: shot.trimSyntheticTailMs ?? 0,
      in: 0, out: duration, box: [0, 0, w, h],
    }
  })
  const plan = { id, title, voices, canvases, ...compilePromo(clips, sources) }
  assert.equal(plan.frames, frames)
  const cues = shots.map(({ text, cue: [start, end] }) => ({ text, start, end }))
  const subtitles = promoCaptions(plan, cues)
  console.log(id, plan.seconds, 'seconds,', frames, 'frames,', cues.length, 'caption cues')
  if (!out) continue
  const dir = join(out, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n')
  writeFileSync(join(dir, id + '.vtt'), subtitles)
  adapter.push({ id, title, score, shots: shots.map(s => [
    s.id, s.source, s.headline, s.text.replaceAll('\n', ' '), s.frames, ...(s.read ? [s.read] : []),
  ]) })
}
if (out) writeFileSync(join(out, 'edits.json'), JSON.stringify(adapter, null, 2) + '\n')

// Coverage is informational and belongs to the separate product film.
const ids = read('../storyboard.json').scenes.flatMap(s => (s.shots ?? []).map(t => t.id))
const names = ids.flatMap(id => [id + '.png', id + '.mobile.png'])
const missing = names.filter(name => !existsSync(join(import.meta.dirname, '../assets/shots', name)))
console.log('Separate storyboard.json:', missing.length, 'of', names.length, 'shot files missing')
