/**
 * A Gaussian splat stored as glTF's `KHR_gaussian_splatting`, drawn with Spark.
 *
 * three.js's GLTFLoader does not know the extension. It loads the primitive as the fallback the extension is designed
 * for: a THREE.Points of the splat centres coloured by COLOR_0, with the extension object in
 * `userData.gltfExtensions.KHR_gaussian_splatting` and every attribute under its lower-cased name
 * (`khr_gaussian_splatting:rotation`). Spark (@sparkjsdev/spark 2.1) reads no glTF. This module turns the primitive's
 * accessors into the bytes of a 3DGS PLY, which Spark does read, so the editor can put a SplatMesh where the fallback
 * points were.
 *
 * A PLY and not Spark's `PackedSplats.pushSplat`: pushSplat takes one colour per splat, so the view-dependent spherical
 * harmonics (degrees 1 to 3) would be lost. Spark's PLY reader keeps them.
 *
 * The conversions, from the extension's encoding (its README, "Attributes" and "Rendering") to the PLY's as Spark reads it
 * (PlyReader.parseSplats in @sparkjsdev/spark):
 *
 *  - POSITION: as it is. The data is in the glTF frame (+Y up, metres), which is the frame the editor draws in, so nothing
 *    is turned. The half turns elsewhere in the editor (SplatKit's PLY about Z in ./splat-layer.ts, its SPZ about Y in
 *    viewer.ts) belong to those files' frames, not to this one.
 *  - ROTATION: X, Y, Z, W in the file; the PLY's `rot_0` is W. Normalised here; a quaternion of length zero is the
 *    identity.
 *  - SCALE: linear in the file; the PLY holds its natural log and Spark takes exp(). Zero is written as Spark's own zero,
 *    ln -30 (LN_SCALE_ZERO in Spark's defines).
 *  - OPACITY: after the sigmoid in the file; the PLY holds the logit and Spark takes the sigmoid.
 *  - SH_DEGREE_0_COEF_0: the raw DC coefficient in both.
 *  - SH degrees 1 to 3: one VEC3 per coefficient in the file, in the order m = -l to l; the PLY's `f_rest_*` hold every
 *    coefficient's red, then every green, then every blue. No signs change: both use the real basis with the
 *    Condon-Shortley phase.
 *  - colorSpace `lin_rec709_display`: Spark draws the colours as sRGB values, so the DC colour is encoded to sRGB, and the
 *    higher degrees are scaled by the slope of the sRGB curve at that colour (a first-order approximation; the curve is
 *    not linear, so no exact rescaling of view-dependent terms exists). Spark then blends every splat as the sRGB values
 *    it is given, while the extension's README ("Color Space") asks that linear colours be blended before any transfer
 *    function: a soft edge comes out darker than it should. One Spark pass draws every splat of the scene, so this
 *    editor has no linear blend for one splat; a row drawing such a splat says so ({@link LINEAR_SPLAT_NOTE}).
 *
 * The node's transform is not baked into the data: the SplatMesh takes the node's TRS ({@link splatTransformFrom}), so
 * Spark applies it to the centres and the covariances alike, as the extension's covariance rule Σ = M·C·Cᵀ·Mᵀ asks.
 *
 * Extensions of the extension (SPZ_2, L-GSC: `KHR_gaussian_splatting.extensions`) keep the data in a payload of their
 * own, which this editor does not decode. GLTFLoader fills an accessor with no buffer view with zeros, so such a splat
 * would read as transparent splats at the origin; {@link khrSplatSourcePlugin} notes what the glTF says about each splat
 * primitive's data, and the reader refuses what it cannot read.
 */
