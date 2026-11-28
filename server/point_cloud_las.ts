/**
 * A scan's stored point cloud as a LAS file, made on request: `GET /scans/:filename/point-cloud.las?source=…` in
 * server/main.ts. Nothing is written to disk, so there is nothing for a re-run to leave stale or a deletion to miss.
 *
 * Two sources:
 *   - `lingbot-map`: the session's `lingbot-map.point-cloud.ply`, in the colours of the photographs. A cloud its own run
 *     judged degenerate is refused, as the PLY route refuses it (server/wp-a-cloud-verdict.ts).
 *   - `live`: the cloud the phone accumulated while scanning, which it stores in the scan's own GLB (not as a PLY) as the
 *     `point-cloud` node (src/export/gltf.ts). Its colours are the scanner's height ramp, not camera colour. A GLB built
 *     from a COLMAP solve has no such node: its points are the solver's, in solver units, and are not offered as this.
 *
 * Frame and units. A LingBot-Map cloud is neither metric nor gravity-aligned, so it is fitted to the capture's AR poses
 * exactly as the floor plan's input is (`fitCloudToSession`), and its unit is then the one the floor plan would use
 * (`floorPlanScaleKind`). Where the fit is refused the cloud is written as stored, and the file says its coordinates are
 * not metric. A live cloud is already in the AR session frame. A session frame is Y up and LAS readers expect Z up, so
 * session coordinates are written as (x, -z, y): a turn, not a mirror, and the same X and Y as the floor plan's DXF.
 * Neither cloud is moved into the Place's frame or geo-referenced, and the file carries no coordinate reference system.
 *
 * What the file says about itself: the header's system identifier and generating software, and a variable length record
 * (user id `companion-scan`, record 1) holding a `PointCloudLasProvenance` as JSON: the scan id, what one unit is worth,
 * and "estimated, not surveyed".
 */
import * as fs from 'node:fs/promises'

import type { FloorPlanUnits, PointCloudLasProvenance, PointCloudSource } from '../src/world/types.ts'
import type { ScaleKind } from '../src/world/scale-mode.ts'
import { parseLingBotMapPLY, type ParsedPLY } from '../src/shared/lingbot_map_ply.ts'
import { calibrationScaleFromMeta } from './calibration_fields.ts'
import {
  fitCloudToSession,
  FLOOR_PLAN_INPUT,
  floorPlanScaleKind,
  floorPlanUnitsFor,
  isUncalibratedScan,
  scaleKindOfScan,
} from './floor_plan.ts'
import { isNotFound, readBytes } from './fs_util.ts'
import { writeLas } from './las.ts'
import { getGltfReadIO } from './pipeline.ts'
import { scanIdFor } from './scan_id.ts'
import { sessionDirPath } from './session_id.ts'
import { readKeyframes, readLingbotPoses } from './splat/splat_train_dataset.ts'
import { degenerateCloudRefusal } from './wp-a-cloud-verdict.ts'

export const POINT_CLOUD_LAS_MIME = 'application/vnd.las'
export const LAS_PROVENANCE_USER_ID = 'companion-scan'
export const LAS_PROVENANCE_RECORD_ID = 1
export const LAS_ESTIMATE_STATEMENT = 'estimated, not surveyed'
export const LAS_GENERATING_SOFTWARE = 'Companion Scan LAS export'

const SYSTEM_IDENTIFIER: Record<PointCloudSource, string> = {
  'lingbot-map': 'LingBot-Map estimate',
  live: 'AR tracking estimate',
}

const AXES_FROM_SESSION =
  'X = session x, Y = -session z, Z = session y (up). The session origin is wherever AR tracking started; ' +
  'X and Y are not east and north.'
const AXES_AS_STORED = 'As LingBot-Map stored them. No axis is known to be up.'

/** The source a request names, or undefined for anything else. */
export function asPointCloudSource(value: string): PointCloudSource | undefined {
  return value === 'lingbot-map' || value === 'live' ? value : undefined
}

