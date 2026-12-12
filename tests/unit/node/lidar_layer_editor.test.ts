/**
 * The editor's side of the LiDAR layer: the GLB the exporter writes is read the way the viewer reads it (three's GLTFLoader),
 * the tags the exporter put in the file reach the nodes, and the rules the editor files them by put the layer under Depth,
 * hidden by default, and leave the Point cloud what it was.
 *
 * What runs for real: the exporter (src/export/gltf.ts, through ./support/lidar-fixture.ts), the optimize pass (server/pipeline.ts),
 * GLTFLoader, `defaultLayerIndex` (what the server writes into a scan's manifest from the sidecar) and the row rules in
 * src/viewer/layer-rows.ts. What is read as text: src/viewer/viewer.ts, which cannot be imported without a page. It is held to
 * the two places that file asks the rule (`collectLayerNodes`, `collectPoints`), the view-mode rule and the two callers that
 * list the rows. A device or browser run of the editor is what the owner has to do; nothing here has seen it draw.
 *
 * This file is not in `tsconfig.tests.json`: it imports the server's modules, which that project's stricter rules do not
 * accept (the same reason `lidar_layer_optimize.test.ts` is not in it).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/lidar_layer_editor.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { LIDAR_GROUP_NAME, LIDAR_NODE_TYPE, lidarNodeName } from '../../../src/shared/lidar-glb.ts'
import { layerIndexHasDepth, listedLayerTypes, pointsLayerOf } from '../../../src/viewer/layer-rows.ts'
import { LAYERS_HIDDEN_BY_DEFAULT, defaultLayerIndex } from '../../../src/world/layers.ts'
import { optimizeScan } from '../../../server/pipeline.ts'
import { FEATURE_POINTS, exportScan, quietly, twoEpochCloud } from './support/lidar-fixture.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/** The scene the viewer works from: a GLB loaded the way the viewer loads it. */
async function loadViewerScene(glb: Uint8Array): Promise<THREE.Object3D> {
  const bytes = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer
  return new Promise<THREE.Object3D>((resolveScene, reject) => {
    new GLTFLoader().parse(bytes, '', (gltf) => resolveScene(gltf.scene), reject)
  })
}

/** Every Points node of a loaded scene and the layer the editor files it under, by node name. */
function pointsLayers(scene: THREE.Object3D): Map<string, 'points' | 'depth'> {
  const layers = new Map<string, 'points' | 'depth'>()
  scene.traverse((obj) => {
    if (obj instanceof THREE.Points) layers.set(obj.name, pointsLayerOf(obj.userData))
  })
  return layers
}

// ─── The file, as the viewer loads it ───────────────────────────────────────

test('the viewer\'s loader hands over the exporter\'s tags, and the epochs are Depth while the feature cloud stays the Point cloud', async () => {
  const { glb } = await exportScan(twoEpochCloud())
  const scene = await loadViewerScene(glb)
  const layers = pointsLayers(scene)
  assert.equal(layers.get(lidarNodeName(0)), 'depth')
  assert.equal(layers.get(lidarNodeName(1)), 'depth')
  const features = [...layers].filter(([name]) => name.startsWith('point-cloud'))
  assert.ok(features.length > 0, 'the feature cloud is in the file')
  for (const [name, layer] of features) assert.equal(layer, 'points', name)
  assert.deepEqual([...layers.values()].filter((layer) => layer === 'depth').length, 2, 'two epochs, nothing else')
})

test('the group is not a Points node, so the editor files only the epochs, and it carries the layer\'s record', async () => {
  const { glb } = await exportScan(twoEpochCloud())
  const scene = await loadViewerScene(glb)
  const group = scene.getObjectByName(LIDAR_GROUP_NAME)
  assert.ok(group, 'the group is in the file')
  assert.ok(!(group instanceof THREE.Points))
  assert.equal(group.userData['type'], LIDAR_NODE_TYPE)
  assert.equal(group.children.length, 2)
  for (const child of group.children) {
    assert.ok(child instanceof THREE.Points, child.name)
    assert.equal(child.userData['type'], LIDAR_NODE_TYPE)
    assert.ok(child.userData['epoch'] === 0 || child.userData['epoch'] === 1)
    // Three lowercases a custom attribute's name; it is the 8-bit normalized confidence the exporter wrote.
    const confidence = child.geometry.getAttribute('_confidence')
    assert.ok(confidence, `${child.name} has its confidence`)
    assert.equal(confidence.normalized, true)
    assert.ok(confidence.array instanceof Uint8Array)
    assert.ok(child.geometry.getAttribute('color'), `${child.name} has its colour`)
  }
})

test('the feature cloud is the one the viewer counts and thins: the LiDAR layer is not in it', async () => {
  const { glb } = await exportScan(twoEpochCloud())
  const scene = await loadViewerScene(glb)
  // viewer.ts collectPoints(): every Points node the editor files under the Point cloud.
  let counted = 0
  scene.traverse((obj) => {
    if (obj instanceof THREE.Points && pointsLayerOf(obj.userData) === 'points') counted += obj.geometry.getAttribute('position').count
  })
  assert.equal(counted, FEATURE_POINTS, 'the HUD\'s number is the feature cloud\'s, as it was before the layer existed')
})

