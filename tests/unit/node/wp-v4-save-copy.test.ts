/**
 * The copy for an unsaved edit, in the Edit panel and Save Tags (src/viewer/viewer.ts), fourth pass.
 *
 * viewer.ts runs its DOM code when it is imported, so node cannot load it. These checks take the
 * functions and lines that choose the copy from the source, run them with a real PendingSaves, and
 * check what they produce. The copy strings stay in viewer.ts, where wp-v3-viewer-guards (V3-9) pins them.
 *
 * V4-1: with only refused edits pending, the Edit panel says the server refused the change and
 * promises no retry. A transient failure still gets the retry line.
 * V4-2: a world-link refusal (401, 403) gets its own line, in the Edit panel and in Save Tags.
 * V5-2 (fifth pass): a retry is promised while any edit can still be sent, and the refusal copy
 * shows only when nothing can be retried. Both places use the same copy.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-v4-save-copy.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PendingSaves } from '../../../src/viewer/editor.ts'

const source = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

const RETRY = 'Not saved. Save again to retry.'
const REFUSED = 'Not saved. The server refused this change.'
const LINK = 'Not saved. This link cannot save changes.'
const SIGN_IN = 'Not saved. Sign in to save changes.'

/** An error shaped like httpError() in viewer.ts: a message and the HTTP status. */
function httpFailure(status: number): Error {
  return Object.assign(new Error(String(status) + ' refused'), { status })
}

/**
 * Saves that leave unsaved edits behind, one per entry: a number is the HTTP status the server
 * answers with, and 'offline' is a transient failure with no status.
 */
async function unsavedWith(failures: Array<number | 'offline'>): Promise<PendingSaves> {
  const saves = new PendingSaves(() => {})
  const silence = console.error
  console.error = () => {}
  try {
    for (const [index, failure] of failures.entries()) {
      await saves.save('semantic:' + String(index), async () => {
        throw failure === 'offline' ? new Error('offline') : httpFailure(failure)
      })
    }
  } finally {
    console.error = silence
  }
  return saves
}

/** A top-level function of viewer.ts, from its `function` line to the closing brace at column 0. */
function topLevelFunction(name: string): string {
  const from = source.indexOf('\nfunction ' + name + '(')
  assert.notEqual(from, -1, 'viewer.ts declares ' + name)
  const to = source.indexOf('\n}\n', from)
  assert.notEqual(to, -1, 'viewer.ts ends ' + name)
  return source.slice(from + 1, to + 3)
}

/** The one line of viewer.ts that starts with `start` once its indentation is removed. */
function sourceLine(start: string): string {
  const lines = source.split('\n').filter(line => line.trimStart().startsWith(start))
  assert.equal(lines.length, 1, 'viewer.ts has one line that starts with: ' + start)
  return lines[0]!
}

/**
 * The Edit panel's save line after showEditSaveState runs for `state`. The function and the copy it
 * uses come from viewer.ts; `document` is a stand-in that holds the one line.
 */
/** What the server has said of the person's sign-in, as `let accountState` holds it (src/viewer/viewer.ts). */
type AccountState = 'unknown' | 'off' | 'signed-out' | 'signed-in'

/** The stripped source of `let accountState`, set to `state`. Stripping leaves blanks where the type was. */
function accountStateLine(state: AccountState): string {
  const stripped = stripTypeScriptTypes(sourceLine('let accountState'))
  assert.match(stripped, /let accountState\s*=\s*'unknown'/)
  return stripped.replace(/'unknown'/, `'${state}'`)
}

function panelCopy(saves: PendingSaves, state: 'saving' | 'saved' | 'failed' = 'failed', account: AccountState = 'unknown'): string {
  const line = { textContent: '', style: { color: '' } }
  const code = stripTypeScriptTypes([
    sourceLine('const RETRY_COPY'),
    topLevelFunction('refusalCopy'),
    sourceLine('let droppedEdits'),
    topLevelFunction('showEditSaveState'),
    "showEditSaveState('" + state + "')",
  ].join('\n'))
  const withAccount = accountStateLine(account) + '\n' + code
  new Function('editSaves', 'document', withAccount)(saves, { getElementById: () => line })
  return line.textContent
}

/** Save Tags' copy for an edit still unsaved: the line of the Save Tags listener that chooses it. */
function saveTagsCopy(saves: PendingSaves, account: AccountState = 'unknown'): string {
  const code = accountStateLine(account) + '\n' + stripTypeScriptTypes([
    sourceLine('const RETRY_COPY'),
    topLevelFunction('refusalCopy'),
    sourceLine('const notSaved'),
  ].join('\n')) + '\nreturn notSaved'
  return new Function('editSaves', code)(saves) as string
}

test('V4-1: with only refused edits pending, the Edit panel gives the refused copy and no retry promise', async () => {
  assert.equal(panelCopy(await unsavedWith([400])), REFUSED)
  assert.equal(panelCopy(await unsavedWith([400, 422])), REFUSED, 'several refused edits, still no retry')
})

test('V4-1: a transient failure alone still gets the retry line in the Edit panel', async () => {
  assert.equal(panelCopy(await unsavedWith(['offline'])), RETRY)
})

test('V4-1: a transient failure next to a refused edit keeps the retry line in the Edit panel', async () => {
  assert.equal(panelCopy(await unsavedWith([400, 'offline'])), RETRY)
})

test('V5-4: a refused-only state gives the Edit panel its refusal line, and no retry promise', async () => {
  assert.equal(panelCopy(await unsavedWith([400])), REFUSED)
  assert.equal(panelCopy(await unsavedWith([422, 404])), REFUSED, 'several server refusals')
  assert.equal(panelCopy(await unsavedWith([401])), LINK, 'a world-link refusal names the link')
  assert.equal(panelCopy(await unsavedWith([403, 401])), LINK, 'several world-link refusals')
})

