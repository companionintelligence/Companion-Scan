/**
 * Which splat files `fetchScanSplatLayer` asks for, per device class.
 *
 * A failed SOG may try the compressed PLY and, on a desktop, the raw
 * `.splat.ply`; a phone never escalates to the raw file. Anything over the byte
 * or splat budget is not requested, and the layer says why. A refused
 * credential ends the chain.
 *
 * The manifests come from a fake fetcher and the loader is a fake that records
 * the URLs it was handed, so nothing here needs a GPU or a server.
 *
 * Run: npm run test:wave
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  fetchScanSplatLayer,
  fetchScanSplatAlign,
  formatAlignmentStatus,
  formatFinishStats,
  formatPhotoCheck,
  formatSplatReadyStatus,
  formatSplatRefusal,
  isSplatRefused,
  SPLATKIT_STANDARD_GAUSSIAN_CAP,
  SplatLoadError,
  type SplatLoadPolicy,
} from '../../../src/viewer/splat-layer.ts'
import {
  detectSplatDeviceClass,
  estimateRawPlyBytes,
  isSplatAuthError,
  SPLAT_BUDGETS,
  type SplatDeviceClass,
} from '../../../src/viewer/splat-budget.ts'
import type { LoadedSplat } from '../../../src/viewer/splat-viewer.ts'
import { qualityBlurb, QUALITY_TIER_BLURBS } from '../../../src/viewer/quality-tier.ts'
import { parsePlyHeader, plyShDegree } from '../../../server/splat/splat_ply_stats.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

const SCAN = { scanId: 'scan-1', filename: 'home.glb' } as ScanManifest
const MIB = 1024 * 1024
const DEVICES: SplatDeviceClass[] = ['phone', 'desktop']

function trainManifest(over: Record<string, unknown> = {}) {
  return { status: 'ok', gaussianCount: 200_000, params: { shDegree: 2 }, ...over }
}

function finishManifest(sizes: Record<string, number> = {}, over: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    sogPath: 'home.sog',
    compressedPlyPath: 'home.compressed.ply',
    sizes: { inputBytes: 33 * MIB, sogBytes: 4 * MIB, compressedBytes: 8 * MIB, ...sizes },
    ...over,
  }
}

/** `finish` is a manifest body, an HTTP status, or an Error the request rejects with. */
function fetcherFor(train: object, finish: object | number | Error) {
  return async (url: string): Promise<Response> => {
    if (url.endsWith('.splat-train.manifest.json')) return Response.json(train)
    if (url.endsWith('.splat-finish.manifest.json')) {
      if (finish instanceof Error) throw finish
      return typeof finish === 'number' ? new Response('no', { status: finish }) : Response.json(finish)
    }
    return new Response('no', { status: 404 })
  }
}

const sparkError = (url: string, status: string) => new Error(`Failed to fetch "${url}": ${status}`)

/** A loader that records what it was asked for and fails the files named in `failing`. */
function fakeLoader(failing: Record<string, string> = {}) {
  const requested: string[] = []
  const load: NonNullable<SplatLoadPolicy['load']> = async (source) => {
    assert.equal(source.kind, 'url')
    const url = (source as { url: string }).url
    const file = url.slice(url.lastIndexOf('/') + 1)
    requested.push(file)
    const failure = failing[file]
    if (failure !== undefined) throw sparkError(url, failure)
    return { id: file, label: file, mesh: { raycastable: true, numSplats: 7 } } as unknown as LoadedSplat
  }
  return { load, requested }
}

async function fetchLayer(
  deviceClass: SplatDeviceClass,
  train: object,
  finish: object | number | Error,
  failing: Record<string, string> = {},
) {
  const { load, requested } = fakeLoader(failing)
  const run = () => fetchScanSplatLayer(SCAN, fetcherFor(train, finish), (path) => path, { deviceClass, load })
  return { run, requested }
}

const SOG = 'home.sog'
const COMPRESSED = 'home.compressed.ply'
const RAW = 'home.splat.ply'
const BROKEN = '500 Internal Server Error'

