/**
 * The warning for a trained splat that has not been measured against the real room (`#splat-alignment-warning`). It sits
 * outside the Splat tools panel so that closing the panel cannot hide it (viewer.html, src/viewer/viewer.ts).
 *
 * viewer.ts runs its DOM code when it is imported, so node cannot load it. As in wp-v4-save-copy.test.ts these checks
 * take the functions from the source and run them: the panel's refresh for a chosen scan and the "Show trained splat"
 * setter, over a stand-in `document`. The splat's wording comes from the real src/viewer/splat-layer.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-splat-alignment-note.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  describeSplatRefusal,
  formatAlignmentStatus,
  formatFinishStats,
  formatPhotoCheck,
  formatSplatReadyStatus,
  formatSplatRefusal,
  isSplatRefused,
  SplatLoadError,
  type ScanSplatLayer,
  type SplatAlignment,
} from '../../../src/viewer/splat-layer.ts'
import { photoAdvice, splatState } from '../../../src/viewer/quality-tier.ts'
import { drawPhotoCheck } from '../../../src/viewer/splat-object-review.ts'
import { splatLoadFailureText } from '../../../src/viewer/world-rules.ts'

const source = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
const page = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')

const WARNING = 'Not measured against the real room yet, so it may appear much larger or smaller than life size.'

const UNMEASURED: SplatAlignment = { state: 'unaligned', reason: 'the align job has not run' }
const MEASURED: SplatAlignment = {
  state: 'aligned',
  scale: 1,
  residualM: 0.02,
  projectTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  determined: { scale: true, up: true, heading: true, origin: true },
}
/** Trained on the poses the phone recorded, so it is already where the scan is. */
const FROM_THE_PHONE: SplatAlignment = { state: 'capture' }

/** A top-level function of viewer.ts, from its `function` line to the closing brace at column 0. */
function topLevelFunction(name: string): string {
  const from = source.search(new RegExp('\\n(?:async )?function ' + name + '\\('))
  assert.notEqual(from, -1, 'viewer.ts declares ' + name)
  const to = source.indexOf('\n}\n', from)
  assert.notEqual(to, -1, 'viewer.ts ends ' + name)
  return source.slice(from + 1, to + 3)
}

/** The one line of viewer.ts that starts, at column 0, with `start`. */
function topLevelLine(start: string): string {
  const lines = source.split('\n').filter(line => line.startsWith(start))
  assert.equal(lines.length, 1, 'viewer.ts has one line that starts with: ' + start)
  return lines[0]!
}

/** A trained splat that loaded, with this verdict on where it is and how big. */
function trainedSplat(alignment: SplatAlignment): ScanSplatLayer {
  return {
    scanId: 'a',
    manifest: { status: 'ok' },
    gaussianCount: 1000,
    loaded: { mesh: { visible: false, parent: null } },
    alignment,
  } as unknown as ScanSplatLayer
}

/**
 * The editor's splat code with its own state, over stand-in elements, in a Place with scans `a` and `b`. `held` is what
 * the editor already has for them. A scan with no entry is asked of the server, which answers with `ask`.
 */
