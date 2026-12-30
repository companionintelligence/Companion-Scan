/**
 * Inference prompt template and response parser.
 *
 * The prompt is designed to elicit a strict JSON array from LFM2.5-VL
 * (or any capable VLM) with no surrounding prose.
 *
 * Must stay in sync with root prompt.ts (the server's copy — see that
 * file's header). sync.test.ts checks the two match past this comment.
 */

/**
 * Example category nouns offered to the VLM, and the set canonicalizeLabel
 * folds recognised variants onto below. Shared by the prompt text and the
 * canonicalizer so the two can't drift apart. Not a closed vocabulary — real
 * captures include objects outside this list (e.g. "keyboard", "mug"); it's
 * only what "prefer a general noun" points at.
 */
export const CORE_LABELS: readonly string[] = [
  'sofa', 'chair', 'table', 'desk', 'tv', 'monitor', 'lamp', 'plant', 'bed',
  'shelf', 'cabinet', 'door', 'window', 'rug', 'sink', 'counter', 'picture',
  'pillow', 'tree', 'bush',
]

/** Optional outdoor nouns. This list guides detection, without imposing a closed vocabulary. */
export const STREET_LABELS: readonly string[] = [
  'car', 'bicycle', 'bus', 'truck', 'van', 'motorcycle', 'traffic light', 'traffic sign', 'street lamp', 'pole',
  'bench', 'fence', 'trash can', 'awning', 'fountain', 'tree', 'bush',
]

/** Built-in vocabularies only. A profile never selects a provider or changes where a frame is sent. */
const PROFILE_LABELS = {
  home: CORE_LABELS,
  indoor: CORE_LABELS,
  street: STREET_LABELS,
  office: [
    'desk', 'chair', 'table', 'monitor', 'laptop', 'keyboard', 'printer', 'phone', 'whiteboard', 'projector',
    'cabinet', 'shelf', 'lamp', 'door', 'window', 'plant', 'sofa', 'tv', 'bin', 'fire extinguisher',
  ],
  warehouse: [
    'pallet', 'box', 'rack', 'shelf', 'forklift', 'pallet jack', 'crate', 'bin', 'drum', 'cart',
    'conveyor', 'ladder', 'table', 'scale', 'door', 'sign', 'label', 'barcode', 'fire extinguisher', 'exit sign',
  ],
  restaurant: [
    'table', 'chair', 'booth', 'counter', 'plate', 'bowl', 'glass', 'cup', 'bottle', 'food',
    'menu', 'refrigerator', 'oven', 'stove', 'sink', 'dishwasher', 'shelf', 'cash register', 'sign', 'door',
  ],
  farm: [
    'tractor', 'trailer', 'fence', 'gate', 'barn', 'silo', 'trough', 'water tank', 'hose', 'tool',
    'crop', 'plant', 'tree', 'bush', 'cow', 'sheep', 'goat', 'pig', 'horse', 'chicken',
    'dog', 'cat', 'bird',
  ],
} as const

export type DetectionProfile = keyof typeof PROFILE_LABELS
/** Capture offers one name for the indoor default. The API accepts both spellings. */
export type CaptureProfile = Exclude<DetectionProfile, 'indoor'>

export function isDetectionProfile(value: unknown): value is DetectionProfile {
  return typeof value === 'string' && Object.hasOwn(PROFILE_LABELS, value)
}

export function detectionLabels(profile: DetectionProfile = 'home'): readonly string[] {
  return PROFILE_LABELS[profile]
}

/**
 * The boxes the detection prompt shows as examples. A small model copies them word for word: about one in five of
 * gemma4:e2b's boxes was one of these on 2026-12-16, in drawn rooms and in photos of a real one. parseDetections drops
 * an object with one, because it says nothing about where the object is.
 */
const EXAMPLE_GRID_BOX = [239, 221, 675, 781] as const
const EXAMPLE_BOX = [0.22, 0.24, 0.78, 0.68] as const

