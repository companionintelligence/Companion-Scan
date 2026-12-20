// A photo/video import has no tracking frame. Reuse one solve's camera frame
// throughout. Its units are relative, even if a lens was measured in pixels.
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { Matrix4, Quaternion } from 'three'
import { lensForFrame, lensForPicture, readJpegDimensions, readSolvedPoseFile } from '../../server/splat/splat_train_dataset.ts'

// Read the JPEG header, not the full session, to match landscape/portrait
// lenses before the room worker chooses which images it will actually decode.
async function dimensions(file, header) {
  const image = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await image.stat()
    if (!stat.isFile() || stat.size > 20 * 1024 ** 2) return null
    const { bytesRead } = await image.read(header, 0, header.length, 0)
    return readJpegDimensions(header.subarray(0, bytesRead))
  } finally {
    await image.close()
  }
}

function cameraPose(rows) {
  // readSolvedPoseFile already converted the two solvers' different conventions
  // to row-major OpenGL camera-to-world matrices. Reject scaled, reflected or
  // sheared axes instead of coercing them into a plausible-looking camera.
  const matrix = new Matrix4().set(...rows.flat())
  const q = new Quaternion().setFromRotationMatrix(matrix).normalize()
  const rotation = new Matrix4().makeRotationFromQuaternion(q)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (!(Math.abs(rows[i][j] - rotation.elements[i + 4 * j]) <= 0.005)) return null
    }
  }
  const [x, y, z] = rows.slice(0, 3).map(row => row[3])
  if (![x, y, z].every(Number.isFinite)) return null
  return { position: { x, y, z }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } }
}

function matchingLens(solution, file, recorded, w, h) {
  const supplied = recorded && Number.isFinite(recorded.width) && recorded.width > 0 &&
    Number.isFinite(recorded.height) && recorded.height > 0 &&
    ((Number.isFinite(recorded.fx) && recorded.fx > 0 && Number.isFinite(recorded.fy) && recorded.fy > 0) ||
      (Number.isFinite(recorded.fovYDeg) && recorded.fovYDeg > 0 && recorded.fovYDeg < 179))
    ? lensForPicture([recorded], w, h) : null
  // Match the splat dataset's policy. The supplied video calibration outranks a
  // neural estimate. COLMAP's fitted lens outranks a supplied FOV.
  const fitted = lensForFrame(solution, file, w, h)
  return solution.source === 'colmap.poses.json' ? fitted ?? supplied : supplied ?? fitted
}

/**
 * For import-only sessions without a native GLB, room planes or registered depth.
 * Skip unposed images and images without a compatible lens. Never interleave
 * solver frames, synthesize a default FOV or mix capture and solver poses.
 */
export async function solvedRows(sessionDir, records) {
  if (!sessionDir || !Array.isArray(records) || !records.length ||
      records.some(r => !r || r.pose != null || r.depth != null || r.arRunId != null ||
        r.scaleMode != null || (r.epoch ?? 0) !== 0)) return []
  const solution = await readSolvedPoseFile(sessionDir).catch(() => null)
  if (!solution || solution.degenerate) return []

  const out = []
  const header = Buffer.allocUnsafe(64 * 1024)
  for (const row of records) {
    if (typeof row.file !== 'string' || !/^kf-\d{5}\.jpg$/.test(row.file)) continue
    const matrix = solution.poses.get(row.file)
    if (!matrix) continue
    const pose = cameraPose(matrix)
    if (!pose) continue
    const size = await dimensions(join(sessionDir, row.file), header).catch(() => null)
    if (!size) continue
    const intrinsics = matchingLens(solution, row.file, row.intrinsics, size.w, size.h)
    if (intrinsics) out.push({ ...row, pose, intrinsics, poseSource: solution.source })
  }
  return out
}
