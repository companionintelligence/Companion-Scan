/**
 * A thing's Rename on the room page (src/ui/fp/thing-rows.ts). Saved with no name, the sheet asks for the thing's name,
 * not the room's, and sends nothing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { RoomThing } from '../../../src/project/room-model.ts'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'
import { thingRows, type ThingAnswer } from '../../../src/ui/fp/thing-rows.ts'
import { asDocument, FakeDocument, FakeHistory } from '../../support/fake-dom.ts'

const chair: RoomThing = {
  id: 'scan-1:obj-1:lod',
  label: 'chair',
  labelSource: 'scan',
  description: null,
  confidence: 0.4,
  position: null,
  size: 0,
  scanId: 'scan-1',
  scanIds: ['scan-1'],
  photo: null,
  objectId: 'obj-1',
  filename: 'scan-1.json',
}

test("a thing's Rename saved with no name asks for the thing's name, not the room's, and sends nothing", (t) => {
  // The sheet goes on the page's one back stack (src/ui/fp/back-stack.ts), which is made from `window.history`.
  const history = new FakeHistory()
  Object.defineProperty(globalThis, 'window', { value: Object.assign(history, { history }), configurable: true, writable: true })
  t.after(() => { delete (globalThis as { window?: unknown }).window })
  const fakeDoc = new FakeDocument()
  const doc = asDocument(fakeDoc)
  const sent: ThingAnswer[] = []
  const rows = thingRows(doc, {
    loadPhoto: async () => null,
    answer: async (_thing, answer) => { sent.push(answer); return null },
    placeIt: () => {},
    canEdit: () => true,
    canPlace: () => false,
    run: async (_key, work) => { await work() },
    busy: new Set(),
    redraw: () => {},
    isOpen: () => true,
  })
  const row = rows.unsureRow(chair)
  doc.body.append(row)
  const rename = [...row.querySelectorAll('button')].find((button) => button.textContent?.includes(ROOM_COPY.rename))
  assert.ok(rename, 'the unsure row has Rename')
  rename.click()
  const input = doc.getElementById('room-page-thing-name-input') as HTMLInputElement | null
  const save = doc.getElementById('room-page-thing-name-save') as HTMLButtonElement | null
  assert.ok(input && save, 'Rename opens the name sheet')
  assert.equal(input.value, 'Chair', "the sheet starts on the thing's name")
  input.value = '   '
  save.click()
  const error = doc.querySelector('.fp-field-error-text')?.textContent ?? 'no error line'
  assert.equal(error, 'Give the thing a name.')
  assert.notEqual(error, ROOM_COPY.noName, "the room's own line stays the room's")
  assert.deepEqual(sent, [], 'nothing is sent')
})
