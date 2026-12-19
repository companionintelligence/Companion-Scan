/**
 * Held-out scores for a splat-train run (server/splat/splat_holdout.ts), read from what SplatKit's command printed: the
 * `done` event on stdout, and the line of its log that says how it split the frames. The numbers below were printed by
 * a solve of a synthetic scene (a textured box the SplatKit package renders into its own session), not by a capture of
 * anyone's room.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/splat_holdout.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { dedupeKeyFor } from '../../../server/world/job_request.ts'
import { brushEvaluation, brushHoldout, holdoutNote, holdoutRecord, parseSplitCounts, SPLAT_HOLDOUT_EVERY, splatKitHoldout } from '../../../server/splat/splat_holdout.ts'

// `scan-splat-solve --quality high --holdout 8` on that session: the trainer's own words, cut to the lines that matter.
const LOG = [
  '[timing] === geometry total (intake+BA+MVS) = 3.38s ===',
  '[eval-holdout] every 8: 8 held-out / 52 training views',
  'init seed: MVS 1229010 = 1229010 raw → 1229010 points (after confidence-weighted fusion, voxel=0.003m)',
  '[eval-holdout] held-out views:',
  'eval mean PSNR=27.308 dB, SSIM=0.9151 | color-corrected PSNR=27.279 dB, SSIM=0.9144 | ΔPSNR=-0.029 dB over 8 views',
  '[eval-holdout] training views:',
  'eval mean PSNR=28.936 dB, SSIM=0.9432 | color-corrected PSNR=29.000 dB, SSIM=0.9429 | ΔPSNR=0.064 dB over 52 views',
  '=== done in 196 s: 195849 gaussians ===',
].join('\n')

const DONE = {
  event: 'done',
  frames: 60,
  gaussians: 195849,
  holdout: { heldOut: { psnr: 27.308, ssim: 0.9151 }, training: { psnr: 28.936, ssim: 0.9432 } },
}

test('every 8th frame is held out, the number SplatKit takes as --holdout', () => {
  assert.equal(SPLAT_HOLDOUT_EVERY, 8)
})

test('the split is read from the trainer\'s log line, and from nothing else', () => {
  assert.deepEqual(parseSplitCounts(LOG), { every: 8, heldOut: 8, training: 52 })
  assert.equal(parseSplitCounts('no such line'), null)
  assert.equal(parseSplitCounts('[eval-holdout] every 8: 0 held-out / 60 training views'), null, 'nothing held out is no split')
  assert.equal(parseSplitCounts('[eval-holdout] every 8: eight held-out / 52 training views'), null)
})

test('SplatKit\'s done event and log become the manifest\'s holdout: raw scores, no LPIPS, the training scores beside', () => {
  assert.deepEqual(splatKitHoldout(DONE, LOG), {
    holdout: {
      every: 8,
      heldOutFrames: 8,
      trainingFrames: 52,
      psnr: 27.31,
      ssim: 0.915,
      lpips: null,
      training: { psnr: 28.94, ssim: 0.943 },
      missing: ['lpips'],
      computedBy: 'trainer',
      colourCorrected: false,
      trainerVersion: null,
    },
  })
})

test('a done event that carries no scores becomes a sentence, never a throw', () => {
  for (const done of [
    { event: 'done', frames: 60 },
    { event: 'done', holdout: 'nonsense' },
    { event: 'done', holdout: { training: { psnr: 28.9, ssim: 0.94 } } },
    { event: 'done', holdout: { heldOut: {} } },
    { event: 'done', holdout: { heldOut: { psnr: '27.3', ssim: null } } },
  ]) {
    const reply = splatKitHoldout(done, LOG)
    assert.match('holdoutError' in reply ? reply.holdoutError : '', /finished without held-out scores/, JSON.stringify(done))
    assert.equal('holdout' in reply, false)
  }
})

test('scores with no line saying how many frames were held out are not recorded as if they said', () => {
  const reply = splatKitHoldout(DONE, '=== done in 196 s: 195849 gaussians ===')
  assert.match('holdoutError' in reply ? reply.holdoutError : '', /did not say how many frames it held out/)
})

test('a score that is missing is named in `missing`, and the one that is there is kept', () => {
  const reply = splatKitHoldout({ event: 'done', holdout: { heldOut: { psnr: 27.308 } } }, LOG)
  assert.ok('holdout' in reply)
  assert.equal(reply.holdout.psnr, 27.31)
  assert.equal(reply.holdout.ssim, null)
  assert.deepEqual(reply.holdout.missing, ['ssim', 'lpips'])
  assert.equal(reply.holdout.training, undefined, 'it printed none for the training frames')
})

test('PSNR is rounded to 0.01, SSIM and LPIPS to 0.001, and the files held out are listed only when named', () => {
  const record = holdoutRecord({
    every: 8,
    heldOutFrames: 12,
    trainingFrames: 84,
    psnr: 24.1049,
    ssim: 0.8124,
    lpips: 0.12349,
    computedBy: 'server',
    trainerVersion: '0.3.0',
  })
  assert.deepEqual([record.psnr, record.ssim, record.lpips], [24.1, 0.812, 0.123])
  assert.equal('missing' in record, false)
  assert.equal('heldOutFiles' in record, false)
  assert.equal(record.trainerVersion, '0.3.0')
  assert.deepEqual(holdoutRecord({ every: 8, heldOutFrames: 1, trainingFrames: 7, heldOutFiles: ['kf-00000.jpg'], psnr: 30, ssim: 0.9, lpips: null, computedBy: 'trainer', trainerVersion: null }).heldOutFiles, ['kf-00000.jpg'])
  assert.deepEqual(holdoutRecord({ every: 8, heldOutFrames: 1, trainingFrames: 7, psnr: Number.POSITIVE_INFINITY, ssim: 1, lpips: null, computedBy: 'trainer', trainerVersion: null }).missing, ['psnr', 'lpips'], 'JSON has no infinity')
})

test('the job\'s result says what a request to hold frames out came to, and says nothing when it was not asked', () => {
  const measured = splatKitHoldout(DONE, LOG)
  assert.ok('holdout' in measured)
  assert.equal(holdoutNote(false, { tool: 'splatkit', ...measured }), '')
  assert.equal(holdoutNote(true, { tool: 'splatkit', ...measured }), ' Held out 1 frame in 8 (8 frames): PSNR 27.31 dB, SSIM 0.915.')
  assert.equal(
    holdoutNote(true, { tool: 'splatkit', holdoutError: 'scan-splat-solve finished without held-out scores, so this splat has none' }),
    ' Held-out scores were asked for and not measured: scan-splat-solve finished without held-out scores, so this splat has none.',
  )
  assert.equal(holdoutNote(true, { tool: 'brush' }), ' Held-out scores were asked for and not measured: brush does not hold frames out yet.')
})

test('a training that holds frames out is not the plain training that may be waiting for the scan', () => {
  const plain = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a' })
  const held = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { evalHoldout: true } })
  const refined = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { useRefinedPoses: true } })
  const both = dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { useRefinedPoses: true, evalHoldout: true } })
  assert.equal(new Set([plain, held, refined, both]).size, 4)
  assert.equal(plain, 'target:scan-a', 'the plain key is the one it always was')
  assert.equal(refined, 'target:scan-a:refined', 'and so is the refined one')
  assert.equal(dedupeKeyFor({ type: 'splat-train', scanId: 'scan-a', payload: { evalHoldout: 'true' } }), plain, 'anything but true is not asking')
  assert.equal(dedupeKeyFor({ type: 'splat-detect', scanId: 'scan-a', payload: { evalHoldout: true } }), 'target:scan-a', 'only a training holds frames out')
})

test('SplatKit scores require a consistent split, valid ranges and enough actual source frames', () => {
  const early = '[eval-holdout] every 8 of all frames: 8 held-out / 22 of 52 remaining frames for training'
  assert.deepEqual(parseSplitCounts(early), { every: 8, heldOut: 8, training: 22 })
  for (const invalid of [
    LOG.replace('52 training', '0 training'),
    LOG.replace('8 held-out', '80 held-out'),
    LOG.replace('8 held-out', '99999999999999999999 held-out'),
    early.replace('22 of 52', '60 of 52'),
    LOG + '\n' + LOG,
  ]) assert.equal(parseSplitCounts(invalid), null)
  assert.ok('holdoutError' in splatKitHoldout({...DONE, frames: 59}, LOG))
  assert.ok('holdoutError' in splatKitHoldout({...DONE, frames: 59}, early))
  assert.ok('holdout' in splatKitHoldout({...DONE, frames: 70}, LOG), 'capture count can exceed filtered views')
  assert.ok('holdoutError' in splatKitHoldout(DONE, '[eval-holdout] every 2: 30 held-out / 30 training views'))
  assert.ok('holdoutError' in splatKitHoldout({holdout:{heldOut:{psnr:-1,ssim:1.5}}},LOG))
  const partial = splatKitHoldout({holdout:{heldOut:{psnr:24.1,ssim:-1.1}}},LOG)
  assert.ok('holdout' in partial)
  assert.equal(partial.holdout.ssim,null)
})

// Non-interactive Brush 1.0 on the Bedroom simulator replay. Logs stay on the trainer.
const brushLog = [
  '[2026-12-19T04:11:03Z INFO  brush_cli] Loaded dataset with 14 training, 2 eval views',
  '[2026-12-19T04:11:04Z INFO  brush_cli] Eval iter 120: PSNR 12.159184, ssim 0.6478555',
].join('\n')

test('Brush scores only the final step with the expected view split', () => {
  const evidence = brushEvaluation(brushLog, 120)
  assert.deepEqual(evidence, { training: 14, held: 2, iteration: 120, psnr: 12.159184, ssim: 0.6478555 })
  const out = brushHoldout(evidence, 16, 120)
  assert.equal(out.holdout?.psnr, 12.16)
  assert.equal(out.holdout?.ssim, 0.648)
  assert.deepEqual(out.holdout?.missing, ['lpips'])
  assert.equal(brushEvaluation(brushLog, 200), null)
  assert.equal(brushEvaluation(brushLog + '\n' + brushLog, 120), null)
  assert.equal(brushEvaluation(brushLog + '\nEval iter 120: PSNR 15, ssim 0.9', 120), null)
  assert.equal(brushEvaluation('Eval iter 120: PSNR 999, ssim 0.8', 120), null)
  assert.ok(brushHoldout(evidence, 7, 120).holdoutError)
  assert.ok(brushHoldout(evidence, 15, 120).holdoutError)
})

test('an older worker, inconsistent or untrusted metrics cannot publish scores', () => {
  const valid = { training: 14, held: 2, iteration: 120, psnr: 21, ssim: 0.85 }
  for (const change of [{ psnr: null }, { psnr: -1 }, { psnr: Infinity }, { ssim: NaN }, { ssim: -1.1 },
    { held: 3, training: 13 }, { iteration: 119 }, { held: '2' }]) {
    assert.ok(brushHoldout({ ...valid, ...change }, 16, 120).holdoutError)
  }
  assert.ok(brushHoldout(undefined, 16, 120).holdoutError)
  assert.ok(brushHoldout({ ...valid, training: 15, held: 3 }, 18, 120).holdout)
  assert.equal(JSON.stringify(brushHoldout({ ...valid, log: 'private-path' }, 16, 120)).includes('private-path'), false)
})
