/**
 * How long a tag's texts may be (TAM-11, src/shared/tag-limits.ts): the limits every client and the server share, and
 * the helpers that keep a label and a text inside them.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/tag_limits.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  capText,
  cleanLabel,
  MAX_CATEGORY_CHARS,
  MAX_DESCRIPTION_CHARS,
  MAX_LABEL_CHARS,
  MAX_NOTES_CHARS,
  squeezeText,
  textLimitProblem,
} from '../../../src/shared/tag-limits.ts'
import { MAX_TAG_LABEL_CHARS, cleanTagLabel } from '../../../src/scene/manual-tag.ts'

test('the limits are the strictest a client already had: 80 for a label and a category, 500 for a description', () => {
  assert.equal(MAX_LABEL_CHARS, 80)
  assert.equal(MAX_CATEGORY_CHARS, 80)
  assert.equal(MAX_DESCRIPTION_CHARS, 500)
  // The patch route's tests keep a 5,000-character note working (tests/unit/server/patch_routes.test.ts).
  assert.ok(MAX_NOTES_CHARS >= 5_000)
})

test('the phone\'s add-tag sheet holds a label to the same limit as everyone else', () => {
  assert.equal(MAX_TAG_LABEL_CHARS, MAX_LABEL_CHARS)
  assert.equal(cleanTagLabel(`  ${'x'.repeat(90)}  `), 'x'.repeat(80))
  assert.equal(cleanTagLabel('   '), null)
})

test('a label is squeezed and trimmed, cut at the limit without a trailing space, and has to hold text', () => {
  assert.equal(squeezeText('  big \n\t sofa  '), 'big sofa')
  assert.equal(cleanLabel('  big \n sofa '), 'big sofa')
  assert.equal(cleanLabel(`${'a'.repeat(79)} b`), 'a'.repeat(79))
  assert.equal(cleanLabel('a'.repeat(200))?.length, MAX_LABEL_CHARS)
  assert.equal(cleanLabel(''), null)
  assert.equal(cleanLabel(' \n '), null)
  assert.equal(cleanLabel(7), null)
})

test('a text read from an older client is cut to its limit for a reader, and one inside it is kept as it is', () => {
  assert.equal(capText('short', 10), 'short')
  assert.equal(capText('abcde fghij', 6), 'abcde')
  assert.equal(capText('x'.repeat(600), MAX_DESCRIPTION_CHARS).length, MAX_DESCRIPTION_CHARS)
})

test('an edit\'s text over its limit is a problem a person is told, by name; a clear or a missing value is not', () => {
  assert.equal(textLimitProblem('label', 'x'.repeat(81), MAX_LABEL_CHARS), 'label must be at most 80 characters')
  // Surrounding white space is not counted: it is trimmed before the text is stored.
  assert.equal(textLimitProblem('label', `  ${'x'.repeat(80)}  `, MAX_LABEL_CHARS), null)
  assert.equal(textLimitProblem('notes', null, MAX_NOTES_CHARS), null)
  assert.equal(textLimitProblem('notes', undefined, MAX_NOTES_CHARS), null)
})
