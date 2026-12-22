/** The scanner and the saved scene tool share one closed vocabulary. */
import { detectionLabels } from '../inference/prompt.ts'
import { MASK_PRESETS } from './mask-presets.ts'
import { NANODET_OBJECT_LABELS, ROOM_OBJECT_LABELS } from './quest-frame-tags.ts'

export const SCENE_TASKS = ['overview', 'garden', 'fort', 'workshop', 'inventory', 'remodel', 'party', 'recipes'] as const
export type SceneTask = typeof SCENE_TASKS[number]

export const GUIDE_QUESTION = 'What should I scan next? What detail is missing from my walk?'
export const BLOCKED_VIEW_HINT = 'The view of the marked spot is still blocked. Try a different angle if clear, or skip this spot and come back later.'

// Whole nouns only. In particular, an arbitrary note containing the word "apple"
// must never pass as a label or become an inferred ingredient.
const kinds = new Set([
  ...detectionLabels(), ...detectionLabels('street'), ...detectionLabels('office'),
  ...detectionLabels('warehouse'), ...detectionLabels('restaurant'), ...detectionLabels('farm'),
  ...NANODET_OBJECT_LABELS, ...ROOM_OBJECT_LABELS,
  ...MASK_PRESETS.flatMap(preset => preset.prompt.split(', ')),
  'blanket', 'cushion', 'sheet', 'armchair', 'ottoman', 'bookcase', 'bookshelf', 'computer', 'desktop', 'bin',
  'wall', 'floor', 'ceiling', 'stairs', 'staircase', 'cabinetry', 'doorway', 'outlet', 'power strip', 'extension cord',
  // Preserve the specificity of OpenXR anchors. A screen need not be a TV.
  'screen', 'wall art', 'storage', 'light', 'water', 'ramp', 'pipe', 'stone wall',
  'arch', 'column', 'railing', 'building', 'tile',
  'beagle', 'side table', 'coffee table', 'coat rack', 'media console', 'entryway table', 'television', 'area rug', 'doormat',
  'heater', 'smoke alarm', 'fireplace', 'battery', 'charger', 'cord', 'saw', 'paint', 'paint can', 'workbench',
  'flower bed', 'flower pot', 'path', 'pond', 'lawn', 'vine', 'blossom', 'herb', 'butterfly', 'bee', 'squirrel',
  'potato', 'pepper', 'lemon', 'lime', 'avocado', 'cheese', 'pasta', 'rice', 'milk', 'bread', 'garlic', 'salad',
  // Common garden, studio, classroom and outdoor observations. Keep exact nouns
  // only. The text on a label, nameplate or folder is never part of a category.
  'tray', 'seedling', 'label', 'planter', 'watering can', 'wheelbarrow', 'trowel', 'plant stake',
  'kiln', 'pottery wheel', 'clay', 'spool', 'yarn', 'fabric', 'thread', 'needle', 'sewing machine',
  'poster', 'calendar', 'envelope', 'jar', 'display case', 'picture frame',
  'music stand', 'sheet music', 'folder', 'binder', 'easel', 'canvas', 'palette', 'sheet of paper',
  'chessboard', 'chess piece', 'game board', 'die', 'puppet', 'string', 'wooden cross',
  'award', 'trophy', 'medal', 'plaque', 'sticker', 'sign', 'nameplate', 'receipt',
  'bridge', 'river', 'canal', 'curb', 'pier', 'trail marker', 'footpath', 'footbridge',
  // Equipment and materials people count for classes, packing and stocktakes.
  // Keep the exact label. For example, a glove need not be protective gear.
  'marker', 'pencil', 'pen', 'eraser', 'crayon', 'ruler', 'notebook', 'clipboard', 'stapler', 'tape dispenser',
  'paintbrush', 'ribbon', 'bead', 'button', 'shell', 'pine cone', 'magnifying glass', 'flashcard',
  'microphone', 'tripod', 'projector', 'headphones', 'adapter', 'usb cable', 'memory card', 'camera', 'webcam', 'camera lens',
  'crate', 'carton', 'parcel', 'pallet', 'shipping label', 'key', 'lanyard', 'badge', 'glove', 'sock', 'apron',
  'pear', 'peach', 'plum', 'grape', 'strawberry', 'pitcher', 'saucer', 'napkin', 'towel', 'apron hook', 'tablecloth', 'dish rack', 'tin can', 'can',
  // Personal effects, table settings and teaching materials used in mixed stocktakes.
  'coat', 'jacket', 'hat', 'scarf', 'shoe', 'boot', 'comb', 'brush', 'hairbrush', 'umbrella', 'belt',
  'teapot', 'kettle', 'basket', 'lunch box', 'serving tray', 'mixing bowl', 'candle', 'candlestick', 'bell', 'ball', 'puzzle', 'kite',
  'paper', 'sketchbook', 'charcoal', 'feather', 'twig', 'seed pod', 'fern', 'rubber band', 'binder clip',
  'helmet', 'life jacket', 'safety glasses', 'goggles', 'protective gloves',
].map(name => name.toLowerCase()))

export function briefKind(label: string): string {
  if (typeof label !== 'string' || label.length > 80) return 'object'
  const name = label.trim().toLowerCase()
  return kinds.has(name) ? name : 'object'
}

// These are phrases a person can ask for. Never infer a category from a
// free-form tag or send its contents through the network summary.
const requested = new Map([
  ['scarves', 'scarf'],
  ['artwork', 'wall art'], ['artworks', 'wall art'],
  ['storage unit', 'storage'], ['storage units', 'storage'],
  ['art on the wall', 'wall art'], ['shelves', 'shelf'],
])

export function requestedKind(noun: string): string | undefined {
  const names = [noun, noun.replace(/ies$/, 'y'), noun.replace(/es$/, ''), noun.replace(/s$/, '')]
  return names.map(briefKind).find(kind => kind !== 'object') ?? requested.get(noun)
}

// Use a more specific detection only when the literal category is absent.
// A generic "saw" tag can never establish that someone owns a power saw.
const workshopSubtypes = new Map([
  ['saw', 'power saw'], ['shelf', 'shelving unit'], ['bag', 'hanging bag'], ['light', 'fluorescent light'],
])

export function lookupKind<T>(kind: string, lookup: (name: string) => T | undefined): T | undefined {
  const exact = lookup(kind)
  const subtype = workshopSubtypes.get(kind)
  return exact ?? (subtype ? lookup(subtype) : undefined)
}
