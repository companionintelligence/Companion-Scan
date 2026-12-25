/**
 * The Edit tab's Details form without its DOM (src/viewer/object-details.ts): units, source badges, the changed-fields
 * patch a Save posts, Revert, and Fill with AI (the describe call, a reply without attributes, what it may fill, and the
 * picture it describes when the scanner kept no crop: src/viewer/object-picture.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-editor-object-details.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { pictureHiddenNodes, scannedInView } from '../../../src/viewer/object-picture.ts'
import { createUserObjectMarker } from '../../../src/viewer/object-edits.ts'
import { createMediumPolyAsset } from '../../../src/viewer/assets.ts'
import { scenePlanesGroup } from '../../../src/export/scene-gltf.ts'
import type { ScanProvenance } from '../../../src/shared/provenance.ts'
import type { ScenePlane } from '../../../src/world/types.ts'
import {
  DETAILS_FIELDS,
  describeFill,
  describeIsEmpty,
  describeObject,
  detailsSave,
  detailsValuesFrom,
  fieldBadge,
  fieldRevertable,
  formatComposition,
  inputUnitLabel,
  parseDescribeReply,
  revertPatch,
  type DetailsCurrent,
  type DetailsInputId,
} from '../../../src/viewer/object-details.ts'
import { cleanFactsPatch } from '../../../src/shared/object-facts.ts'

const field = (id: string) => DETAILS_FIELDS.find((f) => f.id === id)!

const current: DetailsCurrent = {
  facts: { name: 'grey sofa', colors: ['grey'], massG: 40000, lengthMm: 2100, widthMm: 900, heightMm: 850, composition: { fabric: 0.7, wood: 0.3 } },
  sources: { name: 'vision', colors: 'vision', massG: 'vision', lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured', composition: 'vision' },
  description: 'grey fabric sofa',
  descriptionSource: 'vision',
}

test('values are shown in the unit set picked: cm, kg and L, or in, lb and fl oz', () => {
  const metric = detailsValuesFrom(current.facts, current.description, 'metric')
  assert.equal(metric.length, '210')
  assert.equal(metric.width, '90')
  assert.equal(metric.mass, '40')
  assert.equal(metric.colors, 'grey')
  assert.equal(metric.composition, '70% fabric, 30% wood')
  assert.equal(metric.description, 'grey fabric sofa')
  const imperial = detailsValuesFrom(current.facts, current.description, 'imperial')
  assert.equal(imperial.length, '82.68')
  assert.equal(imperial.mass, '88.185')
  assert.equal(inputUnitLabel('length', 'imperial'), 'in')
  assert.equal(inputUnitLabel('capacity', 'metric'), 'L')
  assert.equal(inputUnitLabel('name', 'metric'), '')
})

test('each row\'s badge is its strongest source, and only a person\'s value can be reverted', () => {
  assert.equal(fieldBadge(field('dimensions'), current.facts, current.sources), 'measured')
  assert.equal(fieldBadge(field('mass'), current.facts, current.sources), 'AI')
  assert.equal(fieldBadge(field('brand'), current.facts, current.sources), '')
  assert.equal(fieldBadge(field('description'), current.facts, current.sources, 'vision', true), 'AI')
  assert.equal(fieldBadge(field('dimensions'), current.facts, { ...current.sources, heightMm: 'user' }), 'you')
  assert.equal(fieldRevertable(field('mass'), current.sources), false)
  assert.equal(fieldRevertable(field('mass'), { ...current.sources, massG: 'user' }), true)
  assert.deepEqual(revertPatch(field('dimensions'), { ...current.sources, widthMm: 'user', heightMm: 'user' }), { facts: { widthMm: null, heightMm: null } })
  assert.deepEqual(revertPatch(field('description'), {}, 'user'), { description: null })
  assert.deepEqual(revertPatch(field('mass'), current.sources), {})
})

test('a Save posts only the inputs a person changed, in canonical units', () => {
  const values = detailsValuesFrom(current.facts, current.description, 'metric')
  values.mass = '35.5'
  values.brand = 'Ikea'
  values.colors = 'Grey, Blue'
  const save = detailsSave(new Set<DetailsInputId>(['mass', 'brand', 'colors']), values, 'metric', current)
  assert.deepEqual(save.problems, [])
  assert.deepEqual(save.facts, { brand: 'Ikea', colors: ['grey', 'blue'], massG: 35500 })
  assert.equal(save.description, undefined)
  assert.equal(cleanFactsPatch(save.facts).problem, undefined, 'the server\'s own check takes it')
})

test('an untouched value shown rounded in inches is never posted', () => {
  const values = detailsValuesFrom(current.facts, current.description, 'imperial')
  values.height = '40'
  const save = detailsSave(new Set<DetailsInputId>(['height']), values, 'imperial', current)
  assert.deepEqual(save.facts, { heightMm: 1016 }, 'only the height the person typed, not a re-rounded length or width')
})

test('retyping the current value posts nothing, and a changed description is posted as text', () => {
  const values = detailsValuesFrom(current.facts, current.description, 'metric')
  values.description = '  grey   fabric sofa, two seats '
  const save = detailsSave(new Set<DetailsInputId>(['mass', 'description']), values, 'metric', current)
  assert.equal(save.facts, undefined)
  assert.equal(save.description, 'grey fabric sofa, two seats')
})

test('emptying a person\'s value posts a null; emptying the scan\'s value posts nothing and says so', () => {
  const mine: DetailsCurrent = { ...current, sources: { ...current.sources, massG: 'user' }, descriptionSource: 'user' }
  const values = detailsValuesFrom(mine.facts, mine.description, 'metric')
  values.mass = ''
  values.description = ''
  values.colors = ''
  const save = detailsSave(new Set<DetailsInputId>(['mass', 'description', 'colors']), values, 'metric', mine)
  assert.deepEqual(save.facts, { massG: null })
  assert.equal(save.description, null)
  assert.deepEqual(save.kept, ['Colours'])
})

test('unreadable inputs are problems, and nothing else is checked as saved', () => {
  const values = detailsValuesFrom({}, undefined, 'metric')
  values.mass = '-3'
  values.composition = 'mostly wood'
  values.colorHex = 'teal'
  values.currency = 'dollars'
  values.value = '12'
  const save = detailsSave(new Set<DetailsInputId>(['mass', 'composition', 'colorHex', 'currency', 'value']), values, 'metric', { facts: {}, sources: {} })
  assert.equal(save.problems.length, 4)
  assert.match(save.problems.join(' '), /Mass must be a number above 0/)
  assert.match(save.problems.join(' '), /Composition reads like/)
})

test('composition is read from percentages into fractions, and shown back as percentages', () => {
  const values = detailsValuesFrom({}, undefined, 'metric')
  values.composition = '80% wood, 20% steel'
  const save = detailsSave(new Set<DetailsInputId>(['composition']), values, 'metric', { facts: {}, sources: {} })
  assert.deepEqual(save.facts, { composition: { wood: 0.8, steel: 0.2 } })
  assert.equal(formatComposition({ wood: 0.8, steel: 0.2 }), '80% wood, 20% steel')
})

// ─── Fill with AI ───────────────────────────────────────────────────────────

const DESCRIBE_REPLY = [{
  label: 'sofa',
  bbox: [0, 0, 1, 1],
  confidence: 0.83,
  description: 'Three-seat sofa in grey fabric with wooden legs',
  attributes: {
    name: 'Grey three-seat sofa',
    brand: 'Ikea',
    colors: ['grey', 'brown'],
    materials: 'fabric and wood',
    dimensions: '220 x 95 x 80 cm',
    mass: '45 kg',
    condition: 'good',
    estimatedValue: '$400',
  },
}]

test('a describe reply is read through the scanner\'s fact rules', () => {
  const result = parseDescribeReply(DESCRIBE_REPLY)!
  assert.equal(result.label, 'sofa')
  assert.equal(result.description, 'Three-seat sofa in grey fabric with wooden legs')
  assert.deepEqual(result.facts, {
    name: 'Grey three-seat sofa', brand: 'Ikea', condition: 'good', colors: ['grey', 'brown'], materials: ['fabric', 'wood'],
    lengthMm: 2200, widthMm: 950, heightMm: 800, massG: 45000, estimatedValue: 400, currency: 'USD',
  })
})

test('a reply without attributes is read gracefully: no facts, and the stock description is dropped', () => {
  const bare = parseDescribeReply([{ label: 'lamp', bbox: [0, 0, 1, 1], confidence: 0.7, description: 'A lamp' }])!
  assert.deepEqual(bare.facts, {})
  assert.equal(bare.description, undefined)
  assert.equal(describeIsEmpty(bare), true)
  assert.equal(parseDescribeReply([]), null)
  assert.equal(parseDescribeReply('nonsense'), null)
  assert.deepEqual(parseDescribeReply({ detections: [{ label: 'cup', description: 'white mug' }] })?.description, 'white mug')
})

test('Fill with AI fills only empty and AI-sourced inputs, never a person\'s or a measured value', () => {
  const result = parseDescribeReply(DESCRIBE_REPLY)!
  const mine: DetailsCurrent = { ...current, sources: { ...current.sources, name: 'user' } }
  const fill = describeFill(result, mine, 'metric')
  assert.ok(!fill.filled.includes('name'), 'the person\'s name stays')
  assert.ok(!fill.filled.includes('length') && !fill.filled.includes('width') && !fill.filled.includes('height'), 'the measured size stays')
  for (const input of ['brand', 'colors', 'materials', 'mass', 'condition', 'value', 'currency', 'description'] as const) {
    assert.ok(fill.filled.includes(input), `${input} is filled`)
  }
  assert.equal(fill.values.mass, '45')
  assert.equal(fill.values.colors, 'grey, brown')
  // A Save of the filled inputs posts them as the person's: they reviewed them.
  const values = { ...detailsValuesFrom(mine.facts, mine.description, 'metric'), ...fill.values }
  const save = detailsSave(new Set(fill.filled), values, 'metric', mine)
  assert.deepEqual(save.problems, [])
  assert.equal(save.facts?.massG, 45000)
  assert.equal(save.facts?.brand, 'Ikea')
  assert.equal(save.description, 'Three-seat sofa in grey fabric with wooden legs')
})

test('Fill with AI leaves a person\'s description alone', () => {
  const fill = describeFill(parseDescribeReply(DESCRIBE_REPLY)!, { ...current, description: 'mine', descriptionSource: 'user' }, 'metric')
  assert.ok(!fill.filled.includes('description'))
})

test('Fill with AI leaves what a person typed and has not saved yet, in any row', () => {
  const typed = new Set<DetailsInputId>(['brand', 'description', 'mass'])
  const fill = describeFill(parseDescribeReply(DESCRIBE_REPLY)!, current, 'metric', typed)
  for (const input of typed) {
    assert.ok(!fill.filled.includes(input), `${input} keeps what was typed`)
    assert.equal(fill.values[input], undefined)
  }
  assert.ok(fill.filled.includes('colors') && fill.filled.includes('condition'), 'the rows nobody typed in are still filled')
})

// ─── Fill with AI's picture without a crop (src/viewer/object-picture.ts) ───

const PROVENANCE = { sessionId: null, capturedAt: '2026-11-28T10:00:00.000Z' } as unknown as ScanProvenance

/** A room plane as the scanner's export writes it (scene-gltf.ts): its pose, and its polygon in its own x, z. */
function roomPlane(id: string, tag: string, position: [number, number, number], normal: [number, number, number], half: [number, number]): ScenePlane {
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...normal))
  const [hx, hz] = half
  return {
    id, semanticLabel: tag, rawSemanticLabel: tag, orientation: normal[1] === 0 ? 'vertical' : 'horizontal',
    pose: { position: { x: position[0], y: position[1], z: position[2] }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } },
    polygon: [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]], outline: [], areaM2: 4 * hx * hz, source: 'webxr',
  } as ScenePlane
}