// The attributes ask for what Companion Memory keeps on a physical Thing (src/shared/object-facts.ts normalises the
// reply into its names and units). One RIGHT example carries all five, because a 4B model copies the example's
// shape far more reliably than it follows a list of rules; "null" is spelled out so it does not invent a brand or a
// weight it cannot see.
export function spatialDetectionPrompt(profile: DetectionProfile = 'home'): string {
  return `Look at this image and list up to 8 distinct visible objects as a JSON array, most prominent object first. Output ONLY the JSON array, no other text.
Each item must have these five keys: "label", "bbox", "confidence", "description", "attributes".
WRONG: {"box_2d": [${EXAMPLE_GRID_BOX.join(', ')}], ...} - never output the key "box_2d" or 0-1000 coordinates.
RIGHT: {"label": "plant", "bbox": [${EXAMPLE_BOX.join(', ')}], "confidence": 0.92, "description": "small fern, white pot", "attributes": {"name": "fern in white pot", "colors": ["green", "white"], "materials": ["ceramic"], "dimensions": "30 x 30 x 45 cm", "mass": "3 kg"}}
"bbox" is [x_min, y_min, x_max, y_max] as decimal fractions 0-1 of image width and height.
"label" is a general category noun, reused for every object of that kind — put distinguishing detail (colour, material, brand, style) in "description" instead, e.g. "chair" not "office chair", "sofa" not "couch". Prefer one of: ${detectionLabels(profile).join(', ')} — or another single general noun if none of those fit. Keep "description" under 7 words.
"attributes": "name" is a short specific name; "colors" and "materials" are lists of short lowercase words, main one first; "dimensions" is your estimate of length x width x height with a unit; "mass" is your estimate of its weight with a unit. Use null for anything you cannot tell.`
}

export const SPATIAL_DETECTION_PROMPT = spatialDetectionPrompt()

/**
 * The prompt for one object that fills the image (a crop or a thumbnail of it): Companion Memory's ThingVisionListener
 * reply (name, description, category, brand, model, condition, colors, materials, dimensions, mass, estimated value),
 * plus the scanner's own "label" and "confidence". describePrompt() adds what the object is already called. The example
 * is marked as another object's: shown an image with no clear object in it, qwen3-vl:4b copied a RIGHT example whole.
 */
export const DESCRIBE_PROMPT = `This image shows one object. Describe it as one JSON object. Output ONLY the JSON object, no other text.
Keys: "label", "confidence", "name", "description", "category", "brand", "model", "condition", "colors", "materials", "dimensions", "mass", "estimatedValue".
EXAMPLE, for a different object (never copy its values): {"label": "chair", "confidence": 0.9, "name": "black office chair", "description": "Mesh-back office chair on five castors", "category": "furniture", "brand": null, "model": null, "condition": "good", "colors": ["black"], "materials": ["mesh", "plastic"], "dimensions": "60 x 60 x 110 cm", "mass": "12 kg", "estimatedValue": "150 USD"}
"label" is a general category noun such as ${CORE_LABELS.slice(0, 8).join(', ')}. "condition" is one of new, like_new, good, fair, poor, broken. "dimensions" is your estimate of length x width x height with a unit, "mass" your estimate of its weight with a unit, "estimatedValue" what it would sell for, with a currency. Describe only what you can see in this image. Use null for anything you cannot tell, such as a brand you cannot read.`

/** Longest label hint describePrompt() passes on. A name, not a paragraph. */
const MAX_LABEL_HINT_CHARS = 60

/**
 * The label hint as it goes into a prompt: letters, digits, spaces and a little punctuation, at most 60 characters.
 * Anything else (quotes, newlines, braces) is dropped, so a hint cannot change the shape of the prompt around it.
 * Empty when nothing is left.
 */
