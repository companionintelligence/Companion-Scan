/**
 * WP-2A scanner tags, the store: a person's edits, tags added and deleted by hand, and the room's own objects.
 *
 *  - updateDetection records a person's label (keeping the model's as aiLabel), description and facts as theirs, and
 *    refuses facts that fail the server's validation;
 *  - addDetection stores a detection in the run's frame and slot; removeDetection deletes it and its key from the
 *    capture records of its run, and tells the removal listeners; both are refused by a read-only store;
 *  - the scene's volumes are kept in the store as detections with origin 'scene' (src/scene/scene-objects.ts): added,
 *    followed, adopted onto a capture's earlier record, and never added back once a person deleted one; after a room
 *    setup, a record whose volume was replaced moves to the new volume of its object, and the scene's own record of one
 *    the setup took away is dropped (dropDetection) unless a person edited it;
 *  - a tag placed by hand is the detection src/scene/manual-tag.ts says it is.
 *
 * The store is run without open(), so it has no database and every save is accepted in memory, as in
 * detection_store.test.ts; the capture rows are checked against the fake IndexedDB the store tests share.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-2a-scanner-tags-store.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DetectionStore, editedDetection } from '../../../src/scene/store.ts'
import type { StoredDetection } from '../../../src/scene/store.ts'
import { mergeDetections } from '../../../src/spatial/resolver.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'
import type { SceneCapability } from '../../../src/ar/provider.ts'
import type { SceneGraphSummary, SceneVolume } from '../../../src/world/types.ts'
import type { CaptureResult } from '../../../src/capture/capture.ts'
import {
  SCENE_OBJECT_KEY_PREFIX, followSceneVolume, isSceneObjectVolume, sceneObjectChanges, sceneObjectLabel, sceneVolumeDetection,
  startSceneObjectSync,
} from '../../../src/scene/scene-objects.ts'
import { MANUAL_TAG_KEY_PREFIX, cleanTagLabel, headingOf, manualTagCategory, manualTagDetection, manualTagKey } from '../../../src/scene/manual-tag.ts'
import { fakeScanIdb } from './support/fake-scan-idb.ts'

function detection(label: string, x = 0, extra: Partial<WorldDetection> = {}): WorldDetection {
  return {
    label,
    confidence: 0.8,
    description: `a ${label}`,
    bbox: [0.2, 0.2, 0.5, 0.5],
    detectionId: `det-${label}-${x}`,
    observations: [{
      observationId: `obs-${label}-${x}`, sessionId: 's', label, confidence: 0.8, description: `a ${label}`,
      bbox: [0.2, 0.2, 0.5, 0.5], worldPos: { x, y: 0, z: -2 }, worldRot: { x: 0, y: 0, z: 0, w: 1 }, captureTimestamp: 1,
    }],
    lastSeenAt: 1,
    worldPos: { x, y: 0, z: -2 },
    worldRot: { x: 0, y: 0, z: 0, w: 1 },
    captureTimestamp: 1,
    aiLabel: label,
    labelSource: 'vision',
    origin: 'vision',
    placement: 'hit-test',
    ...extra,
  }
}

const one = (key: string, det: WorldDetection) => new Map([[key, det]])

function pose(): CaptureResult['pose'] {
  return { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
}

const frame = () => new Blob([new Uint8Array(8)], { type: 'image/jpeg' })

// ── A person's edits ───────────────────────────────────────────────────────────────────────────────

test('a relabel is the person\'s, and keeps the model\'s label as aiLabel, which a second relabel does not move', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('chair:k', detection('chair')), new Map())
  assert.equal(await store.updateDetection('chair:k', { label: 'armchair' }), true)
  let det = store.getDetection('chair:k')
  assert.equal(det?.label, 'armchair')
  assert.equal(det?.labelSource, 'user')
  assert.equal(det?.aiLabel, 'chair')
  await store.updateDetection('chair:k', { label: 'recliner' })
  det = store.getDetection('chair:k')
  assert.equal(det?.label, 'recliner')
  assert.equal(det?.aiLabel, 'chair')
})

test('a record from before aiLabel was kept gets it on its first relabel', () => {
  const legacy = detection('lamp')
  delete legacy.aiLabel
  delete legacy.labelSource
  delete legacy.origin
  const next = editedDetection(legacy, { label: 'floor lamp' })
  assert.equal(next?.aiLabel, 'lamp')
  assert.equal(next?.labelSource, 'user')
})

test('a relabel of a tag placed by hand, or of the room setup\'s object, records no aiLabel: no model named it', () => {
  const tag = detection('lamp', 0, { origin: 'user', labelSource: 'user' })
  delete tag.aiLabel
  assert.equal(editedDetection(tag, { label: 'reading lamp' })?.aiLabel, undefined)
  const room = detection('table', 0, { origin: 'scene', labelSource: 'scene' })
  delete room.aiLabel
  const renamed = editedDetection(room, { label: 'desk' })
  assert.equal(renamed?.aiLabel, undefined)
  assert.equal(renamed?.labelSource, 'user')
})

test('an unchanged or empty label and an unchanged description leave their sources as they were', () => {
  const det = detection('sofa')
  const same = editedDetection(det, { label: 'sofa', description: 'a sofa' })
  assert.equal(same?.labelSource, 'vision')
  assert.equal(same?.descriptionSource, undefined)
  assert.equal(editedDetection(det, { label: '   ' })?.label, 'sofa')
  const described = editedDetection(det, { description: 'the old green one' })
  assert.equal(described?.description, 'the old green one')
  assert.equal(described?.descriptionSource, 'user')
})

test('a facts edit sets each value as the person\'s and each null clears the fact and its source', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('sofa:k', detection('sofa', 0, {
    facts: { colors: ['grey'], lengthMm: 1800, massG: 40000 },
    factSources: { colors: 'vision', lengthMm: 'measured', massG: 'vision' },
  })), new Map())
  assert.equal(await store.updateDetection('sofa:k', { facts: { massG: 35000, colors: null, materials: ['velvet'] } }), true)
  const det = store.getDetection('sofa:k')
  assert.deepEqual(det?.facts, { lengthMm: 1800, massG: 35000, materials: ['velvet'] })
  assert.deepEqual(det?.factSources, { lengthMm: 'measured', massG: 'user', materials: 'user' })
})

test('facts that fail the server\'s validation are refused, and nothing about the detection changes', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('sofa:k', detection('sofa')), new Map())
  let notified = 0
  store.subscribe(() => { notified++ })
  const warn = console.warn
  console.warn = () => {}
  try {
    assert.equal(await store.updateDetection('sofa:k', { label: 'couch', facts: { massG: -3 } }), false)
    assert.equal(await store.updateDetection('sofa:k', { facts: { condition: 'shiny' as never } }), false)
  } finally {
    console.warn = warn
  }
  assert.equal(store.getDetection('sofa:k')?.label, 'sofa')
  assert.equal(notified, 0)
})

test('clearing the last fact leaves no empty facts object behind', () => {
  const det = detection('mug', 0, { facts: { colors: ['red'] }, factSources: { colors: 'vision' } })
  const next = editedDetection(det, { facts: { colors: null } })
  assert.equal(next?.facts, undefined)
  assert.equal(next?.factSources, undefined)
})

// ── Adding and deleting by hand ────────────────────────────────────────────────────────────────────

test('addDetection stores a detection in this run\'s frame, with its picture, and says where it went', async () => {
  const store = new DetectionStore()
  store.startArRun('run-B')
  let notified = 0
  store.subscribe(() => { notified++ })
  const key = await store.addDetection('user:1', detection('lamp'), 'data:image/jpeg;base64,AA')
  assert.equal(key, 'user:1')
  assert.equal(store.getDetection('user:1')?.arRunId, 'run-B')
  assert.equal(store.getDetection('user:1')?.thumbnailDataUrl, 'data:image/jpeg;base64,AA')
  assert.ok(store.currentRunDetections().has('user:1'))
  assert.equal(notified, 1)
})

test('addDetection steps over a key an earlier run holds, as a capture does', async () => {
  const store = new DetectionStore()
  store.startArRun('run-A')
  await store.addDetection('scene:vol-1', detection('sofa'))
  store.startArRun('run-B')
  const key = await store.addDetection('scene:vol-1', detection('sofa', 3))
  assert.notEqual(key, 'scene:vol-1')
  assert.equal(store.getDetection('scene:vol-1')?.worldPos.x, 0, 'the earlier run\'s record is kept as it was')
  assert.equal(store.getDetection(key as string)?.arRunId, 'run-B')
})

test('addDetection after the live scan was erased starts a new session, as a capture does', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  ;(store as unknown as { _sessionId: string })._sessionId = ''
  const key = await store.addDetection('user:1', detection('lamp'))
  assert.equal(key, 'user:1')
  assert.match(store.sessionId, /^local-/)
})

test('removeDetection deletes it, unselects it, takes its key off its run\'s capture records, and tells the listeners', async () => {
  const store = new DetectionStore()
  store.startArRun('run-A')
  const earlier = await store.putCapture({ captureIndex: 1, timestamp: Date.now(), pose: pose(), blob: frame() })
  assert.ok(earlier)
  store.startArRun('run-B')
  const capture = await store.putCapture({ captureIndex: 2, timestamp: Date.now(), pose: pose(), blob: frame() })
  assert.ok(capture)
  await store.upsert(new Map([['lamp:k', detection('lamp')], ['mug:k', detection('mug', 1)]]), new Map())
  await store.attachDetections(capture.captureId, ['lamp:k', 'mug:k'])
  // The earlier run's capture names the same key for an object of its own frame.
  await store.attachDetections(earlier.captureId, ['lamp:k'])
  store.toggleSelect('lamp:k')
  const heard: Array<[string, string]> = []
  store.onDetectionRemoved((key, det) => heard.push([key, det.label]))

  assert.equal(await store.removeDetection('lamp:k'), true)
  assert.equal(store.getDetection('lamp:k'), undefined)
  assert.equal(store.selected.has('lamp:k'), false)
  assert.deepEqual(store.getCapture(capture.captureId)?.detectionKeys, ['mug:k'])
  assert.deepEqual(store.getCapture(earlier.captureId)?.detectionKeys, ['lamp:k'], 'another run\'s capture keeps its own key')
  assert.deepEqual(heard, [['lamp:k', 'lamp']])
  assert.equal(await store.removeDetection('lamp:k'), false, 'nothing is under the key any more')
})

test('dropDetection deletes a record a room setup made redundant as removeDetection does, and tells no removal listener', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  const capture = await store.putCapture({ captureIndex: 1, timestamp: Date.now(), pose: pose(), blob: frame() })
  assert.ok(capture)
  await store.upsert(new Map([['scene:vol-a', detection('sofa', 0, { origin: 'scene', labelSource: 'scene' })], ['mug:k', detection('mug', 1)]]), new Map())
  await store.attachDetections(capture.captureId, ['scene:vol-a', 'mug:k'])
  const heard: string[] = []
  store.onDetectionRemoved((key) => heard.push(key))
  assert.equal(await store.dropDetection('scene:vol-a'), true)
  assert.equal(store.getDetection('scene:vol-a'), undefined)
  assert.deepEqual(store.getCapture(capture.captureId)?.detectionKeys, ['mug:k'])
  assert.deepEqual(heard, [], 'no person deleted it, so the scene does not take it for a Delete')
  assert.equal(await store.dropDetection('scene:vol-a'), false)
  assert.equal(await new DetectionStore({ readOnly: true }).dropDetection('mug:k'), false)
})

test('a Clear tells no removal listener: it is not a person deleting one object', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('lamp:k', detection('lamp')), new Map())
  let heard = 0
  store.onDetectionRemoved(() => { heard++ })
  await store.clear()
  assert.equal(heard, 0)
})

test('a read-only store refuses addDetection and removeDetection: memory as it was, no listener told', async () => {
  const store = new DetectionStore({ readOnly: true })
  store.startArRun('run')
  let notified = 0
  store.subscribe(() => { notified++ })
  assert.equal(await store.addDetection('user:1', detection('lamp')), false)
  assert.equal(store.detections.size, 0)
  ;(store as unknown as { _detections: Map<string, StoredDetection> })._detections.set('lamp:k', detection('lamp') as StoredDetection)
  assert.equal(await store.removeDetection('lamp:k'), false)
  assert.ok(store.getDetection('lamp:k'))
  assert.equal(notified, 0)
})

test('removeDetection writes the capture record without the key, so a reload names only what is left', async () => {
  const idb = fakeScanIdb()
  Object.defineProperty(globalThis, 'indexedDB', { value: idb.factory, configurable: true, writable: true })
  try {
    const store = new DetectionStore()
    await store.open()
    store.startArRun('run')
    const capture = await store.putCapture({ captureIndex: 1, timestamp: Date.now(), pose: pose(), blob: frame() })
    assert.ok(capture)
    await store.upsert(new Map([['lamp:k', detection('lamp')], ['mug:k', detection('mug', 1)]]), new Map())
    await store.attachDetections(capture.captureId, ['lamp:k', 'mug:k'])
    assert.equal(await store.removeDetection('lamp:k'), true)
    const row = idb.rows('captures').find((r) => r['captureId'] === capture.captureId)
    assert.deepEqual(row?.['detectionKeys'], ['mug:k'])
    const session = idb.rows('sessions').find((r) => r['sessionId'] === store.sessionId)
    assert.deepEqual((session?.['detections'] as Array<[string, unknown]>).map(([k]) => k), ['mug:k'])
  } finally {
    Reflect.deleteProperty(globalThis, 'indexedDB')
  }
})

// ── The room's own objects ─────────────────────────────────────────────────────────────────────────

const TABLE: SceneVolume = {
  id: 'vol-table', semanticLabel: 'table', rawSemanticLabel: 'TABLE',
  center: { x: 1, y: 0.37, z: -2 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1.2, y: 0.74, z: 0.6 }, source: 'webxr',
}

test('a volume becomes a measured detection with origin scene, labelled by its tag', () => {
  const det = sceneVolumeDetection(TABLE, 5000, 'sess')
  assert.equal(det.label, 'table')
  assert.equal(det.foundAt, 5000, 'found when the room setup gave it, on the wall clock')
  assert.equal(det.origin, 'scene')
  assert.equal(det.labelSource, 'scene')
  assert.equal(det.placement, 'scene-volume')
  assert.equal(det.sceneObjectId, 'vol-table')
  assert.equal(det.confidence, 1)
  assert.equal(det.description, '')
  assert.deepEqual(det.worldPos, TABLE.center)
  assert.deepEqual(det.obb, { center: TABLE.center, rotation: TABLE.rotation, size: TABLE.size, basis: 'scene-volume' })
  assert.deepEqual(det.facts, { lengthMm: 1200, widthMm: 600, heightMm: 740, category: 'furniture' })
  assert.deepEqual(det.factSources, { lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured', category: 'measured' })
  assert.equal(det.observations.length, 1)
  assert.equal(det.observations[0]?.label, 'table')
})

test('which volumes are objects: a finite box with sides above zero and a tag that is not structure', () => {
  assert.equal(isSceneObjectVolume(TABLE), true)
  assert.equal(isSceneObjectVolume({ ...TABLE, semanticLabel: 'door' }), false)
  assert.equal(isSceneObjectVolume({ ...TABLE, semanticLabel: 'wall' }), false)
  assert.equal(isSceneObjectVolume({ ...TABLE, size: { x: 0, y: 1, z: 1 } }), false)
  assert.equal(isSceneObjectVolume({ ...TABLE, center: { x: NaN, y: 0, z: 0 } }), false)
  assert.equal(isSceneObjectVolume({ ...TABLE, rotation: { x: 0, y: 0, z: 0, w: 0 } }), false)
  assert.equal(isSceneObjectVolume({ ...TABLE, id: '' }), false)
  assert.equal(sceneObjectLabel({ semanticLabel: null }), 'object')
  assert.equal(sceneObjectLabel({ semanticLabel: 'unknown' }), 'object')
})

test('a volume follows the runtime past a centimetre, ignores jitter below it, and keeps what a person set', () => {
  const det = { ...sceneVolumeDetection(TABLE, 1, 's'), label: 'work table', labelSource: 'user' as const }
  det.facts = { ...det.facts, lengthMm: 1300, colors: ['white'] }
  det.factSources = { ...det.factSources, lengthMm: 'user', colors: 'user' }
  assert.equal(followSceneVolume(det, { ...TABLE, center: { x: 1.004, y: 0.37, z: -2 } }, 2), null, 'jitter writes nothing')
  const moved = followSceneVolume(det, { ...TABLE, center: { x: 1.5, y: 0.37, z: -2 }, size: { x: 1.4, y: 0.74, z: 0.6 } }, 2)
  assert.ok(moved)
  assert.deepEqual(moved.worldPos, { x: 1.5, y: 0.37, z: -2 })
  assert.equal(moved.obb?.size.x, 1.4)
  assert.equal(moved.label, 'work table', 'a person\'s label stays')
  assert.equal(moved.facts?.lengthMm, 1300, 'a person\'s length stays')
  assert.deepEqual(moved.facts?.colors, ['white'])
  assert.equal(moved.facts?.widthMm, 600)
})

test('the scene\'s own label follows the tag; a label a capture or a person gave does not', () => {
  const own = sceneVolumeDetection(TABLE, 1, 's')
  assert.equal(followSceneVolume(own, { ...TABLE, semanticLabel: 'desk' }, 2)?.label, 'desk')
  const seen = { ...own, label: 'desk', labelSource: 'vision' as const }
  assert.equal(followSceneVolume(seen, { ...TABLE, semanticLabel: 'sofa' }, 2)?.label ?? 'desk', 'desk')
})

test('sceneObjectChanges: new volumes are added, structure and deleted ones are not, and a second pass changes nothing', () => {
  const volumes = [TABLE, { ...TABLE, id: 'vol-door', semanticLabel: 'door' }, { ...TABLE, id: 'vol-bed', semanticLabel: 'bed', center: { x: -2, y: 0.3, z: -3 } }]
  const first = sceneObjectChanges(new Map(), { volumes }, new Set(['vol-bed']), 1, 's')
  assert.deepEqual([...first.keys()], [SCENE_OBJECT_KEY_PREFIX + 'vol-table'])
  const again = sceneObjectChanges(written(new Map(), first), { volumes }, new Set(['vol-bed']), 2, 's')
  assert.equal(again.size, 0)
})

test('sceneObjectChanges adopts a capture\'s earlier record of the object onto the volume instead of adding another', () => {
  const photographed = detection('table', 1.3, { worldPos: { x: 1.3, y: 0.74, z: -2.1 }, facts: { colors: ['oak'] }, factSources: { colors: 'vision' } })
  const changes = sceneObjectChanges(new Map([['table:k', photographed]]), { volumes: [TABLE] }, new Set(), 3, 's')
  assert.deepEqual([...changes.keys()], ['table:k'])
  const adopted = changes.get('table:k')
  assert.equal(adopted?.origin, 'vision', 'still the capture\'s record')
  assert.equal(adopted?.label, 'table')
  assert.equal(adopted?.sceneObjectId, 'vol-table')
  assert.equal(adopted?.placement, 'scene-volume')
  assert.deepEqual(adopted?.worldPos, TABLE.center)
  assert.equal(adopted?.facts?.lengthMm, 1200)
  assert.deepEqual(adopted?.facts?.colors, ['oak'])
  // Once adopted it is the volume: the next pass follows it and adds nothing.
  assert.equal(sceneObjectChanges(new Map([['table:k', adopted!]]), { volumes: [TABLE] }, new Set(), 4, 's').size, 0)
  // A tag a person placed is never adopted (it stays where they put it); a new record is added beside it.
  const tagged = detection('table', 1.3, { origin: 'user', labelSource: 'user', placement: 'manual' })
  delete tagged.aiLabel
  assert.deepEqual([...sceneObjectChanges(new Map([['user:1', tagged]]), { volumes: [TABLE] }, new Set(), 3, 's').keys()], ['scene:vol-table'])
})

// ── A room setup (review C2) ───────────────────────────────────────────────────────────────────────
// Once Set up room has finished, the scene drops what it replaced (src/ar/xr-scene.ts prune) and the browser gives each
// object it keeps a new id: the couch that was vol-a is vol-b now. Its record must follow it, not stay beside a new one.

/** The store's detections after `changes` are written: each upserted, each null dropped. */
function written(current: Map<string, WorldDetection>, changes: Map<string, WorldDetection | null>): Map<string, WorldDetection> {
  const next = new Map(current)
  for (const [key, det] of changes) {
    if (det) next.set(key, det)
    else next.delete(key)
  }
  return next
}