import * as THREE from 'three'
import type { GLTF, GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'

export const KHR_GAUSSIAN_SPLATTING = 'KHR_gaussian_splatting'

/** SH_C0: colour = 0.5 + C0 × DC (the extension's README, "Colour"; the same constant as the 3DGS reference code). */
export const SH_C0 = 0.28209479177387814

/** The log scale Spark reads as a splat of size zero (LN_SCALE_ZERO in @sparkjsdev/spark's defines). */
export const LN_SCALE_ZERO = -30

/** How close to 0 and 1 an opacity may come before its logit, so the PLY holds a finite number. */
const OPACITY_MARGIN = 1e-7

/** The coefficients a degree adds: 2l + 1 (degrees 1 to 3 add 3, 5 and 7, 15 in all). */
const COEFFICIENTS_PER_DEGREE = [1, 3, 5, 7] as const

export type SplatColorSpace = 'srgb_rec709_display' | 'lin_rec709_display'
export type ShDegree = 0 | 1 | 2 | 3

/**
 * One attribute, read the way three.js's BufferAttribute and InterleavedBufferAttribute read one: a normalized integer
 * type comes back as a float in 0 to 1 (or -1 to 1), any other type as its value.
 */
export interface SplatAttribute {
  readonly count: number
  readonly itemSize: number
  getX(index: number): number
  getY(index: number): number
  getZ(index: number): number
  getW(index: number): number
}

/** A primitive's attribute by its glTF semantic (`POSITION`, `KHR_gaussian_splatting:ROTATION`), or undefined. */
export type SplatAttributes = (semantic: string) => SplatAttribute | undefined

/** One splat primitive, read and checked, before any conversion for Spark. */
export interface KhrSplatData {
  count: number
  /** x, y, z per splat, in the primitive's local space. */
  positions: Float32Array
  /** x, y, z, w per splat, unit length. */
  rotations: Float32Array
  /** Linear, along the splat's own axes. */
  scales: Float32Array
  /** 0 to 1, after the sigmoid. */
  opacities: Float32Array
  /** The raw DC coefficient: r, g, b per splat. */
  sh0: Float32Array
  /** The highest SH degree the primitive carries. */
  shDegree: ShDegree
  /**
   * Degrees 1 to shDegree: per splat, each coefficient in order (degree 1 m = -1, 0, 1, then degree 2 m = -2 to 2, then
   * degree 3), each as r, g, b. Empty at degree 0.
   */
  shRest: Float32Array
  colorSpace: SplatColorSpace
}

/** A splat primitive this editor cannot draw, and why, in words a person can act on. */
export class KhrSplatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KhrSplatError'
  }
}

/** What a row drawing a `lin_rec709_display` splat adds to its line: Spark blends it as sRGB (see the module comment). */
export const LINEAR_SPLAT_NOTE = 'linear colours, drawn approximately (blended as sRGB)'

/** What the glTF says about one splat primitive's data, beyond what GLTFLoader keeps on its points. */
export interface KhrSplatSource {
  /** POSITION and extension attributes whose accessor has no buffer view and no sparse values: GLTFLoader made zeros. */
  withoutData: string[]
  /** Extensions the file requires that neither GLTFLoader nor this reader reads. */
  unreadRequired: string[]
}

/** Each splat primitive's points, as {@link khrSplatSourcePlugin} found them, by the points GLTFLoader made. */
const splatSources = new WeakMap<THREE.Object3D, KhrSplatSource>()

/**
 * The name of {@link khrSplatSourcePlugin}. Not the extension's own: GLTFLoader would then count KHR_gaussian_splatting
 * as an extension it reads, and stop keeping it in `userData.gltfExtensions`, where this module finds a splat.
 */
export const KHR_SPLAT_SOURCE_PLUGIN = 'CI_khr_gaussian_splatting_source'

/**
 * A GLTFLoader plugin (`loader.register(khrSplatSourcePlugin)`) that notes, for each splat primitive a load makes into
 * points, which of its accessors hold no data and which required extensions nothing reads. The reader refuses on those:
 * the extension drafts that compress a splat (SPZ_2, L-GSC) leave the accessors without a buffer view, and L-GSC says a
 * loader without it MUST fail when the file requires it.
 */
export function khrSplatSourcePlugin(parser: GLTFParser): GLTFLoaderPlugin {
  return {
    name: KHR_SPLAT_SOURCE_PLUGIN,
    afterRoot(result: GLTF) {
      noteKhrSplatSources(parser, result.scenes)
      return null
    },
  }
}

interface GltfJson {
  extensionsRequired?: unknown
  meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number> }> }>
  accessors?: Array<{ bufferView?: number; sparse?: unknown }>
}

