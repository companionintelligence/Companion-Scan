/**
 * The splat layer: splat-transform's GLB of a trained splat, made into `<base>.splat.glb` (src/shared/scan-layers.ts).
 *
 * splat-transform 2.7.1 writes a valid KHR_gaussian_splatting GLB, and three things in it are not yet the layer:
 *
 *  - Where it sits. Its PLY readers tag every splat with the PLY convention (`Transform.PLY`, a half turn about Z) and
 *    its GLB writer converts to identity, so the GLB's coordinates are the PLY's turned half a turn about Z. The layer's
 *    node carries the turn from there to the scan frame as TRS: {@link splatLayerPlacement}.
 *  - Its COLOR_0. splat-transform fills it with (SH DC · 0.2821 + 0.5) · 255 as stored bytes, which is display sRGB
 *    (`colorSpace: srgb_rec709_display`), while glTF's COLOR_0 is linear. The layer's is decoded from the SH DC
 *    coefficient itself, in float, with opacity in alpha, as the spec asks of a fallback colour.
 *  - Its rotations. splat-transform reorders the PLY's quaternions to xyzw and does not normalize them; the spec says
 *    unit quaternions, so the layer's are.
 *
 * Nothing else is touched: positions, scales, opacities and every SH coefficient are splat-transform's bytes.
 */
import { Accessor, Document, NodeIO, VertexLayout, type Node, type Primitive } from '@gltf-transform/core'
import * as fs from 'node:fs/promises'
import {
  KHR_GAUSSIAN_SPLATTING,
  KHRGaussianSplatting,
  SCAN_GLTF_EXTENSIONS,
  SPLAT_ATTRIBUTE_PREFIX,
  type GaussianSplatting,
} from './khr_gaussian_splatting.ts'
import { LAYERS_HIDDEN_BY_DEFAULT } from '../../src/world/layers.ts'
import { LAYER_NODE_NAMES, isScanLayerRecord, layerFileName, scanFileBase, type ScanLayerRecord, type ScanLayerSource } from '../../src/shared/scan-layers.ts'
import type { SplatAlignManifest } from '../../src/world/types.ts'
import { changeLayerFile, upsertScanLayer, writeFileAtomically } from './scan_layers.ts'
import { splatPoseFrame, type SplatTrainFacts } from '../../src/world/splat-frame.ts'

/** The constant that turns a degree-0 SH coefficient into a colour: c = SH00 · C0 + 0.5. */
export const SH_C0 = 0.28209479177387814

/**
 * Where the splat's coordinates sit relative to the scan.
 *
 *  - `capture`: the trainer worked in the capture's own frame (SplatKit), so the GLB is the scan frame already.
 *  - `aligned`: a splat-align fit placed the trainer's frame in the Place; the scan's calibration takes it back to the
 *    scan frame.
 *  - `unaligned`: nothing places it. The node shows the PLY's own coordinates, as the editor draws an unaligned splat
 *    under its scan, and the record says so.
 */
export type SplatPlacementState = 'capture' | 'aligned' | 'unaligned'

export interface SplatPlacement {
  state: SplatPlacementState
  /** GLB coordinates → scan frame, row-major 4×4 (translation at 3, 7, 11). */
  matrix: number[]
  /** Why a fit on disk was not used, when one was not. */
  note?: string
  /** The alignment's residual, metres, when it was used. */
  residualM?: number
}

