/**
 * The editor's calm first view (wave 30, docs/factory/30-editor-redesign/0003), without a page: which shapes are drawn as
 * things are picked and Bounds goes on and off, which layer a thing is in, which five things of a room are named, when
 * the whole place is framed and what a mark picks.
 * tests/mock-editor-first-view.spec.ts drives the same in Chromium.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source, types
 * stripped, and run here over three's real objects with the rest of the editor stood in for.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_first_view.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as THREE from 'three'
import { collectDetections, drawThing, hasCaptureTexture, hasLabelledAncestor } from '../../../src/viewer/detections.ts'
import { kindCss } from '../../../src/viewer/kind-colours.ts'
import { isUserObject } from '../../../src/viewer/object-edits.ts'
import { cameraOverlayLayer, scanGeometryBounds } from '../../../src/viewer/scan-geometry-bounds.ts'
import { sceneNodeOf } from '../../../src/viewer/scene-nodes.ts'
import { LAYER_ORDER, LAYERS_HIDDEN_BY_DEFAULT } from '../../../src/world/layers.ts'
import { findTerms } from '../../../src/viewer/catalogue-filter.ts'
import { roomNamesByFloor } from '../../../src/viewer/home-panel-model.ts'
import { matchesObjectFilter, parseObjectFilter } from '../../../src/viewer/object-filter.ts'
import { chipWords, namedThingIds, viewThingUnsure } from '../../../src/viewer/room-view-model.ts'
import { NO_ROOM_ID } from '../../../src/project/home-model.ts'
import { isObjectId } from '../../../src/shared/object-id.ts'
import { thingTitle } from '../../../src/ui/fp/walk-copy.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts, types stripped, from its `function` line to the closing brace at column 0. */
function viewerFunction(name: string): string {
  const from = VIEWER.indexOf(`\nfunction ${name}(`)
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** Whether a camera draws every node of `root` (layer 0), or none of them. */
function drawn(root: THREE.Object3D): boolean | 'some' {
  const seen = new Set<boolean>()
  root.traverse((node) => void seen.add(node.layers.isEnabled(0)))
  return seen.size === 1 ? [...seen][0]! : 'some'
}

const box = (size = 1): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial())

/**
 * A detected thing as an optimised scan holds it once loaded: the labelled node with the wires the exporter hung on it,
 * and the LOD its box went into, kept for picking and not drawn.
 */
function thing(label: string) {
  const node = new THREE.Group()
  node.userData = { label }
  const wires = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ wireframe: true }))
  const lod = new THREE.LOD()
  lod.userData = { label }
  lod.addLevel(box(), 8)
  node.add(wires, lod)
  drawThing(node, false)
  return { node, wires, lod, chip: { object: node, target: lod } }
}

// ─── Shapes ──────────────────────────────────────────────────────────────────

/** The editor's shape switches over `labels`: a pick as the view makes one, and Bounds. */
function shapes(labels: unknown[]) {
  const layers = { detections: false }
  return new Function('labels', 'drawThing', 'globalLayerVisible', 'applyLayerVisibility', `
    const DESK_ON = true
    let selectedTransformTarget = null, shapeOf = null, shapeAsked = null
    ${viewerFunction('shapeDrawn')}
    ${viewerFunction('drawShapeOf')}
    ${viewerFunction('drawPickedShape')}
    ${viewerFunction('setLayerVisible')}
    return { pick(target) { selectedTransformTarget = target; drawPickedShape() }, bounds: (on) => setLayerVisible('detections', on) }`,
  )(labels, drawThing, layers, () => {}) as { pick(target: THREE.Object3D | null): void, bounds(on: boolean): void }
}

test('the picked thing draws its box and its wires, and letting go of it keeps them for picking only', () => {
  const sofa = thing('sofa')
  const view = shapes([sofa.chip])
  view.pick(sofa.lod)
  assert.equal(drawn(sofa.node), true, 'the LOD and the wires on its labelled node')
  view.pick(null)
  assert.equal(drawn(sofa.node), false)
})

test('picking and letting go of a placed object\'s marker or a scan leaves them drawn', () => {
  const sofa = thing('sofa')
  // A placed object's marker (./panoptic-layer.ts) has a chip and no edit target. It is drawn from the start.
  const marker = box()
  const scan = new THREE.Group()
  scan.userData = { scope: 'scan-root' }
  scan.add(box())
  const view = shapes([sofa.chip, { object: marker }])
  view.pick(sofa.lod)
  view.pick(marker)
  assert.deepEqual([drawn(marker), drawn(sofa.node)], [true, false])
  view.pick(null)
  assert.equal(drawn(marker), true)
  view.pick(scan)
  view.pick(null)
  assert.equal(drawn(scan), true)
})

