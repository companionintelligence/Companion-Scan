/** Generate fixed-calibration JPEG triplets and separate scoring depth with Scan's COLMAP test room. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeJpeg, mulVec, rayHit, renderView, ringViews } from '../unit/server/toy_sfm_scene.ts'
import { rotationToQuat } from '../../server/colmap/colmap_model.ts'

const out = process.argv[2]
if (!out || process.argv.length !== 3) throw Error('Usage: node tests/support/dsolve-room.mjs NEW_DIRECTORY')
await mkdir(out)
const width = 320, height = 240, focalPx = 240
const views = ringViews([2.5, 1.4, 2], [0.65, 0.55], 8, 12, 1.4, 37)
for (const [heading, view] of views.entries()) {
  const depth = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ray = mulVec(view.rotation, [(x + 0.5 - width / 2) / focalPx, (height / 2 - y - 0.5) / focalPx, -1])
      depth.writeFloatLE(rayHit(view.position, ray).t, 4 * (y * width + x))
    }
  }
  await writeFile(join(out, `reference-${heading}.f32`), depth)
  const [w, x, y, z] = rotationToQuat(view.rotation)
  for (const cm of [8, 16]) {
    const folder = join(out, `view-${heading}-cm-${cm}`)
    await mkdir(folder)
    const rows = []
    for (const index of [0, 1, 2]) {
      const shift = cm / 100 * (index - 1)
      const position = view.position.map((v, i) => v + shift * view.rotation[i][0])
      const file = `kf-0000${index}.jpg`
      const rgba = renderView({ width, height, focalPx }, { position, rotation: view.rotation })
      await writeFile(join(folder, file), await encodeJpeg(rgba, width, height, 95))
      rows.push({
        file, index, timestamp: index * 100, arRunId: 'synthetic', epoch: 0, scaleMode: 'webxr-metric',
        intrinsics: { perFrame:true, width, height, fx:focalPx, fy:focalPx, cx:width/2, cy:height/2 },
        pose: { position: { x:position[0], y:position[1], z:position[2] }, rotation: { x, y, z, w } },
      })
    }
    await writeFile(join(folder, 'keyframes.jsonl'), rows.map(r => JSON.stringify(r)).join('\n')+'\n')
  }
}
