/**
 * What viewer.ts does for the row of tools, Show, Plan and the top bar (wave 30, docs/factory/30-editor-redesign/0006).
 * viewer.ts runs its DOM code when imported, so node cannot load it: these take its functions and lines from the source,
 * as tests/unit/node/move_mode.test.ts does. The modules it wires are tested by themselves in editor_tools.test.ts. The
 * last test holds the README to the menus the editor has.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_tools_viewer.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as THREE from 'three'
import { VIEW_COPY } from '../../../src/ui/fp/view-copy.ts'
import { madeAt, madeState } from '../../../src/project/room-model.ts'
import { SceneEditor } from '../../../src/viewer/editor.ts'
import { pictureHiddenNodes, scannedInView } from '../../../src/viewer/object-picture.ts'
import { createPlanView } from '../../../src/viewer/plan-view.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
const HTML = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')

/** A top-level function of viewer.ts, types stripped, from its `function` line to the closing brace at column 0. */
function viewerFunction(name: string): string {
  const at = [`\nfunction ${name}(`, `\nasync function ${name}(`].map((head) => VIEWER.indexOf(head)).find((index) => index !== -1)
  assert.ok(at !== undefined, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(at + 1, VIEWER.indexOf('\n}\n', at) + 3))
}

/** A statement of viewer.ts at column 0 that starts with `head`, up to the `})` that ends it. */
function viewerStatement(head: string): string {
  const at = VIEWER.indexOf(`\n${head}`)
  assert.notEqual(at, -1, `viewer.ts has ${head}`)
  return stripTypeScriptTypes(VIEWER.slice(at + 1, VIEWER.indexOf('\n})\n', at) + 3))
}

/** An object holding one method of an object literal at column 0: `name(...) {` at two spaces, to its `},`. */
function viewerMethod(head: string): string {
  const at = VIEWER.indexOf(`\n  ${head}`)
  assert.notEqual(at, -1, `viewer.ts has ${head}`)
  return stripTypeScriptTypes(`({\n${VIEWER.slice(at + 1, VIEWER.indexOf('\n  },\n', at) + 5)}})`)
}

// ─── Measuring ───────────────────────────────────────────────────────────────

test('the phone\'s room view measures through the tools row, not through buttons that are gone', () => {
  assert.doesNotMatch(HTML, /id="btn-measure-area"/)
  assert.doesNotMatch(VIEWER, /btn-measure-area/)
  const at = VIEWER.indexOf('\n    measure: {\n      start: (kind) => {')
  assert.notEqual(at, -1, 'the room view host has its measure tools')
  const host = VIEWER.slice(at, VIEWER.indexOf('undo:', at))
  assert.match(host, /^ *setMeasuring\(kind\)$/m)
  assert.match(host, /^ *stop: \(\) => setMeasuring\(null\),$/m)
})

// ─── Show ────────────────────────────────────────────────────────────────────

test('under Newest a scan that arrives takes the place of its room\'s older one', () => {
  assert.match(viewerFunction('integrateScanRoot'), /^ *if \(scanChoice === 'newest' && !previous\?\.loaded\) drawChosenScans\(\)$/m)
})

test('The ones you tick starts from every scan Show lets through and keeps the ticks when picked again', () => {
  const ticked = new Set<string>()
  const scans = [{ scanId: 'kitchen' }, { scanId: 'loading' }, { scanId: 'upstairs' }]
  const { host, choice } = new Function('world', 'scanChosen', 'drawnScans', 'drawChosenScans', 'tickedScans',
    `let scanChoice = 'all'
    const host = ${viewerMethod('setScans(choice) {')}
    return { host, choice: () => scanChoice }`,
  )(
    { scans },
    () => true,
    // Only the kitchen is drawn: one scan is still loading and one is on another floor.
    () => [scans[0]],
    () => {},
    ticked,
  ) as { host: { setScans(choice: string): void }; choice(): string }

  host.setScans('ticked')
  assert.equal(choice(), 'ticked')
  assert.deepEqual([...ticked], ['kitchen', 'loading', 'upstairs'])
  ticked.delete('upstairs')
  host.setScans('ticked')
  assert.deepEqual([...ticked], ['kitchen', 'loading'], 'picked again, the ticks stay')
})

