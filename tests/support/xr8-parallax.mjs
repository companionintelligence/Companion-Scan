/** A looping, translated virtual camera over a replayed Meta simulator room.
 * Stream RGB24 frames to FFmpeg. XR8 gets pixels only, never this mesh or its poses. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { asFaces, boundedFile } from '../../scripts/lib/room-geometry.mjs'
import { hash } from '../../scripts/lib/simulator-gltf.mjs'
import { alignedRows, inspectPoseLag } from '../../scripts/lib/simulator-lag.mjs'
import { depthBuffer } from '../../scripts/lib/simulator-surface.mjs'
import { neighbours, projectView } from '../../scripts/lib/simulator-view.mjs'

const [folder, index = '0', ...extra] = process.argv.slice(2)
assert(folder && !extra.length && /^\d+$/.test(index) && !process.stdout.isTTY,
  'Usage: node tests/support/xr8-parallax.mjs REPLAY_ROOM [VIEW] | ffmpeg ...')
const source = join(folder, 'sess-meta-posed')
const { reference } = JSON.parse(await readFile(join(folder, 'expected.json')))
const rows = (await readFile(join(source, 'keyframes.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
assert(reference.length === rows.length && rows.length <= 256 && rows[+index])
const faces = asFaces(JSON.parse(await readFile(join(folder, 'room.json'))).mesh)
const photo = async row => {
  assert(/^kf-\d+\.jpg$/.test(row.file))
  const bytes = await boundedFile(join(source, row.file), 16 << 20)
  assert.equal(hash(bytes), reference[row.index].left.sha256)
  return bytes
}
const { intervals } = await inspectPoseLag(rows, faces, photo)
const views = alignedRows(rows, intervals).filter(row => !row.poseUnavailable)
  .map(row => ({ ...reference[row.simulatorPoseIndex ?? row.index].left, row }))
const origin = reference[+index].left
const sources = neighbours(origin, views).slice(0, 6)
for (const src of sources) {
  assert(src.w > 0 && src.h > 0 && src.w * src.h <= 4096 ** 2)
  src.rgb = await sharp(await photo(src.row), { limitInputPixels: 4096 ** 2 })
    .toColourspace('srgb').removeAlpha().raw().toBuffer()
  src.depth = depthBuffer(faces, src)
}

// Stay upright at 8° below horizontal throughout. A sinusoidal 56 cm traverse
// repeats at 24 fps, without a jump across the end of the video.
const pitch = 8 * Math.PI / 180, c = Math.cos(pitch), s = Math.sin(pitch)
const yaw = Math.atan2(origin.transform[0][2], origin.transform[2][2])
const a = Math.cos(yaw), b = Math.sin(yaw)
let minCoverage = 1
for (let i = 0; i < 144; i++) {
  const shift = .28 * Math.sin(2 * Math.PI * i / 144)
  const x = origin.position[0] + a * shift, y = origin.position[1], z = origin.position[2] - b * shift
  const camera = { position: [x, y, z], w: 640, h: 480, cx: 320, cy: 240, fx: 525, fy: 525,
    transform: [[a, -s*b, c*b, x], [0, c, s, y], [-b, -s*a, c*a, z], [0, 0, 0, 1]] }
  const { rgb, mask } = projectView({ ...camera, depth: depthBuffer(faces, camera) }, sources)
  minCoverage = Math.min(minCoverage, mask.reduce((n, x) => n + x, 0) / mask.length)
  if (!process.stdout.write(rgb)) await once(process.stdout, 'drain')
}
console.error(JSON.stringify({ frames: 144, minCoverage }))
