/**
 * The lidar layer (server/layers/lidar_layer.ts): a session's depth maps fused into `<base>.lidar.glb`. The sessions
 * are tiny and synthetic, a few keyframes looking at a flat wall through 4×3 depth grids, so every point, colour,
 * confidence and keyframe index below can be worked out by hand.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/lidar_layer.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, assertAlmostEquals, assertEquals, assertFalse, assertThrows } from './assert.ts'
import { decodeGray16Png, lidarLayerRecord, runLidarLayer, writeLidarLayerGlb, type DecodedImage } from '../../../server/layers/lidar_layer.ts'
import { srgbToLinear } from '../../../server/layers/splat_layer.ts'
import { checkLayerContract, parseGlb, readAccessor } from '../../../server/layers/layer_contract.ts'
import { readScanLayers } from '../../../server/layers/scan_layers.ts'
import { gray16Png, phoneDepth, writeSession } from './layers_fixture.ts'

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 }
const WALL_MM = 2000
const GREY = srgbToLinear(0.5)

async function withDirs(run: (dirs: { sessionDir: string; scansDir: string }) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(join(tmpdir(), 'lidar-layer-test-'))
  try {
    await fs.mkdir(`${root}/scans`)
    // The scans the layers below are made for.
    for (const scan of ['scan-1.glb', 'scan-2.glb']) await fs.writeFile(`${root}/scans/${scan}`, 'a model')
    await run({ sessionDir: `${root}/session`, scansDir: `${root}/scans` })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

const exists = (path: string) => fs.stat(path).then(() => true, () => false)

/**
 * A phone keyframe as the server records it: `kf-NNNNN.jpg`, its line, and a 4×3 depth grid registered to its 8×6
 * picture (fx = fy = 8 in picture pixels, so 4 in grid pixels). Its "JPEG" is one byte, its index, for `decodeImage`.
 */
function phoneFrame(index: number, opts: {
  position?: [number, number, number] | null
  epoch?: number
  samplesMm?: number[]
  depth?: Record<string, unknown>
  jpg?: boolean
  depthFile?: boolean
} = {}) {
  const name = `kf-${String(index).padStart(5, '0')}`
  const depthBytes = phoneDepth(opts.samplesMm ?? new Array(12).fill(WALL_MM))
  const position = opts.position === undefined ? [0, 0, 0] : opts.position
  const files: Record<string, Uint8Array> = {}
  if (opts.depthFile !== false) files[`${name}.depth`] = depthBytes
  if (opts.jpg !== false) files[`${name}.jpg`] = new Uint8Array([index])
  return {
    line: {
      index,
      file: `${name}.jpg`,
      epoch: opts.epoch ?? 0,
      pose: position ? { position: { x: position[0], y: position[1], z: position[2] }, rotation: IDENTITY } : null,
      intrinsics: { fx: 8, fy: 8, cx: 4, cy: 3, width: 8, height: 6 },
      depth: {
        schema: 1, width: 4, height: 3, unit: 'millimetre', type: 'uint16le', encoding: 'deflate', invalid: 0,
        intrinsics: { fx: 8, fy: 8, cx: 4, cy: 3, width: 8, height: 6 },
        registration: 'color-frame', source: 'arkit', file: `${name}.depth`, bytes: depthBytes.byteLength,
        ...opts.depth,
      },
    },
    files,
  }
}

/** Red grows across the picture, blue down it; green is keyframe 1's own, so a cell both saw shows the mean. */
async function decodeImage(bytes: Uint8Array): Promise<DecodedImage> {
  const width = 8, height = 6
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([30 * x, bytes[0] === 1 ? 120 : 0, 10 * y, 255], (y * width + x) * 4)
  }
  return { width, height, data }
}

/** Sample (i, j) of the 4×3 grid, from a camera at `origin` looking down -Z at the wall 2 m away. */
function wallPoint(i: number, j: number, origin: [number, number, number] = [0, 0, 0]): [number, number, number] {
  return [(i - 1.5) / 2 + origin[0], -(j - 1) / 2 + origin[1], -2 + origin[2]]
}