test('each look of a scan is there, or not built yet, being built, didn\'t build or too big for this device', () => {
  const job = (scanId: string, type: string, status: string, createdAt: string) => ({ jobId: `${scanId}-${createdAt}`, scanId, type, status, createdAt })
  const world = { jobs: [
    job('built', 'splat-train', 'completed', '2026-12-14T10:00:00Z'),
    job('built', 'splat-train', 'failed', '2026-12-15T10:00:00Z'),
    job('building', 'splat-train', 'processing', '2026-12-15T10:00:00Z'),
    job('failed', 'splat-train', 'failed', '2026-12-15T10:00:00Z'),
    job('refused', 'splat-train', 'completed', '2026-12-15T10:00:00Z'),
  ] }
  const lookIn = new Function('world', 'lingbotOverlays', 'scanSplatLayers', 'refusedSplatScans', 'madeAt', 'madeState',
    `${viewerFunction('lookIn')}return lookIn`,
  )(world, new Map(), new Map([['loaded', { loaded: {} }]]), new Set(['refused']), madeAt, madeState) as (scan: { scanId: string }, look: string) => string
  const photoReal = (scanId: string) => lookIn({ scanId }, 'photoReal')
  assert.deepEqual(['built', 'loaded', 'building', 'failed', 'refused', 'none'].map(photoReal), ['ready', 'ready', 'building', 'failed', 'tooBig', 'make'])
  assert.equal(lookIn({ scanId: 'refused' }, 'model'), 'make', 'only photo-real is too big')
})

test('Photo-real that none of the rooms can draw leaves Show on the look that is drawn', async () => {
  const kitchen = { scanId: 'kitchen' }
  const refused = new Set<string>()
  const said: string[] = []
  const { setLook, alone, look } = new Function('setLingBotPointsVisible', 'document', 'setScanSplatVisible', 'applyLayerVisibility', 'worldGen', 'shownScans',
    'madeAt', 'world', 'refusedSplatScans', 'loadTrainedSplat', 'standSplat', 'say', 'tooBigToShow', 'roomOrScan', 'scanSplatLayers', 'refreshPanel', 'editor',
    `let lookAsked = 'outlines', photoRealAlone = false, scanSplatVisible = false, dotColour = 'own', lingbotShowPoints = false, lookBeforeSplat = 'outlines', homeOn = false
    const drawShapes = () => {}, drawHomes = () => {}
    ${viewerFunction('lookNow')}
    ${viewerFunction('drawLook')}
    ${viewerFunction('setLook')}return { setLook, alone: () => photoRealAlone, look: lookNow }`,
  )(
    () => {}, { getElementById: () => ({}) }, () => {}, () => {}, 1, () => [kitchen],
    () => Date.now(), { jobs: [] }, refused,
    // The load budget refuses it: no layer is kept.
    async () => { refused.add('kitchen'); return { loaded: null } },
    () => {}, ({ message }: { message: string }) => said.push(message), () => 'too big', () => 'Kitchen', new Map(), () => {},
    { mode: 'wireframe', setMode(mode: string) { this.mode = mode } },
  ) as { setLook(look: string): Promise<void>; alone(): boolean; look(): string }

  await setLook('photoReal')
  assert.equal(alone(), false)
  assert.equal(look(), 'outlines', 'the look before it')
  assert.deepEqual(said, ['too big'])
})

test('a place that opens on its trained splat hides the dots under it, and shows them until the splat is there', () => {
  const layer = { loaded: null as object | null }
  const dots = { visible: true, userData: {} }
  const wall = { visible: true, userData: {} }
  const draw = new Function('spaceViews', 'editor', 'loadedScans', 'scanRendered', 'trainedSplatShown', 'scanSplatLayers', 'globalLayerVisible', 'liveState',
    'scanSplat4DLayers', 'applySplat4DVisibility', 'scanLayers', 'syncTrainedSplats', 'syncSplatReview', 'worldGroup', 'EXPECTED_PINS_NAME', 'labels',
    'stitch', 'frameReference', 'drawShow',
    `let marksStale = false
    const doing = null, solidHomes = new Map(), homeInstead = new Set()
    ${viewerFunction('applyLayerVisibility')}return applyLayerVisibility`,
  )(
    { unwind() {}, sync() {} }, { mode: 'shaded' },
    new Map([['kitchen', { root: {}, layerNodes: new Map([['points', [dots]], ['mesh', [wall]]]) }]]),
    () => true, () => true, new Map([['kitchen', layer]]), { points: true, mesh: true }, {},
    new Map(), () => {}, { applyVisibility() {} }, () => {}, () => {}, null, '', [],
    null, { apply() {} }, () => {},
  ) as () => void

  draw()
  assert.deepEqual([dots.visible, wall.visible], [true, true], 'the splat is still loading')
  layer.loaded = {}
  draw()
  assert.deepEqual([dots.visible, wall.visible], [false, true])
})

