import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compareRefused } from '../../../src/viewer/visit-access.ts'

test('with sign-in off a refused comparison names the link that lets it compare and where it is', () => {
  const words = compareRefused('off', false)
  assert.match(words, /sign-in off/)
  assert.match(words, /Can edit link/)
  assert.match(words, /from Share/)
})

test('with sign-in on, or not known, it asks for editor access as before', () => {
  for (const signIn of ['signed-out', { account: 'tester' }, null] as const) {
    assert.equal(compareRefused(signIn, false), 'Open this Place with editor access.')
  }
})

test('with sign-in off a page opened by a link that was refused asks for editor access, as it has no Share', () => {
  assert.equal(compareRefused('off', true), 'Open this Place with editor access.')
})

test('Compare visits asks the server whether sign-in is on before it words a refusal', () => {
  const panel = readFileSync(new URL('../../../src/viewer/visit-memory.ts', import.meta.url), 'utf8')
  const refused = panel.indexOf('response.status === 403 || response.status === 401')
  assert.ok(refused > 0)
  const branch = panel.slice(refused, panel.indexOf('response.status === 409', refused))
  assert.match(branch, /await readWhoAmI\(\)/)
  assert.match(branch, /compareRefused\(signIn, Boolean\(scene\.token\)\)/)
  assert.doesNotMatch(branch, /reset\('Open this Place with editor access\.'\)/)
})
