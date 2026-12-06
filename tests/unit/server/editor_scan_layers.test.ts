/**
 * A scan's layers in the editor (src/viewer/scan-layers.ts) and the splats a Place keeps (src/viewer/place-splat-layers.ts):
 *
 *  - G4: a loaded object is filed by its layer record (`extras.layer.type`), and a splat primitive's fallback points are
 *    the splat layer, not the scan's point cloud. A GLB without records is filed as before (no scan layer: the editor's
 *    own rules put its points in the point cloud).
 *  - The layer list the server serves, read; where each file and the layered GLB are fetched from.
 *  - The LiDAR layer's file read by GLTFLoader, and its colours by confidence.
 *  - A splat layer over the device's splat limits, its count or its bytes, is not loaded, as the trained splat is not;
 *    nor is an external splat GLB over them. A listed layer is refused before its file is read only when no SH degree
 *    would fit, and every file is read only up to the device's byte limit (readBodyWithin), which both editors share.
 *  - A splat loaded from an address is kept in the Place as a 'layer' patch, without the access token, and taken out by
 *    a later patch. Its label is cut to the patch route's 80 characters (TAM-11).
 */
import { assert, assertAlmostEquals, assertEquals, assertRejects } from './assert.ts'
import { buildGlb, loadGlb, UNSIGNED_BYTE, type PointsNodeSpec } from './khr_glb_fixture.ts'
import * as THREE from 'three'
import {
  LIDAR_POINT_SIZE,
  RefusedHere,
  clampPointSize,
  confidenceColor,
  confidenceColors,
  declaredLength,
  estimateSplatLayerBytes,
  gltfSplatBudgetProblem,
  layerPlacementProblem,
  layerRecordOf,
  readBodyWithin,
  readLayerRecord,
  readScanLayerList,
  scanBundleDownloadName,
  scanBundlePath,
  scanLayerFilePath,
  scanLayerMeta,
  scanLayerOf,
  scanLayersPath,
  splatBudgetProblem,
  splatBytesProblem,
  splatRecordProblem,
  type ScanLayerType,
} from '../../../src/viewer/scan-layers.ts'
import { shSemantic, threeAttributeName } from '../../../src/viewer/khr-splat.ts'
import { SPLAT_BUDGETS } from '../../../src/viewer/splat-budget.ts'
import {
  PLACE_SPLAT_LABEL_MAX,
  PLACE_SPLAT_PREFIX,
  isGlbSource,
  keptSplatUrl,
  placeSplatLabel,
  placeSplatLayers,
  placeSplatPatch,
  placeSplatTargetId,
  splatAddressSource,
  splatLabelOf,
  takeOutOfPlaceQuestion,
} from '../../../src/viewer/place-splat-layers.ts'
import type { EditPatch } from '../../../src/world/types.ts'
import { test } from 'node:test'

const KHR = 'KHR_gaussian_splatting'

function record(id: string, type: ScanLayerType, extra: Record<string, unknown> = {}) {
  return {
    id,
    type,
    file: type === 'lidar-points' ? 'room.lidar.glb' : 'room.splat.glb',
    node: type,
    encoding: type === 'lidar-points' ? 'points' : KHR,
    frame: 'scan',
    units: 'm',
    producer: 'depth-reconstruct',
    count: 2,
    createdAt: '2026-12-05T10:00:00.000Z',
    source: 'room.glb',
    ...extra,
  }
}

const position = (values: number[]) => ({ semantic: 'POSITION', type: 'VEC3' as const, values })

