/**
 * Place settings' "Rooms and floors" counts the rooms the editor's left panel lists, a room added and not scanned yet
 * included. Home on the phone lists only the rooms that hold a scan (homeModel), which is where the editor's count came
 * from before.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. This takes placePage from the source and runs it
 * with what it calls standing in, as picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/place_settings_rooms.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PLACE_SETTINGS_COPY, roomsText } from '../../../src/ui/fp/settings-copy.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** Every element placePage reaches for: text, hidden, a select's options and value. */
function stubDocument(): { document: unknown, text: (id: string) => string } {
  const els = new Map<string, Record<string, unknown>>()
  const el = (id: string): Record<string, unknown> => {
    let found = els.get(id)
    if (!found) {
      found = { id, textContent: '', hidden: false, value: '', replaceChildren: () => {} }
      found['closest'] = () => found
      els.set(id, found)
    }
    return found
  }
  return {
    document: { getElementById: el, querySelectorAll: () => [] },
    text: (id) => String(el(id)['textContent']),
  }
}

function runPlacePage(rooms: { panel: string[], home: string[] }): { words: string, page: { top: unknown[] } } {
  const NO_ROOM_ID = '__no_room__'
  const { document, text } = stubDocument()
  const place = { projectId: 'p1', name: 'Test flat', areas: [] }
  const names = [
    'document', 'currentProject', 'world', 'knownProjects', 'NO_ROOM_ID', 'homeRooms', 'panelState', 'placeMarks',
    'suggestedFixes', 'PLACE_SETTINGS_COPY', 'roomsText', 'marksText', 'typeWord', 'PLACE_KIND_BY_WORD', 'Option',
    'canEdit', 'canDeletePlace', 'removePlace',
  ]
  const page = new Function(...names, `${viewerFunction('placePage')}\nreturn placePage()`)(
    document, place, { scans: [] }, [], NO_ROOM_ID,
    () => [...rooms.home, NO_ROOM_ID].map((id) => ({ id })),
    () => ({ rooms: [...rooms.panel, NO_ROOM_ID].map((id) => ({ id })) }),
    () => null, () => 0, PLACE_SETTINGS_COPY, roomsText, () => '', () => 'Home', { Home: 'home' },
    function Option(this: unknown, text: string) { return { text } }, () => false, () => false, () => {},
  ) as { top: unknown[] }
  return { words: text('place-rooms-now'), page }
}

test('Rooms and floors counts a room added in the editor that has no scan yet', () => {
  const { words, page } = runPlacePage({ panel: ['living', 'kitchen', 'hall'], home: ['living', 'kitchen'] })
  assert.equal(words, '3 rooms')
  // A link that can only look reads the same count in the facts at the top.
  const facts = page.top[0] as { rows: Array<{ label: string, value: string }> }
  assert.equal(facts.rows.find((row) => row.label === PLACE_SETTINGS_COPY.rooms)?.value, '3 rooms')
})

test('the scans with no room are not counted as a room', () => {
  assert.equal(runPlacePage({ panel: ['living'], home: ['living'] }).words, '1 room')
  assert.equal(runPlacePage({ panel: [], home: [] }).words, PLACE_SETTINGS_COPY.noRooms)
})
