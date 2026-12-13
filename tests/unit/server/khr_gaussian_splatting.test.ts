/**
 * KHR_gaussian_splatting through the server's glTF passes: read and written unchanged with SCAN_GLTF_EXTENSIONS, lost
 * without it, and kept out of quantize() so optimizeScan hands a splat back exactly as it took it. A splat that carries
 * an extension of its own (SPZ compression) cannot be written back: the writer refuses it, the optimizer refuses the
 * scan before any work, and a whole-Place export leaves that splat out with a warning.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/khr_gaussian_splatting.test.ts
 */
import { test } from 'node:test'
import { assert, assertAlmostEquals, assertEquals, assertFalse, assertRejects } from './assert.ts'
import { NodeIO, type Document, type Node as GltfNode, type Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { optimizeScan } from '../../../server/pipeline.ts'
import { composeWorldExport, readScanGlb } from '../../../server/world_export.ts'
import {
  SCAN_GLTF_EXTENSIONS,
  UncarriedSplatExtensionError,
  isSplatPrimitive,
  nestedSplatExtensions,
  uncarriedSplatExtensions,
  withSplatsSetAside,
  type GaussianSplatting,
} from '../../../server/layers/khr_gaussian_splatting.ts'
import { parseGlb } from '../../../server/layers/layer_contract.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'
import {
  SPLAT,
  SPZ,
  pointsScanDocument,
  scanWithSplatDocument,
  splatDocument,
  splatFixture,
  withNestedSplatExtension,
  writeGlb,
  type SplatFixture,
} from './layers_fixture.ts'

const SPLAT_SEMANTICS = ['POSITION', `${SPLAT}:ROTATION`, `${SPLAT}:SCALE`, `${SPLAT}:OPACITY`, `${SPLAT}:SH_DEGREE_0_COEF_0`, `${SPLAT}:SH_DEGREE_1_COEF_2`]

function splatPrims(doc: Document): Primitive[] {
  return doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives()).filter(isSplatPrimitive)
}

function expected(fixture: SplatFixture, semantic: string): Float32Array {
  if (semantic === 'POSITION') return fixture.positions
  if (semantic.endsWith('ROTATION')) return fixture.rotations
  if (semantic.endsWith('SCALE')) return fixture.scales
  if (semantic.endsWith('OPACITY')) return fixture.opacities
  if (semantic.endsWith('SH_DEGREE_0_COEF_0')) return fixture.sh0
  return fixture.sh1[2]
}

/** Every splat attribute, value for value, and the extension object, as the fixture made them. */
function assertSplatUnchanged(doc: Document, fixture: SplatFixture, where: string): void {
  const prims = splatPrims(doc)
  assertEquals(prims.length, 1, `${where}: one splat primitive`)
  const prim = prims[0]
  for (const semantic of SPLAT_SEMANTICS) {
    const accessor = prim.getAttribute(semantic)
    assert(accessor, `${where}: ${semantic} is there`)
    assertEquals(accessor.getComponentType(), 5126, `${where}: ${semantic} is still float32, not quantized`)
    assertEquals([...accessor.getArray()!], [...expected(fixture, semantic)], `${where}: ${semantic} values`)
  }
  const ext = prim.getExtension<GaussianSplatting>(SPLAT)
  assert(ext, `${where}: the extension object survives`)
  assertEquals(ext.getDefinition(), { kernel: 'ellipse', colorSpace: 'srgb_rec709_display', projection: 'perspective', sortingMethod: 'cameraDistance' })
}

function worldMatrixOfSplat(doc: Document): number[] {
  const node = doc.getRoot().listNodes().find((candidate: GltfNode) => candidate.getMesh()?.listPrimitives().some(isSplatPrimitive))
  assert(node, 'a node holds the splat')
  return [...node.getWorldMatrix()]
}

test('KHR_gaussian_splatting: SCAN_GLTF_EXTENSIONS reads and writes the extension object and every attribute unchanged, used and never required', async () => {
  const fixture = splatFixture()
  const glb = await writeGlb(splatDocument(fixture))
  const io = new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS)
  const again = await io.writeBinary(await io.readBinary(glb))
  const { json } = parseGlb(again)
  assertEquals(json.extensionsUsed.includes(SPLAT), true)
  assertEquals((json.extensionsRequired ?? []).includes(SPLAT), false)
  assertEquals(json.meshes[0].primitives[0].extensions[SPLAT].kernel, 'ellipse')
  assertSplatUnchanged(await io.readBinary(again), fixture, 'after a read and a write')
})

