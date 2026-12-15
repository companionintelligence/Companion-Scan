/** Reference data for an Unsplat rebuild. All transforms are scan-local, row-major, with +Y up before Blender. */
import * as fs from 'node:fs/promises'
import { parseDetectObjects } from '../../src/world/detect-objects.ts'
import { asScaleKind, scaleKindOfScan, type ScaleKind } from '../../src/world/scale-mode.ts'
import { splatPoseFrame, type SplatTrainFacts } from '../../src/world/splat-frame.ts'
import type { ObjectBox, Quat, SplatAlignManifest, Vec3 } from '../../src/world/types.ts'
import { calibrationScaleFromMeta } from '../calibration_fields.ts'
import { isNotFound } from '../fs_util.ts'
import { decomposeSimilarity } from '../layers/splat_layer.ts'
import { parsePlyHeader, plyShDegree, SPLAT_PLY_PROPERTIES } from '../splat/splat_ply_stats.ts'
import { MEASURED_BOX_BASES, readSidecarDetections } from '../world/sidecar_detections.ts'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const SPLATKIT_TO_SCAN = [-1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const MAX_BOXES = 512

/** Blender reads the vertex table by column. Never feed it a stride for a different format or an incomplete file. */
export function referenceLayout(prefix: Uint8Array, bytes: number) {
  const header = parsePlyHeader(prefix)
  if (!header || header.format !== 'binary_little_endian' || header.elements.length !== 1 ||
    !Number.isSafeInteger(header.vertexCount) || header.vertexCount < 1 || plyShDegree(header) === null ||
    header.propertyTypes.some(t => t !== 'float' && t !== 'float32') ||
    header.dataOffset + header.stride * header.vertexCount !== bytes) return null
  const names = header.propertyNames
  const unique = new Set(names)
  if (unique.size !== names.length || SPLAT_PLY_PROPERTIES.some(name => !unique.has(name)) ||
    prefix.subarray(0, header.dataOffset).some(byte => byte >= 128)) return null
  const column = (name: string) => names.indexOf(name)
  return {
    count: header.vertexCount, offset: header.dataOffset, floats: names.length,
    xyz: ['x', 'y', 'z'].map(column), dc: ['f_dc_0', 'f_dc_1', 'f_dc_2'].map(column),
  }
}

interface Frame {
  source: 'capture' | 'aligned' | 'unplaced'
  scale: ScaleKind | 'unknown'
  fromPly: number[]
}

/** The splat is the original PLY, before splat-transform's half turn. A fit contributes up and scale only.
 * Keep its local origin so no Place coordinates or calibration record need to leave the server. */
export function referenceFrame(train: SplatTrainFacts, align: Partial<SplatAlignManifest> | null, scanScale?: ScaleKind): Frame {
  const pose = splatPoseFrame(train, align)
  if (pose === 'capture') {
    const kit = train.tool === 'splatkit'
    return { source: 'capture', scale: scanScale ?? (kit ? 'metric' : 'unknown'), fromPly: kit ? SPLATKIT_TO_SCAN : IDENTITY }
  }
  const unknown: Frame = { source: 'unplaced', scale: 'unknown', fromPly: IDENTITY }
  if (pose !== 'solver' || align?.status !== 'ok') return unknown
  const { tool, scale: factor, residualM, params, determined, projectTransform: m } = align
  if (tool !== 'umeyama' && tool !== 'known-distance') return unknown
  if (typeof residualM !== 'number' || !Number.isFinite(residualM) || residualM < 0 ||
    typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0 ||
    (params?.maxResidualM !== undefined && residualM > params.maxResidualM) ||
    (align.correspondenceCount ?? 0) < (params?.minCorrespondences ?? 0)) return unknown
  // Older Umeyama fits predate the axes field. A measured length alone never establishes up.
  if (determined ? determined.scale !== true || determined.up !== true : tool === 'known-distance') return unknown
  const trs = Array.isArray(m) && decomposeSimilarity(m)
  if (!m || !trs || Math.abs(trs.scale[0] - factor) > 1e-6 * factor) return unknown
  const fromPly = [...m]
  fromPly[3] = fromPly[7] = fromPly[11] = 0
  const scale = tool === 'known-distance' ? 'metric' : asScaleKind(align.scaleKind) ?? scanScale ?? 'unknown'
  return { source: 'aligned', scale, fromPly }
}

interface Box {
  label: string
  center: Vec3
  size: Vec3
  rotation: Quat
  source: ObjectBox['basis'] | 'splat-detect'
}

// Sidecars are optional hints. Keep the export usable without them and bound the input to the JSON parsers.
async function sidecar(path: string, since = 0): Promise<unknown> {
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.mtimeMs < since || stat.size > 16 * 1024 * 1024) return null
    return JSON.parse(await fs.readFile(path, 'utf8'))
  } catch (error) {
    if (isNotFound(error) || error instanceof SyntaxError) return null
    throw error
  }
}

async function record(path: string, since = 0): Promise<Record<string, unknown> | null> {
  const value = await sidecar(path, since)
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Prefer the runtime's measured volumes over inferred boxes. Do not create duplicate bodies from two detectors.
 * A retrain can leave interactions from an earlier splat or the LingBot fallback beside the new file. */
export async function referenceScene(base: string, plyModified: number) {
  const [scan, train, align, detect] = await Promise.all([
    record(base + '.json'), record(base + '.splat-train.manifest.json', plyModified),
    record(base + '.splat-align.manifest.json', plyModified), record(base + '.splat-detect.manifest.json', plyModified),
  ])
  const frame = train?.status === 'ok'
    ? referenceFrame(train, align, scaleKindOfScan(calibrationScaleFromMeta(scan ?? {})))
    : referenceFrame({}, null)
  const boxes: Box[] = []
  if (frame.source === 'capture') {
    for (const { label, obb } of readSidecarDetections(scan?.detections)) {
      if (!obb || !MEASURED_BOX_BASES.has(obb.basis)) continue
      boxes.push({ label: label.slice(0, 120), center: obb.center, size: obb.size, rotation: obb.rotation,
        source: obb.basis })
    }
  }
  if (!boxes.length && detect?.status === 'ok' && detect.input === 'splat') {
    const interactions = await sidecar(base + '.interactions.json', plyModified)
    for (const { label, position, scale, rotation } of parseDetectObjects(interactions)) {
      if (!rotation || Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w) < 1e-9 ||
        Math.min(scale.x, scale.y, scale.z) <= 0) continue
      boxes.push({ label: label.slice(0, 120), center: position, size: scale, rotation, source: 'splat-detect' })
    }
  }
  return { frame, boxes: boxes.slice(0, MAX_BOXES), omittedBoxes: Math.max(0, boxes.length - MAX_BOXES) }
}