const COUCH_A: SceneVolume = {
  id: 'vol-a', semanticLabel: 'sofa', rawSemanticLabel: 'couch',
  center: { x: 0, y: 0.4, z: -2 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 2, y: 0.8, z: 0.9 }, source: 'webxr',
}
/** The same couch after the room setup: a new id, a box a few centimetres off. */
const COUCH_B: SceneVolume = { ...COUCH_A, id: 'vol-b', center: { x: 0.05, y: 0.41, z: -2.03 } }
const SET_UP = { offered: true, started: true }

test('after a room setup, the couch\'s record moves to the new volume: one record, not two', () => {
  const before = written(new Map(), sceneObjectChanges(new Map(), { volumes: [COUCH_A] }, new Set(), 1, 's'))
  assert.deepEqual([...before.keys()], ['scene:vol-a'])
  const after = sceneObjectChanges(before, { volumes: [COUCH_B], roomSetup: SET_UP }, new Set(), 2, 's')
  assert.deepEqual([...after.keys()], ['scene:vol-a'], 'no scene:vol-b beside it')
  const moved = after.get('scene:vol-a')
  assert.equal(moved?.sceneObjectId, 'vol-b')
  assert.deepEqual(moved?.worldPos, COUCH_B.center)
  assert.deepEqual(moved?.obb?.center, COUCH_B.center)
  const settled = written(before, after)
  assert.equal(settled.size, 1)
  assert.equal(sceneObjectChanges(settled, { volumes: [COUCH_B], roomSetup: SET_UP }, new Set(), 3, 's').size, 0, 'and the next pass is quiet')
})