test('Bounds draws every thing\'s shape with its wires and takes back only what it drew', () => {
  const sofa = thing('sofa')
  const chair = thing('chair')
  const marker = box()
  const view = shapes([sofa.chip, chair.chip, { object: marker }])
  view.pick(chair.lod)
  view.bounds(true)
  assert.deepEqual([drawn(sofa.node), drawn(chair.node), drawn(marker)], [true, true, true])
  view.bounds(false)
  assert.deepEqual([drawn(sofa.node), drawn(chair.node), drawn(marker)], [false, true, true], 'the picked one stays drawn')
})

test('a thing with a captured texture is kept for picking only from the start, like the others', () => {
  const root = new THREE.Group()
  const painting = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ map: new THREE.Texture() }))
  painting.userData = { label: 'painting' }
  const chair = box()
  chair.userData = { label: 'chair' }
  root.add(painting, chair)
  const standIns: THREE.Object3D[] = []
  new Function(
    'THREE', 'collectDetections', 'isObjectId', 'hasCaptureTexture', 'drawThing', 'createMediumPolyAsset', 'loadSemanticAsset', 'globalLayerVisible', 'editor',
    `const ROOM_VIEW_ON = false, DESK_ON = true
    let shapeOf = null
    ${viewerFunction('shapeDrawn')}
    ${viewerFunction('upgradeSemanticMeshes')}
    return upgradeSemanticMeshes`,
  )(THREE, collectDetections, isObjectId, hasCaptureTexture, drawThing, () => {
    const standIn = new THREE.Group()
    standIn.add(box())
    standIns.push(standIn)
    return standIn
  }, () => new Promise(() => {}), { detections: false }, { drawLate() {} })(root, 'scan-1')
  const [paintingLod, chairLod] = root.children
  assert.ok(paintingLod instanceof THREE.LOD && chairLod instanceof THREE.LOD)
  assert.equal(hasCaptureTexture(painting), true)
  assert.equal(standIns.length, 1, 'a captured texture is never swapped for a stand-in model')
  assert.deepEqual([drawn(paintingLod), drawn(chairLod), drawn(standIns[0]!)], [false, false, false])
})

// ─── Layers ──────────────────────────────────────────────────────────────────

test('a thing labelled "floor lamp" is an object, and the floor plane is still a floor', () => {
  const root = new THREE.Group()
  const plane = box()
  plane.name = 'floor-plane'
  // A detection after the load: its labelled node holds the exporter's wires and the LOD with its box and stand-in.
  const lamp = thing('floor lamp')
  const standIn = new THREE.Group()
  standIn.userData = lamp.lod.userData
  standIn.add(box())
  lamp.lod.addLevel(standIn, 4)
  // An unoptimised scan's labelled node is the box itself.
  const rug = box()
  rug.name = 'floor_rug_001'
  rug.userData = { label: 'floor rug' }
  root.add(plane, lamp.node, rug)
  const layers = new Function('THREE', 'LAYER_ORDER', 'cameraOverlayLayer', 'sceneNodeOf', 'isUserObject', 'hasLabelledAncestor', `
    const scanLayerOf = () => null, pointsLayerOf = () => 'points', leaveDepthOutOfRays = () => {}
    ${viewerFunction('addLayerNode')}
    ${viewerFunction('collectLayerNodes')}
    return collectLayerNodes`,
  )(THREE, LAYER_ORDER, cameraOverlayLayer, sceneNodeOf, isUserObject, hasLabelledAncestor)(root) as Map<string, Set<THREE.Object3D>>
  assert.deepEqual([...layers.get('floor')!], [plane])
  const meshes = layers.get('mesh')!
  const lampBox = lamp.lod.children.find((child) => child instanceof THREE.Mesh)!
  for (const [name, node] of Object.entries({ wires: lamp.wires, box: lampBox, standIn: standIn.children[0]!, rug })) assert.ok(meshes.has(node), name)
})

// ─── Names ───────────────────────────────────────────────────────────────────

/** A chip's element, as far as decorateRoomChips reads and writes it. */
function chipEl() {
  const classes = new Set<string>()
  return {
    dataset: {} as Record<string, string>,
    style: { setProperty: () => {} },
    textContent: '',
    classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)), contains: (name: string) => classes.has(name) },
    addEventListener: () => {},
  }
}

interface Chip { el: ReturnType<typeof chipEl>, text: string, scanId: string, object: THREE.Object3D, target?: THREE.Object3D, room?: { rank: number, named: boolean } }

/** A thing of `scanId` whose box is `size` across, with its chip. */
function sized(scanId: string, label: string, size: number, userData: Record<string, unknown> = {}): Chip {
  const target = box(size)
  target.userData = { label, ...userData }
  return { el: chipEl(), text: label, scanId, object: target, target }
}