/** A node's translation, rotation (xyzw) and uniform scale. */
export interface LayerTrs {
  translation: [number, number, number]
  rotation: [number, number, number, number]
  scale: [number, number, number]
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/** Half a turn about Z: the PLY convention splat-transform's GLB writer undoes. Its own inverse. */
const HALF_TURN_Z = [-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

export interface SplatPlacementInput {
  /** The splat-train manifest's `tool`: `splatkit` trains in the capture frame. */
  trainTool?: string | null
  /** The splat-train manifest, which says which frame the splat was posed in (src/world/splat-frame.ts). */
  train?: SplatTrainFacts | null
  align?: Pick<SplatAlignManifest, 'status' | 'projectTransform' | 'residualM' | 'sessionToProject'> | null
  /** The scan's calibration from its sidecar, for an alignment run before the manifest recorded the one it used. */
  calibration?: { sessionToProject?: unknown } | null
}

/**
 * The transform from splat-transform's GLB coordinates to the scan frame.
 *
 * For an aligned splat: splat-align's `projectTransform` P (row-major) takes the trainer's frame to the Place, and the
 * scan's `sessionToProject` S (column-major) takes the scan frame there too, so the trainer's frame reaches the scan
 * frame by S⁻¹ · P, and the GLB's coordinates by S⁻¹ · P · Rz(π). A splat-align run records the S it fitted through
 * (`sessionToProject` in its manifest); one from before that is read with the scan's current calibration.
 */
export function splatLayerPlacement(input: SplatPlacementInput): SplatPlacement {
  if (input.trainTool === 'splatkit') return { state: 'capture', matrix: [...IDENTITY] }
  const align = input.align
  // A splat posed by the phone is in the scan's frame already, so the editor draws it as it stands and a fit left from
  // an earlier solver-posed run does not move it (the editor's rule, src/viewer/splat-layer.ts).
  const frame = splatPoseFrame(input.train ?? {}, align)
  if (frame === 'capture' || frame === 'mixed') return { state: 'capture', matrix: [...HALF_TURN_Z] }
  if (align?.status === 'ok' && isMatrix16(align.projectTransform)) {
    const fromCalibration = input.calibration?.sessionToProject
    const s2p = isMatrix16(align.sessionToProject) ? align.sessionToProject : isMatrix16(fromCalibration) ? fromCalibration : null
    if (!s2p) return unaligned('the alignment has no scan calibration to take the splat from the Place to the scan frame')
    const sceneFromPlace = invertAffine(transpose(s2p))
    if (!sceneFromPlace) return unaligned("the scan calibration's sessionToProject cannot be inverted")
    const matrix = multiply(multiply(sceneFromPlace, align.projectTransform), HALF_TURN_Z)
    if (!decomposeSimilarity(matrix)) return unaligned('the alignment does not reduce to a rotation, a uniform scale and a move')
    return { state: 'aligned', matrix, ...(typeof align.residualM === 'number' ? { residualM: align.residualM } : {}) }
  }
  return unaligned()
}

function unaligned(note?: string): SplatPlacement {
  return { state: 'unaligned', matrix: [...HALF_TURN_Z], ...(note ? { note } : {}) }
}

/**
 * A row-major similarity as TRS, or null when it is not one: a mirror, a shear or an uneven scale cannot be a node's
 * TRS, and the spec asks that a splat's node transform decompose into one with a positive scale.
 */
export function decomposeSimilarity(m: number[]): LayerTrs | null {
  if (!isMatrix16(m) || Math.abs(m[12]) > 1e-9 || Math.abs(m[13]) > 1e-9 || Math.abs(m[14]) > 1e-9 || Math.abs(m[15] - 1) > 1e-9) return null
  const col = (c: number) => [m[c], m[4 + c], m[8 + c]]
  const cols = [col(0), col(1), col(2)]
  const norms = cols.map((v) => Math.hypot(v[0], v[1], v[2]))
  const s = (norms[0] + norms[1] + norms[2]) / 3
  if (!(s > 1e-9) || norms.some((n) => Math.abs(n - s) > 1e-6 * Math.max(1, s))) return null
  const r = cols.map((v) => v.map((x) => x / s))
  // Columns orthogonal, and right-handed: a reflection is not a rotation.
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  if (Math.abs(dot(r[0], r[1])) > 1e-6 || Math.abs(dot(r[0], r[2])) > 1e-6 || Math.abs(dot(r[1], r[2])) > 1e-6) return null
  const det = r[0][0] * (r[1][1] * r[2][2] - r[2][1] * r[1][2])
    - r[1][0] * (r[0][1] * r[2][2] - r[2][1] * r[0][2])
    + r[2][0] * (r[0][1] * r[1][2] - r[1][1] * r[0][2])
  if (!(det > 0)) return null
  // r[c][row]: column c of the rotation.
  const m00 = r[0][0], m01 = r[1][0], m02 = r[2][0]
  const m10 = r[0][1], m11 = r[1][1], m12 = r[2][1]
  const m20 = r[0][2], m21 = r[1][2], m22 = r[2][2]
  let x: number, y: number, z: number, w: number
  const trace = m00 + m11 + m22
  if (trace > 0) {
    const k = 0.5 / Math.sqrt(trace + 1)
    w = 0.25 / k
    x = (m21 - m12) * k
    y = (m02 - m20) * k
    z = (m10 - m01) * k
  } else if (m00 > m11 && m00 > m22) {
    const k = 2 * Math.sqrt(1 + m00 - m11 - m22)
    w = (m21 - m12) / k
    x = 0.25 * k
    y = (m01 + m10) / k
    z = (m02 + m20) / k
  } else if (m11 > m22) {
    const k = 2 * Math.sqrt(1 + m11 - m00 - m22)
    w = (m02 - m20) / k
    x = (m01 + m10) / k
    y = 0.25 * k
    z = (m12 + m21) / k
  } else {
    const k = 2 * Math.sqrt(1 + m22 - m00 - m11)
    w = (m10 - m01) / k
    x = (m02 + m20) / k
    y = (m12 + m21) / k
    z = 0.25 * k
  }
  const n = Math.hypot(x, y, z, w)
  return {
    translation: [m[3], m[7], m[11]],
    rotation: [x / n, y / n, z / n, w / n],
    scale: [s, s, s],
  }
}

export interface SplatLayerBuild {
  /** The scan's file name, `<base>.glb`. */
  scanFile: string
  /** The layer file's name, `<base>.splat.glb`. */
  file: string
  placement: SplatPlacement
  producer: string
  createdAt: string
  /** What made the layer, the record's `source.job`: `splat-finish` unless said. */
  job?: ScanLayerSource['job']
  /** What the record's `source` adds to `{ job }`. */
  source: Record<string, unknown>
}

/**
 * Turns splat-transform's GLB into the layer file. Throws when the input holds no single KHR_gaussian_splatting
 * primitive, or a placement that is not a similarity.
 */
export async function buildSplatLayerGlb(raw: Uint8Array, build: SplatLayerBuild): Promise<{ bytes: Uint8Array; record: ScanLayerRecord }> {
  if (!decomposeSimilarity(build.placement.matrix)) throw new Error('the splat placement is not a rotation, a uniform scale and a move')
  const doc = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).readBinary(raw)
  return splatLayerFromDocument(doc, build)
}

/**
 * The layer file from a document that holds one KHR_gaussian_splatting primitive. Both a splat-finish (splat-transform's
 * GLB, read by {@link buildSplatLayerGlb}) and a splat sent from a device (./device_splat.ts, which builds the document
 * from SplatKit's PLY) go through here, so the two make the same file. Changes `doc`. Throws as
 * {@link buildSplatLayerGlb} does.
 */
export async function splatLayerFromDocument(doc: Document, build: SplatLayerBuild): Promise<{ bytes: Uint8Array; record: ScanLayerRecord }> {
  // A mirror, a shear or an uneven scale cannot be a node's TRS, and is refused before anything is changed.
  const trs = decomposeSimilarity(build.placement.matrix)
  if (!trs) throw new Error('the splat placement is not a rotation, a uniform scale and a move')
  const prims = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives())
    .filter((prim) => prim.getExtension(KHR_GAUSSIAN_SPLATTING) !== null)
  if (prims.length !== 1) throw new Error(`expected one ${KHR_GAUSSIAN_SPLATTING} primitive, found ${prims.length}`)
  const prim = prims[0]
  const position = prim.getAttribute('POSITION')
  if (!position) throw new Error('the splat has no POSITION')
  const count = position.getCount()

