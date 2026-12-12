/**
 * Patch replay in the Spatial Editor: what the patch log says a person set on an object (src/shared/thing_tags.ts),
 * and how it lands on the object's node (src/viewer/object-edits.ts).
 *
 *  - facts, description, category and notes resolve per field; a `null` takes a person's value back out, so the object
 *    shows its scan's value again (the details form's Revert);
 *  - a create patch adds an object by hand, drawn as a marker in a detection's shape;
 *  - a save posts only the fields that changed (the label freeze: a tag chip used to post the label as well);
 *  - an object is one node whatever the GLB's shape, and hiding it hides all of it;
 *  - an old patch that named the labelled node of an optimized GLB folds with its LOD's patches, and its move stays on
 *    the node it named.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-editor-patch-replay.test.ts
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {
  isUserObjectTargetId,
  objectKey,
  resolveEdits,
  userObjectsForScan,
  userObjectTargetId,
} from '../../../src/shared/thing_tags.ts'
import {
  applyObjectFields,
  applyResolvedTag,
  baseOf,
  createUserObjectMarker,
  editTargetPatches,
  isUserObject,
  nodeFacts,
  objectFieldsBody,
  objectHidden,
  objectNodesOf,
  PendingObjectFields,
  resolveEditTarget,
  setObjectHidden,
} from '../../../src/viewer/object-edits.ts'
import { applyFactsPatch } from '../../../src/shared/object-facts.ts'
import type { EditPatch, Thing, ThingObservation } from '../../../src/world/types.ts'

function patch(input: Partial<EditPatch> & Record<string, unknown>): EditPatch {
  return {
    patchId: 'p',
    worldId: 'world-a',
    targetId: 'scan-a:chair_001:lod',
    scope: 'object',
    scanId: 'scan-a',
    createdAt: '2026-11-28T10:00:00.000Z',
    ...input,
  } as EditPatch
}

/** The tags of one scan's objects, asked by any id an object goes by. */
const resolve = (patches: EditPatch[], scanId = 'scan-a', things: Thing[] = [], observations: ThingObservation[] = []) => {
  const { objects } = resolveEdits({ things, thingObservations: observations, editPatches: patches }, [{ scanId, filename: `${scanId}.glb` }])
  return { get: (targetId: string) => objects.get(objectKey(scanId, targetId))?.tag }
}

// ─── thing_tags: facts, description, clears ─────────────────────────────────

test('facts resolve key by key, later patches win, and a null takes a key back out', () => {
  const tags = resolve([
    patch({ patchId: 'one', facts: { massG: 12000, colors: ['grey'] } }),
    patch({ patchId: 'two', facts: { colors: ['blue', 'grey'] } }),
    patch({ patchId: 'three', facts: { massG: null } }),
  ])
  assert.deepEqual(tags.get('scan-a:chair_001:lod')?.facts, { colors: ['blue', 'grey'] })
})

test('a facts patch whose every key was taken back leaves no facts at all', () => {
  const tags = resolve([
    patch({ patchId: 'one', facts: { massG: 12000 } }),
    patch({ patchId: 'two', facts: { massG: null } }),
  ])
  assert.equal(tags.get('scan-a:chair_001:lod')?.facts, undefined)
})

test('unknown fact keys in a patch are ignored', () => {
  const tags = resolve([patch({ facts: { massG: 500, sparkle: 'yes' } as unknown as EditPatch['facts'] })])
  assert.deepEqual(tags.get('scan-a:chair_001:lod')?.facts, { massG: 500 })
})

test('a description is set, kept by an empty string, and cleared by null', () => {
  assert.equal(resolve([patch({ description: 'grey fabric, two seats' })]).get('scan-a:chair_001:lod')?.description, 'grey fabric, two seats')
  assert.equal(resolve([
    patch({ patchId: 'one', description: 'grey fabric' }),
    patch({ patchId: 'two', description: '' }),
  ]).get('scan-a:chair_001:lod')?.description, 'grey fabric')
  assert.equal(resolve([
    patch({ patchId: 'one', description: 'grey fabric' }),
    patch({ patchId: 'two', description: null }),
  ]).get('scan-a:chair_001:lod')?.description, undefined)
})