export function cleanLabelHint(label: unknown): string {
  if (typeof label !== 'string') return ''
  const text = label.normalize('NFC').replace(/[^\p{L}\p{N} '\-.,&/]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return text.slice(0, MAX_LABEL_HINT_CHARS).trim()
}

/** DESCRIBE_PROMPT, with what the person or the scan already calls the object when there is a name for it. */
export function describePrompt(label?: string): string {
  const hint = cleanLabelHint(label)
  return hint ? `${DESCRIBE_PROMPT}\nIt has been called "${hint}": use that unless the image clearly shows something else.` : DESCRIBE_PROMPT
}

/**
 * The vision model's own words about an object's physical facts, before src/shared/object-facts.ts normalises
 * them into ObjectFacts (Companion Memory's names and canonical units). Keys follow Memory's ThingVisionListener
 * reply: free text and word lists, with units inside the strings ("45 x 40 x 90 cm", "12 kg").
 */
export interface RawObjectFacts {
  name?: string
  category?: string
  subcategory?: string
  brand?: string
  model?: string
  condition?: string
  colors?: string[] | string
  colorHex?: string
  materials?: string[] | string
  composition?: Record<string, number | string> | string
  dimensions?: string
  mass?: string
  volume?: string
  estimatedValue?: number | string
}

export interface RawDetection {
  label: string
  /** Normalized interior pixel from a local segmentation mask, in the same image as bbox. */
  maskPoint?: [number, number]
  /** Normalised [x1,y1,x2,y2] bounding box from VLM inference */
  bbox: [number, number, number, number]
  confidence: number
  description: string
  /** Physical facts the model gave, as it wrote them. Absent from engines that give none. */
  attributes?: RawObjectFacts
}

const MAX_DETECTIONS = 8

// Untuned starting point — no existing threshold in this pipeline to match.
// (The splat-detect pipeline's score/vote thresholds are a different,
// explicitly-uncalibrated system; see splat_detect.ts.) Cuts the long tail of
// low-confidence spurious detections before they become permanent scene pins.
const MIN_CONFIDENCE = 0.45

/** Longest attribute text kept, and most words in a colour or material list (Memory keeps at most 12). */
const MAX_ATTRIBUTE_CHARS = 200
const MAX_ATTRIBUTE_WORDS = 12

/** The RawObjectFacts keys whose value is one piece of text. */
const ATTRIBUTE_TEXT_KEYS = [
  'name', 'category', 'subcategory', 'brand', 'model', 'condition', 'colorHex', 'dimensions', 'mass', 'volume',
] as const

/**
 * Other names a model uses for an attribute: Memory's own snake_case, British spelling, a singular, and "weight" or
 * "size" for what the prompt asks as "mass" and "dimensions". Read only when the prompt's own key is absent.
 */
const ATTRIBUTE_ALIASES: Record<string, keyof RawObjectFacts> = {
  estimated_value: 'estimatedValue',
  color_hex: 'colorHex',
  colours: 'colors',
  colour: 'colors',
  color: 'colors',
  material: 'materials',
  weight: 'mass',
  size: 'dimensions',
}

/**
 * Synonyms that don't share a last-word token with their canonical form, so
 * canonicalizeLabel's suffix rule below can't catch them. Deliberately small
 * — extend as real VLM output shows new drift, not an attempt at a full
 * taxonomy.
 */
const LABEL_SYNONYMS: Record<string, string> = {
  couch: 'sofa',
  loveseat: 'sofa',
  sectional: 'sofa',
  armchair: 'chair',
  recliner: 'chair',
  television: 'tv',
  automobile: 'car',
  'traffic signal': 'traffic light',
  'garden bench': 'bench',
  'park bench': 'bench',
  'garbage can': 'trash can',
  'waste bin': 'trash can',
}

/**
 * Fold VLM label variants for the same physical object onto one canonical
 * string. The VLM is queried fresh per capture with no memory of prior
 * detections, so the same chair can come back as "office chair" one capture
 * and "chair" the next — and both same-frame dedup (isDuplicateDetection,
 * below) and cross-capture merge (findNearbyKey in src/spatial/resolver.ts)
 * match on exact label equality, so without this every wording variant
 * became a permanent new scene pin instead of updating the existing one.
 * Vocabulary stays open: a label with no known canonical form is returned
 * unchanged rather than dropped or forced into CORE_LABELS.
 */
function canonicalizeLabel(label: string): string {
  const synonym = LABEL_SYNONYMS[label]
  if (typeof synonym === 'string') return synonym
  const lastWord = label.split(/\s+/).pop()
  if (lastWord && CORE_LABELS.includes(lastWord)) return lastWord
  return label
}

/**
 * The order a model writes a box in when it answers in its own grounding format: x first ([x1, y1, x2, y2]) or y first
 * ([y1, x1, y2, x2]). The prompt asks for x first in fractions and that form is read x first whatever the model.
 */
export type BoxOrder = 'x-first' | 'y-first'

export function parseDetections(text: string, boxOrder: BoxOrder = 'x-first'): RawDetection[] {
  return normalizeDetections(replyItems(text).filter((item) => !hasExampleBox(item)), boxOrder)
}

/** Only complete replies count. Never hide a malformed row behind a low
 * score, and never lower the threshold that decides which boxes are shown. */
export function filteredOnly(text: string, order: BoxOrder): boolean {
  let raw: unknown
  try { raw = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')) }
  catch { return false }
  if (!Array.isArray(raw) || !raw.length) return false
  for (const item of raw) {
    if (typeof item?.confidence !== 'number' || !Number.isFinite(item.confidence) ||
        item.confidence < 0 || item.confidence > 100) return false
    const box = coerceDetection(item, order)
    if (!box || box.confidence >= MIN_CONFIDENCE || !hasPositiveArea(normalizeAllBboxes([box])[0]!)) return false
  }
  return true
}

/** Whether a reply holds an object whose box was copied from the prompt: a reply of nothing else is an answer with nothing in it. */
export function copiesExampleBox(text: string): boolean {
  return replyItems(text).some(hasExampleBox)
}

/** The items of the reply's JSON array, as the model wrote them. */
function replyItems(text: string): unknown[] {
  // 1. Try to parse a well-formed JSON array
  const full = tryParseArray(text)
  if (full !== null && full.length > 0) return full
  // 2. Salvage: model output may be truncated before the closing ']', or one item may not parse.
  //    Every item that is complete on its own is kept (completeArrayItems).
  return completeArrayItems(text)
}

function hasExampleBox(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return false
  const box = modelBox(item as Record<string, unknown>)?.box
  return box !== undefined && [EXAMPLE_GRID_BOX, EXAMPLE_BOX].some((example) => example.every((value, i) => box[i] === value))
}

export function normalizeDetections(arr: unknown[], boxOrder: BoxOrder = 'x-first'): RawDetection[] {
  const prepared = arr
    .map((item) => coerceDetection(item, boxOrder))
    .filter((det): det is RawDetection => det !== null)
  // Drop boxes that are degenerate (zero width/height) after clamping, or too
  // low-confidence to trust as a real, stable object — both would otherwise
  // produce useless or noisy placements downstream.
  const clamped = normalizeAllBboxes(prepared)
    .filter(hasPositiveArea)
    .filter((det) => det.confidence >= MIN_CONFIDENCE)
  return dedupeDetections(clamped).slice(0, MAX_DETECTIONS)
}

/**
 * The reply to DESCRIBE_PROMPT as one detection that covers the whole image (bbox [0, 0, 1, 1]), with every attribute
 * the model gave. The label is the model's, else `labelHint`, else "object". Not filtered by confidence: the person
 * asked about this one object, and a low confidence is shown to them, not hidden. Null when the reply holds no JSON
 * object at all.
 */
export function parseDescription(text: string, labelHint?: string): RawDetection | null {
  const found = firstJsonObject(text)
  if (!found) return null
  const rawLabel = typeof found['label'] === 'string' ? found['label'].trim().toLowerCase() : ''
  const hint = cleanLabelHint(labelHint).toLowerCase()
  const label = canonicalizeLabel(rawLabel || hint || 'object')
  const description = typeof found['description'] === 'string' && found['description'].trim()
    ? found['description'].trim().slice(0, MAX_ATTRIBUTE_CHARS)
    : `A ${label}`
  const attributes = coerceAttributes(found)
  return {
    label,
    bbox: [0, 0, 1, 1],
    confidence: coerceConfidence(found['confidence']),
    description,
    ...(attributes ? { attributes } : {}),
  }
}

function tryParseArray(text: string): unknown[] | null {
  const match = text.match(/\[\s*\{[\s\S]*\}[\s,]*\]/)
  if (!match) return null
  try {
    const p = JSON.parse(match[0])
    if (Array.isArray(p)) return p
  } catch { /* fall through */ }
  try {
    const p = JSON.parse(match[0].replace(/,\s*([\]}])/g, '$1'))
    if (Array.isArray(p)) return p
  } catch { /* fall through */ }
  return null
}

/** JSON.parse, then once more with trailing commas taken out; undefined when neither reads. */
function parseLenient(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch { /* fall through */ }
  try {
    return JSON.parse(text.replace(/,\s*([\]}])/g, '$1'))
  } catch { /* fall through */ }
  return undefined
}

