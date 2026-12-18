/** One purpose-built, bounded request for saved photograph observations.
 * The ordinary capture prompt asks for a full inventory record, all of
 * which except these three fields would immediately be discarded. */
import { knownRoomLabel, NANODET_OBJECT_LABELS, ROOM_OBJECT_LABELS } from '../src/shared/quest-frame-tags.ts'
import { normalizeDetections, type BoxOrder, type RawDetection } from './prompt.ts'

const vocabulary = [...ROOM_OBJECT_LABELS, ...NANODET_OBJECT_LABELS].join(', ')

export function questTagPrompt(order: BoxOrder, compact = false) {
  const box = order === 'y-first' ? '"box_2d" [top,left,bottom,right]' : '"bbox_2d" [left,top,right,bottom]'
  return `Locate up to ${compact ? 3 : 8} clearly visible objects in this image, largest first. Use tight boxes on individual objects. Do not guess hidden objects or label small fragments. Ignore people, writing and identity. Use [] if none match.
Return only a JSON array. Each element must contain exactly "label", ${box} in integers 0 to 1000, and "confidence" from 0 to 1. No descriptions, markdown or extra keys.
Choose each label from this list: ${vocabulary}.`
}

// Models sometimes use the capture vocabulary. Only whole, curated class
// names can be mapped. Never extract the last word of a free-text label.
const aliases = new Map(Object.entries({
  sofa: 'couch', plant: 'potted plant', 'house plant': 'potted plant', television: 'TV',
  armchair: 'chair', 'office chair': 'chair', 'cell phone': 'phone', 'mobile phone': 'phone',
  fridge: 'refrigerator', 'kitchen cabinet': 'cabinet', cabinets: 'cabinet', cupboard: 'cabinet',
  countertop: 'counter', 'kitchen counter': 'counter', island: 'kitchen island', stovetop: 'cooktop',
  'coffee maker': 'coffee machine', 'extractor hood': 'range hood', 'kitchen hood': 'range hood',
  bookshelf: 'shelf', bookcase: 'shelf', 'computer monitor': 'monitor', 'coffee table': 'table',
}))

function label(value: unknown) {
  if (typeof value !== 'string' || value.length > 32) return
  const name = value.trim().toLowerCase()
  return knownRoomLabel(aliases.get(name) ?? name)
}

/** A clipped reply must not become a successful checkpoint. Keep genuine
 * empty arrays and fully formed but out-of-vocabulary observations empty. */
export function parseQuestTags(text: string, order: BoxOrder): RawDetection[] | null {
  let items: unknown
  try { items = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) } catch { return null }
  if (!Array.isArray(items)) return null
  const valid = []
  let formed = 0
  for (const item of items.slice(0, 8)) {
    const box = item?.bbox ?? item?.bbox_2d ?? item?.box_2d
    // Gemma sometimes emits its standard label/box pair without confidence.
    // In that case keep the usual default score from normalizeDetections.
    if (typeof item?.label !== 'string' || !item.label.trim() || !Array.isArray(box) ||
        box.length !== 4 || !box.every(v => typeof v === 'number' && v >= 0 && v <= 1000) ||
        box[0] >= box[2] || box[1] >= box[3] ||
        (item.confidence !== undefined && (!Number.isFinite(item.confidence) ||
          item.confidence < 0 || item.confidence > 100))) continue
    formed++
    const name = label(item.label)
    if (!name) continue
    valid.push({ label: name, confidence: item.confidence, bbox: item.bbox, bbox_2d: item.bbox_2d, box_2d: item.box_2d })
  }
  if (items.length && !formed) return null
  return normalizeDetections(valid, order).flatMap(d => {
    const name = label(d.label)
    return name ? [{ ...d, label: name, description: name }] : []
  })
}
