/**
 * The splat layer: where splat-finish's `<base>.splat.glb` puts the splat, what it changes in splat-transform's GLB
 * (rotations made unit, COLOR_0 made linear) and what it leaves alone, its record in `<base>.layers.json`, how a later
 * alignment moves it (same id and createdAt, a new updatedAt), the contract check, and glTF-Validator's known false
 * positive.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/splat_layer.test.ts
 */
import { test } from 'node:test'
import { assert, assertAlmostEquals, assertEquals, assertFalse } from './assert.ts'
import { NodeIO } from '@gltf-transform/core'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SH_C0,
  buildSplatLayerGlb,
  decomposeSimilarity,
  placeSplatLayer,
  splatLayerPlacement,
  srgbToLinear,
} from '../../../server/layers/splat_layer.ts'
import { SCAN_GLTF_EXTENSIONS } from '../../../server/layers/khr_gaussian_splatting.ts'
import { checkLayerContract, isKnownValidatorFalsePositive, parseGlb, readAccessor, withoutKnownValidatorFalsePositives } from '../../../server/layers/layer_contract.ts'
import { changeLayerFile, readScanLayers, upsertScanLayer } from '../../../server/layers/scan_layers.ts'
import { buildDeviceSplatLayer, readDeviceSplatPly } from '../../../server/layers/device_splat.ts'
import { CellFusion, lidarLayerRecord, writeLidarLayerGlb } from '../../../server/layers/lidar_layer.ts'
import { runSplatFinish } from '../../../server/splat/splat_finish.ts'
import { SPLAT, arkitGaussians, splatDocument, splatFixture, splatKitPly, writeGlb } from './layers_fixture.ts'

/** Row-major 4×4 times a point. */
function apply(m: number[], p: number[]): number[] {
  return [0, 1, 2].map((r) => m[r * 4] * p[0] + m[r * 4 + 1] * p[1] + m[r * 4 + 2] * p[2] + m[r * 4 + 3])
}

/** A row-major similarity: scale s, a turn of `angle` about Y, then a move. */
function similarity(s: number, angle: number, t: number[]): number[] {
  const c = Math.cos(angle), n = Math.sin(angle)
  return [s * c, 0, s * n, t[0], 0, s, 0, t[1], -s * n, 0, s * c, t[2], 0, 0, 0, 1]
}

function transpose(m: number[]): number[] {
  return Array.from({ length: 16 }, (_, i) => m[(i % 4) * 4 + Math.floor(i / 4)])
}

/** A node's TRS applied to a point, as a renderer does it. */
function applyTrs(trs: { translation: number[]; rotation: number[]; scale: number[] }, p: number[]): number[] {
  const [x, y, z, w] = trs.rotation
  const v = p.map((value, i) => value * trs.scale[i])
  // q v q*
  const ix = w * v[0] + y * v[2] - z * v[1]
  const iy = w * v[1] + z * v[0] - x * v[2]
  const iz = w * v[2] + x * v[1] - y * v[0]
  const iw = -x * v[0] - y * v[1] - z * v[2]
  return [
    ix * w + iw * -x + iy * -z - iz * -y + trs.translation[0],
    iy * w + iw * -y + iz * -x - ix * -z + trs.translation[1],
    iz * w + iw * -z + ix * -y - iy * -x + trs.translation[2],
  ]
}