/** A LiDAR node as the contract writes it: POSITION, COLOR_0 and _CONFIDENCE as unorm8, and _KEYFRAME. */
function lidarNode(extras: Record<string, unknown> | undefined = { layer: record('layer-lidar', 'lidar-points') }): PointsNodeSpec {
  return {
    name: 'lidar-points',
    attributes: [
      position([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      { semantic: 'COLOR_0', type: 'VEC3', componentType: UNSIGNED_BYTE, normalized: true, values: [255, 0, 0, 0, 255, 0, 0, 0, 255] },
      { semantic: '_CONFIDENCE', type: 'SCALAR', componentType: UNSIGNED_BYTE, normalized: true, values: [0, 128, 255] },
      { semantic: '_KEYFRAME', type: 'SCALAR', componentType: UNSIGNED_BYTE, values: [0, 0, 1] },
    ],
    ...(extras ? { extras } : {}),
  }
}

/** A splat node: the extension's attributes at degree 0. */
function splatNode(extras?: Record<string, unknown>, name = 'gaussian-splat'): PointsNodeSpec {
  return {
    name,
    attributes: [
      position([0, 0, 0, 1, 1, 1]),
      { semantic: `${KHR}:ROTATION`, type: 'VEC4', values: [0, 0, 0, 1, 0, 0, 0, 1] },
      { semantic: `${KHR}:SCALE`, type: 'VEC3', values: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1] },
      { semantic: `${KHR}:OPACITY`, type: 'SCALAR', values: [0.5, 0.5] },
      { semantic: `${KHR}:SH_DEGREE_0_COEF_0`, type: 'VEC3', values: [0, 0, 0, 0, 0, 0] },
      { semantic: 'COLOR_0', type: 'VEC3', values: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5] },
    ],
    extensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } },
    ...(extras ? { extras } : {}),
  }
}

function pointsByName(root: THREE.Object3D): Map<string, THREE.Points> {
  const found = new Map<string, THREE.Points>()
  root.traverse((obj) => {
    if (obj instanceof THREE.Points) found.set(String(obj.userData['name'] ?? obj.name), obj)
  })
  return found
}

test('G4: objects are filed by their layer record, and a splat\'s fallback points are the splat layer', async () => {
  const root = await loadGlb(buildGlb([
    lidarNode(),
    splatNode({ layer: record('layer-splat', 'gaussian-splat') }),
    // A splat primitive with no record is still the splat, never the scan's point cloud.
    splatNode(undefined, 'loose-splat'),
    // The scan's own points, with no record: not a scan layer, so the editor's point-cloud rule files them as before.
    { name: 'point-cloud', attributes: [position([0, 0, 0, 0, 0, 1])] },
    // A record on the node above a primitive files the primitive.
    { name: 'scan-depth', attributes: [position([2, 2, 2])], parent: { name: 'depth-group', extras: { layer: record('layer-lidar-2', 'lidar-points') } } },
  ], [KHR]))
  const points = pointsByName(root)
  const filed = (name: string) => scanLayerOf(points.get(name)!, root)
  assertEquals(filed('lidar-points')?.type, 'lidar-points')
  assertEquals(filed('lidar-points')?.record?.id, 'layer-lidar')
  assertEquals(filed('gaussian-splat')?.type, 'gaussian-splat')
  assertEquals(filed('gaussian-splat')?.record?.id, 'layer-splat')
  assertEquals(filed('loose-splat'), { type: 'gaussian-splat', record: null })
  assertEquals(filed('point-cloud'), null)
  assertEquals(filed('scan-depth')?.record?.id, 'layer-lidar-2')
  // Only points are filed: a group with a record is not itself a layer object.
  assertEquals(scanLayerOf(points.get('scan-depth')!.parent!, root), null)
})

test('a GLB without layer records files nothing as a scan layer', async () => {
  const root = await loadGlb(buildGlb([
    { name: 'point-cloud', attributes: [position([0, 0, 0, 1, 1, 1])] },
    { name: 'more-points', attributes: [position([3, 3, 3])], extras: { label: 'not a layer' } },
  ]))
  let count = 0
  root.traverse((obj) => {
    if (obj instanceof THREE.Points) {
      count += 1
      assertEquals(scanLayerOf(obj, root), null)
    }
  })
  assertEquals(count, 2)
})

test('a record of a type this editor does not draw, or with no id, is no record', () => {
  assertEquals(readLayerRecord({ ...record('x', 'lidar-points'), type: 'mesh' }), null)
  assertEquals(readLayerRecord({ ...record('x', 'lidar-points'), id: '' }), null)
  assertEquals(readLayerRecord('layer'), null)
  const object = new THREE.Object3D()
  object.userData['layer'] = { id: 'x', type: 'semantic-masks' }
  assertEquals(layerRecordOf(object), null)
})