/** A thing as the editor holds it once loaded (upgradeSemanticMeshes): its box `size` across in an LOD, with a stand-in model. */
function withStandIn(scanId: string, label: string, size: number, standIn: number): Chip {
  const mesh = box(size)
  mesh.userData = { label }
  const half = size / 2
  const lod = new THREE.LOD()
  lod.userData = { label, boxExtent: { min: { x: -half, y: -half, z: -half }, max: { x: half, y: half, z: half } } }
  lod.addLevel(mesh, 8)
  const model = new THREE.Group()
  model.add(box(standIn))
  model.userData = lod.userData
  lod.addLevel(model, 4)
  return { el: chipEl(), text: label, scanId, object: mesh, target: lod }
}

/** What a walk saw of a thing, as the world's thingObservations list it: one `thingId` for each thing, whichever walk saw it. */
interface Seen { thingId: string, scanId: string, targetId: string }

/**
 * The editor's rooms: the kitchen stands on its newest scan, lined up, and has an older one that isn't, which lies beside
 * it. The hall has one scan. `linedUp` says which scans are lined up. `marked` says whether the kitchen marks a thing.
 */
function nameThings(chips: Chip[], filter = '', findScans: Set<string> | null = null, linedUp = (scan: { scanId: string }) => scan.scanId === 's-new', thingObservations: Seen[] = []) {
  const scans = [{ scanId: 's-new', areaId: 'kitchen' }, { scanId: 's-old', areaId: 'kitchen' }, { scanId: 's-hall', areaId: 'hall' }]
  const deskRoomScans = new Set<string>()
  const { decorate, marked } = new Function(
    'THREE', 'labels', 'deskRoomScans', 'world', 'scanLinedUp', 'editor', 'namedThingIds', 'chipWords', 'thingTitle', 'viewThingUnsure',
    'matchesObjectFilter', 'objectFilter', 'findScans', 'NO_ROOM_ID', 'loadedScans', 'scanGeometryBounds', 'kindCss',
    `const DESK_ON = true, homePicked = 'kitchen', roomScanIds = new Set()
    let marksStale = true, markCount = 0, deskOtherCopies = new Set()
    const selectedTransformTarget = null, sightingSource = undefined, shapesChosen = null, homeLabels = [{ id: 'kitchen' }]
    const viewRooms = () => [{ room: { id: 'kitchen' }, scanIds: ['s-new', 's-old'] }, { room: { id: 'hall' }, scanIds: ['s-hall'] }]
    const homeRooms = () => [{ id: 'kitchen' }, { id: 'hall' }]
    const openRoomThing = () => {}
    const scanForObject = (target) => loadedScans.get(target.userData.scanId) ?? null
    const stableObjectId = (target) => target.userData.objectId
    ${viewerFunction('roomStandsOn')}
    ${viewerFunction('roomMarksOn')}
    ${viewerFunction('someLinedUp')}
    ${viewerFunction('markRoomScans')}
    ${viewerFunction('otherWalksCopies')}
    ${viewerFunction('otherWalksCopy')}
    ${viewerFunction('thingMarked')}
    ${viewerFunction('homeRoomOf')}
    ${viewerFunction('hiddenByPatch')}
    ${viewerFunction('markedThing')}
    ${viewerFunction('matchesFind')}
    ${viewerFunction('decorateRoomChips')}
    return { decorate: decorateRoomChips, marked: thingMarked }`,
  )(
    THREE, chips, deskRoomScans, { scans, thingObservations }, linedUp,
    { getInspectorData: (target: THREE.Object3D) => ({ label: target.userData['label'], confidence: target.userData['confidence'] }) },
    namedThingIds, chipWords, thingTitle, viewThingUnsure, matchesObjectFilter, parseObjectFilter(filter), findScans, NO_ROOM_ID,
    new Map(scans.map((manifest) => [manifest.scanId, { manifest }])), scanGeometryBounds, kindCss,
  ) as { decorate: () => void, marked: (target: THREE.Object3D) => boolean }
  decorate()
  return { named: chips.filter((chip) => chip.room?.named).map((chip) => chip.text).sort(), deskRoomScans: [...deskRoomScans], marked }
}

test('a room names the five biggest things of the scans it stands on, and a scan beside it names its own', () => {
  const chips = [
    ...['cup', 'mug', 'pan', 'pot', 'jar', 'tin', 'box'].map((label, index) => sized('s-new', label, index + 1)),
    // An older scan of the kitchen that isn't lined up: its things are bigger, and aren't marked while the view is in it.
    sized('s-old', 'sofa', 9), sized('s-old', 'bed', 10),
    sized('s-hall', 'coat', 1),
  ]
  const { named, deskRoomScans } = nameThings(chips)
  assert.deepEqual(named, ['bed', 'box', 'coat', 'jar', 'pan', 'pot', 'sofa', 'tin'])
  assert.deepEqual(deskRoomScans, ['s-new'], 'the scans whose things are marked while the view is in the kitchen')
})