test('category and notes clear on null, as the label does', () => {
  const tags = resolve([
    patch({ patchId: 'one', category: 'sofa', notes: 'by the window', label: 'couch' }),
    patch({ patchId: 'two', category: null, notes: null } as Record<string, unknown>),
  ])
  assert.deepEqual(tags.get('scan-a:chair_001:lod'), { label: 'couch' })
})

test('a thing-scoped facts patch reaches the Thing\'s observation in another scan', () => {
  const thing = { thingId: 'thing-chair', worldId: 'w', canonicalLabel: 'chair', representativeTargetId: 'x', position: { x: 0, y: 0, z: 0 }, firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-b', observationIds: [], createdAt: '', updatedAt: '', origin: 'matcher' } as Thing
  const observation = { observationId: 'o', thingId: 'thing-chair', scanId: 'scan-b', sessionId: 's', targetId: 'scan-b:chair_002:lod', label: 'chair', canonicalLabel: 'chair', confidence: 0.9, worldPos: { x: 0, y: 0, z: 0 }, observedAt: null, origin: 'matcher' } as ThingObservation
  const tags = resolve([patch({ scope: 'thing', targetId: 'thing-chair', facts: { brand: 'Ikea' } })], 'scan-b', [thing], [observation])
  assert.deepEqual(tags.get('scan-b:chair_002:lod')?.facts, { brand: 'Ikea' })
})

// ─── thing_tags: objects added by hand ──────────────────────────────────────

test('a user object id names its scan, and only that scan claims it', () => {
  const id = userObjectTargetId('scan-a', '1234')
  assert.equal(id, 'scan-a:user-1234')
  assert.equal(isUserObjectTargetId(id, 'scan-a'), true)
  assert.equal(isUserObjectTargetId(id, 'scan-b'), false)
  assert.equal(isUserObjectTargetId('scan-a:user-', 'scan-a'), false)
  assert.equal(isUserObjectTargetId('scan-a:chair_001:lod', 'scan-a'), false)
})

test('userObjectsForScan reads the creates of one scan, with a name and a finite position, first create winning', () => {
  const create = (targetId: string, extra: Record<string, unknown> = {}) => patch({
    patchId: `create-${targetId}`,
    targetId,
    label: 'cup',
    create: { kind: 'object', origin: 'user', placedFrom: 'editor-map' },
    transform: { position: { x: 1, y: 0.75, z: -2 } },
    ...extra,
  })
  const specs = userObjectsForScan([
    create('scan-a:user-1'),
    create('scan-a:user-1', { label: 'second create, ignored' }),
    create('scan-a:user-2', { label: '   ' }),
    create('scan-a:user-3', { transform: { position: { x: Number.NaN, y: 0, z: 0 } } }),
    create('scan-b:user-4', { scanId: 'scan-b' }),
    create('scan-a:user-5', { scope: 'thing' }),
    patch({ patchId: 'label-only', targetId: 'scan-a:user-1', label: 'mug' }),
  ], 'scan-a')
  assert.equal(specs.length, 1)
  assert.deepEqual(specs[0], {
    targetId: 'scan-a:user-1',
    scanId: 'scan-a',
    label: 'cup',
    position: { x: 1, y: 0.75, z: -2 },
    placedFrom: 'editor-map',
    patchId: 'create-scan-a:user-1',
    createdAt: '2026-11-28T10:00:00.000Z',
  })
})

// ─── object-edits: base, replay and live edits ──────────────────────────────

function detectionNode(extra: Record<string, unknown> = {}): THREE.Mesh {
  const node = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
  node.name = 'sofa_001'
  node.userData = {
    objectId: 'scan-a:sofa_001:lod',
    objectType: 'detection',
    label: 'sofa',
    tag: 'sofa',
    description: 'grey fabric sofa',
    facts: { colors: ['grey'], massG: 40000, lengthMm: 2100 },
    factSources: { colors: 'vision', massG: 'vision', lengthMm: 'measured' },
    reviewedByUser: false,
    ...extra,
  }
  return node
}

test('the scan\'s own values are kept once, before any edit, and a fact with no source counts as the vision model\'s', () => {
  const node = detectionNode({ factSources: { lengthMm: 'measured' } })
  const base = baseOf(node)
  assert.equal(base.label, 'sofa')
  assert.equal(base.tag, 'sofa')
  assert.equal(base.description, 'grey fabric sofa')
  assert.equal(base.descriptionSource, 'vision')
  assert.deepEqual(base.factSources, { colors: 'vision', massG: 'vision', lengthMm: 'measured' })
  applyObjectFields(node, { label: 'couch' })
  assert.equal(baseOf(node).label, 'sofa', 'the base is not rewritten by an edit')
})

test('a live edit sets a person\'s values, and a null puts the scan\'s value and source back', () => {
  const node = detectionNode()
  applyObjectFields(node, { label: 'couch', description: 'my couch', facts: { massG: 35000, brand: 'Ikea' } })
  const ud = node.userData
  assert.equal(ud['label'], 'couch')
  assert.equal(ud['labelSource'], 'user')
  assert.equal(ud['description'], 'my couch')
  assert.equal(ud['descriptionSource'], 'user')
  assert.deepEqual(nodeFacts(node).facts, { colors: ['grey'], massG: 35000, lengthMm: 2100, brand: 'Ikea' })
  assert.equal(nodeFacts(node).sources.massG, 'user')
  assert.equal(ud['reviewedByUser'], true)

  applyObjectFields(node, { label: null, description: null, facts: { massG: null, brand: null } })
  assert.equal(ud['label'], 'sofa')
  assert.equal(ud['labelSource'], undefined)
  assert.equal(ud['description'], 'grey fabric sofa')
  assert.equal(ud['descriptionSource'], 'vision')
  assert.deepEqual(nodeFacts(node).facts, { colors: ['grey'], massG: 40000, lengthMm: 2100 })
  assert.deepEqual(nodeFacts(node).sources, { colors: 'vision', massG: 'vision', lengthMm: 'measured' })
  assert.equal(ud['reviewedByUser'], false)
})

test('a category or notes clear goes back to the scan\'s tag and to no notes', () => {
  const node = detectionNode()
  applyObjectFields(node, { category: 'couch-like', notes: 'by the window' })
  assert.equal(node.userData['tag'], 'couch-like')
  assert.equal(node.userData['notes'], 'by the window')
  applyObjectFields(node, { category: null, notes: null })
  assert.equal(node.userData['tag'], 'sofa')
  assert.equal(node.userData['notes'], undefined)
})

test('a description a phone user edited before the upload keeps its source through the replay and a clear', () => {
  // The web export writes descriptionSource 'user' for a description edited on the phone; origin stays 'vision'.
  const node = detectionNode({ description: 'the green one by the door', descriptionSource: 'user', origin: 'vision' })
  assert.equal(baseOf(node).descriptionSource, 'user')
  // Any patch replays the fields from the base (a move or a tag chip is enough), and so does every Things-tab relabel.
  applyResolvedTag(node, { category: 'armchair' })
  assert.equal(node.userData['descriptionSource'], 'user', 'still the person\'s text, not the AI\'s')
  applyObjectFields(node, { description: 'mine, edited here' })
  applyObjectFields(node, { description: null })
  assert.equal(node.userData['description'], 'the green one by the door')
  assert.equal(node.userData['descriptionSource'], 'user', 'a clear goes back to the phone user\'s text, as theirs')
  // A source the GLB does not give still follows the origin rule.
  assert.equal(baseOf(detectionNode({ descriptionSource: 'nonsense' })).descriptionSource, 'vision')
  assert.equal(baseOf(detectionNode({ descriptionSource: 'measured' })).descriptionSource, 'measured')
})

test('the replay lays the resolved fields over the scan\'s values, the same values the live edits gave', () => {
  const live = detectionNode()
  applyObjectFields(live, { facts: { massG: 35000 } })
  applyObjectFields(live, { facts: { massG: null, colors: ['blue'] }, description: 'blue now' })

  const replayed = detectionNode()
  const tags = resolve([
    patch({ patchId: 'one', facts: { massG: 35000 } }),
    patch({ patchId: 'two', facts: { massG: null, colors: ['blue'] }, description: 'blue now' }),
  ])
  applyResolvedTag(replayed, tags.get('scan-a:chair_001:lod'))
  assert.deepEqual(nodeFacts(replayed), nodeFacts(live))
  assert.equal(replayed.userData['description'], 'blue now')
  // The shared rule the replay stands on: a person's facts over the scan's, with applyFactsPatch.
  const viaShared = applyFactsPatch({ facts: baseOf(replayed).facts, sources: baseOf(replayed).factSources }, { colors: ['blue'] })
  assert.deepEqual(nodeFacts(replayed).facts, viaShared.facts)
})

test('applying a resolved tag twice gives the same values (the replay starts from the base each time)', () => {
  const node = detectionNode()
  const tag = { label: 'couch', facts: { brand: 'Ikea' } }
  applyResolvedTag(node, tag)
  applyResolvedTag(node, tag)
  assert.equal(node.userData['label'], 'couch')
  assert.deepEqual(nodeFacts(node).facts, { colors: ['grey'], massG: 40000, lengthMm: 2100, brand: 'Ikea' })
  applyResolvedTag(node, undefined)
  assert.equal(node.userData['label'], 'sofa')
})

// ─── object-edits: saving only what changed ─────────────────────────────────

test('a save posts only the fields staged for it: a tag chip posts the category and nothing else', () => {
  const pending = new PendingObjectFields()
  const staged = pending.stage('fields:a', { category: 'sofa' })
  assert.deepEqual(objectFieldsBody(staged), { category: 'sofa' })
  assert.equal('label' in objectFieldsBody(staged), false, 'no label rides along: the label freeze is gone')
})

test('staged fields merge, facts key by key, and the later value wins', () => {
  const pending = new PendingObjectFields()
  pending.stage('fields:a', { facts: { massG: 1000, colors: ['red'] }, label: 'mug' })
  const merged = pending.stage('fields:a', { facts: { massG: null }, notes: 'chipped' })
  assert.deepEqual(objectFieldsBody(merged), { label: 'mug', notes: 'chipped', facts: { massG: null, colors: ['red'] } })
})

test('settle forgets what the server took, and keeps a field changed again while the post was out', () => {
  const pending = new PendingObjectFields()
  const sent = objectFieldsBody(pending.stage('fields:a', { label: 'mug', facts: { massG: 300 } }))
  pending.stage('fields:a', { facts: { massG: 350 } })
  pending.settle('fields:a', sent)
  assert.deepEqual(pending.get('fields:a'), { facts: { massG: 350 } })
  pending.settle('fields:a', { facts: { massG: 350 } })
  assert.equal(pending.get('fields:a'), undefined)
  assert.equal(pending.size, 0)
})

test('an empty facts patch is not sent', () => {
  assert.deepEqual(objectFieldsBody({ facts: {} }), {})
})

// ─── object-edits: one node per object, and hiding it whole ─────────────────

/** The GLB straight from the phone: the LOD replaced the labelled mesh (upgradeSemanticMeshes). */
function phoneShape(): { root: THREE.Group; lod: THREE.LOD; mesh: THREE.Mesh } {
  const root = new THREE.Group()
  const detections = new THREE.Group()
  detections.name = 'detections'
  const lod = new THREE.LOD()
  lod.userData = { label: 'chair', objectId: 'scan-a:chair_001:lod', objectType: 'detection' }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  mesh.name = 'chair_001'
  mesh.userData = { label: 'chair', objectId: 'chair_001' }
  lod.addLevel(mesh, 8)
  detections.add(lod)
  root.add(detections)
  return { root, lod, mesh }
}

/** The optimized GLB: the labelled node holds the hoisted mesh, so the LOD sits inside it, beside the wireframe. */
function optimizedShape(): { root: THREE.Group; outer: THREE.Group; lod: THREE.LOD; wire: THREE.Mesh } {
  const root = new THREE.Group()
  const outer = new THREE.Group()
  outer.name = 'chair_001'
  outer.userData = { label: 'chair', objectId: 'chair_001', objectType: 'detection' }
  const lod = new THREE.LOD()
  lod.userData = { ...outer.userData, objectId: 'scan-a:chair_001:lod' }
  lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()), 8)
  const wire = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ wireframe: true }))
  outer.add(lod, wire)
  root.add(outer)
  return { root, outer, lod, wire }
}