/** A detection as the editor draws it (upgradeSemanticMeshes): an LOD of the scanned box and the stock proxy. */
function drawnDetection(label: string, at: [number, number, number]): THREE.LOD {
  const lod = new THREE.LOD()
  lod.userData = { label, objectId: `scan-a:${label}_001:lod`, objectType: 'detection' }
  lod.position.set(...at)
  lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(1, 0.8, 0.6), new THREE.MeshBasicMaterial({ color: 0x4fc3f7 })), 8)
  const medium = createMediumPolyAsset(label)
  medium.userData = lod.userData
  lod.addLevel(medium, 4)
  return lod
}

/** A Unity Quest scan in the editor: room planes, a detection with no crop, a hand-added marker, and no points. */
function questScan(): { scene: THREE.Scene; root: THREE.Group; sofa: THREE.LOD; marker: THREE.Mesh; planes: THREE.Group } {
  const scene = new THREE.Scene()
  const root = new THREE.Group()
  const planes = scenePlanesGroup([
    roomPlane('floor', 'floor', [0, 0, 0], [0, 1, 0], [2, 2]),
    roomPlane('wall-near', 'wall', [0, 1.3, 2], [0, 0, -1], [2, 1.3]),
  ], PROVENANCE)!
  const sofa = drawnDetection('sofa', [0, 0.4, 0])
  const marker = createUserObjectMarker({ targetId: 'scan-a:user-1', scanId: 'scan-a', label: 'mug', position: { x: 1, y: 0, z: 1 }, patchId: 'p', createdAt: '' })
  root.add(planes, sofa, marker)
  scene.add(root)
  return { scene, root, sofa, marker, planes }
}