test('the layer list is read, skipping what it cannot use', () => {
  const list = readScanLayerList({
    scan: 'room.glb',
    layers: [
      record('layer-lidar', 'lidar-points', { producer: { kind: 'job', name: 'depth-reconstruct', version: '1' } }),
      record('layer-splat', 'gaussian-splat', { count: -1, source: { file: 'room.splat.ply' } }),
      record('layer-lidar', 'lidar-points'),
      { id: 'layer-mesh', type: 'mesh' },
      null,
    ],
  })
  assert(list)
  assertEquals(list.scan, 'room.glb')
  assertEquals(list.skipped, 3)
  assertEquals(list.layers.map((layer) => layer.id), ['layer-lidar', 'layer-splat'])
  assertEquals(list.layers[0]!.producer, 'depth-reconstruct')
  assertEquals(list.layers[0]!.file, 'room.lidar.glb')
  assertEquals(list.layers[1]!.count, null)
  assertEquals(list.layers[1]!.source, 'room.splat.ply')
  // A layer moved or placed again keeps its id and createdAt and gets an updatedAt; one never moved has none.
  assertEquals(list.layers[0]!.updatedAt, null)
  assertEquals(readLayerRecord(record('layer-splat', 'gaussian-splat', { updatedAt: '2026-12-05T11:00:00.000Z' }))?.updatedAt, '2026-12-05T11:00:00.000Z')
  assertEquals(readScanLayerList({ scan: 'room.glb' }), null)
  assertEquals(readScanLayerList([record('a', 'lidar-points')]), null)
  assertEquals(readScanLayerList({ layers: [] })?.scan, null)
})

test('a layer is placed on its scan only in the scan\'s frame and in metres', () => {
  assertEquals(layerPlacementProblem({ frame: 'scan', units: 'm' }), null)
  assertEquals(layerPlacementProblem({ frame: null, units: null }), null)
  assert(layerPlacementProblem({ frame: 'world', units: 'm' })?.includes('"world"'))
  assert(layerPlacementProblem({ frame: 'scan', units: 'mm' })?.includes('"mm"'))
})

test('the layer list, each layer file and the layered GLB are fetched from the scan\'s routes', () => {
  assertEquals(scanLayersPath('room scan.glb'), '/scans/room%20scan.glb/layers')
  assertEquals(scanBundlePath('room.glb'), '/scans/room.glb/bundle.glb')
  // The name the bundle route's Content-Disposition gives it (server/main.ts), which a browser takes over the link's own.
  assertEquals(scanBundleDownloadName('room.glb'), 'room.bundle.glb')
  assertEquals(scanBundleDownloadName('Room.GLB'), 'Room.bundle.glb')
  assertEquals(scanLayerFilePath({ file: 'room.lidar.glb' }), '/scans/room.lidar.glb')
  assertEquals(scanLayerFilePath({ file: '/scans/room.splat.glb' }), '/scans/room.splat.glb')
  // Nothing outside the scan's folder on this server is fetched.
  assertEquals(scanLayerFilePath({ file: '../secrets.glb' }), null)
  assertEquals(scanLayerFilePath({ file: 'https://scan.example.org/room.lidar.glb' }), null)
  assertEquals(scanLayerFilePath({ file: '/scans/a/b.glb' }), null)
  assertEquals(scanLayerFilePath({ file: null }), null)
  // A /scans/ path names a plain file only. The headset sends its access token with the request, so a path that leaves
  // the scans folder once the server reads it is never fetched: the parent folder, or the folder itself, as they are, as
  // the server decodes them, or with Windows separators.
  assertEquals(scanLayerFilePath({ file: '/scans/x.lidar.glb' }), '/scans/x.lidar.glb')
  for (const file of ['/scans/..', '/scans/.', '/scans/%2e%2e', '/scans/%2E%2E', '/scans/..\\worlds\\demo', '/scans/x\\..\\..\\worlds\\demo', '/scans/a\\b.glb', '/scans/.hidden.glb', '/scans/', '/scans/a%2fb.glb']) {
    assertEquals(scanLayerFilePath({ file }), null, file)
  }
  // A bare name is encoded once, so the server reads it as written: a % in it stays a %.
  for (const file of ['..', '.', '.hidden.glb', '..\\worlds\\demo', 'a\\b.glb']) assertEquals(scanLayerFilePath({ file }), null, file)
  assertEquals(scanLayerFilePath({ file: 'room scan.lidar.glb' }), '/scans/room%20scan.lidar.glb')
  assertEquals(scanLayerFilePath({ file: '50%.lidar.glb' }), '/scans/50%25.lidar.glb')
  assertEquals(scanLayerFilePath({ file: '/scans/room scan.lidar.glb' }), '/scans/room%20scan.lidar.glb')
  assertEquals(scanLayerFilePath({ file: '/scans/a?b#c.glb' }), '/scans/a%3Fb%23c.glb', 'a query or fragment is part of the name')
})

