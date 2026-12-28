// Project eight overlapping 90° horizontal fields of view per CC0 panorama.
// Run separately from inference. Never accept arbitrary camera data as a fixture.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import panoramas from './panoramas.json' with { type: 'json' }

const [input, output] = process.argv.slice(2)
if (!input || !output) throw Error('Expected panorama and new frame directories')
await mkdir(output, { mode: 0o700 })
const width = 1280, height = 960, tilt = Math.PI / 18
const lon = new Float64Array(width * height)
const lat = new Float64Array(width * height)
for (let i = 0; i < lon.length; i++) {
  const x = (2 * (i % width) + 1 - width) / width
  const y = (2 * Math.floor(i / width) + 1 - height) / width
  const z = Math.cos(tilt) - y * Math.sin(tilt)
  lon[i] = Math.atan2(x, z) / (2 * Math.PI) + 0.5
  lat[i] = Math.atan2(y * Math.cos(tilt) + Math.sin(tilt), Math.hypot(x, z)) / Math.PI + 0.5
}
for (const [room, digest] of Object.entries(panoramas)) {
  const source = await readFile(join(input, room + '.jpg'))
  if (createHash('sha256').update(source).digest('hex') !== digest) throw Error('Changed asset: ' + room)
  const { data, info } = await sharp(source).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  const rgb = Buffer.alloc(width * height * 3)
  for (let turn = 0; turn < 8; turn++) {
    for (let i = 0; i < lon.length; i++) {
      const x = Math.floor((lon[i] + turn / 8) * info.width) % info.width
      const y = Math.floor(lat[i] * info.height)
      const pos = (x + y * info.width) * 3
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = data[pos + c]
    }
    const photo = await sharp(rgb, { raw: { width, height, channels: 3 } }).jpeg({ quality: 80 }).toBuffer()
    await writeFile(join(output, room + '-' + turn + '.jpg'), photo)
  }
}
