/**
 * The better of two photo-real builds stays, the other is kept beside it, and a rebuild is checked against the same photos
 * as last time (server/splat/splat_candidate.ts).
 */
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPhotoIds, holdOutSamePhotos, keptCheckPhotos, stagedTrain, stageOther } from '../../../server/splat/splat_candidate.ts'
import { holdsOut, photoCheckOf } from '../../../server/splat/splat_holdout.ts'

const fit = (psnr: number, ids = ['a', 'b', 'c']) => ({
  status: 'ok', createdAt: '2026-01-02T03:04:05.000Z', timing: { elapsedMs: 60_000 }, evaluationSet: `poses-${psnr}`,
  holdout: {
    every: 8, heldOutFrames: ids.length, trainingFrames: ids.length * 7, psnr, ssim: .8, lpips: null, computedBy: 'trainer' as const,
    colourCorrected: false as const, trainerVersion: null, photos: ids.map((id) => ({ id, psnr, ssim: .8 })),
  },
})

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'keep-better-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const build = (name: string, manifest: ReturnType<typeof fit>) => stagedTrain(dir, 'walk', undefined, async (stem) => {
    await writeFile(stem + '.splat.ply', name)
    await writeFile(stem + '.splat-train.manifest.json', JSON.stringify(manifest))
    return { status: 'ok', manifest }
  })
  const back = () => stagedTrain(dir, 'walk', undefined, async (stem) => {
    const manifest = await stageOther<ReturnType<typeof fit>>(dir, 'walk', stem)
    if (!manifest) throw Error('none')
    return { status: 'ok', manifest }
  }, undefined, undefined, true)
  const read = (suffix: string) => readFile(join(dir, 'walk' + suffix), 'utf8')
  return { dir, build, back, read }
}

test('a rebuild on corrected poses replaces a blurrier one, and a worse one does not', async (t) => {
  const { dir, build, read } = await folder(t)
  assert.equal((await build('first', fit(22))).outcome, undefined)
  assert.deepEqual((await readdir(dir)).sort(), ['walk.splat-train.manifest.json', 'walk.splat.ply'])

  const better = await build('second', fit(26))
  assert.equal(better.keptPrevious, undefined)
  assert.match(better.outcome!, /better than the one before/)
  assert.deepEqual([await read('.splat.ply'), await read('.splat-other.ply')], ['second', 'first'])

  const worse = await build('third', fit(23))
  assert.equal(worse.keptPrevious, true)
  assert.match(worse.outcome!, /^Kept the photo-real 3D you had/)
  assert.deepEqual([await read('.splat.ply'), await read('.splat-other.ply')], ['second', 'third'])
  assert.equal(JSON.parse(await read('.splat-other.manifest.json')).holdout.psnr, 23)
  assert.equal(JSON.parse(await read('.splat-train.manifest.json')).holdout.psnr, 26)
})

test('a build checked against other photos replaces the one before, which can be had back', async (t) => {
  const { build, back, read } = await folder(t)
  await assert.rejects(back(), /none/)
  await build('first', fit(26))
  assert.match((await build('second', fit(20, ['x', 'y', 'z']))).outcome!, /could not be compared/)
  assert.equal(await read('.splat.ply'), 'second')

  const before = Date.now()
  await back()
  assert.deepEqual([await read('.splat.ply'), await read('.splat-other.ply')], ['first', 'second'])
  const shown = JSON.parse(await read('.splat-train.manifest.json'))
  assert.equal(shown.trainedAt, '2026-01-02T03:04:05.000Z')
  // What was derived from the build it replaced is older than the moment this one landed, and what is made next is not.
  assert.ok(Date.parse(shown.createdAt) + 60_000 >= before)
  assert.ok(Date.parse(shown.createdAt) + 60_000 <= Date.now())

  // Asked for again, though it scores worse than the one it replaces: the person chose it.
  await back()
  assert.equal(await read('.splat.ply'), 'second')
  await back()
  assert.equal(JSON.parse(await read('.splat-train.manifest.json')).trainedAt, '2026-01-02T03:04:05.000Z')
})

test('the photos last held out are held out again when the walk has grown or lost some', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'same-photos-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'images'))
  const write = async (numbers: number[]) => {
    for (const n of numbers) await writeFile(join(dir, `images/kf-${n}.jpg`), `photo ${n}`)
    await writeFile(join(dir, 'transforms.json'), JSON.stringify({ camera_model: 'PERSPECTIVE', frames: numbers.map((n) => ({ file_path: `images/kf-${n}.jpg`, fl_x: n })) }))
  }
  const order = async () => (JSON.parse(await readFile(join(dir, 'transforms.json'), 'utf8')).frames as Array<{ file_path: string; fl_x: number }>)
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)

  await write(range(0, 32))
  const known = await checkPhotoIds(dir, 1920, 8)
  assert.equal(known.length, 4)
  // Nothing known: the dataset is left as it was written.
  await holdOutSamePhotos(dir, [], 1920, 8)
  assert.deepEqual((await order()).map((f) => f.fl_x), range(0, 32))

  // Three photos lost, one of them a check photo, and eight new ones.
  await write(range(1, 3).concat(range(4, 41)))
  await holdOutSamePhotos(dir, known, 1920, 8)
  const frames = await order()
  assert.deepEqual(frames.map((f) => f.fl_x).sort((a, b) => a - b), range(1, 3).concat(range(4, 41)))
  assert.ok(frames.every((f) => f.file_path === `images/kf-${f.fl_x}.jpg`))
  const again = await checkPhotoIds(dir, 1920, 8)
  assert.equal(again.length, 5)
  assert.equal(known.filter((id) => again.includes(id)).length, 3)
  // Scored at another size, a photo is not the same check.
  assert.ok((await checkPhotoIds(dir, 960, 8)).every((id) => !again.includes(id)))
})

test('the check photos are the shown build\'s, or the kept one\'s when that has none', async (t) => {
  const { dir, build } = await folder(t)
  assert.deepEqual(await keptCheckPhotos(dir, 'walk'), [])
  await build('first', fit(26))
  assert.deepEqual(await keptCheckPhotos(dir, 'walk'), ['a', 'b', 'c'])
  await writeFile(join(dir, 'walk.splat-other.manifest.json'), JSON.stringify(fit(20, ['x'])))
  await writeFile(join(dir, 'walk.splat-train.manifest.json'), JSON.stringify({ status: 'ok' }))
  assert.deepEqual(await keptCheckPhotos(dir, 'walk'), ['x'])
})

test('a walk long enough is checked without being asked, and never against a person\'s choice', () => {
  assert.equal(photoCheckOf({}, {}), 'auto')
  assert.equal(photoCheckOf(undefined, { SPLAT_PHOTO_CHECK: '0' }), false)
  assert.equal(photoCheckOf({ evalHoldout: true }, { SPLAT_PHOTO_CHECK: '0' }), true)
  assert.equal(photoCheckOf({ evalHoldout: false }, {}), false)
  assert.equal(photoCheckOf({ evalHoldout: 'yes' }, {}), 'auto')
  assert.deepEqual([holdsOut('auto', 23), holdsOut('auto', 24), holdsOut(true, 7), holdsOut(true, 8), holdsOut(false, 99), holdsOut(undefined, 99)],
    [false, true, false, true, false, false])
})
