/**
 * The camera of each frame a solver placed, in the shape the frame list serves (`GET /worlds/:slug/frames/:scanId`).
 *
 * A video or photo upload records no pose: its cameras exist only in what COLMAP (`colmap.poses.json`) or LingBot-Map
 * (`lingbot-map.poses.json`) wrote beside the keyframes. They are read with the splat trainer's reader, so both take the
 * same solver's answer (server/splat/splat_train_dataset.ts, ADR 0001).
 *
 * A solve is in a frame of its own, gravity-aligned and, for COLMAP, of no known scale: it is the frame of the model
 * that solve wrote, not of a capture's recorded poses. So the caller takes these only for a session that recorded none.
 */
import { type CameraIntrinsics } from '../src/shared/camera-intrinsics.ts'
import { quatFromRotationMatrix } from '../src/shared/pose-math.ts'
import type { FrameObservation } from '../src/world/types.ts'
import { lensForFrame, readJpegDimensions, readSolvedPoseFile } from './splat/splat_train_dataset.ts'
import * as fs from 'node:fs/promises'

/** As much of a JPEG as its size is read from: the start-of-frame marker comes after the EXIF and the like. */
const JPEG_HEAD_BYTES = 128 * 1024

export interface SolvedFrames {
  source: 'colmap' | 'lingbot'
  /** Camera to world as the frame list serves it (-Z forward, +Y up), or null for a frame the solver did not place. */
  pose(file: string): FrameObservation['pose'] | null
  /**
   * The solver's lens for a frame it placed, or null to keep the recorded one, by the splat trainer's rule: COLMAP
   * fitted its lens to these very pictures, which beats a recorded field of view; LingBot-Map's is a network's
   * estimate, no better than what a device recorded.
   */
  lens(file: string, recorded: FrameObservation['intrinsics']): Promise<FrameObservation['intrinsics'] | null>
}

/** What a session's solver worked out, or null when no solver placed any of its frames. */
export async function readSolvedFrames(sessionDir: string): Promise<SolvedFrames | null> {
  const solved = await readSolvedPoseFile(sessionDir)
  if (!solved) return null
  const source = solved.source === 'colmap.poses.json' ? 'colmap' : 'lingbot'
  return {
    source,
    pose(file) {
      const m = solved.poses.get(file)
      if (!m) return null
      const q = quatFromRotationMatrix([...m[0]!.slice(0, 3), ...m[1]!.slice(0, 3), ...m[2]!.slice(0, 3)])
      const length = Math.hypot(q.x, q.y, q.z, q.w)
      return {
        position: { x: m[0]![3]!, y: m[1]![3]!, z: m[2]![3]! },
        rotation: { x: q.x / length, y: q.y / length, z: q.z / length, w: q.w / length },
      }
    },
    async lens(file, recorded) {
      if (!solved.poses.has(file)) return null
      if (source === 'lingbot' && [recorded.fx, recorded.fy, recorded.fovYDeg].some((value) => value !== undefined)) return null
      let lens: CameraIntrinsics | null = solved.cameras.length === 1 ? solved.cameras[0]! : null
      // A damaged table may leave just one valid lens. Check explicit assignments even then.
      if (solved.cameras.length > 1 || solved.frameLenses) {
        const size = await jpegSize(`${sessionDir}/${file}`)
        lens = size && lensForFrame(solved, file, size.w, size.h)
      }
      if (!lens) return null
      const { fx, fy, cx, cy, width, height } = lens
      return { width, height, fx, fy, cx, cy, fovYDeg: (2 * Math.atan(height / (2 * fy)) * 180) / Math.PI }
    },
  }
}

async function jpegSize(path: string): Promise<{ w: number; h: number } | null> {
  let file: fs.FileHandle | undefined
  try {
    file = await fs.open(path, 'r')
    const head = new Uint8Array(JPEG_HEAD_BYTES)
    const { bytesRead } = await file.read(head, 0, head.length, 0)
    return readJpegDimensions(head.subarray(0, bytesRead))
  } catch {
    return null
  } finally {
    await file?.close()
  }
}
