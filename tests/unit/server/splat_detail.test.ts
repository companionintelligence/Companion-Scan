import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, stat, rm, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { checkBrushViews, canCheckDetail, photoScores } from '../../../server/splat/splat_detail.ts'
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
  assert.ok(flags(1024, true).includes('--eval-save-to-disk'))
  assert.ok(!flags(1032, true).includes('--eval-save-to-disk'))
  assert.ok(flags(1032, true).includes('--eval-split-every'))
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
  const run = () => checkBrushViews(root, dir, 120, 16, 16)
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
    const views = await run()
    const detail = views?.detail
    await assert.rejects(stat(evaluation), { code: 'ENOENT' })
    const result = brushHoldout({ ...scores, ...views }, 16, 120, ['first', 'second'])
    assert.equal(result.holdout?.psnr, 28)
    if (scenario !== 'tile') {
      assert.equal(detail, undefined, scenario)
      assert.equal(result.holdout?.photos, undefined, scenario)
    } else {
      assert.deepEqual(result.holdout?.photos?.map(({ id }) => id), ['first', 'second'])
      assert.equal(result.holdout?.photos?.[0]?.psnr, 99)
      assert.ok(result.holdout!.photos![1]!.psnr < 20 && result.holdout!.photos![1]!.ssim < 1)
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

test('a photo score falls with noise and with blur, whatever the trainer reports', () => {
  const size = 64
  const picture = (at: (x: number, y: number) => number) => {
    const bytes = Buffer.alloc(size * size * 3)
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) bytes.fill(at(x, y), (y * size + x) * 3, (y * size + x) * 3 + 3)
    return bytes
  }
  const stripes = picture((x) => x % 4 < 2 ? 60 : 200)
  const exact = photoScores(stripes, stripes, size, size)
  assert.deepEqual([exact.psnr, Math.round(exact.ssim * 1000) / 1000], [99, 1])
  const noisy = photoScores(stripes, picture((x, y) => (x % 4 < 2 ? 60 : 200) + (x * 7 + y * 13) % 20), size, size)
  const blurred = photoScores(stripes, picture(() => 130), size, size)
  assert.ok(noisy.psnr > blurred.psnr && noisy.ssim > .9)
  assert.ok(blurred.ssim < .1)
})

test('per-photo scores are kept only when there is one valid pair for each photo known here', () => {
  const photos = [{ psnr: 28.123, ssim: .91234, path: '/private' }, { psnr: 30, ssim: .95 }]
  const check = (given: unknown, ids = ['a', 'b']) => brushHoldout({ ...scores, photos: given }, 16, 120, ids).holdout?.photos
  assert.deepEqual(check(photos), [{ id: 'a', psnr: 28.12, ssim: .9123 }, { id: 'b', psnr: 30, ssim: .95 }])
  for (const bad of [undefined, 'no', photos.slice(1), [...photos, photos[0]], [photos[0], null], [photos[0], { psnr: 101, ssim: 1 }],
    [photos[0], { psnr: 20, ssim: 2 }], [photos[0], { psnr: '20', ssim: 1 }]]) assert.equal(check(bad), undefined)
  assert.equal(check(photos, []), undefined)
})
