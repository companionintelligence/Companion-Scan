/** A looping, translated virtual camera over a replayed Meta simulator room.
 * Stream RGB24 frames to FFmpeg. XR8 gets pixels only, never this mesh or its poses. */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { prepareReplay, virtualCamera } from './xr8-trajectory.mjs'

const [folder, index = '0', ...extra] = process.argv.slice(2)
const blackout = extra.length === 1 && extra[0] === '--blackout'
assert(folder && (blackout || !extra.length) && /^\d+$/.test(index) && !process.stdout.isTTY,
  'Usage: node tests/support/xr8-parallax.mjs REPLAY_ROOM [VIEW] [--blackout] | ffmpeg ...')
const { origin, render } = await prepareReplay(folder, index)
let minCoverage = 1
for (let i = 0; i < 144; i++) {
  // A 2.25 s camera obstruction at 24 fps. Keep the original trajectory
  // continuous on either side. The SDK must report its own loss and recovery.
  if (blackout && i === 96) {
    const black = Buffer.alloc(640*480*3)
    for (let j = 0; j < 54; j++) if (!process.stdout.write(black)) await once(process.stdout, 'drain')
  }
  const camera = virtualCamera(origin, i)
  const { rgb, mask } = render(camera)
  minCoverage = Math.min(minCoverage, mask.reduce((n, x) => n + x, 0) / mask.length)
  if (!process.stdout.write(rgb)) await once(process.stdout, 'drain')
}
console.error(JSON.stringify({ frames: blackout ? 198 : 144, minCoverage }))
