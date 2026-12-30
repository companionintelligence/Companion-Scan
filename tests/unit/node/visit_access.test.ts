import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compareRefused } from '../../../src/viewer/visit-access.ts'

test('with sign-in off a refused comparison names the link that lets it compare and where it is', () => {
  const words = compareRefused('off', false)
  assert.match(words, /sign-in off/)
  assert.match(words, /Can edit link/)
  assert.match(words, /from Share/)
  assert.doesNotMatch(words, /[Ss]ign in as/, 'nobody can sign in there')
})

test('with sign-in on, or not known, it names both ways to editor access', () => {
  for (const signIn of ['signed-out', { account: 'tester' }, null] as const) {
    for (const link of [false, true]) {
      assert.equal(compareRefused(signIn, link),
        'Compare visits needs editor access. Sign in as an editor or open the Place’s “Can edit” link, even if other edits work without signing in.')
    }
  }
})

test('with sign-in off a page opened by a link that was refused asks for the Can edit link, with no Share and no sign-in', () => {
  const words = compareRefused('off', true)
  assert.equal(words, 'Compare visits needs editor access. Open the Place’s “Can edit” link.')
  assert.doesNotMatch(words, /Share|[Ss]ign in/)
})

test('Compare visits asks the server whether sign-in is on before it words a refusal', () => {
  const panel = readFileSync(new URL('../../../src/viewer/visit-memory.ts', import.meta.url), 'utf8')
  const refused = panel.indexOf('response.status === 403 || response.status === 401')
  assert.ok(refused > 0)
  const branch = panel.slice(refused, panel.indexOf('response.status === 409', refused))
  assert.match(branch, /await readWhoAmI\(\)/)
  assert.match(branch, /compareRefused\(signIn, Boolean\(scene\.token\)\)/)
  assert.doesNotMatch(branch, /reset\('/, 'the words come from compareRefused')
})
