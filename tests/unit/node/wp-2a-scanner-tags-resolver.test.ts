/**
 * WP-2A scanner tags, the resolver: facts lineage, the scene tier (tier 0) and the merge rules.
 *
 *  - resolveDetections normalises the model's `attributes` into `facts` with the source 'vision', keeps the model's
 *    label as `aiLabel`, records which tier placed each object (`placement`), and drops the raw words;
 *  - tier 0 calls placeDetectionOnScene (src/spatial/scene-raycast.ts) when the provider has a scene, with the capture
 *    camera and the box mapped the way the other tiers map it, and an adopted scene volume brings measured facts; on a
 *    scene of ARCore's planes alone its estimate waits until the hit test and the point cloud have missed;
 *  - mergeDetections merges facts by source, never replaces a person's label, description or facts, matches later
 *    sightings on `aiLabel` (a relabelled pin no longer duplicates), on the adopted scene object, and inside a measured box.
 *
 * placeDetectionOnScene is a stub until the scene package fills it, so this file replaces the module with a fake whose
 * answer each test sets (a load hook, as wp-ar-run-views.test.ts uses; Node runs each test file in its own process).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-2a-scanner-tags-resolver.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import * as THREE from 'three'
import type { ARProvider, HitResult, Pose, SceneCapability } from '../../../src/ar/provider.ts'
import type { RawDetection } from '../../../src/inference/prompt.ts'
import type { PointCloud } from '../../../src/scene/pointcloud.ts'
import type { ObjectBox, SceneGraphSummary, SceneVolume } from '../../../src/world/types.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'

// ── A fake scene tier ──────────────────────────────────────────────────────────────────────────────

interface SceneCall {
  scene: SceneGraphSummary
  camera: { position: unknown; quaternion: unknown; fovYDeg: number; aspect: number }
  bbox: [number, number, number, number]
  label: string
  meshGeometry: unknown
}

const FAKE_SCENE_RAYCAST = `
export function placeDetectionOnScene(scene, camera, bbox, label, meshGeometry) {
  const calls = (globalThis.__sceneCalls ??= [])
  calls.push({ scene, camera, bbox, label, meshGeometry })
  const answer = globalThis.__scenePlacement
  if (typeof answer === 'function') return answer(scene, camera, bbox, label, meshGeometry)
  return answer ?? null
}
`

registerHooks({
  load(url, context, nextLoad) {
    if (/\/src\/spatial\/scene-raycast\.ts$/.test(url)) return { format: 'module', source: FAKE_SCENE_RAYCAST, shortCircuit: true }
    return nextLoad(url, context)
  },
})

const g = globalThis as unknown as { __sceneCalls?: SceneCall[]; __scenePlacement?: unknown }
const { resolveDetections, mergeDetections, mergeTargets, matchLabelOf, sceneObjectFacts, isMeasuredBox } =
  await import('../../../src/spatial/resolver.ts')

function setPlacement(answer: unknown): void {
  g.__sceneCalls = []
  g.__scenePlacement = answer
}

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────────────

const POSE: Pose = { position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }

function camera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(60, 0.75, 0.01, 1000)
  cam.position.set(0, 1.5, 0)
  cam.updateMatrixWorld(true)
  return cam
}

interface FakeProvider extends ARProvider {
  hitCalls: number
}

function provider(options: { hit?: HitResult | null; sceneGraph?: SceneCapability; map?: (x: number, y: number) => { x: number; y: number } } = {}): FakeProvider {
  const p = {
    hitCalls: 0,
    start: () => Promise.resolve(),
    stop: () => {},
    captureFrame: () => Promise.reject(new Error('not used')),
    hitTest(): HitResult | null {
      p.hitCalls++
      return options.hit ?? null
    },
    featurePoints: () => [],
    getPose: () => POSE,
    isTracking: () => true,
    getCameraFovY: () => 60,
    getCameraAspect: () => 0.75,
    ...(options.sceneGraph ? { sceneGraph: options.sceneGraph } : {}),
    ...(options.map ? { imagePointToHitTestPoint: (x: number, y: number) => options.map!(x, y) } : {}),
  }
  return p as unknown as FakeProvider
}

function summary(parts: Partial<SceneGraphSummary> = {}): SceneGraphSummary {
  return { version: 1, source: 'webxr', floorY: 0, ceilingY: null, planes: [], meshes: [], volumes: [], ...parts }
}

const SOFA_VOLUME: SceneVolume = {
  id: 'vol-sofa',
  semanticLabel: 'sofa',
  rawSemanticLabel: 'couch',
  center: { x: 0, y: 0.4, z: -2 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  size: { x: 2, y: 0.8, z: 0.9 },
  source: 'webxr',
}

function fakeScene(scene: SceneGraphSummary): SceneCapability & { snapshots: number } {
  const cap = {
    snapshots: 0,
    snapshot(): SceneGraphSummary {
      cap.snapshots++
      return structuredClone(scene)
    },
    meshGeometry: () => null,
    counts: () => ({ planes: scene.planes.length, meshes: scene.meshes.length, volumes: scene.volumes.length }),
    roomSetupAvailable: false,
    startRoomSetup: async () => false,
    onChange: () => () => {},
  }
  return cap
}

const HIT: HitResult = { position: { x: 0.1, y: 0.5, z: -2 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, distance: 2 }

function sofa(attributes?: RawDetection['attributes']): RawDetection {
  return {
    label: 'sofa',
    bbox: [0.3, 0.4, 0.7, 0.8],
    confidence: 0.8,
    description: 'grey sofa',
    ...(attributes ? { attributes } : {}),
  }
}

const SOFA_WORDS: RawDetection['attributes'] = {
  name: 'grey fabric sofa',
  colors: ['Grey'],
  materials: 'fabric, wood',
  dimensions: '180 x 80 x 75 cm',
  mass: 'about 40 kg',
  condition: 'good',
}

const quiet = <T>(run: () => Promise<T>): Promise<T> => {
  const saved = { log: console.log, warn: console.warn }
  console.log = () => {}
  console.warn = () => {}
  return run().finally(() => {
    console.log = saved.log
    console.warn = saved.warn
  })
}

// ── Facts lineage ──────────────────────────────────────────────────────────────────────────────────

test('the model\'s words become facts in Memory\'s units, each from the vision model, and the words are not kept', async () => {
  const [det] = await quiet(() => resolveDetections([sofa(SOFA_WORDS)], 1000, { provider: provider({ hit: HIT }) }))
  assert.ok(det)
  assert.deepEqual(det.facts, {
    name: 'grey fabric sofa', condition: 'good', colors: ['grey'], materials: ['fabric', 'wood'],
    lengthMm: 1800, widthMm: 800, heightMm: 750, massG: 40000,
  })
  for (const key of Object.keys(det.facts ?? {})) assert.equal(det.factSources?.[key as keyof typeof det.factSources], 'vision', key)
  assert.equal('attributes' in det, false, 'the raw words stay behind; facts is the one copy')
  assert.equal(det.observations[0]?.facts?.massG, 40000, 'the sighting carries what the model said at it')
})

test('a detection made by the model records its label as aiLabel, its source, its origin and the tier that placed it', async () => {
  const [det] = await quiet(() => resolveDetections([sofa()], 1000, { provider: provider({ hit: HIT }) }))
  assert.equal(det?.aiLabel, 'sofa')
  assert.equal(det?.labelSource, 'vision')
  assert.equal(det?.origin, 'vision')
  assert.equal(det?.placement, 'hit-test')
  assert.equal(det?.facts, undefined, 'no words, no facts')
  assert.equal(det?.factSources, undefined)
})

test('a measurement the model wrote without a unit is dropped, not guessed', async () => {
  const [det] = await quiet(() => resolveDetections([sofa({ dimensions: '180 x 80 x 75', mass: '40' , colors: 'grey' })], 1000, { provider: provider({ hit: HIT }) }))
  assert.deepEqual(det?.facts, { colors: ['grey'] })
})

test('each tier records its placement: the point cloud and the fallback too', async () => {
  const cloud = { count: 1, toFloat32Array: () => new Float32Array([0, 1.5, -2]) } as unknown as PointCloud
  const center: RawDetection = { ...sofa(), bbox: [0.4, 0.4, 0.6, 0.6] }
  const [onCloud] = await quiet(() => resolveDetections([center], 1000, { provider: provider(), captureCamera: camera(), pointCloud: cloud }))
  assert.equal(onCloud?.placement, 'point-cloud')
  const [fallback] = await quiet(() => resolveDetections([center], 1000, { provider: provider(), captureCamera: camera() }))
  assert.equal(fallback?.placement, 'fallback')
  const [ahead] = await quiet(() => resolveDetections([center], 1000, { provider: provider(), cameraPose: POSE }))
  assert.equal(ahead?.placement, 'fallback')
  const [async] = await quiet(() => resolveDetections([center], 1000, {
    provider: provider(), cameraPose: POSE, asyncHitTest: async () => HIT,
  }))
  assert.equal(async?.placement, 'hit-test')
})

// ── Tier 0: the scene ──────────────────────────────────────────────────────────────────────────────

const ADOPTED_BOX: ObjectBox = {
  center: { ...SOFA_VOLUME.center }, rotation: { ...SOFA_VOLUME.rotation }, size: { ...SOFA_VOLUME.size }, basis: 'scene-volume',
}

test('tier 0 runs first when the provider has a scene: an adopted volume places the object and brings measured facts', async () => {
  setPlacement({ worldPos: { ...SOFA_VOLUME.center }, placement: 'scene-volume', sceneObjectId: 'vol-sofa', obb: ADOPTED_BOX, distanceM: 2.1, hitTag: 'sofa' })
  const scene = fakeScene(summary({ volumes: [SOFA_VOLUME] }))
  const p = provider({ hit: HIT, sceneGraph: scene })
  const [det] = await quiet(() => resolveDetections([sofa(SOFA_WORDS)], 1000, { provider: p, captureCamera: camera(), cameraPose: POSE }))
  assert.ok(det)
  assert.equal(p.hitCalls, 0, 'the hit test is not asked once the scene answered')
  assert.equal(det.placement, 'scene-volume')
  assert.equal(det.sceneObjectId, 'vol-sofa')
  assert.deepEqual(det.obb, ADOPTED_BOX)
  assert.deepEqual(det.worldPos, SOFA_VOLUME.center)
  // The box's sides as length, width and height, and the category its tag implies, all measured.
  assert.equal(det.facts?.lengthMm, 2000)
  assert.equal(det.facts?.widthMm, 900)
  assert.equal(det.facts?.heightMm, 800)
  assert.equal(det.facts?.category, 'furniture')
  for (const key of ['lengthMm', 'widthMm', 'heightMm', 'category'] as const) assert.equal(det.factSources?.[key], 'measured', key)
  // What only the model knew stays the model's.
  assert.equal(det.facts?.massG, 40000)
  assert.equal(det.factSources?.massG, 'vision')
  assert.deepEqual(det.facts?.colors, ['grey'])
  assert.equal(det.factSources?.colors, 'vision')
  // The sighting records what the model said, not the measurement.
  assert.equal(det.observations[0]?.facts?.lengthMm, 1800)
})

test('tier 0 is given the capture camera and the box mapped by the provider, as the other tiers map the centre', async () => {
  setPlacement(null)
  const scene = fakeScene(summary({ volumes: [SOFA_VOLUME] }))
  const p = provider({ hit: HIT, sceneGraph: scene, map: (x, y) => ({ x: x * 0.5 + 0.25, y }) })
  await quiet(() => resolveDetections([{ ...sofa(), bbox: [0.1, 0.2, 0.3, 0.4] }], 1000, {
    provider: p, captureCamera: camera(), cameraPose: POSE, imageSize: { width: 1280, height: 720 }, viewportSize: { width: 400, height: 800 },
  }))
  const call = g.__sceneCalls?.[0]
  assert.ok(call, 'the scene tier was asked')
  assert.deepEqual(call.bbox.map((n) => Math.round(n * 1000) / 1000), [0.3, 0.2, 0.4, 0.4])
  assert.deepEqual(call.camera, { position: { x: 0, y: 1.5, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, fovYDeg: 60, aspect: 0.75 })
  assert.equal(call.label, 'sofa')
  assert.equal(typeof call.meshGeometry, 'function', 'and a way to read a mesh\'s triangles')
  assert.equal(call.scene.volumes[0]?.id, 'vol-sofa')
})

test('tier 0 with no answer falls through to the hit test, which then places the object', async () => {
  setPlacement(null)
  const p = provider({ hit: HIT, sceneGraph: fakeScene(summary({ volumes: [SOFA_VOLUME] })) })
  const [det] = await quiet(() => resolveDetections([sofa()], 1000, { provider: p, captureCamera: camera(), cameraPose: POSE }))
  assert.equal(g.__sceneCalls?.length, 1)
  assert.equal(p.hitCalls, 1)
  assert.equal(det?.placement, 'hit-test')
  assert.equal(det?.sceneObjectId, undefined)
  assert.equal(det?.obb, undefined)
})

test('tier 0 that throws, or answers a position that is not finite, falls through', async () => {
  setPlacement(() => { throw new Error('raycast failed') })
  const scene = fakeScene(summary({ volumes: [SOFA_VOLUME] }))
  const [thrown] = await quiet(() => resolveDetections([sofa()], 1000, { provider: provider({ hit: HIT, sceneGraph: scene }), captureCamera: camera(), cameraPose: POSE }))
  assert.equal(thrown?.placement, 'hit-test')
  setPlacement({ worldPos: { x: NaN, y: 0, z: 0 }, placement: 'scene-plane', distanceM: 1 })
  const [nan] = await quiet(() => resolveDetections([sofa()], 1000, { provider: provider({ hit: HIT, sceneGraph: scene }), captureCamera: camera(), cameraPose: POSE }))
  assert.equal(nan?.placement, 'hit-test')
  assert.ok(Number.isFinite(nan?.worldPos.x))
})

test('tier 0 is not asked without a scene, with an empty scene, or without a capture camera', async () => {
  setPlacement({ worldPos: { x: 0, y: 0, z: -1 }, placement: 'scene-plane', distanceM: 1 })
  await quiet(() => resolveDetections([sofa()], 1000, { provider: provider({ hit: HIT }), captureCamera: camera() }))
  await quiet(() => resolveDetections([sofa()], 1000, { provider: provider({ hit: HIT, sceneGraph: fakeScene(summary()) }), captureCamera: camera() }))
  await quiet(() => resolveDetections([sofa()], 1000, { provider: provider({ hit: HIT, sceneGraph: fakeScene(summary({ volumes: [SOFA_VOLUME] })) }), cameraPose: POSE }))
  assert.equal(g.__sceneCalls?.length, 0)
})

test('the scene is read once per capture, however many objects it has', async () => {
  setPlacement(null)
  const scene = fakeScene(summary({ volumes: [SOFA_VOLUME] }))
  await quiet(() => resolveDetections([sofa(), { ...sofa(), label: 'lamp' }, { ...sofa(), label: 'tv' }], 1000, {
    provider: provider({ hit: HIT, sceneGraph: scene }), captureCamera: camera(), cameraPose: POSE,
  }))
  assert.equal(scene.snapshots, 1)
  assert.equal(g.__sceneCalls?.length, 3)
})

test('a plane hit places the object on the scene but measures nothing about it', async () => {
  setPlacement({
    worldPos: { x: 0, y: 0.75, z: -1.5 }, placement: 'scene-plane', distanceM: 1.6,
    obb: { center: { x: 0, y: 0.9, z: -1.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 0.3, y: 0.3, z: 0.3 }, basis: 'bbox-at-distance' },
  })
  const [det] = await quiet(() => resolveDetections([sofa(SOFA_WORDS)], 1000, {
    provider: provider({ hit: HIT, sceneGraph: fakeScene(summary({ volumes: [SOFA_VOLUME] })) }), captureCamera: camera(), cameraPose: POSE,
  }))
  assert.equal(det?.placement, 'scene-plane')
  assert.equal(det?.obb?.basis, 'bbox-at-distance')
  assert.equal(det?.facts?.lengthMm, 1800, 'the model\'s estimate stays')
  assert.equal(det?.factSources?.lengthMm, 'vision')
})

// A scene of planes alone (the Android app's ARCore planes, src/ar/native-scene.ts) cannot see the object itself, so its
// estimate waits for ARCore's hit test and feature points (review C1). The end-to-end case, with the real raycast, is in
// tests/unit/node/wp-2a-scanner-tags-planes-only.test.ts.

const FLOOR_PLANE: SceneGraphSummary['planes'][number] = {
  id: 'arplane-1', semanticLabel: 'floor', rawSemanticLabel: 'HORIZONTAL_UPWARD_FACING', orientation: 'horizontal',
  pose: { position: { x: 0, y: 0, z: -2 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  polygon: [[-3, -3], [3, -3], [3, 3], [-3, 3]], outline: [[-3, 0, -5], [3, 0, -5], [3, 0, 1], [-3, 0, 1]], areaM2: 36, source: 'arcore',
}

/** Where the floor behind the object puts it: past it, and sized for the floor's distance. */
const FLOOR_ESTIMATE = {
  worldPos: { x: 0, y: 0.1, z: -2.75 }, placement: 'scene-plane', distanceM: 3.05, hitTag: 'floor',
  obb: { center: { x: 0, y: 0.1, z: -2.75 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 0.18, y: 0.2, z: 0.18 }, basis: 'bbox-at-distance' },
}