  normalizeRotations(prim)
  setLinearFallbackColour(doc, prim)

  const name = LAYER_NODE_NAMES['gaussian-splat']
  const mesh = doc.getRoot().listMeshes().find((candidate) => candidate.listPrimitives().includes(prim))!
  mesh.setName(name)
  const record: ScanLayerRecord = {
    id: name,
    type: 'gaussian-splat',
    layerType: 'splat',
    label: 'Gaussian splat',
    visibleByDefault: !LAYERS_HIDDEN_BY_DEFAULT.has('splat'),
    // Its own GLB, not the scan's.
    encodedInGlb: false,
    file: build.file,
    node: name,
    encoding: 'KHR_gaussian_splatting',
    frame: 'scan',
    units: 'm',
    producer: build.producer,
    count,
    createdAt: build.createdAt,
    source: { job: build.job ?? 'splat-finish', ...build.source, ...placementSource(build.placement) },
  }

  // One node carries the splat, at the scene root, whatever splat-transform named it.
  const holders = doc.getRoot().listNodes().filter((node) => node.getMesh() === mesh)
  let node: Node
  if (holders.length === 1 && !holders[0].getParentNode()) node = holders[0]
  else {
    for (const holder of holders) holder.setMesh(null)
    node = doc.createNode()
    const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0] ?? doc.createScene()
    scene.addChild(node)
    node.setMesh(mesh)
  }
  node.setName(name)
    .setTranslation(trs.translation)
    .setRotation(trs.rotation)
    .setScale(trs.scale)
    .setExtras({ ...node.getExtras(), layer: record })
  if (!doc.getRoot().getDefaultScene()) doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0] ?? null)

  // Used, never required: a viewer without the extension draws the COLOR_0 points.
  doc.createExtension(KHRGaussianSplatting).setRequired(false)
  const bytes = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).setVertexLayout(VertexLayout.SEPARATE).writeBinary(doc)
  return { bytes, record }
}

