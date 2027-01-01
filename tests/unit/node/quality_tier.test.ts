/**
 * The quality tier under a scan (src/viewer/quality-tier.ts): a splat that finished and failed its quality check is
 * not Photoreal, and the line under the tier says so.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/quality_tier.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { computeQualityTier, qualityBlurb, splatState } from '../../../src/viewer/quality-tier.ts'

test('a manifest is ok, failed its check, or nothing to look at', () => {
  assert.equal(splatState({ status: 'ok' }), 'unchecked', 'a run from before quality checks')
  assert.equal(splatState({ status: 'ok', quality: { degenerate: false, status: 'ready' } }), 'unchecked')
  assert.equal(splatState({ status: 'ok', quality: { degenerate: true } }), 'poor')
  assert.equal(splatState({ status: 'ok', quality: { status: 'needs-rescan' } }), 'poor')
  for (const manifest of [null, undefined, {}, { status: 'error' }, { status: 'skipped', quality: { degenerate: true } }]) {
    assert.equal(splatState(manifest), 'none', JSON.stringify(manifest))
  }
})

test('a splat that failed its check does not reach Photoreal, and the next step says why', () => {
  for (const reconstructedOk of [true, false]) {
    const state = computeQualityTier({ reconstructedOk, splatOk: false, splatPoor: true })
    assert.equal(state.tier, reconstructedOk ? 'reconstructed' : 'preview')
    assert.equal(state.nextStep, 'The trained splat failed its quality check. See Splat tools.')
  }
  assert.deepEqual(computeQualityTier({ reconstructedOk: true, splatOk: true }), { tier: 'photoreal', nextStep: null })
})

// viewer.ts draws the tier under a scan. Node cannot load it, so its function is taken from the source.
test('the editor hands a splat that failed its check on as poor: not Photoreal, and not as if none was trained', async () => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  const from = viewer.indexOf('\nasync function refreshQualityPanel(')
  assert.notEqual(from, -1, 'viewer.ts declares refreshQualityPanel')
  const source = stripTypeScriptTypes(viewer.slice(from + 1, viewer.indexOf('\n}\n', from) + 3))

  const next = { textContent: '', hidden: true }
  const elements: Record<string, object> = { 'quality-stepper': {}, 'quality-next': next }
  const tiers: string[] = []
  const refreshQualityPanel = new Function(
    'document', 'world', 'selectedScanId', 'renderQualityProcessing', 'isReconstructedOk', 'readSplatState',
    'computeQualityTier', 'renderQualityStepper', 'qualityBlurb', 'refusedSplatScans', 'renderReconstructionVerdict',
    `${source}return refreshQualityPanel`,
  )(
    { getElementById: (id: string) => elements[id] ?? null },
    { scans: [{ scanId: 's1' }] },
    's1',
    () => {},
    async () => true,
    async () => splatState({ status: 'ok', quality: { status: 'needs-rescan' } }),
    computeQualityTier,
    (tier: string) => { tiers.push(tier) },
    qualityBlurb,
    new Set<string>(),
    async () => {},
  ) as (scanId: string) => Promise<void>

  await refreshQualityPanel('s1')
  assert.deepEqual(tiers, ['reconstructed'])
  assert.deepEqual(next, { textContent: 'The trained splat failed its quality check. See Splat tools.', hidden: false })
})

test('independent raw image checks distinguish soft results from missing or inconsistent evidence', () => {
  const base = { status: 'ok', frameCount: 80, quality: { status: 'ready', degenerate: false } }
  const detail = { frameIndex: 16, row: 3, col: 0, meanErrorPct: 16, patchErrorPct: 25 }
  const holdout = { every: 8, trainingFrames: 70, heldOutFrames: 10, psnr: 22, ssim: 0.80, colourCorrected: false, computedBy: 'server', detail }
  const state = (change: object) => splatState({ ...base, holdout: { ...holdout, ...change } })
  assert.equal(state({}), 'ok')
  assert.equal(state({ heldOutFiles: Array.from({ length: 10 }, (_, i) => String(i)) }), 'ok')
  for (const change of [{ ssim: 0.79 }, { psnr: 19 }, { detail: { ...detail, patchErrorPct: 26 } }]) {
    assert.equal(state(change), 'soft')
  }
  for (const change of [{ colourCorrected: true }, { heldOutFrames: 9, trainingFrames: 63 }, { trainingFrames: 71 },
    { missing: ['psnr'] }, { every: 1 }, { trainingFrames: 5 }, { ssim: null }, { psnr: Infinity }, { ssim: 1.1 },
    { heldOutFiles: Array(10).fill('same.jpg') }, { detail: null }, { detail: { ...detail, row: 4 } },
    { detail: { ...detail, frameIndex: 15 } }, { detail: { ...detail, meanErrorPct: NaN } }]) {
    assert.equal(state(change), 'unchecked', JSON.stringify(change))
  }
  assert.equal(splatState({ ...base, holdout, holdoutError: 'missing' }), 'unchecked')
  for (const photoState of ['unchecked', 'soft'] as const) {
    const review = computeQualityTier({ reconstructedOk: true, splatOk: false, photoState })
    assert.equal(review.tier, 'reconstructed')
    assert.match(review.nextStep ?? '', /unverified|another pass/)
  }
})

import { RoomDecodeQueue, roomEvictions } from '../../../src/viewer/splat-budget.ts'

test('visible rooms displace farther detail without exceeding bytes or splats', () => {
  const size = (bytes: number | null, splats: number | null) => ({ bytes, splats, bytesEstimated: false })
  const limit = { maxBytes: 100, maxSplats: 150 }
  const live = new Map([['old', size(32, 60)], ['kitchen', size(50, 80)]])
  const order = ['kitchen', 'hall', 'old']
  assert.deepEqual(roomEvictions(order, live, 'hall', size(40, 30), limit), ['old'])
  assert.deepEqual(roomEvictions(order, live, 'hall', size(4, 69), limit), ['old'])
  assert.equal(roomEvictions(order, live, 'hall', size(null, 20), limit), null)
  assert.equal(roomEvictions(order, live, 'hall', size(4, 71), limit), null)
  assert.equal(roomEvictions(order, live, 'other-floor', size(4, 2), limit), null)
  assert.deepEqual(roomEvictions(['hall', ...order.slice(2)], live, 'hall', size(null, null), limit), ['kitchen', 'old'])
  assert.deepEqual(roomEvictions(order, live, 'hall', size(18, 10), limit), [])
})

test('concurrent detail loads wait for the preceding cache mutation', async () => {
  const queue = new RoomDecodeQueue()
  const unlock = await queue.acquire()
  let busy = true
  const waiting = queue.acquire().then(release => { busy = false; release() })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(busy, true)
  unlock()
  await waiting
  assert.equal(busy, false)
})