test('a scan without the layer has no Depth node, and its Points are all the Point cloud', async () => {
  const { glb } = await exportScan()
  const layers = pointsLayers(await loadViewerScene(glb))
  assert.ok(layers.size > 0)
  for (const [name, layer] of layers) assert.equal(layer, 'points', name)
})

// ─── Through the optimize pass: the file the viewer really loads ─────────────

test('after optimizeScan the layer is still Depth, in the full file and in each LOD, with the optimizer\'s stamp on it', async () => {
  const { glb } = await exportScan(twoEpochCloud())
  const result = await quietly(() => optimizeScan(glb, { lodMinPoints: 100, lodVoxelsM: [0.5, 0.25], provenance: { scanId: 'scan-lidar-glb' } }))
  const files = [result.optimized.bytes, ...result.lods.map((lod) => lod.bytes)]
  assert.equal(files.length, 3)
  for (const bytes of files) {
    const scene = await loadViewerScene(bytes)
    const layers = pointsLayers(scene)
    assert.equal(layers.get(lidarNodeName(0)), 'depth')
    assert.equal(layers.get(lidarNodeName(1)), 'depth')
    for (const [name, layer] of layers) if (!name.startsWith('lidar-points')) assert.equal(layer, 'points', name)
    scene.traverse((obj) => {
      if (obj instanceof THREE.Points && pointsLayerOf(obj.userData) === 'depth') assert.equal(obj.userData['scanId'], 'scan-lidar-glb', obj.name)
    })
  }
})

// ─── The manifest and the rows ──────────────────────────────────────────────

test('the sidecar of a scan with the layer gives Depth a row and a hidden-by-default entry in the GLB, and one without gives neither', async () => {
  const kept = await exportScan(twoEpochCloud())
  const index = defaultLayerIndex(kept.sidecar)
  const depth = index.find((layer) => layer.type === 'depth')
  assert.deepEqual(depth, {
    id: 'layer-depth',
    type: 'depth',
    label: 'Depth',
    visibleByDefault: false,
    encodedInGlb: true,
    source: 'glb',
    count: 2000,
  })
  assert.equal(layerIndexHasDepth(index), true)
  assert.ok(listedLayerTypes({ depth: layerIndexHasDepth(index) }).includes('depth'))

  const without = await exportScan()
  const plain = defaultLayerIndex(without.sidecar)
  assert.equal(layerIndexHasDepth(plain), false)
  assert.deepEqual(plain.find((layer) => layer.type === 'depth'), {
    id: 'layer-depth',
    type: 'depth',
    label: 'Depth',
    visibleByDefault: false,
    encodedInGlb: false,
    source: 'future',
    count: null,
  })
  assert.ok(!listedLayerTypes({ depth: layerIndexHasDepth(plain) }).includes('depth'))
})

test('Depth starts hidden, in the one set the manifest and the viewer both read', () => {
  assert.ok(LAYERS_HIDDEN_BY_DEFAULT.has('depth'))
})

// ─── viewer.ts, read as text ────────────────────────────────────────────────

const viewer = readFileSync(join(ROOT, 'src/viewer/viewer.ts'), 'utf8')

test('viewer.ts asks the rule in both places it sorts Points, and nowhere decides the layer by name or by hand', () => {
  assert.match(viewer, /addLayerNode\(layers, pointsLayerOf\(obj\.userData\), obj\)/, 'collectLayerNodes files each Points node by the rule')
  assert.match(viewer, /if \(obj instanceof THREE\.Points && pointsLayerOf\(obj\.userData\) === 'points'\) points\.push\(obj\)/, 'collectPoints leaves the layer out of the feature cloud')
  assert.equal(viewer.includes('lidar_depth_points'), false, 'the tag is read through the rule, not copied into the viewer')
  assert.equal(viewer.includes("addLayerNode(layers, 'points', obj)"), false, 'no Points node is filed under the Point cloud without asking')
})

test('viewer.ts shows Depth with the point cloud\'s view modes, lists it only when the Place has it, and counts it the same way', () => {
  assert.match(viewer, /if \(type === 'points' \|\| type === 'depth'\) return pointsAllowedByMode/)
  assert.match(viewer, /for \(const type of listedLayerTypes\(drawnLayers\(\)\)\) \{/)
  assert.match(viewer, /String\(layersWithContent\(layerContent, drawnLayers\(\)\)\)/)
  const drawn = viewer.slice(viewer.indexOf('function drawnLayers(): DrawnLayers {'))
  assert.match(drawn.slice(0, 500), /layerIndexHasDepth\(scan\.layerIndex\)/, 'from the manifest, so the row is there before the GLB has loaded')
  assert.match(drawn.slice(0, 600), /scan\.layerNodes\.get\('depth'\)\?\.size/, 'and from a loaded scan, for a file whose sidecar did not say')
})
