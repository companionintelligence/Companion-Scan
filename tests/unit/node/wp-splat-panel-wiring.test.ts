/**
 * How the editor (src/viewer/viewer.ts) wires the Splat tools panel to what a trained splat is doing: whether it is on
 * screen, and what the panel says when a splat job ends.
 *
 * viewer.ts runs its DOM code when it is imported, so node cannot load it. As in wp-v3-viewer-guards.test.ts these checks
 * read the source and pin the rules a regression would break, each scoped to the function it belongs to. The wording
 * itself is tested on the pure functions in src/viewer/splat-layer.ts (wp-splat-load-policy.test.ts); the behaviour in a
 * browser is for the mock specs, which are not run here.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-splat-panel-wiring.test.ts
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** One top-level function, from its declaration to the closing brace at column 0. */
function fnBody(name: string): string {
  const start = source.search(new RegExp('(?:async )?function ' + name + '\\('))
  assert.notEqual(start, -1, name + ' is declared in viewer.ts')
  const end = source.indexOf('\n}\n', start)
  assert.notEqual(end, -1, name + ' closes at column 0')
  return source.slice(start, end)
}

test('a trained splat starts shown, and the panel says it is hidden once "Show trained splat" is unticked', () => {
  // Showing a loaded splat by default was chosen over keeping it hidden behind a hint. The default is written in three
  // places that say the same: this switch, the layer set in src/world/layers.ts (so a manifest row says
  // visibleByDefault: true; tests/unit/server/layers.test.ts) and the sentence about "Show trained splat" in
  // docs/product/UI_MANUAL.md and docs/product/PLACE_SCAN_DESIGN.md.
  assert.match(source, /^let scanSplatVisible = true$/m)
  assert.match(
    fnBody('renderSplatReadyStatus'),
    /status\.textContent = formatSplatReadyStatus\(splatReadyLayer, trainedSplatShown\(splatReadyLayer\.scanId\)\)/,
  )
  const panel = fnBody('refreshSplatLayerPanel')
  assert.match(panel, /\} else if \(m\.status === 'ok'\) \{\n[^\n]*\n\s*splatReadyLayer = layer\n\s*renderSplatReadyStatus\(\)/)
  // No second writer of the ready line that leaves the hint out.
  assert.doesNotMatch(source, /textContent = `Trained splat ready/)
})

test('"Show trained splat" in the panel is ticked only over a splat that is drawn, and a layer change does not rewrite it', () => {
  // The switch starts on, so the box cannot be written from the switch alone: a scan with no splat, one over the load
  // budget, and a skipped or failed run would read as a splat that is shown.
  assert.match(fnBody('showSplatToggleFor'), /toggle\.checked = layer\?\.loaded \? trainedSplatShown\(layer\.scanId\) : false/)
  // On screen takes the switch, and no Scan layers splat of the scan in its place.
  assert.match(fnBody('trainedSplatShown'), /return scanSplatVisible && !scanLayers\.drawnSplat\(scanId\)/)
  const panel = fnBody('refreshSplatLayerPanel')
  // Every way a refresh can end says what the box reads: a failed load, a 4D sequence, no splat, one refused, one ready,
  // a skipped run and a failed one.
  assert.equal((panel.match(/showSplatToggleFor\(/g) ?? []).length, 7)
  assert.doesNotMatch(panel, /toggle\.checked/)
  // syncViewMenu runs on every layer change, over scans with no splat: the panel's box is not its to write.
  assert.doesNotMatch(fnBody('syncViewMenu'), /splat-layer-toggle|splatToggle/)
})

test('ticking "Show trained splat", in the panel or in the View menu, redoes the line and the panel checkbox', () => {
  const setter = fnBody('setScanSplatVisible')
  assert.match(setter, /scanSplatVisible = visible/)
  assert.match(setter, /getElementById\('splat-layer-toggle'\)[\s\S]*toggle\.checked = selectedScanId \? trainedSplatShown\(selectedScanId\) : visible/)
  assert.match(setter, /renderSplatReadyStatus\(\)/)
  // The panel's checkbox and the View menu's Splats row both reach the switch through this one function.
  // Ticked by hand, it takes the place of the selected scan's Scan layers splat.
  assert.match(source, /getElementById\('splat-layer-toggle'\)\?\.addEventListener\('change', \(e\) => \{\n\s*const on = [^\n]*\n[^\n]*\n\s*if \(on && selectedScanId\) scanLayers\.hideSplats\(selectedScanId\)\n\s*setScanSplatVisible\(on\)/)
  // A row going on or off moves the trained splat, on every layer change.
  assert.match(fnBody('applyLayerVisibility'), /scanLayers\.applyVisibility\(pointsAllowedByMode\)\n\s*syncTrainedSplats\(\)/)
  assert.match(fnBody('writeViewFlags'), /state\.splat !== scanSplatVisible\) setScanSplatVisible\(state\.splat\)/)
})

test('the line is made again only for the splat the panel is showing: a new selection or another Place forgets it', () => {
  // Reset before the refresh first waits on the server, so a toggle while the next scan loads cannot write the old
  // scan's line.
  const panel = fnBody('refreshSplatLayerPanel')
  const reset = panel.indexOf('splatReadyLayer = null')
  const firstFetch = panel.indexOf('await fetchScanSplatLayer(')
  assert.ok(reset !== -1 && firstFetch !== -1 && reset < firstFetch)
  assert.match(fnBody('resetScanOverlayPanels'), /splatReadyLayer = null/)
  assert.match(fnBody('renderSplatReadyStatus'), /if \(status && splatReadyLayer\)/)
})

test('a splat-train, splat-finish or splat-align job that fails refreshes the panel, as one that completes does', () => {
  const events = fnBody('connectServerEvents')
  const at = events.indexOf("(t === 'splat-train' || t === 'splat-finish' || t === 'splat-align')")
  assert.notEqual(at, -1, 'the world-job handler has a splat-train / splat-finish / splat-align branch')
  const block = events.slice(at, events.indexOf('\n        }\n', at))
  // Both ends: a failed run writes an error manifest, and the panel reads "Splat train error: …" from it.
  assert.match(
    block,
    /^\(t === 'splat-train' \|\| t === 'splat-finish' \|\| t === 'splat-align'\) && \(wj\.status === 'completed' \|\| wj\.status === 'failed'\) && wj\.scanId\) \{/,
  )
  // The detect boxes stand where the splat does, so a run that can move the splat drops them too. Ones found in the
  // LingBot cloud do not move with it.
  assert.match(block, /const movesBoxes = t !== 'splat-finish' && wj\.status === 'completed'/)
  assert.match(block, /if \(movesBoxes && scanDetectLayers\.get\(wj\.scanId\)\?\.manifest\.input !== 'lingbot-point-cloud'\) \{\s*discardDetectLayer\(wj\.scanId\)/)
  // The cached layer belongs to the run before: it is dropped, then the panel asks the server again.
  assert.match(block, /disposeScanSplatLayer\(existing\)[\s\S]*scanSplatLayers\.delete\(wj\.scanId\)[\s\S]*refreshSplatLayerPanel\(wj\.scanId\)/)
  // The panel shows a failed run's reason from the manifest, so there is something to read.
  assert.match(fnBody('refreshSplatLayerPanel'), /`Splat train error: \$\{m\.error \?\? 'unknown'\}`/)
})

test('the panel reads the splat manifests past the browser cache, so a run that has just ended is not answered by the one before', () => {
  // server/main.ts serves the splat manifests with `Cache-Control: private, max-age=300`. A plain fetch then returns the
  // manifest the panel read a minute ago, and the refresh a failed job asks for shows "Trained splat ready" again.
  // Seen in a browser: a train that failed at once, inside five minutes of the page's own read, left the panel unchanged.
  assert.match(
    fnBody('refreshSplatLayerPanel'),
    /fetchScanSplatLayer\(\s*scan,\s*\(url\) => fetch\(withAccessToken\(url\), \{ cache: 'no-cache' \}\),\s*withAccessToken,\s*\{ place: splatPlace\(\) \},?\s*\)/,
  )
  assert.match(
    fnBody('refreshSplatDetectPanel'),
    /fetchScanDetectLayer\(scan, \(url\) => fetch\(withAccessToken\(url\), \{ cache: 'no-cache' \}\), splatPlace\(\)\)/,
  )
})

test('a detect box and its caption stand where the box is under the scan, and leave together', () => {
  // The boxes take the splat's placement under the scan's root, so a caption reads its box's place in the world, not the
  // numbers in the sidecar.
  assert.match(
    fnBody('refreshSplatDetectPanel'),
    /createLabel\(marker\.text, marker\.object\.getWorldPosition\(new THREE\.Vector3\(\)\), \{\s*object: marker\.object,/,
  )
  // A run that moves or replaces the boxes takes the old ones out first, or both would be drawn.
  assert.match(fnBody('discardDetectLayer'), /label\.el\.remove\(\)[\s\S]*layer\.boxesGroup\.removeFromParent\(\)/)
  assert.match(fnBody('connectServerEvents'), /t === 'splat-detect' && wj\.status === 'completed' && wj\.scanId\) \{\s*discardDetectLayer\(wj\.scanId\)/)
  assert.match(source, /^function splatPlace\(\): SplatPlace \{\n  return \{ georeference: world\?\.georeference, spatialFrame: currentProject\?\.spatialFrame \}\n\}$/m)
})

test('the advice for a splat that was refused is given the trainer that made it', () => {
  // The Brush and Spirula size settings do nothing to a SplatKit run, so the panel passes the manifest's `tool` along
  // (formatSplatRefusal picks the setting by it; wp-splat-load-policy.test.ts pins the wording).
  assert.match(fnBody('refreshSplatLayerPanel'), /formatSplatRefusal\(layer\.refused, layer\.finish, m\.tool\)/)
})