test('V5-4: a retryable state gives the Edit panel its retry line, for a transient failure, 408 and 429', async () => {
  assert.equal(panelCopy(await unsavedWith(['offline'])), RETRY)
  assert.equal(panelCopy(await unsavedWith([408])), RETRY, 'a request timeout is sent again, not refused')
  assert.equal(panelCopy(await unsavedWith([429])), RETRY, 'a rate limit is sent again, not refused')
})

test('V5-4: a mixed state gives the Edit panel its retry line, whichever edit was refused', async () => {
  assert.equal(panelCopy(await unsavedWith([400, 'offline'])), RETRY)
  assert.equal(panelCopy(await unsavedWith([401, 'offline'])), RETRY)
  assert.equal(panelCopy(await unsavedWith([403, 429])), RETRY)
})

test('V4-2: a world-link refusal (401, 403) gets the link line in the Edit panel, for 401 and 403', async () => {
  assert.equal(panelCopy(await unsavedWith([401])), LINK)
  assert.equal(panelCopy(await unsavedWith([403])), LINK)
})

test('V5-2: a world-link refusal next to a transient failure keeps the retry line in the Edit panel', async () => {
  assert.equal(panelCopy(await unsavedWith([401, 'offline'])), RETRY)
})

test('V4-2: Save Tags gives the link line for 401 and 403, and no retry promise', async () => {
  assert.equal(saveTagsCopy(await unsavedWith([401])), LINK)
  assert.equal(saveTagsCopy(await unsavedWith([403])), LINK)
})

test('V4-2: Save Tags keeps the refused line for other refusals, and the retry line for transient failures', async () => {
  assert.equal(saveTagsCopy(await unsavedWith([400])), REFUSED)
  assert.equal(saveTagsCopy(await unsavedWith([422])), REFUSED)
  assert.equal(saveTagsCopy(await unsavedWith(['offline'])), RETRY)
})

test('V5-2: Save Tags promises a retry while a transient edit is still pending next to a refused one', async () => {
  assert.equal(saveTagsCopy(await unsavedWith([400, 'offline'])), RETRY)
})

// ── SSO-01: with sign-in on, an account may save, so a person who is not signed in is told to sign in ──────────────────

test('SSO-01: where sign-in is on and the person is not signed in, a world-link refusal says to sign in, in the Edit panel and in Save Tags', async () => {
  for (const status of [401, 403]) {
    assert.equal(panelCopy(await unsavedWith([status]), 'failed', 'signed-out'), SIGN_IN, `the Edit panel, ${status}`)
    assert.equal(saveTagsCopy(await unsavedWith([status]), 'signed-out'), SIGN_IN, `Save Tags, ${status}`)
  }
  assert.equal(panelCopy(await unsavedWith([403, 401]), 'failed', 'signed-out'), SIGN_IN, 'several refusals')
})

test('SSO-01: the sign-in line is for that refusal alone: a signed-in person, sign-in off, or an unanswered whoami keeps the link line', async () => {
  for (const account of ['signed-in', 'off', 'unknown'] as const) {
    assert.equal(panelCopy(await unsavedWith([401]), 'failed', account), LINK, account)
    assert.equal(saveTagsCopy(await unsavedWith([403]), account), LINK, account)
  }
})

test('SSO-01: a signed-out person still gets the server\'s own refusal for a 400, and the retry line for what can be sent again', async () => {
  assert.equal(panelCopy(await unsavedWith([400]), 'failed', 'signed-out'), REFUSED)
  assert.equal(panelCopy(await unsavedWith([401, 400]), 'failed', 'signed-out'), REFUSED, 'a server refusal among them is named in place of the link')
  assert.equal(panelCopy(await unsavedWith([401, 'offline']), 'failed', 'signed-out'), RETRY)
})

/** What `accountState` holds after refreshAccountChip has heard `status` from the server's whoami. */
async function accountStateAfter(status: number): Promise<AccountState> {
  const chip = { href: '', textContent: '', title: '', dataset: { account: '' }, addEventListener() {}, removed: false, remove() { this.removed = true } }
  const code = stripTypeScriptTypes([
    sourceLine('let accountState'),
    // The async function, from its line to the closing brace at column 0.
    source.slice(source.indexOf('\nasync function refreshAccountChip(') + 1, source.indexOf('\n}\n', source.indexOf('\nasync function refreshAccountChip(')) + 3),
  ].join('\n')) + '\nreturn { refresh: refreshAccountChip, state: () => accountState }'
  // The account chip probes the optional pairing route on a 200 or 401.
  // Stub it explicitly. A missing binding would land in the offline catch.
  const ran = new Function('document', 'apiUrl', 'apiCredentials', 'fetch', 'location', 'pairingEnabled', 'isNativeShell', code)(
    { getElementById: () => chip },
    (path: string) => path,
    () => 'same-origin',
    async () => ({ status, ok: status >= 200 && status < 300, json: async () => ({ name: 'Ada' }) }),
    { search: '' },
    async () => false,
    () => false,
  ) as { refresh(): Promise<void>, state(): AccountState }
  await ran.refresh()
  if (status === 200) assert.equal(chip.dataset.account, 'Ada')
  if (status === 404) assert.equal(chip.removed, true)
  return ran.state()
}

test('SSO-01: the editor learns from whoami whether it is signed in: 200, 401, and no route at all where sign-in is off', async () => {
  assert.equal(await accountStateAfter(200), 'signed-in')
  assert.equal(await accountStateAfter(401), 'signed-out')
  assert.equal(await accountStateAfter(404), 'off')
  assert.equal(await accountStateAfter(500), 'unknown', 'a server that could not say is not taken for signed out')
})