test('a room walked twice with neither walk lined up marks the things of both', () => {
  // Walked again from the room's page: the newer walk found nothing, the older one found the room's things.
  const chips = ['chair', 'cup', 'fridge', 'table', 'stool'].map((label, index) => sized('s-old', label, index + 1))
  const { named, deskRoomScans } = nameThings(chips, '', null, () => false)
  assert.deepEqual(deskRoomScans, ['s-new', 's-old'])
  assert.deepEqual(named, ['chair', 'cup', 'fridge', 'stool', 'table'])
})

test('a room walked twice with neither walk lined up names five things across both, not five of each', () => {
  // Both walks found a fridge. The room names the five biggest of both walks, so the newer walk's smaller fridge, bin
  // and jar go unnamed.
  const chips = [
    ...['fridge', 'table', 'chair', 'stool', 'cup', 'mug'].map((label, index) => sized('s-old', label, 10 - index)),
    ...['fridge', 'bin', 'jar'].map((label, index) => sized('s-new', label, 4 - index)),
  ]
  const { named } = nameThings(chips, '', null, () => false)
  assert.deepEqual(named, ['chair', 'cup', 'fridge', 'stool', 'table'])
})

test('a thing both walks of a room with neither lined up saw is marked once, where the newest walk saw it', () => {
  // Both walks saw the fridge: one thing in the world, a copy in each walk's frame.
  const fridge = (scanId: string, size: number) => sized(scanId, 'fridge', size, { scanId, objectId: `${scanId}:fridge` })
  const chips = [fridge('s-old', 10), sized('s-old', 'table', 3), sized('s-old', 'chair', 2), fridge('s-new', 4), sized('s-new', 'bin', 1)]
  const seen = [
    { thingId: 'thing-fridge', scanId: 's-old', targetId: 's-old:fridge' },
    { thingId: 'thing-fridge', scanId: 's-new', targetId: 's-new:fridge' },
  ]
  const { named, marked } = nameThings(chips, '', null, () => false, seen)
  assert.deepEqual([marked(chips[3]!.target!), marked(chips[0]!.target!)], [true, false], 'the newest walk\'s fridge is the one marked')
  assert.deepEqual(named, ['bin', 'chair', 'fridge', 'table'], 'the fridge is named once')
  assert.equal(chips[3]!.room?.named, true)
  // With the newest walk lined up the older one lies beside the room, as before: each has its own fridge and five names.
  const beside = nameThings(chips.map((chip) => ({ ...chip, el: chipEl(), room: undefined })), '', null, undefined, seen)
  assert.deepEqual(beside.named, ['bin', 'chair', 'fridge', 'fridge', 'table'])
})

test('a room qualifier leaves marks only in matching scans', () => {
  const chips = [sized('s-new', 'desk lamp', 2), sized('s-hall', 'floor lamp', 3)]
  assert.deepEqual(nameThings(chips, 'lamp', new Set(['s-hall'])).named, ['floor lamp'])
  assert.deepEqual(nameThings(chips, 'lamp', new Set()).named, [])
})

test('active search marks follow moves and floor renames without a second keystroke', () => {
  const rooms = [{ id: 'study', name: 'Study', floor: 'low' }, { id: 'hall', name: 'Hall', floor: 'high' }]
  const floors = [{ id: 'low', name: 'Floor 1' }, { id: 'high', name: 'Floor 10' }]
  const scans = [{ scanId: 'a', areaId: 'study' }, { scanId: 'b', areaId: 'hall' }]
  const refresh = new Function('rooms', 'floors', 'scans', 'findHere', 'roomNamesByFloor', 'NO_ROOM_ID', `
    const world = { scans }, panelState = () => ({ rooms, floors })
    let panelNow, findScans = null, paints = 0
    const applyLayerVisibility = () => { paints++ }
    const selectedScanId = null, scanItems = [], homePanel = null, visitMemory = null, findBox = null
    const photosTabOpen = () => false, scheduleScanHealth = () => {}, drawJobsLine = () => {}
    const drawOverFloors = () => {}, drawShow = () => {}, schedulePicked = () => {}
    ${viewerFunction('homeRoomOf')}
    ${viewerFunction('refreshFindScans')}
    ${viewerFunction('refreshPanel')}
    return () => { refreshPanel(); return [[...findScans], paints] }
  `)(rooms, floors, scans, findTerms('lamp in Floor 1').here, roomNamesByFloor, NO_ROOM_ID)
  assert.deepEqual(refresh(), [['a'], 1])
  assert.deepEqual(refresh(), [['a'], 1], 'unchanged membership does not force another redraw')
  scans[0]!.areaId = 'hall'
  assert.deepEqual(refresh(), [[], 2])
  floors[1]!.name = 'Floor 1'
  assert.deepEqual(refresh(), [['a', 'b'], 3])
})

