/**
 * The way back to scanning in the apps (src/viewer/shell-menu.ts) leaves the page, which cuts off a save on its way. So it
 * waits for one first, and asks about one that takes long. That lives in src/viewer/viewer.ts, which runs its DOM code when
 * it is imported, so each piece is taken from its source and run here with stand-ins, as setting_saves.test.ts does.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/leave_for_scanner.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const viewerSource = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level declaration of viewer.ts, from the line that starts with `head` to the closing brace at column 0. */
function topLevel(head: string): string {
  const from = viewerSource.indexOf('\n' + head)
  assert.notEqual(from, -1, 'viewer.ts declares ' + head)
  return viewerSource.slice(from + 1, viewerSource.indexOf('\n}\n', from) + 2)
}

/** What the editor has on its way to the server or could not save, as the pieces of viewer.ts read it. */
interface Saves { settingSaves: number, inFlight: boolean, objectUndoBusy: boolean, unsaved: number, editSaveState: string }

/**
 * A press on the way back to scanning at 0 ms, with `before` as things stand. Leaving the field typed in starts `begins`, and `later` changes it at the
 * times it names. `yes` is the answer to a question.
 */
async function press({ before = {}, begins = {}, later = {}, yes = false }: { before?: Partial<Saves>, begins?: Partial<Saves>, later?: Record<number, Partial<Saves>>, yes?: boolean }) {
  const saves: Saves = { settingSaves: 0, inFlight: false, objectUndoBusy: false, unsaved: 0, editSaveState: 'saved', ...before }
  let clock = 0
  class Field {
    blur(): void {
      Object.assign(saves, begins)
      page.activeElement = null
    }
  }
  const page: { activeElement: Field | null } = { activeElement: new Field() }
  const toasts: string[] = []
  const asked: string[] = []
  const wait = /^const LEAVE_WAITS_MS = \d+$/m.exec(viewerSource)?.[0]
  assert.ok(wait, 'viewer.ts says how long it waits')
  const code = stripTypeScriptTypes([
    wait, topLevel('function changeOnItsWay'), topLevel('function leavesUnsaved'), topLevel('async function leavesForScanner'),
  ].join('\n'))
  const scope: Record<string, unknown> = {
    saves,
    editSaves: saves,
    editConflictNote: 'Someone else changed the name first.',
    unsavedChangeCount: () => saves.unsaved,
    document: page,
    HTMLElement: Field,
    window: { confirm: (question: string) => { asked.push(question); return yes } },
    Date: { now: () => clock },
    delay: async (ms: number) => {
      for (const [at, now] of Object.entries(later)) if (Number(at) > clock && Number(at) <= clock + ms) Object.assign(saves, now)
      clock += ms
    },
    say: ({ message, stays }: { message: string, stays?: boolean }) => {
      assert.equal(stays, true, 'it stays until the save is done')
      toasts.push(message)
      return { dismiss: () => toasts.push('gone') }
    },
  }
  // `with` lets the pieces read these by their bare names, as they do in viewer.ts, while they change.
  const leaves = new Function(...Object.keys(scope), `with (saves) {\n${code}\nreturn leavesForScanner }`)(...Object.values(scope)) as () => Promise<string>
  return { answer: await leaves(), after: clock, asked, toasts }
}

test('with nothing on its way the page may be left at once', async () => {
  assert.deepEqual(await press({}), { answer: 'leave', after: 0, asked: [], toasts: [] })
})

test('a name or setting typed in is left, waited for and then the page goes with nothing asked', async () => {
  const { answer, after, asked, toasts } = await press({ begins: { settingSaves: 2 }, later: { 300: { settingSaves: 1 }, 600: { settingSaves: 0 } } })
  assert.equal(answer, 'leave')
  assert.ok(after >= 600 && after < 1000, `it goes soon after the save: ${after} ms`)
  assert.deepEqual(asked, [])
  assert.deepEqual(toasts, ['Saving…', 'gone'])
})

test('a change of a thing and an Undo on their way are waited for too', async () => {
  for (const [begins, done] of [[{ inFlight: true }, { inFlight: false }], [{ objectUndoBusy: true }, { objectUndoBusy: false }]] as const) {
    const { answer, after, asked } = await press({ begins, later: { 400: done } })
    assert.deepEqual([answer, asked], ['leave', []])
    assert.ok(after >= 400, `${JSON.stringify(begins)} was not waited for`)
  }
})

test('a save that takes longer is asked about, and the answer decides', async () => {
  for (const [yes, expected] of [[false, 'stay'], [true, 'answered']] as const) {
    const { answer, after, asked, toasts } = await press({ begins: { settingSaves: 1 }, yes })
    assert.equal(answer, expected)
    assert.ok(after >= 1000 && after <= 5000, `it waits a moment, not for ever: ${after} ms`)
    assert.deepEqual(asked, ['A change is still being saved and may be lost. Go back to scanning anyway?'])
    assert.deepEqual(toasts, ['Saving…', 'gone'])
  }
})

test('a save that fails meanwhile is counted in the question about what is not saved', async () => {
  const failed = { settingSaves: 0, unsaved: 1 }
  const { answer, asked } = await press({ begins: { settingSaves: 1 }, later: { 200: failed } })
  assert.equal(answer, 'stay')
  assert.deepEqual(asked, ['1 change is not saved. Go back to scanning anyway?'])
  assert.equal((await press({ begins: { settingSaves: 1 }, later: { 200: failed }, yes: true })).answer, 'answered')
})

test('a change that lost to somebody else\'s is said before the page goes, once', async () => {
  const lost = { inFlight: false, editSaveState: 'conflict' }
  for (const [yes, expected] of [[false, 'stay'], [true, 'answered']] as const) {
    const { answer, asked } = await press({ begins: { inFlight: true, editSaveState: 'saving' }, later: { 200: lost }, yes })
    assert.equal(answer, expected)
    assert.deepEqual(asked, ['Not saved. Someone else changed the name first. Go back to scanning anyway?'])
  }
  const { asked } = await press({ begins: { inFlight: true, editSaveState: 'saving' }, later: { 200: { ...lost, unsaved: 1 } } })
  assert.deepEqual(asked, ['Not saved. Someone else changed the name first. Other changes are not saved yet. Go back to scanning anyway?'])
  // One that was said before the press isn't asked about again.
  assert.deepEqual(await press({ before: lost }), { answer: 'leave', after: 0, asked: [], toasts: [] })
})

test('the arrow in the apps goes this way', () => {
  assert.match(viewerSource, /scanAgain: \{ href: scannerHref, mayLeave: leavesForScanner \}/)
})
