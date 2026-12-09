/**
 * Companion Memory's things categories, and the one place this repo maps its own words onto them (wave 25, ticket
 * 0001).
 *
 * `THING_CATEGORIES` is CI-Server's `enum ThingType` (backend/apps/api/src/common/constants.ts), value for value, in its
 * order. Memory stores a thing's category as free text (`ci.inventory.category`), so nothing on its side refuses another
 * word; these are the words it names. An object's category travels as its `category` fact (`ObjectFacts.category`,
 * src/world/types.ts), which the editor's quick tags and its details form set through an `EditPatch`, and which the
 * Memory push sends as `category` (server/memory_push.ts, factsToMemoryProperties).
 *
 * Before this module the repo had seven vocabularies and none of them was Memory's (the wave's README lists them). The
 * scanner still writes its own lowercase words (`defaultCategoryForTag`, src/shared/scene-labels.ts) into captures;
 * `thingCategoryFor` reads those as Memory's, so an old capture shows under the right category without being rewritten.
 *
 * Pure and import-free: the browser, the Node tests and the server can import it.
 */

/** Companion Memory's things categories, verbatim (CI-Server `ThingType`). */
export const THING_CATEGORIES = [
  'Apparel',
  'Footwear',
  'Electronics',
  'Furniture',
  'Kitchenware and Cooking Equipment',
  'Vehicles',
  'Books and Magazines',
  'Jewelry and Accessories',
  'Personal Care',
  'Appliances',
  'Sporting and Fitness',
  'Tools and Home Improvement Items',
  'Toys and Games',
  'Decorations and Home Décor',
  'Bedding',
  'Instruments',
  'Gardening',
  'Outdoor and Camping Gear',
  'Art',
  'Office',
  'Pet Supplies',
  'Food',
  'Cleaning',
  'Medical',
  'Travel',
  'Collectibles',
  'Eyewear',
  'Watches',
  'Photography',
  'Organizational',
] as const

export type ThingCategory = typeof THING_CATEGORIES[number]

/**
 * The categories a room scan meets most, offered first in a quick-tag menu. Every one is a THING_CATEGORIES value; the
 * rest of the list follows them.
 */
export const QUICK_THING_CATEGORIES: readonly ThingCategory[] = [
  'Furniture',
  'Electronics',
  'Appliances',
  'Decorations and Home Décor',
  'Office',
  'Kitchenware and Cooking Equipment',
  'Books and Magazines',
  'Bedding',
  'Organizational',
  'Art',
]

const BY_FOLDED = new Map<string, ThingCategory>(THING_CATEGORIES.map((category) => [fold(category), category]))

/**
 * This repo's own words, each with the Memory category it means: the scanner's lowercase categories
 * (defaultCategoryForTag), the details form's old suggestions, and the object words the scanner and the editor tag
 * things with (LABEL_CHOICES, SEMANTIC_TAGS, CORE_LABELS). A word with no clear Memory category is left out, so it maps
 * to nothing rather than to a guess: `lighting`, `fixture`, `plant`, `lamp`, `door`, `window` and the room's structure.
 */
const WORD_CATEGORIES: Readonly<Record<string, ThingCategory>> = {
  // The scanner's and the old details form's broad categories.
  furniture: 'Furniture',
  electronics: 'Electronics',
  appliance: 'Appliances',
  appliances: 'Appliances',
  decor: 'Decorations and Home Décor',
  kitchenware: 'Kitchenware and Cooking Equipment',
  tools: 'Tools and Home Improvement Items',
  books: 'Books and Magazines',
  clothing: 'Apparel',
  toys: 'Toys and Games',
  sports: 'Sporting and Fitness',
  storage: 'Organizational',
  // Object words.
  chair: 'Furniture',
  table: 'Furniture',
  sofa: 'Furniture',
  couch: 'Furniture',
  bed: 'Furniture',
  desk: 'Furniture',
  shelf: 'Furniture',
  bookshelf: 'Furniture',
  wardrobe: 'Furniture',
  cabinet: 'Furniture',
  dresser: 'Furniture',
  stool: 'Furniture',
  bench: 'Furniture',
  monitor: 'Electronics',
  tv: 'Electronics',
  television: 'Electronics',
  laptop: 'Electronics',
  computer: 'Electronics',
  keyboard: 'Electronics',
  mouse: 'Electronics',
  phone: 'Electronics',
  speaker: 'Electronics',
  headphones: 'Electronics',
  tablet: 'Electronics',
  printer: 'Electronics',
  camera: 'Photography',
  refrigerator: 'Appliances',
  fridge: 'Appliances',
  microwave: 'Appliances',
  oven: 'Appliances',
  stove: 'Appliances',
  dishwasher: 'Appliances',
  washer: 'Appliances',
  dryer: 'Appliances',
  toaster: 'Appliances',
  kettle: 'Appliances',
  picture: 'Decorations and Home Décor',
  painting: 'Art',
  rug: 'Decorations and Home Décor',
  vase: 'Decorations and Home Décor',
  clock: 'Decorations and Home Décor',
  mirror: 'Decorations and Home Décor',
  pillow: 'Bedding',
  blanket: 'Bedding',
  book: 'Books and Magazines',
  magazine: 'Books and Magazines',
  cup: 'Kitchenware and Cooking Equipment',
  mug: 'Kitchenware and Cooking Equipment',
  bowl: 'Kitchenware and Cooking Equipment',
  plate: 'Kitchenware and Cooking Equipment',
  bottle: 'Kitchenware and Cooking Equipment',
  pan: 'Kitchenware and Cooking Equipment',
  pot: 'Kitchenware and Cooking Equipment',
  mousepad: 'Office',
  paper: 'Office',
  pen: 'Office',
  stapler: 'Office',
  box: 'Organizational',
  basket: 'Organizational',
  bin: 'Organizational',
  shoe: 'Footwear',
  shoes: 'Footwear',
  glasses: 'Eyewear',
  watch: 'Watches',
  guitar: 'Instruments',
  piano: 'Instruments',
  bicycle: 'Vehicles',
  bike: 'Vehicles',
  toy: 'Toys and Games',
}

/** Lowercase, `_`/`-` as spaces, single spaces, `é` as `e`: how a word is looked up. */
function fold(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
}

/** Whether `value` is one of Memory's categories, spelled exactly. */
export function isThingCategory(value: unknown): value is ThingCategory {
  return typeof value === 'string' && (THING_CATEGORIES as readonly string[]).includes(value)
}

/**
 * The Memory category `value` means, or null: a Memory category in any case, one of this repo's lowercase categories,
 * or an object word (a label, singular or with a plain `s` plural). Null for an empty value and for a word with no clear
 * Memory category.
 */
export function thingCategoryFor(value: string | null | undefined): ThingCategory | null {
  if (typeof value !== 'string') return null
  const key = fold(value)
  if (!key) return null
  const exact = BY_FOLDED.get(key)
  if (exact) return exact
  if (Object.prototype.hasOwnProperty.call(WORD_CATEGORIES, key)) return WORD_CATEGORIES[key]!
  // A label of more than one word ("desk lamp", "office chair") is looked up by its last word, the thing it names.
  const last = key.split(' ').pop()!
  if (last !== key && Object.prototype.hasOwnProperty.call(WORD_CATEGORIES, last)) return WORD_CATEGORIES[last]!
  if (last.endsWith('s') && Object.prototype.hasOwnProperty.call(WORD_CATEGORIES, last.slice(0, -1))) return WORD_CATEGORIES[last.slice(0, -1)]!
  return null
}