test('the LiDAR file reads as the contract writes it, and colours by confidence red to amber to green', async () => {
  const root = await loadGlb(buildGlb([lidarNode()]))
  const points = pointsByName(root).get('lidar-points')!
  const colour = points.geometry.getAttribute('color')
  const confidence = points.geometry.getAttribute('_confidence')
  assert(colour && confidence, 'GLTFLoader keeps COLOR_0 as color and _CONFIDENCE as _confidence')
  assertEquals(colour.getX(0), 1)
  assertAlmostEquals(confidence.getX(1), 128 / 255, 1e-6)
  assert(points.geometry.getAttribute('_keyframe') !== undefined)
  const colours = confidenceColors(confidence)
  assertEquals(colours.length, 9)
  confidenceColor(0).forEach((want, i) => assertAlmostEquals(colours[i]!, want, 1e-6))
  confidenceColor(1).forEach((want, i) => assertAlmostEquals(colours[6 + i]!, want, 1e-6))
  // Low is red, high is green, the middle amber (red and green both high).
  const [r0, g0] = confidenceColor(0)
  const [r1, g1] = confidenceColor(1)
  const [rm, gm, bm] = confidenceColor(0.5)
  assert(r0 > g0 && g1 > r1, 'red at 0, green at 1')
  assert(rm > 0.5 && gm > 0.3 && bm < 0.1, `amber in the middle: ${rm} ${gm} ${bm}`)
  // Out of range is clamped; not a number is grey.
  assertEquals(confidenceColor(2), confidenceColor(1))
  assertEquals(confidenceColor(-1), confidenceColor(0))
  const [gr, gg, gb] = confidenceColor(Number.NaN)
  assertEquals(gr, gg)
  assertEquals(gg, gb)
})

test('the point size control stays in its range', () => {
  assertEquals(clampPointSize(1), LIDAR_POINT_SIZE.max)
  assertEquals(clampPointSize(0), LIDAR_POINT_SIZE.min)
  assertEquals(clampPointSize(Number.NaN), LIDAR_POINT_SIZE.initial)
  assertEquals(clampPointSize(0.02), 0.02)
})

test('a layer row says how many, who made it and where it is kept', () => {
  assertEquals(scanLayerMeta({ type: 'lidar-points', count: 1200, producer: 'depth-reconstruct', file: 'room.lidar.glb' }),
    `${(1200).toLocaleString()} points · depth-reconstruct · room.lidar.glb`)
  assertEquals(scanLayerMeta({ type: 'gaussian-splat', count: 1, producer: null, file: null }, true), '1 splat · in the scan\'s GLB')
})

test('a splat layer over the device\'s splat limit is not loaded, and the row says why', () => {
  for (const deviceClass of ['phone', 'desktop'] as const) {
    const { maxSplats } = SPLAT_BUDGETS[deviceClass]
    // A record that does not say how many is read first; the file's own count is checked then.
    assertEquals(splatBudgetProblem(null, deviceClass), null)
    const problem = splatBudgetProblem(maxSplats + 1, deviceClass)
    assert(problem !== null, `${deviceClass} over its limit`)
    assert(problem.includes(`${(maxSplats + 1).toLocaleString()} gaussians, over the ${maxSplats.toLocaleString()} limit`), problem)
  }
  // At its count limit a desktop draws a degree-0 layer. A phone's byte limit comes first at any degree (the next test).
  assertEquals(splatBudgetProblem(SPLAT_BUDGETS.desktop.maxSplats, 'desktop', 0), null)
  assert(splatBudgetProblem(SPLAT_BUDGETS.phone.maxSplats + 1, 'phone')!.endsWith('on phones and tablets.'))
  // A splat a phone may not draw, a desktop may.
  assertEquals(splatBudgetProblem(SPLAT_BUDGETS.phone.maxSplats + 1, 'desktop'), null)
})