function noteKhrSplatSources(parser: GLTFParser, scenes: readonly THREE.Object3D[]): void {
  const json = parser.json as GltfJson
  const required = Array.isArray(json.extensionsRequired) ? json.extensionsRequired.filter((name): name is string => typeof name === 'string') : []
  // GLTFLoader's parser lists every extension it handles, its plugins' included, in `extensions`.
  const unreadRequired = required.filter((name) => name !== KHR_GAUSSIAN_SPLATTING && parser.extensions[name] === undefined)
  for (const scene of scenes) {
    scene.traverse((obj) => {
      if (!isKhrSplatPoints(obj)) return
      // GLTFLoader keeps which mesh and primitive each object was made from; `primitives` is missing from three's types.
      const reference = parser.associations.get(obj) as { meshes?: number; primitives?: number } | undefined
      if (reference?.meshes === undefined || reference.primitives === undefined) return
      const primitive = json.meshes?.[reference.meshes]?.primitives?.[reference.primitives]
      if (!primitive) return
      const withoutData = Object.entries(primitive.attributes ?? {})
        .filter(([semantic]) => semantic === 'POSITION' || semantic.startsWith(`${KHR_GAUSSIAN_SPLATTING}:`))
        .filter(([, index]) => {
          const accessor = json.accessors?.[index]
          return accessor !== undefined && accessor.bufferView === undefined && accessor.sparse === undefined
        })
        .map(([semantic]) => semantic)
      splatSources.set(obj, { withoutData, unreadRequired })
    })
  }
}

/** What {@link khrSplatSourcePlugin} noted about a splat's points, or undefined for points loaded without it. */
export function khrSplatSourceOf(points: THREE.Object3D): KhrSplatSource | undefined {
  return splatSources.get(points)
}

/** The glTF semantic of an extension attribute: `KHR_gaussian_splatting:<name>`. */
export function khrSemantic(name: string): string {
  return `${KHR_GAUSSIAN_SPLATTING}:${name}`
}

/** The semantic of SH coefficient `coef` of degree `degree`. */
export function shSemantic(degree: number, coef: number): string {
  return khrSemantic(`SH_DEGREE_${degree}_COEF_${coef}`)
}

/**
 * The name three.js's GLTFLoader gives the attribute of a glTF semantic: its own names for the core ones the editor
 * reads, and the semantic in lower case for any other (GLTFLoader's ATTRIBUTES table and `toLowerCase()` fallback).
 */
export function threeAttributeName(semantic: string): string {
  if (semantic === 'POSITION') return 'position'
  if (semantic === 'COLOR_0') return 'color'
  return semantic.toLowerCase()
}

/** The extension object GLTFLoader kept for a primitive it drew as points, or null for any other object. */
export function khrSplatExtensionOf(obj: THREE.Object3D): Record<string, unknown> | null {
  const extensions = (obj.userData as { gltfExtensions?: unknown }).gltfExtensions
  if (!extensions || typeof extensions !== 'object') return null
  const extension = (extensions as Record<string, unknown>)[KHR_GAUSSIAN_SPLATTING]
  return extension && typeof extension === 'object' && !Array.isArray(extension) ? extension as Record<string, unknown> : null
}

/** True for the fallback points of a splat primitive. */
export function isKhrSplatPoints(obj: THREE.Object3D): obj is THREE.Points {
  return obj instanceof THREE.Points && khrSplatExtensionOf(obj) !== null
}

/** Every splat primitive's fallback points under `root`, in scene order. */
export function khrSplatPointsIn(root: THREE.Object3D): THREE.Points[] {
  const found: THREE.Points[] = []
  root.traverse((obj) => {
    if (isKhrSplatPoints(obj)) found.push(obj)
  })
  return found
}

/** The extension's string values, checked: the ones the base extension defines, or why the primitive is refused. */
function checkExtension(extension: Record<string, unknown>): SplatColorSpace {
  const named = (key: string) => typeof extension[key] === 'string' ? extension[key] as string : undefined
  const kernel = named('kernel')
  if (kernel === undefined) throw new KhrSplatError('The splat has no kernel, which the extension requires.')
  if (kernel !== 'ellipse') throw new KhrSplatError(`The splat's kernel is "${kernel}"; this editor draws "ellipse" only.`)
  const colorSpace = named('colorSpace')
  if (colorSpace === undefined) throw new KhrSplatError('The splat has no colorSpace, which the extension requires.')
  if (colorSpace !== 'srgb_rec709_display' && colorSpace !== 'lin_rec709_display') {
    throw new KhrSplatError(`The splat's colorSpace is "${colorSpace}"; this editor draws srgb_rec709_display and lin_rec709_display.`)
  }
  const projection = named('projection')
  if (projection !== undefined && projection !== 'perspective') {
    throw new KhrSplatError(`The splat's projection is "${projection}"; this editor draws "perspective" only.`)
  }
  // sortingMethod is not checked: Spark sorts by camera distance, the base extension's one method, and the order splats
  // are blended in does not change where they are or what they look like enough to refuse a file for.
  return colorSpace
}