test('Show\'s Meshes switch turns the scans\' mesh layer on and off', () => {
  assert.match(VIEWER, /^const SHOWN_LAYERS: [^\n]*\n[^\n]* mesh: \['mesh'\],/m)
})

/** "Show trained splat" and Show's looks over one scan, which has a trained splat or none. */
function splatSwitch(splat: { loaded: object } | null) {
  let toggled: (event: { target: { checked: boolean } }) => void = () => {}
  const document = { getElementById: () => ({ addEventListener: (_type: string, handler: typeof toggled) => { toggled = handler } }) }
  const editor = { mode: 'wireframe', setMode(mode: string) { this.mode = mode } }
  const root = { add() {} }
  const layers = new Map<string, unknown>(splat ? [['kitchen', splat]] : [])
  const page = new Function('document', 'editor', 'scanSplatLayers', 'root', 'madeAt',
    `let lookAsked = 'outlines', lookBeforeSplat = 'outlines', photoRealAlone = false, scanSplatVisible = false, dotColour = 'own', lingbotShowPoints = false, drawn = 0, homeOn = false
    const selectedScanId = 'kitchen', scanLayers = { hideSplats() {} }, world = { jobs: [] }, worldGen = 1, refusedSplatScans = new Set(), lingbotOverlays = new Map()
    const scene = {}, renderer = {}, attachSparkRenderer = () => {}, ensureScanRootInWorld = () => root
    const shownScans = () => [{ scanId: 'kitchen' }], drawShapes = () => {}, drawHomes = () => {}, trainedSplatShown = () => scanSplatVisible, refreshPanel = () => {}, applyLayerVisibility = () => { drawn += 1 }
    const setLingBotPointsVisible = (on) => { lingbotShowPoints = on }, setScanSplatVisible = (on) => { scanSplatVisible = on }
    ${viewerFunction('lookNow')}
    ${viewerFunction('drawLook')}
    ${viewerFunction('setLook')}
    ${viewerFunction('standSplat')}
    ${viewerStatement("document.getElementById('splat-layer-toggle')?.addEventListener('change'")}
    return { setLook, standSplat, now: () => [lookNow(), editor.mode, lookAsked], drawn: () => drawn, alone: () => photoRealAlone }`,
  )(document, editor, layers, root, () => null) as {
    setLook(look: string): Promise<void>, standSplat(scan: object, layer: object): void, now(): string[], drawn(): number, alone(): boolean
  }
  return { ...page, layers, tick: (checked: boolean) => toggled({ target: { checked } }) }
}

test('unticking Show trained splat while Photo-real is picked brings the dots back', async () => {
  const page = splatSwitch({ loaded: {} })
  await page.setLook('dots')
  await page.setLook('photoReal')
  const before = page.drawn()
  page.tick(false)
  assert.equal(page.alone(), false)
  assert.deepEqual(page.now(), ['dots', 'solid', 'dots'])
  assert.ok(page.drawn() > before)
})

test('Show trained splat takes the outlines away with the look Show names, and gives them back', () => {
  const page = splatSwitch({ loaded: {} })
  page.tick(true)
  assert.deepEqual(page.now(), ['photoReal', 'solid', 'photoReal'])
  page.tick(false)
  assert.deepEqual(page.now(), ['outlines', 'wireframe', 'outlines'])
})

test('Show trained splat with no splat to draw leaves the look, until one that was loading is there', () => {
  const page = splatSwitch(null)
  page.tick(true)
  assert.deepEqual(page.now(), ['outlines', 'wireframe', 'outlines'])
  const layer = { loaded: { mesh: { parent: null } } }
  page.layers.set('kitchen', layer)
  page.standSplat({ scanId: 'kitchen' }, layer)
  assert.deepEqual(page.now().slice(0, 2), ['photoReal', 'solid'])
  page.tick(false)
  assert.deepEqual(page.now(), ['outlines', 'wireframe', 'outlines'])
})