test('a splat layer over the device\'s byte limit is not loaded either: its bytes are worked out from its count', () => {
  // The server's splat layer is float32 throughout, with a float32 VEC4 COLOR_0: 72 bytes a splat at degree 0, and 12
  // more for each SH coefficient past the DC one.
  assertEquals(estimateSplatLayerBytes(1, 0), 72)
  assertEquals(estimateSplatLayerBytes(1, 2), 168)
  assertEquals(estimateSplatLayerBytes(1, 3), 252)
  // A record does not say its degree: the largest is taken.
  assertEquals(estimateSplatLayerBytes(1), 252)
  assertEquals(estimateSplatLayerBytes(1, null), 252)

  // The trainer's default, a million gaussians, is inside the phone's count limit, and over its 100 MiB from degree 1 up.
  const million = 1_000_000
  assert(million <= SPLAT_BUDGETS.phone.maxSplats)
  const fromRecord = splatBudgetProblem(million, 'phone')
  assert(fromRecord?.startsWith('Not drawn here: up to ') && fromRecord.endsWith('on phones and tablets.'), String(fromRecord))
  const fromFile = splatBudgetProblem(million, 'phone', 2)
  assert(fromFile?.startsWith('Not drawn here: about ') && fromFile.includes(million.toLocaleString()), String(fromFile))
  // The file's own degree is what put it over, so its reason names it.
  assertEquals(fromFile, `Not drawn here: about 160.2 MB for ${million.toLocaleString()} gaussians at SH degree 2, over the 100.0 MB limit on phones and tablets.`)
  assertEquals(splatBudgetProblem(million, 'phone', 0), null)
  assertEquals(splatBudgetProblem(million, 'desktop'), null)
  // A desktop's 1 GiB holds four million at degree 3, not five.
  assertEquals(splatBudgetProblem(4_000_000, 'desktop', 3), null)
  assert(splatBudgetProblem(5_000_000, 'desktop', 3)?.endsWith('on desktops.'))
})

test('a listed splat layer is refused before its file is read only when no SH degree fits: its count, or its bytes at degree 0', () => {
  const { maxBytes, maxSplats } = SPLAT_BUDGETS.phone
  // The trainer's default is degree 2 (BRUSH_SH_DEGREE): 500,000 gaussians are 84 MB there and up to 126 MB at degree 3.
  // A record does not say its degree, so the switch lets the file decide.
  assertEquals(splatRecordProblem(500_000, 'phone'), null)
  assert(splatBudgetProblem(500_000, 'phone') !== null, 'the degree-3 estimate would have refused it')
  assertEquals(splatRecordProblem(1_000_000, 'phone'), null, 'a million fit at degree 0: 72 MB')
  // 72 bytes a gaussian at degree 0: the most a phone's 100 MiB holds is 1,456,355.
  const most = Math.floor(maxBytes / 72)
  assertEquals(most, 1_456_355)
  assertEquals(splatRecordProblem(most, 'phone'), null)
  assertEquals(
    splatRecordProblem(1_460_000, 'phone'),
    `Not drawn here: ${(1_460_000).toLocaleString()} gaussians take at least 100.3 MB, over the 100.0 MB limit on phones and tablets.`,
  )
  // Over the gaussian limit, whatever the degree.
  assertEquals(
    splatRecordProblem(maxSplats + 1, 'phone'),
    `Not drawn here: ${(maxSplats + 1).toLocaleString()} gaussians, over the ${maxSplats.toLocaleString()} limit on phones and tablets.`,
  )
  assertEquals(splatRecordProblem(null, 'phone'), null, 'a count the record does not give is checked on the file')
  assertEquals(splatRecordProblem(SPLAT_BUDGETS.desktop.maxSplats, 'desktop'), null)
  assert(splatRecordProblem(SPLAT_BUDGETS.desktop.maxSplats + 1, 'desktop')?.endsWith('on desktops.'))
  assertEquals(splatRecordProblem(maxSplats + 1, 'phone', 'in the headset editor')?.endsWith('limit in the headset editor.'), true)
})

const MIB = 1024 * 1024

