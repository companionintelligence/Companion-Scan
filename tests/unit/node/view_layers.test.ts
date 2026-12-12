/**
 * Spatial Editor View menu: the state rules behind the six layer toggles.
 *
 * A toggle must never claim geometry a place does not have, a hidden layer must clear
 * every flag it drives, and "show all" must leave empty layers off. These tests pin those
 * rules on the pure module, so the menu's behaviour does not depend on a browser run.
 *
 * Run: npm run test:view-layers
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FLAG_LAYER,
  LAYER_ORDER,
  LAYERS_HIDDEN_BY_DEFAULT,
  VIEW_FLAGS,
  VIEW_LAYERS,
  emptyViewFlagState,
  setAllViewLayers,
  setViewLayer,
  viewLayerCheck,
  viewLayerOn,
  viewLayerStatus,
  type ViewFlagState,
  type ViewLayerFacts,
  type ViewLayerDef,
} from '../../../src/world/layers.ts'
import { mountViewMenu } from '../../../src/viewer/view-menu.ts'

const NO_DATA: ViewLayerFacts = { withContent: {}, pendingTypes: {} }

function layer(key: ViewLayerDef['key']): ViewLayerDef {
  const def = VIEW_LAYERS.find(candidate => candidate.key === key)
  if (!def) throw new Error(`no view layer ${key}`)
  return def
}

function allOn(): ViewFlagState {
  return Object.fromEntries(VIEW_FLAGS.map(flag => [flag, true])) as ViewFlagState
}

test('the menu lists the six product layers, in the product note order', () => {
  assert.deepEqual(VIEW_LAYERS.map(def => def.key), [
    'cameraTrail',
    'scannedImages',
    'detectedObjects',
    'hitPoints',
    'planes',
    'splats',
  ])
})

test('every flag belongs to exactly one layer, and draws a LayerType the manifest knows', () => {
  for (const flag of VIEW_FLAGS) {
    const owners = VIEW_LAYERS.filter(def => def.flags.includes(flag))
    assert.equal(owners.length, 1, `flag ${flag} must belong to exactly one layer`)
    assert.ok(LAYER_ORDER.includes(FLAG_LAYER[flag]), `${FLAG_LAYER[flag]} must be a LayerType in src/world/layers.ts`)
  }
})

test('a layer with no data in the place is disabled, with its reason', () => {
  const status = viewLayerStatus(layer('planes'), NO_DATA)
  assert.equal(status.available, false)
  assert.equal(status.reason, 'No planes: no ground plane was found in this place.')
})

test('while a scan is still loading, an empty layer reads as loading rather than empty', () => {
  const facts: ViewLayerFacts = { withContent: {}, pendingTypes: { cameraPath: true } }
  const status = viewLayerStatus(layer('cameraTrail'), facts)
  assert.equal(status.available, false)
  assert.match(status.reason ?? '', /Loading/)
})

test('a layer with data is available and carries no reason', () => {
  const facts: ViewLayerFacts = { withContent: { points: true }, pendingTypes: {} }
  assert.deepEqual(viewLayerStatus(layer('hitPoints'), facts), { available: true, reason: null })
})

test('turning on a layer sets only its flags that have data', () => {
  const facts: ViewLayerFacts = { withContent: { cameraFrustums: true }, pendingTypes: {} }
  const next = setViewLayer(emptyViewFlagState(), layer('scannedImages'), true, facts)
  assert.equal(next.cameraFrustums, true)
  assert.equal(next.rgbFrames, false, 'no images here, so the images flag must stay off')
  assert.equal(viewLayerOn(layer('scannedImages'), next, facts), true)
})

test('a layer with no data cannot be switched on', () => {
  const before = emptyViewFlagState()
  const after = setViewLayer(before, layer('cameraTrail'), true, NO_DATA)
  assert.deepEqual(after, before)
  assert.equal(viewLayerOn(layer('cameraTrail'), after, NO_DATA), false)
})

test('turning a layer off clears every one of its flags, including ones with no data', () => {
  const facts: ViewLayerFacts = { withContent: { cameraFrustums: true }, pendingTypes: {} }
  const state = { ...emptyViewFlagState(), cameraFrustums: true, rgbFrames: true }
  const next = setViewLayer(state, layer('scannedImages'), false, facts)
  assert.equal(next.cameraFrustums, false)
  assert.equal(next.rgbFrames, false)
})

test('the detected-objects checkbox is the detections layer\'s one switch, the one the HUD\'s Bounds button shares', () => {
  const facts: ViewLayerFacts = { withContent: { detections: true }, pendingTypes: {} }
  const def = layer('detectedObjects')
  assert.deepEqual(def.flags, ['detections'])
  // The detections start hidden (LAYERS_HIDDEN_BY_DEFAULT), so the checkbox starts off.
  assert.equal(viewLayerOn(def, emptyViewFlagState(), facts), false)
  const on = setViewLayer(emptyViewFlagState(), def, true, facts)
  assert.equal(on.detections, true)
  assert.equal(viewLayerOn(def, on, facts), true)
  const off = setViewLayer(on, def, false, facts)
  assert.equal(off.detections, false)
})

test('a splat layer with only a mesh turns on the mesh and leaves the splat switch alone', () => {
  const facts: ViewLayerFacts = { withContent: { mesh: true }, pendingTypes: {} }
  const def = layer('splats')
  const next = setViewLayer(emptyViewFlagState(), def, true, facts)
  assert.equal(next.mesh, true)
  assert.equal(next.splat, false)
  assert.equal(viewLayerOn(def, next, facts), true)
})

test('a splat layer with a mesh and a trained splat reads on when both are shown, which is how a place starts, and mixed once the splat is unticked', () => {
  const facts: ViewLayerFacts = { withContent: { mesh: true, splat: true }, pendingTypes: {} }
  const def = layer('splats')
  // The mesh and the trained splat both start shown: neither is in the set of layers that start hidden.
  assert.equal(LAYERS_HIDDEN_BY_DEFAULT.has('splat'), false)
  assert.equal(LAYERS_HIDDEN_BY_DEFAULT.has('mesh'), false)
  const shown: ViewFlagState = { ...emptyViewFlagState(), mesh: true, splat: true }
  assert.equal(viewLayerCheck(def, shown, facts), 'on')
  // "Show trained splat" unticked in Splat tools leaves the mesh shown: the box must not say "on" while the splat is hidden.
  const start: ViewFlagState = { ...shown, splat: false }
  assert.equal(viewLayerCheck(def, start, facts), 'mixed')
  assert.equal(viewLayerOn(def, start, facts), false, 'the box must not say "on" while the splat is hidden')
  // The other half reads mixed too; only both shown, or both hidden, is a settled state.
  assert.equal(viewLayerCheck(def, { ...emptyViewFlagState(), splat: true }, facts), 'mixed')
  assert.equal(viewLayerCheck(def, emptyViewFlagState(), facts), 'off')
  // A click on the mixed box ticks it, and that turns on the rest. The next click clears both.
  const ticked = setViewLayer(start, def, true, facts)
  assert.equal(ticked.mesh, true)
  assert.equal(ticked.splat, true)
  assert.equal(viewLayerCheck(def, ticked, facts), 'on')
  assert.equal(viewLayerCheck(def, setViewLayer(ticked, def, false, facts), facts), 'off')
})

test('a flag with no data cannot make a layer read mixed: the box reads only what this place can show', () => {
  const def = layer('splats')
  const meshOnly: ViewLayerFacts = { withContent: { mesh: true }, pendingTypes: {} }
  // The splat switch is on but there is no loaded splat: the box reads the mesh alone.
  assert.equal(viewLayerCheck(def, { ...emptyViewFlagState(), mesh: true, splat: true }, meshOnly), 'on')
  assert.equal(viewLayerCheck(def, { ...emptyViewFlagState(), splat: true }, meshOnly), 'off')
  // A splat with no mesh reads the splat alone.
  const splatOnly: ViewLayerFacts = { withContent: { splat: true }, pendingTypes: {} }
  assert.equal(viewLayerCheck(def, emptyViewFlagState(), splatOnly), 'off')
  assert.equal(viewLayerCheck(def, { ...emptyViewFlagState(), splat: true }, splatOnly), 'on')
  // No data at all is never on, whatever the switches say.
  assert.equal(viewLayerCheck(def, allOn(), NO_DATA), 'off')
})

test('the scanned-images layer reads mixed when its frustums are shown and its images are not', () => {
  const def = layer('scannedImages')
  const both: ViewLayerFacts = { withContent: { cameraFrustums: true, rgbFrames: true }, pendingTypes: {} }
  // Frame images start hidden and frustums start shown, so a place with frames starts with a dash here.
  assert.equal(LAYERS_HIDDEN_BY_DEFAULT.has('rgbFrames'), true)
  assert.equal(viewLayerCheck(def, { ...emptyViewFlagState(), cameraFrustums: true }, both), 'mixed')
  assert.equal(viewLayerCheck(def, { ...emptyViewFlagState(), cameraFrustums: true, rgbFrames: true }, both), 'on')
  // With no images to show, the frustums alone settle it.
  const frustumsOnly: ViewLayerFacts = { withContent: { cameraFrustums: true }, pendingTypes: {} }
  assert.equal(viewLayerCheck(def, { ...emptyViewFlagState(), cameraFrustums: true }, frustumsOnly), 'on')
})

/**
 * The inputs src/viewer/view-menu.ts reads and writes, standing in for the DOM: each remembers what the menu set on
 * it, and `click()` does what a click on a checkbox does in a browser: it ticks or clears the box, drops its dash, and
 * fires `change`. It cannot say how the dash looks; that is left to the browser.
 */
