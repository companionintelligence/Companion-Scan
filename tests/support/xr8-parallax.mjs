/** A looping, translated virtual camera over a replayed Meta simulator room.
 * Stream RGB24 frames to FFmpeg. XR8 gets pixels only, never this mesh or its poses. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { prepareReplay, virtualCamera } from './xr8-trajectory.mjs'

const [folder, index = '0', ...extra] = process.argv.slice(2)
assert(folder && !extra.length && /^\d+$/.test(index) && !process.stdout.isTTY,
  'Usage: node tests/support/xr8-parallax.mjs REPLAY_ROOM [VIEW] | ffmpeg ...')
const { origin, render } = await prepareReplay(folder, index)
let minCoverage = 1
for (let i = 0; i < 144; i++) {
  const camera = virtualCamera(origin, i)
  const { rgb, mask } = render(camera)
  minCoverage = Math.min(minCoverage, mask.reduce((n, x) => n + x, 0) / mask.length)
  if (!process.stdout.write(rgb)) await once(process.stdout, 'drain')
}
console.error(JSON.stringify({ frames: 144, minCoverage }))