/** A body that counts how many chunks are read from it and whether it was cancelled. Nothing is read ahead. */
function countedBody(chunk: Uint8Array, chunks: number) {
  const seen = { pulls: 0, cancelled: false }
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulls >= chunks) {
        controller.close()
        return
      }
      seen.pulls += 1
      controller.enqueue(chunk)
    },
    cancel() {
      seen.cancelled = true
    },
  }, { highWaterMark: 0 })
  return { stream, seen }
}

test('a file over the byte limit by its Content-Length is refused before a byte of its body is read', async () => {
  const { maxBytes } = SPLAT_BUDGETS.phone
  const { stream, seen } = countedBody(new Uint8Array(MIB), 200)
  const response = new Response(stream, { headers: { 'content-length': String(maxBytes + 10 * MIB) } })
  const error = await assertRejects(() => readBodyWithin(response, 'phone'), RefusedHere)
  assertEquals(error.message, 'Not drawn here: the file is 110.0 MB, over the 100.0 MB limit on phones and tablets.')
  assertEquals(seen.pulls, 0, 'nothing was read')
  assertEquals(seen.cancelled, true, 'the body was cancelled')
  // Where the limit holds is said as the caller says it; a desktop's limit is its own.
  const headset = new Response(countedBody(new Uint8Array(MIB), 1).stream, { headers: { 'content-length': String(maxBytes + 1) } })
  await assertRejects(() => readBodyWithin(headset, 'phone', 'in the headset editor'), RefusedHere, 'limit in the headset editor.')
  const desktop = new Response(countedBody(new Uint8Array(MIB), 1).stream, { headers: { 'content-length': String(SPLAT_BUDGETS.desktop.maxBytes + 1) } })
  await assertRejects(() => readBodyWithin(desktop, 'desktop'), RefusedHere, 'over the 1024.0 MB limit on desktops.')
})

test('a chunked body, and an encoded one that declares a length under the limit, are cancelled at the limit, not read whole', async () => {
  const { maxBytes } = SPLAT_BUDGETS.phone
  const chunk = new Uint8Array(MIB)
  // Chunked: no Content-Length at all.
  const chunked = countedBody(chunk, 200)
  const error = await assertRejects(() => readBodyWithin(new Response(chunked.stream), 'phone'), RefusedHere)
  assertEquals(error.message, 'Not drawn here: the file runs past the 100.0 MB limit on phones and tablets.')
  assertEquals(chunked.seen.pulls, maxBytes / MIB + 1, 'one chunk past the limit, and no more')
  assertEquals(chunked.seen.cancelled, true)

  // A gzip body's Content-Length is its size on the wire, not what fetch hands over once it is decoded: 4 KB here, and
  // 200 MB decoded. The body is counted as it is read.
  for (const encoding of ['gzip', 'br']) {
    const encoded = countedBody(chunk, 200)
    const response = new Response(encoded.stream, { headers: { 'content-length': '4096', 'content-encoding': encoding } })
    await assertRejects(() => readBodyWithin(response, 'phone'), RefusedHere, 'runs past the 100.0 MB limit')
    assertEquals(encoded.seen.pulls, maxBytes / MIB + 1, encoding)
    assertEquals(encoded.seen.cancelled, true, encoding)
  }
})

test('a body within the byte limit is read whole, with or without a Content-Length, encoded or not', async () => {
  const declared = await readBodyWithin(new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-length': '4' } }), 'phone')
  assertEquals([...new Uint8Array(declared)], [1, 2, 3, 4])
  const pieces = () => {
    let sent = 0
    const chunks = [new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5, 6])]
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === chunks.length) controller.close()
        else controller.enqueue(chunks[sent++]!)
      },
    })
  }
  assertEquals([...new Uint8Array(await readBodyWithin(new Response(pieces()), 'phone'))], [1, 2, 3, 4, 5, 6])
  const gzip = new Response(pieces(), { headers: { 'content-length': '2', 'content-encoding': 'gzip' } })
  assertEquals([...new Uint8Array(await readBodyWithin(gzip, 'phone'))], [1, 2, 3, 4, 5, 6])
  // Exactly at the limit is within it.
  const atLimit = countedBody(new Uint8Array(MIB), SPLAT_BUDGETS.phone.maxBytes / MIB)
  assertEquals((await readBodyWithin(new Response(atLimit.stream), 'phone')).byteLength, SPLAT_BUDGETS.phone.maxBytes)
  assertEquals(atLimit.seen.cancelled, false)
})