const arcorePlanes = () => fakeScene(summary({ source: 'arcore', planes: [FLOOR_PLANE] }))

test('on a scene of planes alone the hit test goes first, then the point cloud, and the plane estimate only when they miss', async () => {
  const centre: RawDetection = { ...sofa(), bbox: [0.4, 0.4, 0.6, 0.6] }
  setPlacement(FLOOR_ESTIMATE)
  const hitFirst = provider({ hit: HIT, sceneGraph: arcorePlanes() })
  const [hit] = await quiet(() => resolveDetections([centre], 1000, { provider: hitFirst, captureCamera: camera(), cameraPose: POSE }))
  assert.equal(g.__sceneCalls?.length, 1, 'the scene was asked')
  assert.equal(hitFirst.hitCalls, 1, 'and the hit test after it')
  assert.equal(hit?.placement, 'hit-test')
  assert.deepEqual(hit?.worldPos, HIT.position)
  assert.equal(hit?.obb, undefined, 'the estimate\'s box is not carried by another tier\'s answer')
  const [async] = await quiet(() => resolveDetections([centre], 1000, {
    provider: provider({ sceneGraph: arcorePlanes() }), captureCamera: camera(), cameraPose: POSE, asyncHitTest: async () => HIT,
  }))
  assert.equal(async?.placement, 'hit-test')
  // A feature point on the capture ray, 1.2 m out: in front of the floor the planes saw.
  const onRay = { count: 1, toFloat32Array: () => new Float32Array([0, 1.5, -1.2]) } as unknown as PointCloud
  const [cloud] = await quiet(() => resolveDetections([centre], 1000, { provider: provider({ sceneGraph: arcorePlanes() }), captureCamera: camera(), cameraPose: POSE, pointCloud: onRay }))
  assert.equal(cloud?.placement, 'point-cloud')
  assert.deepEqual(cloud?.worldPos, { x: 0, y: 1.5, z: Math.fround(-1.2) })
  assert.equal(cloud?.obb, undefined)
  const empty = { count: 0, toFloat32Array: () => new Float32Array(0) } as unknown as PointCloud
  const [missed] = await quiet(() => resolveDetections([centre], 1000, { provider: provider({ sceneGraph: arcorePlanes() }), captureCamera: camera(), cameraPose: POSE, pointCloud: empty }))
  assert.equal(missed?.placement, 'scene-plane', 'the plane estimate, not 2 m along the ray')
  assert.deepEqual(missed?.worldPos, FLOOR_ESTIMATE.worldPos)
  assert.deepEqual(missed?.obb, FLOOR_ESTIMATE.obb)
})

