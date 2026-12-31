/**
 * A scan's layers beside it (src/shared/scan-layers.ts): their names, `<base>.layers.json`, the bundle that puts the
 * scan and its layers in one GLB (made once at a time per scan, and refused for a splat this server cannot write back),
 * and what deleting the scan takes with it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/scan_layers.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, assertEquals, assertFalse, assertRejects } from './assert.ts'
import {
  BUNDLE_RETRY_AFTER_S,
  BundleBusyError,
  composeLayerBundle,
  layerBundleOnce,
  type LayerBundle,
} from '../../../server/layers/layer_bundle.ts'
import { UncarriedSplatExtensionError } from '../../../server/layers/khr_gaussian_splatting.ts'
import { checkLayerContract, parseGlb } from '../../../server/layers/layer_contract.ts'
import { CellFusion, lidarLayerRecord, writeLidarLayerGlb } from '../../../server/layers/lidar_layer.ts'
import { changeLayerFile, presentScanLayers, readScanLayers, upsertScanLayer } from '../../../server/layers/scan_layers.ts'
import { buildSplatLayerGlb, splatLayerPlacement } from '../../../server/layers/splat_layer.ts'
import { removeScanFiles } from '../../../server/scan_deletion.ts'
import { isDerivedScanFile, layerFileName, layerOwnerScanFile, layersIndexName, type ScanLayerRecord } from '../../../src/shared/scan-layers.ts'
import { SPLAT, SPZ, pointsScanDocument, scanWithSplatDocument, splatDocument, withNestedSplatExtension, writeGlb } from './layers_fixture.ts'
import { cannotRemoveFromReadOnlyFolder } from './read_only_folders.ts'

/** Root can write anywhere, and Windows knows no read-only folder, so a test that makes its failure that way is ignored there, not passed. */
const CAN_MAKE_A_PERMISSION_FAILURE = await cannotRemoveFromReadOnlyFolder()