test('the photo check names the dataset view and patch, omits missing metrics and ignores malformed detail', () => {
  const holdout = {
    every: 8, heldOutFrames: 2, trainingFrames: 14, psnr: 21.176, ssim: 0.625, lpips: null,
    computedBy: 'server' as const, colourCorrected: false as const, trainerVersion: null,
  }
  const detail = { frameIndex: 8, col: 0, row: 0, patchErrorPct: 12.4, meanErrorPct: 5.12 }
  const base = '2 held-out photos · PSNR 21.2 dB · SSIM 0.625.'
  assert.equal(formatPhotoCheck({}).summary, '')
  assert.deepEqual(formatPhotoCheck({ holdout }), { summary: base })
  assert.deepEqual(formatPhotoCheck({ holdout: { ...holdout, detail } }), {
    summary: base, patch: { cell: 0, title: 'View 9 · top, left', comparison: 'Color difference of 12.4% here, 5.1% across this photo.' },
  })
  assert.equal(formatPhotoCheck({ holdout: { ...holdout, detail: { ...detail, col: 1, row: 2 } } }).patch?.cell, 9)
  for (const change of [{ frameIndex: -1 }, { frameIndex: 16 }, { col: 4 }, { row: 0.5 }, { patchErrorPct: NaN }, { meanErrorPct: -5 }]) {
    assert.deepEqual(formatPhotoCheck({ holdout: { ...holdout, detail: { ...detail, ...change } } }), { summary: base })
  }
  assert.match(formatPhotoCheck({ holdoutError: 'Too few photos.' }).summary, /Photo check unavailable/)
})

test('the renderer bypasses stale compressed files and uses a fresh cache key after a retrain', async () => {
  const train = trainManifest({ createdAt: new Date(1000), timing: { elapsedMs: 300 } })
  for (const device of DEVICES) {
    const stale = await fetchLayer(device, train, finishManifest({}, { createdAt: new Date(900) }))
    assert.equal((await stale.run())?.finish, undefined)
    assert.deepEqual(stale.requested, [RAW + '?splatRun=1000'])
    const fresh = await fetchLayer(device, train, finishManifest({}, { createdAt: new Date(1500) }))
    assert.equal((await fresh.run())?.loadedSource, 'sog')
    assert.deepEqual(fresh.requested, [SOG + '?splatRun=1500'])
  }
})

test('a superseded or unrelated solver fit cannot relocate the current splat or its boxes', async () => {
  const train = { createdAt: new Date(1000).toISOString(), scanId: 'scan-1', poseFrame: 'solver' } as Parameters<typeof fetchScanSplatAlign>[1]
  const fit = { status: 'ok', createdAt: new Date(1200).toISOString(), scanId: 'scan-1' }
  const read = (over: Record<string, unknown>) => fetchScanSplatAlign(SCAN, train, async () => Response.json({ ...fit, ...over }))
  assert.deepEqual(await read({}), fit)
  assert.equal(await read({ createdAt: new Date(980) }), undefined)
  assert.equal(await read({ scanId: 'scan-2' }), undefined)
})

test('desktop: the order is SOG, compressed PLY, raw PLY, as before', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { run, requested } = await fetchLayer('desktop', trainManifest(), finishManifest(), {
    [SOG]: BROKEN,
    [COMPRESSED]: BROKEN,
  })
  const layer = await run()
  assert.deepEqual(requested, [SOG, COMPRESSED, RAW])
  assert.equal(layer?.loadedSource, 'ply')
  assert.equal(layer?.refused, undefined)
})

test('phone: a failed SOG tries the compressed PLY', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { run, requested } = await fetchLayer('phone', trainManifest(), finishManifest(), { [SOG]: BROKEN })
  const layer = await run()
  assert.deepEqual(requested, [SOG, COMPRESSED])
  assert.equal(layer?.loadedSource, 'compressed-ply')
})

test('phone: when both finished files fail, the raw PLY is never requested and the failure is thrown', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { run, requested } = await fetchLayer('phone', trainManifest(), finishManifest(), {
    [SOG]: BROKEN,
    [COMPRESSED]: BROKEN,
  })
  await assert.rejects(run, /home\.compressed\.ply": 500/)
  assert.deepEqual(requested, [SOG, COMPRESSED])
})

test('phone: a failed SOG with no compressed PLY does not fall through to the raw file', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const finish = finishManifest({}, { compressedPlyPath: undefined })
  const { run, requested } = await fetchLayer('phone', trainManifest(), finish, { [SOG]: BROKEN })
  await assert.rejects(run)
  assert.deepEqual(requested, [SOG])
})