test('a person\'s edits and a capture\'s sightings move with the record; a capture adopted as "couch" follows the sofa', () => {
  const edited = {
    ...sceneVolumeDetection(COUCH_A, 1, 's'), label: 'grey couch', labelSource: 'user' as const, description: 'from the flat', descriptionSource: 'user' as const,
  }
  edited.facts = { ...edited.facts, massG: 40000 }
  edited.factSources = { ...edited.factSources, massG: 'user' }
  // A second couch, whose photo the scene tier adopted onto its volume ("couch" takes a sofa's box) as a record of its own.
  const otherA: SceneVolume = { ...COUCH_A, id: 'vol-a2', center: { x: 3, y: 0.4, z: -2 } }
  const otherB: SceneVolume = { ...otherA, id: 'vol-b2', center: { x: 3.02, y: 0.4, z: -2 } }
  const photographed = detection('couch', 3, {
    worldPos: { ...otherA.center }, placement: 'scene-volume', sceneObjectId: 'vol-a2',
    obb: { center: { ...otherA.center }, rotation: { ...otherA.rotation }, size: { ...otherA.size }, basis: 'scene-volume' },
  })
  const after = sceneObjectChanges(
    new Map<string, WorldDetection>([['scene:vol-a', edited], ['couch:k', photographed]]),
    { volumes: [COUCH_B, otherB], roomSetup: SET_UP }, new Set(), 2, 's',
  )
  assert.deepEqual([...after.keys()].sort(), ['couch:k', 'scene:vol-a'], 'both records moved, nothing added')
  const kept = after.get('scene:vol-a')
  assert.equal(kept?.sceneObjectId, 'vol-b')
  assert.equal(kept?.label, 'grey couch')
  assert.equal(kept?.description, 'from the flat')
  assert.equal(kept?.facts?.massG, 40000)
  assert.equal(kept?.factSources?.massG, 'user')
  assert.equal(after.get('couch:k')?.sceneObjectId, 'vol-b2')
  assert.equal(after.get('couch:k')?.label, 'couch', 'a capture\'s label is its own')
})