export interface ScanLasOptions {
  /** The scan, `<base>.glb`, already checked by the route to be a plain file name. */
  filename: string
  source: PointCloudSource
  scansDir: string
  sessionsDir: string
  /** The scan's sidecar laid over its session record, as the world manifest reads it (`readScanMeta`). */
  meta: Record<string, unknown>
  /** The sidecar `<base>.json` by itself, or null when there is none. It says whether the scan has a calibration. */
  sidecar: Record<string, unknown> | null
  now?: Date
}

export type ScanLasResult =
  | { ok: true; bytes: Uint8Array<ArrayBuffer>; downloadName: string; provenance: PointCloudLasProvenance }
  | { ok: false; status: 404 | 409 | 422; body: { error: string; reasons?: string[]; remediation?: string | null } }

type Refusal = Extract<ScanLasResult, { ok: false }>

function refuse(status: Refusal['status'], error: string, remediation?: string): Refusal {
  return { ok: false, status, body: { error, ...(remediation ? { remediation } : {}) } }
}

/** Points ready to write: in the file's axes, and what is known about them. */
interface Cloud {
  positions: Float64Array
  rgb: Uint16Array | null
  sourceFile: string
  scaleKind: PointCloudLasProvenance['scaleKind']
  units: FloorPlanUnits
  frame: 'scan' | 'cloud'
  axes: string
  colour: PointCloudLasProvenance['colour']
  alignment?: PointCloudLasProvenance['alignment']
  alignmentSkippedReason?: string
}

function unitsNote(units: FloorPlanUnits): string {
  switch (units) {
    case 'm':
      return 'Coordinates are in metres: the unit of the AR runtime that measured the capture is the metre by contract. ' +
        'This app has not checked it against a tape.'
    case 'm-estimated':
      return 'Coordinates are not metric: they are approximate metres, the AR runtime\'s own estimate.'
    case 'session':
      return 'Coordinates are not metric: they are in the AR session\'s own units, which are not known to be metres.'
    case 'cloud':
      return 'Coordinates are not metric: they are in LingBot-Map\'s own units and frame.'
  }
}

/** A session-frame (Y up) cloud turned to Z up, in place: (x, y, z) becomes (x, -z, y). */
function toZUp(positions: Float64Array): void {
  for (let i = 0; i < positions.length; i += 3) {
    const y = positions[i + 1]!
    positions[i + 1] = -positions[i + 2]!
    positions[i + 2] = y
  }
}

/**
 * What one unit of the scan's AR session is worth: the floor plan's rule (`floorPlanScaleKind`), from the calibration
 * when there is one, else from the runtime that posed the session's keyframes.
 */
async function sessionScaleKind(opts: ScanLasOptions, sessionDir: string | null): Promise<ScaleKind | undefined> {
  return floorPlanScaleKind(
    {
      scaleKind: scaleKindOfScan(calibrationScaleFromMeta(opts.meta)),
      uncalibrated: opts.sidecar !== null && isUncalibratedScan(opts.sidecar),
    },
    sessionDir ? await readKeyframes(sessionDir) : [],
  )
}

