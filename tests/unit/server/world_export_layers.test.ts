/**
 * A whole-Place export with its scans' layers (G16): server/world_export.ts with `includeLayers`, and
 * server/layers/export_layers.ts behind it.
 *
 * What these pin:
 *  1. Each scan's layer nodes go under that scan's node, as their files have them (name, transform, `extras.layer`), so
 *     a layer is placed in the Place by its scan's `localToWorld` and by nothing else.
 *  2. A scan with no layers exports as it did, and an export that does not ask for layers reads none.
 *  3. The splats of one export are held to one budget, the scans' own splats first: a layer over it is left out and
 *     named, and is not read when its record and size already say it cannot fit.
 *  4. A layer that cannot be read, has no node of its record's name, or nests an extension this server cannot write back
 *     is left out and named, and the export is still made.
 *  5. KHR_gaussian_splatting is listed as used and never as required, and not at all once no splat is left.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/world_export_layers.test.ts
 */
import { test } from 'node:test'
import { Document, NodeIO, Primitive, type Node as GltfNode } from '@gltf-transform/core'
import { assert, assertEquals, assertFalse } from './assert.ts'
import { composeWorldExport, readScanGlb, type ComposeWorldExportOptions } from '../../../server/world_export.ts'
import { EXPORT_SPLAT_BUDGET, splatWeight, type ExportLayerSource } from '../../../server/layers/export_layers.ts'
import { buildSplatLayerGlb, splatLayerPlacement } from '../../../server/layers/splat_layer.ts'
import { lidarLayerRecord, writeLidarLayerGlb } from '../../../server/layers/lidar_layer.ts'
import { KHR_GAUSSIAN_SPLATTING, KHRGaussianSplatting, SCAN_GLTF_EXTENSIONS } from '../../../server/layers/khr_gaussian_splatting.ts'
import { parseGlb } from '../../../server/layers/layer_contract.ts'
import { isScanLayerRecord, type ScanLayerRecord } from '../../../src/shared/scan-layers.ts'
import { composeYUpTransform } from '../../../src/world/geo.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { SPZ, pointsScanDocument, scanWithSplatDocument, splatDocument, splatFixture, withNestedSplatExtension, writeGlb } from './layers_fixture.ts'

const EXPORTED_AT = '2026-12-05T12:00:00.000Z'
const CREATED_AT = '2026-12-05T10:00:00.000Z'
// Two scans placed apart, one of them turned, so a layer under the wrong scan, or under none, lands somewhere else.
const LOCAL_TO_WORLD_A = composeYUpTransform({ x: 10, y: 0, z: -4 }, 90)
const LOCAL_TO_WORLD_B = composeYUpTransform({ x: -3, y: 1.5, z: 2 }, 0)

function scanManifest(scanId: string, name: string, filename: string, localToWorld: number[]): ScanManifest {
  return {
    scanId,
    name,
    filename,
    localToWorld,
    projectId: 'project-test',
    sessionId: `sess-${scanId}`,
    glbUrl: `/scans/${filename}`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    accuracyM: null,
    geoDistanceM: null,
    capturedAt: '2026-12-01T09:00:00.000Z',
    pointCount: null,
    detectionCount: null,
    layerIndex: [],
    status: 'ready',
  }
}

function makeWorld(): WorldProject {
  return {
    worldId: 'world-test',
    name: 'Test Place',
    shareSlug: 'test-place',
    projectId: 'project-test',
    originGeoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    localFrame: {
      type: 'ENU_Y_UP',
      origin: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
      units: 'meters',
      axes: { x: 'east', y: 'up', z: 'south' },
    },
    scans: [
      scanManifest('scan-a', 'Living room', 'living.glb', LOCAL_TO_WORLD_A),
      scanManifest('scan-b', 'Kitchen', 'kitchen.glb', LOCAL_TO_WORLD_B),
    ],
    things: [],
    thingObservations: [],
    editPatches: [],
    jobs: [],
    members: [],
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
  } as unknown as WorldProject
}

