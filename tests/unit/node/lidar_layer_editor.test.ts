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
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { LIDAR_GROUP_NAME, LIDAR_NODE_TYPE, lidarNodeName } from '../../../src/shared/lidar-glb.ts'
import { MORE_SWITCHES } from '../../../src/viewer/show-menu.ts'
import { hideDepthLayer, layerHasContent, leaveDepthOutOfRays, onlyDepthToDraw, pointsLayerOf } from '../../../src/viewer/layer-rows.ts'
import { LAYERS_HIDDEN_BY_DEFAULT, defaultLayerIndex } from '../../../src/world/layers.ts'
import type { LayerType } from '../../../src/world/types.ts'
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
  const inShow = (count: number | null | undefined): boolean => layerHasContent('depth', { manifestCount: count ?? null, objectCount: 0 })
  assert.equal(inShow(depth.count), true, 'Show lists the switch before the GLB has loaded')

  const without = await exportScan()
  const plain = defaultLayerIndex(without.sidecar)
  assert.deepEqual(plain.find((layer) => layer.type === 'depth'), {
    id: 'layer-depth',
    type: 'depth',
    label: 'Depth',
    visibleByDefault: false,
    encodedInGlb: false,
    source: 'future',
    count: null,
  })
  assert.equal(inShow(null), false)
})

test('Depth starts hidden, in the one set the manifest and the viewer both read', () => {
  assert.ok(LAYERS_HIDDEN_BY_DEFAULT.has('depth'))
})

// ─── Rays, and a viewer with no switches ────────────────────────────────────

/** Every Points node of a loaded scene, with the matrices up to date. */
function pointsNodes(scene: THREE.Object3D): THREE.Points[] {
  scene.updateMatrixWorld(true)
  const nodes: THREE.Points[] = []
  scene.traverse((obj) => {
    if (obj instanceof THREE.Points) nodes.push(obj)
  })
  return nodes
}

/** A ray that passes through a node's first point, from 2 m in front of it, with a reach of 5 cm. */
function rayThroughFirstPoint(node: THREE.Points): THREE.Raycaster {
  const at = new THREE.Vector3().fromBufferAttribute(node.geometry.getAttribute('position'), 0).applyMatrix4(node.matrixWorld)
  const raycaster = new THREE.Raycaster(at.clone().add(new THREE.Vector3(0, 0, 2)), new THREE.Vector3(0, 0, -1))
  raycaster.params.Points = { threshold: 0.05 }
  return raycaster
}

test('once the editor has filed a Depth node no ray tests its points, and every other node is tested as it was', async () => {
  const scene = await loadViewerScene((await exportScan(twoEpochCloud())).glb)
  const nodes = pointsNodes(scene)
  const depth = nodes.filter((node) => pointsLayerOf(node.userData) === 'depth')
  const features = nodes.filter((node) => pointsLayerOf(node.userData) === 'points')
  assert.equal(depth.length, 2)
  assert.ok(features.length > 0)
  // As they start: hidden, and a ray still reaches them (three's Raycaster does not read `visible`), which is the cost.
  for (const node of nodes) {
    node.visible = false
    assert.ok(rayThroughFirstPoint(node).intersectObject(node).length > 0, `${node.name} is hit before`)
  }
  // What `collectLayerNodes` does for each Points node it files, and doing it again changes nothing.
  for (const node of [...nodes, ...nodes]) leaveDepthOutOfRays(node)
  for (const node of depth) {
    assert.equal(rayThroughFirstPoint(node).intersectObject(node).length, 0, `${node.name}: no hit on the node`)
    const through = rayThroughFirstPoint(node).intersectObjects(scene.children, true)
    assert.equal(through.filter((hit) => hit.object === node).length, 0, `${node.name}: none through the scene, as every tool casts`)
    node.visible = true
    assert.equal(rayThroughFirstPoint(node).intersectObject(node).length, 0, `${node.name}: nor when the layer is shown`)
  }
  for (const node of features) {
    assert.ok(rayThroughFirstPoint(node).intersectObject(node).length > 0, `${node.name} is still hit`)
    assert.equal(Object.hasOwn(node, 'raycast'), false, `${node.name} keeps three's own raycast`)
  }
  // Only a node of the layer is touched: not a mesh, not the group.
  const group = scene.getObjectByName(LIDAR_GROUP_NAME)
  assert.ok(group)
  leaveDepthOutOfRays(group)
  assert.equal(Object.hasOwn(group, 'raycast'), false)
})

