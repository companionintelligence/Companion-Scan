/**
 * The scan the editor picks itself as a place opens (the newest, so its job buttons have one to run on) is nobody's pick:
 * Show's Scan layers and Placed objects keep their "Select a scan" lines until someone picks one.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped. They run here with the rest of the editor stood in for (as tests/unit/node/editor_first_view.test.ts does).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string, prefix = 'function'): string {
  const from = VIEWER.indexOf(`\n${prefix} ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const IDLE = 'Select a scan to see the objects placed in it.'

/** selectScan and the Placed objects status over one scan that has no placed objects. */
function editor() {
  const status = { textContent: IDLE }
  const reasons = { textContent: '' }
  const elements: Record<string, unknown> = { 'panoptic-objects-status': status, 'panoptic-objects-reasons': reasons }
  const fake = {
    getElementById: (id: string) => elements[id] ?? null,
    querySelectorAll: () => [],
  }
  const run = new Function('document', 'IDLE', `
    let selectedScanId = null, openingScanId = null, selectedTransformTarget = null, panopticVisible = true
    const worldGen = 1
    const world = { scans: [{ scanId: 'kitchen-1140' }] }
    const loadedScans = new Map([['kitchen-1140', { loaded: true, root: { userData: {} } }]])
    const scanItems = new Map()
    const scanPanelIdleText = new Map([['panoptic-objects-status', IDLE]])
    const editor = { selectObject() {}, clearSelection() {} }
    const scanLayers = { render() {} }
    const noop = () => {}
    const [renderPhotosIfShown, attachTransformTarget, detachTransformTarget, syncThingForms, fitCamera, applyLayerVisibility,
      renderSenseNovaPanel, renderJobTypeHint, renderPlacesPanel, refreshPanel] = Array(10).fill(noop)
    const later = async () => {}
    const [refreshQualityPanel, refreshLingBotMapPanel, refreshFloorPlanPanel, refreshSplatLayerPanel] = Array(4).fill(later)
    const PLACE_COMPOSER_ENABLED = false
    const ensureScanPanopticLayer = async () => null
    const placementVerdictFor = () => ({ block: 'not-attempted', headline: 'Nothing has looked for things in this scan yet.', detail: '' })
    const placementVerdictOf = () => null
    const hasNoModel = () => false
    const inventoryItems = () => []
    const errorMessage = String
    ${viewerFunction('refreshPanopticPanel', 'async function')}
    ${viewerFunction('selectScan')}
    ${viewerFunction('keepSelection')}
    return {
      pick: (id, byOpening) => { selectScan(id, true, byOpening); return refreshPanopticPanel(id) },
      // A Place read again: initWorldScene lets go of the scan and its geometry. The reload picks the scan again before
      // its geometry is back, which keepSelection keeps once it is.
      reread: (byOpening) => {
        const pick = selectedScanId
        const loaded = loadedScans.get(pick)
        selectedScanId = null
        selectedTransformTarget = null
        loadedScans.clear()
        selectScan(pick, false, byOpening(pick, openingScanId))
        loadedScans.set(pick, loaded)
        keepSelection(undefined)
        return refreshPanopticPanel(pick)
      },
      opening: () => openingScanId,
    }`)
  return { status, ...(run(fake, IDLE) as {
    pick(id: string, byOpening?: boolean): Promise<void>
    reread(byOpening: (pick: string, opening: string | null) => boolean): Promise<void>
    opening(): string | null
  }) }
}

test('the scan the place opens on leaves Placed objects saying to pick one', async () => {
  const view = editor()
  await view.pick('kitchen-1140', true)
  assert.equal(view.opening(), 'kitchen-1140')
  assert.equal(view.status.textContent, IDLE)
})

test('once someone picks that scan, Placed objects speaks of it', async () => {
  const view = editor()
  await view.pick('kitchen-1140', true)
  await view.pick('kitchen-1140')
  assert.equal(view.opening(), null)
  assert.match(view.status.textContent, /^Nothing has looked for things in this scan yet\./)
})

test('the opening picks with byOpening, Scan layers leaves that pick out and a thing picked is someone\'s pick', () => {
  assert.match(VIEWER, /else if \(newest\) selectScan\(newest\.scanId, true, true\)/)
  assert.match(VIEWER, /selectedScan: \(\) => \(selectedScanId && selectedScanId !== openingScanId \?/)
  const pickThing = viewerFunction('selectEditableObject')
  assert.match(pickThing, /openingScanId = null/)
})

test('a Place read again leaves the scan it opened on nobody\'s pick', async () => {
  // initWorldScene lets go of the scan picked. The reload picks it again from scanToPickAgain.
  assert.match(VIEWER, /const pick = selectedScanId \?\? scanToPickAgain\n *if \(pick\) selectScan\(pick, false, pick === openingScanId\)\n/)
  const view = editor()
  await view.pick('kitchen-1140', true)
  await view.reread((pick, opening) => pick === opening)
  assert.equal(view.opening(), 'kitchen-1140', 'keepSelection keeps it the opening\'s too')
  assert.equal(view.status.textContent, IDLE)
})

test('a scan someone picked stays theirs when the Place is read again', async () => {
  const view = editor()
  await view.pick('kitchen-1140')
  await view.reread((pick, opening) => pick === opening)
  assert.equal(view.opening(), null)
  assert.match(view.status.textContent, /^Nothing has looked for things in this scan yet\./)
})
