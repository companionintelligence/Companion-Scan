/**
 * A tag at the 2 m default, and the later sighting that finds its surface (src/spatial/resolver.ts).
 *
 * The default is 2 m along the capture ray: the bearing is measured and the depth is made up. So a later sighting that
 * found a surface is the same object when it lies near that line, wherever along it, and the tag moves there.
 *
 * Every sighting here goes through resolveDetections, as a photo does.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-tag-surface-placement.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { mergeDetections, mergeWithTargets, resolveDetections } from '../../../src/spatial/resolver.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'
import { DetectionStore, editedDetection } from '../../../src/scene/store.ts'
import { manualTagDetection } from '../../../src/scene/manual-tag.ts'
import type { ARProvider, Pose } from '../../../src/ar/provider.ts'
import type { ObjectBox, Vec3 } from '../../../src/world/types.ts'

const LEVEL = { x: 0, y: 0, z: 0, w: 1 }
const CENTRE: [number, number, number, number] = [0.4, 0.4, 0.6, 0.6]

// Three places to stand, and a chair 3 m from the first.
const FRONT = { x: 0, y: 1.5, z: 0 }
const RIGHT = { x: 1.5, y: 1.5, z: -0.5 }
const LEFT = { x: -1.5, y: 1.5, z: -0.5 }
const CHAIR = { x: 0, y: 1, z: -3 }

let photos = 0

interface Look {
  /** The hit test finds a surface at the point aimed at. Otherwise nothing is mapped, and the 2 m default is used. */
  surface: boolean
  label?: string
  /** The objects' boxes in the photo; one at its centre by default. */
  boxes?: Array<[number, number, number, number]>
  /** The photo has no camera model (the phone was not tracking): the default is straight ahead, not through the box. */
  noCamera?: boolean
}

/** One photo taken from `from`, aimed at `at`: what resolveDetections makes of it. */
async function see(from: Vec3, at: Vec3, look: Look): Promise<WorldDetection[]> {
  const camera = new THREE.PerspectiveCamera(60, 0.75, 0.01, 1000)
  camera.position.set(from.x, from.y, from.z)
  camera.lookAt(at.x, at.y, at.z)
  camera.updateMatrixWorld(true)
  const q = camera.quaternion
  const pose: Pose = { position: { ...from }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } }
  const distance = camera.position.distanceTo(new THREE.Vector3(at.x, at.y, at.z))
  const hit = look.surface ? { position: { ...at }, rotation: LEVEL, distance } : null
  const provider = { hitTest: () => hit, getPose: () => pose } as unknown as ARProvider
  const label = look.label ?? 'chair'
  const detections = (look.boxes ?? [CENTRE]).map((bbox) => ({ label, bbox, confidence: 0.8, description: `a ${label}` }))
  const { log, warn } = console
  console.log = () => {}
  console.warn = () => {}
  try {
    const captureCamera = look.noCamera ? undefined : camera
    return await resolveDetections(detections, ++photos * 1000, { provider, cameraPose: pose, captureCamera })
  } finally {
    console.log = log
    console.warn = warn
  }
}

/** The scan after each photo is merged into it, in order. */
function scanOf(...captures: WorldDetection[][]): Map<string, WorldDetection> {
  return captures.reduce((scan, capture) => mergeDetections(scan, capture), new Map<string, WorldDetection>())
}

function only(scan: Map<string, WorldDetection>): WorldDetection {
  assert.equal(scan.size, 1, `one tag, not ${scan.size}: ${[...scan.keys()].join(' ')}`)
  return [...scan.values()][0]!
}

function near(actual: Vec3 | undefined, expected: Vec3, what = 'position'): void {
  assert.ok(actual, what)
  const off = Math.hypot(actual.x - expected.x, actual.y - expected.y, actual.z - expected.z)
  assert.ok(off < 1e-6, `${what}: ${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`)
}

test('only a default position records where the camera was, and the tag drops it once it is on a surface', async () => {
  const unmapped = await see(FRONT, CHAIR, { surface: false })
  near(unmapped[0]?.seenFrom, FRONT)
  const placed = await see(FRONT, CHAIR, { surface: true })
  assert.equal(placed[0]?.seenFrom, undefined)
  assert.equal('seenFrom' in only(scanOf(unmapped, placed)), false)
})

test('a tag at the 2 m default moves onto the surface a later photo finds, and no second tag is added', async () => {
  for (const [where, z] of [['short of the default', -1.2], ['close to the default', -1.75], ['past the default', -3.5]] as const) {
    const object = { x: 0, y: 1.5, z }
    const unmapped = await see(FRONT, object, { surface: false })
    assert.equal(unmapped[0]?.placement, 'fallback')
    near(unmapped[0]?.worldPos, { x: 0, y: 1.5, z: -2 }, 'the default')

    const tag = only(scanOf(unmapped, await see(FRONT, object, { surface: true })))
    near(tag.worldPos, object, where)
    assert.equal(tag.placement, 'hit-test', where)
    assert.equal(tag.observations.length, 2, where)
  }
})

