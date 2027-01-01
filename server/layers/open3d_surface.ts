import { mkdir, rm, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { recordEpoch } from '../../src/shared/keyframe-epoch.ts'
import { withGeometry } from '../register/open3d.ts'
import { poseToMatrix, type KeyframeRecord } from '../splat/splat_train_dataset.ts'
import { depthRecordOf, hasUsablePose, loadDepthFrame, type FusedCloud } from './lidar_layer.ts'

function validatedDepthRows(records: KeyframeRecord[]) {
  const rows = records.filter(row => depthRecordOf(row))
  if (rows.length < 2 || new Set(rows.map(recordEpoch)).size !== 1 || new Set(rows.map(row => row.arRunId)).size !== 1) return []
  const names = new Set<string>()
  for (const row of rows) {
    const depth = depthRecordOf(row)!
    const name = depth.file as string
    const sensor = depth.kind === 'z' && depth.units === 'mm'
    const phone = depth.registration === 'color-frame' && depth.unit === 'millimetre' && depth.type === 'uint16le'
    if ((!sensor && !phone) || !hasUsablePose(row) || ('poseUnavailable' in row && row.poseUnavailable)
      || (row.scaleMode !== 'native-metric' && row.scaleMode !== 'webxr-metric' && !(sensor && row.scaleMode == null))
      || !row.file?.match(/^kf-\d{5}\.jpg$/) || name !== row.file.slice(0, -4) + (sensor ? '.sensor-depth.png' : '.depth')
      || names.has(name)) return []
    names.add(name)
  }
  return rows
}

function uniform(rows: KeyframeRecord[], limit: number) {
  if (rows.length <= limit) return rows
  return Array.from({ length: limit }, (_, i) => rows[Math.round(i * (rows.length - 1) / (limit - 1))])
}

export function depthInputs(records: KeyframeRecord[]) {
  return uniform(validatedDepthRows(records), 48)
}

function elevation(row: KeyframeRecord) {
  const depth = depthRecordOf(row)!
  // A separate sensor has its own optical axis. Never fall back to the JPEG
  // pose when the sensor pose is missing or unusable.
  const sensor = depth.kind === 'z'
  const pose = sensor ? depth.pose as KeyframeRecord['pose'] : row.pose
  if (!pose || (sensor && (depth.units !== 'mm' || !hasUsablePose({ pose })))) return 0
  // The camera looks down local -Z. poseToMatrix normalizes the quaternion.
  return -poseToMatrix(pose)[1][2]
}

/** Match the worker's pixel budgets using the depth grid. The colour lens
 * may be much larger. Legacy sensor records omit the PNG dimensions, so
 * leave those decisions to loadDepthFrame and the worker's raster checks. */
function depthPixels(rows: KeyframeRecord[]): number | undefined {
  let pixels = 0
  for (const row of rows) {
    const { width, height } = depthRecordOf(row)!
    if (typeof width !== 'number' || typeof height !== 'number'
      || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width <= 0 || height <= 0 || width * height > 1_048_576) return undefined
    pixels += width * height
  }
  return pixels
}

function budgetedReturn(rows: KeyframeRecord[], budget: number | undefined) {
  // Re-sample the whole arc at each count. With mixed sensors each spacing
  // selects different rasters, so the total need not decrease monotonically.
  for (let count = Math.min(18, rows.length); count >= 2; count--) {
    const selected = uniform(rows, count)
    const pixels = depthPixels(selected)
    if (budget === undefined || pixels === undefined || pixels <= budget) return selected
  }
  return []
}

/** Keep the original TSDF walk intact. Recover steep views skipped anywhere in it. */
export function depthPlan(records: KeyframeRecord[]): { rows: KeyframeRecord[], followup: KeyframeRecord[], floor: KeyframeRecord[], sweep: KeyframeRecord[], parallax: KeyframeRecord[] } {
  const candidates = validatedDepthRows(records)
  const rows = uniform(candidates, 48)
  if (rows.length === candidates.length) return { rows, followup: [], floor: [], sweep: [], parallax: [] }
  // Even a color-only row can indicate a tracking reset between depth frames.
  const epoch = recordEpoch(rows[0])
  const run = rows[0].arRunId
  if (records.length !== candidates.length && records.some(row => recordEpoch(row) !== epoch || row.arRunId !== run)) {
    return { rows, followup: [], floor: [], sweep: [], parallax: [] }
  }
  const selected = new Set(rows)
  const up: KeyframeRecord[] = [], down: KeyframeRecord[] = [], oblique: KeyframeRecord[] = []
  for (const row of candidates) {
    if (selected.has(row)) continue
    const y = elevation(row)
    if (y > .85) up.push(row)
    else if (y > .70) oblique.push(row)
    if (y < -.70) down.push(row)
  }
  // The return sweep uses only additional, independently captured views.
  // Never replace a base view or reuse a member of the initial ceiling pass.
  const followup = uniform(up, 12)
  const used = new Set(followup)
  // open3d_sweep counts only upward rays in the existing groups. Never
  // shorten an accepted walk or overhead pass to fit an optional return.
  const prior = depthPixels([...rows.filter(row => elevation(row) >= .35), ...followup])
  const sweep = prior !== undefined && prior > 8_000_000 ? []
    : budgetedReturn(up.filter(row => !used.has(row)), 4_000_000)
  // A shallower line of sight can reveal the far side of a depth break.
  // Stay disjoint from the original and both steep groups.
  const steep = depthPixels(sweep)
  const remaining = prior !== undefined && steep !== undefined ? 21_000_000 - prior - steep : undefined
  const parallax = sweep.length >= 2 ? budgetedReturn(oblique, remaining) : []
  return { rows, followup, floor: uniform(down, 4), sweep, parallax }
}

async function writeFrames(dir: string, session: string, rows: KeyframeRecord[], signal?: AbortSignal) {
  const frames = []
  for (const [i, row] of rows.entries()) {
    signal?.throwIfAborted()
    const frame = await loadDepthFrame(session, row, () => {})
    if (!frame || frame.samplesMm.length > 1048576) throw Error('Invalid depth frame')
    const { width, height, fx, fy, cx, cy, pose, samplesMm } = frame
    const near = Math.max(.1, frame.nearM ?? 0) * 1000
    const far = Math.min(6, frame.farM ?? 6) * 1000
    for (let j = 0; j < samplesMm.length; j++) {
      if (samplesMm[j] < near || samplesMm[j] > far) samplesMm[j] = 0
    }
    frames.push([width, height, fx, fy, cx, cy, pose])
    await writeFile(join(dir, i + '.u16'), new Uint8Array(samplesMm.buffer))
  }
  await writeFile(join(dir, 'frames.json'), JSON.stringify(frames))
}

/** The sentinel at the end of the colour table is reserved for measured depth without RGB. */
export function surfaceColors(source: Float32Array, ids: Uint32Array, uncolored?: unknown) {
  const colors = new Float32Array(ids.length * 3)
  let neutral = 0
  for (const [index, id] of ids.entries()) {
    if (uncolored !== undefined && id * 3 === source.length) {
      colors.fill(.5, 3 * index, 3 * index + 3)
      neutral++
    } else {
      if (3 * id + 2 >= source.length) throw Error('Invalid color index')
      colors.set(source.subarray(3 * id, 3 * id + 3), 3 * index)
    }
  }
  if (uncolored !== undefined && neutral !== uncolored) throw Error('Invalid neutral vertex count')
  return colors
}

/** Only the validated raster and normalized calibration leave the parent. */
export async function fuseSurface(python: string, session: string, records: KeyframeRecord[], cloud: FusedCloud, workspace: string, signal?: AbortSignal) {
  const { rows, followup, floor, sweep, parallax } = depthPlan(records)
  if (!rows.length || cloud.truncated || !cloud.positions.length) return
  return withGeometry(python, 'fuse', signal, async dir => {
    await writeFrames(dir, session, rows, signal)
    for (const [name, selected] of [['followup', followup], ['floor', floor], ['sweep', sweep], ['parallax', parallax]] as const) {
      if (selected.length < 2) continue
      const extra = join(dir, name)
      await mkdir(extra)
      try {
        await writeFrames(extra, session, selected, signal)
      } catch {
        signal?.throwIfAborted()
        // A missing optional depth file must not prevent the primary fusion.
        await rm(extra, { force: true, recursive: true })
      }
    }
    await writeFile(join(dir, 'observed.f32'), new Uint8Array(cloud.positions.buffer))
  }, async (dir, checkpoint = false) => {
    async function bytes(name: string, max: number) {
      const path = join(dir, name)
      const { size } = await stat(path)
      if (!size || size > max || size % 4) throw Error('Invalid geometry size')
      return Uint8Array.from(await readFile(path)).buffer
    }
    const metadata = join(dir, 'fusion.json')
    if ((await stat(metadata)).size > 256) throw Error('Invalid geometry metadata size')
    const { voxelM, truncationM, followupFrames, floorFrames, sweepFrames, parallaxFrames, uncolored }: Record<string, unknown> = JSON.parse(await readFile(metadata, 'utf8'))
    if (checkpoint && [followupFrames, floorFrames, sweepFrames, parallaxFrames, uncolored].some(n => n !== undefined))
      throw Error('Unexpected refinement in initial mesh')
    if ((voxelM !== .032 && voxelM !== .04) || truncationM !== .14) throw Error('Invalid geometry resolution')
    if (followupFrames !== undefined && (typeof followupFrames !== 'number' || !Number.isInteger(followupFrames)
      || followupFrames < 2 || followupFrames > 12)) throw Error('Invalid follow-up count')
    if (floorFrames !== undefined && (typeof floorFrames !== 'number' || !Number.isInteger(floorFrames)
      || floorFrames < 2 || floorFrames > 4)) throw Error('Invalid floor frame count')
    if (sweepFrames !== undefined && (!followupFrames || typeof sweepFrames !== 'number'
      || !Number.isInteger(sweepFrames) || sweepFrames < 2 || sweepFrames > 18)) throw Error('Invalid sweep count')
    if (parallaxFrames !== undefined && (!sweepFrames || typeof parallaxFrames !== 'number'
      || !Number.isInteger(parallaxFrames) || parallaxFrames < 2 || parallaxFrames > 18)) throw Error('Invalid parallax count')
    const positions = new Float32Array(await bytes('vertices.f32', 750000 * 12))
    const ids = new Uint32Array(await bytes('colors.u32', 750000 * 4))
    const faces = new Uint32Array(await bytes('faces.u32', 500000 * 12))
    if (faces.length % 3 || ids.length * 3 !== positions.length || !positions.every(Number.isFinite)
      || faces.some(i => i >= ids.length)) throw Error('Invalid geometry')
    if ((floorFrames || sweepFrames) ? !Number.isSafeInteger(uncolored) : uncolored !== undefined) throw Error('Invalid depth color metadata')
    const colors = surfaceColors(cloud.colors, ids, uncolored)
    return { positions, colors, faces, frames: rows.length, ...(checkpoint ? { checkpoint: true } : {}), ...(followupFrames ? { followupFrames } : {}),
      ...(floorFrames ? { floorFrames } : {}), ...(sweepFrames ? { sweepFrames } : {}),
      ...(parallaxFrames ? { parallaxFrames } : {}),
      ...(floorFrames || sweepFrames ? { uncolored } : {}), voxelM, truncationM }
  }, workspace)
}