test('raw-only scan: a phone loads a raw PLY that is within budget', async () => {
  // No finish run (404), and a finish run that did not produce anything.
  for (const finish of [404, { status: 'skipped' }, { status: 'error' }]) {
    const { run, requested } = await fetchLayer('phone', trainManifest(), finish)
    const layer = await run()
    assert.deepEqual(requested, [RAW])
    assert.equal(layer?.loadedSource, 'ply')
  }
})

test('raw-only scan: an over-budget raw PLY is refused with its estimated size', async () => {
  const train = trainManifest({ gaussianCount: 1_000_000 })
  const { run, requested } = await fetchLayer('phone', train, 404)
  const layer = await run()
  assert.deepEqual(requested, [])
  assert.equal(layer?.loaded, undefined)
  assert.equal(layer?.manifest.status, 'ok')
  assert.equal(layer?.gaussianCount, 1_000_000)
  assert.deepEqual(layer?.refused, [{
    source: 'ply',
    reason: 'over-byte-budget',
    deviceClass: 'phone',
    bytes: 164_000_000,
    bytesEstimated: true,
    splats: 1_000_000,
    maxBytes: SPLAT_BUDGETS.phone.maxBytes,
    maxSplats: SPLAT_BUDGETS.phone.maxSplats,
  }])

  // The same scan is within a desktop's budget.
  const desktop = await fetchLayer('desktop', train, 404)
  await desktop.run()
  assert.deepEqual(desktop.requested, [RAW])
})

test('raw-only scan: a phone refuses a raw PLY of unknown size; a desktop loads it', async () => {
  const train = trainManifest({ gaussianCount: undefined })
  const phone = await fetchLayer('phone', train, 404)
  const layer = await phone.run()
  assert.deepEqual(phone.requested, [])
  assert.equal(layer?.refused?.[0]?.reason, 'size-unknown')
  assert.equal(layer?.gaussianCount, 0)

  const desktop = await fetchLayer('desktop', train, 404)
  await desktop.run()
  assert.deepEqual(desktop.requested, [RAW])
})

test('over the splat budget, no artifact is requested on either device class', async () => {
  for (const deviceClass of DEVICES) {
    const count = SPLAT_BUDGETS[deviceClass].maxSplats + 1
    const { run, requested } = await fetchLayer(deviceClass, trainManifest({ gaussianCount: count }), finishManifest())
    const layer = await run()
    assert.deepEqual(requested, [])
    const sources = deviceClass === 'phone' ? ['sog', 'compressed-ply'] : ['sog', 'compressed-ply', 'ply']
    assert.deepEqual(layer?.refused?.map((r) => r.source), sources)
    assert.deepEqual([...new Set(layer?.refused?.map((r) => r.reason))], ['over-splat-budget'])
  }
})

test('the finish manifest supplies the gaussian count when the train manifest has none', async () => {
  const finish = finishManifest({}, { gaussianCount: SPLAT_BUDGETS.phone.maxSplats + 1 })
  const { run, requested } = await fetchLayer('phone', trainManifest({ gaussianCount: undefined }), finish)
  const layer = await run()
  assert.deepEqual(requested, [])
  assert.equal(layer?.gaussianCount, SPLAT_BUDGETS.phone.maxSplats + 1)
})

test('finished files the clean-up thinned are sized and counted by what they kept', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const trained = SPLAT_BUDGETS.phone.maxSplats + 1000
  const kept = SPLAT_BUDGETS.phone.maxSplats - 1000
  const train = trainManifest({ gaussianCount: trained })
  const finish = finishManifest({}, { gaussianCount: trained, clean: { status: 'ok', inputCount: trained, outputCount: kept } })

  const cleaned = await fetchLayer('phone', train, finish)
  const layer = await cleaned.run()
  assert.deepEqual(cleaned.requested, [SOG])
  assert.equal(layer?.gaussianCount, kept)
  assert.match(formatFinishStats(layer?.finish), /, 2,000 faint blobs removed$/)

  // The raw PLY holds them all, so a scan with nothing else is still sized by the trained count.
  const failed = finishManifest({}, { gaussianCount: trained, clean: { status: 'error', inputCount: trained } })
  const whole = await fetchLayer('phone', train, failed)
  assert.equal((await whole.run())?.loaded, undefined)
  assert.deepEqual(whole.requested, [])
})

