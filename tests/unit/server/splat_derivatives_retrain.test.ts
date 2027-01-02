/**
 * A retrain must not leave the earlier run's finished files behind.
 *
 * The .sog and the finish manifest that numbers it are made from one trained splat. When a new splat replaces it,
 * they describe a splat that is no longer on disk: the editor would show the old bytes under the new numbers while the
 * chained finish runs, and for good when SPLAT_FINISH_AUTO is off or the finish is cancelled. The train job removes
 * them once the new splat is written. These cases pin which files go, which stay, and that the job calls the removal
 * before it commits its result.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeSplatDerivativesOfPreviousRun } from '../../../server/splat/splat_finish.ts'

async function scansWith(files: string[]): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'splat-derivatives-'))
  for (const name of files) await fs.writeFile(path.join(dir, name), 'x')
  return dir
}

async function present(dir: string): Promise<string[]> {
  return (await fs.readdir(dir)).sort()
}

const EARLIER_RUN = [
  'room.splat.ply',
  'room.sog',
  'room.compressed.ply',
  'room.splat-finish.manifest.json',
  'room.splat-align.manifest.json',
  'other.sog',
  'other.splat-finish.manifest.json',
]

test('a retrain that wrote its own compressed PLY removes the old .sog and finish manifest, and keeps the rest', async () => {
  const dir = await scansWith(EARLIER_RUN)
  try {
    await removeSplatDerivativesOfPreviousRun({ scansDir: dir, base: 'room', trainWroteCompressed: true })
    assert.deepEqual(await present(dir), [
      'other.sog',
      'other.splat-finish.manifest.json',
      'room.compressed.ply',
      'room.splat-align.manifest.json',
      'room.splat.ply',
    ])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a retrain that wrote no compressed PLY also removes the old one, which describes the replaced splat', async () => {
  const dir = await scansWith(EARLIER_RUN)
  try {
    await removeSplatDerivativesOfPreviousRun({ scansDir: dir, base: 'room', trainWroteCompressed: false })
    assert.ok(!(await present(dir)).includes('room.compressed.ply'))
    assert.ok((await present(dir)).includes('room.splat.ply'), 'the new splat is kept')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a scan with nothing finished yet is not an error', async () => {
  const dir = await scansWith(['room.splat.ply'])
  try {
    await removeSplatDerivativesOfPreviousRun({ scansDir: dir, base: 'room', trainWroteCompressed: false })
    assert.deepEqual(await present(dir), ['room.splat.ply'])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a retrain removes the splat layer the earlier finish made, and keeps one a device sent', async () => {
  for (const [job, kept] of [['splat-finish', false], ['device-upload', true]] as const) {
    const dir = await scansWith(['room.splat.ply', 'room.splat.glb'])
    try {
      const record = {
        id: 'gaussian-splat', type: 'gaussian-splat', file: 'room.splat.glb', node: 'gaussian-splat', frame: 'scan', count: 1, source: { job },
      }
      await fs.writeFile(path.join(dir, 'room.layers.json'), JSON.stringify({ scan: 'room.glb', layers: [record] }))
      await removeSplatDerivativesOfPreviousRun({ scansDir: dir, base: 'room', trainWroteCompressed: true })
      assert.equal((await present(dir)).includes('room.splat.glb'), kept, job)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }
})

test('the train job removes the earlier run\'s outputs after writing the new splat, before it commits', async () => {
  const mainSource = await fs.readFile(fileURLToPath(new URL('../../../server/main.ts', import.meta.url)), 'utf8')
  const start = mainSource.indexOf('async function _runSplatTrainJob(')
  const commit = mainSource.indexOf('const chainedFinishJobId = await commitWorldJob(', start)
  const call = mainSource.lastIndexOf('removeSplatDerivativesOfPreviousRun(', commit)
  assert.ok(start > 0 && commit > start, 'the train job is in main.ts')
  assert.ok(call > start && call < commit, 'the removal runs inside the train job, before its commit')
  assert.ok(mainSource.slice(call - 200, call).includes("if (result.status === 'ok')"), 'the removal is made only for a splat that trained')
  // A swap started again finds its build shown already. Copies made from that build stay.
  const again = mainSource.indexOf('removeSplatDerivativesOfPreviousRun(', start)
  assert.ok(again < call && mainSource.slice(again - 100, again).includes('if (!await finishedSinceShown(SCANS_DIR, base))'))
})
