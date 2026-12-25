/**
 * The Rename box of a thing's page closes when the name is kept to be sent again by itself (the server didn't answer):
 * the panel's line says "Not saved yet. Trying again by itself." and the box has nothing to add. It still says why when
 * the server refused the name, or when the edit was dropped and nothing sends it again.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. saveThingName is taken from the source and run with
 * what it calls standing in, as picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/rename_box_retry.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const REFUSED = 'Not saved. This link can only look.'

/** saveThingName for an object no Thing claims, with its save answering false and the queue as `queue` has it. */
async function renameWhen(queue: { waiting: boolean, refused: number }): Promise<string | null> {
  const names = [
    'worldGen', 'postEditPatch', 'saveObjectFields', 'renameSelectedObject', 'editSaves', 'objectFieldsKey', 'refusalCopy',
    'ROOM_COPY', 'accountState', 'isLinkRefusalError', 'plainServerError', 'resolvedEdits', 'loadedScans', 'reapplyObjectFields',
    'selectedTransformTarget', 'syncThingForms', 'photoInventory', 'refreshPanel',
  ]
  const save = new Function(...names, `${viewerFunction('saveThingName')}\nreturn saveThingName`)(
    1, async () => {}, async () => false, async () => false,
    { refusedCount: queue.refused, has: (key: string) => key === 'scan-a:chair-1' && queue.waiting },
    () => 'scan-a:chair-1', () => REFUSED, ROOM_COPY, 'signed-in', () => false, (_: unknown, fallback: string) => fallback,
    () => ({}), new Map(), () => {}, null, () => {}, { refresh: () => {} }, () => {},
  ) as (thing: { node: unknown, row: unknown }, label: string | null) => Promise<string | null>
  return save({ node: { userData: {} }, row: null }, 'Reading chair')
}

test('a rename the server didn\'t answer closes the box: it is sent again by itself', async () => {
  assert.equal(await renameWhen({ waiting: true, refused: 0 }), null)
})

test('a rename the server refused, or one nothing sends again, still says why in the box', async () => {
  assert.equal(await renameWhen({ waiting: true, refused: 1 }), REFUSED)
  assert.equal(await renameWhen({ waiting: false, refused: 0 }), ROOM_COPY.notSaved)
})
