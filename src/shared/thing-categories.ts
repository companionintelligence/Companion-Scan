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
 * It is also the one tag menu (wave 27, ticket 0004): `TAG_MENU` files the short list of labels (`LABEL_CHOICES`) under
 * Memory's categories, and every place a person names or files a thing offers it, in its order: the phone's Tag sheet,
 * the headset's session panel and world editor, and the editor's photo tag editor, details form, Things list and
 * new-object form. Each draws it its own way; none keeps a list of its own. `public/tag-menu.json` is the same menu as
 * data, for the Unity app (`npm run gen:tag-menu` writes it; a unit test fails while it differs).
 *
 * Pure. Its one import, src/shared/scene-labels.ts, is import-free too: the browser, the Node tests and the server can
 * import it.
 */
import { defaultCategoryForTag } from './scene-labels.ts'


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

// ─── The tag menu ───────────────────────────────────────────────────────────────────────────────────

/**
 * The short list of labels a person tags a thing with: the phone's Tag sheet, the headset's panel and world editor, and
 * the editor's quick labels, each through TAG_MENU. Drawn from SEMANTIC_TAGS in src/viewer/editor.ts (the tags the
 * desktop editor already labels things with). `other` is the catch-all, for a headset that cannot type a name.
 */
export const LABEL_CHOICES: readonly string[] = [
  'chair', 'table', 'sofa', 'bed', 'lamp', 'tv', 'shelf', 'desk', 'plant', 'door', 'window', 'other',
]

/** The catch-all label: in every group of TAG_MENU, so a thing with no label of its own can still be filed. */
export const OTHER_LABEL = 'other'

/** What the group of labels Memory has no category for is called on screen. */
export const NO_CATEGORY_GROUP = 'No category'

/** One group of the tag menu: a Memory category and the labels filed under it. */
export interface TagMenuGroup {
  /** One of Memory's categories, spelled as Memory spells it; null for the group of labels Memory has none for. */
  category: ThingCategory | null
  /** What the group is called on screen: its category, or NO_CATEGORY_GROUP. */
  name: string
  /** The labels filed under it, in LABEL_CHOICES order, `other` last. */
  labels: readonly string[]
  /** Whether it is one of the groups offered first, ahead of "More": a quick category's, or the no-category group. */
  quick: boolean
}

/**
 * The Memory category a label is filed under in TAG_MENU: the category the scanner gives the label
 * (`defaultCategoryForTag`) in Memory's spelling (`thingCategoryFor`). Null for a label Memory has no category for
 * (`lamp`, `plant`, `door`, `window`), for `other`, and for a word that is not one of LABEL_CHOICES.
 */
export function tagMenuCategoryOf(label: string | null | undefined): ThingCategory | null {
  if (typeof label !== 'string' || label === OTHER_LABEL || !LABEL_CHOICES.includes(label)) return null
  return thingCategoryFor(defaultCategoryForTag(label))
}

function buildTagMenu(): TagMenuGroup[] {
  const quick = new Set<ThingCategory>(QUICK_THING_CATEGORIES)
  const order: Array<ThingCategory | null> = [
    ...QUICK_THING_CATEGORIES,
    null,
    ...THING_CATEGORIES.filter((category) => !quick.has(category)),
  ]
  const labels = LABEL_CHOICES.filter((label) => label !== OTHER_LABEL)
  return order.map((category) => ({
    category,
    name: category ?? NO_CATEGORY_GROUP,
    labels: [...labels.filter((label) => tagMenuCategoryOf(label) === category), OTHER_LABEL],
    quick: category === null || quick.has(category),
  }))
}

/**
 * The one tag menu: Memory's categories as groups, the quick ones first (QUICK_THING_CATEGORIES, in their order), then
 * NO_CATEGORY_GROUP, then the rest of Memory's categories in Memory's order. Each group lists the labels filed under it
 * (tagMenuCategoryOf), and `other` in every group. Every label is in exactly one group, `other` aside.
 *
 * The no-category group holds four of the short list (`lamp`, `plant`, `door`, `window`), things a room scan meets as
 * often as a chair, so it is offered with the quick groups, ahead of "More", rather than after all thirty.
 *
 * A choice from it is a label and a category: a label picked in a group is filed under the group's category (none for
 * the no-category group), which is written as the `category` fact in Memory's spelling. `other` is a thing of the
 * group's category that has no label on the list; a surface that can type takes a typed name in its place.
 */
export const TAG_MENU: readonly TagMenuGroup[] = buildTagMenu()

/** Every label of TAG_MENU once, in the menu's order, without `other`: the labels a surface that can type offers. */
export const TAG_MENU_LABELS: readonly string[] = [
  ...new Set(TAG_MENU.flatMap((group) => group.labels.filter((label) => label !== OTHER_LABEL))),
]

/** The group of TAG_MENU for a category (null: the no-category group). Undefined for a word that is not one. */
export function tagMenuGroup(category: ThingCategory | null): TagMenuGroup | undefined {
  return TAG_MENU.find((group) => group.category === category)
}