/** The file's bytes, or null when it is not there. Any other failure is thrown. */
async function readIfPresent(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    return await readBytes(path)
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

async function lingBotCloud(opts: ScanLasOptions, sessionDir: string | null): Promise<Cloud | Refusal> {
  const noCloud = () =>
    refuse(404, 'This scan has no LingBot-Map point cloud.', 'Run lingbot-map-reconstruct on this scan first.')
  if (!sessionDir) return noCloud()
  const bytes = await readIfPresent(`${sessionDir}/${FLOOR_PLAN_INPUT}`)
  if (!bytes) return noCloud()
  let manifest: unknown = null
  try {
    manifest = JSON.parse(await fs.readFile(`${sessionDir}/lingbot-map.manifest.json`, 'utf8'))
  } catch { /* no manifest, so there is no verdict to act on */ }
  const verdict = degenerateCloudRefusal(manifest)
  if (verdict) return { ok: false, status: 409, body: verdict }

  let ply: ParsedPLY
  try {
    ply = parseLingBotMapPLY(bytes)
  } catch {
    return refuse(422, 'The LingBot-Map point cloud cannot be read.', 'Run lingbot-map-reconstruct on this scan again.')
  }

  const positions = Float64Array.from(ply.xyz)
  // 8-bit colour spread over LAS's 16 bits: 0 stays 0 and 255 becomes 65535.
  const rgb = ply.rgb ? Uint16Array.from(ply.rgb, (v) => v * 257) : null
  const common = { positions, rgb, sourceFile: FLOOR_PLAN_INPUT, colour: rgb ? 'camera' as const : 'none' as const }

  const records = await readKeyframes(sessionDir)
  const fit = fitCloudToSession(await readLingbotPoses(sessionDir), records)
  if (!fit.ok) {
    return {
      ...common,
      scaleKind: 'arbitrary',
      units: 'cloud',
      frame: 'cloud',
      axes: AXES_AS_STORED,
      alignmentSkippedReason: fit.reason,
    }
  }
  const { transform: m, ...alignment } = fit.alignment
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!
    const y = positions[i + 1]!
    const z = positions[i + 2]!
    for (let k = 0; k < 3; k++) {
      positions[i + k] = m[4 * k]! * x + m[4 * k + 1]! * y + m[4 * k + 2]! * z + m[4 * k + 3]!
    }
  }
  toZUp(positions)
  const kind = await sessionScaleKind(opts, sessionDir)
  return {
    ...common,
    scaleKind: kind ?? 'unrecorded',
    units: floorPlanUnitsFor(kind),
    frame: 'scan',
    axes: AXES_FROM_SESSION,
    alignment,
  }
}

async function liveCloud(opts: ScanLasOptions, sessionDir: string | null): Promise<Cloud | Refusal> {
  const noCloud = () =>
    refuse(404, 'This scan has no live point cloud: its GLB holds no points the scanner accumulated.')
  const bytes = await readIfPresent(`${opts.scansDir}/${opts.filename}`)
  if (!bytes) return noCloud()

  const xyz: number[] = []
  const colours: number[] = []
  let everyCloudColoured = true
  try {
    const doc = await (await getGltfReadIO()).readBinary(bytes)
    for (const node of doc.getRoot().listNodes()) {
      // The scanner's own node. A solver's cloud carries the same `type` under its own name (lingbot_map_glb.ts).
      if (node.getName() !== 'point-cloud' || node.getExtras()['type'] !== 'slam_feature_points') continue
      // Column-major, as glTF has it. An unoptimized export is identity here; a quantized one is not.
      const m = node.getWorldMatrix()
      for (const prim of node.getMesh()?.listPrimitives() ?? []) {
        const position = prim.getAttribute('POSITION')
        if (!position) continue
        const colour = prim.getAttribute('COLOR_0')
        if (!colour) everyCloudColoured = false
        const p = [0, 0, 0]
        const c = [0, 0, 0, 0]
        for (let i = 0; i < position.getCount(); i++) {
          // getElement, not getArray: it denormalises a quantized accessor.
          position.getElement(i, p)
          for (let k = 0; k < 3; k++) {
            xyz.push(m[k]! * p[0]! + m[4 + k]! * p[1]! + m[8 + k]! * p[2]! + m[12 + k]!)
          }
          if (colour) {
            colour.getElement(i, c)
            for (let k = 0; k < 3; k++) colours.push(Math.round(Math.min(1, Math.max(0, c[k]!)) * 65535))
          }
        }
      }
    }
  } catch {
    return refuse(422, 'The scan\'s GLB cannot be read.')
  }
  if (xyz.length === 0) return noCloud()

  const positions = Float64Array.from(xyz)
  toZUp(positions)
  const rgb = everyCloudColoured ? Uint16Array.from(colours) : null
  const kind = await sessionScaleKind(opts, sessionDir)
  return {
    positions,
    rgb,
    sourceFile: opts.filename,
    scaleKind: kind ?? 'unrecorded',
    units: floorPlanUnitsFor(kind),
    frame: 'scan',
    axes: AXES_FROM_SESSION,
    colour: rgb ? 'height-ramp' : 'none',
  }
}

