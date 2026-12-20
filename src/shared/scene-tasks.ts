/** The scanner and the saved scene tool share one closed vocabulary. */
import { detectionLabels } from '../inference/prompt.ts'
import { MASK_PRESETS } from './mask-presets.ts'
import { NANODET_OBJECT_LABELS, ROOM_OBJECT_LABELS } from './quest-frame-tags.ts'

export const SCENE_TASKS = ['overview', 'garden', 'fort', 'workshop', 'inventory', 'remodel', 'party', 'recipes'] as const
export type SceneTask = typeof SCENE_TASKS[number]

// Whole nouns only. In particular, an arbitrary note containing the word "apple"
// must never pass as a label or become an inferred ingredient.
const kinds = new Set([
  ...detectionLabels(), ...detectionLabels('street'), ...detectionLabels('office'),
  ...detectionLabels('warehouse'), ...detectionLabels('restaurant'), ...detectionLabels('farm'),
  ...NANODET_OBJECT_LABELS, ...ROOM_OBJECT_LABELS,
  ...MASK_PRESETS.flatMap(preset => preset.prompt.split(', ')),
  'blanket', 'cushion', 'sheet', 'armchair', 'ottoman', 'bookcase', 'bookshelf', 'computer', 'desktop', 'bin',
  'wall', 'floor', 'ceiling', 'stairs', 'staircase', 'cabinetry', 'doorway', 'outlet', 'power strip', 'extension cord',
  'heater', 'smoke alarm', 'fireplace', 'battery', 'charger', 'cord', 'saw', 'paint', 'paint can', 'workbench',
  'flower bed', 'flower pot', 'path', 'pond', 'lawn', 'vine', 'blossom', 'herb', 'butterfly', 'bee', 'squirrel',
  'potato', 'pepper', 'lemon', 'lime', 'avocado', 'cheese', 'pasta', 'rice', 'milk', 'bread', 'garlic', 'salad',
].map(name => name.toLowerCase()))

export function briefKind(label: string): string {
  if (typeof label !== 'string' || label.length > 80) return 'object'
  const name = label.trim().toLowerCase()
  return kinds.has(name) ? name : 'object'
}
