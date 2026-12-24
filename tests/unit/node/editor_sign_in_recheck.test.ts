/**
 * After Sign out in another tab, the editor still open in the first tab thought it was signed in: the page asks the server
 * who is signed in once, as it opens (refreshAccountChip). A rename the server then refused with 401 said "Not saved. This
 * link cannot save changes." to someone who opened no link. The top bar kept Account where a signed-out page has
 * Sign in. Now a save refused with 401 asks the server again first (recheckSignIn), so the refusal names the sign-in.
 *
 * viewer.ts touches the DOM when it loads, so the functions are read from its source and run with stand-ins, as
 * wp-v4-save-copy.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_sign_in_recheck.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { PendingSaves } from '../../../src/viewer/editor.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

const SIGN_IN = 'Not saved. Sign in to save changes.'
const LINK = 'Not saved. This link cannot save changes.'

/** A top-level function of viewer.ts, from its `function` line to the closing brace at column 0. */
function topLevelFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3)
}

/** The one line of viewer.ts that starts with `start` once its indentation is removed. */
function sourceLine(start: string): string {
  const lines = VIEWER.split('\n').filter((line) => line.trimStart().startsWith(start))
  assert.equal(lines.length, 1, `viewer.ts has one line that starts with: ${start}`)
  return lines[0]!
}

interface Chip { textContent: string; dataset: Record<string, string> }

/**
 * recheckSignIn and refusalCopy as viewer.ts has them, on a page whose person was signed in when it opened. `whoami` is
 * the server's answer to the question asked again: a status, or 'offline' for none.
 */
function signedInPage(whoami: number | 'offline', state = 'signed-in') {
  const chip: Chip = { textContent: 'Connect account', dataset: {} }
  const say = { hidden: false }
  const did: string[] = []
  const asked: string[] = []
  const saves = new PendingSaves(() => {})
  const page = new Function(
    'document', 'fetch', 'apiUrl', 'apiCredentials', 'drawBarSignIn', 'loadShareLinks', 'editSaves',
    stripTypeScriptTypes([
      `let accountState = '${state}'`,
      sourceLine('const signInChipWords'),
      sourceLine('let signInCheck'),
      topLevelFunction('recheckSignIn'),
      sourceLine('const RETRY_COPY'),
      sourceLine('const REFUSED_COPY'),
      topLevelFunction('refusalCopy'),
    ].join('\n')) + '\nreturn { recheckSignIn, refusalCopy, state: () => accountState }',
  )(
    { getElementById: (id: string) => (id === 'account-chip' ? chip : id === 'account-say' ? say : null) },
    async (path: string) => {
      asked.push(path)
      if (whoami === 'offline') throw new TypeError('Failed to fetch')
      return { status: whoami, ok: whoami === 200 }
    },
    (path: string) => path, () => 'include',
    () => did.push('drawBarSignIn'), async () => { did.push('loadShareLinks') },
    saves,
  ) as { recheckSignIn(): Promise<void>; refusalCopy(): string; state(): string }
  // What refreshAccountChip writes once the server has said who is signed in.
  chip.textContent = 'Account and sign out'
  chip.dataset['account'] = 'Tester B'
  return { page, chip, say, did, asked, saves }
}

/** A save the server refuses with `status`, sent as postEditPatch sends it: a 401 asks again before it is thrown. */
async function refusedSave(saves: PendingSaves, recheck: () => Promise<void>, status: number): Promise<void> {
  const silence = console.error
  console.error = () => {}
  try {
    await saves.save('semantic:bed', async () => {
      if (status === 401) await recheck()
      throw Object.assign(new Error(`${status} {"error":"A editor token is required"}`), { status })
    })
  } finally {
    console.error = silence
  }
}

test('a rename refused after Sign out in another tab says to sign in with Sign in on the page again', async () => {
  const { page, chip, say, did, asked, saves } = signedInPage(401)
  await refusedSave(saves, page.recheckSignIn, 401)
  assert.deepEqual(asked, ['/authenticate/whoami'])
  assert.equal(page.state(), 'signed-out')
  assert.equal(page.refusalCopy(), SIGN_IN)
  // The account menu is a sign-in link again. The share route is asked what the page may do now.
  assert.equal(chip.textContent, 'Connect account')
  assert.equal(chip.dataset['account'], undefined)
  assert.equal(say.hidden, true)
  assert.deepEqual(did, ['drawBarSignIn', 'loadShareLinks'])
})

test('a refusal while the person is still signed in names the link, as before', async () => {
  const { page, chip, did, saves } = signedInPage(200)
  await refusedSave(saves, page.recheckSignIn, 401)
  assert.equal(page.state(), 'signed-in')
  assert.equal(page.refusalCopy(), LINK)
  assert.equal(chip.textContent, 'Account and sign out')
  assert.deepEqual(did, [])
})

test('a 403 is not asked about and no answer leaves the page as it was', async () => {
  const forbidden = signedInPage(401)
  await refusedSave(forbidden.saves, forbidden.page.recheckSignIn, 403)
  assert.deepEqual(forbidden.asked, [], 'a 403 is a role below editor, not a sign-in that ended')
  assert.equal(forbidden.page.refusalCopy(), LINK)

  const offline = signedInPage('offline')
  await refusedSave(offline.saves, offline.page.recheckSignIn, 401)
  assert.equal(offline.page.state(), 'signed-in')
  assert.equal(offline.page.refusalCopy(), LINK)
})

test('saves refused together ask once and a page with sign-in off never asks', async () => {
  const { page, asked } = signedInPage(401)
  await Promise.all([page.recheckSignIn(), page.recheckSignIn(), page.recheckSignIn()])
  assert.deepEqual(asked, ['/authenticate/whoami'])
  await page.recheckSignIn()
  assert.deepEqual(asked, ['/authenticate/whoami'], 'signed out now: nothing to ask')

  for (const state of ['off', 'unknown', 'signed-out']) {
    const other = signedInPage(401, state)
    await other.page.recheckSignIn()
    assert.deepEqual(other.asked, [], state)
  }
})

test('source shape: an edit refused with 401 asks first; a Thing renamed by itself and the account chip follow it', () => {
  const post = topLevelFunction('postEditPatch')
  const refused = post.indexOf('if (response.status === 401) await recheckSignIn()')
  assert.ok(refused > 0, 'postEditPatch asks again on a 401')
  assert.ok(refused < post.indexOf('throw await httpError(response)'), 'before it throws')
  // A Thing renamed through its own patch is not in editSaves, so refusalCopy can't say it.
  assert.match(topLevelFunction('saveThingName'), /if \(accountState === 'signed-out' && isLinkRefusalError\(error\)\) return 'Not saved\. Sign in to save changes\.'\n\s+return plainServerError\(error, ROOM_COPY\.notSaved\)/)
  // Signed in, the chip opens the account screen. Once the sign-in has ended it is the sign-in link again.
  assert.match(topLevelFunction('refreshAccountChip'), /chip\.addEventListener\('click', \(event\) => \{\n(?:\s*\/\/[^\n]*\n)*\s+if \(accountState !== 'signed-in'\) return\n\s+event\.preventDefault\(\)/)
})