/** The shot Fill with AI takes of an object: framed on it, from above and to one side. */
function shotOf(target: THREE.Vector3): THREE.PerspectiveCamera {
  const shot = new THREE.PerspectiveCamera(50, 1.5, 0.01, 500)
  shot.position.copy(target).add(new THREE.Vector3(1.2, 1.2, 1.6))
  shot.lookAt(target)
  shot.updateMatrixWorld(true)
  return shot
}

function withHidden<T>(nodes: THREE.Object3D[], fn: () => T): T {
  const was = nodes.map((node) => node.visible)
  for (const node of nodes) node.visible = false
  try {
    return fn()
  } finally {
    nodes.forEach((node, i) => { node.visible = was[i]! })
  }
}

test('a picture leaves out the editor\'s own geometry: every object\'s nodes and the room\'s planes and meshes', () => {
  const { root, sofa, marker, planes } = questScan()
  // An optimized GLB's labelled node, above its LOD, goes too: it holds the box's wireframe.
  const outer = new THREE.Group()
  outer.userData = { label: 'chair', objectId: 'chair_001', objectType: 'detection' }
  const chairLod = drawnDetection('chair', [0, 0, 0])
  outer.add(chairLod)
  root.add(outer)
  const meshes = new THREE.Group()
  const roomMesh = new THREE.Mesh(new THREE.BoxGeometry(4, 2.6, 4), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  roomMesh.userData = { type: 'xr_mesh', semanticLabel: null }
  meshes.add(roomMesh)
  root.add(meshes)
  const hidden = new Set(pictureHiddenNodes([root]))
  for (const node of [sofa, marker, chairLod, outer, roomMesh, ...planes.children]) assert.ok(hidden.has(node), `${node.name || node.type} is left out`)
  assert.ok(!hidden.has(root) && !hidden.has(planes) && !hidden.has(meshes), 'the groups that hold them stay drawn')
})

test('with no point cloud, splat or coloured mesh in the shot, there is no picture to describe', () => {
  const { scene, root, sofa } = questScan()
  const shot = shotOf(sofa.getWorldPosition(new THREE.Vector3()))
  // The stock proxy and the room planes are drawn, but they are the editor's, not the scan's.
  assert.equal(withHidden(pictureHiddenNodes([root]), () => scannedInView(scene, shot)), false)
})

test('a point cloud, a mesh with the capture\'s colours or a drawn splat around the object is a picture', () => {
  const { scene, root, sofa } = questScan()
  const shot = shotOf(sofa.getWorldPosition(new THREE.Vector3()))
  const hide = () => pictureHiddenNodes([root])

  const cloud = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0.2, 0.1, 0.1, -0.3, 0.5, 0, 0, 0.9, -0.2], 3)))
  root.add(cloud)
  assert.equal(withHidden(hide(), () => scannedInView(scene, shot)), true, 'the points around the sofa')
  cloud.position.set(0, 0, 40)
  assert.equal(withHidden(hide(), () => scannedInView(scene, shot)), false, 'points far behind the shot are not in it')
  cloud.removeFromParent()

  const plain = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x00bcd4 }))
  root.add(plain)
  assert.equal(withHidden(hide(), () => scannedInView(scene, shot)), false, 'a plain-coloured mesh is not the capture')
  const coloured = new THREE.BoxGeometry(0.5, 0.5, 0.5)
  coloured.setAttribute('color', new THREE.Float32BufferAttribute(new Array(coloured.getAttribute('position').count * 3).fill(0.5), 3))
  plain.geometry = coloured
  assert.equal(withHidden(hide(), () => scannedInView(scene, shot)), true, 'a mesh with colours per vertex is')
  plain.removeFromParent()

  const splat = new THREE.Object3D()
  root.add(splat)
  assert.equal(withHidden(hide(), () => scannedInView(scene, shot, [splat])), true, 'a drawn splat')
  splat.visible = false
  assert.equal(withHidden(hide(), () => scannedInView(scene, shot, [splat])), false, 'a hidden splat is not')
})

