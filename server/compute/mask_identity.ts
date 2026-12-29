import * as fs from 'node:fs/promises'

interface Instance {
  label: string
  bboxPx: number[]
  review: string[]
  maskPng: string
}
interface Frame {
  file: string
  sha256: string
  depthSha256: string
  recordSha256: string
  instances: Instance[]
}
interface Track {
  label: string
  views: Record<string, number>
}
interface Batch {
  schemaVersion: number
  scanId: string
  sessionId: string
  engine: string
  frames: Frame[]
  objects: Track[]
}

/** The first view seeds the exported rgbd ID and any edits to it. Preserve
 * that order only if the exact same observation survives a rerun with one
 * unambiguous partner in both directions. Copy no old masks, IDs or poses. */
export async function retainMaskSeeds(path: string, next: Batch): Promise<boolean> {
  if (!next.scanId || !next.sessionId || !next.objects.length || next.engine === 'megadetector-sam2') return false
  let prior: Batch
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.size > 32 << 20) return false
    prior = JSON.parse(await fs.readFile(path, 'utf8'))
    if (prior?.schemaVersion !== 1 || prior.engine !== next.engine || prior.scanId !== next.scanId ||
        prior.sessionId !== next.sessionId || !Array.isArray(prior.objects) || prior.objects.length > 192 ||
        !Array.isArray(prior.frames) || prior.frames.length > 16) return false
  } catch { return false }

  const frames = new Map(next.frames.map(frame => [frame.file, frame]))
  const owners = new Map<string, Track | null>()
  for (const old of prior.objects) {
    if (!old?.views || typeof old.views !== 'object' || Object.keys(old.views).length > 16 ||
        typeof old.label !== 'string') return false
    for (const [name, index] of Object.entries(old.views)) {
      const frame = prior.frames.find(f => f?.file === name)
      const now = frames.get(name)
      if (!frame || !now || !Number.isInteger(index) || frame.sha256 !== now.sha256 ||
          !frame.depthSha256 || frame.depthSha256 !== now.depthSha256 ||
          !frame.recordSha256 || frame.recordSha256 !== now.recordSha256) continue
      const mask = frame.instances?.[index]
      if (!mask || mask.label !== old.label || mask.review?.length !== 0 || !mask.maskPng ||
          !Array.isArray(mask.bboxPx) || mask.bboxPx.length !== 4 || !mask.bboxPx.every(Number.isInteger)) continue
      for (const [i, item] of now.instances.entries()) {
        if (item.label !== mask.label || item.review?.length !== 0 || item.maskPng !== mask.maskPng ||
            JSON.stringify(item.bboxPx) !== JSON.stringify(mask.bboxPx)) continue
        const key = name + ':' + i
        owners.set(key, owners.has(key) ? null : old)
      }
    }
  }
  const matches = new Map<Track, Set<Track | null>>()
  const count = new Map<Track, number>()
  for (const track of next.objects) {
    const candidates = new Set<Track | null>()
    for (const [name, index] of Object.entries(track.views)) {
      const old = owners.get(name + ':' + index)
      if (old !== undefined) candidates.add(old)
    }
    matches.set(track, candidates)
    for (const old of candidates) if (old) count.set(old, (count.get(old) ?? 0) + 1)
  }
  let changed = false
  for (const [track, candidates] of matches) {
    const [old] = candidates
    if (!old || candidates.size !== 1 || count.get(old) !== 1 || track.label !== old.label) continue
    const seed = Object.keys(old.views)[0]
    if (Object.keys(track.views)[0] === seed || owners.get(seed + ':' + track.views[seed]) !== old) continue
    track.views = { [seed]: track.views[seed], ...track.views }
    changed = true
  }
  return changed
}
