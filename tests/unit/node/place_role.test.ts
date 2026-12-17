/** What a link may do in a place (src/viewer/place-role.ts), from the server's two answers that say it. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mayFromLink, mayFromShare, mayWith } from '../../../src/viewer/place-role.ts'
import { detailsInWords } from '../../../src/viewer/object-details.ts'

test('an owner and an editor change a place, a commenter adds notes and the rest look', () => {
  assert.deepEqual((['owner', 'editor', 'commenter', 'viewer', 'scanner'] as const).map(mayWith), ['edit', 'edit', 'comment', 'look', 'look'])
})

test('a link\'s role is its own member\'s, the one whose token the server left in the world', () => {
  const members = [{ role: 'owner' as const, token: '' }, { role: 'commenter' as const, token: '' }, { role: 'viewer' as const, token: 'look-key' }]
  assert.equal(mayFromLink(members, 'look-key'), 'look')
  assert.equal(mayFromLink(members, null), 'edit', 'a page with no link of its own')
  assert.equal(mayFromLink(members, 'another'), 'edit', 'a session, which is no member of the world')
  assert.equal(mayFromLink([{ role: 'viewer', token: '' }], ''), 'edit', 'a blanked token is nobody\'s')
})

test('the share route counts the account too: a link that can look is an editor\'s once they sign in', () => {
  assert.equal(mayFromShare(200, 'editor', 'look'), 'edit')
  assert.equal(mayFromShare(403, 'viewer', 'edit'), 'look')
  assert.equal(mayFromShare(403, 'commenter', 'look'), 'comment')
  assert.equal(mayFromShare(401, undefined, 'edit'), 'look', 'no link and nobody signed in, where the server asks for one')
})

test('an answer that says nothing of a role changes nothing', () => {
  for (const known of ['edit', 'comment', 'look'] as const) {
    assert.equal(mayFromShare(500, undefined, known), known)
    assert.equal(mayFromShare(404, undefined, known), known)
    assert.equal(mayFromShare(403, undefined, known), known)
  }
})

test('what is filled in of a thing is said in words, without what its page has already', () => {
  const facts = { name: 'Desk', brand: 'Ikea', condition: 'good' as const, category: 'Furniture', colors: ['white'], lengthMm: 1400, widthMm: 600, heightMm: 750, massG: 22_000, estimatedValue: 90, currency: 'EUR' }
  assert.deepEqual(detailsInWords(facts, 'metric'), [
    { label: 'Category', value: 'Furniture' },
    { label: 'Colours', value: 'white' },
    { label: 'Size L × W × H', value: '140 × 60 × 75 cm' },
    { label: 'Mass', value: '22 kg' },
    { label: 'Value', value: '90 EUR' },
  ])
  assert.deepEqual(detailsInWords({}, 'metric'), [])
})