/** The cloud without the points that have a coordinate that is not finite, which no LAS record can hold. */
function finitePoints(cloud: Cloud): { positions: Float64Array; rgb: Uint16Array | null; dropped: number } {
  const { positions, rgb } = cloud
  const count = positions.length / 3
  let kept = 0
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(positions[3 * i]!) || !Number.isFinite(positions[3 * i + 1]!) || !Number.isFinite(positions[3 * i + 2]!)) {
      continue
    }
    // Closed up in place: `kept` never runs ahead of `i`.
    positions.copyWithin(3 * kept, 3 * i, 3 * i + 3)
    rgb?.copyWithin(3 * kept, 3 * i, 3 * i + 3)
    kept++
  }
  return { positions: positions.subarray(0, 3 * kept), rgb: rgb?.subarray(0, 3 * kept) ?? null, dropped: count - kept }
}

export async function scanPointCloudLas(opts: ScanLasOptions): Promise<ScanLasResult> {
  const base = opts.filename.replace(/\.glb$/, '')
  // A video or photo ingest scan is named for its session, so the name finds the session when the sidecar does not.
  const named = typeof opts.meta['sessionId'] === 'string' ? opts.meta['sessionId'] : base
  const sessionDir = sessionDirPath(opts.sessionsDir, named)

  const cloud = opts.source === 'lingbot-map' ? await lingBotCloud(opts, sessionDir) : await liveCloud(opts, sessionDir)
  if ('ok' in cloud) return cloud
  const { positions, rgb, dropped } = finitePoints(cloud)
  if (positions.length === 0) return refuse(404, 'The point cloud holds no points.')

  const provenance: PointCloudLasProvenance = {
    schemaVersion: 1,
    scanId: scanIdFor(opts.filename),
    ...(sessionDir ? { sessionId: named } : {}),
    source: opts.source,
    sourceFile: cloud.sourceFile,
    estimate: LAS_ESTIMATE_STATEMENT,
    scaleKind: cloud.scaleKind,
    units: cloud.units,
    metric: cloud.units === 'm',
    unitsNote: unitsNote(cloud.units),
    frame: cloud.frame,
    axes: cloud.axes,
    colour: cloud.colour,
    pointCount: positions.length / 3,
    droppedPoints: dropped,
    ...(cloud.alignment ? { alignment: cloud.alignment } : {}),
    ...(cloud.alignmentSkippedReason ? { alignmentSkippedReason: cloud.alignmentSkippedReason } : {}),
  }
  const { bytes } = writeLas({
    positions,
    rgb,
    systemIdentifier: SYSTEM_IDENTIFIER[opts.source],
    generatingSoftware: LAS_GENERATING_SOFTWARE,
    createdAt: opts.now ?? new Date(),
    vlrs: [{
      userId: LAS_PROVENANCE_USER_ID,
      recordId: LAS_PROVENANCE_RECORD_ID,
      description: LAS_ESTIMATE_STATEMENT,
      data: new TextEncoder().encode(JSON.stringify(provenance)),
    }],
  })
  // A header value holds no quote, control or non-ASCII character.
  const safeBase = base.replace(/[^A-Za-z0-9._ -]/g, '_')
  return { ok: true, bytes, downloadName: `${safeBase}.${opts.source}.las`, provenance }
}