test('KHR_gaussian_splatting: an IO with glTF-Transform\'s own extensions only drops the object and the name (why the server registers its own)', async () => {
  const glb = await writeGlb(splatDocument())
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  const { json } = parseGlb(await io.writeBinary(await io.readBinary(glb)))
  assertFalse((json.extensionsUsed ?? []).includes(SPLAT), 'glTF-Transform has no implementation of its own')
  assertEquals(json.meshes[0].primitives[0].extensions?.[SPLAT], undefined)
})

test('optimizeScan: a GLB with a scan point cloud and a placed splat comes back with the splat unchanged, LODs too, and the points quantized', async () => {
  const fixture = splatFixture()
  const doc = pointsScanDocument(64)
  // The splat as a layer sits: its own node with a transform the quantizer must not touch.
  const splat = splatDocument(fixture)
  const { mergeDocuments, unpartition } = await import('@gltf-transform/functions')
  const map = mergeDocuments(doc, splat)
  const splatNode = map.get(splat.getRoot().listNodes()[0]) as GltfNode
  for (const scene of splat.getRoot().listScenes()) map.get(scene)?.dispose()
  splatNode.setTranslation([1, 2, 3]).setRotation([0, Math.SQRT1_2, 0, Math.SQRT1_2]).setScale([1.5, 1.5, 1.5])
  doc.getRoot().getDefaultScene()!.addChild(splatNode)
  await doc.transform(unpartition())
  const before = worldMatrixOfSplat(doc)

  const result = await optimizeScan(await writeGlb(doc), { lodMinPoints: 10, lodVoxelsM: [0.1] })
  assert(result.stages.every((stage) => stage.ok), JSON.stringify(result.stages))
  assertEquals(result.stats.splats, fixture.count, 'gaussians are counted as splats')
  assertEquals(result.stats.points, 64, 'and not as points')

  const io = new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS)
  const optimized = await io.readBinary(result.optimized.bytes)
  assertSplatUnchanged(optimized, fixture, 'optimized')
  const after = worldMatrixOfSplat(optimized)
  for (let i = 0; i < 16; i++) assertAlmostEquals(after[i], before[i], 1e-6, `splat world matrix [${i}]`)
  const { json } = parseGlb(result.optimized.bytes)
  assert(json.extensionsUsed.includes('KHR_mesh_quantization'), 'the scan points were quantized')
  assertFalse((json.extensionsRequired ?? []).includes(SPLAT))

  assertEquals(result.lods.length, 1)
  const lod = await io.readBinary(result.lods[0].bytes)
  assertSplatUnchanged(lod, fixture, 'LOD')
  assertEquals(result.lods[0].points! < 64, true, 'the LOD thinned the scan points, not the splat')
})

test('withSplatsSetAside: a mesh that mixes a splat with other primitives keeps the splat where it was', async () => {
  const fixture = splatFixture()
  const doc = pointsScanDocument(16)
  const splat = splatDocument(fixture)
  const { mergeDocuments, unpartition, quantize } = await import('@gltf-transform/functions')
  const map = mergeDocuments(doc, splat)
  const splatPrim = map.get(splat.getRoot().listMeshes()[0].listPrimitives()[0]) as Primitive
  for (const scene of splat.getRoot().listScenes()) map.get(scene)?.dispose()
  // The splat leaves its own mesh and node for the points' mesh.
  map.get(splat.getRoot().listMeshes()[0])?.dispose()
  map.get(splat.getRoot().listNodes()[0])?.dispose()
  const pointsNode = doc.getRoot().listNodes().find((node) => node.getName() === 'Points')!
  pointsNode.getMesh()!.addPrimitive(splatPrim)
  pointsNode.setTranslation([0.5, 0, -2])
  await doc.transform(unpartition())
  const before = [...pointsNode.getWorldMatrix()]

  await withSplatsSetAside(doc, () => doc.transform(quantize({ quantizePosition: 14 })))
  assertSplatUnchanged(doc, fixture, 'after quantize')
  const after = worldMatrixOfSplat(doc)
  for (let i = 0; i < 16; i++) assertAlmostEquals(after[i], before[i], 1e-9, `world matrix [${i}]`)
  const points = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives()).find((prim) => !isSplatPrimitive(prim))!
  assertEquals(points.getAttribute('POSITION')!.getComponentType() !== 5126, true, 'the other primitive was quantized')
})