test('every node of an object resolves to its LOD, in both GLB shapes', () => {
  const phone = phoneShape()
  assert.equal(resolveEditTarget(phone.mesh), phone.lod, 'a level resolves up to its LOD')
  assert.equal(resolveEditTarget(phone.lod), phone.lod)
  const optimized = optimizedShape()
  assert.equal(resolveEditTarget(optimized.outer), optimized.lod, 'the labelled node resolves down to its LOD')
  assert.deepEqual(objectNodesOf(phone.root), [phone.lod])
  assert.deepEqual(objectNodesOf(optimized.root), [optimized.lod])
})

/** The editor's own lookup of a patch target (findObjectByTargetId in viewer.ts): the first node with that id or name. */
function findById(root: THREE.Object3D, targetId: string): THREE.Object3D | null {
  let match: THREE.Object3D | null = null
  root.traverse((obj) => {
    if (!match && (obj.userData['objectId'] === targetId || obj.userData['id'] === targetId || obj.name === targetId || obj.uuid === targetId)) match = obj
  })
  return match
}

test('an old patch on an optimized GLB\'s labelled node folds with its LOD\'s, in log order: a later clear takes it out', () => {
  const { root } = optimizedShape()
  const editTargetIdOf = (targetId: string) => {
    const found = findById(root, targetId)
    return found && found !== root ? String(resolveEditTarget(found).userData['objectId']) : null
  }
  // Before the LOD ids: the Things tab relabelled the labelled node, and a chip tagged it. Now Scan's tag clears the LOD.
  const patches = [
    patch({ patchId: 'old-relabel', targetId: 'chair_001', label: 'stool' }),
    patch({ patchId: 'old-chip', targetId: 'chair_001', category: 'seat' }),
    patch({ patchId: 'scan-tag', targetId: 'scan-a:chair_001:lod', category: null } as Record<string, unknown>),
    patch({ patchId: 'other-scan', targetId: 'chair_001', scanId: 'scan-b', label: 'not this scan\'s' }),
    patch({ patchId: 'thing', scope: 'thing', targetId: 'thing-chair', label: 'left alone' }),
    patch({ patchId: 'unknown', targetId: 'scan-a:gone_009:lod', notes: 'no such node' }),
  ]
  const folded = editTargetPatches(patches, 'scan-a', editTargetIdOf)
  assert.deepEqual(folded.map((p) => p.targetId), [
    'scan-a:chair_001:lod', 'scan-a:chair_001:lod', 'scan-a:chair_001:lod', 'chair_001', 'thing-chair', 'scan-a:gone_009:lod',
  ])
  assert.equal(folded[2], patches[2], 'a patch already under the object\'s id is the same patch')
  const tags = resolve(folded)
  assert.deepEqual(tags.get('scan-a:chair_001:lod'), { label: 'stool' }, 'the relabel is the LOD\'s, and the clear took the old tag out')
  // The node's name and its LOD id are one object to the reader too, so readers that fold nothing agree.
  assert.deepEqual(resolve(patches).get('chair_001'), { label: 'stool' })
})