test('placement: a SplatKit splat is in the capture frame already; an unaligned one shows the PLY\'s own coordinates', () => {
  assertEquals(splatLayerPlacement({ trainTool: 'splatkit', align: { status: 'ok', projectTransform: similarity(3, 1, [1, 1, 1]) } }).state, 'capture')
  assertEquals(splatLayerPlacement({ trainTool: 'splatkit' }).matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const unaligned = splatLayerPlacement({ trainTool: 'brush' })
  assertEquals(unaligned.state, 'unaligned')
  // splat-transform's GLB is the PLY turned half a turn about Z; the node turns it back.
  assertEquals(apply(unaligned.matrix, [1, 2, 3]), [-1, -2, 3])
})

test('placement: an aligned splat reaches the scan frame through the calibration the fit used, as a TRS with a positive scale', () => {
  const projectTransform = similarity(2.5, 0.4, [3, -1, 0.5]) // trainer frame → Place, row-major
  const sceneToPlace = similarity(1, -1.1, [10, 0.2, -4]) // scan frame → Place, row-major
  const placement = splatLayerPlacement({
    trainTool: 'brush',
    align: { status: 'ok', projectTransform, residualM: 0.02, sessionToProject: transpose(sceneToPlace) },
  })
  assertEquals(placement.state, 'aligned')
  assertEquals(placement.residualM, 0.02)
  const trs = decomposeSimilarity(placement.matrix)
  assert(trs, 'decomposes')
  assertAlmostEquals(trs.scale[0], 2.5, 1e-9)
  for (const glbPoint of [[0, 0, 0], [1, 2, 3], [-0.5, 0.25, 4]]) {
    const ply = [-glbPoint[0], -glbPoint[1], glbPoint[2]]
    const inPlace = apply(projectTransform, ply)
    const viaScan = apply(sceneToPlace, applyTrs(trs, glbPoint))
    for (let c = 0; c < 3; c++) assertAlmostEquals(viaScan[c], inPlace[c], 1e-9, `the layer node lands ${glbPoint} where the fit puts it`)
  }
  // An older manifest has no sessionToProject: the scan's calibration stands in.
  const older = splatLayerPlacement({ trainTool: 'brush', align: { status: 'ok', projectTransform }, calibration: { sessionToProject: transpose(sceneToPlace) } })
  assertEquals(older.matrix.map((v) => Math.round(v * 1e9)), placement.matrix.map((v) => Math.round(v * 1e9)))
  // No calibration anywhere: the fit is to the Place, and there is no way back to the scan frame.
  assertEquals(splatLayerPlacement({ trainTool: 'brush', align: { status: 'ok', projectTransform } }).state, 'unaligned')
})

test('placement: a mirror or an uneven scale is not a node TRS, and is refused', () => {
  const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  assertEquals(decomposeSimilarity(mirror), null)
  assertEquals(decomposeSimilarity([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), null)
  const placement = splatLayerPlacement({ trainTool: 'brush', align: { status: 'ok', projectTransform: mirror, sessionToProject: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } })
  assertEquals(placement.state, 'unaligned')
  assert(placement.note?.includes('rotation'), placement.note)
})

test('buildSplatLayerGlb: unit rotations, a linear COLOR_0 from the SH DC with opacity in alpha, everything else as splat-transform wrote it', async () => {
  const fixture = splatFixture()
  const placement = splatLayerPlacement({ trainTool: 'brush' })
  const { bytes, record } = await buildSplatLayerGlb(await writeGlb(splatDocument(fixture)), {
    scanFile: 'scan-1.glb',
    file: 'scan-1.splat.glb',
    placement,
    producer: 'splat-transform 2.7.1',
    createdAt: '2026-12-05T12:00:00.000Z',
    source: { ply: 'scan-1.splat.ply', trainer: 'brush' },
  })
  assertEquals(checkLayerContract(bytes), [])
  assertEquals(record.count, fixture.count)
  assertEquals(record.source, { job: 'splat-finish', ply: 'scan-1.splat.ply', trainer: 'brush', placement: 'unaligned' })

  const glb = parseGlb(bytes)
  const prim = glb.json.meshes[0].primitives[0]
  const node = glb.json.nodes.find((n: { name?: string }) => n.name === 'gaussian-splat')
  assertEquals(node.extras.layer, record)
  assertEquals(node.rotation.map((v: number) => Math.round(v * 1e9) / 1e9), [0, 0, 1, 0], 'half a turn about Z')
  const colours = readAccessor(glb, prim.attributes.COLOR_0)
  const rotations = readAccessor(glb, prim.attributes[`${SPLAT}:ROTATION`])
  for (let i = 0; i < fixture.count; i++) {
    for (let c = 0; c < 3; c++) {
      const display = Math.min(1, Math.max(0, fixture.sh0[i * 3 + c] * SH_C0 + 0.5))
      assertAlmostEquals(colours[i][c], srgbToLinear(display), 1e-6, `COLOR_0[${i}][${c}] is linear`)
    }
    assertAlmostEquals(colours[i][3], fixture.opacities[i], 1e-6, 'alpha is opacity')
    assertAlmostEquals(Math.hypot(...rotations[i]), 1, 1e-6)
    for (let c = 0; c < 4; c++) assertAlmostEquals(rotations[i][c], fixture.rotations[i * 4 + c] / 2, 1e-6, 'the same rotation, made unit')
  }
  assertEquals(readAccessor(glb, prim.attributes.POSITION).flat(), [...fixture.positions])
  assertEquals(readAccessor(glb, prim.attributes[`${SPLAT}:SCALE`]).flat(), [...fixture.scales])
  assertEquals(readAccessor(glb, prim.attributes[`${SPLAT}:SH_DEGREE_1_COEF_1`]).flat(), [...fixture.sh1[1]])
  assertEquals(glb.json.accessors[prim.attributes[`${SPLAT}:OPACITY`]].componentType, 5126)
})

test('buildSplatLayerGlb: an input with no KHR_gaussian_splatting primitive is refused', async () => {
  let message = ''
  try {
    await buildSplatLayerGlb(await writeGlb(splatDocument(splatFixture(), { withExtension: false })), {
      scanFile: 'a.glb', file: 'a.splat.glb', placement: splatLayerPlacement({}), producer: 'x', createdAt: new Date().toISOString(), source: {},
    })
  } catch (err) {
    message = (err as Error).message
  }
  assert(message.includes('found 0'), message)
})

/** A splat-transform stand-in: writes each output its arguments name, the GLB from the fixture. */
function fakeSplatTransform(glb: Uint8Array, failGlb = false) {
  return async (_bin: string, args: string[]) => {
    const out = args[args.length - 1]
    if (out.endsWith('.glb')) {
      if (failGlb) return { code: 1, stderr: 'glb writer failed' }
      await fs.writeFile(out, glb)
    } else {
      await fs.writeFile(out, new Uint8Array([1, 2, 3]))
    }
    return { code: 0, stderr: '' }
  }
}

async function splatFinishDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'splat-layer-test-'))
  await fs.writeFile(`${dir}/scan-1.splat.ply`, 'ply\nformat binary_little_endian 1.0\nelement vertex 5\nend_header\n')
  await fs.writeFile(`${dir}/cli.mjs`, '')
  // The scan the layer is made for.
  await fs.writeFile(`${dir}/scan-1.glb`, 'a model')
  return dir
}

