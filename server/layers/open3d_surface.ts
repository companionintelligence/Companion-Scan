import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { recordEpoch } from '../../src/shared/keyframe-epoch.ts'
import { withGeometry } from '../register/open3d.ts'
import type { KeyframeRecord } from '../splat/splat_train_dataset.ts'
import { depthRecordOf, hasUsablePose, loadDepthFrame, type FusedCloud } from './lidar_layer.ts'

export function depthInputs(records: KeyframeRecord[]) {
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
  // Cover the entire walk while bounding the worker's memory and I/O.
  return rows.length <= 48 ? rows : Array.from({ length: 48 }, (_, i) => rows[Math.round(i * (rows.length - 1) / 47)])
}

/** Only the validated raster and normalized calibration leave the parent. */
export async function fuseSurface(python: string, session: string, records: KeyframeRecord[], cloud: FusedCloud, workspace: string, signal?: AbortSignal) {
  const rows = depthInputs(records)
  if (!rows.length || cloud.truncated || !cloud.positions.length) return
  return withGeometry(python, 'fuse', signal, async dir => {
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
    await writeFile(join(dir, 'observed.f32'), new Uint8Array(cloud.positions.buffer))
  }, async dir => {
    async function bytes(name: string, max: number) {
      const path = join(dir, name)
      const { size } = await stat(path)
      if (!size || size > max || size % 4) throw Error('Invalid geometry size')
      return Uint8Array.from(await readFile(path)).buffer
    }
    const metadata = join(dir, 'fusion.json')
    if ((await stat(metadata)).size > 256) throw Error('Invalid geometry metadata size')
    const { voxelM, truncationM }: { voxelM?: unknown, truncationM?: unknown } = JSON.parse(await readFile(metadata, 'utf8'))
    if ((voxelM !== .032 && voxelM !== .04) || truncationM !== .14) throw Error('Invalid geometry resolution')
    const positions = new Float32Array(await bytes('vertices.f32', 750000 * 12))
    const ids = new Uint32Array(await bytes('colors.u32', 750000 * 4))
    const faces = new Uint32Array(await bytes('faces.u32', 500000 * 12))
    if (faces.length % 3 || ids.length * 3 !== positions.length || !positions.every(Number.isFinite)
      || faces.some(i => i >= ids.length) || ids.some(i => 3 * i >= cloud.colors.length)) throw Error('Invalid geometry')
    const colors = new Float32Array(positions.length)
    for (let i = 0; i < ids.length; i++) colors.set(cloud.colors.subarray(ids[i]*3, ids[i]*3+3), 3*i)
    return { positions, colors, faces, frames: rows.length, voxelM, truncationM }
  }, workspace)
}