function pointIndex(positions: number[][], p: number[]): number {
  return positions.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-5)
}

test('decodeGray16Png: reads every sample of a 16-bit greyscale PNG through all five row filters, and refuses other PNGs', () => {
  const width = 3, height = 7
  const samples = Array.from({ length: width * height }, (_, i) => (i * 7919 + (i % 3) * 40000) % 65536)
  samples[0] = 65535
  const png = decodeGray16Png(gray16Png(width, height, samples))
  assertEquals([png.width, png.height], [width, height])
  assertEquals([...png.data], samples)
  const eightBit = gray16Png(width, height, samples)
  eightBit[24] = 8 // IHDR bit depth
  assertThrows(() => decodeGray16Png(eightBit), Error, '16-bit greyscale')
  assertThrows(() => decodeGray16Png(new Uint8Array([1, 2, 3])), Error, 'not a PNG')
})

test('runLidarLayer: phone depth from two views fuses into one point per cell, coloured in linear light, with its support and first keyframe', async () => {
  await withDirs(async ({ sessionDir, scansDir }) => {
    const firstView = new Array(12).fill(WALL_MM)
    firstView[0] = 0 // no depth at (0, 0)
    firstView[11] = 7000 // (3, 2) is past the 6 m range
    await writeSession(sessionDir, [
      phoneFrame(0, { samplesMm: firstView }),
      phoneFrame(1),
      phoneFrame(2, { depth: { registration: 'unverified', source: 'arcore' } }),
      phoneFrame(3, { position: null }),
      phoneFrame(4, { epoch: 1 }),
      phoneFrame(5, { position: [3, 0, 0], jpg: false }),
      { line: { index: 6, file: 'kf-00006.jpg', pose: { position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY } }, files: { 'kf-00006.jpg': new Uint8Array([6]) } },
    ])
    const result = await runLidarLayer({ sessionDir, scansDir, scanFile: 'scan-1.glb', provenance: { sessionId: 'sess-a' }, _decodeImage: decodeImage })
    assertEquals(result.status, 'ok', JSON.stringify(result.manifest))
    assertEquals(result.layerFile, 'scan-1.lidar.glb')
    assertEquals(result.manifest.keyframes, {
      withDepth: 6,
      used: 3,
      skipped: { 'depth-not-registered-to-colour': 1, 'no-pose': 1, 'other-tracking-epoch': 1 },
    })
    assertEquals(result.manifest.pointCount, 24)
    assertEquals(result.manifest.colouredPoints, 12, 'keyframe 5 has no picture')
    assertEquals(result.manifest.depthSources, ['arkit'])
    assertEquals(result.manifest.confidence, { source: 'multi-view-support', fullConfidenceViews: 3 })
    assertEquals(result.record?.source, {
      job: 'depth-reconstruct', sessionId: 'sess-a', keyframes: 3, depthSources: ['arkit'], voxelM: 0.015, confidence: 'multi-view-support',
    })

    const bytes = await fs.readFile(`${scansDir}/scan-1.lidar.glb`)
    assertEquals(checkLayerContract(bytes), [])
    const glb = parseGlb(bytes)
    const node = glb.json.nodes.find((n: { name?: string }) => n.name === 'lidar-points')
    assertEquals(node.extras.layer, result.record)
    assertEquals([node.translation, node.rotation, node.scale, node.matrix], [undefined, undefined, undefined, undefined], 'the points are in the scan frame already')
    const prim = glb.json.meshes[node.mesh].primitives[0]
    assertEquals(glb.json.accessors[prim.attributes._KEYFRAME].componentType, 5123, 'unsigned short')
    const positions = readAccessor(glb, prim.attributes.POSITION)
    const colours = readAccessor(glb, prim.attributes.COLOR_0)
    const confidence = readAccessor(glb, prim.attributes._CONFIDENCE).map(([v]) => Math.round(v * 255))
    const keyframes = readAccessor(glb, prim.attributes._KEYFRAME).map(([v]) => v)

    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 4; i++) {
        const k = pointIndex(positions, wallPoint(i, j))
        assert(k >= 0, `a point for sample (${i}, ${j})`)
        const bothViews = !((i === 0 && j === 0) || (i === 3 && j === 2))
        assertEquals(confidence[k], bothViews ? 170 : 85, `support of (${i}, ${j}): two views of three, or one`)
        assertEquals(keyframes[k], bothViews ? 0 : 1, `first keyframe to see (${i}, ${j})`)
        // The grid covers the picture, so sample (i, j) takes pixel (2i + 1, 2j + 1).
        assertAlmostEquals(colours[k][0], srgbToLinear((30 * (2 * i + 1)) / 255), 1e-6)
        assertAlmostEquals(colours[k][2], srgbToLinear((10 * (2 * j + 1)) / 255), 1e-6)
        // Averaged as light: half of keyframe 1's green, not the linear value of half its sRGB byte.
        assertAlmostEquals(colours[k][1], bothViews ? srgbToLinear(120 / 255) / 2 : srgbToLinear(120 / 255), 1e-6)
        const far = pointIndex(positions, wallPoint(i, j, [3, 0, 0]))
        assert(far >= 0, `keyframe 5's point for (${i}, ${j})`)
        assertEquals([confidence[far], keyframes[far]], [85, 5])
        assertEquals(colours[far].map((c) => Math.round(c * 1e6)), [GREY, GREY, GREY].map((c) => Math.round(c * 1e6)), 'uncoloured is mid grey')
      }
    }

    const index = await readScanLayers(scansDir, 'scan-1.glb')
    assertEquals(index, { scan: 'scan-1.glb', layers: [result.record!] })
    const manifest = JSON.parse(await fs.readFile(`${scansDir}/scan-1.depth-reconstruct.manifest.json`, 'utf8'))
    assertEquals([manifest.status, manifest.tool, manifest.layerPath, manifest.pointCount], ['ok', 'depth-fusion', 'scan-1.lidar.glb', 24])

    // Run again: the layer and its one record are replaced, nothing is added beside them.
    const again = await runLidarLayer({ sessionDir, scansDir, scanFile: 'scan-1.glb', voxelM: 0.05, _decodeImage: decodeImage })
    assertEquals(again.status, 'ok')
    const after = await readScanLayers(scansDir, 'scan-1.glb')
    assertEquals(after.layers.length, 1)
    assertEquals(after.layers[0].source['voxelM'], 0.05)
    assertEquals((await fs.readdir(scansDir)).sort(), ['scan-1.depth-reconstruct.manifest.json', 'scan-1.glb', 'scan-1.layers.json', 'scan-1.lidar.glb', 'scan-2.glb'])
  })
})