test('splat-finish: the third leg writes <base>.splat.glb beside the scan and indexes it in <base>.layers.json', async () => {
  const dir = await splatFinishDir()
  try {
    const result = await runSplatFinish({
      splatPlyPath: `${dir}/scan-1.splat.ply`,
      outputSogPath: `${dir}/scan-1.sog`,
      outputCompressedPlyPath: `${dir}/scan-1.compressed.ply`,
      cliPath: `${dir}/cli.mjs`,
      _spawn: fakeSplatTransform(await writeGlb(splatDocument())),
      splatLayer: { scanFile: 'scan-1.glb', scansDir: dir, placement: splatLayerPlacement({ trainTool: 'splatkit' }), source: { trainer: 'splatkit' } },
    })
    assertEquals(result.status, 'ok')
    assertEquals(result.manifest.splatGlbPath, 'scan-1.splat.glb')
    assertEquals(result.manifest.splatGlbPlacement, 'capture')
    const bytes = await fs.readFile(`${dir}/scan-1.splat.glb`)
    assertEquals(result.sizes?.splatGlbBytes, bytes.byteLength)
    assertEquals(checkLayerContract(bytes), [])
    const index = await readScanLayers(dir, 'scan-1.glb')
    assertEquals(index.scan, 'scan-1.glb')
    assertEquals(index.layers.map((layer) => [layer.id, layer.type, layer.file, layer.count]), [['gaussian-splat', 'gaussian-splat', 'scan-1.splat.glb', 5]])
    assertEquals(index.layers[0].source['trainer'], 'splatkit')
    // Nothing half-written is left beside the scans.
    assertEquals((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp')), [])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

/** A splat-finish run on `dir`'s scan-1 whose GLB leg fails, or, with a GLB, writes one. */
function finishScan1(dir: string, glb?: Uint8Array) {
  return runSplatFinish({
    splatPlyPath: `${dir}/scan-1.splat.ply`,
    outputSogPath: `${dir}/scan-1.sog`,
    outputCompressedPlyPath: `${dir}/scan-1.compressed.ply`,
    cliPath: `${dir}/cli.mjs`,
    _spawn: glb ? fakeSplatTransform(glb) : fakeSplatTransform(new Uint8Array(0), true),
    splatLayer: { scanFile: 'scan-1.glb', scansDir: dir, placement: splatLayerPlacement({}) },
  })
}

const exists = (path: string) => fs.stat(path).then(() => true, () => false)

test('splat-finish: a GLB leg that fails leaves the .sog and .compressed.ply delivered, says why, and leaves no stale layer', async () => {
  const dir = await splatFinishDir()
  try {
    // An older run's layer, with its record.
    const older = await buildSplatLayerGlb(await writeGlb(splatDocument()), {
      scanFile: 'scan-1.glb', file: 'scan-1.splat.glb', placement: splatLayerPlacement({}), producer: 'splat-transform', createdAt: '2026-12-05T12:00:00.000Z', source: {},
    })
    await fs.writeFile(`${dir}/scan-1.splat.glb`, older.bytes)
    await upsertScanLayer(dir, 'scan-1.glb', older.record)
    const result = await finishScan1(dir)
    assertEquals(result.status, 'ok')
    assertEquals(result.manifest.sogPath, 'scan-1.sog')
    assert(result.manifest.splatGlbError?.includes('exited 1'), result.manifest.splatGlbError)
    assertEquals(result.manifest.splatGlbPath, undefined)
    assertFalse(await exists(`${dir}/scan-1.splat.glb`), 'the older layer showed the splat this run replaced')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('splat-finish: a GLB leg that fails leaves a splat sent from a device, and a file no record names, where they are', async () => {
  const dir = await splatFinishDir()
  try {
    async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
      yield bytes
    }
    const sent = await buildDeviceSplatLayer(await readDeviceSplatPly(once(splatKitPly(arkitGaussians(3)))), {
      scanFile: 'scan-1.glb', trained: 'own-session', createdAt: '2026-12-06T10:00:00.000Z',
    })
    await fs.writeFile(`${dir}/scan-1.splat.glb`, sent.bytes)
    await upsertScanLayer(dir, 'scan-1.glb', sent.record)
    const result = await finishScan1(dir)
    assert(result.manifest.splatGlbError?.includes('exited 1'), result.manifest.splatGlbError)
    // This run replaced nothing of it, and says nothing about it.
    assertEquals(new Uint8Array(await fs.readFile(`${dir}/scan-1.splat.glb`)), sent.bytes)
    assertEquals((await readScanLayers(dir, 'scan-1.glb')).layers, [sent.record])

    // A file the index has no record of is no layer anyone lists, nor one this run knows it made.
    await fs.rm(`${dir}/scan-1.layers.json`)
    await fs.writeFile(`${dir}/scan-1.splat.glb`, 'a file with no record')
    await finishScan1(dir)
    assertEquals(await fs.readFile(`${dir}/scan-1.splat.glb`, 'utf8'), 'a file with no record')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('splat-finish: a layer whose record cannot be written is taken away again, and says why', async () => {
  const dir = await splatFinishDir()
  try {
    // The index's name taken by a folder: the layer file is written, its record cannot be.
    await fs.mkdir(`${dir}/scan-1.layers.json`)
    const result = await finishScan1(dir, await writeGlb(splatDocument()))
    assertEquals(result.status, 'ok')
    assert(result.manifest.splatGlbError?.startsWith('the splat layer was not written'), result.manifest.splatGlbError)
    assertEquals(result.manifest.splatGlbPath, undefined)
    assertFalse(await exists(`${dir}/scan-1.splat.glb`), 'a layer no record lists was left')
    assertEquals((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp')), [])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('splat-finish: its layer is written in the layer file\'s turn, after a writer that holds it, and the index describes the file there', async () => {
  const dir = await splatFinishDir()
  try {
    async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
      yield bytes
    }
    // Another writer of the layer (the device route, a splat-align move) holds the file's turn and writes at its end.
    const sent = await buildDeviceSplatLayer(await readDeviceSplatPly(once(splatKitPly(arkitGaussians(3)))), {
      scanFile: 'scan-1.glb', trained: 'own-session', createdAt: '2026-12-06T10:00:00.000Z',
    })
    let release!: () => void
    const held = changeLayerFile(`${dir}/scan-1.splat.glb`, async () => {
      await new Promise<void>((resolve) => { release = resolve })
      await fs.writeFile(`${dir}/scan-1.splat.glb`, sent.bytes)
      await upsertScanLayer(dir, 'scan-1.glb', sent.record)
    })
    const finishing = finishScan1(dir, await writeGlb(splatDocument()))
    // The run's GLB leg is quick here: within the wait it has made its layer, and waits for the turn to write it.
    const first = await Promise.race([finishing.then(() => 'finished'), new Promise((resolve) => setTimeout(resolve, 300, 'waiting'))])
    assertEquals(first, 'waiting', 'splat-finish wrote its layer while another writer held the file')
    assertFalse(await exists(`${dir}/scan-1.splat.glb`))
    release()
    await held
    const result = await finishing
    // It wrote after the other writer: its file and its record, together.
    assertEquals(result.manifest.splatGlbPath, 'scan-1.splat.glb')
    const bytes = await fs.readFile(`${dir}/scan-1.splat.glb`)
    assertEquals(result.sizes?.splatGlbBytes, bytes.byteLength)
    assert(bytes.byteLength !== sent.bytes.byteLength, 'the device\'s file is still there')
    assertEquals((await readScanLayers(dir, 'scan-1.glb')).layers.map((layer) => [layer.source['job'], layer.count]), [['splat-finish', 5]])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('placeSplatLayer: an alignment that lands after splat-finish moves the layer\'s node and nothing else', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'splat-place-test-'))
  try {
    const fixture = splatFixture()
    const { bytes, record } = await buildSplatLayerGlb(await writeGlb(splatDocument(fixture)), {
      scanFile: 'scan-1.glb', file: 'scan-1.splat.glb', placement: splatLayerPlacement({}), producer: 'splat-transform', createdAt: '2026-12-05T12:00:00.000Z', source: {},
    })
    await fs.writeFile(`${dir}/scan-1.splat.glb`, bytes)
    const aligned = splatLayerPlacement({
      trainTool: 'brush',
      align: { status: 'ok', projectTransform: similarity(2, 0.3, [1, 0, 0]), residualM: 0.01, sessionToProject: transpose(similarity(1, 0, [0, 0, 0])) },
    })
    const moved = await placeSplatLayer(dir, 'scan-1.glb', aligned, '2026-12-05T13:00:00.000Z')
    assert(moved, 'moved')
    assertEquals(moved.source['placement'], 'aligned')
    assertEquals(moved.source['alignResidualM'], 0.01)
    // The same layer, moved: its id and createdAt stay, and updatedAt is what an editor that has it drawn sees change.
    assertEquals([moved.id, moved.createdAt, moved.updatedAt], [record.id, record.createdAt, '2026-12-05T13:00:00.000Z'])
    assertEquals(record.updatedAt, undefined, 'a layer never moved has none')
    const after = await fs.readFile(`${dir}/scan-1.splat.glb`)
    assertEquals(checkLayerContract(after), [])
    const glb = parseGlb(after)
    const node = glb.json.nodes.find((n: { name?: string }) => n.name === 'gaussian-splat')
    assertAlmostEquals(node.scale[0], 2, 1e-9)
    assertEquals(node.extras.layer, moved, 'the file says what the index says')
    assertEquals(readAccessor(glb, glb.json.meshes[0].primitives[0].attributes.POSITION).flat(), [...fixture.positions])
    assertEquals((await readScanLayers(dir, 'scan-1.glb')).layers, [moved])

    // The same fit landing again moves nothing: the file and its record stay as they are, updatedAt too.
    const again = await placeSplatLayer(dir, 'scan-1.glb', aligned, '2026-12-05T14:00:00.000Z')
    assertEquals(again, moved)
    assertEquals(new Uint8Array(await fs.readFile(`${dir}/scan-1.splat.glb`)), new Uint8Array(after))
    // A new fit moves it again, under the same id and createdAt.
    const refit = splatLayerPlacement({
      trainTool: 'brush',
      align: { status: 'ok', projectTransform: similarity(2, 0.5, [1, 0, 0]), residualM: 0.02, sessionToProject: transpose(similarity(1, 0, [0, 0, 0])) },
    })
    const movedAgain = await placeSplatLayer(dir, 'scan-1.glb', refit, '2026-12-05T15:00:00.000Z')
    assertEquals([movedAgain?.id, movedAgain?.createdAt, movedAgain?.updatedAt], [record.id, record.createdAt, '2026-12-05T15:00:00.000Z'])
    assertEquals((await readScanLayers(dir, 'scan-1.glb')).layers, [movedAgain])

    // A scan with no splat layer has nothing to move.
    assertEquals(await placeSplatLayer(dir, 'scan-2.glb', aligned), null)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('placeSplatLayer: a splat sent from a device stays where it is: the fit was made for another splat', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'splat-place-device-test-'))
  try {
    async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
      yield bytes
    }
    const splat = await readDeviceSplatPly(once(splatKitPly(arkitGaussians(3))))
    const { bytes, record } = await buildDeviceSplatLayer(splat, { scanFile: 'scan-1.glb', trained: 'scan-session', createdAt: '2026-12-06T10:00:00.000Z' })
    await fs.writeFile(`${dir}/scan-1.splat.glb`, bytes)
    await upsertScanLayer(dir, 'scan-1.glb', record)
    const aligned = splatLayerPlacement({
      trainTool: 'brush',
      align: { status: 'ok', projectTransform: similarity(2, 0.3, [1, 0, 0]), residualM: 0.01, sessionToProject: transpose(similarity(1, 0, [0, 0, 0])) },
    })
    assertEquals(await placeSplatLayer(dir, 'scan-1.glb', aligned, '2026-12-06T11:00:00.000Z'), record)
    assertEquals(new Uint8Array(await fs.readFile(`${dir}/scan-1.splat.glb`)), bytes)
    assertEquals((await readScanLayers(dir, 'scan-1.glb')).layers, [record])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('contract: the check catches a required extension, a missing record field and a non-unit rotation', async () => {
  const { bytes } = await buildSplatLayerGlb(await writeGlb(splatDocument()), {
    scanFile: 'a.glb', file: 'a.splat.glb', placement: splatLayerPlacement({}), producer: 'x', createdAt: '2026-12-05T12:00:00.000Z', source: {},
  })
  const io = new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS)
  const doc = await io.readBinary(bytes)
  doc.getRoot().listExtensionsUsed().find((ext) => ext.extensionName === SPLAT)!.setRequired(true)
  const node = doc.getRoot().listNodes()[0]
  const { producer: _producer, ...layer } = node.getExtras()['layer'] as Record<string, unknown>
  node.setExtras({ layer })
  const rotation = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute(`${SPLAT}:ROTATION`)!
  const array = rotation.getArray() as Float32Array<ArrayBuffer>
  array[3] = 3
  rotation.setArray(array)
  const problems = checkLayerContract(await io.writeBinary(doc))
  assert(problems.some((p) => p.includes('extensionsRequired')), problems.join('\n'))
  assert(problems.some((p) => p.includes('has no producer')), problems.join('\n'))
  assert(problems.some((p) => p.includes('ROTATION[0] is not a unit quaternion')), problems.join('\n'))
})

test('contract: the check reads the values the spec bounds: a negative scale, an opacity or a COLOR_0 outside 0..1, SH degree 1 not float32, an updatedAt before createdAt', async () => {
  const { bytes } = await buildSplatLayerGlb(await writeGlb(splatDocument()), {
    scanFile: 'a.glb', file: 'a.splat.glb', placement: splatLayerPlacement({}), producer: 'x', createdAt: '2026-12-05T12:00:00.000Z', source: {},
  })
  assertEquals(checkLayerContract(bytes), [], 'the layer as written passes')
  const io = new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS)
  const doc = await io.readBinary(bytes)
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0]
  const edit = (semantic: string, change: (array: Float32Array) => void) => {
    const accessor = prim.getAttribute(semantic)!
    const array = accessor.getArray() as Float32Array<ArrayBuffer>
    change(array)
    accessor.setArray(array)
  }
  // A writer that kept the trainer's log-scales, one whose opacity skipped the sigmoid, and a colour past white.
  edit(`${SPLAT}:SCALE`, (array) => { array[4] = -4.6 })
  edit(`${SPLAT}:OPACITY`, (array) => { array[2] = 1.5; array[3] = -0.2 })
  edit('COLOR_0', (array) => { array[4] = 2 })
  // SH degree 1, coefficient 0, as normalized bytes: the table allows float32 only.
  const sh = prim.getAttribute(`${SPLAT}:SH_DEGREE_1_COEF_0`)!
  sh.setArray(new Uint8Array(sh.getCount() * 3).fill(128)).setNormalized(true)
  const node = doc.getRoot().listNodes()[0]
  node.setExtras({ layer: { ...(node.getExtras()['layer'] as Record<string, unknown>), updatedAt: '2026-12-05T11:00:00.000Z' } })
  const problems = checkLayerContract(await io.writeBinary(doc))
  const has = (text: string) => assert(problems.some((problem) => problem.includes(text)), `${text}:\n${problems.join('\n')}`)
  has(`${SPLAT}:SCALE[1] is negative`)
  has(`${SPLAT}:OPACITY[2] is outside 0..1`)
  has('COLOR_0[1] is outside 0..1')
  has(`${SPLAT}:SH_DEGREE_1_COEF_0 has componentType 5121`)
  has('updatedAt is before its createdAt')

  node.setExtras({ layer: { ...(node.getExtras()['layer'] as Record<string, unknown>), updatedAt: 'after the fit' } })
  assert(checkLayerContract(await io.writeBinary(doc)).some((problem) => problem.includes('updatedAt is not a date')))
})

test('contract: a lidar layer\'s COLOR_0 is held to 0..1 as well', async () => {
  const fusion = new CellFusion(0.015)
  fusion.beginFrame()
  for (let i = 0; i < 4; i++) fusion.add(0.1 * i, 0.5, -1, [0.2, 0.3, 0.4], 3)
  const record = lidarLayerRecord({ file: 'a.lidar.glb', count: 4, createdAt: '2026-12-05T12:00:00.000Z', source: { job: 'depth-reconstruct' } })
  const bytes = await writeLidarLayerGlb(fusion.finish(), record)
  assertEquals(checkLayerContract(bytes), [])
  const io = new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS)
  const doc = await io.readBinary(bytes)
  const colour = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('COLOR_0')!
  const array = colour.getArray() as Float32Array<ArrayBuffer>
  array[7] = 1.25
  colour.setArray(array)
  assertEquals(checkLayerContract(await io.writeBinary(doc)), ['COLOR_0[2] is outside 0..1'])
})

test("validator allow-list: only the invalid-attribute error on a KHR_gaussian_splatting attribute is a known false positive", () => {
  const report = {
    issues: {
      messages: [
        { code: 'MESH_PRIMITIVE_INVALID_ATTRIBUTE', severity: 0, pointer: `/meshes/0/primitives/0/attributes/${SPLAT}:ROTATION` },
        { code: 'MESH_PRIMITIVE_INVALID_ATTRIBUTE', severity: 0, pointer: `/meshes/0/primitives/0/attributes/${SPLAT}:SH_DEGREE_0_COEF_0` },
        { code: 'MESH_PRIMITIVE_INVALID_ATTRIBUTE', severity: 0, pointer: '/meshes/0/primitives/0/attributes/ROTATION' },
        { code: 'ACCESSOR_MIN_MISMATCH', severity: 0, pointer: '/accessors/0/min/0' },
        { code: 'UNUSED_OBJECT', severity: 2, pointer: '/accessors/9' },
      ],
    },
  }
  assertEquals(isKnownValidatorFalsePositive(report.issues.messages[0]), true)
  assertEquals(withoutKnownValidatorFalsePositives(report).map((m) => m.pointer), ['/meshes/0/primitives/0/attributes/ROTATION', '/accessors/0/min/0'])
})

test('splat-finish: a scan with no GLB (one registered from its session) gets its small files and no splat layer', async () => {
  const dir = await splatFinishDir()
  try {
    await fs.rm(`${dir}/scan-1.glb`)
    const result = await finishScan1(dir, await writeGlb(splatDocument()))
    assertEquals(result.status, 'ok')
    assertEquals(result.manifest.sogPath, 'scan-1.sog')
    assertEquals(result.manifest.splatGlbPath, undefined)
    assertEquals(result.manifest.splatGlbError, undefined, 'leaving the layer out is not a failure')
    assertFalse(await exists(`${dir}/scan-1.splat.glb`))
    assertFalse(await exists(`${dir}/scan-1.layers.json`))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
