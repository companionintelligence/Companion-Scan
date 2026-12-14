/**
 * Companion Memory's things categories (src/shared/thing-categories.ts, wave 25 ticket 0001): the list is CI-Server's
 * `ThingType`, and this repo's own words map onto it, or onto nothing where Memory has no clear category.
 *
 * And the one tag menu built from it (wave 27, ticket 0004): TAG_MENU's groups are Memory's categories, quick ones
 * first; every label is in one group; the surfaces read it rather than a list of their own; public/tag-menu.json is it.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { assert, assertEquals } from './assert.ts'
import { CATEGORY_SUGGESTIONS } from '../../../src/viewer/object-details.ts'
import { defaultCategoryForTag } from '../../../src/shared/scene-labels.ts'
import {
  LABEL_CHOICES,
  NO_CATEGORY_GROUP,
  OTHER_LABEL,
  QUICK_THING_CATEGORIES,
  TAG_MENU,
  TAG_MENU_LABELS,
  THING_CATEGORIES,
  isThingCategory,
  tagMenuCategoryOf,
  tagMenuGroup,
  thingCategoryFor,
} from '../../../src/shared/thing-categories.ts'
import { LABEL_CHOICES as WORLD_MODEL_LABEL_CHOICES } from '../../../src/viewer/xr-world-model.ts'
import { TAG_MENU_FILE, tagMenuDocument, tagMenuFileText } from '../../../scripts/gen-tag-menu.ts'
import { test } from 'node:test'

const ROOT = resolve(import.meta.dirname, '../../..')

test('the list is Memory\'s ThingType: 30 values, no repeats, its spelling', () => {
  assertEquals(THING_CATEGORIES.length, 30)
  assertEquals(new Set(THING_CATEGORIES).size, 30)
  assertEquals(THING_CATEGORIES[0], 'Apparel')
  assertEquals(THING_CATEGORIES[29], 'Organizational')
  assert(isThingCategory('Decorations and Home Décor'))
  assert(!isThingCategory('furniture'))
})

test('every quick category is one of the list, and the details form suggests the menu\'s categories in its order', () => {
  for (const category of QUICK_THING_CATEGORIES) assert(isThingCategory(category), category)
  assertEquals(CATEGORY_SUGGESTIONS, TAG_MENU.flatMap((group) => (group.category ? [group.category] : [])))
  assertEquals([...CATEGORY_SUGGESTIONS].sort(), [...THING_CATEGORIES].sort())
})

test('Memory categories in any case, the scanner\'s lowercase words and object labels all map', () => {
  assertEquals(thingCategoryFor('electronics'), 'Electronics')
  assertEquals(thingCategoryFor('FURNITURE'), 'Furniture')
  assertEquals(thingCategoryFor('decorations and home decor'), 'Decorations and Home Décor')
  assertEquals(thingCategoryFor('appliance'), 'Appliances')
  assertEquals(thingCategoryFor('monitor'), 'Electronics')
  assertEquals(thingCategoryFor('office_chair'), 'Furniture')
  assertEquals(thingCategoryFor('Books'), 'Books and Magazines')
  assertEquals(thingCategoryFor('mugs'), 'Kitchenware and Cooking Equipment')
})

test('a word with no clear Memory category maps to nothing, not a guess', () => {
  for (const word of ['lighting', 'fixture', 'plant', 'lamp', 'door', 'window', 'wall', 'unknown', '', '   ']) {
    assertEquals(thingCategoryFor(word), null, word)
  }
  assertEquals(thingCategoryFor(null), null)
  assertEquals(thingCategoryFor(undefined), null)
})

// ── The one tag menu (wave 27, ticket 0004) ──────────────────────────────────────────────────────────

test('the menu\'s groups are Memory\'s categories, the quick ones first, then no category, then the rest in Memory\'s order', () => {
  const categories = TAG_MENU.map((group) => group.category)
  const quick = QUICK_THING_CATEGORIES.length
  assertEquals(categories.slice(0, quick), [...QUICK_THING_CATEGORIES])
  assertEquals(categories[quick], null)
  assertEquals(categories.slice(quick + 1), THING_CATEGORIES.filter((category) => !QUICK_THING_CATEGORIES.includes(category)))
  assertEquals(TAG_MENU.length, THING_CATEGORIES.length + 1)
  // Quick: what a menu shows ahead of "More". The groups a quick one is, and only those, come first.
  assertEquals(TAG_MENU.map((group) => group.quick), TAG_MENU.map((_, index) => index <= quick))
  for (const group of TAG_MENU) assertEquals(group.name, group.category ?? NO_CATEGORY_GROUP)
  assertEquals(tagMenuGroup('Office')?.name, 'Office')
  assertEquals(tagMenuGroup(null)?.name, NO_CATEGORY_GROUP)
})

test('every label is in one group: the category the scanner gives it, in Memory\'s spelling; other is in every group', () => {
  for (const group of TAG_MENU) assertEquals(group.labels.at(-1), OTHER_LABEL, group.name)
  for (const label of LABEL_CHOICES.filter((choice) => choice !== OTHER_LABEL)) {
    const groups = TAG_MENU.filter((group) => group.labels.includes(label))
    assertEquals(groups.length, 1, label)
    assertEquals(groups[0]!.category, thingCategoryFor(defaultCategoryForTag(label)), label)
    assertEquals(tagMenuCategoryOf(label), groups[0]!.category, label)
  }
  assertEquals(tagMenuGroup('Furniture')?.labels, ['chair', 'table', 'sofa', 'bed', 'shelf', 'desk', OTHER_LABEL])
  assertEquals(tagMenuGroup('Electronics')?.labels, ['tv', OTHER_LABEL])
  // Memory has no category for these, so they are filed under none rather than under a guess.
  assertEquals(tagMenuGroup(null)?.labels, ['lamp', 'plant', 'door', 'window', OTHER_LABEL])
  assertEquals(tagMenuCategoryOf(OTHER_LABEL), null)
  assertEquals(tagMenuCategoryOf('armchair'), null, 'a word not on the list is not filed by the menu')
  assertEquals(TAG_MENU_LABELS, ['chair', 'table', 'sofa', 'bed', 'shelf', 'desk', 'tv', 'lamp', 'plant', 'door', 'window'])
  assertEquals(WORLD_MODEL_LABEL_CHOICES, LABEL_CHOICES, 'the world model re-exports the one list')
})

test('no surface keeps a list of its own: each reads the menu, not the lists it is built from', () => {
  const surfaces = [
    'src/ui/fp/walk-things.ts',
    'src/ar/xr-session-panel.ts',
    'src/viewer/xr-world.ts',
    'src/viewer/object-details.ts',
    'src/viewer/object-details-panel.ts',
    'src/viewer/photo-inventory.ts',
    'src/viewer/viewer.ts',
  ]
  for (const path of surfaces) {
    const source = readFileSync(resolve(ROOT, path), 'utf8')
    for (const list of ['LABEL_CHOICES', 'THING_CATEGORIES', 'QUICK_THING_CATEGORIES']) {
      // Prose may name a list; code may not read one.
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      assert(!new RegExp(`\\b${list}\\b`).test(code), `${path} reads ${list}: read TAG_MENU instead`)
    }
    assert(/\bTAG_MENU(_LABELS)?\b|\bCATEGORY_SUGGESTIONS\b|\bTAG_CHOICES\b/.test(source), `${path} does not read the menu`)
  }
})

test('public/tag-menu.json is the menu, as the generator writes it', () => {
  const text = readFileSync(TAG_MENU_FILE, 'utf8')
  assertEquals(text, tagMenuFileText(), 'public/tag-menu.json differs from TAG_MENU: run npm run gen:tag-menu')
  const file = JSON.parse(text) as ReturnType<typeof tagMenuDocument>
  assertEquals(file.groups.map((group) => group.name), TAG_MENU.map((group) => group.name))
  assertEquals(file.otherLabel, OTHER_LABEL)
})
