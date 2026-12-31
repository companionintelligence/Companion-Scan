/**
 * Stale-Place guards, cleanup and copy in the viewer (src/viewer/viewer.ts), third pass.
 *
 * viewer.ts runs its DOM code when it is imported, so node cannot load it. These checks read
 * the source and pin the rules a regression would break, each one scoped to the function it
 * belongs to. The behaviour behind them is for the browser specs, which are not run here.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-v3-viewer-guards.test.ts
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recordLines } from '../../../src/viewer/picked-panel-model.ts'

const source = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** One top-level function, from its declaration to the closing brace at column 0. */
function fnBody(name: string): string {
  const start = source.search(new RegExp('(?:async )?function ' + name + '\\('))
  assert.notEqual(start, -1, name + ' is declared in viewer.ts')
  const end = source.indexOf('\n}\n', start)
  assert.notEqual(end, -1, name + ' closes at column 0')
  return source.slice(start, end)
}

test('V3-1: a 4D frame shown for a Place that was left does not attach its root to the Place on screen', () => {
  // createSplat4DLayer shows its first frame before it returns, so the Place check has to sit
  // inside the onFrame closure, ahead of ensureScanRootInWorld.
  assert.match(
    fnBody('ensureSplat4DLayer'),
    /onFrame: \(mesh\) => \{\n\s*if \(!mesh\) return\n[\s\S]*?if \(gen !== worldGen\) return\n[\s\S]*?const root = ensureScanRootInWorld\(scan, 'person'\)/,
  )
})

test('V3-2: the 4D catch in the splat panel returns first when the Place has changed', () => {
  assert.match(
    fnBody('refreshSplatLayerPanel'),
    /\} catch \(e\) \{\n\s*if \(gen !== worldGen\) return\n\s*console\.error\('\[viewer\] 4D layer failed:'/,
  )
})

test('V3-4: a queued GLB load checks for a Place switch before it writes its status line', () => {
  assert.match(
    fnBody('loadScanIntoWorld'),
    /if \(isStale\(\)\) return\n\s*setScanStatus\(scan\.scanId, 'Loading GLB\.\.\.'\)/,
  )
})

test('V3-5: a stale overlay fetch frees what it loaded before it returns', () => {
  assert.match(
    fnBody('loadTrainedSplat'),
    /if \(gen !== worldGen \|\| first \|\| revision !== splatRevisions\.get\(scan\.scanId\)\) \{\n\s*if \(layer\) disposeScanSplatLayer\(layer\)\n\s*return first \?\? null\n\s*\}/,
  )
  assert.match(
    fnBody('loadModelDots'),
    /if \(gen !== worldGen \|\| first\) \{\n\s*disposeOverlayGeometry\(overlay\.pointsGroup\)\n\s*disposeOverlayGeometry\(overlay\.pathGroup\)\n\s*return first \?\? null\n\s*\}/,
  )
  assert.match(
    fnBody('refreshSplatDetectPanel'),
    /if \(gen !== worldGen\) \{\n\s*if \(fetched\) disposeOverlayGeometry\(fetched\.boxesGroup\)\n\s*return\n\s*\}/,
  )
  assert.match(
    fnBody('ensureScanPanopticLayer'),
    /if \(gen !== worldGen\) \{\n\s*if \(layer\) disposeOverlayGeometry\(layer\.markerGroup\)\n\s*return null\n\s*\}/,
  )
  // Geometry only: an overlay's materials are module-level and shared by every overlay of its kind.
  assert.doesNotMatch(fnBody('disposeOverlayGeometry'), /material/)
})

test('V3-6: a Place switch clears the LingBot stats, splat stats and panoptic reasons with the other overlay panels', () => {
  const reset = fnBody('resetScanOverlayPanels')
  for (const id of ['lingbot-map-stats', 'splat-layer-stats', 'panoptic-objects-reasons']) {
    assert.ok(reset.includes("'" + id + "'"), id + ' is cleared on a Place switch')
  }
})

test('V3-7: a failed share-link fetch from a Place that was left does not write over the new Place\'s links', () => {
  assert.match(
    fnBody('loadShareLinks'),
    /\} catch \(error\) \{\n(?:\s*\/\/[^\n]*\n)?\s*if \(gen !== worldGen\) return\n[\s\S]*renderScannerShare\(undefined\)/,
  )
})

test('V3-8: an HTML error page or a proxy\'s own 404 carries no HTTP status, so a pending edit keeps retrying through an outage', () => {
  const body = fnBody('httpError')
  const htmlLine = body.split('\n').find(line => line.includes('if (isHtml || await isProxyRefusal(response))'))
  assert.ok(htmlLine, 'the HTML branch is in httpError')
  assert.match(htmlLine, /return new Error\(/)
  assert.doesNotMatch(htmlLine, /\{ status:/)
  assert.match(body, /Object\.assign\(new Error\(/, 'every other error still carries its status')
})

test('V3-9: Save names a refused edit as refused, and promises a retry only for a transient failure', () => {
  assert.doesNotMatch(source, /Not saved\. Retry/)
  assert.ok(source.includes("'Not saved. The server refused this change.'"))
  assert.ok(source.includes("'Not saved yet. Trying again by itself.'"))
  const start = source.indexOf("getElementById('btn-save-changes')!.addEventListener")
  assert.notEqual(start, -1, 'the Save listener is in viewer.ts')
  const save = source.slice(start, source.indexOf('\n})\n', start))
  // The edits' copy while an edit waits, else the settings' (unsavedCopy).
  assert.match(save, /message: unsavedCopy\(\), kind: 'err'/)
  assert.match(fnBody('unsavedCopy'), /if \(editSaves\.pendingCount > 0\) return notSavedCopy\(\)/)
  assert.match(fnBody('showEditSaveState'), /failed: notSavedCopy\(\)/, 'and the right panel says the same')
  assert.match(fnBody('notSavedCopy'), /return editSaves\.refusedCount > 0 \? refusalCopy\(\) : RETRY_COPY/)
})

test('V3-10: a box the exporter could only place is labelled as an estimate, not as a measured size', () => {
  assert.match(fnBody('thingRecord'), /estimated: node\.userData\['dimensionsEstimated'\] === true,/)
  const record = { size: { w: 2, h: 0.9, d: 0.9 }, scale: 'metric', ai: 'sofa', confidence: 0.93, origin: 'vision' as const }
  assert.equal(recordLines({ ...record, estimated: true })[0], 'Estimated size: 2 × 0.9 × 0.9 m.')
  assert.equal(recordLines({ ...record, estimated: false })[0], 'Size: 2 × 0.9 × 0.9 m.')
})

test('desktop navigation leaves a pending move for the save strip and only Cancel restores it', () => {
  for (const name of ['openThingRow', 'goToRoom', 'openScan', 'openPlacePage']) {
    assert.match(fnBody(name), /endMove\('leave'\)/, name)
  }
  assert.match(fnBody('cancelMove'), /endMove\('back'\)/)
})

test('a lost edit has a message outside the panel that just closed', () => {
  assert.match(fnBody('showEditSaveState'), /state === 'conflict'[\s\S]*say\(\{ message: line.textContent/)
  assert.match(fnBody('showEditSaveState'), /droppedEdits > 0[\s\S]*say\(\{ message: line.textContent/)
})