test('hideDepthLayer hides the layer\'s epochs in the GLB as written and as optimized, and changes nothing in a scan without it', async () => {
  const { glb } = await exportScan(twoEpochCloud())
  const optimized = await quietly(() => optimizeScan(glb, { lodMinPoints: 100, lodVoxelsM: [0.5], provenance: { scanId: 'scan-lidar-glb' } }))
  for (const [label, bytes] of [['as written', glb], ['optimized', optimized.optimized.bytes]] as const) {
    const scene = await loadViewerScene(bytes)
    hideDepthLayer(scene)
    let depth = 0
    scene.traverse((obj) => {
      if (obj instanceof THREE.Points) {
        const isDepth = pointsLayerOf(obj.userData) === 'depth'
        if (isDepth) depth += 1
        assert.equal(obj.visible, !isDepth, `${label}: ${obj.name}`)
      } else {
        assert.equal(obj.visible, true, `${label}: ${obj.name || obj.type} is not a Points node`)
      }
    })
    assert.equal(depth, 2, `${label}: both epochs`)
  }
  const plain = await loadViewerScene((await exportScan()).glb)
  const visibility = (root: THREE.Object3D): string[] => {
    const seen: string[] = []
    root.traverse((obj) => seen.push(`${obj.name}:${obj.visible}`))
    return seen
  }
  const before = visibility(plain)
  hideDepthLayer(plain)
  assert.deepEqual(visibility(plain), before)
})

// ─── viewer.ts, read as text ────────────────────────────────────────────────

const viewer = readFileSync(join(ROOT, 'src/viewer/viewer.ts'), 'utf8')

test('viewer.ts asks the rule in both places it sorts Points, and nowhere decides the layer by name or by hand', () => {
  assert.match(viewer, /addLayerNode\(layers, pointsLayerOf\(obj\.userData\), obj\)/, 'collectLayerNodes files each Points node by the rule')
  assert.match(viewer, /if \(obj instanceof THREE\.Points && pointsLayerOf\(obj\.userData\) === 'points' && !scanLayerOf\(obj, root\)\) points\.push\(obj\)/, 'collectPoints leaves the layer out of the feature cloud')
  assert.equal(viewer.includes('lidar_depth_points'), false, 'the tag is read through the rule, not copied into the viewer')
  assert.equal(viewer.includes("addLayerNode(layers, 'points', obj)"), false, 'no Points node is filed under the Point cloud without asking')
})

test('viewer.ts draws Depth where it draws the point cloud and Show has its switch only where a scan has it', () => {
  assert.match(viewer, /\(\(type !== 'points' && type !== 'depth'\) \|\| !splatInstead\)\s*&& \(type !== 'points' \|\| dots\)/, 'LiDAR switched on is drawn over the outlines too')
  assert.match(viewer, /lidar: \['depth'\], person: \['splat4d'\],/)
  const switches = MORE_SWITCHES.filter(({ rare }) => rare)
  assert.deepEqual(switches.map(({ key, layers }) => [key, layers]), [['lidar', ['depth']], ['person', ['splat4d']]])
})