/** Extensions of this extension, by name: they may hold the data in a form this editor cannot read. */
function nestedExtensionNames(extension: Record<string, unknown>): string[] {
  const nested = extension['extensions']
  return nested && typeof nested === 'object' && !Array.isArray(nested) ? Object.keys(nested) : []
}

/**
 * Why what the glTF says about a splat primitive's data refuses it, or null. Neither draft that compresses a splat is
 * decoded here, so:
 *
 *  - a file that requires an extension nothing reads is refused (L-GSC's conformance: a loader without it MUST fail);
 *  - an attribute whose accessor holds no data is refused: GLTFLoader made zeros of it, and the data is in a payload
 *    this editor cannot read (SPZ_2 and L-GSC both leave their accessors without a buffer view);
 *  - points that name an extension of the extension, read without {@link khrSplatSourcePlugin}'s notes, are refused, as
 *    nothing says their accessors hold the data. With the notes, accessors that hold it are read as usual, which SPZ_2's
 *    conformance asks of a loader without SPZ.
 */
function sourceProblem(nested: readonly string[], source: KhrSplatSource | undefined): string | null {
  const cannotRead = (names: readonly string[]) => `${names.join(', ')}, which this editor cannot read`
  if (!source) return nested.length > 0 ? `The splat uses ${cannotRead(nested)}.` : null
  if (source.unreadRequired.length > 0) return `The file requires ${cannotRead(source.unreadRequired)}.`
  if (source.withoutData.length === 0) return null
  const where = nested.length > 0 ? ` It is held by ${cannotRead(nested)}.` : ' Another extension would have to supply it.'
  return `The splat's ${source.withoutData[0]} has no data in the file: its accessor has no buffer view.${where}`
}

/** One splat primitive's attributes, checked before any value is read: what each splat is read from. */
interface KhrSplatLayout {
  count: number
  position: SplatAttribute
  rotation: SplatAttribute
  scale: SplatAttribute
  opacity: SplatAttribute
  dc: SplatAttribute
  /** Degrees 1 to shDegree: every coefficient, in order. */
  sh: SplatAttribute[]
  shDegree: ShDegree
  colorSpace: SplatColorSpace
}

/**
 * Checks one splat primitive: its extension object, what the glTF says about its data, and its attributes by semantic.
 * Throws a {@link KhrSplatError} that says what is wrong when the primitive is not one the extension allows or this
 * editor can draw. The values are read one splat at a time afterwards ({@link readSplat}).
 */
function khrSplatLayout(attribute: SplatAttributes, extension: Record<string, unknown>, source: KhrSplatSource | undefined): KhrSplatLayout {
  const colorSpace = checkExtension(extension)
  const nested = nestedExtensionNames(extension)
  const refused = sourceProblem(nested, source)
  if (refused) throw new KhrSplatError(refused)
  const required = (semantic: string, itemSize: number): SplatAttribute => {
    const found = attribute(semantic)
    if (!found) {
      const hint = nested.length > 0 ? ` It uses ${nested.join(', ')}, which this editor cannot read.` : ''
      throw new KhrSplatError(`The splat has no ${semantic} attribute.${hint}`)
    }
    if (found.itemSize !== itemSize) {
      throw new KhrSplatError(`The splat's ${semantic} has ${found.itemSize} components; the extension gives it ${itemSize}.`)
    }
    return found
  }

  const position = required('POSITION', 3)
  const count = position.count
  const sameCount = (semantic: string, found: SplatAttribute): SplatAttribute => {
    if (found.count !== count) {
      throw new KhrSplatError(`The splat's ${semantic} holds ${found.count} values for ${count} splats; every attribute must hold one per splat.`)
    }
    return found
  }
  const rotation = sameCount(khrSemantic('ROTATION'), required(khrSemantic('ROTATION'), 4))
  const scale = sameCount(khrSemantic('SCALE'), required(khrSemantic('SCALE'), 3))
  const opacity = sameCount(khrSemantic('OPACITY'), required(khrSemantic('OPACITY'), 1))
  const dc = sameCount(shSemantic(0, 0), required(shSemantic(0, 0), 3))

  // Degrees 1 to 3 are all or nothing each, and a degree needs every lower one (README, "Attributes").
  const sh: SplatAttribute[] = []
  let shDegree: ShDegree = 0
  for (let degree = 1; degree <= 3; degree++) {
    const coefficients = Array.from({ length: COEFFICIENTS_PER_DEGREE[degree]! }, (_, coef) => attribute(shSemantic(degree, coef)))
    const present = coefficients.filter((found) => found !== undefined).length
    if (present === 0) continue
    if (present < coefficients.length) {
      throw new KhrSplatError(`The splat's SH degree ${degree} has ${present} of its ${coefficients.length} coefficients.`)
    }
    if (shDegree !== degree - 1) {
      throw new KhrSplatError(`The splat has SH degree ${degree} without degree ${degree - 1}.`)
    }
    coefficients.forEach((found, coef) => {
      const semantic = shSemantic(degree, coef)
      if (found!.itemSize !== 3) throw new KhrSplatError(`The splat's ${semantic} has ${found!.itemSize} components; the extension gives it 3.`)
      sh.push(sameCount(semantic, found!))
    })
    shDegree = degree as ShDegree
  }
  return { count, position, rotation, scale, opacity, dc, sh, shDegree, colorSpace }
}

