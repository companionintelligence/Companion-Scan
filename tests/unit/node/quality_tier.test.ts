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
  assert.equal(splatState({ status: 'ok' }), 'ok', 'a run from before quality checks')
  assert.equal(splatState({ status: 'ok', quality: { degenerate: false, status: 'ready' } }), 'ok')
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