test('a capture with no camera model puts the default straight ahead, and that line is matched too', async () => {
  const unmapped = await see(FRONT, CHAIR, { surface: false, noCamera: true })
  assert.equal(unmapped[0]?.placement, 'fallback')
  near(unmapped[0]?.seenFrom, FRONT)
  near(only(scanOf(unmapped, await see(RIGHT, CHAIR, { surface: true }))).worldPos, CHAIR)
})

test('the surface can be found from another spot: it is the object when it lies on the line the default was put on', async () => {
  const tag = only(scanOf(await see(FRONT, CHAIR, { surface: false }), await see(RIGHT, CHAIR, { surface: true })))
  near(tag.worldPos, CHAIR)
  assert.equal(tag.placement, 'hit-test')
})

test('several default tags of one object, each from its own spot, become one tag on the surface', async () => {
  const walk = [
    await see(FRONT, CHAIR, { surface: false }),
    await see(RIGHT, CHAIR, { surface: false }),
    await see(LEFT, CHAIR, { surface: false }),
  ]
  assert.equal(scanOf(...walk).size, 3, 'with no depth the three are apart')

  const tag = only(scanOf(...walk, await see(FRONT, CHAIR, { surface: true })))
  near(tag.worldPos, CHAIR)
  assert.equal(tag.observations.length, 4, 'every sighting is kept')
})

test('a default tag made after the object was on its surface is folded in by the next surface sighting', async () => {
  const placed = await see(FRONT, CHAIR, { surface: true })
  const walking = await see(RIGHT, CHAIR, { surface: false })
  const tag = only(scanOf(placed, walking, await see(LEFT, CHAIR, { surface: true })))
  near(tag.worldPos, CHAIR)
  assert.equal(tag.observations.length, 3)
})

test('a surface off that line is another object, and so is another label on it', async () => {
  const unmapped = await see(FRONT, CHAIR, { surface: false })
  const aside = scanOf(unmapped, await see(FRONT, { x: 1.2, y: 1, z: -3 }, { surface: true }))
  assert.equal(aside.size, 2)
  assert.equal([...aside.values()][0]?.placement, 'fallback', 'the default tag is as it was')
  near([...aside.values()][0]?.worldPos, unmapped[0]!.worldPos)

  assert.equal(scanOf(unmapped, await see(FRONT, CHAIR, { surface: true, label: 'table' })).size, 2)
})

test('a surface further down the line than a hit test is believed does not claim the tag', async () => {
  const far = { x: 0, y: 1.5, z: -6.5 }
  const unmapped = await see(FRONT, far, { surface: false })
  assert.equal(scanOf(unmapped, await see({ x: 0, y: 1.5, z: -5 }, far, { surface: true })).size, 2)
})

test('a tag a person placed is never moved or taken away', async () => {
  // Placed 2 m out on the line the chair is then seen along, which is where a default tag of it would be.
  const [unmapped] = await see(FRONT, CHAIR, { surface: false })
  const manual = manualTagDetection({ worldPos: unmapped!.worldPos, label: 'chair', now: 1, sessionId: 's' })!
  const scan = mergeDetections(new Map([['user:1', manual]]), await see(FRONT, CHAIR, { surface: true }))
  assert.equal(scan.size, 2, 'the chair on its surface is its own tag')
  assert.deepEqual(scan.get('user:1'), manual)
})

test('a tag a person placed takes in the default tag of its object, and stays where it was put', async () => {
  const manual = manualTagDetection({ worldPos: CHAIR, label: 'chair', now: 1, sessionId: 's' })!
  const withDefault = mergeDetections(new Map([['user:1', manual]]), await see(FRONT, CHAIR, { surface: false }))
  assert.equal(withDefault.size, 2, 'a default tag 1 m from it is another tag until a surface says otherwise')

  const scan = mergeDetections(withDefault, await see(RIGHT, CHAIR, { surface: true }))
  assert.equal(scan.size, 1)
  const kept = scan.get('user:1')!
  assert.deepEqual(kept.worldPos, manual.worldPos)
  assert.equal(kept.placement, 'manual')
  assert.equal(kept.origin, 'user')
  assert.equal(kept.label, 'chair')
  assert.equal(kept.observations.length, 3, 'its own, the default tag\'s and the new one')
})

test('a default tag a person renamed still moves onto its surface: they named it, they did not place it', async () => {
  const [unmapped] = await see(FRONT, CHAIR, { surface: false })
  const renamed = editedDetection(unmapped!, { label: 'armchair' })!
  const tag = only(mergeDetections(new Map([['chair:k', renamed]]), await see(FRONT, CHAIR, { surface: true })))
  near(tag.worldPos, CHAIR)
  assert.equal(tag.label, 'armchair')
  assert.equal(tag.labelSource, 'user')
})