test('a thing taken out, or one Find a thing leaves out, gives its name to the next biggest', () => {
  const chips = [
    ...['cup', 'mug', 'pan', 'pot', 'jar', 'tin', 'box'].map((label, index) => sized('s-new', label, index + 1)),
    sized('s-new', 'rug', 12, { hidden: true }),
    sized('s-new', 'lamp', 11),
  ]
  assert.deepEqual(nameThings(chips, '-lamp').named, ['box', 'jar', 'pan', 'pot', 'tin'])
})

test('a room\'s biggest things are the biggest boxes, whatever the size of the models drawn for them', () => {
  const chips = [
    ...['pan', 'pot', 'jar', 'tin', 'box'].map((label, index) => sized('s-new', label, index + 3)),
    // A vase's stand-in model is far bigger than the vase.
    withStandIn('s-new', 'vase', 0.3, 20),
  ]
  assert.deepEqual(nameThings(chips).named, ['box', 'jar', 'pan', 'pot', 'tin'])
})

test('a placed object\'s chip is a mark in the editor, named as the things are', () => {
  const marker = box(0.2)
  marker.userData = { label: 'sofa', confidence: 0.87, panopticTier: 'firm' }
  const placed: Chip = { el: chipEl(), text: 'sofa 87%', scanId: 's-new', object: marker }
  nameThings([sized('s-new', 'cup', 1), placed])
  assert.deepEqual([placed.room?.named, placed.el.textContent, placed.el.classList.contains('is-mark')], [true, 'Sofa', true])
})

