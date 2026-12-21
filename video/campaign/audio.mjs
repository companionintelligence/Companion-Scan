import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { edits, voices, formats, destination, disclosure } from './plan.mjs'

export const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
export const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

export async function prepare({ common, engine, output }) {
  const kit = join(common, 'packages/video-kit/src')
  const studio = join(engine, 'tools/product-video/promos')
  const { promoCanvas, compilePromo, promoCaptions } = await import(kit + '/promo.ts')
  const sound = await import(kit + '/loudness.ts')
  const { mix } = await import(studio + '/render.mjs')
  const { loadGates, copyProblems } = await import(studio + '/../lib/variants/gates.mjs')
  const gates = await loadGates({ adsDir: engine + '/generated/ads' })
  for (const { id, title, score, shots } of edits) {
    const dir = join(output, 'work', id)
    mkdirSync(dir, { recursive: true })
    const canvases = Object.fromEntries(formats.map((f) => [f, promoCanvas(f)]))
    // The shot duration is the time given to its generated animation.
    const sources = {}
    const scenes = shots.map(([key, source, text, frames, read]) => {
      const duration = frames / 30
      sources[key] = { width: 1920, height: 1080, duration }
      return {
        id: key,
        source: key,
        plate: source,
        frames,
        text,
        read: read || text.replaceAll('\n', ' '),
        speed: 1,
        in: 0,
        out: duration,
        box: [0, 0, 1920, 1080],
      }
    })
    const units = [
      title,
      disclosure,
      destination,
      ...scenes.flatMap((s) => [s.text.replaceAll('\n', ' '), s.read]),
    ].map((text, i) => ({ where: id + ' ' + i, field: i ? 'body' : 'headline', text }))
    const check = copyProblems(gates, units, { id, now: new Date() })
    if (check.errors.length) throw Error(check.errors.join('\n'))
    // Brand Studio selects a procedural score using the plan id.
    const plan = { id: score, story: id, title, voices, canvases, ...compilePromo(scenes, sources), check }
    save(dir + '/plan.json', plan)
    mix(dir, plan, sound)
    const cues = JSON.parse(readFileSync(dir + '/cues.json'))
    writeFileSync(join(output, id + '.vtt'), promoCaptions(plan, cues))
    save(dir + '/takes.json', {
      plan: sha(dir + '/plan.json'),
      voice: sha(dir + '/dialogue.wav'),
      master: sha(dir + '/master.m4a'),
    })
  }
}