test('a WebXR scene of planes alone, a scene with meshes or volumes, and an adoption keep the scene tier first', async () => {
  setPlacement(FLOOR_ESTIMATE)
  const headset = provider({ hit: HIT, sceneGraph: fakeScene(summary({ planes: [{ ...FLOOR_PLANE, source: 'webxr' }] })) })
  const [quest] = await quiet(() => resolveDetections([sofa()], 1000, { provider: headset, captureCamera: camera(), cameraPose: POSE }))
  assert.equal(quest?.placement, 'scene-plane', 'Quest\'s order is as it was: WebXR gives no feature points')
  assert.equal(headset.hitCalls, 0)
  const withVolume = provider({ hit: HIT, sceneGraph: fakeScene(summary({ source: 'arcore', planes: [FLOOR_PLANE], volumes: [SOFA_VOLUME] })) })
  const [boxed] = await quiet(() => resolveDetections([sofa()], 1000, { provider: withVolume, captureCamera: camera(), cameraPose: POSE }))
  assert.equal(boxed?.placement, 'scene-plane')
  assert.equal(withVolume.hitCalls, 0)
  setPlacement({ worldPos: { ...SOFA_VOLUME.center }, placement: 'scene-volume', sceneObjectId: 'vol-sofa', obb: ADOPTED_BOX, distanceM: 2.1, hitTag: 'sofa' })
  const adopting = provider({ hit: HIT, sceneGraph: arcorePlanes() })
  const [adopted] = await quiet(() => resolveDetections([sofa()], 1000, { provider: adopting, captureCamera: camera(), cameraPose: POSE }))
  assert.equal(adopted?.placement, 'scene-volume', 'an adoption is the object itself, on any scene')
  assert.equal(adopting.hitCalls, 0)
})