/** A LiDAR layer file of `count` points along X, and its record. */
async function lidarLayer(scanFile: string, count: number): Promise<{ record: ScanLayerRecord; bytes: Uint8Array }> {
  const file = scanFile.replace(/\.glb$/, '.lidar.glb')
  const record = lidarLayerRecord({ file, count, createdAt: CREATED_AT, source: { job: 'depth-reconstruct' } })
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) positions.set([0.5 + i, 0.25, -1], i * 3)
  const bytes = await writeLidarLayerGlb({
    positions,
    colors: new Float32Array(count * 3).fill(0.5),
    confidence: new Uint8Array(count).fill(85),
    keyframes: new Uint16Array(count).fill(513),
    coloured: count,
    truncated: false,
  }, record)
  return { record, bytes }
}

/** A splat layer file made by the splat layer writer, unaligned so its node carries a half turn about Z, and its record. */
async function splatLayer(scanFile: string, fixture = splatFixture()): Promise<{ record: ScanLayerRecord; bytes: Uint8Array }> {
  return buildSplatLayerGlb(await writeGlb(splatDocument(fixture)), {
    scanFile,
    file: scanFile.replace(/\.glb$/, '.splat.glb'),
    placement: splatLayerPlacement({ trainTool: 'brush' }),
    producer: 'splat-transform 2.7.1',
    createdAt: CREATED_AT,
    source: {},
  })
}

/** A layer as the export job offers it, noting each read in `reads`. */
function offered(layer: { record: ScanLayerRecord; bytes: Uint8Array }, reads: string[], record = layer.record): ExportLayerSource {
  return {
    record,
    bytes: layer.bytes.byteLength,
    read: async () => {
      reads.push(record.file)
      return readScanGlb(layer.bytes)
    },
  }
}

async function scanGlbs(a: Document = pointsScanDocument(16), b: Document = pointsScanDocument(9)): Promise<Map<string, Document>> {
  return new Map([
    ['scan-a', await readScanGlb(await writeGlb(a))],
    ['scan-b', await readScanGlb(await writeGlb(b))],
  ])
}

async function exportWith(options: ComposeWorldExportOptions, glbs?: Map<string, Document>) {
  const result = await composeWorldExport(makeWorld(), glbs ?? await scanGlbs(), { exportedAt: EXPORTED_AT, ...options })
  const doc = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).readBinary(result.bytes)
  const json = parseGlb(result.bytes).json as { extensionsUsed?: string[]; extensionsRequired?: string[] }
  const scene = doc.getRoot().getDefaultScene()!
  const root = (name: string): GltfNode => {
    const found = scene.listChildren().find((node) => node.getName() === name)
    assert(found, `no scan node named ${name}`)
    return found!
  }
  return { result, doc, json, scene, root }
}

function childNamed(node: GltfNode, name: string): GltfNode | undefined {
  return node.listChildren().find((child) => child.getName() === name)
}

/** Column-major 4×4 product, as glTF stores matrices. */
function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0)
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k]
      out[col * 4 + row] = sum
    }
  }
  return out
}

function assertMatrixClose(actual: readonly number[], expected: readonly number[], message: string): void {
  assertEquals(actual.length, 16, message)
  for (let i = 0; i < 16; i++) assert(Math.abs(actual[i] - expected[i]) < 1e-6, `${message}: element ${i} is ${actual[i]}, not ${expected[i]}`)
}

