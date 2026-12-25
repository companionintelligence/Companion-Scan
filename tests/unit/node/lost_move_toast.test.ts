/**
 * A move the editor loses is said where the person is looking, not only in the right panel's line, which has just closed:
 * Done on a move that lost to someone else's says "Not saved. Someone else moved it first. ..." in a toast. A reload of
 * the Place that drops changes says "✕ 1 change was not saved before the Place reloaded." in one.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. keepMove is taken from the source and run with what
 * it calls standing in, as picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/lost_move_toast.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONFLICT_ADVICE } from '../../../src/viewer/edit-conflict.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  if (from === -1) return ''
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const NOTE = `Someone else moved it first. ${CONFLICT_ADVICE}`

/** Done on a Refrigerator moved and not saved, its save answering `saved` with the queue's state then `state`. */
async function doneWith(saved: boolean, state: 'conflict' | 'failed' | 'saved'): Promise<Array<{ message: string, kind?: string }>> {
  const said: Array<{ message: string, kind?: string }> = []
  const fridge = { name: 'Refrigerator' }
  const names = [
    'selectedTransformTarget', 'stitch', 'finishLineUp', 'objectUndo', 'endMove', 'dropPicked', 'drawPicked', 'worldGen',
    'savingMove', 'saveMove', 'matrixOf', 'stableObjectId', 'staleUndo', 'undoObjectEdit', 'scanForObject', 'applyMatrix',
    'updateTransformReadout', 'say', 'thingMoved', 'VIEW_COPY', 'editSaveState', 'editConflictNote',
  ]
  const keepMove = new Function(...names, `let doing = { kind: 'move', name: 'Refrigerator', scanId: 'scan-kitchen' }
    ${viewerFunction('sayMoveLost')}
    ${viewerFunction('keepMove')}
    return keepMove`)(
    fridge, { isUnsaved: () => true, savedMatrix: () => [1] }, () => {}, { newest: () => null, forToast: () => null }, () => {}, () => {}, () => {}, 7,
    (saving: Promise<boolean>) => saving, async () => saved, () => [1], () => 'fridge-1', () => {}, async () => {}, () => null, () => {},
    () => {}, (options: { message: string, kind?: string }) => said.push({ message: options.message, kind: options.kind }), (name: string) => `${name} moved.`,
    { undo: 'Undo' }, state, NOTE,
  ) as () => Promise<void>
  await keepMove()
  return said
}

test('Done on a move that lost to someone else\'s says so in a toast', async () => {
  assert.deepEqual(await doneWith(false, 'conflict'), [{ message: `Not saved. ${NOTE}`, kind: 'err' }])
})

test('a move that saved says it moved; one that failed for another reason stays in the banner without a toast', async () => {
  assert.deepEqual(await doneWith(true, 'saved'), [{ message: 'Refrigerator moved.', kind: 'ok' }])
  assert.deepEqual(await doneWith(false, 'failed'), [])
})

test('a line-up that lost to someone else\'s says so the same way', () => {
  const finish = viewerFunction('finishLineUp')
  assert.match(finish, /if \(!saved \|\| gen !== worldGen\) \{\n\s+sayMoveLost\(gen\)\n\s+return\n\s+\}/)
})

test('a reload of the Place that drops changes says how many in a toast as well as in the panel\'s line', async () => {
  const { droppedOnReload } = await import('../../../src/viewer/edit-conflict.ts') as { droppedOnReload?: (count: number) => string }
  assert.equal(typeof droppedOnReload, 'function')
  assert.equal(droppedOnReload!(1), '✕ 1 change was not saved before the Place reloaded.')
  assert.equal(droppedOnReload!(3), '✕ 3 changes were not saved before the Place reloaded.')
  const init = viewerFunction('initWorldScene')
  assert.match(init, /if \(unsavedEdits > 0\) \{\n\s+droppedEdits = unsavedEdits\n\s+say\(\{ message: droppedOnReload\(unsavedEdits\), kind: 'err' \}\)\n\s+\}/)
  assert.match(viewerFunction('showEditSaveState'), /line\.textContent = droppedOnReload\(droppedEdits\)/)
})
