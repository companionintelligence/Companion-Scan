import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, stat, rm, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { checkBrushDetail, canCheckDetail } from '../../../server/splat/splat_detail.ts'
import { brushHoldout, holdoutNote } from '../../../server/splat/splat_holdout.ts'
import { buildBrushArgs, resolveParams } from '../../../server/splat/splat_train.ts'

const scores = { iteration: 120, held: 2, training: 14, psnr: 28, ssim: .96 }
test('only bounded photo checks request extra renders', () => {
  const params = resolveParams({ sessionDir: 'sess-x', outputPlyPath: 'room.ply', maxResolution: 1920 })
  const flags = (evalFrames: number, evalHoldout: boolean) =>
    buildBrushArgs('/data', '/out', { ...params, evalFrames, evalHoldout })
  assert.ok(flags(16, true).includes('--eval-save-to-disk'))
  assert.ok(flags(198, true).includes('--eval-save-to-disk'))
  assert.ok(!flags(16, false).includes('--eval-save-to-disk'))
  assert.ok(!flags(256, true).includes('--eval-save-to-disk'))
  assert.ok(flags(256, true).includes('--eval-split-every'))
  assert.ok(!canCheckDetail(7, 1920))
})

test('photo check finds one bad tile even in a good average and discards the renders', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scan-photo-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'exports'), evaluation = join(dir, 'eval_120'), target = join(evaluation, 'images')
  const frames = Array.from({ length: 16 }, (_, i) => ({ file_path: 'images/kf-' + (16 - i) + '.jpg' }))
  await mkdir(join(root, 'images'))
  const solid = () => sharp({ create: { width: 16, height: 16, channels: 3, background: 'black' } })
  for (const i of [0, 8]) await solid().jpeg().toFile(join(root, frames[i].file_path))
  const run = () => checkBrushDetail(root, dir, 120, 16, 16)
  for (const scenario of ['tile', 'missing', 'wrong-name', 'extra', 'wrong-size', 'corrupt', 'duplicate']) {
    await mkdir(target, { recursive: true })
    await writeFile(join(root, 'transforms.json'), JSON.stringify({ frames }))
    await solid().png().toFile(join(target, 'kf-16.png'))
    const png = join(target, scenario === 'wrong-name' ? 'kf-7.png' : 'kf-8.png')
    if (scenario === 'tile') await solid().composite([{ top: 8, left: 4,
      input: Buffer.alloc(48, 255), raw: { width: 4, height: 4, channels: 3 } }]).png().toFile(png)
    if (scenario === 'corrupt') await writeFile(png, 'bad')
    if (scenario === 'wrong-size') await solid().resize(12,16).png().toFile(png)
    if (['extra', 'wrong-name', 'duplicate'].includes(scenario)) await solid().png().toFile(png)
    if (scenario === 'extra') await solid().png().toFile(join(target, 'kf-9.png'))
    if (scenario === 'duplicate') await writeFile(join(root, 'transforms.json'),
      JSON.stringify({ frames: frames.map((f,i) => i === 3 ? frames[8] : f) }))
    const detail = await run()
    await assert.rejects(stat(evaluation), { code: 'ENOENT' })
    const result = brushHoldout({ ...scores, detail }, 16, 120)
    assert.equal(result.holdout?.psnr, 28)
    if (scenario !== 'tile') assert.equal(detail, undefined, scenario)
    else {
      assert.deepEqual(detail, { frameIndex: 8, col: 1, row: 2, meanErrorPct: 6.25, patchErrorPct: 100 })
      assert.match(holdoutNote(true, { tool: 'brush', ...result }), /view 9, row 3, column 2/)
    }
  }
})

test('worker can only supply a real held-out index, a cell and bounded errors', () => {
  const detail = { frameIndex: 8, col: 0, row: 3, meanErrorPct: 1, patchErrorPct: 3.126, path: '/private' }
  const check = (change: object) => brushHoldout({ ...scores, detail: { ...detail, ...change } }, 16, 120).holdout
  assert.deepEqual(check({})?.detail, { frameIndex: 8, col: 0, row: 3, meanErrorPct: 1, patchErrorPct: 3.13 })
  for (const change of [{ frameIndex: 3 }, { frameIndex: 16 }, { frameIndex: -8 }, { row: -1 }, { col: 4 },
    { row: 1.5 }, { col: '0' }, { patchErrorPct: 101 }, { meanErrorPct: NaN }, { meanErrorPct: 4 }]) {
    assert.equal(check(change)?.detail, undefined)
  }
})