test('a couch the room setup moved away, or took out: its record goes, unless a person edited it', () => {
  const plain = written(new Map(), sceneObjectChanges(new Map(), { volumes: [COUCH_A] }, new Set(), 1, 's'))
  const across: SceneVolume = { ...COUCH_A, id: 'vol-b', center: { x: 3, y: 0.4, z: 1 } }
  const moved = sceneObjectChanges(plain, { volumes: [across], roomSetup: SET_UP }, new Set(), 2, 's')
  assert.equal(moved.get('scene:vol-a'), null, 'the old copy is dropped')
  assert.equal(moved.get('scene:vol-b')?.sceneObjectId, 'vol-b')
  assert.deepEqual([...written(plain, moved).keys()], ['scene:vol-b'])
  const gone = sceneObjectChanges(plain, { volumes: [], roomSetup: SET_UP }, new Set(), 2, 's')
  assert.deepEqual([...gone.entries()], [['scene:vol-a', null]])
  // A person's name for it is not thrown away: it stays where it was.
  const named = new Map([['scene:vol-a', { ...plain.get('scene:vol-a')!, label: 'grey couch', labelSource: 'user' as const }]])
  assert.equal(sceneObjectChanges(named, { volumes: [], roomSetup: SET_UP }, new Set(), 2, 's').size, 0)
  // Nor is a capture's own record, adopted onto the volume before.
  const photographed = new Map([['couch:k', detection('couch', 0, { placement: 'scene-volume', sceneObjectId: 'vol-a' })]])
  assert.equal(sceneObjectChanges(photographed, { volumes: [], roomSetup: SET_UP }, new Set(), 2, 's').size, 0)
  // Without a room setup nothing is dropped: the scan keeps what was seen.
  assert.equal(sceneObjectChanges(plain, { volumes: [] }, new Set(), 2, 's').size, 0)
  // A volume whose mesh lost its tag is still in the scene, so its record is not the room setup's to drop.
  assert.equal(sceneObjectChanges(plain, { volumes: [], meshes: [{ id: 'vol-a' } as never], roomSetup: SET_UP }, new Set(), 2, 's').size, 0)
})