test('an artifact over the byte budget is skipped and recorded; one within it still loads', async () => {
  const finish = finishManifest({ sogBytes: SPLAT_BUDGETS.phone.maxBytes + 1 })
  const { run, requested } = await fetchLayer('phone', trainManifest(), finish)
  const layer = await run()
  assert.deepEqual(requested, [COMPRESSED])
  assert.equal(layer?.loadedSource, 'compressed-ply')
  assert.deepEqual(layer?.refused?.map((r) => [r.source, r.reason, r.bytesEstimated]), [
    ['sog', 'over-byte-budget', false],
  ])
})

test('phone: both finished files over budget means nothing is requested, the raw PLY included', async () => {
  const finish = finishManifest({ sogBytes: 200 * MIB, compressedBytes: 400 * MIB, inputBytes: 1 * MIB })
  const { run, requested } = await fetchLayer('phone', trainManifest(), finish)
  const layer = await run()
  assert.deepEqual(requested, [])
  assert.deepEqual(layer?.refused?.map((r) => r.source), ['sog', 'compressed-ply'])
})

test('desktop: the raw PLY is budgeted by the size splat-finish measured', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const finish = finishManifest({ inputBytes: SPLAT_BUDGETS.desktop.maxBytes + 1 })
  const { run, requested } = await fetchLayer('desktop', trainManifest(), finish, {
    [SOG]: BROKEN,
    [COMPRESSED]: BROKEN,
  })
  // Something was requested and failed, so this is a failure to retry, not a settled refusal.
  // The refusal of the raw PLY goes with the error.
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof SplatLoadError)
    assert.deepEqual(error.refused.map((r) => [r.source, r.reason]), [['ply', 'over-byte-budget']])
    return true
  })
  assert.deepEqual(requested, [SOG, COMPRESSED])
})

test('phone: a failed SOG with an over-budget compressed PLY throws the load error and keeps the refusal', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const finish = finishManifest({ compressedBytes: SPLAT_BUDGETS.phone.maxBytes + 1 })
  for (const status of [BROKEN, '401 Unauthorized']) {
    const { run, requested } = await fetchLayer('phone', trainManifest(), finish, { [SOG]: status })
    await assert.rejects(run, (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.ok(error.message.includes(`home.sog": ${status}`), error.message)
      // A refused credential ends the chain before the compressed PLY is looked at.
      if (status !== BROKEN) return !(error instanceof SplatLoadError)
      assert.ok(error instanceof SplatLoadError)
      assert.ok(error.cause instanceof Error)
      assert.equal(error.cause.message, error.message)
      assert.deepEqual(error.refused.map((r) => [r.source, r.reason]), [['compressed-ply', 'over-byte-budget']])
      return true
    })
    assert.deepEqual(requested, [SOG])
  }
})

test('a load failure with nothing refused is thrown as it came', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { run } = await fetchLayer('phone', trainManifest(), finishManifest(), { [SOG]: BROKEN, [COMPRESSED]: BROKEN })
  await assert.rejects(run, (error: unknown) => !(error instanceof SplatLoadError))
})

test('a file exactly at the byte budget is allowed', async () => {
  const finish = finishManifest({ sogBytes: SPLAT_BUDGETS.phone.maxBytes })
  const { run, requested } = await fetchLayer('phone', trainManifest(), finish)
  await run()
  assert.deepEqual(requested, [SOG])
})

test('401 and 403 on an artifact end the chain on both device classes', async (t) => {
  t.mock.method(console, 'warn', () => {})
  for (const deviceClass of DEVICES) {
    for (const status of ['401 Unauthorized', '403 Forbidden', '401 ']) {
      const { run, requested } = await fetchLayer(deviceClass, trainManifest(), finishManifest(), { [SOG]: status })
      await assert.rejects(run, /Failed to fetch/)
      assert.deepEqual(requested, [SOG], `${deviceClass} ${status}`)
    }
  }
})

test('a refused finish manifest requests no splat file', async () => {
  for (const deviceClass of DEVICES) {
    for (const status of [401, 403]) {
      const { run, requested } = await fetchLayer(deviceClass, trainManifest(), status)
      await assert.rejects(run, new RegExp(`HTTP ${status}`))
      assert.deepEqual(requested, [])
    }
  }
})

test('an unreadable finish manifest: a phone requests nothing, a desktop still tries the raw PLY', async () => {
  for (const finish of [500, new Error('network down')]) {
    const phone = await fetchLayer('phone', trainManifest(), finish)
    await assert.rejects(phone.run, /could not read the splat-finish manifest/)
    assert.deepEqual(phone.requested, [])

    const desktop = await fetchLayer('desktop', trainManifest(), finish)
    await desktop.run()
    assert.deepEqual(desktop.requested, [RAW])
  }
})