/** The keys of a layer record's `source` that {@link placementSource} writes. */
const PLACEMENT_SOURCE_KEYS = ['placement', 'placementNote', 'alignResidualM'] as const

/** Whether two TRS components hold the same numbers: a node's own, as read back, against a decomposition's. */
function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

/** What a layer record's `source` says about its placement. */
function placementSource(placement: SplatPlacement): Record<string, unknown> {
  return {
    placement: placement.state,
    ...(placement.note ? { placementNote: placement.note } : {}),
    ...(placement.residualM !== undefined ? { alignResidualM: placement.residualM } : {}),
  }
}

/**
 * The placement of a scan's splat from what is on disk beside it: the splat-train manifest says which trainer made
 * it, the splat-align manifest where the fit put it, and the scan's sidecar the calibration an older fit used.
 */
export async function splatPlacementForScan(scansDir: string, scanFile: string, sidecarPath: string): Promise<{ placement: SplatPlacement; trainTool: string | null }> {
  const base = scanFileBase(scanFile)
  const train = await readJsonObject(`${scansDir}/${base}.splat-train.manifest.json`)
  const align = await readJsonObject(`${scansDir}/${base}.splat-align.manifest.json`)
  const sidecar = await readJsonObject(sidecarPath)
  const trainTool = typeof train?.['tool'] === 'string' ? train['tool'] : null
  const calibration = sidecar?.['calibration']
  return {
    trainTool,
    placement: splatLayerPlacement({
      trainTool,
      train: train as SplatTrainFacts | null,
      align: align as SplatPlacementInput['align'],
      calibration: calibration && typeof calibration === 'object' ? calibration as { sessionToProject?: unknown } : null,
    }),
  }
}

/**
 * Moves an existing splat layer to `placement`: a splat-align that finishes after splat-finish changes where the
 * splat belongs, and only the node's TRS says that (the gaussians are splat-transform's coordinates, untouched).
 *
 * The moved layer is the same layer, so its record keeps its id and createdAt, and it gets `updatedAt`: an editor that
 * has the splat drawn sees a record that differs and loads the file again, where an unchanged record would leave the
 * splat drawn where it was (src/shared/scan-layers.ts). A placement that changes neither the TRS nor what the record
 * says about it rewrites nothing and keeps the record as it was. Returns the layer's record, or null when the scan has
 * no splat layer to move.
 *
 * Only a splat-finish's layer is moved. A splat sent from a device (./device_splat.ts) was not trained from the PLY the
 * fit was made for, so the fit says nothing about where it belongs: it is left where it is, and its record returned.
 *
 * The read, the move and the write are one turn of the layer file's writers (./scan_layers.ts changeLayerFile). A
 * device's splat sent while the layer is moved is written after the move, and one written before it is what this reads,
 * and leaves alone: a move never writes back a layer that another writer has replaced meanwhile.
 */
export async function placeSplatLayer(
  scansDir: string,
  scanFile: string,
  placement: SplatPlacement,
  updatedAt = new Date().toISOString(),
  /** For tests: awaited between the read of the layer and its write, where another writer would otherwise land. */
  afterRead?: () => Promise<void>,
): Promise<ScanLayerRecord | null> {
  const trs = decomposeSimilarity(placement.matrix)
  if (!trs) return null
  const path = `${scansDir}/${layerFileName(scanFile, 'gaussian-splat')}`
  return changeLayerFile(path, async () => {
    let raw: Uint8Array
    try {
      raw = await fs.readFile(path)
    } catch {
      return null
    }
    await afterRead?.()
    const doc = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).readBinary(raw)
    const node = doc.getRoot().listNodes().find((candidate) => candidate.getName() === LAYER_NODE_NAMES['gaussian-splat'])
    const previous = node?.getExtras()['layer']
    if (!node || !isScanLayerRecord(previous)) return null
    if (previous.source.job !== 'splat-finish') return previous
    const { placement: _state, placementNote: _note, alignResidualM: _residual, ...kept } = previous.source
    const source: ScanLayerSource = { ...kept, job: previous.source.job, ...placementSource(placement) }
    const sameTrs = sameNumbers(node.getTranslation(), trs.translation) && sameNumbers(node.getRotation(), trs.rotation)
      && sameNumbers(node.getScale(), trs.scale)
    const samePlacement = PLACEMENT_SOURCE_KEYS.every((key) => source[key] === previous.source[key])
    if (sameTrs && samePlacement) return previous
    const record: ScanLayerRecord = { ...previous, updatedAt, source }
    node.setTranslation(trs.translation).setRotation(trs.rotation).setScale(trs.scale).setExtras({ ...node.getExtras(), layer: record })
    doc.createExtension(KHRGaussianSplatting).setRequired(false)
    const bytes = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).setVertexLayout(VertexLayout.SEPARATE).writeBinary(doc)
    await writeFileAtomically(path, bytes)
    await upsertScanLayer(scansDir, scanFile, record)
    return record
  })
}