/** One splat, read and checked, in float32 as {@link KhrSplatData} holds it: what a PLY row is written from. */
interface SplatRow {
  position: Float32Array
  rotation: Float32Array
  scale: Float32Array
  opacity: Float32Array
  sh0: Float32Array
  /** Degrees 1 to shDegree: each coefficient as r, g, b. */
  rest: Float32Array
}

function newSplatRow(restCount: number): SplatRow {
  return {
    position: new Float32Array(3),
    rotation: new Float32Array(4),
    scale: new Float32Array(3),
    opacity: new Float32Array(1),
    sh0: new Float32Array(3),
    rest: new Float32Array(restCount * 3),
  }
}

function finite(value: number, semantic: string, index: number): number {
  if (!Number.isFinite(value)) throw new KhrSplatError(`The splat's ${semantic} is not a number at splat ${index}.`)
  return value
}

/** Reads splat `i` of `layout` into `row`, checking every value against the extension's ranges. */
function readSplat(layout: KhrSplatLayout, i: number, row: SplatRow): void {
  const { position, rotation, scale, opacity, dc, sh } = layout
  row.position[0] = finite(position.getX(i), 'POSITION', i)
  row.position[1] = finite(position.getY(i), 'POSITION', i)
  row.position[2] = finite(position.getZ(i), 'POSITION', i)

  const qx = finite(rotation.getX(i), 'ROTATION', i)
  const qy = finite(rotation.getY(i), 'ROTATION', i)
  const qz = finite(rotation.getZ(i), 'ROTATION', i)
  const qw = finite(rotation.getW(i), 'ROTATION', i)
  const length = Math.hypot(qx, qy, qz, qw)
  if (length > 0) {
    row.rotation[0] = qx / length
    row.rotation[1] = qy / length
    row.rotation[2] = qz / length
    row.rotation[3] = qw / length
  } else {
    // A quaternion of length zero is the identity. The row is reused, so every component is set.
    row.rotation[0] = 0
    row.rotation[1] = 0
    row.rotation[2] = 0
    row.rotation[3] = 1
  }

  for (let axis = 0; axis < 3; axis++) {
    const value = finite(axis === 0 ? scale.getX(i) : axis === 1 ? scale.getY(i) : scale.getZ(i), 'SCALE', i)
    if (value < 0) throw new KhrSplatError(`The splat's SCALE is negative at splat ${i}; the extension's scales are 0 or more.`)
    row.scale[axis] = value
  }

  const alpha = finite(opacity.getX(i), 'OPACITY', i)
  if (alpha < 0 || alpha > 1) throw new KhrSplatError(`The splat's OPACITY is ${alpha} at splat ${i}; the extension's opacities are 0 to 1.`)
  row.opacity[0] = alpha

  row.sh0[0] = finite(dc.getX(i), 'SH_DEGREE_0_COEF_0', i)
  row.sh0[1] = finite(dc.getY(i), 'SH_DEGREE_0_COEF_0', i)
  row.sh0[2] = finite(dc.getZ(i), 'SH_DEGREE_0_COEF_0', i)

  for (let k = 0; k < sh.length; k++) {
    const found = sh[k]!
    row.rest[k * 3] = finite(found.getX(i), 'SH', i)
    row.rest[k * 3 + 1] = finite(found.getY(i), 'SH', i)
    row.rest[k * 3 + 2] = finite(found.getZ(i), 'SH', i)
  }
}

