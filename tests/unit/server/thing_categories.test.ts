/**
 * Companion Memory's things categories (src/shared/thing-categories.ts, wave 25 ticket 0001): the list is CI-Server's
 * `ThingType`, and this repo's own words map onto it, or onto nothing where Memory has no clear category.
 */
import { assert, assertEquals } from './assert.ts'
import { CATEGORY_SUGGESTIONS } from '../../../src/viewer/object-details.ts'
import {
  QUICK_THING_CATEGORIES,
  THING_CATEGORIES,
  isThingCategory,
  thingCategoryFor,
} from '../../../src/shared/thing-categories.ts'
import { test } from 'node:test'

test('the list is Memory\'s ThingType: 30 values, no repeats, its spelling', () => {
  assertEquals(THING_CATEGORIES.length, 30)
  assertEquals(new Set(THING_CATEGORIES).size, 30)
  assertEquals(THING_CATEGORIES[0], 'Apparel')
  assertEquals(THING_CATEGORIES[29], 'Organizational')
  assert(isThingCategory('Decorations and Home Décor'))
  assert(!isThingCategory('furniture'))
})

test('every quick category is one of the list, and the details form suggests the same list', () => {
  for (const category of QUICK_THING_CATEGORIES) assert(isThingCategory(category), category)
  assertEquals(CATEGORY_SUGGESTIONS, THING_CATEGORIES)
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