test('a stored move is replayed onto the node its patch named, an optimized GLB\'s labelled node too, not onto its LOD', () => {
  // Source shape: the replay is in viewer.ts, which runs its DOM code when imported. Read with either line ending.
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const start = viewer.indexOf('function applyStoredPatches(')
  const body = viewer.slice(start, viewer.indexOf('\n}\n', start))
  assert.notEqual(start, -1)
  assert.match(body, /const target = findObjectByTargetId\(root, patch\.targetId\)/, 'the move\'s node is the one the patch named')
  assert.match(body, /applyMatrix\(target, patch\.transform\.matrix\)/)
  assert.doesNotMatch(body, /resolveEditTarget\(found\)/, 'no LOD redirect for the move')
  assert.match(body, /setObjectHidden\(resolveEditTarget\(target\), !patch\.visible\)/, 'visibility is the object\'s as a whole')
  // Why: the matrix is the labelled node's own. On it, the LOD inside keeps its dequantization transform (scale 0.2).
  const { root, outer, lod } = optimizedShape()
  lod.scale.setScalar(0.2)
  const saved = new THREE.Matrix4().makeTranslation(1, 0, -2).toArray()
  new THREE.Matrix4().fromArray(saved).decompose(outer.position, outer.quaternion, outer.scale)
  root.updateMatrixWorld(true)
  assert.deepEqual(lod.getWorldPosition(new THREE.Vector3()).toArray(), [1, 0, -2])
  assert.deepEqual(lod.getWorldScale(new THREE.Vector3()).toArray().map((s) => Number(s.toFixed(6))), [0.2, 0.2, 0.2])
})