/**
 * The objects of a JSON array of objects that each parse on their own, from the first `[{` on. The text is walked
 * with strings and nesting tracked, so an item is cut out where it closes at the array's own level, however deep its
 * own objects go. A reply that hit the model's token cap ends inside its last item: that item is dropped and every
 * item before it is kept. (Cutting at the last `}` in the text lost them all once items carried an `attributes`
 * object, because that brace can close the last item's attributes and not the item.) An item that does not parse is
 * skipped, not fatal.
 */
function completeArrayItems(text: string): unknown[] {
  const start = text.search(/\[\s*\{/)
  if (start === -1) return []
  const items: unknown[] = []
  let depth = 0
  let itemStart = -1
  let inString = false
  let escaped = false
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{' || ch === '[') {
      // Only an object is an item; a list in its place is walked past.
      if (depth === 0) itemStart = ch === '{' ? i : -1
      depth++
    } else if (ch === '}' || ch === ']') {
      // At the array's own level this is its closing bracket: the end.
      if (depth === 0) break
      depth--
      if (depth === 0 && itemStart !== -1) {
        const item = parseLenient(text.slice(itemStart, i + 1))
        if (item && typeof item === 'object' && !Array.isArray(item)) items.push(item)
        itemStart = -1
      }
    }
  }
  return items
}

/**
 * The first JSON object in a reply: the reply itself, the first object of an array, or the first `{` on, walked as
 * completeArrayItems walks an array. A reply cut off inside the object keeps the keys that were complete before the
 * cut. Null when there is none.
 */
function firstJsonObject(text: string): Record<string, unknown> | null {
  const whole = parseLenient(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''))
  if (whole && typeof whole === 'object') {
    const first = Array.isArray(whole) ? whole[0] : whole
    if (first && typeof first === 'object' && !Array.isArray(first)) return first as Record<string, unknown>
  }
  const open = text.indexOf('{')
  if (open === -1) return null
  let depth = 0
  let inString = false
  let escaped = false
  let lastComplete = -1
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{' || ch === '[') {
      depth++
    } else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) {
        const parsed = parseLenient(text.slice(open, i + 1))
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
      }
    } else if (ch === ',' && depth === 1) {
      lastComplete = i
    }
  }
  // Cut off inside the object. Cut right after a value, closing it is enough; cut inside one, the pairs before the
  // last top-level comma are kept.
  for (const candidate of [`${text.slice(open)}}`, lastComplete === -1 ? '' : `${text.slice(open, lastComplete)}}`]) {
    const parsed = candidate ? parseLenient(candidate) : undefined
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  }
  return null
}