test('a two-scan Place: each scan\'s layers under its node, placed by its localToWorld, with their records', async () => {
  const reads: string[] = []
  const lidarA = await lidarLayer('living.glb', 4)
  const splatA = await splatLayer('living.glb')
  const lidarB = await lidarLayer('kitchen.glb', 3)
  const { result, json, scene, root } = await exportWith({
    includeLayers: true,
    scanLayers: new Map([
      ['scan-a', [offered(lidarA, reads), offered(splatA, reads)]],
      ['scan-b', [offered(lidarB, reads)]],
    ]),
  })

  assertEquals([result.layerCount, result.layersLeftOut], [3, []])
  assertEquals(reads.sort(), ['kitchen.lidar.glb', 'living.lidar.glb', 'living.splat.glb'])
  const extras = scene.getExtras() as Record<string, unknown>
  assertEquals([extras['layerCount'], extras['layersLeftOut']], [3, []])

  const living = root('Living room')
  const kitchen = root('Kitchen')
  for (const [scanRoot, layer] of [[living, lidarA], [living, splatA], [kitchen, lidarB]] as const) {
    const node = childNamed(scanRoot, layer.record.node)
    assert(node, `${layer.record.file} is not under ${scanRoot.getName()}`)
    const record = node!.getExtras()['layer']
    assert(isScanLayerRecord(record), `${layer.record.file} keeps its extras.layer`)
    assertEquals(record, layer.record)
  }
  assertFalse(childNamed(kitchen, 'gaussian-splat') !== undefined, 'the kitchen has no splat layer, so none is under it')
  assertEquals(scene.listChildren().filter((node) => node.getName() === 'lidar-points' || node.getName() === 'gaussian-splat'), [],
    'no layer hangs at the scene root, where the Place frame is not its scan frame')

  // The scan's node carries its frame into the Place; the layer's own node keeps the transform its file gave it.
  const lidarNode = childNamed(living, 'lidar-points')!
  // Blender 5 interprets normalized integer SCALARs as integers and drops
  // unsigned-short custom attributes. World exports keep both values as floats.
  const primitive = lidarNode.getMesh()!.listPrimitives()[0]!
  const confidence = primitive.getAttribute('_CONFIDENCE')!
  const keyframe = primitive.getAttribute('_KEYFRAME')!
  assertEquals([confidence.getComponentType(), confidence.getNormalized()], [5126, false])
  assertEquals([keyframe.getComponentType(), keyframe.getNormalized()], [5126, false])
  assert(Math.abs(confidence.getScalar(0) - 85 / 255) < 1e-6)
  assertEquals(keyframe.getScalar(0), 513)
  assertMatrixClose(lidarNode.getWorldMatrix(), LOCAL_TO_WORLD_A, 'a LiDAR layer sits where its scan sits')
  const splatNode = childNamed(living, 'gaussian-splat')!
  const ownFile = (await readScanGlb(splatA.bytes)).getRoot().listNodes().find((node) => node.getName() === 'gaussian-splat')!
  assertEquals(splatNode.getMatrix(), ownFile.getMatrix(), 'the splat node keeps its placement in the scan frame')
  assertMatrixClose(splatNode.getWorldMatrix(), multiply(LOCAL_TO_WORLD_A, ownFile.getMatrix()), 'and goes into the Place by its scan')
  assertMatrixClose(childNamed(kitchen, 'lidar-points')!.getWorldMatrix(), LOCAL_TO_WORLD_B, 'the kitchen layer sits with the kitchen')

  // The splat itself is whole: every gaussian, every attribute the layer file has.
  const splatPrim = splatNode.getMesh()!.listPrimitives()[0]
  assertEquals(splatPrim.getAttribute('POSITION')?.getCount(), 5)
  const ownPrim = ownFile.getMesh()!.listPrimitives()[0]
  assertEquals(splatPrim.listSemantics().sort(), ownPrim.listSemantics().sort())
  assert(json.extensionsUsed?.includes(KHR_GAUSSIAN_SPLATTING), JSON.stringify(json.extensionsUsed))
  assertFalse(json.extensionsRequired?.includes(KHR_GAUSSIAN_SPLATTING) ?? false, 'used, never required')
})

test('a scan with no layers exports as it did, beside one that has them', async () => {
  const reads: string[] = []
  const lidarA = await lidarLayer('living.glb', 4)
  for (const kitchenLayers of [undefined, [] as ExportLayerSource[]]) {
    const scanLayers = new Map<string, ExportLayerSource[]>([['scan-a', [offered(lidarA, reads)]]])
    if (kitchenLayers) scanLayers.set('scan-b', kitchenLayers)
    const { result, root } = await exportWith({ includeLayers: true, scanLayers })
    assertEquals([result.layerCount, result.layersLeftOut], [1, []])
    assertEquals(root('Kitchen').listChildren().map((node) => node.getName()), ['Points'], 'the kitchen holds its own geometry only')
    assertFalse(result.warnings.some((warning) => warning.includes('Kitchen')), result.warnings.join(' | '))
    assert(childNamed(root('Living room'), 'lidar-points'), 'the living room still has its layer')
  }
})