test('a new volume read before the old one was dropped gives way: the old record takes it, and the new one goes', () => {
  // The browser can list the new couch in a frame before the room setup's promise settles and the old one is pruned.
  const edited = new Map([['scene:vol-a', { ...sceneVolumeDetection(COUCH_A, 1, 's'), label: 'grey couch', labelSource: 'user' as const }]])
  const both = sceneObjectChanges(edited, { volumes: [COUCH_A, COUCH_B], roomSetup: SET_UP }, new Set(), 2, 's')
  assert.deepEqual([...both.keys()], ['scene:vol-b'], 'while both are listed, the new one is added')
  const pruned = sceneObjectChanges(written(edited, both), { volumes: [COUCH_B], roomSetup: SET_UP }, new Set(), 3, 's')
  assert.equal(pruned.get('scene:vol-b'), null)
  assert.equal(pruned.get('scene:vol-a')?.sceneObjectId, 'vol-b')
  assert.equal(pruned.get('scene:vol-a')?.label, 'grey couch')
  const settled = written(written(edited, both), pruned)
  assert.deepEqual([...settled.keys()], ['scene:vol-a'])
  assert.equal(sceneObjectChanges(settled, { volumes: [COUCH_B], roomSetup: SET_UP }, new Set(), 4, 's').size, 0)
})