test('hiding an optimized-shape object hides the labelled node above the LOD too, wireframe and all', () => {
  const { lod, outer, wire } = optimizedShape()
  setObjectHidden(lod, true)
  assert.equal(lod.visible, false)
  assert.equal(outer.visible, false, 'the wireframe beside the LOD goes with it')
  assert.equal(objectHidden(lod), true)
  assert.equal(objectHidden(wire), true)
  setObjectHidden(lod, false)
  assert.equal(outer.visible, true)
  assert.equal(objectHidden(lod), false)
})

// ─── object-edits: the marker of an object added by hand ────────────────────

test('an object added by hand is a marker with a detection\'s userData, tip on the point it was placed at', () => {
  const marker = createUserObjectMarker({
    targetId: 'scan-a:user-1', scanId: 'scan-a', label: 'floor lamp', position: { x: 1, y: 0, z: -2 },
    placedFrom: 'editor-3d', patchId: 'p1', createdAt: '2026-11-28T10:00:00.000Z',
  })
  assert.deepEqual(marker.position.toArray(), [1, 0, -2])
  assert.equal(marker.userData['objectId'], 'scan-a:user-1')
  assert.equal(marker.userData['objectType'], 'detection')
  assert.equal(marker.userData['origin'], 'user')
  assert.equal(marker.userData['labelSource'], 'user')
  assert.equal(marker.userData['label'], 'floor lamp')
  assert.equal(marker.userData['tag'], 'floor_lamp')
  assert.equal(marker.userData['placedFrom'], 'editor-3d')
  assert.equal(isUserObject(marker), true)
  marker.geometry.computeBoundingBox()
  assert.ok(Math.abs(marker.geometry.boundingBox!.min.y) < 1e-9, 'the tip sits on the point')
  // It is an object like any other: one node, its own edit target, renamed through the same fields.
  const root = new THREE.Group()
  root.add(marker)
  assert.deepEqual(objectNodesOf(root), [marker])
  applyObjectFields(marker, { label: 'reading lamp' })
  assert.equal(marker.userData['label'], 'reading lamp')
  applyObjectFields(marker, { label: null })
  assert.equal(marker.userData['label'], 'floor lamp', 'a clear goes back to the name it was created with')
})