test('the LiDAR points are drawn while they are all there is, and a person\'s own choice is kept', () => {
  const scan = (counts: Record<string, number>) => new Map(Object.entries(counts).map(([type, size]) => [type as LayerType, { size }]))
  assert.equal(onlyDepthToDraw([scan({ depth: 1, points: 0, floor: 2, cameraPath: 1 })]), true, 'planes and the path start hidden, so they do not count')
  assert.equal(onlyDepthToDraw([scan({ depth: 1, points: 1 })]), false)
  assert.equal(onlyDepthToDraw([scan({ depth: 1, mesh: 1 })]), false)
  assert.equal(onlyDepthToDraw([scan({ depth: 1, detections: 1 })]), false)
  assert.equal(onlyDepthToDraw([scan({ depth: 1 }), scan({ points: 1 })]), false, 'another scan has dots')
  assert.equal(onlyDepthToDraw([scan({ points: 0 })]), false)
  assert.equal(onlyDepthToDraw([]), false)
  assert.match(viewer, /showDepthAlone\(\)\s*applyLayerVisibility\(\)/, 'asked as each scan loads')
  assert.match(viewer, /if \(!DESK_ON \|\| depthChosen\) return/)
  assert.match(viewer, /if \(key === 'lidar'\) depthChosen = true/)
  assert.match(viewer, /shapesChosen = null\s*depthChosen = false/, 'and another place starts afresh')
})

test('viewer.ts takes each Depth node out of the rays as it files it, and the XR world viewer hides the layer before it adds a scan', () => {
  assert.match(viewer, /addLayerNode\(layers, pointsLayerOf\(obj\.userData\), obj\)\s*leaveDepthOutOfRays\(obj\)/, 'in collectLayerNodes, for every Points node')
  assert.equal([...viewer.matchAll(/leaveDepthOutOfRays\(/g)].length, 1, 'once, where the nodes are filed')
  const xr = readFileSync(join(ROOT, 'src/viewer/xr-world.ts'), 'utf8')
  assert.match(xr, /import \{ hideDepthLayer \} from '\.\/layer-rows'/)
  assert.match(xr, /hideDepthLayer\(gltf\.scene\)\s*root\.add\(gltf\.scene\)/, 'before the scan joins the room')
  assert.equal(xr.includes('lidar_depth_points'), false, 'the tag is read through the rule')
})

test('every GLB viewer must decide how to handle camera depth before showing a scene', () => {
  const loaders: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else if (/\.(ts|js|mjs)$/.test(entry.name) && /new GLTFLoader\(/.test(readFileSync(join(ROOT, path), 'utf8'))) loaders.push(path)
    }
  }
  walk('src')
  // The XR layer viewer reads a scan's layer files, never its GLB: what it draws is what each file's layer record names, and each
  // has its own switch (src/viewer/xr-scan-layers.ts).
  // Bundled scenes hide camera depth. Only an explicitly opened room file
  // in Points mode may show it. Isolate the samples and the model together.
  const library = readFileSync(join(ROOT, 'src/explore/scene.ts'), 'utf8')
  assert.match(library, /this\.scene\.add\([^)]*\bthis\.room\b/)
  assert.match(library, /if \(!roomFile \|\| style !== 'points'\) hideDepthLayer\(model\)[\s\S]*this\.room\.add\(this\.samples\)[\s\S]*this\.room\.add\(model\)/)
  assert.doesNotMatch(library, /this\.scene\.add\([^)]*\b(?:model|this\.samples)\b/)
  const walkStage = readFileSync(join(ROOT, 'src/viewer/walk-stage.ts'), 'utf8')
  assert.match(walkStage, /for \(const view of result\.scenes\) hideDepthLayer\(view\)[\s\S]*return \{ m, mesh, cloud \}/)
  assert.match(walkStage, /hideDepthLayer\(result\.scene\)[\s\S]*result\.scene\.traverseVisible\([\s\S]*points\.add\(/)
  const actor = readFileSync(join(ROOT, 'src/viewer/guide-actor.ts'), 'utf8')
  assert.match(actor, /for \(const scene of file\.scenes\) hideDepthLayer\(scene\)\s*return bindGuideActor\(guide, file\.scene/)
  assert.deepEqual(loaders.sort(), ['src/explore/scene.ts', 'src/viewer/guide-actor.ts', 'src/viewer/viewer.ts', 'src/viewer/walk-stage.ts', 'src/viewer/xr-scan-layers.ts', 'src/viewer/xr-world.ts'])
})