function fakeScene(initial: SceneVolume[]): SceneCapability & { set(volumes: SceneVolume[], roomSetup?: SceneGraphSummary['roomSetup']): void } {
  let volumes = initial
  let setup: SceneGraphSummary['roomSetup'] | undefined
  const listeners = new Set<() => void>()
  const snapshot = (): SceneGraphSummary => ({
    version: 1, source: 'webxr', floorY: 0, ceilingY: null, planes: [], meshes: [], volumes: structuredClone(volumes),
    ...(setup ? { roomSetup: { ...setup } } : {}),
  })
  return {
    snapshot,
    meshGeometry: () => null,
    counts: () => ({ planes: 0, meshes: 0, volumes: volumes.length }),
    roomSetupAvailable: false,
    startRoomSetup: async () => false,
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next, roomSetup) {
      volumes = next
      if (roomSetup) setup = roomSetup
      for (const listener of [...listeners]) listener()
    },
  }
}

/** A scheduler the test runs by hand, so a sync happens exactly when the test says. */
function manualSchedule(): { schedule: (fn: () => void) => void; flush: () => void; pending: () => number } {
  const queue: Array<() => void> = []
  return {
    schedule: (fn) => { queue.push(fn) },
    flush: () => { while (queue.length) queue.shift()!() },
    pending: () => queue.length,
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test('the sync adds the room\'s objects once the run has started, follows a change, and stops when told', async () => {
  const store = new DetectionStore()
  const scene = fakeScene([TABLE])
  const timer = manualSchedule()
  const sync = startSceneObjectSync(store, scene, { schedule: timer.schedule, now: () => 10 })
  await sync.syncNow()
  assert.equal(store.detections.size, 0, 'no run, no frame: nothing is added')
  store.startArRun('run')
  await sync.syncNow()
  const [key, det] = [...store.currentRunDetections()][0]!
  assert.equal(key, 'scene:vol-table')
  assert.equal(det.origin, 'scene')
  scene.set([{ ...TABLE, center: { x: 2, y: 0.37, z: -2 } }])
  timer.flush()
  await settle()
  assert.deepEqual(store.getDetection('scene:vol-table')?.worldPos, { x: 2, y: 0.37, z: -2 })
  sync.stop()
  scene.set([{ ...TABLE, center: { x: 3, y: 0.37, z: -2 } }])
  timer.flush()
  await settle()
  assert.deepEqual(store.getDetection('scene:vol-table')?.worldPos, { x: 2, y: 0.37, z: -2 })
})

test('an object a person deleted is not added back; after a Clear the others come back', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  const scene = fakeScene([TABLE, { ...TABLE, id: 'vol-bed', semanticLabel: 'bed', center: { x: -2, y: 0.3, z: -3 } }])
  const timer = manualSchedule()
  const sync = startSceneObjectSync(store, scene, { schedule: timer.schedule })
  await sync.syncNow()
  assert.equal(store.currentRunDetections().size, 2)
  assert.equal(await store.removeDetection('scene:vol-table'), true)
  timer.flush()
  await settle()
  await sync.syncNow()
  assert.deepEqual([...store.currentRunDetections().keys()], ['scene:vol-bed'], 'the deleted table stays deleted')
  scene.set([TABLE, { ...TABLE, id: 'vol-bed', semanticLabel: 'bed', center: { x: -2, y: 0.3, z: -3 } }])
  timer.flush()
  await settle()
  assert.equal(store.getDetection('scene:vol-table'), undefined, 'a scene change does not bring it back')
  await store.clear()
  timer.flush()
  await settle()
  assert.deepEqual([...store.currentRunDetections().keys()], ['scene:vol-bed'], 'a Clear brings back the room\'s objects a person did not delete')
  sync.stop()
})

test('the sync through a room setup: the couch stays one record, keeps its name, and goes on following the new volume', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  const scene = fakeScene([COUCH_A])
  const timer = manualSchedule()
  const sync = startSceneObjectSync(store, scene, { schedule: timer.schedule, now: () => 10 })
  await sync.syncNow()
  assert.equal(await store.updateDetection('scene:vol-a', { label: 'grey couch' }), true)
  const heard: string[] = []
  store.onDetectionRemoved((key) => heard.push(key))
  const pass = async () => {
    timer.flush()
    await settle()
  }
  // The new couch is listed while the old one is still kept; then the room setup's prune drops the old one.
  scene.set([COUCH_A, COUCH_B], SET_UP)
  await pass()
  assert.equal(store.currentRunDetections().size, 2)
  scene.set([COUCH_B])
  await pass()
  await pass()
  assert.deepEqual([...store.currentRunDetections().keys()], ['scene:vol-a'], 'one couch, not two')
  const couch = store.getDetection('scene:vol-a')
  assert.equal(couch?.sceneObjectId, 'vol-b')
  assert.equal(couch?.label, 'grey couch')
  assert.deepEqual(heard, [], 'a record the room setup made redundant is not a person\'s Delete')
  scene.set([{ ...COUCH_B, center: { x: 1, y: 0.41, z: -2.03 } }])
  await pass()
  assert.deepEqual(store.getDetection('scene:vol-a')?.worldPos, { x: 1, y: 0.41, z: -2.03 }, 'the new volume is followed, not dismissed')
  sync.stop()
})