test('sceneObjectFacts and isMeasuredBox: a measured box\'s sides and category, and which bases count as measured', () => {
  assert.deepEqual(sceneObjectFacts({ x: 0.5, y: 0.75, z: 1.2 }, 'table'), {
    facts: { lengthMm: 1200, widthMm: 500, heightMm: 750, category: 'furniture' },
    sources: { lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured', category: 'measured' },
  })
  assert.deepEqual(sceneObjectFacts({ x: 0.5, y: 0.75, z: 1.2 }, null).facts, { lengthMm: 1200, widthMm: 500, heightMm: 750 })
  assert.equal(isMeasuredBox({ ...ADOPTED_BOX, basis: 'scene-volume' }), true)
  assert.equal(isMeasuredBox({ ...ADOPTED_BOX, basis: 'scene-mesh' }), true)
  assert.equal(isMeasuredBox({ ...ADOPTED_BOX, basis: 'bbox-at-distance' }), false)
  assert.equal(isMeasuredBox({ ...ADOPTED_BOX, basis: 'manual' }), false)
  assert.equal(isMeasuredBox(undefined), false)
})

// ── Merging ────────────────────────────────────────────────────────────────────────────────────────

function sighting(label: string, at: { x: number; y: number; z: number }, extra: Partial<WorldDetection> = {}): WorldDetection {
  return {
    label,
    bbox: [0.3, 0.3, 0.6, 0.6],
    confidence: 0.7,
    description: `a ${label}`,
    detectionId: `det-${label}-${at.x}`,
    observations: [{
      observationId: `obs-${label}-${at.x}-${Math.random()}`, sessionId: 's', label, confidence: extra.confidence ?? 0.7,
      description: `a ${label}`, bbox: [0.3, 0.3, 0.6, 0.6], worldPos: at, worldRot: { x: 0, y: 0, z: 0, w: 1 }, captureTimestamp: 1,
    }],
    lastSeenAt: 1,
    worldPos: at,
    worldRot: { x: 0, y: 0, z: 0, w: 1 },
    captureTimestamp: 1,
    aiLabel: label,
    labelSource: 'vision',
    origin: 'vision',
    placement: 'hit-test',
    ...extra,
  }
}

test('a relabelled pin goes on absorbing its object: matched on aiLabel, its label kept', () => {
  const relabelled = sighting('chair', { x: 0, y: 0, z: -2 }, { label: 'armchair', labelSource: 'user' })
  const merged = mergeDetections(new Map([['chair:0.0,0.0,-2.0', relabelled]]), [sighting('chair', { x: 0.2, y: 0, z: -2 }, { confidence: 0.9 })])
  assert.equal(merged.size, 1, 'no duplicate pin')
  const kept = merged.get('chair:0.0,0.0,-2.0')
  assert.equal(kept?.label, 'armchair')
  assert.equal(kept?.labelSource, 'user')
  assert.equal(kept?.observations.length, 2)
  assert.equal(kept?.confidence, 0.9)
})

test('a record from before aiLabel was kept is matched by its first sighting\'s label', () => {
  const legacy = sighting('chair', { x: 0, y: 0, z: -2 }, { label: 'armchair' })
  delete legacy.aiLabel
  delete legacy.labelSource
  assert.equal(matchLabelOf(legacy), 'chair')
  const merged = mergeDetections(new Map([['chair:0.0,0.0,-2.0', legacy]]), [sighting('chair', { x: 0.1, y: 0, z: -2 })])
  assert.equal(merged.size, 1)
})

test('facts merge by source: a more confident sighting replaces the model\'s estimate, a less confident one only fills gaps', () => {
  const base = sighting('lamp', { x: 1, y: 0, z: -2 }, {
    confidence: 0.6,
    facts: { heightMm: 1500, colors: ['black'] },
    factSources: { heightMm: 'vision', colors: 'vision' },
  })
  const sure = sighting('lamp', { x: 1.1, y: 0, z: -2 }, {
    confidence: 0.9,
    facts: { heightMm: 1600, massG: 3000 },
    factSources: { heightMm: 'vision', massG: 'vision' },
  })
  const unsure = sighting('lamp', { x: 1.1, y: 0, z: -2 }, {
    confidence: 0.3,
    facts: { heightMm: 1200, materials: ['metal'] },
    factSources: { heightMm: 'vision', materials: 'vision' },
  })
  const afterSure = mergeDetections(new Map([['k', base]]), [sure]).get('k')
  assert.deepEqual(afterSure?.facts, { heightMm: 1600, colors: ['black'], massG: 3000 })
  const afterUnsure = mergeDetections(new Map([['k', base]]), [unsure]).get('k')
  assert.deepEqual(afterUnsure?.facts, { heightMm: 1500, colors: ['black'], materials: ['metal'] })
})

test('a person\'s facts, label and description are never replaced by a capture, however confident', () => {
  const edited = sighting('lamp', { x: 1, y: 0, z: -2 }, {
    label: 'reading lamp',
    labelSource: 'user',
    description: 'the one from grandma',
    descriptionSource: 'user',
    confidence: 0.4,
    facts: { heightMm: 1450, colors: ['brass'] },
    factSources: { heightMm: 'user', colors: 'user' },
  })
  const later = sighting('lamp', { x: 1.05, y: 0, z: -2 }, {
    confidence: 0.99,
    description: 'tall floor lamp',
    facts: { heightMm: 1700, colors: ['gold'], massG: 4000 },
    factSources: { heightMm: 'vision', colors: 'vision', massG: 'vision' },
  })
  const kept = mergeDetections(new Map([['k', edited]]), [later]).get('k')
  assert.equal(kept?.label, 'reading lamp')
  assert.equal(kept?.description, 'the one from grandma')
  assert.equal(kept?.facts?.heightMm, 1450)
  assert.deepEqual(kept?.facts?.colors, ['brass'])
  assert.equal(kept?.factSources?.heightMm, 'user')
  assert.equal(kept?.facts?.massG, 4000, 'a gap is still filled')
  assert.equal(kept?.factSources?.massG, 'vision')
})

test('a model\'s description is replaced by a more confident one, as before; a record with none takes the first one offered', () => {
  const plain = sighting('tv', { x: 0, y: 1, z: -3 }, { confidence: 0.5, description: 'a screen' })
  assert.equal(mergeDetections(new Map([['k', plain]]), [sighting('tv', { x: 0, y: 1, z: -3 }, { confidence: 0.8, description: 'black 55 inch tv' })]).get('k')?.description, 'black 55 inch tv')
  assert.equal(mergeDetections(new Map([['k', plain]]), [sighting('tv', { x: 0, y: 1, z: -3 }, { confidence: 0.2, description: 'monitor' })]).get('k')?.description, 'a screen')
  const empty = sighting('tv', { x: 0, y: 1, z: -3 }, { confidence: 1, description: '', origin: 'scene', labelSource: 'scene' })
  assert.equal(mergeDetections(new Map([['k', empty]]), [sighting('tv', { x: 0, y: 1, z: -3 }, { confidence: 0.4, description: 'black 55 inch tv' })]).get('k')?.description, 'black 55 inch tv')
})

const sceneSofa = (): WorldDetection => sighting('sofa', { ...SOFA_VOLUME.center }, {
  confidence: 1,
  description: '',
  origin: 'scene',
  labelSource: 'scene',
  placement: 'scene-volume',
  sceneObjectId: 'vol-sofa',
  obb: ADOPTED_BOX,
  facts: { lengthMm: 2000, widthMm: 900, heightMm: 800, category: 'furniture' },
  factSources: { lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured', category: 'measured' },
})

test('a sighting adopted onto a scene object merges into that object\'s record, whatever the distance', () => {
  const adopted = sighting('couch', { x: 1.5, y: 0.4, z: -2 }, {
    placement: 'scene-volume', sceneObjectId: 'vol-sofa', obb: ADOPTED_BOX,
    facts: { colors: ['grey'], lengthMm: 1800 }, factSources: { colors: 'vision', lengthMm: 'vision' },
  })
  const merged = mergeDetections(new Map([['scene:vol-sofa', sceneSofa()]]), [adopted])
  assert.equal(merged.size, 1)
  const record = merged.get('scene:vol-sofa')
  assert.equal(record?.label, 'sofa', 'the record keeps its own label')
  assert.equal(record?.origin, 'scene')
  assert.equal(record?.facts?.lengthMm, 2000, 'the measurement outranks the estimate')
  assert.deepEqual(record?.facts?.colors, ['grey'])
  assert.equal(record?.description, 'a couch', 'the scene object had no description and takes the sighting\'s')
})

test('two objects found on one table plane are not one object: a plane is not adopted', () => {
  const onTable = (label: string, x: number) => sighting(label, { x, y: 0.75, z: -1.5 }, { placement: 'scene-plane', sceneObjectId: 'plane-table' })
  const merged = mergeDetections(new Map([['mug:0.0,0.8,-1.5', onTable('mug', 0)]]), [onTable('lamp', 0.3)])
  assert.equal(merged.size, 2)
})

test('a sighting inside a measured box of its label merges into it even when the box\'s centre is far', () => {
  const surfaceHit = sighting('sofa', { x: 0.85, y: 0.8, z: -2.3 })
  assert.equal(mergeDetections(new Map([['scene:vol-sofa', sceneSofa()]]), [surfaceHit]).size, 1)
  const outside = sighting('sofa', { x: 1.6, y: 0.4, z: -2 })
  assert.equal(mergeDetections(new Map([['scene:vol-sofa', sceneSofa()]]), [outside]).size, 2, 'outside the box and its margin is another sofa')
  const otherLabel = sighting('lamp', { x: 0.5, y: 0.8, z: -2 })
  assert.equal(mergeDetections(new Map([['scene:vol-sofa', sceneSofa()]]), [otherLabel]).size, 2, 'a lamp on the sofa is not the sofa')
})

test('a record with no measured box takes the one a later sighting was adopted onto; a tag a person placed stays put', () => {
  const hitOnly = sighting('sofa', { x: 0.3, y: 0.7, z: -2 })
  const adopted = sighting('sofa', { ...SOFA_VOLUME.center }, { placement: 'scene-volume', sceneObjectId: 'vol-sofa', obb: ADOPTED_BOX })
  const upgraded = mergeDetections(new Map([['sofa:k', hitOnly]]), [adopted]).get('sofa:k')
  assert.deepEqual(upgraded?.obb, ADOPTED_BOX)
  assert.equal(upgraded?.placement, 'scene-volume')
  assert.equal(upgraded?.sceneObjectId, 'vol-sofa')
  assert.deepEqual(upgraded?.worldPos, SOFA_VOLUME.center)

  const tag = sighting('sofa', { x: 0.3, y: 0.7, z: -2 }, { origin: 'user', labelSource: 'user', placement: 'manual', confidence: 1 })
  delete tag.aiLabel
  const stays = mergeDetections(new Map([['user:1', tag]]), [adopted]).get('user:1')
  assert.deepEqual(stays?.worldPos, { x: 0.3, y: 0.7, z: -2 })
  assert.equal(stays?.placement, 'manual')
  assert.equal(stays?.obb, undefined)
})

test('a later sighting of a tag placed by hand merges into it and adds what the model knows', () => {
  const tag = sighting('lamp', { x: 1, y: 1, z: -2 }, { origin: 'user', labelSource: 'user', placement: 'manual', confidence: 1, description: '' })
  delete tag.aiLabel
  const seen = sighting('lamp', { x: 1.2, y: 1, z: -2 }, { facts: { heightMm: 1500 }, factSources: { heightMm: 'vision' } })
  const merged = mergeDetections(new Map([['user:1', tag]]), [seen])
  assert.equal(merged.size, 1)
  assert.equal(merged.get('user:1')?.facts?.heightMm, 1500)
  assert.equal(merged.get('user:1')?.description, 'a lamp')
  assert.equal(merged.get('user:1')?.origin, 'user')
})

test('mergeTargets names the record each sighting lands in, in order, and agrees with mergeDetections', () => {
  const existing = new Map<string, WorldDetection>([['scene:vol-sofa', sceneSofa()]])
  const incoming = [
    sighting('sofa', { x: 0.5, y: 0.7, z: -2 }),
    sighting('lamp', { x: 3, y: 1, z: -2 }),
    sighting('lamp', { x: 3.1, y: 1, z: -2 }),
  ]
  const targets = mergeTargets(existing, incoming)
  assert.deepEqual(targets, ['scene:vol-sofa', 'lamp:3.0,1.0,-2.0', 'lamp:3.0,1.0,-2.0'])
  const merged = mergeDetections(existing, incoming)
  assert.deepEqual([...merged.keys()].sort(), ['lamp:3.0,1.0,-2.0', 'scene:vol-sofa'])
})

test('a new sighting never overwrites a record that holds its key and did not match it', () => {
  // Relabelled before aiLabel existed, so neither aiLabel nor its first sighting says "chair".
  const stool = sighting('stool', { x: 0, y: 0, z: -2 })
  delete stool.aiLabel
  const merged = mergeDetections(new Map([['chair:0.0,0.0,-2.0', stool]]), [sighting('chair', { x: 0, y: 0, z: -2 })])
  assert.equal(merged.size, 2)
  assert.equal(merged.get('chair:0.0,0.0,-2.0')?.label, 'stool')
  assert.equal(merged.get('chair:0.0,0.0,-2.0#2')?.label, 'chair')
})

test('mergeDetections does not change the map it is given', () => {
  const existing = new Map<string, WorldDetection>([['scene:vol-sofa', sceneSofa()]])
  const before = JSON.stringify([...existing])
  mergeDetections(existing, [sighting('sofa', { x: 0.5, y: 0.7, z: -2 })])
  assert.equal(JSON.stringify([...existing]), before)
})
