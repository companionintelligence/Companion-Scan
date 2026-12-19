/** Quest NanoDet observations are in JPEG coordinates. They have no depth or world-space identity. */
export interface FrameDetection {
  label: string
  confidence: number
  bbox: [number, number, number, number]
}

// NanoDet may propose more candidates than the phone should show. Only a
// matching track on the phone can make use of the gap between these floors.
export const NANODET_MIN_SCORE = Math.fround(0.38)
export const PREVIEW_HINT_MIN_SCORE = 0.45

export interface QuestFrameTags {
  index: number
  detections: FrameDetection[]
}

// Match vision/NanoDet.kt, including its exclusion of people. A model label is never a free-text note, path or name.
// NanoDet output classes 1–79 in model order. Class zero is a person and is always excluded.
export const NANODET_OBJECT_LABELS = Object.freeze((
  'bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,' +
  'parking meter,bench,bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella,' +
  'handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove,' +
  'skateboard,surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,banana,apple,' +
  'sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed,' +
  'dining table,toilet,TV,laptop,mouse,remote,keyboard,phone,microwave,oven,toaster,sink,' +
  'refrigerator,book,clock,vase,scissors,teddy bear,hair dryer,toothbrush'
).split(','))
// The model ids above are part of the native wire format. A Hub can also
// recognize room fixtures. Never append these to NanoDet's class table.
export const ROOM_OBJECT_LABELS = Object.freeze([
  'cabinet', 'counter', 'cooktop', 'range hood', 'kitchen island', 'dishwasher',
  'coffee machine', 'plate', 'cutting board', 'table', 'desk', 'shelf', 'lamp',
  'door', 'window', 'curtain', 'mirror', 'rug', 'dresser', 'wardrobe', 'stool',
  'monitor', 'printer', 'pillow', 'picture', 'trash can', 'drawer', 'fan',
])
const roomLabels = new Set(ROOM_OBJECT_LABELS)
const labels = new Map(NANODET_OBJECT_LABELS.map(label => [label.toLowerCase(), label]))

/** Exact common nouns only. Do not extract a noun from a possibly identifying free-text description. */
export function knownFrameLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 32 ? labels.get(value.trim().toLowerCase()) : undefined
}

const unit = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1

/** Exact closed vocabulary for saved room observations, including Hub results. */
export function knownRoomLabel(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 32) return
  const name = value.trim().toLowerCase()
  return labels.get(name) ?? (roomLabels.has(name) ? name : undefined)
}

/** Copy only known properties, both at upload and when reading older or backfilled records. */
export function frameDetections(raw: unknown): FrameDetection[] {
  return acceptedDetections(raw, knownFrameLabel)
}

export function roomDetections(raw: unknown): FrameDetection[] {
  return acceptedDetections(raw, knownRoomLabel)
}

function acceptedDetections(raw: unknown, accept: typeof knownFrameLabel): FrameDetection[] {
  const detections: FrameDetection[] = []
  if (!Array.isArray(raw)) return detections
  for (const tag of raw.slice(0, 8)) {
    const label = accept(tag?.label)
    if (!label) continue
    const { confidence, bbox } = tag
    if (!unit(confidence) || !Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(unit)) continue
    const [left, top, right, bottom] = bbox
    if (left < right && top < bottom) detections.push({ label, confidence, bbox: [left, top, right, bottom] })
  }
  return detections
}

export function addFrame(frames: Map<number, QuestFrameTags>, index: unknown, raw: unknown, limit: number) {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= limit) return
  const detections = roomDetections(raw)
  if (detections.length) frames.set(index, { index, detections })
}

export const ordered = (frames: Map<number, QuestFrameTags>) => [...frames.values()].sort((a, b) => a.index - b.index)

/** Sidecars may come from uploads or offline jobs. Revalidate before exposing a saved summary. */
export function savedFrameTags(raw: unknown, limit: number): QuestFrameTags[] {
  if (!Array.isArray(raw)) return []
  const frames = new Map<number, QuestFrameTags>()
  for (const item of raw.slice(0, limit)) addFrame(frames, item?.index, item?.detections, limit)
  return ordered(frames)
}

/** A citation is only valid for this session, original frame and exact ordered list of boxes.
 * The server and viewer each compute it after validating the saved frame. It carries no access. */
export async function frameTagRevision(sessionId: string, frame: QuestFrameTags): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([sessionId, frame.index, frame.detections]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Original camera indexes survive gaps in retention. Only the matching capture may claim the photos. */
export function retainedFrameTags(meta: Record<string, unknown>, sessionId: string | null, files: readonly string[]): QuestFrameTags[] {
  if (meta['source'] !== 'quest-passthrough' || !sessionId || meta['sessionId'] !== sessionId || !files.length) return []
  const retained = new Set<number>()
  for (const file of files) {
    const match = /^kf-(\d{5})\.jpg$/.exec(file)
    if (match) retained.add(Number(match[1]))
  }
  return savedFrameTags(meta['frameTags'], 2000).filter(frame => retained.has(frame.index))
}