test('the sync drops the scene\'s own record of a couch the room setup moved across the room, and moves the table\'s onto its new id', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  const scene = fakeScene([COUCH_A, TABLE])
  const timer = manualSchedule()
  const sync = startSceneObjectSync(store, scene, { schedule: timer.schedule, now: () => 10 })
  await sync.syncNow()
  assert.equal(store.currentRunDetections().size, 2)
  const across: SceneVolume = { ...COUCH_A, id: 'vol-b', center: { x: -3, y: 0.4, z: 1 } }
  scene.set([across, { ...TABLE, id: 'vol-table-2' }], SET_UP)
  timer.flush()
  await settle()
  assert.deepEqual([...store.currentRunDetections().keys()].sort(), ['scene:vol-b', 'scene:vol-table'])
  assert.equal(store.getDetection('scene:vol-table')?.sceneObjectId, 'vol-table-2', 'the table did not move: its record took the new id')
  sync.stop()
})

test('a capture\'s sighting adopted onto a scene object merges into its record, so the room setup\'s table and the photo are one', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  const sync = startSceneObjectSync(store, fakeScene([TABLE]), { schedule: () => {} })
  await sync.syncNow()
  const seen = detection('table', 1, {
    worldPos: { x: 1.4, y: 0.74, z: -2 }, placement: 'scene-volume', sceneObjectId: 'vol-table',
    facts: { colors: ['oak'] }, factSources: { colors: 'vision' },
  })
  await store.upsert(mergeDetections(store.currentRunDetections(), [seen]), new Map())
  assert.equal(store.currentRunDetections().size, 1)
  const record = store.getDetection('scene:vol-table')
  assert.deepEqual(record?.facts?.colors, ['oak'])
  assert.equal(record?.facts?.lengthMm, 1200)
  assert.equal(record?.observations.length, 2)
  sync.stop()
})

test('a read-only page\'s store refuses the sync\'s writes, and the sync does not spin', async () => {
  const store = new DetectionStore({ readOnly: true })
  store.startArRun('run')
  const timer = manualSchedule()
  const sync = startSceneObjectSync(store, fakeScene([TABLE]), { schedule: timer.schedule })
  await sync.syncNow()
  timer.flush()
  await settle()
  assert.equal(store.detections.size, 0)
  assert.equal(timer.pending(), 0)
  sync.stop()
})

