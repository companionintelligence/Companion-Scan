/**
 * Scene labels: the AR runtimes' names for room structure and furniture, folded onto the editor's semantic tag
 * words (SEMANTIC_TAGS in src/viewer/editor.ts, plus 'picture' from the vision prompt's CORE_LABELS).
 *
 * Sources it reads:
 * - WebXR plane-detection / mesh-detection `semanticLabel` on Quest Browser (and iwer's registry): "floor",
 *   "ceiling", "wall", "door", "window", "table", "couch", "bed", "shelf", "screen", "lamp", "plant", "wall art",
 *   "storage", "global mesh", "other", in any casing, with `_` or spaces.
 * - Meta scene classifications (Meta OpenXR's PlaneClassifications / BoundingBoxClassifications in Unity, and
 *   OVRSemanticLabels in older apps): WALL_FACE, INVISIBLE_WALL_FACE, DOOR_FRAME, WINDOW_FRAME, SEAT, COUCH, ...
 * - ARCore plane types, which have no semantic label: see labelForArcorePlane().
 *
 * Browser-safe and server-safe; no imports.
 */

/** Runtime label (lowercase, single spaces) → tag. A null tag means "structure without a usable class". */
const SCENE_LABEL_TAGS: Record<string, string | null> = {
  'floor': 'floor',
  'ceiling': 'ceiling',
  'wall': 'wall',
  'wall face': 'wall',
  'invisible wall face': 'wall',
  'inner wall face': 'wall',
  'door': 'door',
  'door frame': 'door',
  'window': 'window',
  'window frame': 'window',
  'opening': 'door',
  'stairs': 'stair',
  'stair': 'stair',
  'table': 'table',
  'desk': 'desk',
  'couch': 'sofa',
  'sofa': 'sofa',
  'seat': 'chair',
  'chair': 'chair',
  'bed': 'bed',
  'shelf': 'shelf',
  'storage': 'cabinet',
  'cabinet': 'cabinet',
  'wardrobe': 'wardrobe',
  'screen': 'tv',
  'tv': 'tv',
  'television': 'tv',
  'monitor': 'monitor',
  'laptop': 'laptop',
  'lamp': 'lamp',
  'plant': 'plant',
  'wall art': 'picture',
  'picture': 'picture',
  'refrigerator': 'appliance',
  'fridge': 'appliance',
  'oven': 'appliance',
  'stove': 'appliance',
  'washer': 'appliance',
  'dryer': 'appliance',
  'dishwasher': 'appliance',
  'washer dryer': 'appliance',
  'washing machine': 'appliance',
  'sink': 'sink',
  'toilet': 'toilet',
  'bathtub': 'tub',
  'tub': 'tub',
  'shower': 'shower',
  'counter': 'countertop',
  'countertop': 'countertop',
  'fireplace': 'structural',
  'column': 'column',
  'global mesh': null,
  'room mesh': null,
  'other': 'unknown',
  'none': null,
}

/** Every tag the map above can give (all SEMANTIC_TAGS words, plus 'picture'). */
export const SCENE_TAGS: readonly string[] = [...new Set(Object.values(SCENE_LABEL_TAGS).filter((t): t is string => t !== null))]

/** Tags that are room structure rather than objects: drawn as walls, floors and openings on the map. */
export const STRUCTURAL_TAGS: readonly string[] = ['wall', 'floor', 'ceiling', 'door', 'window', 'stair', 'column', 'ramp', 'structural']

/** Folds a runtime's label into the key form of the table: lowercase, `_`/`-` as spaces, single spaces. */
export function sceneLabelKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
}

/**
 * The tag for a runtime's scene label, and the raw label kept as it came. An unknown label keeps its key form as
 * the tag when it is a single word, so nothing is lost; empty or missing gives a null tag.
 */
export function normalizeSceneLabel(raw: string | null | undefined): { tag: string | null; raw: string | null } {
  if (typeof raw !== 'string' || raw.trim() === '') return { tag: null, raw: null }
  const key = sceneLabelKey(raw)
  if (Object.prototype.hasOwnProperty.call(SCENE_LABEL_TAGS, key)) return { tag: SCENE_LABEL_TAGS[key]!, raw }
  return { tag: /^[a-z]+$/.test(key) ? key : null, raw }
}

export function isStructuralTag(tag: string | null | undefined): boolean {
  return typeof tag === 'string' && STRUCTURAL_TAGS.includes(tag)
}

/** ARCore plane types (Plane.Type names). */
export type ArcorePlaneType = 'HORIZONTAL_UPWARD_FACING' | 'HORIZONTAL_DOWNWARD_FACING' | 'VERTICAL'

/** How far above the floor a horizontal upward plane may sit and still be the floor, metres. */
export const FLOOR_TOLERANCE_M = 0.15

/**
 * ARCore planes carry a type but no class. A vertical plane is a wall, a downward-facing one the ceiling, an
 * upward-facing one the floor when it lies within FLOOR_TOLERANCE_M of the lowest upward plane (`floorY`), and
 * otherwise a raised surface with no class (null), rather than a guessed "table".
 */
export function labelForArcorePlane(type: ArcorePlaneType, centerY: number, floorY: number | null): string | null {
  if (type === 'VERTICAL') return 'wall'
  if (type === 'HORIZONTAL_DOWNWARD_FACING') return 'ceiling'
  if (floorY === null || centerY - floorY <= FLOOR_TOLERANCE_M) return 'floor'
  return null
}

/**
 * Memory's broad category for a tag, used to fill an object's `category` fact when nothing better is known.
 * Undefined for structure and unknowns.
 */
export function defaultCategoryForTag(tag: string | null | undefined): string | undefined {
  switch (tag) {
    case 'chair': case 'table': case 'sofa': case 'bed': case 'desk': case 'shelf': case 'wardrobe': case 'cabinet':
      return 'furniture'
    case 'monitor': case 'tv': case 'laptop':
      return 'electronics'
    case 'lamp': case 'light-fixture':
      return 'lighting'
    case 'appliance':
      return 'appliance'
    case 'sink': case 'toilet': case 'tub': case 'shower': case 'countertop': case 'outlet': case 'switch': case 'vent': case 'radiator':
      return 'fixture'
    case 'plant':
      return 'plant'
    case 'picture': case 'rug': case 'pillow':
      return 'decor'
    default:
      return undefined
  }
}
