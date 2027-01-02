/** Which of two photo-real builds draws a scan better (src/shared/splat-compare.ts), and what a person reads of it. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildOutcomeText, compareFits, otherBuildText, type SplatFit } from '../../../src/shared/splat-compare.ts'

const fit = (psnr: number, ssim: number, ids = ['a', 'b', 'c', 'd'], more: Partial<SplatFit> = {}): SplatFit => ({
  status: 'ok',
  holdout: {
    every: 8, heldOutFrames: ids.length, trainingFrames: ids.length * 7, psnr, ssim, lpips: null, computedBy: 'trainer',
    colourCorrected: false, trainerVersion: null, photos: ids.map((id) => ({ id, psnr, ssim })),
  },
  ...more,
})

test('the build that matches the shared photos better wins, and a difference as small as a retrain makes is no difference', () => {
  assert.equal(compareFits(fit(24, .7), fit(26, .8)).better, 'second')
  assert.equal(compareFits(fit(26, .8), fit(24, .7)).better, 'first')
  assert.equal(compareFits(fit(24, .7), fit(24.2, .704)).better, 'neither')
  assert.equal(compareFits(fit(24, .7), fit(24, .72)).better, 'second')
  assert.equal(compareFits(fit(24, .7), fit(25, .7)).better, 'second')
  // One score up and the other down says nothing about which looks better.
  assert.equal(compareFits(fit(24, .7), fit(25, .6)).better, 'neither')
})

test('only photos both were checked against are counted, and too few of them say nothing', () => {
  const first = fit(24, .7, ['a', 'b', 'c', 'x'])
  first.holdout!.photos![3] = { id: 'x', psnr: 90, ssim: 1 }
  const result = compareFits(first, fit(26, .8, ['a', 'b', 'c', 'y']))
  assert.equal(result.basis === 'photos' && result.photos, 3)
  assert.equal(result.better, 'second')
  assert.equal(compareFits(fit(24, .7, ['a', 'b']), fit(26, .8, ['a', 'b'])).better, 'unknown')
  const long = Array.from({ length: 20 }, (_, i) => `p${i}`)
  assert.equal(compareFits(fit(24, .7, long), fit(26, .8, [...long.slice(0, 9), ...long.slice(0, 11).map((id) => 'q' + id)])).better, 'unknown')
  assert.equal(compareFits({ status: 'ok' }, fit(26, .8)).better, 'unknown')
})

test('a build that failed its shape check loses to one that did not, whatever its photos say', () => {
  const misshapen = fit(40, .99, undefined, { quality: { degenerate: true } })
  assert.deepEqual(compareFits(fit(20, .5), misshapen), { better: 'first', basis: 'shape' })
  assert.deepEqual(compareFits(misshapen, { status: 'ok' }), { better: 'second', basis: 'shape' })
})

test('the sentences give both numbers, the shown build second in the editor', () => {
  assert.equal(buildOutcomeText(fit(24, .7), fit(26, .8), 'made'),
    'It matches the same 4 photos better than the one before (80.0%, against 70.0%).')
  assert.equal(buildOutcomeText(fit(26, .8), fit(24, .7), 'previous'),
    'Kept the photo-real 3D you had: the new one matches the same 4 photos less well (70.0%, against 80.0%).')
  assert.equal(buildOutcomeText(fit(24, .7), fit(25, .702), 'made'),
    'It matches the same 4 photos better than the one before (25.0 dB, against 24.0 dB).')
  assert.match(buildOutcomeText({ status: 'ok' }, fit(25, .7), 'made'), /could not be compared/)
  assert.match(buildOutcomeText(fit(25, .7), { status: 'ok' }, 'made'), /could not be compared/)
  // Nothing is said to be kept that is not, and nothing to have failed that was not checked.
  assert.equal(buildOutcomeText(null, fit(25, .7), 'made', { otherKept: false }), 'It could not be compared with the one before.')
  assert.equal(buildOutcomeText(null, fit(25, .7, undefined, { quality: { degenerate: true } }), 'previous'),
    'Kept the photo-real 3D you had: the new one failed its size and shape check.')
  assert.equal(buildOutcomeText(fit(25, .7), { status: 'ok' }, 'previous', { unfinished: true }),
    'Kept the photo-real 3D you had: the new one did not finish its photo check.')
  assert.equal(otherBuildText(fit(26, .8), fit(24, .7)),
    'Another version is kept. It matches the same 4 photos less well (70.0%, this one 80.0%).')
  assert.match(otherBuildText(fit(26, .8), { status: 'ok' }), /could not be compared/)
})