/**
 * Boxes already on the 0–1 scale pass through. Only boxes still in pixel-space (a value
 * above 1) are divided, by the largest pixel value in the reply, which approximates the
 * frame size. Dividing every box by one reply-wide maximum let a single grid value
 * squash the fraction boxes beside it into slivers.
 */
function normalizeAllBboxes(dets: RawDetection[]): RawDetection[] {
  const pixelMax = dets.reduce(
    (m, d) => (d.bbox.some((v) => v > 1.001) ? Math.max(m, ...d.bbox) : m),
    0,
  )
  return dets.map((d) => {
    if (d.bbox.every((v) => v <= 1.001) || pixelMax <= 1) return { ...d, bbox: clampBbox(d.bbox) }
    return { ...d, bbox: clampBbox(d.bbox.map((v) => v / pixelMax) as [number, number, number, number]) }
  })
}

/** An object's four box numbers as the model wrote them and the key it wrote them under, or null without four numbers. */
function modelBox(d: Record<string, unknown>): { key: string, box: number[] } | null {
  const key = ['bbox', 'bbox_2d', 'box_2d'].find((k) => Array.isArray(d[k]))
  if (!key) return null
  const box = (d[key] as unknown[]).map((v) => Number(v))
  return box.length === 4 && box.every((v) => Number.isFinite(v)) ? { key, box } : null
}