/**
 * Reads one splat primitive: its attributes by semantic and its extension object, and what the glTF says about its data
 * when that is known ({@link khrSplatSourceOf}). Throws a {@link KhrSplatError} that says what is wrong when the
 * primitive is not one the extension allows or this editor can draw.
 */
export function readKhrSplat(attribute: SplatAttributes, extension: Record<string, unknown>, source?: KhrSplatSource): KhrSplatData {
  const layout = khrSplatLayout(attribute, extension, source)
  const { count } = layout
  const restCount = layout.sh.length
  const data: KhrSplatData = {
    count,
    positions: new Float32Array(count * 3),
    rotations: new Float32Array(count * 4),
    scales: new Float32Array(count * 3),
    opacities: new Float32Array(count),
    sh0: new Float32Array(count * 3),
    shDegree: layout.shDegree,
    shRest: new Float32Array(count * restCount * 3),
    colorSpace: layout.colorSpace,
  }
  const row = newSplatRow(restCount)
  for (let i = 0; i < count; i++) {
    readSplat(layout, i, row)
    data.positions.set(row.position, i * 3)
    data.rotations.set(row.rotation, i * 4)
    data.scales.set(row.scale, i * 3)
    data.opacities[i] = row.opacity[0]!
    data.sh0.set(row.sh0, i * 3)
    data.shRest.set(row.rest, i * restCount * 3)
  }
  return data
}

/** The three things a splat's points are read from: their attributes by semantic, the extension object and the glTF's notes. */
function splatOfPoints(points: THREE.Points): [SplatAttributes, Record<string, unknown>, KhrSplatSource | undefined] {
  const extension = khrSplatExtensionOf(points)
  if (!extension) throw new KhrSplatError('These points are not a KHR_gaussian_splatting primitive.')
  const attributes = points.geometry.attributes as Record<string, SplatAttribute | undefined>
  // GLTFLoader lower-cases the names it does not know. The glTF spelling is tried too, for a loader that keeps it.
  return [(semantic) => attributes[threeAttributeName(semantic)] ?? attributes[semantic], extension, splatSources.get(points)]
}

/** Reads the splat primitive GLTFLoader loaded as `points` ({@link readKhrSplat}). */
export function readKhrSplatPoints(points: THREE.Points): KhrSplatData {
  return readKhrSplat(...splatOfPoints(points))
}

/** The highest SH degree whose first coefficient `points` carry: enough to size a splat before any value is read. */
export function khrSplatShDegreeOf(points: THREE.Points): ShDegree {
  const attributes = points.geometry.attributes as Record<string, unknown>
  let degree: ShDegree = 0
  for (let l = 1; l <= 3; l++) {
    const semantic = shSemantic(l, 0)
    if (attributes[threeAttributeName(semantic)] !== undefined || attributes[semantic] !== undefined) degree = l as ShDegree
  }
  return degree
}

/** The sRGB encoding of a linear value (IEC 61966-2-1), continued past 1 for colours brighter than white. */
export function linearToSrgb(value: number): number {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055
}

/** The slope of {@link linearToSrgb} at `value`, which scales a small change in a linear colour to the sRGB change. */
export function linearToSrgbSlope(value: number): number {
  return value <= 0.0031308 ? 12.92 : (1.055 / 2.4) * Math.pow(value, 1 / 2.4 - 1)
}

/** The natural log Spark exponentiates back to `scale`; zero is Spark's own zero. */
function plyLogScale(scale: number): number {
  return scale > 0 ? Math.max(Math.log(scale), LN_SCALE_ZERO) : LN_SCALE_ZERO
}

/** The logit Spark's sigmoid turns back into `opacity`, kept finite at 0 and 1. */
function plyLogit(opacity: number): number {
  const p = Math.min(Math.max(opacity, OPACITY_MARGIN), 1 - OPACITY_MARGIN)
  return Math.log(p / (1 - p))
}

/** The coefficients degrees 1 to `degree` carry per colour channel: 0, 3, 8 or 15. */
export function restCoefficients(degree: ShDegree): number {
  let total = 0
  for (let l = 1; l <= degree; l++) total += COEFFICIENTS_PER_DEGREE[l]!
  return total
}

/**
 * A binary little-endian 3DGS PLY of `count` splats as Spark's PLY reader reads it, the colours in sRGB: its bytes, a
 * fresh ArrayBuffer of exactly the file (Spark's reader takes `fileBytes.buffer` from offset 0), and a writer for row `i`.
 */