class FakeCheckbox {
  disabled = false
  checked = false
  indeterminate = false
  hidden = false
  textContent = ''
  private listeners: Array<(event: { target: FakeCheckbox }) => void> = []
  addEventListener(type: string, listener: (event: { target: FakeCheckbox }) => void): void {
    if (type === 'change') this.listeners.push(listener)
  }
  click(): void {
    this.checked = !this.checked
    this.indeterminate = false
    for (const listener of this.listeners) listener({ target: this })
  }
}

const VIEW_TOGGLE_IDS = {
  cameraTrail: 'view-toggle-path',
  scannedImages: 'view-toggle-frustums',
  detectedObjects: 'view-toggle-detections',
  hitPoints: 'view-toggle-points',
  planes: 'view-toggle-floor',
  splats: 'view-toggle-mesh',
} as const

/** What `withViewMenu` hands its callback: the boxes, the mounted menu, and the viewer's switches to read and to move. */
interface ViewMenuRig {
  boxes: Record<keyof typeof VIEW_TOGGLE_IDS, FakeCheckbox>
  menu: { sync: () => void }
  /** The viewer's switches as the menu last wrote them. */
  read: () => ViewFlagState
  /** The viewer moving its own switches, as the Splat tools panel does with "Show trained splat". */
  write: (state: ViewFlagState) => void
}