/** Fallback points of a splat primitive with `count` splats at SH degree `degree`: what the budget reads, no more. */
function sizedSplat(positions: Float32Array, degree: number): THREE.Points {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  for (let l = 1; l <= degree; l++) geometry.setAttribute(threeAttributeName(shSemantic(l, 0)), new THREE.BufferAttribute(new Float32Array(3), 3))
  const points = new THREE.Points(geometry)
  points.userData['gltfExtensions'] = { [KHR]: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } }
  return points
}

test('an external splat GLB is refused by its size before it is read, and by its splats together before any is converted', () => {
  const { maxBytes } = SPLAT_BUDGETS.phone
  assertEquals(splatBytesProblem(maxBytes, 'phone'), null)
  assertEquals(splatBytesProblem(null, 'phone'), null)
  assert(splatBytesProblem(maxBytes + 1, 'phone')?.startsWith('Not drawn here: the file is '))
  assertEquals(splatBytesProblem(maxBytes + 1, 'desktop'), null)
  // The size a response says its body is.
  assertEquals(declaredLength(new Headers({ 'content-length': '1234' })), 1234)
  assertEquals(declaredLength(new Headers()), null)
  assertEquals(declaredLength(new Headers({ 'content-length': 'lots' })), null)

  // Two primitives at degree 3 that a phone could draw one at a time, and not together: the limit is per file.
  const shared = new Float32Array(210_000 * 3)
  const one = new THREE.Group().add(sizedSplat(shared, 3))
  assertEquals(gltfSplatBudgetProblem(one, 'phone'), null)
  const two = new THREE.Group().add(sizedSplat(shared, 3), sizedSplat(shared, 3))
  assert(gltfSplatBudgetProblem(two, 'phone')?.includes((420_000).toLocaleString()))
  assertEquals(gltfSplatBudgetProblem(two, 'desktop'), null)
  // The degree is the highest of them; points with no splat extension are not counted.
  const mixed = new THREE.Group().add(sizedSplat(shared, 0), sizedSplat(shared, 3), new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(shared, 3))))
  assert(gltfSplatBudgetProblem(mixed, 'phone')?.includes('about'))
})

// ─── Splats a Place keeps ─────────────────────────────────────────────────────

function patch(targetId: string, visible: boolean | undefined, label?: string, scope: EditPatch['scope'] = 'layer'): EditPatch {
  return {
    patchId: `p-${Math.random()}`,
    worldId: 'world-1',
    targetId,
    scope,
    ...(label !== undefined ? { label } : {}),
    ...(visible !== undefined ? { visible } : {}),
    createdAt: '2026-12-05T00:00:00.000Z',
  }
}

test('a splat loaded from an address is kept as a layer patch, and the last patch of an address decides', () => {
  const body = placeSplatPatch('/scans/room.splat.glb', 'room.splat.glb', true)
  assertEquals(body, { scope: 'layer', targetId: `${PLACE_SPLAT_PREFIX}/scans/room.splat.glb`, label: 'room.splat.glb', visible: true })
  const room = `${PLACE_SPLAT_PREFIX}/scans/room.splat.glb`
  assertEquals(placeSplatTargetId('/scans/room.splat.glb'), room)
  const garden = `${PLACE_SPLAT_PREFIX}https://splats.example.org/garden.spz`
  const kept = placeSplatLayers([
    patch(garden, true, 'garden.spz'),
    patch(room, true, 'room'),
    patch('layer-points', false),
    patch(`${PLACE_SPLAT_PREFIX}https://splats.example.org/old.ply`, true),
    patch(`${PLACE_SPLAT_PREFIX}https://splats.example.org/old.ply`, false),
    patch(garden, false),
    patch(room, undefined, 'room, renamed'),
    patch(garden, true),
    patch(`${PLACE_SPLAT_PREFIX}/scans/x.glb`, true, 'x', 'object'),
  ])
  // Added in this order; old.ply was taken out; the garden came back; the room's label is the last one.
  assertEquals(kept, [
    { targetId: garden, url: 'https://splats.example.org/garden.spz', label: 'garden.spz' },
    { targetId: room, url: '/scans/room.splat.glb', label: 'room, renamed' },
  ])
  assertEquals(placeSplatLayers(undefined), [])
  assertEquals(placeSplatLayers([patch(PLACE_SPLAT_PREFIX, true)]), [])
})