test('without includeLayers no layer is read and the export is what it was', async () => {
  const reads: string[] = []
  const scanLayers = new Map([['scan-a', [offered(await lidarLayer('living.glb', 4), reads), offered(await splatLayer('living.glb'), reads)]]])
  const { result, scene, json } = await exportWith({ scanLayers })
  assertEquals(reads, [])
  assertEquals([result.layerCount, result.layersLeftOut], [0, []])
  const extras = scene.getExtras() as Record<string, unknown>
  assertFalse(Object.hasOwn(extras, 'layerCount') || Object.hasOwn(extras, 'layersLeftOut'), 'the scene says nothing of layers')
  const names: string[] = []
  scene.traverse((node) => { names.push(node.getName()) })
  assertFalse(names.includes('lidar-points') || names.includes('gaussian-splat'), names.join(', '))
  assertFalse(json.extensionsUsed?.includes(KHR_GAUSSIAN_SPLATTING) ?? false, 'no splat, so the extension is not listed')
})

test('the splat budget: a splat layer that cannot fit is left out, named, and not read', async () => {
  const lidarA = await lidarLayer('living.glb', 4)
  const splatA = await splatLayer('living.glb')
  const cases: Array<{ what: string; budget: { maxBytes: number; maxSplats: number }; reason: RegExp }> = [
    { what: 'too many gaussians', budget: { maxBytes: EXPORT_SPLAT_BUDGET.maxBytes, maxSplats: 4 }, reason: /5 gaussians .* past 4/ },
    { what: 'too many bytes', budget: { maxBytes: splatA.bytes.byteLength - 1, maxSplats: EXPORT_SPLAT_BUDGET.maxSplats }, reason: /bytes of splat .* past/ },
  ]
  for (const { what, budget, reason } of cases) {
    const reads: string[] = []
    const { result, json, root } = await exportWith({
      includeLayers: true,
      splatBudget: budget,
      scanLayers: new Map([['scan-a', [offered(lidarA, reads), offered(splatA, reads)]]]),
    })
    assertEquals(reads, ['living.lidar.glb'], `${what}: the splat is weighed before it is read, and never read`)
    assertEquals(result.layerCount, 1, what)
    assertEquals(result.layersLeftOut.map(({ scanId, id }) => [scanId, id]), [['scan-a', 'gaussian-splat']], what)
    assert(reason.test(result.layersLeftOut[0].reason), `${what}: ${result.layersLeftOut[0].reason}`)
    assert(result.warnings.some((warning) => warning.includes('gaussian-splat') && warning.includes('Living room')), result.warnings.join(' | '))
    assertFalse(childNamed(root('Living room'), 'gaussian-splat') !== undefined, what)
    assert(childNamed(root('Living room'), 'lidar-points'), `${what}: the LiDAR layer is not a splat, and stays`)
    assertFalse(json.extensionsUsed?.includes(KHR_GAUSSIAN_SPLATTING) ?? false, `${what}: no splat is left, so the extension is not listed`)
  }
})

test('the splat budget is weighed again by what a layer file holds, and the scans\' own splats count first', async () => {
  const splatA = await splatLayer('living.glb')

  // A record that says one gaussian, over a file of five: the file decides.
  const reads: string[] = []
  const understated = { ...splatA.record, count: 1 }
  const { result } = await exportWith({
    includeLayers: true,
    splatBudget: { maxBytes: EXPORT_SPLAT_BUDGET.maxBytes, maxSplats: 3 },
    scanLayers: new Map([['scan-a', [offered(splatA, reads, understated)]]]),
  })
  assertEquals(reads, ['living.splat.glb'], 'its record let it be read')
  assertEquals(result.layersLeftOut.map(({ id }) => id), ['gaussian-splat'])
  assert(/5 gaussians/.test(result.layersLeftOut[0].reason), result.layersLeftOut[0].reason)

  // A scan that carries a splat of its own (five gaussians) and a layer of five more, under a budget of eight: the scan
  // is exported whole, and the layer that would pass the budget is left out.
  const withOwnSplat = await scanGlbs(await scanWithSplatDocument(16))
  const own = splatWeight(withOwnSplat.get('scan-a')!.getRoot().listNodes())
  assertEquals(own.splats, 5)
  const second = await exportWith({
    includeLayers: true,
    splatBudget: { maxBytes: EXPORT_SPLAT_BUDGET.maxBytes, maxSplats: 8 },
    scanLayers: new Map([['scan-a', [offered(splatA, [])]]]),
  }, withOwnSplat)
  assertEquals(second.result.layersLeftOut.map(({ id }) => id), ['gaussian-splat'])
  assert(/\(5 already in it\)/.test(second.result.layersLeftOut[0].reason), second.result.layersLeftOut[0].reason)
  assertEquals(splatWeight(second.root('Living room').listChildren()).splats, 5, 'the scan keeps its own splat')
  assert(second.json.extensionsUsed?.includes(KHR_GAUSSIAN_SPLATTING), 'which still lists the extension')
})

