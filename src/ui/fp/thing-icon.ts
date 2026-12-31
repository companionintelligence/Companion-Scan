/**
 * The icon that says what a thing is on Home's map: a sofa, a lamp, a plant. It goes by the words of the thing's name, the
 * last one first, since that is the noun: a desk lamp is a lamp and a coffee table a table. A name with none of these words
 * has the box a thing has everywhere else.
 *
 * DOM-free: tests/unit/node/thing_icon.test.ts.
 */
import { searchWords } from '../../project/home-things.ts'
import type { LucideName } from '../icons.ts'

const WORDS: ReadonlyArray<readonly [LucideName, string]> = [
  ['armchair', 'chair armchair stool bench seat recliner ottoman'],
  ['sofa', 'sofa couch loveseat futon'],
  ['bed-double', 'bed mattress crib cot bunk'],
  ['table-legs', 'table desk workbench counter countertop'],
  ['lamp', 'lamp light lantern chandelier candle'],
  ['tv', 'tv television screen monitor projector display'],
  ['laptop', 'laptop computer notebook keyboard'],
  ['smartphone', 'phone smartphone tablet ipad'],
  ['door-open', 'door doorway gate'],
  ['sprout', 'plant flower tree fern planter vase houseplant'],
  ['refrigerator', 'refrigerator fridge freezer'],
  ['washing-machine', 'washer dryer dishwasher'],
  ['cooking-pot', 'oven stove cooktop microwave pot pan kettle toaster'],
  ['utensils', 'fork knife spoon plate bowl dish cup mug glass'],
  ['bath', 'bath bathtub shower sink basin'],
  ['toilet', 'toilet'],
  ['book-open', 'book magazine'],
  ['archive', 'cabinet drawer drawers dresser shelf shelves shelving bookcase bookshelf wardrobe closet cupboard storage nightstand chest crate bin'],
  ['frame', 'picture painting poster mirror art artwork frame'],
  ['clock', 'clock watch'],
  ['camera', 'camera webcam'],
  ['wrench', 'tool toolbox wrench hammer drill saw screwdriver ladder'],
  ['car', 'car truck van'],
  ['bike', 'bicycle bike scooter motorcycle'],
  ['shirt', 'shirt jacket coat clothes clothing hat shoe shoes'],
  ['backpack', 'backpack bag suitcase handbag luggage purse'],
  ['paw-print', 'dog cat pet bird'],
  ['plug', 'outlet socket charger cable cord heater radiator fan'],
  ['gamepad-2', 'toy controller console game'],
]

const BY_WORD: ReadonlyMap<string, LucideName> = new Map(WORDS.flatMap(([icon, words]) => words.split(' ').map((word) => [word, icon] as const)))

export function thingIcon(label: string): LucideName {
  const words = searchWords(label)
  // Two words that mean something else apart.
  if (words.includes('washing')) return 'washing-machine'
  for (const word of words.reverse()) {
    const icon = BY_WORD.get(word) ?? BY_WORD.get(word.replace(/s$/, ''))
    if (icon) return icon
  }
  return 'box'
}