test('runLidarLayer: a device\'s measured depth is placed by its own camera, kept within its near and far, and coloured where it lands in the picture', async () => {
  await withDirs(async ({ sessionDir, scansDir }) => {
    // 4×2 samples, 1 m away; (3, 0) is past the sensor's far, (1, 1) nearer than its near.
    const png = gray16Png(4, 2, [1000, 1000, 1000, 6000, 1000, 150, 1000, 1000])
    const sensorDepth = (pose: unknown) => ({
      width: 4, height: 2, units: 'mm', kind: 'z', pose, intrinsics: { fx: 2, fy: 2, cx: 2, cy: 1 },
      source: 'quest-environment-depth', nearM: 0.2, farM: 5, bytes: png.byteLength,
    })
    await writeSession(sessionDir, [
      {
        line: {
          index: 7,
          file: 'kf-00007.jpg',
          // The colour camera is a quarter metre to the right of the depth camera.
          pose: { position: { x: 0.25, y: 0, z: 0 }, rotation: IDENTITY },
          intrinsics: { fx: 4, fy: 4, cx: 4.5, cy: 2.5, width: 8, height: 4 },
          depth: { ...sensorDepth({ position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY }), file: 'kf-00007.sensor-depth.png' },
        },
        files: { 'kf-00007.jpg': new Uint8Array([7]), 'kf-00007.sensor-depth.png': png },
      },
      {
        line: {
          index: 8,
          file: 'kf-00008.jpg',
          pose: { position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY },
          depth: { ...sensorDepth(null), file: 'kf-00008.sensor-depth.png' },
        },
        files: { 'kf-00008.jpg': new Uint8Array([8]), 'kf-00008.sensor-depth.png': png },
      },
    ])
    const decode = async (): Promise<DecodedImage> => {
      const width = 8, height = 4
      const data = new Uint8Array(width * height * 4)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([30 * x, 40 * y + 20, 0, 255], (y * width + x) * 4)
      return { width, height, data }
    }
    const result = await runLidarLayer({ sessionDir, scansDir, scanFile: 'scan-2.glb', _decodeImage: decode })
    assertEquals(result.status, 'ok', JSON.stringify(result.manifest))
    assertEquals(result.manifest.keyframes, { withDepth: 2, used: 1, skipped: { 'sensor-depth-without-pose-or-pinhole': 1 } })
    assertEquals(result.manifest.depthSources, ['quest-environment-depth'])
    assertEquals([result.manifest.pointCount, result.manifest.colouredPoints], [6, 6])

    const bytes = await fs.readFile(`${scansDir}/scan-2.lidar.glb`)
    assertEquals(checkLayerContract(bytes), [])
    const glb = parseGlb(bytes)
    const prim = glb.json.meshes[0].primitives[0]
    const positions = readAccessor(glb, prim.attributes.POSITION)
    const colours = readAccessor(glb, prim.attributes.COLOR_0)
    const keyframes = readAccessor(glb, prim.attributes._KEYFRAME).map(([v]) => v)
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 4; i++) {
        const k = pointIndex(positions, [(i - 1.5) / 2, -(j - 0.5) / 2, -1])
        if ((i === 3 && j === 0) || (i === 1 && j === 1)) {
          assertEquals(k, -1, `(${i}, ${j}) is outside the sensor's range`)
          continue
        }
        assert(k >= 0, `a point for (${i}, ${j})`)
        assertEquals(keyframes[k], 7)
        // Seen from the colour camera, sample (i, j) lands on pixel (2i, 2j + 1), not the (2i + 1, ·) of a registered grid.
        assertAlmostEquals(colours[k][0], srgbToLinear((30 * 2 * i) / 255), 1e-6, `red of (${i}, ${j})`)
        assertAlmostEquals(colours[k][1], srgbToLinear((40 * (2 * j + 1) + 20) / 255), 1e-6, `green of (${i}, ${j})`)
      }
    }
  })
})

