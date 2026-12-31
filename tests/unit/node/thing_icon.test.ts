import assert from 'node:assert/strict'
import { test } from 'node:test'
import { thingIcon } from '../../../src/ui/fp/thing-icon.ts'

test('a thing on the map has the icon of its noun, whatever comes before it', () => {
  assert.deepEqual(
    ['chair', 'office chairs', 'desk lamp', 'lamp desk', 'coffee table', 'TV', 'Shelves', 'washing machine', 'potted plant', 'picture frame'].map(thingIcon),
    ['armchair', 'armchair', 'lamp', 'table-legs', 'table-legs', 'tv', 'archive', 'washing-machine', 'sprout', 'frame'],
  )
})

test('a name it doesn\'t know has the box every thing has', () => {
  assert.deepEqual(['gizmo', '', 'speaker'].map(thingIcon), ['box', 'box', 'box'])
})