function editor(held: Record<string, ScanSplatLayer>, ask: () => Promise<ScanSplatLayer | null> = async () => null) {
  const elements = new Map<string, { textContent: string; title: string; hidden: boolean; checked: boolean }>()
  const element = (id: string) => {
    let found = elements.get(id)
    if (!found) elements.set(id, found = { textContent: '', title: '', hidden: true, checked: false })
    return found
  }
  /** Scans whose Scan layers row draws a splat (./scan-layers-panel.ts drawnSplat). */
  const covered = new Set<string>()
  const disposed: ScanSplatLayer[] = []
  const scope = {
    splatState, photoAdvice,
    scanLayers: { drawnSplat: (scanId: string) => (covered.has(scanId) ? {} : null) },
    selectedScanId: 'a',
    describeSplatRefusal,
    formatAlignmentStatus,
    formatFinishStats,
    formatPhotoCheck,
    drawPhotoCheck,
    readOtherBuild: async () => null,
    formatSplatReadyStatus,
    formatSplatRefusal,
    isSplatRefused,
    SplatLoadError,
    document: { getElementById: element },
    world: { scans: [{ scanId: 'a' }, { scanId: 'b' }] },
    worldGen: 0,
    scanSplatLayers: new Map(Object.entries(held)),
    splatRevisions: new Map<string, number>(),
    fetchScanSplatLayer: ask,
    disposeScanSplatLayer: (layer: ScanSplatLayer) => disposed.push(layer),
    noteSplatRefusal: () => {},
    splatPlace: () => ({}),
    withAccessToken: (url: string) => url,
    scanFileUrl: (path: string) => path,
    fetchScanFile: async () => new Response(null, { status: 404 }),
    splatLoadFailureText,
    scene: null,
    renderer: null,
    attachSparkRenderer: () => {},
    ensureScanRootInWorld: () => null,
    ensureSplat4DLayer: async () => null,
    attachMacSplat: () => {},
    macSplatPanel: null,
    setSplatDownloadLink: () => {},
    refreshSplatDetectPanel: () => {},
    // What leaving a Place also touches.
    scanPanelIdleText: [],
    setText: (id: string, text: string) => { element(id).textContent = text },
    floorPlanPanelScanId: null,
    floorPlanFiles: new Map(),
    showFloorPlanFiles: () => {},
    showLasDownloads: () => {},
  }
  const code = stripTypeScriptTypes([
    topLevelLine('let scanSplatVisible'),
    topLevelLine('let splatReadyLayer'),
    topLevelLine('let splatAlignmentNote'),
    topLevelFunction('renderSplatAlignmentNote'),
    topLevelFunction('renderSplatReadyStatus'),
    topLevelFunction('trainedSplatShown'),
    topLevelFunction('syncTrainedSplats'),
    topLevelFunction('showSplatToggleFor'),
    topLevelFunction('setScanSplatVisible'),
    topLevelFunction('standSplat'),
    topLevelFunction('loadTrainedSplat'),
    topLevelFunction('refreshSplatLayerPanel'),
    topLevelFunction('resetScanOverlayPanels'),
  ].join('\n')) + '\nreturn { choose(id) { selectedScanId = id; return refreshSplatLayerPanel(id) }, showSplat: setScanSplatVisible, leavePlace: resetScanOverlayPanels, sync: syncTrainedSplats }'
  const run = new Function(...Object.keys(scope), code)(...Object.values(scope)) as {
    choose: (scanId: string) => Promise<void>
    showSplat: (visible: boolean) => void
    leavePlace: () => void
    sync: () => void
  }
  return {
    ...run,
    covered,
    disposed,
    revisions: scope.splatRevisions,
    toggle: () => element('splat-layer-toggle').checked,
    status: () => element('splat-layer-status').textContent,
    /** What the warning reads, or null while it is hidden. */
    warning(): string | null {
      const note = element('splat-alignment-warning')
      return note.hidden ? null : note.textContent
    },
  }
}

test('an unmeasured splat carries the warning, only while "Show trained splat" is on', async () => {
  const ui = editor({ a: trainedSplat(UNMEASURED) })
  await ui.choose('a')
  assert.equal(ui.warning(), WARNING)
  ui.showSplat(false)
  assert.equal(ui.warning(), null, 'the splat is off screen')
  await ui.choose('a')
  assert.equal(ui.warning(), null, 'a refresh with the switch off does not bring it back')
  ui.showSplat(true)
  assert.equal(ui.warning(), WARNING)
})

test('a measured splat, and one trained on the phone\'s own poses, carry no warning', async () => {
  for (const alignment of [MEASURED, FROM_THE_PHONE]) {
    const ui = editor({ a: trainedSplat(alignment) })
    await ui.choose('a')
    assert.equal(ui.warning(), null, alignment.state)
  }
})