test('runLidarLayer: a session with no depth is skipped, says why, and leaves no layer', async () => {
  await withDirs(async ({ sessionDir, scansDir }) => {
    await writeSession(sessionDir, [
      { line: { index: 0, file: 'kf-00000.jpg', pose: { position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY } }, files: { 'kf-00000.jpg': new Uint8Array([0]) } },
    ])
    const result = await runLidarLayer({ sessionDir, scansDir, scanFile: 'scan-1.glb' })
    assertEquals(result.status, 'skipped')
    assert(result.manifest.skippedReason?.includes('no depth maps'), result.manifest.skippedReason)
    assertEquals(result.manifest.keyframes, { withDepth: 0, used: 0, skipped: {} })
    assertFalse(await exists(`${scansDir}/scan-1.lidar.glb`))
    assertEquals((await readScanLayers(scansDir, 'scan-1.glb')).layers, [])
    const manifest = JSON.parse(await fs.readFile(`${scansDir}/scan-1.depth-reconstruct.manifest.json`, 'utf8'))
    assertEquals(manifest.status, 'skipped', 'the run is recorded either way')
  })
})

test('runLidarLayer: depth that cannot be placed is counted by reason, and a run that placed none is skipped', async () => {
  await withDirs(async ({ sessionDir, scansDir }) => {
    await writeSession(sessionDir, [
      // ARCore's depth is not known to line up with the picture.
      phoneFrame(0, { depth: { registration: 'unverified', source: 'arcore' } }),
      // Five samples for a 4×3 grid.
      phoneFrame(1, { samplesMm: [1, 2, 3, 4, 5] }),
      phoneFrame(2, { depthFile: false }),
    ])
    const result = await runLidarLayer({ sessionDir, scansDir, scanFile: 'scan-1.glb', _decodeImage: decodeImage })
    assertEquals(result.status, 'skipped')
    assertEquals(result.manifest.keyframes, {
      withDepth: 3,
      used: 0,
      skipped: { 'depth-not-registered-to-colour': 1, 'depth-file-unreadable': 1, 'depth-file-missing': 1 },
    })
    assert(result.manifest.skippedReason?.includes('could be placed'), result.manifest.skippedReason)
    assertFalse(await exists(`${scansDir}/scan-1.lidar.glb`))
  })
})