// ── Tags placed by hand ────────────────────────────────────────────────────────────────────────────

test('a tag placed by hand is the person\'s detection, at the spot, facing the way the camera looked', () => {
  const turned = { x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }
  const det = manualTagDetection({ worldPos: { x: 1, y: 0.8, z: -2 }, label: '  reading   lamp ', now: 42, sessionId: 'sess', heading: turned })
  assert.ok(det)
  assert.equal(det.label, 'reading lamp')
  assert.equal(det.foundAt, 42, 'found when it was placed, on the wall clock')
  assert.equal(det.origin, 'user')
  assert.equal(det.labelSource, 'user')
  assert.equal(det.placement, 'manual')
  assert.equal(det.confidence, 1)
  assert.equal(det.description, '')
  assert.deepEqual(det.worldPos, { x: 1, y: 0.8, z: -2 })
  assert.ok(Math.abs(det.worldRot.y - turned.y) < 1e-9 && Math.abs(det.worldRot.w - turned.w) < 1e-9)
  assert.deepEqual(det.bbox, [0.5, 0.5, 0.5, 0.5])
  assert.equal(det.observations[0]?.label, 'reading lamp')
  assert.equal(det.aiLabel, undefined)
  assert.equal(det.facts, undefined)
})

test('a tag placed by hand is filed under its menu group as the person\'s category, in Memory\'s spelling', () => {
  const at = { x: 0, y: 0, z: -1 }
  const sofa = manualTagDetection({ worldPos: at, label: 'sofa', now: 1, sessionId: 's' })!
  assert.deepEqual(sofa.facts, { category: 'Furniture' }, 'the group the menu files the label under')
  assert.deepEqual(sofa.factSources, { category: 'user' })
  const named = manualTagDetection({ worldPos: at, label: 'Espresso machine', now: 1, sessionId: 's', category: 'Appliances' })!
  assert.deepEqual(named.facts, { category: 'Appliances' }, 'a typed name filed under the group that was open')
  const lamp = manualTagDetection({ worldPos: at, label: 'lamp', now: 1, sessionId: 's' })!
  assert.equal(lamp.facts, undefined, 'the menu files a lamp under no category, so none is stored')
  const unfiled = manualTagDetection({ worldPos: at, label: 'sofa', now: 1, sessionId: 's', category: null })!
  assert.equal(unfiled.facts, undefined, 'a null category is none, whatever the label')
  const otherInGroup = manualTagDetection({ worldPos: at, label: 'other', now: 1, sessionId: 's', category: 'Office' })!
  assert.deepEqual(otherInGroup.facts, { category: 'Office' })
  assert.equal(manualTagCategory('sofa', 'furniture' as never), null, 'only Memory\'s spelling is stored')
})

test('a headset tag keeps the scene object its ray hit, and a phone tap keeps where it was tapped', () => {
  const headset = manualTagDetection({ worldPos: { x: 0, y: 0, z: -1 }, label: 'tv', now: 1, sessionId: 's', sceneObjectId: 'mesh-3' })
  assert.equal(headset?.sceneObjectId, 'mesh-3')
  const tapped = manualTagDetection({ worldPos: { x: 0, y: 0, z: -1 }, label: 'tv', now: 1, sessionId: 's', imagePoint: { x: 0.2, y: 1.4 } })
  assert.deepEqual(tapped?.bbox, [0.2, 1, 0.2, 1])
})

test('a tag with no name or no usable spot is not made', () => {
  assert.equal(manualTagDetection({ worldPos: { x: 0, y: 0, z: -1 }, label: '   ', now: 1, sessionId: 's' }), null)
  assert.equal(manualTagDetection({ worldPos: { x: NaN, y: 0, z: -1 }, label: 'tv', now: 1, sessionId: 's' }), null)
  assert.equal(cleanTagLabel(42), null)
  assert.equal(cleanTagLabel('x'.repeat(200))?.length, 80)
})

test('headingOf keeps the yaw and drops the pitch and roll; straight up or nothing is no turn', () => {
  const pitchDown = { x: -Math.sin(Math.PI / 8), y: 0, z: 0, w: Math.cos(Math.PI / 8) }
  assert.deepEqual(headingOf(pitchDown), { x: 0, y: 0, z: 0, w: 1 })
  assert.deepEqual(headingOf(null), { x: 0, y: 0, z: 0, w: 1 })
  const lookUp = { x: Math.sin(Math.PI / 4), y: 0, z: 0, w: Math.cos(Math.PI / 4) }
  assert.deepEqual(headingOf(lookUp), { x: 0, y: 0, z: 0, w: 1 })
})

test('manual tag keys are unique, under their own prefix', () => {
  const a = manualTagKey()
  const b = manualTagKey()
  assert.ok(a.startsWith(MANUAL_TAG_KEY_PREFIX))
  assert.notEqual(a, b)
  assert.equal(manualTagKey('abc'), 'user:abc')
})
