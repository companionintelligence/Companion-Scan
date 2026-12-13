/**
 * What the scene store adds for tags that outlive their upload (src/scene/store.ts):
 *
 *  - each detection gets a stable objectId once and keeps it (TAM-4), which the exports write and the server keys by;
 *  - a person's label and description are held to the limits every client and the server keep (TAM-11);
 *  - each edit that changed a detection is told to onDetectionEdited listeners, which send it to the scans the tag
 *    already went up in (TAM-5, src/scene/uploaded-tags.ts).
 *
 * The store is run without open(), so it has no database and every save is accepted in memory, as in
 * detection_store.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/store_tag_edits.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DetectionStore, editedDetection } from '../../../src/scene/store.ts'
import { isObjectId } from '../../../src/shared/object-id.ts'
import { MAX_DESCRIPTION_CHARS, MAX_LABEL_CHARS } from '../../../src/shared/tag-limits.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'

function detection(label: string, x = 0, extra: Partial<WorldDetection> = {}): WorldDetection {
  return {
    label,
    confidence: 0.8,
    description: `a ${label}`,
    bbox: [0.2, 0.2, 0.5, 0.5],
    detectionId: `det-${label}-${x}`,
    observations: [],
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

test('a detection saved without an objectId gets one, and a capture that finds it again keeps it', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('chair:k', detection('chair')), new Map())
  const id = store.getDetection('chair:k')?.objectId
  assert.equal(isObjectId(id), true)
  // The sighting a capture merges in is the record without the field, as a record from before objectIds was.
  await store.upsert(one('chair:k', detection('chair', 0, { confidence: 0.9 })), new Map())
  assert.equal(store.getDetection('chair:k')?.objectId, id)
})

test('an objectId the detection already has is kept: the resolver mints it when the object is first seen', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('chair:k', detection('chair', 0, { objectId: 'chair-object-1' })), new Map())
  assert.equal(store.getDetection('chair:k')?.objectId, 'chair-object-1')
  await store.addDetection('user:1', detection('lamp', 1, { origin: 'user', objectId: 'lamp-object-1' }))
  assert.equal(store.getDetection('user:1')?.objectId, 'lamp-object-1')
  await store.addDetection('user:2', detection('plant', 2, { origin: 'user' }))
  const minted = store.getDetection('user:2')?.objectId
  assert.equal(isObjectId(minted), true)
  assert.notEqual(minted, store.getDetection('chair:k')?.objectId)
})

test('a label is held to MAX_LABEL_CHARS and a description to MAX_DESCRIPTION_CHARS, as the server holds them', () => {
  const det = detection('sofa')
  const edited = editedDetection(det, { label: `  ${'L'.repeat(120)} `, description: 'D'.repeat(900) })
  assert.equal(edited?.label, 'L'.repeat(MAX_LABEL_CHARS))
  assert.equal(edited?.description, 'D'.repeat(MAX_DESCRIPTION_CHARS))
  // A label with runs of white space is stored as the server and the add-tag sheet store it.
  assert.equal(editedDetection(det, { label: ' big \n sofa ' })?.label, 'big sofa')
})

test('each edit a person makes is told, with the detection before and after it, until the listener stops', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('chair:k', detection('chair')), new Map())
  const heard: Array<{ key: string; before: string; after: string; objectId: string | undefined }> = []
  const stop = store.onDetectionEdited((key, before, after) => {
    heard.push({ key, before: before.label, after: after.label, objectId: after.objectId })
  })
  assert.equal(await store.updateDetection('chair:k', { label: 'armchair' }), true)
  assert.deepEqual(heard, [{ key: 'chair:k', before: 'chair', after: 'armchair', objectId: store.getDetection('chair:k')?.objectId }])
  // A refused edit (facts that fail the server's checks) changes nothing and is not told.
  assert.equal(await store.updateDetection('chair:k', { facts: { massG: -1 } }), false)
  assert.equal(heard.length, 1)
  stop()
  await store.updateDetection('chair:k', { label: 'recliner' })
  assert.equal(heard.length, 1)
})

test('a record a merge folds into another is told with the one that took it in, and no removal listener hears of it', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(new Map([['chair:a', detection('chair', 0)], ['chair:b', detection('chair', 2, { placement: 'fallback' })]]), new Map())
  const [kept, gone] = [store.getDetection('chair:a')!, store.getDetection('chair:b')!]
  const folded: Array<[string | undefined, string | undefined]> = []
  const removed: string[] = []
  store.onDetectionFolded((from, into) => folded.push([from.objectId, into.objectId]))
  store.onDetectionRemoved((key) => removed.push(key))
  await store.upsert(one('chair:a', detection('chair', 0, { confidence: 0.9 })), new Map(), new Map([['chair:b', 'chair:a']]))
  assert.deepEqual(folded, [[gone.objectId, kept.objectId]])
  assert.deepEqual(removed, [])
  assert.equal(store.getDetection('chair:b'), undefined)
})

test('a listener that throws does not undo the edit or stop the others', async () => {
  const store = new DetectionStore()
  store.startArRun('run')
  await store.upsert(one('chair:k', detection('chair')), new Map())
  const heard: string[] = []
  store.onDetectionEdited(() => {
    throw new Error('the network code failed')
  })
  store.onDetectionEdited((_key, _before, after) => heard.push(after.label))
  const warn = console.warn
  console.warn = () => {}
  try {
    assert.equal(await store.updateDetection('chair:k', { label: 'armchair' }), true)
  } finally {
    console.warn = warn
  }
  assert.equal(store.getDetection('chair:k')?.label, 'armchair')
  assert.deepEqual(heard, ['armchair'])
})