/** Mounts the View menu over fake checkboxes, with the viewer's switches starting as `flags`, and runs `run` over them. */
function withViewMenu(facts: ViewLayerFacts, flags: ViewFlagState, run: (rig: ViewMenuRig) => void): void {
  const keys = Object.keys(VIEW_TOGGLE_IDS) as Array<keyof typeof VIEW_TOGGLE_IDS>
  const boxes = Object.fromEntries(keys.map(key => [key, new FakeCheckbox()])) as ViewMenuRig['boxes']
  const byId = new Map(keys.map(key => [VIEW_TOGGLE_IDS[key], boxes[key]]))
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', {
    value: { getElementById: (id: string) => byId.get(id) ?? null, querySelector: () => null },
    configurable: true,
    writable: true,
  })
  try {
    let current = flags
    const menu = mountViewMenu({
      readFlags: () => current,
      writeFlags: (state) => { current = state },
      facts: () => facts,
    })
    menu.sync()
    run({ boxes, menu, read: () => current, write: (state) => { current = state } })
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved)
    else delete (globalThis as unknown as Record<string, unknown>)['document']
  }
}

test('the View menu draws a mixed layer as a dash, and a click on it turns the rest on', () => {
  const facts: ViewLayerFacts = { withContent: { mesh: true, splat: true }, pendingTypes: {} }
  withViewMenu(facts, { ...emptyViewFlagState(), mesh: true }, ({ boxes, menu, read, write }) => {
    // The mesh is shown and the trained splat is hidden: the box is not ticked, and shows a dash.
    assert.equal(boxes.splats.disabled, false)
    assert.equal(boxes.splats.checked, false)
    assert.equal(boxes.splats.indeterminate, true)
    // A layer with no data stays disabled and plain.
    assert.equal(boxes.planes.disabled, true)
    assert.equal(boxes.planes.checked, false)
    assert.equal(boxes.planes.indeterminate, false)
    // Clicking the dash ticks the box and shows the splat, and the menu reads the result back as settled.
    boxes.splats.click()
    assert.deepEqual([read().mesh, read().splat], [true, true])
    assert.equal(boxes.splats.checked, true)
    assert.equal(boxes.splats.indeterminate, false)
    // The Splat tools panel hides the splat on its own: the menu draws the dash again when it reads the viewer.
    write({ ...read(), splat: false })
    menu.sync()
    assert.equal(boxes.splats.checked, false)
    assert.equal(boxes.splats.indeterminate, true)
    // Ticked, then cleared: both switches go off, and the box is plain.
    boxes.splats.click()
    boxes.splats.click()
    assert.deepEqual([read().mesh, read().splat], [false, false])
    assert.equal(boxes.splats.checked, false)
    assert.equal(boxes.splats.indeterminate, false)
  })
})