async function readJsonObject(path: string): Promise<Record<string, unknown> | null> {
  try {
    const value = JSON.parse(await fs.readFile(path, 'utf8')) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

function normalizeRotations(prim: Primitive): void {
  const rotation = prim.getAttribute(`${SPLAT_ATTRIBUTE_PREFIX}ROTATION`)
  const array = rotation?.getArray()
  // Normalized integer encodings are left as they are: renormalizing in their precision would move them, not fix them.
  if (!rotation || !(array instanceof Float32Array)) return
  for (let i = 0; i < array.length; i += 4) {
    const n = Math.hypot(array[i], array[i + 1], array[i + 2], array[i + 3])
    if (n > 0) for (let k = 0; k < 4; k++) array[i + k] /= n
    else { array[i] = 0; array[i + 1] = 0; array[i + 2] = 0; array[i + 3] = 1 }
  }
  rotation.setArray(array)
}

/** sRGB to linear, the IEC 61966-2-1 curve. */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

/** Its inverse, for a file that holds sRGB bytes. */
export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

function setLinearFallbackColour(doc: Document, prim: Primitive): void {
  const dc = prim.getAttribute(`${SPLAT_ATTRIBUTE_PREFIX}SH_DEGREE_0_COEF_0`)
  if (!dc) throw new Error(`the splat has no ${SPLAT_ATTRIBUTE_PREFIX}SH_DEGREE_0_COEF_0`)
  const opacity = prim.getAttribute(`${SPLAT_ATTRIBUTE_PREFIX}OPACITY`)
  const definition = prim.getExtension<GaussianSplatting>(KHR_GAUSSIAN_SPLATTING)?.getDefinition() ?? {}
  const displaySrgb = definition['colorSpace'] !== 'lin_rec709_display'
  const count = dc.getCount()
  const out = new Float32Array(count * 4)
  const sh: number[] = [0, 0, 0]
  const alpha: number[] = [1]
  for (let i = 0; i < count; i++) {
    dc.getElement(i, sh)
    for (let c = 0; c < 3; c++) {
      const display = Math.min(1, Math.max(0, sh[c] * SH_C0 + 0.5))
      out[i * 4 + c] = displaySrgb ? srgbToLinear(display) : display
    }
    // getElement reads a normalized accessor as 0..1, which is what the spec stores opacity as.
    if (opacity) opacity.getElement(i, alpha)
    out[i * 4 + 3] = opacity ? Math.min(1, Math.max(0, alpha[0])) : 1
  }
  const previous = prim.getAttribute('COLOR_0')
  const buffer = dc.getBuffer() ?? doc.getRoot().listBuffers()[0] ?? doc.createBuffer()
  prim.setAttribute('COLOR_0', doc.createAccessor('COLOR_0').setType(Accessor.Type.VEC4).setArray(out).setBuffer(buffer))
  if (previous && previous.listParents().every((parent) => parent === doc.getRoot())) previous.dispose()
}

function isMatrix16(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 16 && value.every((v) => typeof v === 'number' && Number.isFinite(v))
}

function transpose(m: number[]): number[] {
  const out = new Array<number>(16)
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[r * 4 + c] = m[c * 4 + r]
  return out
}

function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(16).fill(0)
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[r * 4 + k] * b[k * 4 + c]
      out[r * 4 + c] = sum
    }
  }
  return out
}

/** Inverse of a row-major affine 4×4 (last row 0 0 0 1), or null when its 3×3 is singular. */
function invertAffine(m: number[]): number[] | null {
  const [a, b, c, , d, e, f, , g, h, i] = m
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g
  const det = a * A + b * B + c * C
  if (!(Math.abs(det) > 1e-12)) return null
  const inv3 = [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
  ]
  const t = [m[3], m[7], m[11]]
  const out = [
    inv3[0], inv3[1], inv3[2], 0,
    inv3[3], inv3[4], inv3[5], 0,
    inv3[6], inv3[7], inv3[8], 0,
    0, 0, 0, 1,
  ]
  for (let r = 0; r < 3; r++) out[r * 4 + 3] = -(inv3[r * 3] * t[0] + inv3[r * 3 + 1] * t[1] + inv3[r * 3 + 2] * t[2])
  return out
}