test('a layer that cannot be read, has no node of its name, or nests an extension is left out, and the export is made', async () => {
  const lidarA = await lidarLayer('living.glb', 4)
  const splatA = await splatLayer('living.glb')
  const lidarB = await lidarLayer('kitchen.glb', 3)
  const unreadable: ExportLayerSource = { record: lidarA.record, bytes: lidarA.bytes.byteLength, read: () => Promise.reject(new Error('EACCES')) }
  const misnamed = offered(lidarB, [], { ...lidarB.record, node: 'not-there' })
  const nested = { record: splatA.record, bytes: splatA.bytes.byteLength, read: () => readScanGlb(withNestedSplatExtension(splatA.bytes)) }
  const { result, json, root } = await exportWith({
    includeLayers: true,
    scanLayers: new Map([['scan-a', [unreadable, nested]], ['scan-b', [misnamed]]]),
  })
  assertEquals(result.layerCount, 0)
  assertEquals(result.layersLeftOut.map(({ scanId, id }) => `${scanId}/${id}`), ['scan-a/lidar-points', 'scan-a/gaussian-splat', 'scan-b/lidar-points'])
  const [unread, uncarried, missing] = result.layersLeftOut.map(({ reason }) => reason)
  assert(unread.includes('could not be read') && unread.includes('EACCES'), unread)
  assert(uncarried.includes(SPZ), uncarried)
  assert(missing.includes('no node named not-there'), missing)
  assertEquals(result.scanCount, 2, 'the scans are exported all the same')
  assertEquals(root('Living room').listChildren().map((node) => node.getName()), ['Points'])
  for (const name of [KHR_GAUSSIAN_SPLATTING, SPZ]) assertFalse(json.extensionsUsed?.includes(name) ?? false, `${name} is not listed`)
})

test('a scan whose own splat was uploaded with the extension required is exported with it used only', async () => {
  const doc = await scanWithSplatDocument(16)
  doc.createExtension(KHRGaussianSplatting).setRequired(true)
  const required = parseGlb(await writeGlb(doc)).json as { extensionsRequired?: string[] }
  assert(required.extensionsRequired?.includes(KHR_GAUSSIAN_SPLATTING), 'the upload says required')
  const { json } = await exportWith({}, await scanGlbs(doc))
  assert(json.extensionsUsed?.includes(KHR_GAUSSIAN_SPLATTING), JSON.stringify(json.extensionsUsed))
  assertFalse(json.extensionsRequired?.includes(KHR_GAUSSIAN_SPLATTING) ?? false, JSON.stringify(json.extensionsRequired))
})

test('splatWeight counts gaussians and accessor bytes once each, and nothing that is not a splat', async () => {
  const doc = splatDocument(splatFixture(7))
  const node = doc.getRoot().listNodes()[0]
  const weight = splatWeight([node, node])
  assertEquals(weight.splats, 7)
  const prim = node.getMesh()!.listPrimitives()[0]
  assertEquals(weight.bytes, prim.listAttributes().reduce((sum, accessor) => sum + accessor.getByteLength(), 0))
  const points = pointsScanDocument(8)
  assertEquals(splatWeight(points.getRoot().listNodes()), { splats: 0, bytes: 0 })
  // A primitive with only POINTS mode is not a splat; the KHR attributes or the extension object make one.
  const plain = new Document()
  const mesh = plain.createMesh().addPrimitive(plain.createPrimitive().setMode(Primitive.Mode.POINTS)
    .setAttribute('POSITION', plain.createAccessor().setType('VEC3').setArray(new Float32Array(9))))
  assertEquals(splatWeight([plain.createNode().setMesh(mesh)]).splats, 0)
})
