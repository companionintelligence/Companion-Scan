import { isServerSessionId } from '../shared/session-id.ts'
import { majorityEpoch } from '../shared/keyframe-epoch.ts'
import { savedFrameTags } from '../shared/quest-frame-tags.ts'
import { readFrame, SESSION_MAX_FRAMES, keyframeFileName } from './mac-splat-plan.ts'

export type Layer = 'photo' | 'plan' | 'points' | 'splat' | 'room'
type WalkRef = { sessionId?: string | null; filename: string }

// storeUploadedScan prefixes the capture export name with its receipt time
// and may add an eight-hex collision suffix. Never accept derivatives or paths.
const uploadedWalk = /^\d{13}_room-scan-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d(?:-[0-9a-f]{8})?\.glb$/
export function walkBase({ sessionId, filename }: WalkRef): string | null {
  if (!isServerSessionId(sessionId)) return null
  if (filename !== sessionId + '.glb' && !uploadedWalk.test(filename)) return null
  return '/scans/' + encodeURIComponent(filename.slice(0, -4))
}
export function canReviewWalk(scan: WalkRef): boolean {
  return walkBase(scan) !== null
}
export function reviewInput(
  scanId: string,
  sessionId: string,
  session: Record<string, unknown>,
  response: unknown,
  filename = sessionId + '.glb',
) {
  // Direct uploads are linked by finalize, with no registeredScanId. A later
  // frames-only session following the upload cannot claim the original walk.
  const direct = uploadedWalk.test(filename)
  if (
    !scanId ||
    !canReviewWalk({ sessionId, filename }) ||
    session.sessionId !== sessionId ||
    session.glbFilename !== filename ||
    (session.registeredScanId !== scanId && (!direct || session.registeredScanId != null)) ||
    (direct &&
      (session.followsGlbFilename != null ||
        typeof session.finalizedAt !== 'string' ||
        !Number.isFinite(Date.parse(session.finalizedAt)))) ||
    !Array.isArray(session.keyframeIndices)
  )
    throw Error('Scan changed')
  const list = Array.isArray(response) ? response : (response as { frames?: unknown } | null)?.frames
  const ids = new Set(session.keyframeIndices.slice(0, SESSION_MAX_FRAMES))
  const seen = new Set<number>()
  const tags = new Map(
    savedFrameTags(session.frameTags, SESSION_MAX_FRAMES).map((t) => [t.index, t.detections]),
  )
  const frames = (Array.isArray(list) ? list : [])
    .slice(0, SESSION_MAX_FRAMES)
    .flatMap((item) => {
      const f = readFrame(item, sessionId)
      if (!f || item.scanId !== scanId || !ids.has(f.index) || seen.has(f.index)) return []
      seen.add(f.index)
      return [{
        ...f,
        // recordEpoch falls back to zero for invalid wire values. This cannot
        // count as explicit evidence for a paired plan in segment zero.
        epochKnown: f.epochKnown && f.epoch === item.epoch && Number.isSafeInteger(f.epoch),
        device: f.posed && item.poseSource === 'device',
        tags: tags.get(f.index) ?? [],
      }]
    })
    .sort((a, b) => a.index - b.index)
  if (!frames.length) throw Error('No retained photos')
  const epoch = majorityEpoch(frames.filter((f) => f.device).map((f) => f.epoch))
  const tracked = frames.filter((f) => f.device && f.epoch === epoch)
  const counts = new Map<string, number>()
  for (const f of frames)
    for (const label of new Set(f.tags.map((t) => t.label))) counts.set(label, 1 + (counts.get(label) ?? 0))
  return { frames, tracked, counts, total: frames.reduce((n, f) => n + f.tags.length, 0) }
}

export type Walk = ReturnType<typeof reviewInput>
export type Frame = Walk['frames'][number]

/** COLMAP stores 3x4 world-to-camera matrices even for the historical cameraToWorld key. */
export function solvedViews(raw: unknown, frames: Pick<Frame, 'index'>[]) {
  const keys = new Map(frames.map((f) => [keyframeFileName(f.index), f.index]))
  const views = new Map<number, number[]>()
  if (!Array.isArray(raw)) return views
  for (const row of raw.slice(0, SESSION_MAX_FRAMES)) {
    const id = keys.get(row?.file)
    const m = row?.cameraToWorld
    if (
      id === undefined ||
      !Array.isArray(m) ||
      m.length !== 3 ||
      !m.every(
        (r) => Array.isArray(r) && r.length === 4 && r.every((v) => Number.isFinite(v) && Math.abs(v) < 1e6),
      )
    )
      continue
    const [a, b, c] = m
    const out: number[] = []
    for (let i = 0; i < 3; i++) out.push(a[i], -b[i], -c[i], -(a[i] * a[3] + b[i] * b[3] + c[i] * c[3]))
    views.set(id, [...out, 0, 0, 0, 1])
  }
  return views
}