test('Show trained splat takes the solid home\'s place, at once or when the splat has loaded, and gives it back', async () => {
  const loaded = splatSwitch({ loaded: {} })
  await loaded.setLook('home')
  assert.equal(loaded.now()[0], 'home')
  loaded.tick(true)
  assert.equal(loaded.now()[0], 'photoReal')
  loaded.tick(false)
  assert.equal(loaded.now()[0], 'home')

  const layer = { loaded: { mesh: { parent: null } } }
  const loading = splatSwitch(null)
  await loading.setLook('home')
  // One that arrives by itself doesn't take the home away.
  loading.layers.set('kitchen', layer)
  loading.standSplat({ scanId: 'kitchen' }, layer)
  assert.equal(loading.now()[0], 'home')

  const asked = splatSwitch(null)
  await asked.setLook('home')
  asked.tick(true)
  assert.equal(asked.now()[0], 'home', 'nothing to draw yet')
  asked.layers.set('kitchen', layer)
  asked.standSplat({ scanId: 'kitchen' }, layer)
  assert.equal(asked.now()[0], 'photoReal')
  asked.tick(false)
  assert.equal(asked.now()[0], 'home')
})

test('another scan\'s load leaves the picked thing picked, and drawn so', () => {
  const integrate = viewerFunction('integrateScanRoot')
  assert.match(integrate, /\n {2}\} else if \(selectedTransformTarget\) \{\n[^\n]*\n {4}editor\.selectObject\(selectedTransformTarget\)\n {2}\}\n/)
  assert.ok(integrate.indexOf('editor.setMode(editor.mode)') < integrate.indexOf('editor.selectObject(selectedTransformTarget)'), 'after everything is drawn again')
})

test('a press that hits nothing is told to press the dots only while some are drawn', () => {
  const words = (look: string, clouds: Array<{ visible: boolean }>) => new Function('lookNow', 'drawnScans', 'loadedScans', 'VIEW_COPY',
    `${viewerFunction('missWords')}return missWords()`)(() => look, () => [{ scanId: 'kitchen' }], new Map([['kitchen', { points: clouds }]]), VIEW_COPY)
  assert.equal(words('outlines', [{ visible: false }]), VIEW_COPY.missNoDots)
  assert.equal(words('outlines', [{ visible: true }]), VIEW_COPY.miss, 'a scan with nothing to outline keeps its dots')
  assert.equal(words('model', []), VIEW_COPY.miss)
  assert.doesNotMatch(VIEW_COPY.missNoDots, /dots/)
  // Add a thing takes its place from the same view.
  assert.match(viewerFunction('placeObjectAt'), /pressed\(missWords\(\), TOUCH\)/)
})