/**
 * One box in whichever form the model used. The prompt asks for "bbox" as 0–1 fractions,
 * but a model often answers in its own grounding format, on a 0–1000 grid: Qwen-VL with
 * "bbox_2d", x first and Gemma with "box_2d", y first (`boxOrder`). An axis whose larger
 * value is above 1.5 is read as that grid and divided by 1000. The axes are read apart
 * because qwen3.5 writes some boxes with x in fractions and y on the grid
 * ([0.38, 219, 1.0, 594]; on a Quest 3 frame, 2026-11-29, every box of one reply, each on
 * its object once read this way). An axis of whole numbers beside a grid axis
 * ([0, 0, 1, 500]) is on the grid too: only a fraction such as 0.38 marks an axis as
 * fractions. Values above 1000 stay in pixels for normalizeAllBboxes. A sliver under 1% of
 * the frame is a misread, so it is dropped.
 */
function coerceBox(d: Record<string, unknown>, boxOrder: BoxOrder): [number, number, number, number] | null {
  const found = modelBox(d)
  if (!found) return null
  const { key, box } = found
  // A model that writes y first does so in its own format: the key "box_2d", or the grid under the key the prompt asks for.
  const ownFormat = key === 'box_2d' || Math.max(...box) > 1.5
  const [a1, b1, a2, b2] = box as [number, number, number, number]
  let [x1, y1, x2, y2] = boxOrder === 'y-first' && ownFormat ? [b1, a1, b2, a2] : [a1, b1, a2, b2]
  if (Math.max(...box) <= 1000) {
    const xGrid = Math.max(x1, x2) > 1.5
    const yGrid = Math.max(y1, y2) > 1.5
    const fraction = (a: number, b: number) => !Number.isInteger(a) || !Number.isInteger(b)
    const sx = xGrid || (yGrid && !fraction(x1, x2)) ? 1000 : 1
    const sy = yGrid || (xGrid && !fraction(y1, y2)) ? 1000 : 1
    x1 /= sx
    x2 /= sx
    y1 /= sy
    y2 /= sy
  }
  if (Math.abs(x2 - x1) < 0.01 || Math.abs(y2 - y1) < 0.01) return null
  return [x1, y1, x2, y2]
}

/** A model's confidence as 0–1: missing or unreadable is 0.8, a percentage (1–100) is divided by 100. */
function coerceConfidence(value: unknown): number {
  const parsed = Number(value)
  let confidence = Number.isFinite(parsed) ? parsed : 0.8
  if (confidence > 1 && confidence <= 100) confidence /= 100
  return Math.min(1, Math.max(0, confidence))
}

function coerceDetection(item: unknown, boxOrder: BoxOrder): RawDetection | null {
  if (typeof item !== 'object' || item === null) return null
  const d = item as Record<string, unknown>
  const label = typeof d['label'] === 'string' ? canonicalizeLabel(d['label'].trim().toLowerCase()) : ''
  const bbox = coerceBox(d, boxOrder)
  if (!label || !bbox) return null

  const confidence = coerceConfidence(d['confidence'])

  const description = typeof d['description'] === 'string' && d['description'].trim()
    ? d['description'].trim()
    : `A ${label}`

  // The prompt nests them under "attributes". A small model sometimes writes them beside "label" instead.
  const nested = d['attributes']
  const attributes = coerceAttributes(nested && typeof nested === 'object' && !Array.isArray(nested) ? nested as Record<string, unknown> : d)

  return {
    label,
    bbox: bbox as [number, number, number, number],
    confidence,
    description,
    ...(attributes ? { attributes } : {}),
  }
}

/** Trimmed text of at most MAX_ATTRIBUTE_CHARS, from a string or a finite number; undefined when empty or neither. */
function attributeText(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value
    : typeof value === 'number' && Number.isFinite(value) ? String(value)
    : ''
  const trimmed = text.replace(/\s+/g, ' ').trim().slice(0, MAX_ATTRIBUTE_CHARS).trim()
  return trimmed && trimmed.toLowerCase() !== 'null' ? trimmed : undefined
}

/** A word list as the model wrote it: up to 12 texts from an array, or one text it will be split from later. */
function attributeWords(value: unknown): string[] | string | undefined {
  if (Array.isArray(value)) {
    const words = value.map(attributeText).filter((w): w is string => w !== undefined).slice(0, MAX_ATTRIBUTE_WORDS)
    return words.length > 0 ? words : undefined
  }
  return attributeText(value)
}

