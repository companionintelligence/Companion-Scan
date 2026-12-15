/** Synthetic Quest capture with deliberately non-contiguous JPEG indices. */
import * as fs from 'node:fs/promises'
import sharp from 'sharp'
import type { QuestFrameTags } from '../../../src/shared/quest-frame-tags.ts'
import type { RegisteredPhotoFrame } from '../../../src/shared/triangulate-sightings.ts'
import type { ScanManifest } from '../../../src/world/types.ts'
import { frameFingerprint } from '../../../server/colmap/colmap_poses.ts'

export function chairWalk(chairs = [0], cameras = [-0.6, -0.2, 0.15, 0.6]) {
  const frames: RegisteredPhotoFrame[] = cameras.map((x, i) => ({
    index: 2 * i + 1,
    epoch: 0,
    pose: { position: { x, y: 1.45, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { fx: 600, fy: 600, cx: 500, cy: 400, width: 1000, height: 800 },
  }))
  // Analytic projection for points at y = 0.7 m, z = -3 m. Alternate detection
  // order to ensure the detector index is never used as object identity.
  const tags: QuestFrameTags[] = frames.map(({ index, pose }, i) => ({
    index,
    detections: (i % 2 ? [...chairs].reverse() : chairs).map((x) => {
      const u = (500 + (x - pose.position.x) * 200) / 1000
      return { label: 'chair', confidence: 0.87, bbox: [u - 0.05, 0.55, u + 0.05, 0.825] }
    }),
  }))
  return { frames, tags }
}

export async function writePhotoFixture(sessionDir: string, scan: ScanManifest) {
  await fs.mkdir(sessionDir, { recursive: true })
  const { frames, tags } = chairWalk()
  const records = frames.map((f) => ({ ...f, file: `kf-${String(f.index).padStart(5, '0')}.jpg` }))
  await fs.writeFile(`${sessionDir}/keyframes.jsonl`, records.map((r) => JSON.stringify(r)).join('\n') + '\n')
  for (const r of records) {
    await sharp({ create: { width: 1000, height: 800, channels: 3, background: { r: r.index, g: 80, b: 50 } } })
      .jpeg()
      .toFile(`${sessionDir}/${r.file}`)
  }
  const inputFingerprint = await frameFingerprint(
    sessionDir,
    records.map((r) => r.file),
  )
  const solved = records.map(({ file, pose }) => ({
    file,
    cameraToWorld: [
      [1, 0, 0, -pose.position.x * 10],
      [0, -1, 0, 0],
      [0, 0, -1, 0],
    ],
  }))
  await fs.writeFile(`${sessionDir}/colmap.poses.json`, JSON.stringify({ tool: 'colmap', frames: solved }))
  await fs.writeFile(
    `${sessionDir}/colmap-poses.manifest.json`,
    JSON.stringify({
      sessionId: scan.sessionId,
      tool: 'colmap',
      status: 'ok',
      registeredImages: solved.length,
      quality: { status: 'ready', degenerate: false },
      inputFingerprint,
    }),
  )
  return { source: 'quest-passthrough', sessionId: scan.sessionId, frameTags: tags, keyframeCount: tags.length }
}
