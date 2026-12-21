// Re-capture in another output directory, then compare only the pixels in the film.
// The offscreen content of the mock camera and masked configuration can vary.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { edits } from './plan.mjs'
import { detail } from './draw.mjs'
import { save } from './audio.mjs'

export async function recheck(output, candidate) {
  const { loadImage, createCanvas } = createRequire(join(output, 'render.cjs'))('@napi-rs/canvas')
  const folders = [output, candidate].map((dir) => join(dir, 'work/ui'))
  const captures = folders.map((dir) => JSON.parse(readFileSync(join(dir, 'capture.json'))))
  for (const capture of captures) assert.deepEqual(capture.blocked, [])
  const crops = []
  for (const [id, key] of edits.flatMap((e) => e.shots)) {
    if (!detail[id]) continue
    const [[x, y, w, h]] = detail[id]
    const [before, after] = await Promise.all(
      folders.map(async (dir) => {
        const image = await loadImage(join(dir, key + '.png'))
        const k = image.width / 480
        const canvas = createCanvas(Math.ceil(w * k), Math.ceil(h * k))
        canvas.getContext('2d').drawImage(image, -Math.floor(x * k), -Math.floor(y * k))
        return Buffer.from(canvas.data())
      }),
    )
    assert.equal(before.length, after.length, key + ' size changed')
    const rgbaDifferences = before.reduce((count, v, i) => count + Number(v !== after[i]), 0)
    crops.push({ id, key, rgbaDifferences })
  }
  save(join(output, 'qa/recheck.json'), { captures, crops })
  assert.equal(crops.length, Object.keys(detail).length)
  for (const crop of crops) assert.equal(crop.rgbaDifferences, 0, 'Review changed UI in ' + crop.id)
  console.log(crops.length + ' rendered control crops match.')
}