test('Fill with AI pictures the scan itself in the outlines look, and puts the look back', async () => {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  root.userData = { scope: 'scan-root' }
  const cloud = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0.1, 0.2, 0), new THREE.Vector3(-0.2, 0.4, 0.1)]), new THREE.PointsMaterial())
  const hiddenCloud = cloud.clone()
  hiddenCloud.userData = { hidden: true }
  const sofa = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  sofa.userData = { label: 'sofa' }
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))
  const rugOwn = rug.material
  root.add(cloud, hiddenCloud, sofa, rug)
  const map = new THREE.Group()
  map.name = 'Map plane'
  map.userData = { overView: true }
  map.add(new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshBasicMaterial({ map: new THREE.Texture() })))
  scene.add(root, map)
  const editor = new SceneEditor()
  editor.setScene(scene)
  editor.setMode('wireframe')
  editor.selectObject(sofa)
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(0, 0, 5)
  camera.updateMatrixWorld(true)
  let shot: unknown[] | null = null
  const seen = () => [cloud.visible, hiddenCloud.visible, sofa.visible, map.visible, rug.material === rugOwn]
  let homeInShot: boolean | null = null
  const renderer = {
    domElement: { width: 300, height: 200, toDataURL: () => 'data:image/jpeg;base64,AAAA' },
    render: () => { shot = seen(); homeInShot = home.visible },
  }
  const loadedScans = new Map([['kitchen', { loaded: true, root, layerNodes: new Map([['points', new Set([cloud, hiddenCloud])], ['mesh', new Set([sofa, rug])]]) }]])
  const home = new THREE.Group()
  const { picture, draw, stand } = new Function('THREE', 'scene', 'renderer', 'camera', 'editor', 'loadedScans', 'pictureHiddenNodes', 'scannedInView',
    `let marksStale = false, homeInstead = new Set()
    const doing = null, solidHomes = new Map()
    const transformControls = null, splatsAround = () => [], spaceViews = { unwind() {}, sync() {} }, scanRendered = () => true, trainedSplatShown = () => false
    const scanSplatLayers = new Map(), globalLayerVisible = { points: true, mesh: true }, liveState = {}, scanSplat4DLayers = new Map(), scanLayers = { applyVisibility() {} }
    const syncTrainedSplats = () => {}, syncSplatReview = () => {}, worldGroup = null, labels = [], stitch = null, frameReference = { apply() {} }, drawShow = () => {}
    ${viewerFunction('hasOutlines')}
    ${viewerFunction('applyLayerVisibility')}
    ${viewerFunction('renderObjectPicture')}
    return { picture: renderObjectPicture, draw: applyLayerVisibility, stand: (group) => { solidHomes.set('kitchen', { group }); homeInstead = new Set(['kitchen']) } }`,
  )(THREE, scene, renderer, camera, editor, loadedScans, pictureHiddenNodes, scannedInView) as { picture(obj: THREE.Object3D): Promise<Blob | null>, draw(): void, stand(group: THREE.Object3D): void }
  draw()
  const [before, fill] = [seen(), (sofa.material as THREE.Material).opacity]
  assert.deepEqual(before, [false, false, true, true, false], 'the outlines look')

  assert.ok(await picture(sofa), 'there is a picture')
  assert.deepEqual(shot, [true, false, false, false, true], 'the dots and the capture\'s own colours, with no box and no street map')
  assert.deepEqual([editor.mode, seen(), (sofa.material as THREE.Material).opacity], ['wireframe', before, fill], 'the look is back, with the sofa picked')

  // A solid home stands in for the dots: the shot is of the dots again, without the home, and then the home is back.
  root.add(home)
  stand(home)
  editor.setMode('solid')
  draw()
  assert.deepEqual([cloud.visible, home.visible], [false, true])
  assert.ok(await picture(sofa))
  assert.deepEqual([shot![0], homeInShot], [true, false])
  assert.deepEqual([cloud.visible, home.visible], [false, true])
  root.remove(home)

  // Only the street map is in the shot: nothing was scanned there.
  root.remove(cloud, rug)
  loadedScans.get('kitchen')!.layerNodes.get('points')!.clear()
  assert.equal(await picture(sofa), null)
})

test('model dots read before a scan\'s 3D file came move to the root it brings', () => {
  const before = new THREE.Group()
  const after = new THREE.Group()
  const overlay = { pointsGroup: new THREE.Group(), pathGroup: new THREE.Group() }
  before.add(overlay.pointsGroup, overlay.pathGroup)
  const standModelDots = new Function('lingbotOverlays', 'loadedScans', `${viewerFunction('standModelDots')}return standModelDots`)(
    new Map([['kitchen', overlay]]),
    new Map([['kitchen', { root: after }]]),
  ) as (scanId: string) => void

  standModelDots('kitchen')
  assert.equal(overlay.pointsGroup.parent, after)
  assert.equal(overlay.pathGroup.parent, after)
  standModelDots('cellar')

  // The root a 3D file brings takes them and the trained splat, and dots read before are put back under their scan.
  const integrate = viewerFunction('integrateScanRoot')
  assert.match(integrate, /^ *standModelDots\(scan\.scanId\)$/m)
  assert.match(integrate, /^ *standSplat\(scan, scanSplatLayers\.get\(scan\.scanId\) \?\? null\)$/m)
  assert.match(viewerFunction('loadModelDots'), /if \(here\) \{\n *standModelDots\(scan\.scanId\)\n *return here\n *\}/)
})

// ─── Plan ────────────────────────────────────────────────────────────────────

test('Plan\'s walls follow a scan that is moved, on each frame while Plan is on', () => {
  const root = new THREE.Group()
  const scene = new THREE.Scene()
  scene.add(root)
  const plan = createPlanView({ camera: () => new THREE.PerspectiveCamera(), renderer: () => ({ clippingPlanes: [] }) })
  plan.show(scene, [{ root, floorY: 0, plan: { walls: [[{ u: 0, v: 0 }, { u: 4, v: 0 }]], openings: [], floors: [], refused: false } as never }], 1)
  const walls = scene.children.find((child) => child !== root)!
  root.position.set(3, 0, 0)
  root.updateMatrixWorld(true)
  plan.frame()
  assert.equal(new THREE.Vector3().setFromMatrixPosition(walls.matrix).x, 3)
  plan.hide()

  const loop = viewerFunction('startRenderLoop')
  assert.match(loop, /^ *if \(planOn\) planView\.frame\(\)$/m)
  assert.ok(loop.indexOf('planView.frame()') < loop.indexOf('renderer.render('), 'before the frame is drawn')
})

