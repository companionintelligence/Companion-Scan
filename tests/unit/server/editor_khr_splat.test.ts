/**
 * The editor's KHR_gaussian_splatting reader (src/viewer/khr-splat.ts): a splat primitive that three.js's GLTFLoader
 * loads as fallback points becomes the bytes of a 3DGS PLY that Spark reads, every attribute converted from the
 * extension's encoding to the PLY's, and the node's transform kept for the SplatMesh.
 *
 * The GLBs are built here (./khr_glb_fixture.ts) and read with GLTFLoader, as the editor reads them. The PLY is read
 * back with the formulas Spark's PlyReader.parseSplats uses (@sparkjsdev/spark 2.1): exp(scale), sigmoid(opacity),
 * f_dc × C0 + 0.5, rot_0 as W, and f_rest index k + channel × (count / 3).
 */
import { assert, assertAlmostEquals, assertEquals, assertThrows } from './assert.ts'
import { buildGlb, loadGlb, readPly, SHORT, UNSIGNED_BYTE, type AttributeSpec, type PointsNodeSpec } from './khr_glb_fixture.ts'
import * as THREE from 'three'
import {
  KhrSplatError,
  LN_SCALE_ZERO,
  SH_C0,
  isKhrSplatPoints,
  khrSplatExtensionOf,
  khrSplatPly,
  khrSplatPointsIn,
  khrSplatSourceOf,
  linearToSrgb,
  linearToSrgbSlope,
  readKhrSplat,
  readKhrSplatPoints,
  replaceWithSplat,
  shSemantic,
  sparkPlyBytes,
  splatsFromGltf,
  splatTransformFrom,
  type KhrSplatData,
  type SplatAttribute,
} from '../../../src/viewer/khr-splat.ts'
import { test } from 'node:test'