function newSparkPly(count: number, rest: number, colorSpace: SplatColorSpace): { buffer: ArrayBuffer; write(i: number, row: SplatRow): void } {
  const properties = [
    'x', 'y', 'z',
    'f_dc_0', 'f_dc_1', 'f_dc_2',
    ...Array.from({ length: rest * 3 }, (_, index) => `f_rest_${index}`),
    'opacity',
    'scale_0', 'scale_1', 'scale_2',
    'rot_0', 'rot_1', 'rot_2', 'rot_3',
  ]
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    `comment ${KHR_GAUSSIAN_SPLATTING} primitive, ${colorSpace}, written for Spark by the Companion Scan editor`,
    `element vertex ${count}`,
    ...properties.map((name) => `property float ${name}`),
    'end_header',
    '',
  ].join('\n')
  const headerBytes = new TextEncoder().encode(header)
  const stride = properties.length * 4
  const buffer = new ArrayBuffer(headerBytes.length + count * stride)
  new Uint8Array(buffer).set(headerBytes)
  const view = new DataView(buffer, headerBytes.length)
  const linear = colorSpace === 'lin_rec709_display'
  const fdc = [0, 0, 0]
  const slope = [1, 1, 1]

  return {
    buffer,
    write(i, row) {
      let offset = i * stride
      const put = (value: number) => {
        view.setFloat32(offset, value, true)
        offset += 4
      }
      put(row.position[0]!)
      put(row.position[1]!)
      put(row.position[2]!)

      for (let c = 0; c < 3; c++) {
        const raw = row.sh0[c]!
        if (linear) {
          // Negative colours are clamped to 0 before blending (README, "Composition"), so the curve is read from 0.
          const colour = Math.max(raw * SH_C0 + 0.5, 0)
          fdc[c] = (linearToSrgb(colour) - 0.5) / SH_C0
          slope[c] = linearToSrgbSlope(colour)
        } else {
          fdc[c] = raw
        }
      }
      put(fdc[0]!)
      put(fdc[1]!)
      put(fdc[2]!)

      // f_rest: every coefficient's red, then every green, then every blue.
      for (let c = 0; c < 3; c++) {
        for (let k = 0; k < rest; k++) put(row.rest[k * 3 + c]! * (linear ? slope[c]! : 1))
      }

      put(plyLogit(row.opacity[0]!))
      put(plyLogScale(row.scale[0]!))
      put(plyLogScale(row.scale[1]!))
      put(plyLogScale(row.scale[2]!))
      // rot_0 is W.
      put(row.rotation[3]!)
      put(row.rotation[0]!)
      put(row.rotation[1]!)
      put(row.rotation[2]!)
    },
  }
}

/** The bytes of a binary little-endian 3DGS PLY that holds `data` as Spark's PLY reader reads it, the colours in sRGB. */
export function sparkPlyBytes(data: KhrSplatData): ArrayBuffer {
  const rest = restCoefficients(data.shDegree)
  const ply = newSparkPly(data.count, rest, data.colorSpace)
  const row = newSplatRow(rest)
  for (let i = 0; i < data.count; i++) {
    row.position.set(data.positions.subarray(i * 3, i * 3 + 3))
    row.rotation.set(data.rotations.subarray(i * 4, i * 4 + 4))
    row.scale.set(data.scales.subarray(i * 3, i * 3 + 3))
    row.opacity[0] = data.opacities[i]!
    row.sh0.set(data.sh0.subarray(i * 3, i * 3 + 3))
    row.rest.set(data.shRest.subarray(i * rest * 3, (i + 1) * rest * 3))
    ply.write(i, row)
  }
  return ply.buffer
}

/** A splat primitive's PLY for Spark ({@link khrSplatPly}), with what a row says about it. */
export interface KhrSplatPly {
  bytes: ArrayBuffer
  count: number
  shDegree: ShDegree
  colorSpace: SplatColorSpace
}

/**
 * The PLY Spark reads for the splat primitive GLTFLoader loaded as `points`: the same bytes as
 * `sparkPlyBytes(readKhrSplatPoints(points))`, written straight from the attributes one splat at a time. No array the
 * size of the splat is made besides the PLY, so drawing one holds the file's arrays and the PLY, not the KHR arrays too.
 */