type Tag = Frame['tags'][number]

/** Resolve vertical field of view by frame. Two different focal lengths can
 * share a resolution. Invalid references fall back to the frame's own FOV. */
export function walkLenses(raw: unknown, frames: Pick<Frame, 'index' | 'intrinsics'>[]) {
  const result = new Map<number, { fy: number; height: number }>()
  if (!raw || typeof raw !== 'object') return result
  const source = raw as { camera?: unknown; otherCameras?: unknown; frames?: unknown }
  const others = Array.isArray(source.otherCameras) ? source.otherCameras : []
  if (others.length >= SESSION_MAX_FRAMES) return result
  const cameras = [source.camera, ...others].map(value => {
    if (!value || typeof value !== 'object') return null
    const { fy, width, height } = value as Record<string, unknown>
    const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
    return valid(fy) && valid(width) && valid(height) ? { fy, width, height } : null
  })
  const assignments = new Map<string, number>()
  const rows = Array.isArray(source.frames) ? source.frames.slice(0, SESSION_MAX_FRAMES) : []
  const indexed = rows.some(row => row && Object.hasOwn(row, 'cameraIndex'))
  if (indexed) {
    for (const row of rows) {
      if (typeof row?.file !== 'string') continue
      const id = row.cameraIndex
      const valid = !assignments.has(row.file) && Number.isSafeInteger(id) && id >= 0 && id < cameras.length
      assignments.set(row.file, valid ? id : -1)
    }
  }
  // Old solves have no cameraIndex. Accept an unambiguous matching lens
  // without scanning the entire set of cameras again for each photo.
  const fallback = new Map<string, (typeof cameras)[number]>()
  for (const { index, intrinsics: { width, height } } of frames) {
    const id = assignments.get(keyframeFileName(index))
    const matches = (camera: (typeof cameras)[number]) =>
      camera && (!width || !height || Math.abs(width * camera.height - height * camera.width) <= camera.width + camera.height)
    if (indexed) {
      // The server can omit dimensions after rejecting a missing or
      // incompatible JPEG. An index alone cannot validate its calibration.
      if (!(width && height && width > 0 && height > 0)) continue
      const camera = id === undefined ? null : cameras[id]
      if (camera && matches(camera)) result.set(index, camera)
      continue
    }
    const size = width + 'x' + height
    if (!fallback.has(size)) {
      const compatible = cameras.filter(matches)
      const exact = compatible.filter(c => c && c.width === width && c.height === height)
      const candidates = exact.length ? exact : compatible
      fallback.set(size, candidates.length === 1 ? candidates[0]! : null)
    }
    const camera = fallback.get(size)
    if (camera) result.set(index, camera)
  }
  return result
}

/** One outline for nearly identical regions. Preserve disagreements instead of
 * turning one guess into an authoritative label. The stored boxes stay intact. */
export function groupedTags(tags: Tag[]) {
  const groups: { bbox: Tag['bbox']; labels: string[] }[] = []
  for (const tag of [...tags].sort((a, b) => b.confidence - a.confidence)) {
    const [x, y, r, b] = tag.bbox
    const group = groups.find(({ bbox: [l, t, u, v] }) => {
      const overlap =
        Math.max(0, Math.min(u, r) - Math.max(x, l)) * Math.max(0, Math.min(b, v) - Math.max(y, t))
      return overlap >= 0.8 * ((r - x) * (b - y) + (u - l) * (v - t) - overlap)
    })
    if (!group) groups.push({ bbox: tag.bbox, labels: [tag.label] })
    else if (!group.labels.includes(tag.label)) group.labels.push(tag.label)
  }
  return groups
}

/** Start on a clear observation. Don't prefer a crowded frame of weak guesses. */
export function openingFrame(frames: Frame[]) {
  let best = frames[0]!,
    score = -Infinity
  for (const f of frames) {
    const distinct = groupedTags(f.tags)
    const value =
      Math.max(0, ...f.tags.map((t) => t.confidence)) +
      0.12 * Math.min(3, distinct.length) -
      0.35 * distinct.filter((t) => t.labels.length > 1).length
    if (value > score) {
      score = value
      best = f
    }
  }
  return best
}

/** A tracking reset creates a different coordinate space. Never connect segments
 * across it or imply that the camera path is a surveyed room boundary. */