const SCAN = '100_room.glb'
const CREATED = '2026-12-05T10:00:00.000Z'

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'scan-layers-test-'))
  try {
    await run(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** A lidar layer of six points in a row, written beside the scan and indexed. */
async function writeLidarLayer(dir: string): Promise<ScanLayerRecord> {
  const fusion = new CellFusion(0.015)
  fusion.beginFrame()
  for (let i = 0; i < 6; i++) fusion.add(0.1 * i, 0.5, -1, [0.2, 0.3, 0.4], 3)
  const record = lidarLayerRecord({ file: layerFileName(SCAN, 'lidar-points'), count: 6, createdAt: CREATED, source: { job: 'depth-reconstruct' } })
  await fs.writeFile(`${dir}/${record.file}`, await writeLidarLayerGlb(fusion.finish(), record))
  await upsertScanLayer(dir, SCAN, record)
  return record
}

/** The fixture splat, placed as an unaligned splat is, written beside the scan and indexed. */
async function writeSplatLayer(dir: string): Promise<ScanLayerRecord> {
  const { bytes, record } = await buildSplatLayerGlb(await writeGlb(splatDocument()), {
    scanFile: SCAN,
    file: layerFileName(SCAN, 'gaussian-splat'),
    placement: splatLayerPlacement({ trainTool: 'brush' }),
    producer: 'splat-transform 2.7.1',
    createdAt: CREATED,
    source: {},
  })
  await fs.writeFile(`${dir}/${record.file}`, bytes)
  await upsertScanLayer(dir, SCAN, record)
  return record
}

test('layer files are named from their scan, and nothing that lists scans reads one as a scan', () => {
  assertEquals(layerFileName(SCAN, 'lidar-points'), '100_room.lidar.glb')
  assertEquals(layerFileName(SCAN, 'gaussian-splat'), '100_room.splat.glb')
  assertEquals(layersIndexName(SCAN), '100_room.layers.json')
  assertEquals(layerOwnerScanFile('100_room.splat.glb'), SCAN)
  assertEquals(layerOwnerScanFile('100_room.splat.lidar.glb'), '100_room.splat.glb', 'the layer of a scan that has a layer-like name')
  assertEquals(layerOwnerScanFile('100_room.opt.glb'), null)
  const beside = (name: string) => name === SCAN
  for (const name of ['100_room.lidar.glb', '100_room.splat.glb', '100_room.opt.glb', '100_room.lod2.glb', '100_room.lingbot.glb']) {
    assert(isDerivedScanFile(name, beside), name)
  }
  for (const name of [SCAN, '100_room-splat.glb', '100_splat.glb', '100_room.splat.ply', '100_room.lidar.glb.part']) {
    assertFalse(isDerivedScanFile(name, () => true), name)
  }
})

test('a layer-like name is a layer only beside its scan: an upload stored as <ts>_room.splat.glb before uploads were renamed is still a scan', () => {
  const nothingBeside = () => false
  // Stored under the name it was sent with, and no `100_old.glb` was ever stored: it is a scan, and its own layers are layers.
  assertFalse(isDerivedScanFile('100_old.splat.glb', nothingBeside))
  assertFalse(isDerivedScanFile('100_old.lidar.glb', nothingBeside))
  const legacy = (name: string) => name === '100_old.splat.glb'
  assert(isDerivedScanFile('100_old.splat.lidar.glb', legacy))
  assert(isDerivedScanFile('100_old.splat.splat.glb', legacy))
  // The optimizer's and LingBot-Map's files never are scans, whatever is beside them.
  for (const name of ['100_old.opt.glb', '100_old.lod1.glb', '100_old.lingbot.glb']) assert(isDerivedScanFile(name, nothingBeside), name)
  // The question is asked only of a layer-like name.
  let asked = 0
  const count = () => {
    asked += 1
    return true
  }
  isDerivedScanFile('100_room.glb', count)
  isDerivedScanFile('100_room.opt.glb', count)
  assertEquals(asked, 0)
})

test('the index: each job replaces its own record, and a reader sees only the records whose file is beside the scan', async () => {
  await withDir(async (dir) => {
    assertEquals(await readScanLayers(dir, SCAN), { scan: SCAN, layers: [] }, 'no index reads as no layers')
    const lidar = await writeLidarLayer(dir)
    await upsertScanLayer(dir, SCAN, { ...lidar, count: 12 })
    const splat = await writeSplatLayer(dir)
    const index = await readScanLayers(dir, SCAN)
    assertEquals(index.layers.map((layer) => [layer.id, layer.count]), [['gaussian-splat', splat.count], ['lidar-points', 12]])
    assertEquals(JSON.parse(await fs.readFile(`${dir}/100_room.layers.json`, 'utf8')).scan, SCAN)

    await fs.rm(`${dir}/${splat.file}`)
    assertEquals((await presentScanLayers(dir, SCAN)).layers.map((layer) => layer.id), ['lidar-points'], 'a record outliving its file is not listed')
    await upsertScanLayer(dir, SCAN, { ...splat, file: '../100_room.lidar.glb' })
    assertEquals((await presentScanLayers(dir, SCAN)).layers.map((layer) => layer.id), ['lidar-points'], 'a record naming a path is never listed')
    assertEquals((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp')), [])
  })
})

test('the index: writers that overlap each keep their record, in the order they came', async () => {
  await withDir(async (dir) => {
    const lidar = await writeLidarLayer(dir)
    const splat = await writeSplatLayer(dir)
    // A depth-reconstruct job and a splat sent from a device landing at once, each a read, a change and a write of the
    // whole index: without the queue, the last write would leave out the other's record.
    await Promise.all([
      upsertScanLayer(dir, SCAN, { ...lidar, count: 7 }),
      upsertScanLayer(dir, SCAN, { ...splat, count: 9 }),
      upsertScanLayer(dir, SCAN, { ...lidar, count: 8 }),
    ])
    assertEquals((await readScanLayers(dir, SCAN)).layers.map((layer) => [layer.id, layer.count]), [['gaussian-splat', 9], ['lidar-points', 8]])
  })
})

test('the index: a write that fails says so to its caller, and the next goes ahead', { skip: !CAN_MAKE_A_PERMISSION_FAILURE && 'this account can write in a read-only folder' }, async () => {
  await withDir(async (dir) => {
    const lidar = await writeLidarLayer(dir)
    await upsertScanLayer(dir, SCAN, { ...await writeSplatLayer(dir), count: 9 })
    await fs.chmod(dir, 0o500)
    try {
      await assertRejects(() => upsertScanLayer(dir, SCAN, { ...lidar, count: 1 }))
    } finally {
      await fs.chmod(dir, 0o700)
    }
    await upsertScanLayer(dir, SCAN, { ...lidar, count: 2 })
    assertEquals((await readScanLayers(dir, SCAN)).layers.map((layer) => layer.count), [9, 2])
  })
})

test('a layer file\'s writers take turns: each starts once the one before it has ended, a failed one lets the next go, another file waits for none', async () => {
  const order: string[] = []
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const first = changeLayerFile('/scans/a.splat.glb', async () => {
    order.push('first reads')
    await held
    order.push('first writes')
    return 1
  })
  // Its failure is its caller's to hear, which listens from the start.
  const second = changeLayerFile('/scans/a.splat.glb', async () => {
    order.push('second')
    throw new Error('second failed')
  }).then(() => 'went through', (err: Error) => err.message)
  const third = changeLayerFile('/scans/a.splat.glb', async () => {
    order.push('third')
    return 3
  })
  assertEquals(await changeLayerFile('/scans/b.splat.glb', async () => { order.push('another file'); return 'b' }), 'b')
  assertEquals(order, ['first reads', 'another file'])
  release()
  assertEquals(await first, 1)
  assertEquals(await second, 'second failed')
  assertEquals(await third, 3)
  assertEquals(order, ['first reads', 'another file', 'first writes', 'second', 'third'])
})

test('the bundle: the scan\'s scene with each layer\'s node at its root, the splat\'s extension used and not required, one buffer', async () => {
  await withDir(async (dir) => {
    await fs.writeFile(`${dir}/${SCAN}`, await writeGlb(pointsScanDocument(32)))
    const lidar = await writeLidarLayer(dir)
    const splat = await writeSplatLayer(dir)

    const bundle = await composeLayerBundle(dir, SCAN)
    assertEquals(bundle.layers.map((layer) => layer.id), ['gaussian-splat', 'lidar-points'])
    assertEquals(bundle.skipped, [])
    assertEquals(checkLayerContract(bundle.bytes), [])
    const { json } = parseGlb(bundle.bytes)
    assertEquals(json.buffers.length, 1)
    assertEquals(json.scenes.length, 1, 'the layers\' own scenes are not carried over')
    assert(json.extensionsUsed.includes(SPLAT))
    assertFalse((json.extensionsRequired ?? []).includes(SPLAT))
    const roots = json.scenes[json.scene ?? 0].nodes.map((i: number) => json.nodes[i].name).sort()
    assertEquals(roots, ['Points', 'gaussian-splat', 'lidar-points'])
    const byName = (name: string) => json.nodes.find((node: { name?: string }) => node.name === name)
    assertEquals(byName('gaussian-splat').extras.layer, splat)
    assertEquals(byName('gaussian-splat').rotation.map((v: number) => Math.round(v * 1e9) / 1e9), [0, 0, 1, 0], 'the layer node keeps its placement')
    assertEquals(byName('lidar-points').extras.layer, lidar)
    assertEquals(byName('Points').extras.sessionId, 'session-a', 'the scan\'s own node keeps its provenance')
  })
})

test('the bundle: a layer file that cannot be read is left out and named, and the scan is still served with the rest', async () => {
  await withDir(async (dir) => {
    await fs.writeFile(`${dir}/${SCAN}`, await writeGlb(pointsScanDocument(8)))
    await writeSplatLayer(dir)
    const lidar = await writeLidarLayer(dir)
    await fs.writeFile(`${dir}/${lidar.file}`, 'not a GLB')
    const bundle = await composeLayerBundle(dir, SCAN)
    assertEquals(bundle.layers.map((layer) => layer.id), ['gaussian-splat'])
    assertEquals(bundle.skipped.map((entry) => entry.id), ['lidar-points'])
    assertEquals(checkLayerContract(bundle.bytes), [])

    // No layers at all: the scan, and no extension it does not use.
    await fs.rm(`${dir}/100_room.layers.json`)
    const bare = parseGlb((await composeLayerBundle(dir, SCAN)).bytes).json
    assertFalse((bare.extensionsUsed ?? []).includes(SPLAT))
    assertEquals(bare.nodes.map((node: { name?: string }) => node.name), ['Points'])
  })
})

test('the bundle: a scan whose splat carries an extension this server cannot write back has none, and says why; a layer that carries one is left out and named', async () => {
  await withDir(async (dir) => {
    await fs.writeFile(`${dir}/${SCAN}`, withNestedSplatExtension(await writeGlb(await scanWithSplatDocument(16))))
    await writeLidarLayer(dir)
    const refused = await assertRejects(() => composeLayerBundle(dir, SCAN), UncarriedSplatExtensionError, 'one by one')
    assertEquals((refused as UncarriedSplatExtensionError).extensions, [SPZ])

    // The scan as the server writes them, and a splat layer that carries one: the bundle is the scan and the lidar.
    await fs.writeFile(`${dir}/${SCAN}`, await writeGlb(pointsScanDocument(8)))
    const splat = await writeSplatLayer(dir)
    await fs.writeFile(`${dir}/${splat.file}`, withNestedSplatExtension(await fs.readFile(`${dir}/${splat.file}`)))
    const bundle = await composeLayerBundle(dir, SCAN)
    assertEquals(bundle.layers.map((layer) => layer.id), ['lidar-points'])
    assertEquals(bundle.skipped.map((entry) => entry.id), ['gaussian-splat'])
    assert(bundle.skipped[0].reason.includes(SPZ), bundle.skipped[0].reason)
    assertEquals(checkLayerContract(bundle.bytes), [])
  })
})

test('layerBundleOnce: one build per scan, shared by every request meanwhile; another scan is refused while one is being made; nothing is kept after', async () => {
  const made: LayerBundle = { bytes: new Uint8Array(8), layers: [], skipped: [] }
  let builds = 0
  let finish!: (bundle: LayerBundle) => void
  const slow = () => {
    builds += 1
    return new Promise<LayerBundle>((resolve) => {
      finish = resolve
    })
  }
  const first = layerBundleOnce('/scans', 'a.glb', slow)
  const second = layerBundleOnce('/scans', 'a.glb', slow)
  assertEquals(builds, 1, 'the second request waits for the first build')
  const busy = await assertRejects(() => layerBundleOnce('/scans', 'b.glb', slow), BundleBusyError, `${BUNDLE_RETRY_AFTER_S} seconds`)
  assertEquals((busy as BundleBusyError).retryAfterSeconds, BUNDLE_RETRY_AFTER_S)
  assertEquals(builds, 1, 'a refused request builds nothing')
  finish(made)
  assert((await first) === made && (await second) === made, 'both requests get the one bundle')

  // Settled, so the next request makes it afresh, and another scan's goes through.
  assertEquals(await layerBundleOnce('/scans', 'a.glb', async () => {
    builds += 1
    return made
  }), made)
  assertEquals(builds, 2)
  assertEquals(await layerBundleOnce('/scans', 'b.glb', async () => made), made)

  // A build that fails fails every request that shared it, and frees its place.
  const failing = layerBundleOnce('/scans', 'c.glb', () => Promise.reject(new Error('unreadable scan')))
  const sharing = layerBundleOnce('/scans', 'c.glb', slow)
  await assertRejects(() => failing, Error, 'unreadable scan')
  await assertRejects(() => sharing, Error, 'unreadable scan')
  assertEquals(await layerBundleOnce('/scans', 'd.glb', async () => made), made)
})

test('deleting a scan takes its layers, their index and the depth-reconstruct record, and leaves another scan\'s', async () => {
  await withDir(async (dir) => {
    const mine = ['100_room.glb', '100_room.lidar.glb', '100_room.splat.glb', '100_room.layers.json', '100_room.depth-reconstruct.manifest.json']
    const theirs = ['100_room-two.glb', '100_room-two.lidar.glb', '100_room-two.layers.json']
    for (const name of [...mine, ...theirs]) await fs.writeFile(`${dir}/${name}`, 'x')
    const removed = await removeScanFiles({ scansDir: dir, filename: SCAN, splatSuffixes: [] })
    assertEquals(removed, { glb: true, metadata: false, derived: 4, failed: 0 })
    assertEquals((await fs.readdir(dir)).sort(), theirs.sort())
  })
})

test('a splat posed by the phone takes no fit from an earlier solver run, as the editor draws it', () => {
  const align = { status: 'ok' as const, projectTransform: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], sessionToProject: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }
  const solver = splatLayerPlacement({ trainTool: 'brush', train: { tool: 'brush', poseFrame: 'solver' }, align })
  const phone = splatLayerPlacement({ trainTool: 'brush', train: { tool: 'brush', poseFrame: 'capture' }, align })
  assertEquals(solver.state, 'aligned')
  assertEquals(phone.state, 'capture')
  assertEquals(phone.matrix, splatLayerPlacement({}).matrix)
})
