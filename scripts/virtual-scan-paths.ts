/** Deterministic camera walks and paired tracking faults. The truth file stays outside the capture. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { rotationToQuat } from '../server/colmap/colmap_model.ts'
import { gaussian, lookAtGl, matMul, mulberry32, mulVec, rotY, type ToyView, type V3 } from '../tests/unit/server/toy_sfm_scene.ts'
import { instanceLabels, kitchen, renderKitchen, type Visibility } from './virtual-scan-scene.ts'
export { scoreVirtualScan } from './virtual-scan-score.ts'

export const scenarios = ['kitchen', 'dropout', 'tracking-reset', 'rotation-only', 'wrong-track'] as const
export type Scenario = (typeof scenarios)[number]
export interface TruthFrame extends ToyView {
  file: string
  sample: number
  visible: Record<string, Visibility>
}
export interface VirtualTruth {
  scenario: Scenario
  width: number
  height: number
  focalPx: number
  frames: TruthFrame[]
  dropped: number[]
  geometry: typeof kitchen
}

/** A 16-view walking loop around the island. Both floor and ceiling enter the camera frustum. */
export function kitchenWalk(scenario: Scenario) {
  return Array.from({ length: 16 }, (_, sample) => {
    const t = 2 * Math.PI * sample / 16
    const position: V3 = scenario === 'rotation-only' ? [2.5, 1.50, 3.10] :
      [2.5 + 1.35 * Math.cos(t), 1.48 + 0.20 * Math.sin(t), 3.1 + 0.49 * Math.sin(t) + 0.13 * Math.sin(2 * t)]
    const target: V3 = [2.5 + 0.45 * Math.cos(t), 1.15 + 0.55 * Math.cos(2 * t), 0.64]
    return { position, rotation: lookAtGl(position, target), sample }
  })
}

export async function writeVirtualScan(parent: string, scenario: Scenario = 'kitchen', options: { width?: number; masks?: boolean } = {}) {
  if (!scenarios.includes(scenario)) throw Error('Unknown virtual scan scenario')
  const width = options.width ?? 480
  if (!Number.isInteger(width) || width % 4 || width < 64 || width > 1280) throw Error('Expected a width divisible by 4 from 64 to 1280')
  const height = width * 3 / 4
  const focalPx = width * 0.69
  const sessionDir = join(parent, 'sess-virtual-' + scenario)
  await mkdir(parent, { recursive: true })
  await mkdir(sessionDir, { mode: 0o700 })
  const maskDir = options.masks ? join(parent, scenario + '.masks') : null
  if (maskDir) await mkdir(maskDir, { mode: 0o700 })
  const maskFrames = []
  const { Jimp } = await import('jimp')
  const frames: TruthFrame[] = []
  const dropped = scenario === 'dropout' ? [3, 4, 11, 14] : []
  const truth: VirtualTruth = { scenario, width, height, focalPx, frames, dropped, geometry: kitchen }
  const walk = kitchenWalk(scenario)
  const rng = mulberry32(721)
  const records = []
  for (const view of walk) {
    const { sample } = view
    // Draw even when dropping a frame so the remaining tracking errors stay identical.
    const noise = Array.from({ length: 3 }, () => gaussian(rng) * 0.002)
    if (dropped.includes(sample)) continue
    const index: number = records.length
    const file = 'kf-' + String(index).padStart(5, '0') + '.jpg'
    const { rgba, visible, depthMm, instanceIds } = renderKitchen(view, width, height, focalPx)
    if (maskDir) {
      const mask = file.replace('.jpg', '.ids.u8')
      const depth = file.replace('.jpg', '.depth.u16le')
      const bytes = Buffer.alloc(depthMm.byteLength)
      for (let i = 0; i < depthMm.length; i++) bytes.writeUInt16LE(depthMm[i], i * 2)
      await writeFile(join(maskDir, mask), instanceIds, { flag: 'wx', mode: 0o600 })
      await writeFile(join(maskDir, depth), bytes, { flag: 'wx', mode: 0o600 })
      // Always the rendering pose, even for shuffled or reset tracking.
      maskFrames.push({ ...view, file, mask, depth })
    }
    // Jimp.fromBitmap reads the entire backing buffer. Keep the renderer's
    // dedicated Uint8Array even for thumbnails small enough for Node's pool.
    const jpeg = await Jimp.fromBitmap({ data: rgba, width, height }).getBuffer('image/jpeg', { quality: 92 })
    await writeFile(join(sessionDir, file), jpeg)
    const epoch = scenario === 'tracking-reset' && sample >= 10 ? 1 : 0
    const track = scenario === 'wrong-track' ? walk[(sample * 5) % walk.length] : view
    const heading = rotY(epoch * 30)
    const [w, x, y, z] = rotationToQuat(matMul(heading, track.rotation))
    const position = mulVec(heading, track.position).map((v, i) => v + epoch * [4, 0, -2][i] + noise[i])
    const timestamp = sample * 500
    const capturedAt = 1_700_000_000_000 + timestamp
    records.push({
      index, file, timestamp, capturedAt, receivedAt: capturedAt + 20, bytes: jpeg.length, epoch,
      pose: { position: { x: position[0], y: position[1], z: position[2] }, rotation: { x, y, z, w } },
      intrinsics: { width, height, sourceWidth: width, sourceHeight: height, fx: focalPx, fy: focalPx,
        cx: width / 2, cy: height / 2, perFrame: true, aspect: width / height, fovYDeg: Math.atan(height / (2 * focalPx)) * 360 / Math.PI },
    })
    frames.push({ ...view, file, visible })
  }
  await writeFile(join(sessionDir, 'keyframes.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n')
  await writeFile(join(parent, scenario + '.truth.json'), JSON.stringify(truth, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  if (maskDir) {
    const manifest = {
      schemaVersion: 1, scenario, labels: instanceLabels,
      intrinsics: { width, height, fx: focalPx, fy: focalPx, cx: width / 2, cy: height / 2 },
      pose: 'camera-to-world, rotation rows, position in metres, +X right +Y up -Z forward',
      layout: 'row-major, top-left pixel centre (0.5, 0.5), no header or padding',
      mask: 'uint8 first-hit index into labels, 0 = no hit',
      depth: 'uint16 little-endian axial millimetres, 0 = no hit',
      frames: maskFrames,
    }
    await writeFile(join(maskDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  }
  return { sessionDir, maskDir, files: frames.map(f => f.file), records, truth }
}