test('a thing added on Plan is saved as placed from the map, and one added in 3D as placed in 3D', () => {
  const placedFrom = (planOn: boolean): string[] => {
    const asked: string[] = []
    const placeObjectAt = new Function('addTool', 'camera', 'transformControls', 'planOn', 'scanToAddTo', 'scanUnder', 'rayOnScanFloor', 'scanMapData',
      'setAddToolActive', 'roomView', 'addUserObject', `${viewerFunction('placeObjectAt')}return placeObjectAt`,
    )(
      { surfaceAt: () => null, rayAt: () => ({}) }, {}, null, planOn,
      () => ({ manifest: { scanId: 'kitchen' }, root: {} }), () => [], () => ({ x: 1, y: 0, z: 2 }), () => ({ floorY: 0 }),
      () => {}, null, async (_scanId: string, _position: unknown, from: string) => { asked.push(from); return null },
    ) as (ndx: number, ndy: number) => void
    placeObjectAt(0, 0)
    return asked
  }
  assert.deepEqual(placedFrom(true), ['editor-map'])
  assert.deepEqual(placedFrom(false), ['editor-3d'])
})

test('Esc leaves Plan once nothing is picked, before it leaves the room', () => {
  const press = (state: { picked: boolean; planOn: boolean; room: string | null }): string[] => {
    const did: string[] = []
    let handler: ((event: { key: string; defaultPrevented: boolean }) => void) | undefined
    const window = { addEventListener: (_type: string, listener: typeof handler) => { handler = listener } }
    new Function('window', 'escapeIsFree', 'DESK_ON', 'panels', 'pickedPage', 'letGoOfPicked', 'planOn', 'setPlan', 'homePicked', 'goToRoom',
      viewerStatement("window.addEventListener('keydown', (event) => {\n  if (event.key !== 'Escape' || !escapeIsFree"),
    )(
      window, true, true, { letGo: () => false },
      () => (state.picked ? 'thing' : null), () => did.push('let go'),
      state.planOn, (on: boolean) => did.push(`plan ${on}`),
      state.room, (room: string | null) => did.push(`room ${room}`),
    )
    handler!({ key: 'Escape', defaultPrevented: false })
    return did
  }
  assert.deepEqual(press({ picked: true, planOn: true, room: 'kitchen' }), ['let go'])
  assert.deepEqual(press({ picked: false, planOn: true, room: 'kitchen' }), ['plan false'])
  assert.deepEqual(press({ picked: false, planOn: false, room: 'kitchen' }), ['room null'])
})

// ─── The top bar ─────────────────────────────────────────────────────────────

test('with sign-in off, More loses its way to the Account menu with the menu', async () => {
  const removed: string[] = []
  const more = { hidden: false }
  const element = (name: string) => ({ href: '', hidden: false, remove: () => removed.push(name) })
  const document = {
    // A menu taken away is no longer found, and the code for another browser isn't on this page.
    getElementById: (id: string) => (removed.includes(id) || id === 'editor-pair' ? null : element(id)),
    querySelector: (selector: string) => (selector === '#rest-menu [data-opens="account-menu"]' ? more : element(selector)),
  }
  const refreshAccountChip = new Function('document', 'location', 'apiUrl', 'apiCredentials', 'fetch', 'isNativeShell', 'canEdit',
    `let accountState = 'unknown'
    const serverSignInOn = async () => false
    ${viewerFunction('drawBarSignIn')}
    ${viewerFunction('refreshAccountChip')}return refreshAccountChip`,
  )(document, { search: '' }, (path: string) => path, () => 'include', async () => ({ status: 404, ok: false }), () => false, () => true) as () => Promise<void>

  await refreshAccountChip()
  assert.deepEqual(removed, ['account-chip', 'account-menu'])
  // drawBarSignIn hides More's Account once there is no menu for it to open.
  assert.equal(more.hidden, true)
})

