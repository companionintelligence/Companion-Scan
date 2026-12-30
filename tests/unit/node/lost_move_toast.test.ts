/**
 * A move the editor loses is said where the person is looking, not only in the right panel's line, which has just closed:
 * Done on a move that lost to someone else's says "Not saved. Someone else moved it first. ..." in a toast. A reload of
 * the Place that drops changes says "✕ 1 change was not saved before the Place reloaded." in one, or that it may not have
 * been saved when a save was on its way. A scan's open Use yours / Keep theirs question, which the reload keeps, isn't
 * counted in the toast.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. keepMove, finishLineUp and saveMove are taken from
 * the source and run on the editor's own save queue (PendingSaves), with the rest of what they call standing in, as
 * picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/lost_move_toast.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONFLICT_ADVICE, droppedOnReload } from '../../../src/viewer/edit-conflict.ts'
import { PendingSaves, isEditConflictError } from '../../../src/viewer/editor.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  if (from === -1) return ''
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const NOTE = `Someone else moved it first. ${CONFLICT_ADVICE}`
const RENAMED = `Someone else renamed it first. ${CONFLICT_ADVICE}`

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
/** What postEditPatch throws when someone else changed the same field first. */
const lostTo = (note: string): Error => Object.assign(new Error(note), { status: 409, conflict: true })
const offline = (): Error => new TypeError('Failed to fetch')

type Said = Array<{ message: string, kind?: string }>

interface Done {
  /** A Refrigerator moved, or the Kitchen lined up by hand. */
  kind?: 'move' | 'lineup'
  /** Saves queued before Done. */
  before?: (saves: PendingSaves) => void
  /** Saves queued while Done's save is on its way. */
  meanwhile?: (saves: PendingSaves) => void
}

/** Done on a move not saved, its save posting with `post`. Gives every toast said until the queue has answered. */
async function doneWith(post: () => Promise<void>, { kind = 'move', before, meanwhile }: Done = {}): Promise<Said> {
  const said: Said = []
  const saves = new PendingSaves(() => {})
  const doing = kind === 'lineup'
    ? { kind: 'lineup', name: 'Kitchen', scanId: 'scan-kitchen', room: null }
    : { kind: 'move', name: 'Refrigerator', scanId: 'scan-kitchen' }
  const standIns: Record<string, unknown> = {
    selectedTransformTarget: { name: 'Refrigerator' },
    stitch: { isUnsaved: () => true, savedMatrix: () => [1] },
    objectUndo: { newest: () => null, forToast: () => null },
    endMove: () => {},
    dropPicked: () => {},
    drawPicked: () => {},
    worldGen: 7,
    savingMove: (saving: Promise<boolean>) => saving,
    matrixOf: () => [1],
    stableObjectId: () => 'fridge-1',
    staleUndo: () => {},
    undoObjectEdit: async () => {},
    scanForObject: () => null,
    applyMatrix: () => {},
    updateTransformReadout: () => {},
    say: (options: { message: string, kind?: string }) => said.push({ message: options.message, kind: options.kind }),
    thingMoved: (name: string) => `${name} moved.`,
    placedByHand: (name: string) => `${name} placed by hand.`,
    linedUpWith: (name: string, other: string) => `${name} lined up with ${other}.`,
    VIEW_COPY: { undo: 'Undo' },
    placeHistory: { visitRoom: () => {} },
    goToRoom: () => {},
    refreshPanel: () => {},
    sayIfNot: () => {},
    editSaves: saves,
    moveKey: () => 'transform:fridge-1',
    saveSelectedTransform: post,
    isEditConflictError,
    // What the queue's last conflict said, which may be another edit's: the toast says the move's own.
    editConflictNote: 'the last conflict of the queue',
  }
  const keepMove = new Function(...Object.keys(standIns), `let doing = ${JSON.stringify(doing)}
    ${viewerFunction('saveMove')}
    ${viewerFunction('sayMoveLost')}
    ${viewerFunction('finishLineUp')}
    ${viewerFunction('keepMove')}
    return keepMove`)(...Object.values(standIns)) as () => Promise<void>
  before?.(saves)
  const done = keepMove()
  meanwhile?.(saves)
  await done
  // A line-up's save answers after Done has returned.
  while (saves.inFlight) await tick()
  await tick()
  return said
}