const KHR = 'KHR_gaussian_splatting'
const EXTENSION = { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' }

/** The SH coefficients of degrees 1 to 3, as VEC3s per splat: a value that says which splat, coefficient and channel it is. */
function shValue(splat: number, coefficient: number, channel: number): number {
  return (splat * 100 + coefficient * 3 + channel) / 1000
}

function shAttributes(splats: number, degree: number): AttributeSpec[] {
  const specs: AttributeSpec[] = []
  let coefficient = 0
  for (let l = 1; l <= degree; l++) {
    for (let m = 0; m < 2 * l + 1; m++, coefficient++) {
      const k = coefficient
      specs.push({
        semantic: shSemantic(l, m),
        type: 'VEC3',
        values: Array.from({ length: splats }, (_, i) => [shValue(i, k, 0), shValue(i, k, 1), shValue(i, k, 2)]).flat(),
      })
    }
  }
  return specs
}

/** Three float32 splats at SH degree 3: a turned one, a quaternion that is not unit length, and one of length zero. */
function floatSplat(overrides: Partial<PointsNodeSpec> = {}): PointsNodeSpec {
  return {
    name: 'gaussian-splat',
    attributes: [
      { semantic: 'POSITION', type: 'VEC3', values: [1, 2, 3, -0.5, 0.25, 4, 0, 0, 0] },
      { semantic: `${KHR}:ROTATION`, type: 'VEC4', values: [0, 0, 0.7071068, 0.7071068, 0, 0, 2, 2, 0, 0, 0, 0] },
      { semantic: `${KHR}:SCALE`, type: 'VEC3', values: [0.05, 0.1, 0.2, 0.5, 0.5, 0.5, 0, 0.01, 1] },
      { semantic: `${KHR}:OPACITY`, type: 'SCALAR', values: [0.9, 0.25, 1] },
      { semantic: `${KHR}:SH_DEGREE_0_COEF_0`, type: 'VEC3', values: [0.1, -0.2, 0.3, 1.5, 0, -1.7, 0, 0, 0] },
      ...shAttributes(3, 3),
      { semantic: 'COLOR_0', type: 'VEC3', values: [0.5, 0.5, 0.5, 1, 0, 0, 0, 0, 1] },
    ],
    extensions: { [KHR]: EXTENSION },
    ...overrides,
  }
}

async function splatPoints(
  spec: PointsNodeSpec,
  { required = [], sourcePlugin = true }: { required?: string[]; sourcePlugin?: boolean } = {},
): Promise<{ scene: THREE.Object3D; points: THREE.Points }> {
  const used = [KHR, ...required.filter((name) => name !== KHR)]
  const scene = await loadGlb(buildGlb([spec], used, required), { sourcePlugin })
  const points = khrSplatPointsIn(scene)
  assertEquals(points.length, 1)
  return { scene, points: points[0]! }
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/** One PLY row as Spark decodes it. */
function sparkReads(properties: string[], row: number[]) {
  const value = (name: string) => row[properties.indexOf(name)]!
  const rest = properties.filter((name) => name.startsWith('f_rest_')).length
  const perChannel = rest / 3
  return {
    position: [value('x'), value('y'), value('z')],
    quaternion: [value('rot_1'), value('rot_2'), value('rot_3'), value('rot_0')],
    scale: [Math.exp(value('scale_0')), Math.exp(value('scale_1')), Math.exp(value('scale_2'))],
    opacity: sigmoid(value('opacity')),
    colour: [value('f_dc_0') * SH_C0 + 0.5, value('f_dc_1') * SH_C0 + 0.5, value('f_dc_2') * SH_C0 + 0.5],
    dc: [value('f_dc_0'), value('f_dc_1'), value('f_dc_2')],
    /** Coefficient k's channel d, at Spark's index k + d × perChannel. */
    sh: (k: number, d: number) => value(`f_rest_${k + d * perChannel}`),
    perChannel,
  }
}

test('GLTFLoader keeps a KHR primitive as fallback points, with the extension and every attribute', async () => {
  const { points } = await splatPoints(floatSplat())
  assert(isKhrSplatPoints(points))
  assertEquals(khrSplatExtensionOf(points)?.['kernel'], 'ellipse')
  // GLTFLoader's names: the semantic in lower case, COLOR_0 as `color`.
  for (const name of ['position', 'color', 'khr_gaussian_splatting:rotation', 'khr_gaussian_splatting:scale',
    'khr_gaussian_splatting:opacity', 'khr_gaussian_splatting:sh_degree_0_coef_0', 'khr_gaussian_splatting:sh_degree_3_coef_6']) {
    assert(points.geometry.getAttribute(name) !== undefined, `no ${name}`)
  }
  // Plain points (no extension) are not a splat.
  assertEquals(isKhrSplatPoints(new THREE.Points(new THREE.BufferGeometry())), false)
})

test('every attribute converts to the PLY as Spark reads it, and nothing is turned', async () => {
  const { points } = await splatPoints(floatSplat())
  const data = readKhrSplatPoints(points)
  assertEquals(data.count, 3)
  assertEquals(data.shDegree, 3)
  const ply = readPly(sparkPlyBytes(data))
  assertEquals(ply.properties.slice(0, 6), ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'])
  assertEquals(ply.properties.filter((name) => name.startsWith('f_rest_')).length, 45)
  assertEquals(ply.properties.slice(-8), ['opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'])

  const first = sparkReads(ply.properties, ply.rows[0]!)
  // POSITION as it is: the glTF frame is the editor's, so no half turn (a turn about Z would give -1, -2, 3).
  assertEquals(first.position, [1, 2, 3])
  // ROTATION X, Y, Z, W in the file; rot_0 is W in the PLY.
  for (const [got, want] of first.quaternion.map((v, i) => [v, [0, 0, 0.7071068, 0.7071068][i]!])) assertAlmostEquals(got!, want!, 1e-6)
  // SCALE linear in the file, log in the PLY.
  first.scale.forEach((got, i) => assertAlmostEquals(got, [0.05, 0.1, 0.2][i]!, 1e-6))
  // OPACITY after the sigmoid in the file, the logit in the PLY.
  assertAlmostEquals(first.opacity, 0.9, 1e-6)
  // The DC coefficient as it is (sRGB data).
  first.dc.forEach((got, i) => assertAlmostEquals(got, [0.1, -0.2, 0.3][i]!, 1e-6))
  // Degrees 1 to 3: Spark's index k + d × 15 holds coefficient k's channel d.
  assertEquals(first.perChannel, 15)
  for (let k = 0; k < 15; k++) {
    for (let d = 0; d < 3; d++) assertAlmostEquals(first.sh(k, d), shValue(0, k, d), 1e-6, `coefficient ${k} channel ${d}`)
  }

  const second = sparkReads(ply.properties, ply.rows[1]!)
  assertEquals(second.position, [-0.5, 0.25, 4])
  // A quaternion of length 2·√2 is normalised.
  for (const [got, want] of second.quaternion.map((v, i) => [v, [0, 0, Math.SQRT1_2, Math.SQRT1_2][i]!])) assertAlmostEquals(got!, want!, 1e-6)
  assertAlmostEquals(second.opacity, 0.25, 1e-6)
  assertAlmostEquals(second.sh(14, 2), shValue(1, 14, 2), 1e-6)

  const third = ply.rows[2]!
  const thirdRead = sparkReads(ply.properties, third)
  // A zero quaternion is the identity; a zero scale is Spark's zero; an opacity of 1 stays finite.
  assertEquals(thirdRead.quaternion, [0, 0, 0, 1])
  assertEquals(third[ply.properties.indexOf('scale_0')], LN_SCALE_ZERO)
  assertAlmostEquals(thirdRead.scale[2]!, 1, 1e-6)
  assert(Number.isFinite(third[ply.properties.indexOf('opacity')]!))
  assertAlmostEquals(thirdRead.opacity, 1, 1e-6)
})

/** Two splats in the extension's integer encodings, as a quantising writer stores them. */
const QUANTIZED: PointsNodeSpec = {
  name: 'quantized',
  attributes: [
    { semantic: 'POSITION', type: 'VEC3', values: [0, 1, 0, 2, 0, 0] },
    // snorm16: 23170 / 32767 = 0.7071; snorm8: 127 is 1.
    { semantic: `${KHR}:ROTATION`, type: 'VEC4', componentType: SHORT, normalized: true, values: [0, 23170, 0, 23170, 0, 0, 0, 32767] },
    // unorm8 scale (a 3-byte element, given a stride of 4).
    { semantic: `${KHR}:SCALE`, type: 'VEC3', componentType: UNSIGNED_BYTE, normalized: true, values: [255, 51, 0, 25, 25, 25] },
    // unorm8 opacity, a 1-byte scalar with a stride of 4.
    { semantic: `${KHR}:OPACITY`, type: 'SCALAR', componentType: UNSIGNED_BYTE, normalized: true, values: [255, 51] },
    { semantic: `${KHR}:SH_DEGREE_0_COEF_0`, type: 'VEC3', values: [0, 0, 0, 1, 1, 1] },
    { semantic: 'COLOR_0', type: 'VEC3', componentType: UNSIGNED_BYTE, normalized: true, values: [128, 128, 128, 255, 255, 255] },
  ],
  extensions: { [KHR]: EXTENSION },
}

test('normalized integer attributes come back as floats', async () => {
  const { points } = await splatPoints(QUANTIZED)
  const data = readKhrSplatPoints(points)
  assertEquals(data.shDegree, 0)
  assertEquals(data.shRest.length, 0)
  assertAlmostEquals(data.rotations[1]!, Math.SQRT1_2, 1e-4)
  assertAlmostEquals(data.rotations[3]!, Math.SQRT1_2, 1e-4)
  assertEquals([...data.rotations.slice(4)], [0, 0, 0, 1])
  assertAlmostEquals(data.scales[0]!, 1, 1e-6)
  assertAlmostEquals(data.scales[1]!, 0.2, 1e-6)
  assertEquals(data.scales[2], 0)
  assertAlmostEquals(data.opacities[0]!, 1, 1e-6)
  assertAlmostEquals(data.opacities[1]!, 0.2, 1e-6)
  const ply = readPly(sparkPlyBytes(data))
  assertEquals(ply.properties.some((name) => name.startsWith('f_rest_')), false)
  assertAlmostEquals(sparkReads(ply.properties, ply.rows[1]!).opacity, 0.2, 1e-6)
})

test('a snorm8 rotation reads as floats too', () => {
  // Read without a GLB: three's BufferAttribute is the attribute the loader would make.
  const rotation = new THREE.BufferAttribute(new Int8Array([0, 0, 127, -127]), 4, true)
  const data = readKhrSplat((semantic) => ({
    POSITION: new THREE.Float32BufferAttribute([0, 0, 0], 3),
    [`${KHR}:ROTATION`]: rotation,
    [`${KHR}:SCALE`]: new THREE.Float32BufferAttribute([1, 1, 1], 3),
    [`${KHR}:OPACITY`]: new THREE.Float32BufferAttribute([0.5], 1),
    [`${KHR}:SH_DEGREE_0_COEF_0`]: new THREE.Float32BufferAttribute([0, 0, 0], 3),
  } as Record<string, SplatAttribute>)[semantic], EXTENSION)
  assertAlmostEquals(data.rotations[2]!, Math.SQRT1_2, 1e-6)
  assertAlmostEquals(data.rotations[3]!, -Math.SQRT1_2, 1e-6)
})

test('lin_rec709_display: the DC colour is encoded to sRGB, the higher degrees scaled by the curve\'s slope', () => {
  const linearColour = 0.2
  const dc = (linearColour - 0.5) / SH_C0
  const data: KhrSplatData = {
    count: 1,
    positions: new Float32Array([0, 0, 0]),
    rotations: new Float32Array([0, 0, 0, 1]),
    scales: new Float32Array([1, 1, 1]),
    opacities: new Float32Array([0.5]),
    // Red at 0.2 linear, green below black (clamped to 0), blue as bright as white.
    sh0: new Float32Array([dc, -2, 0.5 / SH_C0]),
    shDegree: 1,
    shRest: new Float32Array([0.01, 0.01, 0.01, 0, 0, 0, 0, 0, 0]),
    colorSpace: 'lin_rec709_display',
  }
  const ply = readPly(sparkPlyBytes(data))
  const read = sparkReads(ply.properties, ply.rows[0]!)
  assertAlmostEquals(read.colour[0]!, linearToSrgb(0.2), 1e-6)
  assertAlmostEquals(read.colour[0]!, 0.4845, 1e-3)
  assertAlmostEquals(read.colour[1]!, 0, 1e-6)
  assertAlmostEquals(read.colour[2]!, 1, 1e-6)
  assertAlmostEquals(read.sh(0, 0), 0.01 * linearToSrgbSlope(0.2), 1e-7)
  assertAlmostEquals(read.sh(0, 1), 0.01 * 12.92, 1e-6)
  assert(ply.comments.some((comment) => comment.includes('lin_rec709_display')))
  // The same splat in sRGB keeps its numbers.
  const srgb = sparkReads(ply.properties, readPly(sparkPlyBytes({ ...data, colorSpace: 'srgb_rec709_display' })).rows[0]!)
  assertAlmostEquals(srgb.colour[0]!, 0.2, 1e-6)
  assertAlmostEquals(srgb.sh(0, 0), 0.01, 1e-7)
})

test('a primitive the extension does not allow, or this editor cannot draw, is refused with the reason', async () => {
  const refused = async (spec: PointsNodeSpec, message: string) => {
    const { points } = await splatPoints(spec)
    const error = assertThrows(() => readKhrSplatPoints(points), KhrSplatError)
    assert(error.message.includes(message), `${error.message} lacks ${message}`)
  }
  const without = (semantic: string) => floatSplat().attributes.filter((spec) => spec.semantic !== semantic)
  await refused(floatSplat({ attributes: without(`${KHR}:ROTATION`) }), `no ${KHR}:ROTATION`)
  await refused(floatSplat({ attributes: without(`${KHR}:SH_DEGREE_0_COEF_0`) }), 'SH_DEGREE_0_COEF_0')
  await refused(floatSplat({ extensions: { [KHR]: { kernel: 'box', colorSpace: 'srgb_rec709_display' } } }), 'kernel is "box"')
  await refused(floatSplat({ extensions: { [KHR]: { kernel: 'ellipse' } } }), 'no colorSpace')
  await refused(floatSplat({ extensions: { [KHR]: { kernel: 'ellipse', colorSpace: 'acescg' } } }), 'colorSpace is "acescg"')
  await refused(floatSplat({ extensions: { [KHR]: { ...EXTENSION, projection: 'orthographic' } } }), 'projection')
  await refused(floatSplat({ attributes: without(shSemantic(2, 4)) }), 'SH degree 2 has 4 of its 5')
  await refused(floatSplat({ attributes: floatSplat().attributes.filter((spec) => !spec.semantic.includes('SH_DEGREE_1')) }), 'degree 2 without degree 1')
  await refused(floatSplat({
    attributes: without(`${KHR}:ROTATION`),
    extensions: { [KHR]: { ...EXTENSION, extensions: { KHR_gaussian_splatting_compression_spz_2: {} } } },
  }), 'KHR_gaussian_splatting_compression_spz_2')
  const replaced = (semantic: string, values: number[]) =>
    floatSplat().attributes.map((spec) => (spec.semantic === semantic ? { ...spec, values } : spec))
  await refused(floatSplat({ attributes: replaced(`${KHR}:SCALE`, [0.1, 0.1, -0.1, 1, 1, 1, 1, 1, 1]) }), 'SCALE is negative')
  await refused(floatSplat({ attributes: replaced(`${KHR}:OPACITY`, [0.5, 1.5, 0.5]) }), 'OPACITY is 1.5')
  await refused(floatSplat({ attributes: replaced(`${KHR}:OPACITY`, [0.5, 0.5]) }), 'holds 2 values for 3 splats')
  await refused(floatSplat({ attributes: replaced('POSITION', [0, 0, Number.NaN, 0, 0, 0, 0, 0, 0]) }), 'POSITION is not a number')
})

test('the node\'s transform is the SplatMesh\'s, and a mirrored node is refused', async () => {
  const half = Math.SQRT1_2
  const { scene, points } = await splatPoints(floatSplat({ translation: [1, 0, -2], rotation: [0, half, 0, half], scale: [2, 2, 2] }))
  const matrix = splatTransformFrom(points, scene)
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  const scale = new THREE.Vector3()
  matrix.decompose(position, quaternion, scale)
  assertEquals(position.toArray(), [1, 0, -2])
  assertAlmostEquals(quaternion.y, half, 1e-6)
  assertAlmostEquals(quaternion.w, half, 1e-6)
  assertAlmostEquals(scale.x, 2, 1e-6)
  // The node's transform stays out of the data: positions are the primitive's own.
  assertEquals([...readKhrSplatPoints(points).positions.slice(0, 3)], [1, 2, 3])

  // A half turn about Z, the turn that places a splat kept in its PLY's own coordinates, is the node's too: it reaches
  // the splat through the SplatMesh, once, so a centre at 1, 2, 3 lands at -1, -2, 3.
  const turned = await splatPoints(floatSplat({ rotation: [0, 0, 1, 0] }))
  const centre = new THREE.Vector3().fromArray(readKhrSplatPoints(turned.points).positions, 0)
  assertEquals(centre.toArray(), [1, 2, 3])
  centre.applyMatrix4(splatTransformFrom(turned.points, turned.scene)).toArray()
    .forEach((got, i) => assertAlmostEquals(got, [-1, -2, 3][i]!, 1e-6))

  const parented = await splatPoints(floatSplat({ translation: [0, 1, 0], parent: { name: 'room' } }))
  const parent = parented.points.parent!
  parent.position.set(5, 0, 0)
  assertEquals(new THREE.Vector3().setFromMatrixPosition(splatTransformFrom(parented.points, parented.scene)).toArray(), [5, 1, 0])

  const mirrored = await splatPoints(floatSplat({ scale: [-1, 1, 1] }))
  assertThrows(() => splatTransformFrom(mirrored.points, mirrored.scene), KhrSplatError, 'mirrors or flattens')
})

test('the Splat tools loader makes one splat per primitive, placed, and refuses a GLB with none', async () => {
  const scene = await loadGlb(buildGlb([
    floatSplat({ name: 'left', translation: [-1, 0, 0] }),
    floatSplat({ name: 'right', translation: [1, 0, 0] }),
  ], [KHR]))
  const files: string[] = []
  const made = await splatsFromGltf(scene, 'room.glb', async (source) => {
    files.push(source.fileName)
    assertEquals(readPly(source.fileBytes).rows.length, 3)
    return { label: source.fileName, mesh: new THREE.Object3D() }
  }, () => {})
  assertEquals(made.map(({ splat }) => splat.label), ['room.glb · left', 'room.glb · right'])
  assertEquals(files, ['room.glb · left.ply', 'room.glb · right.ply'])
  assertEquals(made.map(({ splat }) => splat.mesh.position.x), [-1, 1])
  // Each splat's colour space comes back with it, for its row (a linear one is drawn approximately).
  assertEquals(made.map(({ colorSpace }) => colorSpace), ['srgb_rec709_display', 'srgb_rec709_display'])
  const linear = await loadGlb(buildGlb([floatSplat({ extensions: { [KHR]: { ...EXTENSION, colorSpace: 'lin_rec709_display' } } })], [KHR]))
  const linearMade = await splatsFromGltf(linear, 'lin.glb', async () => ({ label: '', mesh: new THREE.Object3D() }), () => {})
  assertEquals(linearMade.map(({ colorSpace }) => colorSpace), ['lin_rec709_display'])

  const plain = await loadGlb(buildGlb([{ name: 'cloud', attributes: [{ semantic: 'POSITION', type: 'VEC3', values: [0, 0, 0] }] }]))
  const freed: string[] = []
  const error = await splatsFromGltf(plain, 'cloud.glb', async () => ({ label: '', mesh: new THREE.Object3D() }), () => freed.push('x'))
    .then(() => null, (e: unknown) => e)
  assert(error instanceof KhrSplatError && error.message.includes('no KHR_gaussian_splatting primitive'))

  // A failure on the second primitive frees the first.
  const broken = await loadGlb(buildGlb([
    floatSplat({ name: 'good' }),
    floatSplat({ name: 'bad', extensions: { [KHR]: { kernel: 'ellipse' } } }),
  ], [KHR]))
  const failed = await splatsFromGltf(broken, 'x.glb', async () => ({ label: '', mesh: new THREE.Object3D() }), () => freed.push('freed'))
    .then(() => null, (e: unknown) => e)
  assert(failed instanceof KhrSplatError)
  assertEquals(freed, ['freed'])
})

test('the splat takes the fallback points\' place: parent, transform and layer record', async () => {
  const { points } = await splatPoints(floatSplat({ translation: [0, 2, 0], extras: { layer: { id: 'layer-splat', type: 'gaussian-splat' } } }))
  const parent = points.parent!
  const mesh = new THREE.Object3D()
  replaceWithSplat(points, mesh)
  assertEquals(mesh.parent, parent)
  assertEquals(points.parent, null)
  assertEquals(mesh.position.toArray(), [0, 2, 0])
  assertEquals((mesh.userData['layer'] as { id: string }).id, 'layer-splat')
  // The points' arrays are let go: a caller that still holds the points object does not keep the file's data alive.
  assertEquals(points.geometry.getAttribute('position'), undefined)
  assertEquals(Object.keys(points.geometry.attributes).length, 0)
})

test('one pass writes the PLY that reading the splat and then writing it would, for each encoding and colour space', async () => {
  const linear = floatSplat({ extensions: { [KHR]: { ...EXTENSION, colorSpace: 'lin_rec709_display' } } })
  for (const spec of [floatSplat(), linear, QUANTIZED]) {
    const { points } = await splatPoints(spec)
    const ply = khrSplatPly(points)
    const data = readKhrSplatPoints(points)
    assertEquals(new Uint8Array(ply.bytes), new Uint8Array(sparkPlyBytes(data)), spec.name)
    assertEquals([ply.count, ply.shDegree, ply.colorSpace], [data.count, data.shDegree, data.colorSpace])
  }
})

const SPZ_2 = 'KHR_gaussian_splatting_compression_spz_2'
const LGSC = 'KHR_gaussian_splatting_compression_lgsc'

/** `spec` with every attribute but COLOR_0 as the compression drafts write them: an accessor with no buffer view. */
function withoutData(spec: PointsNodeSpec): PointsNodeSpec {
  return { ...spec, attributes: spec.attributes.map((attribute) => (attribute.semantic === 'COLOR_0' ? attribute : { ...attribute, noData: true })) }
}

/** `floatSplat()` naming `nested` as an extension of KHR_gaussian_splatting, as SPZ_2 and L-GSC do. */
function nestedSplat(nested: string): PointsNodeSpec {
  return floatSplat({ extensions: { [KHR]: { ...EXTENSION, extensions: { [nested]: { bufferView: 0 } } } } })
}

test('a compressed splat is refused, not drawn as transparent splats at the origin (SPZ_2, L-GSC)', async () => {
  const refused = (points: THREE.Points, message: string) => {
    const error = assertThrows(() => khrSplatPly(points), KhrSplatError)
    assert(error.message.includes(message), `${error.message} lacks ${message}`)
    assertThrows(() => readKhrSplatPoints(points), KhrSplatError)
  }

  // SPZ_2 with the base extension's OPACITY and SH0 accessors as well, every one without a buffer view. GLTFLoader
  // reads each as zeros, which would pass every value check.
  const spz = await splatPoints(withoutData(nestedSplat(SPZ_2)))
  assert([...spz.points.geometry.getAttribute('position').array].every((value) => value === 0), 'GLTFLoader made zeros')
  assertEquals(khrSplatSourceOf(spz.points)?.withoutData.includes('POSITION'), true)
  refused(spz.points, 'POSITION has no data in the file')
  refused(spz.points, `held by ${SPZ_2}`)

  // L-GSC is required, as its draft says it must be, and a loader without it MUST fail: with data in the accessors too.
  refused((await splatPoints(withoutData(nestedSplat(LGSC)), { required: [KHR, LGSC] })).points, `The file requires ${LGSC}`)
  refused((await splatPoints(nestedSplat(LGSC), { required: [KHR, LGSC] })).points, `The file requires ${LGSC}`)

  // Accessors without data and no extension to hold it: refused all the same.
  refused((await splatPoints(withoutData(floatSplat()))).points, 'Another extension would have to supply it')

  // Points loaded without the editor's plugin say nothing of their accessors, so an extension of the extension is refused.
  const unnoted = await splatPoints(nestedSplat(SPZ_2), { sourcePlugin: false })
  assertEquals(khrSplatSourceOf(unnoted.points), undefined)
  refused(unnoted.points, `The splat uses ${SPZ_2}`)
})

test('an SPZ_2 splat whose accessors hold the data is read as usual, as SPZ_2 asks of a loader without it', async () => {
  const { points } = await splatPoints(nestedSplat(SPZ_2))
  assertEquals(khrSplatSourceOf(points), { withoutData: [], unreadRequired: [] })
  assertEquals(khrSplatPly(points).count, 3)
})

test('with no root, every node above the splat counts, so a splat put in a mirrored node\'s place is refused', async () => {
  const parented = await splatPoints(floatSplat({ translation: [0, 1, 0], parent: { name: 'room' } }))
  parented.scene.position.set(0, 0, 10)
  assertEquals(new THREE.Vector3().setFromMatrixPosition(splatTransformFrom(parented.points)).toArray(), [0, 1, 10])
  assertEquals(new THREE.Vector3().setFromMatrixPosition(splatTransformFrom(parented.points, parented.scene)).toArray(), [0, 1, 0])
  parented.points.parent!.scale.set(1, -1, 1)
  assertThrows(() => splatTransformFrom(parented.points), KhrSplatError, 'mirrors or flattens')
})