export function khrSplatPly(points: THREE.Points): KhrSplatPly {
  const layout = khrSplatLayout(...splatOfPoints(points))
  const rest = layout.sh.length
  const ply = newSparkPly(layout.count, rest, layout.colorSpace)
  const row = newSplatRow(rest)
  for (let i = 0; i < layout.count; i++) {
    readSplat(layout, i, row)
    ply.write(i, row)
  }
  return { bytes: ply.buffer, count: layout.count, shDegree: layout.shDegree, colorSpace: layout.colorSpace }
}

/**
 * The transform from `root` (the glTF scene GLTFLoader returned) down to `node`: the TRS a SplatMesh takes to draw the
 * node's splats where the node is, when the mesh hangs where `root` would. Refused when it mirrors or flattens the
 * splats, which the extension leaves undefined (README, "Node transform"). With no `root`, every node above `node` counts:
 * the transform a splat put in the node's place is drawn with.
 */
export function splatTransformFrom(node: THREE.Object3D, root: THREE.Object3D | null = null): THREE.Matrix4 {
  const chain: THREE.Object3D[] = []
  for (let current: THREE.Object3D | null = node; current && current !== root; current = current.parent) chain.push(current)
  const matrix = new THREE.Matrix4()
  for (let i = chain.length - 1; i >= 0; i--) {
    const step = chain[i]!
    step.updateMatrix()
    matrix.multiply(step.matrix)
  }
  const determinant = matrix.determinant()
  if (!Number.isFinite(determinant) || determinant <= 0) {
    throw new KhrSplatError('The splat node\'s transform mirrors or flattens it, which the extension leaves undefined.')
  }
  return matrix
}

/** Gives `target` the TRS of `matrix`. */
export function applySplatTransform(target: THREE.Object3D, matrix: THREE.Matrix4): void {
  matrix.decompose(target.position, target.quaternion, target.scale)
  target.updateMatrix()
}

/**
 * Puts `mesh` where the fallback `points` are: their parent, their TRS and their userData (the layer record GLTFLoader
 * kept from the node's extras). The points leave the scene and their geometry is freed, its arrays too: Spark holds its
 * own copy of the splat, and a caller that keeps the points object would otherwise keep the arrays alive. Their material
 * is left alone: GLTFLoader may share one points material between primitives.
 */
export function replaceWithSplat(points: THREE.Points, mesh: THREE.Object3D): void {
  const parent = points.parent
  mesh.position.copy(points.position)
  mesh.quaternion.copy(points.quaternion)
  mesh.scale.copy(points.scale)
  mesh.userData = { ...points.userData, ...mesh.userData }
  if (parent) {
    parent.add(mesh)
    parent.remove(points)
  }
  points.geometry.dispose()
  points.geometry = new THREE.BufferGeometry()
}

/** What {@link splatsFromGltf} needs of ./splat-viewer.ts's loadSplat: a splat from a file's bytes. */
export type SplatFromBytes<T extends { label: string; mesh: THREE.Object3D }> = (source: { kind: 'file'; fileBytes: ArrayBuffer; fileName: string }) => Promise<T>

/**
 * A splat for every KHR_gaussian_splatting primitive in a loaded glTF scene, each placed where its node is relative to
 * `root` (the Splat tools loader puts them beside the scans), with its colour space for its row. `label` names them, with
 * the node's name after it when there is more than one. A file with none is refused; on any failure the splats already
 * made are freed by `dispose`.
 */
export async function splatsFromGltf<T extends { label: string; mesh: THREE.Object3D }>(
  root: THREE.Object3D,
  label: string,
  load: SplatFromBytes<T>,
  dispose: (loaded: T) => void,
): Promise<Array<{ splat: T; colorSpace: SplatColorSpace }>> {
  const primitives = khrSplatPointsIn(root)
  if (primitives.length === 0) throw new KhrSplatError(`${label} has no ${KHR_GAUSSIAN_SPLATTING} primitive.`)
  const made: Array<{ splat: T; colorSpace: SplatColorSpace }> = []
  try {
    for (const points of primitives) {
      const matrix = splatTransformFrom(points, root)
      const nodeName = (points.userData as { name?: unknown }).name
      const name = primitives.length > 1 ? `${label} · ${typeof nodeName === 'string' ? nodeName : points.name}` : label
      const ply = khrSplatPly(points)
      const loaded = await load({ kind: 'file', fileBytes: ply.bytes, fileName: `${name}.ply` })
      applySplatTransform(loaded.mesh, matrix)
      loaded.label = name
      made.push({ splat: loaded, colorSpace: ply.colorSpace })
    }
  } catch (error) {
    for (const { splat } of made) dispose(splat)
    throw error
  }
  return made
}