test('Done on a move that lost to someone else\'s says so in a toast', async () => {
  assert.deepEqual(await doneWith(async () => { throw lostTo(NOTE) }), [{ message: `Not saved. ${NOTE}`, kind: 'err' }])
})

test('a move that saved says it moved; one that failed for another reason stays in the banner without a toast', async () => {
  assert.deepEqual(await doneWith(async () => {}), [{ message: 'Refrigerator moved.', kind: 'ok' }])
  assert.deepEqual(await doneWith(async () => { throw offline() }), [])
  assert.deepEqual(await doneWith(async () => { throw Object.assign(new Error('403'), { status: 403 }) }), [])
})

test('a move that lost is said while another save is still on its way', async () => {
  const said = await doneWith(async () => {
    await tick()
    throw lostTo(NOTE)
  }, { meanwhile: (saves) => void saves.save('fields:hob', async () => { await tick(); await tick() }) })
  assert.deepEqual(said, [{ message: `Not saved. ${NOTE}`, kind: 'err' }])
})

test('a move that failed offline is not said to have lost because another edit lost in the same run', async () => {
  const said = await doneWith(async () => {
    await tick()
    throw offline()
  }, { before: (saves) => void saves.save('fields:hob', async () => { await tick(); throw lostTo(RENAMED) }) })
  assert.deepEqual(said, [])
})

test('a line-up that lost to someone else\'s says so the same way', async () => {
  assert.deepEqual(await doneWith(async () => { throw lostTo(NOTE) }, { kind: 'lineup' }), [{ message: `Not saved. ${NOTE}`, kind: 'err' }])
  assert.deepEqual(await doneWith(async () => {}, { kind: 'lineup' }), [{ message: 'Kitchen placed by hand.', kind: 'ok' }])
  assert.deepEqual(await doneWith(async () => { throw offline() }, { kind: 'lineup' }), [])
})

type Toast = { message: string, kind?: string }

/** sayDroppedOnReload from the source, on the editor's own queue, with `questions` scan questions open. */
function reloadToast(saves: PendingSaves, questions = 0): (unsaved: number) => Toast[] {
  const said: Toast[] = []
  const say = (toast: Toast): void => { said.push({ message: toast.message, kind: toast.kind }) }
  const run = new Function('scanQuestionCount', 'say', 'droppedOnReload', 'editSaves', `${viewerFunction('sayDroppedOnReload')}\nreturn sayDroppedOnReload`)(
    () => questions, say, droppedOnReload, saves,
  ) as (unsaved: number) => void
  return (unsaved) => {
    said.length = 0
    run(unsaved)
    return [...said]
  }
}

test('a reload of the Place that drops changes says how many in a toast as well as in the panel\'s line', () => {
  assert.equal(droppedOnReload(1), '✕ 1 change was not saved before the Place reloaded.')
  assert.equal(droppedOnReload(3), '✕ 3 changes were not saved before the Place reloaded.')
  const toast = reloadToast(new PendingSaves(() => {}))
  assert.deepEqual(toast(1), [{ message: '✕ 1 change was not saved before the Place reloaded.', kind: 'err' }])
  assert.deepEqual(toast(3), [{ message: '✕ 3 changes were not saved before the Place reloaded.', kind: 'err' }])
  assert.deepEqual(toast(0), [])
  const init = viewerFunction('initWorldScene')
  assert.match(init, /if \(unsavedEdits > 0\) \{\n\s+droppedEdits = unsavedEdits\n\s+sayDroppedOnReload\(unsavedEdits\)\n\s+\}/)
  // The panel's line counts every change the reload dropped, as before.
  assert.match(viewerFunction('showEditSaveState'), /line\.textContent = droppedOnReload\(droppedEdits\)/)
})

