/** Local selection only. Never put a tag, camera pose, score or reason on a pool request. */
import { readQuestFile } from '../quest_frame_tags.ts'
import { roomDetections } from '../../src/shared/quest-frame-tags.ts'
import { sampleEvenly } from '../sample_even.ts'

export type Attention = { rare: number; weak: number; directions: number }
type View = { name: string; direction?: string; labels: string[]; weak: string[]; blurry: boolean }
type Pose = { rotation?: { x: number; y: number; z: number; w: number } }

// Use heading as a coverage proxy only within one tracking run. Never infer
// distance or occupancy from the presence of a camera pose.
function direction(pose: Pose | undefined) {
  const q = pose?.rotation
  if (!q || ![q.x, q.y, q.z, q.w].every(Number.isFinite)) return
  const { x, y, z, w } = q
  if (Math.abs(Math.hypot(x, y, z, w) - 1) > 0.01) return
  const pitch = 2 * (x * w - y * z)
  if (Math.abs(pitch) > 0.62) return pitch > 0 ? 'up' : 'down'
  return String(
    (8 + Math.round((Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) * 4) / Math.PI)) % 8,
  )
}

export async function prioritizeViews(dir: string, files: string[], limit: number) {
  if (files.length <= limit || limit < 2 || files.length > 2000) return
  const bytes = await readQuestFile(dir + '/keyframes.jsonl', 16 << 20).catch(() => null)
  if (!bytes) return
  const views = new Map<string, View>()
  const frequency = new Map<string, number>()
  const epochs = new Set<string>()
  let anyDepth = false
  for (const line of bytes.toString('utf8').split('\n')) {
    if (!line.trim()) continue
    if (line.length > 32768) return
    const row = JSON.parse(line)
    if (
      !Number.isSafeInteger(row?.index) ||
      row.index < 0 ||
      row.file !== 'kf-' + String(row.index).padStart(5, '0') + '.jpg' ||
      views.has(row.file)
    )
      return
    if (row.depth) anyDepth = true
    const tags = roomDetections(row.frameTags).filter((t) => t.confidence >= 0.3)
    const labels = [...new Set(tags.map((t) => t.label))]
    for (const label of labels) frequency.set(label, (frequency.get(label) ?? 0) + 1)
    const heading =
      !row.poseUnavailable &&
      typeof row.arRunId === 'string' &&
      row.arRunId &&
      Number.isSafeInteger(row.epoch)
        ? direction(row.pose)
        : undefined
    if (heading) epochs.add(JSON.stringify([row.arRunId, row.epoch]))
    views.set(row.file, {
      name: row.file,
      direction: heading,
      labels,
      weak: tags.filter((t) => t.confidence < 0.6).map(t => t.label),
      blurry: Number(row.motionBlurPx) > 3,
    })
  }
  if (views.size !== files.length || files.some((name) => !views.has(name))) return
  const rare = (view: View) =>
    view.labels.filter((label) => frequency.get(label)! <= Math.max(2, files.length * 0.05))
  const headings = epochs.size === 1
  const priorities = new Set<string>()
  const labels = new Set<string>()
  const directions = new Set<string>()
  const reserve = Math.max(1, Math.floor(limit / 2))
  // Preserve at least half the budget for the rest of the walk.
  const base = sampleEvenly(files, limit - reserve)
  for (const name of base) {
    const view = views.get(name)!
    if (view.blurry) continue
    view.labels.forEach(label => labels.add(label))
    if (view.direction) directions.add(view.direction)
  }
  for (let i = 0; i < reserve; i++) {
    let best: View | undefined,
      score = 0
    for (const name of files) {
      const view = views.get(name)!
      if (base.includes(name) || priorities.has(name) || view.blurry) continue
      const novel = rare(view).some((label) => !labels.has(label))
      const gap = headings && view.direction && !directions.has(view.direction)
      const weak = view.weak.some((label) => !labels.has(label))
      const rank = (novel ? 3 : 0) + (gap ? 2 : 0) + (weak ? 2 : 0)
      if (rank > score) {
        score = rank
        best = view
      }
    }
    if (!best) break
    priorities.add(best.name)
    if (best.direction && headings && !directions.has(best.direction)) {
      directions.add(best.direction)
    }
    best.labels.forEach((label) => labels.add(label))
  }
  function sample(n: number) {
    if (!priorities.size) return sampleEvenly(files, n)
    const keep = new Set([...priorities, ...base])
    for (const name of sampleEvenly(
      files.filter((f) => !keep.has(f)),
      n - keep.size,
    ))
      keep.add(name)
    return files.filter((f) => keep.has(f))
  }
  function describe(names: string[]): Attention | undefined {
    const picked = names.filter((f) => priorities.has(f)).map((f) => views.get(f)!)
    if (!picked.length) return
    const otherDirections = new Set(names.filter(name => !priorities.has(name)).map(name=>views.get(name)?.direction))
    const gaps = new Set(picked.map(view => view.direction).filter(heading=>heading && !otherDirections.has(heading)))
    return {
      rare: picked.filter((v) => rare(v).length > 0).length,
      weak: picked.filter((v) => v.weak.length > 0).length,
      directions: headings ? gaps.size : 0,
    }
  }
  return { sample, describe, priorities: [...priorities], anyDepth }
}