/** {material: number or text} with up to 12 entries, or one text; undefined when there is none. */
function attributeComposition(value: unknown): Record<string, number | string> | string | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out: Record<string, number | string> = {}
    let count = 0
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      const name = attributeText(key)
      const share = typeof raw === 'number' && Number.isFinite(raw) ? raw : attributeText(raw)
      if (name === undefined || share === undefined || count >= MAX_ATTRIBUTE_WORDS) continue
      out[name] = share
      count++
    }
    return count > 0 ? out : undefined
  }
  return attributeText(value)
}

/**
 * The attributes of one object as the model wrote them: only RawObjectFacts keys (or an alias of one), text cut to
 * 200 characters, word lists to 12 words, and nothing that is empty or null. Undefined when nothing is left, so an
 * engine that gives none adds no key.
 */
function coerceAttributes(source: Record<string, unknown>): RawObjectFacts | undefined {
  const read = (key: keyof RawObjectFacts): unknown => {
    if (source[key] !== undefined && source[key] !== null) return source[key]
    for (const [alias, target] of Object.entries(ATTRIBUTE_ALIASES)) {
      if (target === key && source[alias] !== undefined && source[alias] !== null) return source[alias]
    }
    return undefined
  }
  const out: RawObjectFacts = {}
  for (const key of ATTRIBUTE_TEXT_KEYS) {
    const text = attributeText(read(key))
    if (text !== undefined) out[key] = text
  }
  const colors = attributeWords(read('colors'))
  if (colors !== undefined) out.colors = colors
  const materials = attributeWords(read('materials'))
  if (materials !== undefined) out.materials = materials
  const composition = attributeComposition(read('composition'))
  if (composition !== undefined) out.composition = composition
  const value = read('estimatedValue')
  if (typeof value === 'number' && Number.isFinite(value)) out.estimatedValue = value
  else {
    const text = attributeText(value)
    if (text !== undefined) out.estimatedValue = text
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function dedupeDetections(dets: RawDetection[]): RawDetection[] {
  const result: RawDetection[] = []
  for (const det of dets) {
    const existingIdx = result.findIndex((item) => isDuplicateDetection(item, det))
    if (existingIdx === -1) {
      result.push(det)
      continue
    }
    const existing = result[existingIdx]
    if (det.confidence > existing.confidence) {
      result[existingIdx] = det
    }
  }
  return result
}

function isDuplicateDetection(a: RawDetection, b: RawDetection): boolean {
  if (a.label !== b.label) return false
  if (bboxIou(a.bbox, b.bbox) >= 0.82) return true

  const ac = bboxCenter(a.bbox)
  const bc = bboxCenter(b.bbox)
  const centerDist = Math.hypot(ac.x - bc.x, ac.y - bc.y)
  const sizeDelta = Math.abs(bboxArea(a.bbox) - bboxArea(b.bbox))
  return centerDist <= 0.035 && sizeDelta <= 0.08
}

function bboxIou(a: RawDetection['bbox'], b: RawDetection['bbox']): number {
  const x1 = Math.max(a[0], b[0])
  const y1 = Math.max(a[1], b[1])
  const x2 = Math.min(a[2], b[2])
  const y2 = Math.min(a[3], b[3])
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const union = bboxArea(a) + bboxArea(b) - intersection
  return union > 0 ? intersection / union : 0
}

function bboxArea(b: RawDetection['bbox']): number {
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1])
}

/** True when the (already clamped) bbox has x2 > x1 and y2 > y1. */
function hasPositiveArea(det: RawDetection): boolean {
  const [x1, y1, x2, y2] = det.bbox
  return x2 > x1 && y2 > y1
}

function bboxCenter(b: RawDetection['bbox']): { x: number; y: number } {
  return { x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 }
}

function clampBbox(b: RawDetection['bbox']): RawDetection['bbox'] {
  const clamped = b.map((v) => Math.min(1, Math.max(0, v))) as RawDetection['bbox']
  const [x1, y1, x2, y2] = clamped
  return [
    Math.min(x1, x2),
    Math.min(y1, y2),
    Math.max(x1, x2),
    Math.max(y1, y2),
  ]
}
