/**
 * The better of two photo-real builds stays, the other is kept beside it, and a rebuild is checked against the same photos
 * as last time (server/splat/splat_candidate.ts).
 */
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPhotoIds, endSwap, finishedSinceShown, holdOutSamePhotos, keptCheckPhotos, shownAlready, stagedTrain, stageOther } from '../../../server/splat/splat_candidate.ts'
import { holdsOut, photoCheckOf } from '../../../server/splat/splat_holdout.ts'
import { referenceScene } from '../../../server/unsplat/capture.ts'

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

test('boxes found in the build that is put away are not taken for the one put back', async (t) => {
  const { dir, build, back } = await folder(t)
  const base = join(dir, 'walk')
  const boxes = async () => (await referenceScene(base, (await stat(base + '.splat.ply')).mtimeMs)).boxes.map(({ label }) => label)
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000)
  await build('first', fit(22))
  await utimes(base + '.splat.ply', ago(60), ago(60))
  await build('second', fit(26))
  await utimes(base + '.splat.ply', ago(30), ago(30))
  await writeFile(base + '.splat-detect.manifest.json', JSON.stringify({ status: 'ok', input: 'splat' }))
  await writeFile(base + '.interactions.json', JSON.stringify({ objects: [{ id: 'a', label: 'chair', position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }] }))
  for (const file of ['.splat-detect.manifest.json', '.interactions.json']) await utimes(base + file, ago(10), ago(10))
  assert.deepEqual(await boxes(), ['chair'])
  await back()
  assert.deepEqual(await boxes(), [])
})

test('a swap names the build it is for: done already it is not done twice, and another build is not taken for it', async (t) => {
  const { dir, build } = await folder(t)
  await build('first', fit(22))
  await build('second', { ...fit(26), createdAt: '2026-02-02T00:00:00.000Z' })
  const [first, second] = ['2026-01-02T03:04:05.000Z', '2026-02-02T00:00:00.000Z']
  assert.equal(await shownAlready(dir, 'walk', first), null)
  assert.equal(await shownAlready(dir, 'walk', undefined), null)
  assert.ok(await shownAlready(dir, 'walk', second))
  assert.equal(await stageOther(dir, 'walk', join(dir, 'staged'), second), null)
  assert.ok(await stageOther(dir, 'walk', join(dir, 'staged'), first))
})

test('a swap leaves a manifest no older than its splat, and only small copies made since count as its own', async (t) => {
  const { dir, build, back } = await folder(t)
  await build('first', fit(22))
  await build('second', fit(26))
  const changed = async (suffix: string) => (await stat(join(dir, 'walk' + suffix))).mtimeMs
  const finish = join(dir, 'walk.splat-finish.manifest.json')
  await writeFile(finish, '{}')
  await utimes(finish, new Date(Date.now() - 5000), new Date(Date.now() - 5000))
  await back()
  assert.ok(await changed('.splat-train.manifest.json') >= await changed('.splat.ply'))
  assert.equal(await finishedSinceShown(dir, 'walk'), false)
  await utimes(finish, new Date(Date.now() + 1000), new Date(Date.now() + 1000))
  assert.equal(await finishedSinceShown(dir, 'walk'), true)
})

test('a swap the server stopped in keeps the build it replaced, or offers none when that is gone', async (t) => {
  const { dir, build, read } = await folder(t)
  const named = (psnr: number, createdAt: string) => ({ ...fit(psnr), scanId: 's-walk', createdAt })
  await build('first', named(22, '2026-01-01T00:00:00.000Z'))
  await build('second', named(26, '2026-02-02T00:00:00.000Z'))
  // Stopped with the first live again, and the second only under its rollback name.
  const stop = async (rollback: boolean) => {
    if (rollback) {
      const held = join(dir, '.fit-x', 'previous-y')
      await mkdir(held, { recursive: true })
      for (const ext of ['.splat.ply', '.splat-train.manifest.json']) await copyFile(join(dir, 'walk' + ext), join(held, 'file' + ext))
    }
    await copyFile(join(dir, 'walk.splat-other.ply'), join(dir, 'walk.splat.ply'))
    await copyFile(join(dir, 'walk.splat-other.manifest.json'), join(dir, 'walk.splat-train.manifest.json'))
  }
  await stop(true)
  await endSwap(dir, 'walk')
  assert.deepEqual([await read('.splat.ply'), await read('.splat-other.ply')], ['first', 'second'])
  assert.equal((await readdir(dir)).some((name) => name.startsWith('.fit-')), false)
  await endSwap(dir, 'walk')
  assert.equal(await read('.splat-other.ply'), 'second')

  await stop(false)
  await endSwap(dir, 'walk')
  assert.equal(await read('.splat.ply'), 'second')
  assert.equal((await readdir(dir)).some((name) => name.includes('splat-other')), false)
})

test('a build nobody could compare is shown, and the scored one is kept beside it', async (t) => {
  const { build, read } = await folder(t)
  await build('first', fit(26))
  const { holdout: _, evaluationSet: __, ...unscored } = fit(0)
  const made = await build('second', unscored as ReturnType<typeof fit>)
  assert.equal(made.keptPrevious, undefined)
  assert.match(made.outcome!, /could not be compared/)
  assert.deepEqual([await read('.splat.ply'), await read('.splat-other.ply')], ['second', 'first'])
  assert.equal(made.otherKept, true)
})

test('the result says a build is kept only when it is', async (t) => {
  const { dir, build, read } = await folder(t)
  await build('first', fit(26))
  // Nothing can be renamed onto a folder that holds something: the way back cannot be made.
  await mkdir(join(dir, 'walk.splat-other.ply', 'in the way'), { recursive: true })
  const lost = await build('second', fit(20))
  assert.deepEqual([lost.keptPrevious, lost.otherKept, await read('.splat.ply')], [true, false, 'first'])
  const { holdout: _, evaluationSet: __, ...unscored } = fit(0)
  const made = await build('third', unscored as ReturnType<typeof fit>)
  assert.deepEqual([made.otherKept, made.outcome, await read('.splat.ply')], [false, 'It could not be compared with the one before.', 'third'])

  // No readable record of the build before: nothing is said of its checks.
  await rm(join(dir, 'walk.splat-train.manifest.json'))
  assert.equal((await build('fourth', fit(25))).outcome, 'It could not be compared with the one before.')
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