test('a move whose save is on its way at the reload may still reach the server, so the toast says it may not have been saved', async () => {
  assert.equal(droppedOnReload(1, true), '✕ 1 change may not have been saved before the Place reloaded. If it\'s missing, make it again.')
  assert.equal(droppedOnReload(2, true), '✕ 2 changes may not have been saved before the Place reloaded. If they\'re missing, make them again.')
  const saves = new PendingSaves(() => {})
  let land = (): void => {}
  const posted = saves.save('transform:fridge-1', () => new Promise<void>((resolve) => { land = resolve }))
  await tick()
  assert.equal(saves.inFlight, true, 'the move\'s post is on its way')
  const toast = reloadToast(saves)
  assert.deepEqual(toast(1), [{ message: '✕ 1 change may not have been saved before the Place reloaded. If it\'s missing, make it again.', kind: 'err' }])
  assert.deepEqual(toast(2), [{ message: '✕ 2 changes may not have been saved before the Place reloaded. If they\'re missing, make them again.', kind: 'err' }])
  land()
  assert.equal(await posted, true)
  assert.deepEqual(toast(1), [{ message: '✕ 1 change was not saved before the Place reloaded.', kind: 'err' }], 'with nothing on its way, the words are as before')
})

test('a scan\'s open Use yours / Keep theirs question, which the reload keeps, is left out of the toast but not of the count', () => {
  const saves = new PendingSaves(() => {})
  assert.deepEqual(reloadToast(saves, 1)(1), [], 'the question alone gives no toast')
  assert.deepEqual(reloadToast(saves, 1)(2), [{ message: '✕ 1 change was not saved before the Place reloaded.', kind: 'err' }])
  // The leave guard and the panel's line still count it (unsavedSettingCount, in unsavedChangeCount).
  assert.match(VIEWER, /\nfunction unsavedSettingCount\(\): number \{\n\s+return unsavedSettings\.size \+ scanQuestionCount\(\)\n\}/)
  assert.match(viewerFunction('scanQuestionCount'), /document\.querySelectorAll\('\.scan-details-form \[data-whose\]:not\(\[hidden\]\)'\)\.length/)
})

/** showEditSaveState from the source on the editor page (DESK_ON), with `dropped` changes a reload dropped. */
function saveLine(dropped: number): { show: (state: string) => void, line: { textContent: string, className: string }, said: Toast[] } {
  const said: Toast[] = []
  const line = { textContent: '', className: '' }
  const standIns: Record<string, unknown> = {
    document: { getElementById: (id: string) => id === 'edit-save-status' ? line : null },
    DESK_ON: true,
    say: (toast: Toast) => said.push({ message: toast.message, kind: toast.kind }),
    droppedOnReload,
    editConflictNote: NOTE,
    editSaves: { pendingCount: 0 },
    notSavedCopy: () => 'Not saved yet. Trying again by itself.',
  }
  const show = new Function(...Object.keys(standIns), `let droppedEdits = ${dropped}
    ${viewerFunction('showEditSaveState')}
    return showEditSaveState`)(...Object.values(standIns)) as (state: string) => void
  return { show, line, said }
}

test('the panel\'s line for a reload says what was dropped without a toast of its own, so the reload\'s toast is the one left', () => {
  const { show, line, said } = saveLine(1)
  show('idle')
  assert.equal(line.textContent, '✕ 1 change was not saved before the Place reloaded.')
  show('idle')
  assert.deepEqual(said, [], 'sayDroppedOnReload has said it, with its own count and words')
  // A save that lost to someone else's while the panel is up is still said in a toast as well as on the line.
  const conflict = saveLine(0)
  conflict.show('conflict')
  assert.equal(conflict.line.textContent, `Not saved. ${NOTE}`)
  assert.deepEqual(conflict.said, [{ message: `Not saved. ${NOTE}`, kind: 'err' }])
})
