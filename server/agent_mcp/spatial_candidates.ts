/**
 * Read validated Quest proposals in the capture's original frame. The caller
 * resolves and authorizes the session, checks current filing and deletion and
 * passes the current sidecar. This module never edits or stores a Thing.
 */
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { retainedFrameTags, frameTagRevision } from '../../src/shared/quest-frame-tags.ts'
import { triangulateSightings, type PhotoCandidate, type RegisteredPhotoFrame } from '../../src/shared/triangulate-sightings.ts'
import type { ScanManifest } from '../../src/world/types.ts'
import { frameFingerprint, KEYFRAME_RE, type ColmapPosesManifestWithQuality } from '../colmap/colmap_poses.ts'
import { photoSessionMatches } from '../photo_session.ts'
import { readKeyframes, readSolvedPoseFile } from '../splat/splat_train_dataset.ts'

export interface ReviewedPhotoCandidate extends PhotoCandidate {
  id: string
  scanId: string
}

export async function readPhotoCandidates(
  sessionDir: string,
  scan: ScanManifest,
  meta: Record<string, unknown>,
): Promise<ReviewedPhotoCandidate[]> {
  const { sessionId, scanId } = scan
  if (!sessionId || !(await photoSessionMatches(sessionDir, scan, meta))) return []
  try {
    const manifest = JSON.parse(await readFile(`${sessionDir}/colmap-poses.manifest.json`, 'utf8')) as ColmapPosesManifestWithQuality
    if (
      manifest.tool !== 'colmap' ||
      manifest.status !== 'ok' ||
      manifest.sessionId !== sessionId ||
      manifest.quality?.degenerate !== false ||
      manifest.quality.status !== 'ready' ||
      !manifest.inputFingerprint
    )
      return []
    const files = (await readdir(sessionDir, { withFileTypes: true }))
      .filter((f) => f.isFile() && KEYFRAME_RE.test(f.name))
      .map((f) => f.name)
    const tags = retainedFrameTags(meta, sessionId, files)
    if (tags.length < 3) return []
    const solved = await readSolvedPoseFile(sessionDir)
    if (
      !solved ||
      solved.source !== 'colmap.poses.json' ||
      solved.degenerate ||
      solved.poses.size !== manifest.registeredImages ||
      [...solved.poses.keys()].some((f) => !files.includes(f))
    )
      return []

    // COLMAP supplies the registered filenames. Its own coordinates have
    // arbitrary scale. Like the editor, use only the recorded device poses.
    const frames: RegisteredPhotoFrame[] = []
    const runs = new Set<unknown>()
    const observed = new Set<string>()
    const records = await readKeyframes(sessionDir)
    for (const record of records) {
      const { file, index, pose, intrinsics, epoch, arRunId } = record
      if (!file || !solved.poses.has(file)) continue
      if (typeof index !== 'number' || file !== `kf-${String(index).padStart(5, '0')}.jpg` || observed.has(file)) return []
      observed.add(file)
      runs.add(arRunId ?? null)
      if (!pose?.position || !pose.rotation || !intrinsics || typeof epoch !== 'number') continue
      // No default pose, field of view or centre. The triangulator validates
      // each individual number before projecting.
      frames.push({ index, epoch, pose, intrinsics } as RegisteredPhotoFrame)
    }
    if (runs.size !== 1) return []
    const proposed = triangulateSightings(frames, tags)
    if (!proposed.length) return []
    // A solve may be left over after file replacement. Check bytes with the
    // solver's own routine only when a proposal could otherwise be returned.
    if ((await frameFingerprint(sessionDir, files)) !== manifest.inputFingerprint) return []
    const byIndex = new Map(tags.map((t) => [t.index, t]))
    return await Promise.all(
      proposed.map(async (p) => {
        const revisions = await Promise.all(p.observations.map((o) => frameTagRevision(sessionId, byIndex.get(o.frameIndex)!)))
        const fingerprint = JSON.stringify([scanId, sessionId, manifest.inputFingerprint, p, revisions])
        const id = 'pc-' + createHash('sha256').update(fingerprint).digest('hex').slice(0, 32)
        return { ...p, id, scanId }
      }),
    )
  } catch {
    // Missing, obsolete or disappearing evidence is not a proposal.
    return []
  }
}