test('only a 401 or 403 status counts as a refused credential', () => {
  assert.equal(isSplatAuthError(sparkError('/scans/a.sog', '401 Unauthorized')), true)
  assert.equal(isSplatAuthError(sparkError('/scans/a.sog', '403 ')), true)
  assert.equal(isSplatAuthError(sparkError('/scans/401.sog?token=403', '404 Not Found')), false)
  assert.equal(isSplatAuthError(new Error('Invalid PC SOGS zip file')), false)
  assert.equal(isSplatAuthError(undefined), false)
})

test('the shipped Spark still words a refused fetch the way isSplatAuthError reads it', () => {
  // A load by URL fetches inside Spark's worker, whose source the bundle carries as a string.
  const bundle = readFileSync(new URL('../../../node_modules/@sparkjsdev/spark/dist/spark.module.js', import.meta.url), 'utf8')
  assert.ok(bundle.includes('Failed to fetch "${url}": ${response.status} ${response.statusText}'))
})

test('the raw PLY estimate follows the SH degree, and assumes 3 when it is not recorded', () => {
  assert.equal(estimateRawPlyBytes(1, 0), 68)
  assert.equal(estimateRawPlyBytes(1, 1), 104)
  assert.equal(estimateRawPlyBytes(1, 2), 164)
  assert.equal(estimateRawPlyBytes(1, 3), 248)
  assert.equal(estimateRawPlyBytes(1, undefined), 248)
})

test('a coarse pointer is a phone; a fine one, or no matchMedia at all, is a desktop', (t) => {
  const scope = globalThis as { matchMedia?: (query: string) => { matches: boolean } }
  const before = scope.matchMedia
  t.after(() => { scope.matchMedia = before })

  scope.matchMedia = (query) => ({ matches: query === '(pointer: coarse)' })
  assert.equal(detectSplatDeviceClass(), 'phone')
  scope.matchMedia = () => ({ matches: false })
  assert.equal(detectSplatDeviceClass(), 'desktop')
  scope.matchMedia = undefined
  assert.equal(detectSplatDeviceClass(), 'desktop')
})

test('with no policy passed, as the editor calls it, the pointer decides', async (t) => {
  const scope = globalThis as { matchMedia?: (query: string) => { matches: boolean } }
  const before = scope.matchMedia
  t.after(() => { scope.matchMedia = before })
  scope.matchMedia = () => ({ matches: true })

  // Over the phone budget, so the default loader (which needs a browser) is never reached.
  const train = trainManifest({ gaussianCount: SPLAT_BUDGETS.phone.maxSplats + 1 })
  const layer = await fetchScanSplatLayer(SCAN, fetcherFor(train, 404))
  assert.equal(layer?.refused?.[0]?.deviceClass, 'phone')
})

// ─── What the editor says about a refusal ────────────────────────────────────

async function refusalFor(deviceClass: SplatDeviceClass, train: object, finish: object | number) {
  const { run, requested } = await fetchLayer(deviceClass, train, finish)
  const layer = await run()
  assert.deepEqual(requested, [])
  assert.ok(layer && isSplatRefused(layer), 'an ok run with every file refused is not a drawn splat')
  assert.equal(layer.manifest.status, 'ok')
  // As the editor calls it: the advice names the trainer that made the splat.
  return formatSplatRefusal(layer.refused, layer.finish, layer.manifest.tool)
}

test('a loaded splat is not read as refused, even when a heavier or lighter file was', async () => {
  const { run } = await fetchLayer('phone', trainManifest(), finishManifest({ sogBytes: 200 * MIB }))
  const layer = await run()
  assert.equal(layer?.loadedSource, 'compressed-ply')
  assert.equal(layer?.refused?.length, 1)
  assert.equal(isSplatRefused(layer!), false)
})

test('a run that was skipped is not read as refused', async () => {
  const { run } = await fetchLayer('phone', { status: 'skipped' }, 404)
  assert.equal(isSplatRefused((await run())!), false)
})