test('the View menu ticks a layer only when everything it can show is on', () => {
  const facts: ViewLayerFacts = { withContent: { mesh: true }, pendingTypes: {} }
  withViewMenu(facts, { ...emptyViewFlagState(), mesh: true }, ({ boxes }) => {
    // Only the mesh exists here, so the mesh alone settles the box.
    assert.equal(boxes.splats.checked, true)
    assert.equal(boxes.splats.indeterminate, false)
  })
})

test('show all turns on every layer with data and leaves empty layers off', () => {
  const facts: ViewLayerFacts = { withContent: { points: true, floor: true }, pendingTypes: {} }
  const shown = setAllViewLayers(emptyViewFlagState(), true, facts)
  assert.equal(shown.points, true)
  assert.equal(shown.floor, true)
  assert.equal(shown.cameraPath, false)
  assert.equal(shown.splat, false)
  assert.equal(shown.mesh, false)
})

test('hide all turns every layer off, whatever it was', () => {
  const facts: ViewLayerFacts = { withContent: { points: true }, pendingTypes: {} }
  const hidden = setAllViewLayers(allOn(), false, facts)
  for (const flag of VIEW_FLAGS) assert.equal(hidden[flag], false, `${flag} must be off`)
})

test('a camera layer with recorded poses but no frames to draw says so, and an unreadable frame set says that instead', () => {
  const empty = viewLayerStatus(layer('cameraTrail'), NO_DATA)
  assert.equal(empty.available, false)
  assert.equal(empty.reason, 'No camera trail: no scan here has frames to draw it from.')
  const unreadable: ViewLayerFacts = { withContent: {}, pendingTypes: {}, unreadableTypes: { cameraPath: true, cameraFrustums: true } }
  assert.equal(viewLayerStatus(layer('cameraTrail'), unreadable).reason, 'No camera trail: the frames of this place could not be read.')
  assert.equal(viewLayerStatus(layer('scannedImages'), unreadable).reason, 'No scanned images: the frames of this place could not be read.')
  // A layer with no frame set behind it keeps its own reason.
  assert.equal(viewLayerStatus(layer('planes'), unreadable).reason, 'No planes: no ground plane was found in this place.')
})

test('loading wins over unreadable: a scan still loading may yet bring frames', () => {
  const facts: ViewLayerFacts = { withContent: {}, pendingTypes: { cameraPath: true }, unreadableTypes: { cameraPath: true } }
  assert.match(viewLayerStatus(layer('cameraTrail'), facts).reason ?? '', /Loading/)
})

test('a splat that was deliberately not loaded is not reported as a place with no splat', () => {
  const withheld: ViewLayerFacts = { withContent: {}, pendingTypes: {}, withheldTypes: { splat: true } }
  assert.deepEqual(viewLayerStatus(layer('splats'), withheld), {
    available: false,
    reason: 'Nothing to show: a trained splat here was not loaded. See Splat tools under Layers.',
  })
  // Loading still wins, and a mesh that is there keeps the layer available.
  assert.match(viewLayerStatus(layer('splats'), { ...withheld, pendingTypes: { mesh: true } }).reason ?? '', /Loading/)
  assert.equal(viewLayerStatus(layer('splats'), { ...withheld, withContent: { mesh: true } }).available, true)
  assert.equal(
    viewLayerStatus(layer('splats'), { ...withheld, withheldTypes: { splat: false } }).reason,
    'No splat or scanned mesh: this place has neither yet.',
  )
})