test('the warning leaves as soon as another scan is chosen, and the switch does not bring it back', async () => {
  let answer: (layer: ScanSplatLayer | null) => void = () => assert.fail('the server was not asked about scan b')
  const ui = editor({ a: trainedSplat(UNMEASURED) }, () => new Promise(resolve => { answer = resolve }))
  await ui.choose('a')
  assert.equal(ui.warning(), WARNING)
  const chosen = ui.choose('b')
  assert.equal(ui.warning(), null, 'gone before the answer about b arrives')
  answer(null)
  await chosen
  ui.showSplat(false)
  ui.showSplat(true)
  assert.equal(ui.warning(), null, 'b has no splat')
})

test('leaving the Place takes the warning with it', async () => {
  // A Place with no scans chooses nothing, so only leaving the old one can take its warning down.
  const ui = editor({ a: trainedSplat(UNMEASURED) })
  await ui.choose('a')
  assert.equal(ui.warning(), WARNING)
  ui.leavePlace()
  assert.equal(ui.warning(), null)
  ui.showSplat(false)
  ui.showSplat(true)
  assert.equal(ui.warning(), null, 'nothing is chosen in the new Place')
})

test('a delayed splat from the previous scan cannot overwrite the current scan’s photo check or warning', async () => {
  let answer!: (layer: ScanSplatLayer) => void
  const ui = editor({ b: trainedSplat(FROM_THE_PHONE) }, () => new Promise(resolve => { answer = resolve }))
  const delayed = ui.choose('a')
  await ui.choose('b')
  answer(trainedSplat(UNMEASURED))
  await delayed
  assert.equal(ui.warning(), null)
})

test('a late load from before a retrain cannot win the cache or restore its alignment warning', async () => {
  const old = trainedSplat(UNMEASURED)
  const fresh = trainedSplat(FROM_THE_PHONE)
  const pending: Array<(layer: ScanSplatLayer) => void> = []
  const ui = editor({}, () => new Promise(resolve => pending.push(resolve)))
  const previous = ui.choose('a')
  ui.revisions.set('a', 1)
  const replacement = ui.choose('a')
  pending[0]!(old)
  await previous
  assert.deepEqual(ui.disposed, [old])
  assert.equal(ui.warning(), null)
  pending[1]!(fresh)
  await replacement
  assert.equal(fresh.loaded!.mesh.visible, true)
  assert.equal(ui.warning(), null)
})

test('no panel that can be closed holds the warning', () => {
  const markup = page.replace(/<!--[\s\S]*?-->/g, '')
  const at = markup.indexOf('id="splat-alignment-warning"')
  assert.notEqual(at, -1, 'viewer.html has the warning')
  const before = markup.slice(0, at)
  const openPanels = (before.match(/<details\b/g) ?? []).length - (before.match(/<\/details>/g) ?? []).length
  assert.equal(openPanels, 0, 'the warning is inside a <details>')
})

test('a Scan layers splat and the trained splat of a scan are not drawn together', async () => {
  const layer = trainedSplat(UNMEASURED)
  const ui = editor({}, async () => layer)
  await ui.choose('a')
  assert.equal(layer.loaded!.mesh.visible, true)
  assert.equal(ui.toggle(), true)

  // The row of scan a draws its splat: the trained one goes, and the panel says so.
  ui.covered.add('a')
  ui.sync()
  assert.equal(layer.loaded!.mesh.visible, false)
  assert.equal(ui.toggle(), false)
  assert.match(ui.status(), /It is hidden/)
  // The row is usually the same splat at the same place, so the warning stays.
  assert.equal(ui.warning(), WARNING)
  // Photo-real chosen in Show does not draw it over the row.
  ui.showSplat(true)
  assert.equal(layer.loaded!.mesh.visible, false)
  assert.equal(ui.toggle(), false)
  await ui.choose('a')
  assert.equal(layer.loaded!.mesh.visible, false, 'nor does a refresh of the panel')

  ui.covered.delete('a')
  ui.sync()
  assert.equal(layer.loaded!.mesh.visible, true)
  assert.equal(ui.toggle(), true)
  assert.doesNotMatch(ui.status(), /It is hidden/)
})