test('over the gaussian budget: the count and the limit, and compressing is not offered as the cure', async () => {
  const splats = SPLAT_BUDGETS.desktop.maxSplats + 1_000_000
  const said = await refusalFor('desktop', trainManifest({ gaussianCount: splats }), finishManifest())
  assert.equal(
    said.status,
    `Trained splat not shown — .sog: ${splats.toLocaleString()} gaussians, over the ` +
      `${SPLAT_BUDGETS.desktop.maxSplats.toLocaleString()} limit on desktops.`,
  )
  assert.match(said.detail, /Also not requested — compressed \.ply: .*; raw \.ply: /)
  assert.match(said.detail, /Compressing keeps the gaussian count/)
  assert.match(said.detail, /BRUSH_MAX_SPLATS/)
  assert.doesNotMatch(said.detail, /Splat finish|desktop browser|ready/)
})

test('over the byte budget after finish: each file with its size against the limit', async () => {
  const said = await refusalFor('phone', trainManifest(), finishManifest({
    sogBytes: 150 * MIB,
    compressedBytes: 300 * MIB,
  }))
  assert.equal(said.status, 'Trained splat not shown — .sog: 150.0 MB, over the 100.0 MB limit on phones and tablets.')
  assert.match(said.detail, /compressed \.ply: 300\.0 MB, over the 100\.0 MB limit/)
  assert.match(said.detail, /already compressed.*run “Train splat” again/)
  assert.match(said.detail, /A desktop browser has a higher limit\./)
})

test('a SplatKit splat that is too big is pointed at SplatKit\'s own setting, not at Brush\'s or Spirula\'s', async () => {
  const cap = `${SPLATKIT_STANDARD_GAUSSIAN_CAP.toLocaleString()} gaussians`
  // Too many gaussians for the device.
  const many = await refusalFor(
    'desktop',
    trainManifest({ tool: 'splatkit', gaussianCount: SPLAT_BUDGETS.desktop.maxSplats + 1 }),
    404,
  )
  assert.match(many.detail, /Compressing keeps the gaussian count\. For a smaller splat, set SPLATKIT_QUALITY=standard on the server/)
  // Too heavy even after it was compressed.
  const heavy = await refusalFor(
    'phone',
    trainManifest({ tool: 'splatkit' }),
    finishManifest({ sogBytes: 150 * MIB, compressedBytes: 300 * MIB }),
  )
  assert.match(heavy.detail, /It is already compressed\. For a smaller splat, set SPLATKIT_QUALITY=standard on the server/)
  for (const said of [many, heavy]) {
    assert.ok(said.detail.includes(`it keeps at most ${cap}`), said.detail)
    assert.match(said.detail, /High keeps more\), then run “Train splat” again\./)
    assert.doesNotMatch(said.detail, /BRUSH_MAX_SPLATS|SPIRULA_CAP_MAX/)
  }
  // A manifest that names no trainer, or Brush or Spirula, keeps the advice it had.
  for (const tool of [undefined, 'brush', 'spirula']) {
    const said = await refusalFor(
      'desktop',
      trainManifest({ ...(tool ? { tool } : {}), gaussianCount: SPLAT_BUDGETS.desktop.maxSplats + 1 }),
      404,
    )
    assert.ok(
      said.detail.includes(
        `set BRUSH_MAX_SPLATS (SPIRULA_CAP_MAX for Spirula) on the server to ${SPLAT_BUDGETS.desktop.maxSplats.toLocaleString()} or fewer`,
      ),
      said.detail,
    )
    assert.doesNotMatch(said.detail, /SPLATKIT_QUALITY/)
  }
})

test('a SplatKit splat that is only too heavy as a raw .ply is told to compress it, as any trainer\'s is', async () => {
  // What the server's default (High) leaves on a Mac with 11 GB or more: 600,000 gaussians, recorded as the degree-3 file it is.
  const said = await refusalFor(
    'phone',
    trainManifest({ tool: 'splatkit', gaussianCount: 600_000, params: { quality: 'high', shDegree: 3 } }),
    404,
  )
  assert.equal(
    said.status,
    'Trained splat not shown — raw .ply: about 141.9 MB, over the 100.0 MB limit on phones and tablets.',
  )
  assert.match(said.detail, /compress it: on the scan’s page/)
  assert.doesNotMatch(said.detail, /SPLATKIT_QUALITY|BRUSH_MAX_SPLATS/)
})