test('Share has a name where its word is hidden', () => {
  assert.match(HTML, /<button [^>]*id="btn-share"[^>]*aria-label="Share"/)
})

// Another device deleting a scan reloads the Place. The Ask an AI page, with a key just made, stays. Share's own sheets
// read the scans once, so they close.
test('a Place read again keeps the Ask an AI page open but not Share\'s own sheets; another Place closes both', () => {
  let closed = 0
  const clearShareLinks = new Function('closeShareQrCodes', 'closeShare', 'renderScannerShare',
    `let agentsHref = '/agents.html?world=home', scanRoom = 'kitchen'
    ${viewerFunction('clearShareLinks')}return clearShareLinks`,
  )(() => {}, () => { closed += 1 }, () => {}) as () => void
  clearShareLinks()
  assert.equal(closed, 0, 'every load clears Add a room\'s link, a load of the same Place too')

  const load = viewerFunction('loadWorldProject')
  // A switch: openPlace leaves placeRead null until the next Place's record is in. Closed before the scene is cleared.
  assert.match(viewerFunction('openPlace'), /\n    placeRead = null\n[\s\S]*\n  void loadWorldProject\(\)\n/)
  // The same Place read again: Share's own sheets close, the Ask page (#ask-page, ../../../src/ui/fp/ask-ai.ts) stays.
  assert.match(load, /\n  if \(placeRead !== activeProjectId \|\| !document\.getElementById\('ask-page'\)\) closeShare\(\)\n/)
  assert.match(readFileSync(new URL('../../../src/ui/fp/ask-ai.ts', import.meta.url), 'utf8'), /page\.element\.id = 'ask-page'/)
  assert.ok(load.indexOf('closeShare()') < load.indexOf('initWorldScene()'))
  // The world read is another one, as where the editor follows the newest scan: closed before it is drawn.
  assert.match(load, /\n    if \(world\?\.shareSlug !== scopedWorld\.shareSlug\) closeShare\(\)\n    world = scopedWorld\n/)
  assert.equal(load.match(/closeShare\(\)/g)?.length, 2)
})

test('Ask an AI goes back to the plain setup page when a place is left or its links can\'t be read', async () => {
  const clearShareLinks = new Function('closeShareQrCodes', 'closeShare', 'renderScannerShare',
    `let agentsHref = '/agents.html?world=old&token=old-key'
    ${viewerFunction('clearShareLinks')}return () => { clearShareLinks(); return agentsHref }`,
  )(() => {}, () => {}, () => {}) as () => string
  assert.equal(clearShareLinks(), '/agents.html')

  const loadShareLinks = new Function('world', 'worldGen', 'activeProjectId', 'fetchDeviceAccess', 'fetchJson', 'console', 'errorMessage', 'renderScannerShare',
    `let agentsHref = '/agents.html?world=old&token=old-key'
    let shareRole = null
    ${viewerFunction('loadShareLinks')}return async () => { await loadShareLinks(); return agentsHref }`,
  )(
    { shareSlug: 'project-home' },
    1,
    'home',
    async () => null,
    async () => { throw new Error('403') },
    { info: () => {} },
    (error: Error) => error.message,
    () => {},
  ) as () => Promise<string>
  assert.equal(await loadShareLinks(), '/agents.html')
})

// ─── The README ──────────────────────────────────────────────────────────────

test('the README sends people to the menus the editor has', () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8')
  assert.doesNotMatch(readme, /Navigate menu|under Navigate|Connect an AI agent/)
  // The Scan server and Legal notices are in the Account menu of a desktop or phone app (./shell-menu.ts).
  assert.match(readme, /The installed desktop editor asks for an address when none is set\. Its Account menu includes server settings, sign-in and legal notices\./)
  const shell = readFileSync(new URL('../../../src/viewer/shell-menu.ts', import.meta.url), 'utf8')
  for (const words of ['#account-menu .ed-menu', '\'Change the Scan server\'', '\'Set a Scan server\'', '\'Legal notices\'']) assert.ok(shell.includes(words), words)
  // Share's row is "Ask an AI about Home" (src/ui/fp/share-copy.ts).
  assert.match(readme, /Set up from Ask an AI in the editor's Share sheet \(`\/agents\.html`\)\./)
  assert.match(readFileSync(new URL('../../../src/ui/fp/share-copy.ts', import.meta.url), 'utf8'), /return `Ask an AI about \$\{place\}`/)
})
