// Run with node from the repo. Scoring uses the known perturbation only after
// matching. The third pass is never provided to either registration method.
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readKeyframes } from '../../server/splat/splat_train_dataset.ts'
import { fuseRegisteredDepth } from '../../server/layers/lidar_layer.ts'
import { comparePlacedClouds } from '../../server/register/place_register.ts'
import { transformPositions, yawTranslationMatrix } from '../../server/register/scan_match.ts'
import { surfaceRefiner } from '../../server/register/open3d.ts'
import { methodProposal } from '../../src/world/register-proposal.ts'
import { multiplyMat4 } from '../../src/world/mat4.ts'

const [root, out, mode] = process.argv.slice(2)
const error = yawTranslationMatrix(2 * Math.PI / 180, 0.067, 0, -0.049)
const identity = yawTranslationMatrix(0, 0, 0, 0)
const summary = {}
for (const room of await readdir(root)) {
  const dest = join(out, room)
  await mkdir(dest, { recursive: true })
  const load = async id => {
    const sessionDir = join(root, room, id)
    const rows = await readKeyframes(sessionDir)
    const { cloud, used } = await fuseRegisteredDepth({ sessionDir, _decodeImage: async () => null }, rows,
      { voxelM: 0.04, minRangeM: 0.1, maxRangeM: 6 })
    assert.equal(used, id === 'holdout' ? 18 : ['--return', '--ceiling-step', '--floor-step', '--return-support', '--selected-returns'].includes(mode) ? 48 : mode === '--tilt' ? 42 : 18)
    await writeFile(join(dest, id + '.f32'), new Uint8Array(cloud.positions.buffer))
    return cloud.positions
  }
  const reference = await load('first')
  const moving = await load('second')
  const displaced = transformPositions(moving, error)
  const scan = (id, localToWorld) => ({ scanId: id, filename: id + '.glb', name: id, localToWorld,
    scaleMode: 'webxr-metric', calibrationMethod: 'two-point-ground' })
  const refine = process.env.SCAN_OPEN3D_PYTHON ? surfaceRefiner(process.env.SCAN_OPEN3D_PYTHON) : undefined
  const result = await comparePlacedClouds({ scan: scan('second', error), positions: displaced },
    [{ scan: scan('first', identity), load: async () => reference }], { refine })
  const holdout = await load('holdout')
  const rmse = transform => {
    const shifted = transformPositions(holdout, multiplyMat4(transform || identity, error))
    return Math.sqrt(3 * shifted.reduce((s, x, i) => s + (x - holdout[i]) ** 2, 0) / shifted.length)
  }
  const correction = methodProposal(result, 'open3d')
  if (result.proposal.status !== 'proposed') assert(!correction)
  const afterM = correction && rmse(correction.transform)
  if (correction) assert(afterM <= rmse(result.proposal.transform), room + ' regressed')
  await writeFile(join(dest, 'proposal.json'), JSON.stringify(result))
  const row = { afterM, fit: result.surfaceFit, status: result.proposal.status, reason: result.proposal.reason, injected: error, seed: result.proposal.transform,
    initialM: rmse(identity), baselineM: rmse(result.proposal.transform), heldOut: holdout.length / 3 }
  summary[room] = row
  await writeFile(join(dest, 'baseline.json'), JSON.stringify(row))
  console.log(room, row.status, row.reason, row.baselineM, row.afterM)
}
await writeFile(join(out, 'baseline.json'), JSON.stringify(summary, null, 2))