test('the size estimate is exact for a SplatKit file: its header says degree 3, which weighs 248 bytes a gaussian', () => {
  // The columns SplatKit's writer gives a gaussian (PLYWriter.swift): 45 f_rest, zero-filled past the degree it trained at.
  const names = [
    'x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2',
    ...Array.from({ length: 45 }, (_, i) => `f_rest_${i}`),
    'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
  ]
  const header = parsePlyHeader(new TextEncoder().encode(
    `ply\nformat binary_little_endian 1.0\nelement vertex 1\n${names.map((name) => `property float ${name}\n`).join('')}end_header\n`,
  ))!
  const degree = plyShDegree(header)
  assert.equal(degree, 3)
  assert.equal(estimateRawPlyBytes(1, degree!), header.stride)
  assert.equal(header.stride, 248)
  // The degree it trained at is not the one to record: 600,000 gaussians read as degree 2 come to 98.4 MB, under the
  // phone limit, when the file is 148.8 MB and is refused.
  assert.ok(estimateRawPlyBytes(600_000, 2) < SPLAT_BUDGETS.phone.maxBytes)
  assert.ok(estimateRawPlyBytes(600_000, 3) > SPLAT_BUDGETS.phone.maxBytes)
})

test('the SplatKit cap the advice names is the one in the SplatKit source, and a splat that size fits a phone', () => {
  const sources = new URL('../../../mobile/ios/SplatKit/Sources/', import.meta.url)
  const preset = readFileSync(new URL('Capture/CaptureTraining+AppPreset.swift', sources), 'utf8')
  const declared = /static let defaultGaussianCap = ([\d_]+)/.exec(preset)?.[1]
  assert.equal(Number(declared?.replaceAll('_', '')), SPLATKIT_STANDARD_GAUSSIAN_CAP)
  // Standard quality on a Mac with 7 GB or more is that cap (SolveSettings.forDevice).
  const settings = readFileSync(new URL('SplatSolve/Core/SolveSettings.swift', sources), 'utf8')
  assert.match(
    settings,
    /physicalMemory >= 7_000_000_000 \{\s*return SolveSettings\([^)]*gaussianCap: CaptureTraining\.AppPreset\.defaultGaussianCap/,
  )
  // At that cap the raw file, which is degree 3, is under both phone limits, so the setting does cure the refusal.
  assert.ok(SPLATKIT_STANDARD_GAUSSIAN_CAP <= SPLAT_BUDGETS.phone.maxSplats)
  assert.ok(estimateRawPlyBytes(SPLATKIT_STANDARD_GAUSSIAN_CAP, 3) <= SPLAT_BUDGETS.phone.maxBytes)
})

test('a raw-only splat over the byte budget: the size is marked as an estimate, and finish is the way out', async () => {
  const said = await refusalFor('phone', trainManifest({ gaussianCount: 1_000_000 }), 404)
  assert.match(said.status, /raw \.ply: about \d+\.\d MB, over the 100\.0 MB limit on phones and tablets/)
  assert.match(
    said.detail,
    /compress it: on the scan’s page, open “Advanced”, then “Advanced queue”, choose “Splat finish \(compress\)”, then “Queue Job”\./,
  )
})

test('the way to Splat finish is given in the names viewer.html puts on screen', async () => {
  const said = await refusalFor('phone', trainManifest({ gaussianCount: 1_000_000 }), 404)
  const page = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')
  const names = [...said.detail.matchAll(/“([^”]+)”/g)].map((match) => match[1]!)
  assert.deepEqual(names, ['Advanced', 'Advanced queue', 'Splat finish (compress)', 'Queue Job'])
  for (const name of names) assert.ok(page.includes(`>${name}<`), `viewer.html shows no “${name}”`)
  assert.match(said.detail, /on the scan’s page/)
  assert.match(page, /id="scan-advanced"[\s\S]*id="queue-section"/, 'the queue is in the Advanced part of the scan\'s page')
})

test('a raw-only refusal after a splat-finish run that was skipped or failed says why', async () => {
  const train = trainManifest({ gaussianCount: 1_000_000 })
  const skipped = await refusalFor('phone', train, {
    status: 'skipped',
    skippedReason: 'splat-transform CLI not found: /opt/cli.mjs',
    remediation: 'Run npm ci on the server',
  })
  assert.match(
    skipped.detail,
    /run was skipped: splat-transform CLI not found: \/opt\/cli\.mjs\. Run npm ci on the server\. Once that is sorted, on the scan’s page/,
  )

  const failed = await refusalFor('phone', train, { status: 'error', error: 'splat-transform (sog) exited 1' })
  assert.match(failed.detail, /run failed: splat-transform \(sog\) exited 1\. Once that is sorted, on the scan’s page/)

  const silent = await refusalFor('phone', train, { status: 'skipped' })
  assert.match(silent.detail, /run was skipped: no reason given\./)
})

test('Map Quality does not read as if a refused splat were on screen', () => {
  assert.equal(qualityBlurb('photoreal', false), QUALITY_TIER_BLURBS.photoreal)
  assert.equal(qualityBlurb('photoreal', true), 'Trained Gaussian splat — not shown here. See Splat tools.')
  // Below Photoreal there is no trained splat to speak of.
  assert.equal(qualityBlurb('preview', true), QUALITY_TIER_BLURBS.preview)
})

test('a raw-only splat of unrecorded size says the size is not recorded', async () => {
  const said = await refusalFor('phone', { status: 'ok' }, 404)
  assert.match(said.status, /raw \.ply: size not recorded, so it cannot be checked against the 100\.0 MB limit/)
  assert.match(said.detail, /Splat finish/)
})

test('a SplatKit splat is turned back into the phone\'s frame, whatever an older align fit said', async () => {
  const asked: string[] = []
  const fetcher = async (url: string): Promise<Response> => {
    asked.push(url.slice(url.lastIndexOf('/') + 1))
    if (url.endsWith('.splat-train.manifest.json')) return Response.json(trainManifest({ tool: 'splatkit' }))
    return new Response('no', { status: 404 })
  }
  const mesh = { raycastable: true, numSplats: 7, rotation: { z: 0 } }
  const layer = await fetchScanSplatLayer(SCAN, fetcher, (path) => path, {
    deviceClass: 'desktop',
    load: async () => ({ id: RAW, label: RAW, mesh }) as unknown as LoadedSplat,
  })
  assert.equal(mesh.rotation.z, Math.PI)
  assert.deepEqual(layer?.alignment, { state: 'capture' })
  assert.equal(formatAlignmentStatus(layer?.alignment), "Placed by the phone's tracking, at real size.")
  assert.ok(!asked.includes('home.splat-align.manifest.json'), 'no fit is read for it')
})

// ─── What the editor says about a splat that loaded ──────────────────────────

test('a loaded splat is ready, and its line says it is hidden while "Show trained splat" is off', () => {
  const gaussians = (246_838).toLocaleString()
  const layer = { gaussianCount: 246_838, loadedSource: 'ply' as const }
  assert.equal(formatSplatReadyStatus(layer, true), `Trained splat ready — ${gaussians} gaussians.`)
  assert.equal(
    formatSplatReadyStatus(layer, false),
    `Trained splat ready — ${gaussians} gaussians. It is hidden: tick “Show trained splat” to see it.`,
  )
  // The file that loaded stays in the line, hidden or shown.
  for (const shown of [true, false]) {
    assert.match(formatSplatReadyStatus({ gaussianCount: 5, loadedSource: 'sog' }, shown), /gaussians \(web-optimized \.sog\)\./)
    assert.match(formatSplatReadyStatus({ gaussianCount: 5, loadedSource: 'compressed-ply' }, shown), /gaussians \(compressed \.ply\)\./)
  }
})

test('the hint names the checkbox viewer.html puts on screen', () => {
  const hint = formatSplatReadyStatus({ gaussianCount: 1, loadedSource: 'ply' }, false)
  const names = [...hint.matchAll(/“([^”]+)”/g)].map((match) => match[1]!)
  assert.deepEqual(names, ['Show trained splat'])
  const page = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')
  assert.match(page, /id="splat-layer-toggle"[^>]*\/>\s*<span>Show trained splat<\/span>/)
})

test('aggregate budget defers detail before decoding, including a heavier fallback', async (t) => {
  const { load, requested } = fakeLoader({ [SOG]: BROKEN })
  t.mock.method(console, 'warn', () => {})
  const attempts: (number | null)[] = []
  const manifest = finishManifest({ sogBytes: 12500, compressedBytes: 50000 })
  const layer = await fetchScanSplatLayer(SCAN, fetcherFor(trainManifest(), manifest), path => path, {
    deviceClass: 'phone', load,
    admit: async size => { attempts.push(size.bytes); return size.bytes === 12500 },
  })
  assert.equal(layer, null)
  assert.deepEqual(attempts, [12500, 50000])
  assert.deepEqual(requested, [SOG])
})