test('a default tag a person wrote on is never folded into another', async () => {
  const placed = scanOf(await see(FRONT, CHAIR, { surface: true }), await see(RIGHT, CHAIR, { surface: false }))
  assert.equal(placed.size, 2)
  const [key, ghost] = [...placed].find(([, det]) => det.placement === 'fallback')!
  const written = editedDetection(ghost, { description: 'the one that wobbles' })!
  placed.set(key, written)

  const scan = mergeDetections(placed, await see(LEFT, CHAIR, { surface: true }))
  assert.equal(scan.size, 2)
  assert.deepEqual(scan.get(key), written)
})

test('two default tags from one photo are two objects: a surface sighting moves only one of them', async () => {
  // Left and right in one photo, then one surface between their two lines, near both.
  const ahead = { x: 0, y: 1.5, z: -1 }
  const pair = await see(FRONT, ahead, { surface: false, boxes: [[0.15, 0.4, 0.35, 0.6], [0.65, 0.4, 0.85, 0.6]] })
  assert.equal(scanOf(pair).size, 2)

  const scan = scanOf(pair, await see(FRONT, ahead, { surface: true }))
  assert.equal(scan.size, 2)
  assert.deepEqual([...scan.values()].map((det) => det.placement).sort(), ['fallback', 'hit-test'])
})

test('the store drops the tags a merge folded away, and the photos that named one name the tag that took it in', async () => {
  const store = new DetectionStore()
  store.startArRun()
  store.onDetectionRemoved(() => assert.fail('no person deleted a tag'))
  /** One photo through the capture path's writes (src/main.ts). */
  let index = 0
  const capture = async (detections: WorldDetection[]) => {
    const record = await store.putCapture({
      captureIndex: ++index, timestamp: index, blob: new Blob(['frame']),
      pose: { position: { ...FRONT }, rotation: { ...LEVEL } },
    })
    assert.ok(record)
    const { merged, targets, folded } = mergeWithTargets(store.currentRunDetections(), detections)
    await store.upsert(merged, new Map(), folded)
    await store.attachDetections(record.captureId, targets)
    return record.captureId
  }
  const captures = [
    await capture(await see(FRONT, CHAIR, { surface: false })),
    await capture(await see(RIGHT, CHAIR, { surface: false })),
    await capture(await see(LEFT, CHAIR, { surface: true })),
  ]

  const key = [...store.currentRunDetections().keys()]
  assert.equal(key.length, 1)
  assert.equal(store.detections.size, 1, 'the folded tag is gone from the record, not only from view')
  for (const id of captures) assert.deepEqual(store.getCapture(id)?.detectionKeys, key)
})

test('two objects on real surfaces still follow the 0.4 m rule', async () => {
  const at = (x: number) => see(FRONT, { x, y: 1, z: -2 }, { surface: true })
  assert.equal(scanOf(await at(0), await at(0.5)).size, 2)
  assert.equal(scanOf(await at(0), await at(0.3)).size, 1)
  near(only(scanOf(await at(0), await at(0.3))).worldPos, { x: 0, y: 1, z: -2 }, 'a surface tag does not move')

  // A default tag taken by the first of two surface objects does not draw the second in.
  const unmapped = await see(FRONT, { x: 0, y: 1, z: -2 }, { surface: false })
  assert.equal(scanOf(unmapped, await at(0), await at(0.5)).size, 2)
})

test('a later default sighting does not move a tag that is on its surface', async () => {
  const object = { x: 0, y: 1.5, z: -2.2 }
  const tag = only(scanOf(await see(FRONT, object, { surface: true }), await see(FRONT, object, { surface: false })))
  near(tag.worldPos, object)
  assert.equal(tag.placement, 'hit-test')
})

test('a sighting adopted onto a measured box claims a default tag whose line runs through the box', async () => {
  // Aimed at one end of a 2 m sofa, whose centre is 0.8 m off that line.
  const unmapped = await see(FRONT, { x: 0.8, y: 0.5, z: -3 }, { surface: false, label: 'sofa' })
  const box: ObjectBox = { center: { x: 0, y: 0.4, z: -3 }, rotation: LEVEL, size: { x: 2, y: 0.8, z: 0.9 }, basis: 'scene-volume' }
  const [hit] = await see(FRONT, box.center, { surface: true, label: 'sofa' })
  const adopted: WorldDetection = { ...hit!, placement: 'scene-volume', sceneObjectId: 'vol-sofa', obb: box }

  const tag = only(scanOf(unmapped, [adopted]))
  near(tag.worldPos, box.center)
  assert.equal(tag.placement, 'scene-volume')
  assert.deepEqual(tag.obb, box)
})
