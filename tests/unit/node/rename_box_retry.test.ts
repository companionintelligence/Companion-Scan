/**
 * The Rename box of a thing's page closes when the name is kept to be sent again by itself (the server didn't answer):
 * the panel's line says "Not saved yet. Trying again by itself." and the box has nothing to add. It still says why when
 * the server refused the name, or when the name was dropped and nothing sends it again: a Place switch, or someone else
 * renaming it first while other fields of the object wait to be sent.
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
import { PendingSaves } from '../../../src/viewer/editor.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const REFUSED = 'Not saved. This link can only look.'

/** How the queue has the rename after its save answered false. */
interface Queue {
  /** The rename's key still waits in the queue. */
  waiting: boolean
  /** The server refused the rename itself for good. */
  refused?: boolean
  /** Another edit was refused for good, a move, say. */
  otherRefused?: boolean
  /** The name is still staged to be sent. A conflict drops it while other fields of the object stay. */
  nameStaged?: boolean
}

/** saveThingName for an object no Thing claims, with its save answering false and the queue as `queue` has it. */
async function renameWhen({ waiting, refused = false, otherRefused = false, nameStaged = waiting }: Queue): Promise<string | null> {
  const key = 'fields:scan-a:chair-1'
  const names = [
    'worldGen', 'postEditPatch', 'saveObjectFields', 'renameSelectedObject', 'editSaves', 'objectFields', 'objectFieldsKey',
    'refusalCopy', 'ROOM_COPY', 'accountState', 'isLinkRefusalError', 'plainServerError', 'resolvedEdits', 'loadedScans',
    'reapplyObjectFields', 'selectedTransformTarget', 'syncThingForms', 'photoInventory', 'refreshPanel',
  ]
  const save = new Function(...names, `${viewerFunction('saveThingName')}\nreturn saveThingName`)(
    1, async () => {}, async () => false, async () => false,
    {
      refusedCount: Number(refused) + Number(otherRefused),
      has: (asked: string) => asked === key && waiting,
      isRefused: (asked: string) => asked === key && refused,
    },
    { get: (asked: string) => asked === key && nameStaged ? { label: 'Reading chair' } : undefined },
    () => key, () => REFUSED, ROOM_COPY, 'signed-in', () => false, (_: unknown, fallback: string) => fallback,
    () => ({}), new Map(), () => {}, null, () => {}, { refresh: () => {} }, () => {},
  ) as (thing: { node: unknown, row: unknown }, label: string | null) => Promise<string | null>
  return save({ node: { userData: {} }, row: null }, 'Reading chair')
}

test('a rename the server didn\'t answer closes the box: it is sent again by itself', async () => {
  assert.equal(await renameWhen({ waiting: true }), null)
  assert.equal(await renameWhen({ waiting: true, otherRefused: true }), null, 'another edit refused earlier is not this rename\'s refusal')
})

test('a rename the server refused, or one nothing sends again, still says why in the box', async () => {
  assert.equal(await renameWhen({ waiting: true, refused: true }), REFUSED)
  assert.equal(await renameWhen({ waiting: false }), ROOM_COPY.notSaved)
  assert.equal(await renameWhen({ waiting: true, nameStaged: false }), ROOM_COPY.notSaved, 'someone else renamed it first: only the other fields are sent again')
})

test('the queue says which key the server refused for good, so one refusal is not every edit\'s', async (t) => {
  t.mock.method(console, 'error', () => {})
  const saves = new PendingSaves(() => {})
  const fail = (status?: number) => async () => { throw Object.assign(new Error('not saved'), status === undefined ? {} : { status }) }
  assert.equal(await saves.save('transform:table', fail(400)), false)
  assert.equal(await saves.save('fields:chair', fail()), false)
  assert.deepEqual([saves.isRefused('transform:table'), saves.isRefused('fields:chair'), saves.isRefused('fields:lamp')], [true, false, false])
  assert.equal(saves.has('fields:chair'), true, 'the rename that got no answer still waits')
})