test('the editor marks a placed object as it marks a thing, and leaves other chips to their own switch', () => {
  const marker = box(0.2)
  marker.userData = { label: 'sofa', panopticTier: 'firm' }
  // A splat detection's box (./splat-detect-layer.ts) is no object of the scan: its chip follows the boxes' switch.
  const detected = new THREE.LineSegments()
  const view = (desk: boolean, source?: THREE.Object3D) => new Function('scanForObject', 'sightingSource', `
    const DESK_ON = ${desk}, selectedTransformTarget = null, objectFilter = { isEmpty: true }, shapesChosen = null
    const homeLabels = [{ id: 'kitchen' }], deskRoomScans = new Set(['s-new']), deskOtherCopies = new Set()
    let homePicked = null
    ${viewerFunction('markedThing')}
    ${viewerFunction('thingMarked')}
    ${viewerFunction('otherWalksCopy')}
    return { markedThing, thingMarked, goTo: (room) => { homePicked = room } }`,
  )(() => ({ manifest: { scanId: 's-new' } }), source && {node: source}) as { markedThing(label: object): THREE.Object3D | undefined, thingMarked(target: THREE.Object3D): boolean, goTo(room: string | null): void }
  const desk = view(true)
  assert.equal(view(true, marker).thingMarked(marker), true, 'the second authorized endpoint also gets a visible mark')
  assert.equal(view(true, detected).thingMarked(marker), false, 'other objects are not part of this comparison')
  assert.equal(desk.markedThing({ object: marker }), marker)
  assert.equal(desk.markedThing({ object: detected }), undefined)
  assert.equal(desk.thingMarked(marker), false, 'the whole home shows its rooms\' names alone')
  desk.goTo('kitchen')
  assert.equal(desk.thingMarked(marker), true)
  // The phone's 3D view marks every chip it has, as it did.
  assert.equal(view(false).markedThing({ object: detected }), detected)
  // updateLabels hides the chip of a thing the editor doesn't mark, and draws the rest as marks.
  const update = viewerFunction('updateLabels')
  assert.match(update, /^ *const thing = DESK_ON \? markedThing\(label\) : undefined\n *if \(!isLabelVisible\(label\) \|\| \(ROOM_VIEW_ON && !label\.room\) \|\| \(thing && !thingMarked\(thing\)\)\) \{$/m)
  assert.match(viewerFunction('drawRoomMarks'), /label\.el\.classList\.toggle\('is-picked', markedThing\(label\) === picked\)/)
})

test('the marks are named again when a room is picked or what shows changes', () => {
  const deskRoomScans = new Set<string>()
  const pickRoom = new Function('deskRoomScans', 'world', 'scanLinedUp', 'NO_ROOM_ID', `
    const HOME_VIEW_ON = false, homeLabels = [], roomView = null, loadedScans = new Map(), editorCompanion = undefined
    let homePicked = null, marksStale = false, deskOtherCopies = new Set()
    const viewRooms = () => [{ room: { id: 'kitchen' }, scanIds: ['s-new', 's-old'] }]
    const dimHomePoints = () => {}, showRoomHere = () => {}
    ${viewerFunction('roomStandsOn')}
    ${viewerFunction('roomMarksOn')}
    ${viewerFunction('someLinedUp')}
    ${viewerFunction('markRoomScans')}
    ${viewerFunction('otherWalksCopies')}
    ${viewerFunction('pickHomeRoom')}
    return (id) => { marksStale = false; pickHomeRoom(id); return marksStale }`,
  )(deskRoomScans, { scans: [{ scanId: 's-new' }, { scanId: 's-old' }] }, () => false, NO_ROOM_ID) as (id: string | null) => boolean
  assert.equal(pickRoom('kitchen'), true)
  assert.deepEqual([...deskRoomScans], ['s-new', 's-old'], 'neither walk is lined up, so both are the kitchen\'s')
  assert.equal(pickRoom(null), true)
  assert.deepEqual([...deskRoomScans], [])
  // Show, Find a thing and a thing taken out or put back all go through applyLayerVisibility.
  assert.match(viewerFunction('applyLayerVisibility'), /^function applyLayerVisibility\(\) *\{\n(?: *\/\/.*\n)* *marksStale = true\n/)
})

// ─── Framing ─────────────────────────────────────────────────────────────────

/** deskReady over a place with rooms: each call is one load of `place`, and says whether the whole place was framed. */
function loads(homeLabels: unknown[] = [{ id: 'kitchen' }]) {
  let place = 'p1'
  let framed = false
  const ready = new Function('homeLabels', 'activeProject', 'goToRoom', `
    const DESK_ON = true, query = new URLSearchParams('?scan=s1')
    let requestedRoomId = null, homePicked = null, firstViewOf, deskLevels = new Map()
    const pickedPage = () => null
    const refreshPanel = () => {}, panelState = () => ({ floors: [], rooms: [] }), showFloor = () => {}, newestFloor = () => null
    const drawHomeLabels = () => {}, onResize = () => {}, glide = { finish() {} }, viewSlide = { finish() {} }
    const world = null, loadedScans = new Map(), scansBox = () => null, lookAt = () => {}
    let activeProjectId
    ${viewerFunction('initialFloor')}
    ${viewerFunction('deskReady')}
    return (scanFramed) => { activeProjectId = activeProject(); deskReady(null, scanFramed) }`,
  )(homeLabels, () => place, (id: string | null) => { if (id === null) framed = true }) as (scanFramed: boolean) => void
  return (to: string, scanFramed = false): boolean => {
    place = to
    framed = false
    ready(scanFramed)
    return framed
  }
}

test('a place is framed whole when it opens, and a scan that comes or goes leaves the view where it is', () => {
  const load = loads()
  // The first address named a scan of this place, which the load framed.
  assert.equal(load('p1', true), false)
  assert.equal(load('p1'), false, 'a scan arrived')
  // The next place opens whole, though the first address named a scan.
  assert.equal(load('p2'), true)
  assert.equal(load('p2'), false)
  assert.equal(load('p1'), true)
  // A scan picked while the next place loaded was framed by the load and stays: the place isn't framed whole over it.
  assert.equal(load('p3', true), false)
  // The load says whether the address named a scan of the place it loaded, or something was picked while it loaded.
  assert.match(VIEWER, /^ *const pickedMeanwhile = Boolean\(selectedScanId \|\| selectedTransformTarget\)\n *if \(pickedMeanwhile\) keepSelection\(/m)
  assert.match(VIEWER, /^ *deskReady\(kept, asked \|\| pickedMeanwhile\)$/m)
})

test('a place whose scans are in no room opens whole too', () => {
  const load = loads([])
  assert.equal(load('p1'), true)
  assert.equal(load('p1'), false)
})

/**
 * The editor while a place with a Living room and a Bedroom opens, on the room the address names if it does. `go` is a
 * press on a room's row, and `ready` the end of the load: the scans are in and the newest, the Living room's, is picked.
 */
function opens(address: string | null) {
  return new Function('requestedRoomId', `
    const DESK_ON = true, scanChoice = 'all', world = null, loadedScans = new Map(), activeProjectId = 'p1'
    const rooms = ['living', 'bedroom'].map((id) => ({ id, floor: null }))
    let homePicked = null, panelTab = 'rooms', picked = null, openedRow = null, firstViewOf, drawn = [], scan = null, view = null
    const panelState = () => ({ rooms, floors: [] }), deskRooms = () => drawn, pickHomeRoom = (id) => { homePicked = id }
    const selectScan = (id) => { scan = id }, lookAt = (box) => { view = box }
    const placeBox = () => 'the whole place', roomStandsOn = (ids) => ids, scansBox = (ids) => ids.join()
    const doing = null, selectedScanId = null, pickedThing = () => null
    const photoInventory = { openPhoto: null, close() { this.openPhoto = null } }
    const endMove = () => {}, placeHistory = { visitRoom() {} }, panels = { letGo() {} }
    const switchSidebarTab = () => {}, refreshPanel = () => {}, initialFloor = () => null, showFloor = () => {}, onResize = () => {}
    const glide = { finish() {} }, viewSlide = { finish() {} }
    ${viewerFunction('goToRoom')}
    ${viewerFunction('pickedPage')}
    ${viewerFunction('deskReady')}
    return {
      go: (id) => goToRoom(id),
      settings() { picked = 'place' },
      photo() { photoInventory.openPhoto = {} },
      page: () => pickedPage(),
      ready() {
        drawn = rooms.map((room) => ({ room, scanIds: ['s-' + room.id] }))
        selectScan('s-living')
        deskReady(null, false)
        return { room: homePicked, scan, view }
      },
    }`,
  )(address) as { go(id: string | null): void, settings(): void, photo(): void, page(): string | null, ready(): { room: string | null, scan: string | null, view: string | null } }
}

test('a room opened while the scans are on their way stays open, and the view goes to it once they are in', () => {
  const editor = opens(null)
  editor.go('bedroom')
  assert.deepEqual(editor.ready(), { room: 'bedroom', scan: 's-bedroom', view: 's-bedroom' })
  assert.deepEqual(opens(null).ready(), { room: null, scan: 's-living', view: 'the whole place' }, 'none was opened')
})

test('the room the address names is gone to, unless somebody went somewhere while the scans were on their way', () => {
  assert.deepEqual(opens('living').ready(), { room: 'living', scan: 's-living', view: 's-living' })
  const other = opens('living')
  other.go('bedroom')
  assert.deepEqual(other.ready(), { room: 'bedroom', scan: 's-bedroom', view: 's-bedroom' })
  // Into a room and out of it again.
  const whole = opens('living')
  whole.go('bedroom')
  whole.go(null)
  assert.equal(whole.ready().room, null)
})

test('Place settings or a photo opened while the scans are on their way stays open, over the view they get', () => {
  for (const [address, view] of [[null, 'the whole place'], ['bedroom', 's-bedroom']] as const) {
    const settings = opens(address)
    settings.settings()
    assert.equal(settings.ready().view, view)
    assert.equal(settings.page(), 'place')
    const photo = opens(address)
    photo.photo()
    assert.equal(photo.ready().view, view)
    assert.equal(photo.page(), 'photo')
    // Going to a room afterwards closes them, as it did.
    settings.go('living')
    photo.go('living')
    assert.deepEqual([settings.page(), photo.page()], [null, null])
  }
})

/** One line of viewer.ts, types stripped. */
function viewerLine(head: string): string {
  const from = VIEWER.indexOf(`\n${head}`)
  assert.notEqual(from, -1, `viewer.ts has ${head}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n', from + 1)))
}

/** The editor's openPlace, with the layers as the page starts them and the last place's switches and look. */
function placeSwitch(explore = false) {
  const body = new Set(['room-view-no-names'])
  const opened = new Function('LAYER_ORDER', 'LAYERS_HIDDEN_BY_DEFAULT', 'document', `
    const DESK_ON = true, EXPLORE_ON = ${explore}
    ${viewerLine('const DESK_HIDDEN')}
    ${viewerFunction('layerStartsOn')}
    const globalLayerVisible = Object.fromEntries(LAYER_ORDER.map((type) => [type, layerStartsOn(type)]))
    let scanChoice = 'all', deskFloor = null, activeProjectId = 'p1', requestedRoomId, homePicked, followsNewestScan, selectedScanId
    let scanToPickAgain, selectedTransformTarget, picked, shapesChosen = false, depthChosen = true, lookAsked = 'photoReal', look = 'photoReal', floor = false
    const drawLook = (to) => { look = to }, drawFloor = (on) => { floor = on }
    const tickedScans = new Set(), moveMode = null, geoMap = { close() {} }, letGoOfMove = () => {}, loadWorldProject = () => {}
    const setLayerVisible = (type, on) => { globalLayerVisible[type] = on }
    // The place switched to is named at once and lists nothing of the one left (docs/factory/31-editor-opening/0001).
    const knownProjects = [{ projectId: 'p2', name: 'Lake cabin' }], said = {}, findBox = null, refreshPanel = () => {}
    let currentProject = { projectId: 'p1', name: 'Maple House' }, placeRead = 'p1'
    const homePanelHost = { placeName: () => currentProject?.name ?? 'Home' }
    const setText = (id, text) => { said[id] = text }
    ${viewerFunction('openPlace')}
    return { openPlace, layers: globalLayerVisible, view: () => ({ shapesChosen, look, lookAsked, floor }), said, read: () => placeRead }`,
  )(LAYER_ORDER, LAYERS_HIDDEN_BY_DEFAULT, { body: { classList: { remove: (name: string) => body.delete(name) } } }) as
    { openPlace(projectId: string): void, layers: Record<string, boolean>, view(): { shapesChosen: boolean | null, look: string, lookAsked: string, floor: boolean }, said: Record<string, string>, read(): string | null }
  // What the last place had: its photos' positions and LiDAR on, its path, shapes, marks and names off.
  for (const type of ['cameraFrustums', 'rgbFrames', 'depth']) opened.layers[type] = true
  for (const type of ['cameraPath', 'detections', 'anchor', 'labels']) opened.layers[type] = false
  opened.openPlace('p2')
  return { layers: opened.layers, namesOff: body.has('room-view-no-names'), view: opened.view(), named: opened.said['toolbar-project-name'], read: opened.read() }
}

test('each place opens on its outlines and names, whatever the last one had switched on or off', () => {
  const { layers, namesOff, view, named, read } = placeSwitch()
  const on = LAYER_ORDER.filter((type) => layers[type])
  assert.deepEqual(LAYER_ORDER.filter((type) => !on.includes(type)).sort(), ['cameraFrustums', 'depth', 'rgbFrames', 'semanticMasks', 'splat4d'],
    'the photos, the raw LiDAR, masks and a person in 4D are what starts off')
  assert.equal(namesOff, false, 'the things have their names')
  assert.deepEqual(view, { shapesChosen: null, look: 'outlines', lookAsked: 'outlines', floor: true })
  // The bar names the place picked while it opens. The panel waits for its record rather than list the last one's rooms.
  assert.deepEqual([named, read], ['Lake cabin', null])
  // The grid is part of the floor.
  assert.match(viewerFunction('initWorldScene'), /grid\.visible = DESK_ON \? floorOn : groundGrid\?\.visible \?\? true/)
})

test('a curated gallery opens every place without the capture rig, the next one too', () => {
  const { layers } = placeSwitch(true)
  assert.deepEqual([layers['cameraPath'], layers['cameraFrustums'], layers['labels']], [false, false, true])
  // The page starts from the same rule, with nothing laid over it.
  assert.match(VIEWER, /\nconst EXPLORE_ON = explorePath\(/)
  assert.doesNotMatch(VIEWER, /globalLayerVisible\.camera\w+ = false/)
})

test('the things\' shapes follow the look until somebody switches them', () => {
  const at = (mode: string, shapesChosen: boolean | null, labels = true) => {
    const drawn = { labels, detections: false }
    new Function('globalLayerVisible', 'editor', 'shapesChosen', 'setLayerVisible', `${viewerFunction('drawShapes')}drawShapes()`)(
      drawn, { mode }, shapesChosen, (type: 'detections', on: boolean) => { drawn[type] = on })
    return drawn.detections
  }
  assert.deepEqual(['wireframe', 'semantic', 'solid'].map((mode) => at(mode, null)), [true, true, false], 'a box over dots or a splat would hide what it is of')
  assert.deepEqual([at('solid', true), at('wireframe', false)], [true, false])
  assert.equal(at('wireframe', true, false), false, 'Things off takes their shapes too')
})

// ─── Picking ─────────────────────────────────────────────────────────────────

test('a mark opened while a thing is being moved picks nothing, as a click on the view does', () => {
  const picks: string[] = []
  const marks = (desk: boolean) => new Function('pickFromView', `
    const DESK_ON = ${desk}
    let doing = null, roomView = ${desk ? 'null' : '{ isPlacing: false, isMoving: false }'}
    ${viewerFunction('openRoomThing')}
    return { open: openRoomThing, move: (on) => { if (roomView) roomView.isMoving = on; else doing = on ? { kind: 'move' } : null } }`,
  )((target: THREE.Object3D) => picks.push(target.name)) as { open(label: object): void, move(on: boolean): void }
  const sofa = new THREE.Group()
  sofa.name = 'sofa'
  for (const view of [marks(true), marks(false)]) {
    view.move(true)
    view.open({ object: sofa, target: sofa })
    view.move(false)
    view.open({ object: sofa, target: sofa })
  }
  assert.deepEqual(picks, ['sofa', 'sofa'], 'once in the editor and once on the phone, after the move')
  // The view's own click has the same guard.
  assert.match(VIEWER, /^ *if \(roomView\?\.isMoving \|\| doing\) return$/m)
})