test('KHR_gaussian_splatting: a splat with an extension of its own (SPZ) is read with it and named, and the writer refuses it rather than point it at renumbered bytes', async () => {
  const io = new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS)
  const doc = await io.readBinary(withNestedSplatExtension(await writeGlb(splatDocument())))
  const [prim] = splatPrims(doc)
  assertEquals(nestedSplatExtensions(prim), [SPZ])
  assertEquals(uncarriedSplatExtensions(doc), [SPZ])
  // A write renumbers buffer views and drops one no accessor uses, so the nested `bufferView` would name other bytes.
  await assertRejects(() => io.writeBinary(doc), UncarriedSplatExtensionError, SPZ)
  // A splat with none, and a document with no splat, have nothing to refuse.
  assertEquals(uncarriedSplatExtensions(await io.readBinary(await writeGlb(splatDocument()))), [])
  assertEquals(uncarriedSplatExtensions(pointsScanDocument(4)), [])
})

test('optimizeScan: a scan whose splat carries an extension of its own is refused before any work, and the error names it', async () => {
  const glb = withNestedSplatExtension(await writeGlb(await scanWithSplatDocument(64)))
  const error = await assertRejects(() => optimizeScan(glb, { lodMinPoints: 10, lodVoxelsM: [0.1] }), UncarriedSplatExtensionError, SPZ)
  assertEquals((error as UncarriedSplatExtensionError).extensions, [SPZ])
  assert((error as Error).message.includes('served as it was uploaded'), (error as Error).message)
})

/** A Place holding `scans`, each at the Place origin, with nothing else in it. */
function placeOf(scans: Array<Pick<ScanManifest, 'scanId' | 'name' | 'filename'>>): WorldProject {
  const nowhere = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  return {
    worldId: 'world-splats',
    name: 'Splats',
    shareSlug: 'splats',
    projectId: null,
    originGeoPose: nowhere,
    localFrame: { type: 'ENU_Y_UP', origin: nowhere, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    scans: scans.map((scan) => ({
      ...scan,
      projectId: null,
      sessionId: null,
      glbUrl: `/scans/${scan.filename}`,
      geoPose: nowhere,
      localToWorld: identity,
      accuracyM: null,
      geoDistanceM: null,
      capturedAt: '2026-12-05T10:00:00.000Z',
      pointCount: null,
      detectionCount: null,
      layerIndex: [],
      status: 'ready',
    })),
    things: [],
    thingObservations: [],
    members: [],
    jobs: [],
    editPatches: [],
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
  }
}

test('composeWorldExport: a scan whose splat carries an extension of its own is exported without that splat and warned about; its points and another scan\'s splat stay', async () => {
  const spz = await readScanGlb(withNestedSplatExtension(await writeGlb(await scanWithSplatDocument(16))))
  const plain = await readScanGlb(await writeGlb(splatDocument()))
  // The SPZ scan comes first: its splat is taken out while the export holds no other, and the plain one brings the
  // extension back.
  const both = await composeWorldExport(
    placeOf([{ scanId: 'scan-spz', name: 'Compressed', filename: 'spz.glb' }, { scanId: 'scan-plain', name: 'Plain', filename: 'plain.glb' }]),
    new Map([['scan-spz', spz], ['scan-plain', plain]]),
    { exportedAt: '2026-12-05T12:00:00.000Z' },
  )
  assertEquals(both.scanCount, 2)
  assert(both.warnings.some((warning) => warning.includes('Scan "Compressed"') && warning.includes(SPZ) && warning.includes('not in this export')), both.warnings.join('\n'))
  const exported = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).readBinary(both.bytes)
  assertEquals(splatPrims(exported).length, 1, 'the plain scan\'s splat, and not the compressed one')
  assertEquals(uncarriedSplatExtensions(exported), [])
  assert(exported.getRoot().listNodes().some((node) => node.getName() === 'Points'), 'the compressed scan\'s own points are there')
  const { json } = parseGlb(both.bytes)
  assert(json.extensionsUsed.includes(SPLAT))
  assertFalse(json.extensionsUsed.includes(SPZ))
  assert(json.meshes.every((mesh: { primitives: unknown[] }) => mesh.primitives.length > 0), 'no mesh is left empty')

  // On its own, the export says nothing of a splat it does not hold.
  const alone = await composeWorldExport(placeOf([{ scanId: 'scan-spz', name: 'Compressed', filename: 'spz.glb' }]), new Map([['scan-spz', spz]]))
  const aloneJson = parseGlb(alone.bytes).json
  assertFalse((aloneJson.extensionsUsed ?? []).includes(SPLAT))
  assertEquals(aloneJson.meshes.length, 1, 'the points')
  // The source document is the caller's, and keeps its splat.
  assertEquals(uncarriedSplatExtensions(spz), [SPZ])
})
