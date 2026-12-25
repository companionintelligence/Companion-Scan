/**
 * On a computer, a move nobody pressed Done or Cancel on is left where it is, not saved, when the person goes to another
 * room, scan, thing or Place settings from the side panel, or lines a room up. It shows in the move banner's "moved · not
 * saved" with Save and Discard, as on a phone, where it used to be put back without a word. Cancel and Escape still put
 * it back.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. These take its functions from the source and run
 * them with what they call standing in, as picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/move_left_unsaved.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** endMove with a move under way on `target`, unsaved: what the tracker and the view were told. */
function endWith(how: 'back' | 'leave', kind: 'move' | 'lineup'): string[] {
  const calls: string[] = []
  const target = { name: 'Table' }
  const stitch = {
    isUnsaved: (node: unknown) => node === target,
    restore: (node: { name: string }) => calls.push(`restore ${node.name}`),
    setSeeThrough: (scanId: string) => calls.push(`see-through ${scanId}`),
  }
  const end = new Function(
    'selectedTransformTarget', 'floorHandles', 'moveMode', 'stitch', 'setPlan', 'drawPicked', 'calls',
    `let doing = ${JSON.stringify({ kind, scanId: 'scan-a', ghost: false, plan: false })}
    ${viewerFunction('endMove')}
    return endMove`,
  )(
    target, { cancelDrag: () => calls.push('drag cancelled'), hide: () => {} }, { exit: () => calls.push('banner exit') }, stitch,
    () => {}, () => calls.push('drawn'), calls,
  ) as (how: 'back' | 'leave') => void
  end(how)
  return calls
}

test('leaving a move keeps the moved thing where it is, unsaved; going back puts it back', () => {
  assert.deepEqual(endWith('leave', 'move'), ['banner exit', 'drawn'])
  assert.deepEqual(endWith('leave', 'lineup'), ['banner exit', 'see-through scan-a', 'drawn'])
  assert.deepEqual(endWith('back', 'move'), ['drag cancelled', 'banner exit', 'restore Table', 'drawn'])
})

test('a room, a scan, a thing or Place settings opened from the side panel leaves the move under way, not back', () => {
  for (const name of ['goToRoom', 'openScan', 'openThingRow', 'openPlacePage']) {
    const body = viewerFunction(name)
    assert.match(body, /^function \w+\([^)]*\)\s*\{\n {2}endMove\('leave'\)\n/, `${name} starts by leaving the move`)
    assert.doesNotMatch(body, /endMove\('back'\)/, name)
  }
  // So does a room's Line up in the side panel, the corner of the view or a scan's checklist, which starts another move.
  const lineUp = viewerFunction('startLineUp')
  assert.match(lineUp, /\n {2}endMove\('leave'\)\n/, 'startLineUp leaves the move under way')
  assert.doesNotMatch(lineUp, /endMove\('back'\)/, 'startLineUp')
  // Cancel and Escape on a computer still put it back, then open the room or scan it was begun from.
  const cancel = viewerFunction('cancelMove')
  assert.ok(cancel.indexOf("endMove('back')") < cancel.indexOf('goToRoom('), 'Cancel puts it back before it goes to the room')
})