test('a scan with no GLB (one registered from its session) gets no layer: nothing is written beside nothing', async () => {
  await withDirs(async ({ sessionDir, scansDir }) => {
    await writeSession(sessionDir, [phoneFrame(0)])
    const result = await runLidarLayer({ sessionDir, scansDir, scanFile: 'sess-walk.glb', _decodeImage: decodeImage })
    assertEquals(result.status, 'skipped')
    assert(result.manifest.skippedReason?.includes('no GLB'), result.manifest.skippedReason)
    assertFalse(await exists(`${scansDir}/sess-walk.lidar.glb`))
    assertFalse(await exists(`${scansDir}/sess-walk.layers.json`))
  })
})

test('a room-sized layer checks every point without spreading them onto the call stack', async () => {
  // The synthetic 28-frame room fused to this many points at 2 cm resolution.
  const count = 134156
  const record = lidarLayerRecord({
    file: 'scan.lidar.glb', count, createdAt: '2026-12-14T00:00:00Z', source: { job: 'depth-reconstruct' },
  })
  const positions = new Float32Array(3 * count)
  positions.set([1, -2, 3], positions.length - 3)
  const bytes = await writeLidarLayerGlb({
    positions, colors: new Float32Array(3 * count), confidence: new Uint8Array(count),
    keyframes: new Uint16Array(count), coloured: 0, truncated: false,
  }, record)
  assertEquals(checkLayerContract(bytes), [])

  // Change just the last Z without updating its declared maximum.
  const { json, bin } = parseGlb(bytes)
  assert(bin)
  const position = json.accessors[json.meshes[0].primitives[0].attributes.POSITION]
  const view = json.bufferViews[position.bufferView]
  const offset = (view.byteOffset ?? 0) + (position.byteOffset ?? 0) + (count - 1) * (view.byteStride ?? 12) + 8
  new DataView(bin.buffer, bin.byteOffset, bin.byteLength).setFloat32(offset, 4, true)
  assertEquals(checkLayerContract(bytes), ['POSITION min/max do not bound the data on axis 2'])
})

test('reject changed depth and a raster with different calibration dimensions', async () => {
  await withDirs(async ({ sessionDir }) => {
    const { loadDepthFrame } = await import('../../../server/layers/lidar_layer.ts')
    const { createHash } = await import('node:crypto')
    const png = gray16Png(2, 2, [1200, 1100, 1200, 1400])
    const file = 'kf-00000.sensor-depth.png'
    await fs.mkdir(sessionDir)
    await fs.writeFile(join(sessionDir, file), png)
    const depth = { file, kind: 'z', units: 'mm', width: 2, height: 2,
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: IDENTITY }, intrinsics: { fx: 2, fy: 2, cx: 1, cy: 1 } }
    const row = { file: 'kf-00000.jpg', depth, depthSha256: createHash('sha256').update(png).digest('hex') }
    const skipped: string[] = []
    const read = () => loadDepthFrame(sessionDir, row, reason => skipped.push(reason))
    assert(await read())
    row.depth.width++
    assertEquals(await read(), null)
    row.depth.width--
    await fs.writeFile(join(sessionDir, file), gray16Png(2, 2, [200, 1100, 1200, 1400]))
    assertEquals(await read(), null)
    assertEquals(skipped, ['depth-size-mismatch', 'depth-hash-mismatch'])
  })
})