export function pathDiagram(frames: Frame[]) {
  if (frames.length < 2 || frames.some((f) => !f.device || f.epoch !== frames[0]!.epoch)) return null
  const xs = frames.map((f) => f.pose.position.x),
    zs = frames.map((f) => f.pose.position.z)
  const left = Math.min(...xs),
    top = Math.min(...zs)
  const w = Math.max(...xs) - left,
    h = Math.max(...zs) - top
  if (!Number.isFinite(w + h) || Math.max(w, h) < 0.05) return null
  const scale = Math.min(760 / w, 350 / h)
  const points = xs.map(
    (x, i) =>
      [
        Math.round(450 + (x - left - w / 2) * scale),
        Math.round(290 + (zs[i]! - top - h / 2) * scale),
      ] as const,
  )
  const [start, end] = [points[0]!, points[points.length - 1]!]
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 540" fill="#15343d" font-family="system-ui,sans-serif">
    <text x="38" y="46" font-size="27" font-weight="600">Camera path from above</text>
    <text x="38" y="77" font-size="19">No measured floor plan was saved. Showing the longest tracking segment.</text>
    <polyline fill="none" stroke="#1d8279" stroke-linejoin="round" stroke-width="3" points="${points.join(' ')}"/>
    ${points.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="#1d8279"/>`).join('')}
    <circle cx="${start[0]}" cy="${start[1]}" r="11" stroke="#fff" stroke-width="3"/>
    <circle cx="${end[0]}" cy="${end[1]}" r="8" fill="#c15819" stroke="#fff" stroke-width="2"/>
    <circle cx="49" cy="509" r="8"/><circle cx="162" cy="509" r="8" fill="#c15819"/>
    <text x="68" y="515" font-size="18">Start</text><text x="181" y="515" font-size="18">End</text>
    <text x="860" y="515" text-anchor="end" font-size="18">${frames.length} recorded positions</text>
  </svg>`
}

/**
 * A measured room can be reconstructed from a shorter marked segment.
 * Use the model's own capture frame, never the most frequent frame or a
 * default zero for a photo whose tracking segment was not recorded.
 */
export function roomFrames(walk: Walk, info?: Record<string, unknown>): Frame[] {
  if (
    !info ||
    (info.source !== 'planes' && info.source !== 'mesh') ||
    info.poseSource !== 'capture' ||
    info.scale === 'relative' ||
    !Number.isSafeInteger(info.epoch)
  ) return []
  return walk.frames.filter((f) => f.device && f.epochKnown && f.epoch === info.epoch)
}

export function matchesRoom(walk: Walk, info?: Record<string, unknown>): info is Record<string, unknown> & { epoch: number } {
  return roomFrames(walk, info).length > 0
}

/** Preserve raw predictions. Hide weak single-frame guesses in the default
 * photo view without hiding them from an explicit label search. */
export function visibleTags(tags: Tag[], stronger: boolean, filter: string) {
  const matches = groupedTags(tags)
  if (filter) return matches.filter((m) => m.labels.includes(filter))
  if (!stronger) return matches
  return matches.filter(
    (m) => m.labels.length === 1 && tags.some((t) => t.bbox === m.bbox && t.confidence >= 0.6),
  )
}

/** A retrain publishes the PLY and report separately. Check the report on
 * every selection and on both sides of each download before displaying it. */
export async function readWalkSplat(
  walk: Walk, scanId: string, sessionId: string, maxSplats: number,
  report: () => Promise<unknown>, download: () => Promise<ArrayBuffer>, loaded?: string,
) {
  const info = await report() as Record<string, unknown> | null
  const count = info?.gaussianCount
  if (!walk.tracked.length || walk.frames.some(f => f.device && f.epoch !== walk.tracked[0]!.epoch) ||
      !info || info.status !== 'ok' || info.scanId !== scanId || info.sessionId !== sessionId ||
      info.poseFrame !== 'capture' || (info.otherEpochFrames !== undefined && info.otherEpochFrames !== 0) ||
      (info.quality as {degenerate?:boolean} | undefined)?.degenerate ||
      typeof info.createdAt !== 'string' || !Number.isFinite(Date.parse(info.createdAt)) ||
      typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > maxSplats)
    throw Error('No matching splat')
  const revision = JSON.stringify(info)
  if (loaded === revision) return
  const bytes = await download()
  const head = new TextDecoder().decode(bytes.slice(0, 8192))
  if (Number(/^element vertex (\d+)\r?$/m.exec(head)?.[1]) !== count ||
      !/^end_header\r?$/m.test(head) || revision !== JSON.stringify(await report()))
    throw Error('Splat changed')
  return { bytes, revision }
}