test('the kept address has no access token, and one with a password is not kept', () => {
  assertEquals(keptSplatUrl('/scans/room.splat.glb?token=secret-token&v=2'), { ok: true, url: '/scans/room.splat.glb?v=2' })
  assertEquals(keptSplatUrl(' https://splats.example.org/a.spz?token=t '), { ok: true, url: 'https://splats.example.org/a.spz' })
  assertEquals(keptSplatUrl('https://splats.example.org/a.ply'), { ok: true, url: 'https://splats.example.org/a.ply' })
  for (const typed of ['', 'https://user:pass@splats.example.org/a.ply', 'blob:https://scan.example.org/1', 'data:application/octet-stream;base64,AA', 'scene.ply', '//splats.example.org/a.ply']) {
    assertEquals(keptSplatUrl(typed).ok, false, typed)
  }
})

test('a kept splat\'s row says where Show would fetch it from', () => {
  assertEquals(splatAddressSource('/scans/room.splat.glb'), 'this server')
  assertEquals(splatAddressSource('https://splats.example.org/garden.spz'), 'splats.example.org')
  assertEquals(splatAddressSource('https://scan.example.org:5173/scans/a.glb'), 'scan.example.org:5173')
})

test('a kept splat\'s label is cut to the patch route\'s 80 characters, so a splat with a long file name can be kept (TAM-11)', () => {
  const long = `${'living room scan, second floor, '.repeat(4)}take 3.splat.glb`
  assert(long.length > PLACE_SPLAT_LABEL_MAX)
  const url = `https://splats.example.org/rooms/${encodeURIComponent(long)}`
  const label = splatLabelOf(url)
  assert(label.length <= PLACE_SPLAT_LABEL_MAX, label)
  assert(long.startsWith(label), label)
  // The tag-crud work's patch route refuses a tag's label past 80 characters once trimmed (TAM-11) and takes a layer's
  // at any length. Cut to 80, the patch is valid either way.
  const body = placeSplatPatch(url, long, true)
  assertEquals(body.label, label)
  assert(body.label.trim().length <= 80 && body.label === body.label.trim())
  // A label kept before the limit can still be taken out: the patch that does it carries the cut label.
  assertEquals(placeSplatPatch(url, long, false).label, label)
  // White space is squeezed, as a tag's label is.
  assertEquals(placeSplatLabel('  room \t scan.glb \n'), 'room scan.glb')
  // A cut does not split a character of two UTF-16 units.
  assertEquals(placeSplatLabel(`${'b'.repeat(79)}\u{1D11E}c`), 'b'.repeat(79))
  assertEquals(placeSplatLabel(`${'b'.repeat(78)}\u{1D11E}c`), `${'b'.repeat(78)}\u{1D11E}`)
  // A short label is kept as it is, and a name of white space only gives the address.
  assertEquals(placeSplatPatch('/scans/room.splat.glb', 'room.splat.glb', true).label, 'room.splat.glb')
  assertEquals(splatLabelOf('/scans/%20%20'), '/scans/%20%20')
})

test('✕ asks before it takes a kept splat out of the Place, and names Hide when the splat is drawn', () => {
  const drawn = takeOutOfPlaceQuestion('garden.spz', true)
  assert(drawn.startsWith('Take garden.spz out of this Place?') && drawn.includes('anyone who opens the Place') && drawn.includes('Hide'), drawn)
  assertEquals(takeOutOfPlaceQuestion('garden.spz', false).includes('Hide'), false)
})

test('a splat\'s name and whether it is a GLB come from its address or file name', () => {
  assertEquals(splatLabelOf('https://splats.example.org/rooms/living%20room.spz?x=1'), 'living room.spz')
  assertEquals(splatLabelOf('/scans/room.splat.glb'), 'room.splat.glb')
  assert(isGlbSource('room.splat.glb'))
  assert(isGlbSource('https://splats.example.org/a.GLB?download=1'))
  assertEquals(isGlbSource('room.ply'), false)
  assertEquals(isGlbSource('https://splats.example.org/a.ply?name=b.glb'), false)
})