/** The words of the module itself. The editor hands in the ones that ask a login first (editor_hub_login.test.ts). */
const asSaid = async (_status: number, words: string): Promise<string> => words

test('the describe call posts the picture with mode=describe and the label, and reads the answer', async () => {
  let posted: FormData | null = null
  let postedUrl = ''
  const outcome = await describeObject(new Blob(['jpeg'], { type: 'image/jpeg' }), ' sofa ', '/infer?token=t', asSaid, async (url, init) => {
    postedUrl = url
    posted = init.body as FormData
    return new Response(JSON.stringify(DESCRIBE_REPLY), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  assert.equal(postedUrl, '/infer?token=t')
  assert.equal(posted!.get('mode'), 'describe')
  assert.equal(posted!.get('label'), 'sofa')
  assert.ok(posted!.get('image') instanceof Blob)
  assert.equal(outcome.ok, true)
  if (outcome.ok) assert.equal(outcome.result.facts.brand, 'Ikea')
})

test('the describe call says why it has nothing: model loading, a timeout, no server, an empty reply', async () => {
  const image = new Blob(['jpeg'])
  const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const loading = await describeObject(image, 'lamp', '/infer', asSaid, answer(503, { error: 'loading', code: 'model-loading' }))
  assert.equal(loading.ok, false)
  if (!loading.ok) assert.match(loading.message, /still loading/)
  const slow = await describeObject(image, 'lamp', '/infer', asSaid, answer(504, { error: 'timeout', code: 'timeout' }))
  if (!slow.ok) assert.match(slow.message, /took too long/)
  const offline = await describeObject(image, 'lamp', '/infer', asSaid, async () => { throw new TypeError('Failed to fetch') })
  if (!offline.ok) assert.match(offline.message, /Could not reach the server/)
  const empty = await describeObject(image, 'lamp', '/infer', asSaid, answer(200, []))
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.match(empty.message, /no object/)
  const old = await describeObject(image, 'lamp', '/infer', asSaid, answer(400, { error: 'Unknown mode' }))
  if (!old.ok) assert.match(old.message, /400: Unknown mode/)
})
