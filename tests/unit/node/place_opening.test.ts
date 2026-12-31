/**
 * A place opening in the editor (src/viewer/place-opening.ts, docs/factory/31-editor-opening/0001): what the view says while
 * the rooms come, when a room is in or didn't open and what the page lets a person use meanwhile. In a fake DOM
 * (tests/support/fake-dom.ts); tests/mock-editor-opening.spec.ts opens sample places in Chromium.
 *
 * Run: node --no-warnings --test tests/unit/node/place_opening.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlaceOpening, MOST_CHIPS, roomOpening, STILL_AFTER_MS, type OpeningRoom } from '../../../src/viewer/place-opening.ts'
import { noneArrived, roomsDidntOpen, roomsIn, STILL_OPENING } from '../../../src/ui/fp/view-copy.ts'
import { openFailureWhy } from '../../../src/viewer/world-rules.ts'
import { inRoomsThatOpened } from '../../../src/ui/fp/home-copy.ts'
import { asDocument, FakeClock, FakeDocument } from '../../support/fake-dom.ts'

const ROOMS: OpeningRoom[] = [
  { id: 'living', name: 'Living room', scanIds: ['s1', 's2'] },
  { id: 'kitchen', name: 'Kitchen', scanIds: ['s3'] },
  { id: 'bed', name: 'Bedroom', scanIds: ['s4'] },
]

function page() {
  const doc = new FakeDocument()
  for (const [tag, id] of [['div', 'loading-overlay'], ['span', 'loading-text'], ['ul', 'opening-rooms'], ['p', 'opening-still'], ['input', 'find-thing'], ['div', 'tool-dock']] as const) {
    const element = doc.createElement(tag)
    element.id = id
    doc.body.append(element)
  }
  for (const id of ['sidebar-reopen-tab', 'btn-plan']) {
    const tool = doc.createElement('button')
    tool.id = id
    doc.getElementById('tool-dock')!.append(tool)
  }
  doc.body.classList.add('is-opening')
  doc.getElementById('loading-overlay')!.classList.add('visible')
  const clock = new FakeClock()
  let changes = 0
  const opening = createPlaceOpening(() => { changes += 1 }, asDocument(doc), clock as unknown as Window)
  const el = (id: string) => doc.getElementById(id)!
  const chips = () => el('opening-rooms').children.map((chip) => `${chip.textContent}${chip.classList.contains('is-in') ? ' in' : chip.classList.contains('is-out') ? ' out' : ''}`)
  return { doc, clock, opening, el, chips, changes: () => changes }
}

test('a room is in once each of its scans has been drawn or has failed with one drawn, out when none was', () => {
  const room = ROOMS[0]!
  assert.equal(roomOpening(room, new Map()), 'waiting')
  assert.equal(roomOpening(room, new Map([['s1', 'in']])), 'waiting')
  assert.equal(roomOpening(room, new Map([['s1', 'out'], ['s2', 'in']])), 'in')
  assert.equal(roomOpening(room, new Map([['s1', 'out'], ['s2', 'out']])), 'out')
  assert.equal(roomOpening({ id: 'none', name: 'Hall', scanIds: [] }, new Map()), 'in')
})

test('the view names the place and its rooms and ticks each off as it comes', () => {
  const { opening, el, chips, changes } = page()
  opening.start(null)
  assert.equal(el('loading-text').textContent, '', 'the spinner alone until the place is known')
  opening.start('Maple House')
  assert.equal(el('loading-text').textContent, 'Opening Maple House in 3D.', 'a place switched to is named before its rooms are counted')
  opening.rooms('Maple House', ROOMS)
  assert.equal(el('loading-text').textContent, 'Opening Maple House in 3D. 3 rooms.')
  assert.deepEqual(chips(), ['Living room', 'Kitchen', 'Bedroom'])
  opening.scanIn('s3')
  opening.scanIn('s1')
  assert.deepEqual(chips(), ['Living room', 'Kitchen in', 'Bedroom'])
  opening.scanOut('s2', openFailureWhy('responded with 500'))
  opening.scanOut('s4', openFailureWhy('Failed to fetch'))
  assert.deepEqual(chips(), ['Living room in', 'Kitchen in', 'Bedroom out'])
  assert.equal(changes(), 4)
  assert.deepEqual([opening.of('living'), opening.of('bed'), opening.of('kids')], ['in', 'out', 'in'])
  assert.deepEqual(opening.out().map(({ room, why }) => [room.name, why]), [['Bedroom', 'no answer came.']])
})

test('a scan drawn stays drawn when its full file fails after', () => {
  const { opening } = page()
  opening.start('Maple House')
  opening.rooms('Maple House', ROOMS)
  opening.scanIn('s3')
  opening.scanOut('s3', 'the server answered 500.')
  assert.equal(opening.of('kitchen'), 'in')
})

test('a room still being built is not counted, does not fail and keeps no place in the words', () => {
  const { opening, el, chips } = page()
  opening.start('Maple House')
  opening.rooms('Maple House', ROOMS)
  // The Bedroom's only scan has no file yet. One of the Living room's two hasn't either.
  opening.scanNone('s4')
  opening.scanNone('s2')
  assert.equal(el('loading-text').textContent, 'Opening Maple House in 3D. 2 rooms.')
  assert.deepEqual(chips(), ['Living room', 'Kitchen'])
  assert.equal(opening.of('bed'), 'in', 'its row is drawn as it was, with what it waits for')
  opening.scanIn('s1')
  opening.scanOut('s3', 'the server answered 500.')
  assert.deepEqual(chips(), ['Living room in', 'Kitchen out'])
  assert.deepEqual(opening.out().map(({ room }) => room.name), ['Kitchen'])
  assert.deepEqual(opening.all().map((room) => room.name), ['Living room', 'Kitchen'], 'the strip counts the rooms opening')
  opening.scanNone('s1')
  assert.equal(opening.of('living'), 'in', 'a scan already drawn stays drawn')
})

test('a scan that comes after the place opened puts its room in, a room that didn\'t open as well', () => {
  const { opening, changes } = page()
  opening.start('Maple House')
  opening.rooms('Maple House', ROOMS)
  for (const id of ['s1', 's2', 's3']) opening.scanIn(id)
  opening.scanOut('s4', 'the server answered 500.')
  opening.end()
  assert.equal(opening.of('bed'), 'out')
  const before = changes()
  opening.joined('s9', ROOMS[2]!)
  assert.equal(opening.of('bed'), 'in')
  assert.deepEqual(opening.out(), [])
  assert.equal(changes(), before + 1, 'the row, the strip and search hear of it')
  opening.joined('s10', { id: 'study', name: 'Study', scanIds: ['s10'] })
  assert.deepEqual([opening.of('study'), opening.of('living')], ['in', 'in'], 'a new room is in and the others stay as they were')
})

test('a big place is counted in, not named room by room', () => {
  const { opening, chips } = page()
  const many = Array.from({ length: MOST_CHIPS + 4 }, (_, index) => ({ id: `r${index}`, name: `Room ${index}`, scanIds: [`s${index}`] }))
  opening.start('Big house')
  opening.rooms('Big house', many)
  opening.scanIn('s0')
  opening.scanOut('s1', '')
  assert.deepEqual(chips(), [roomsIn(2, MOST_CHIPS + 4)])
  assert.equal(roomsIn(2, 12), '2 of 12 rooms in.')
})

test('a slow place says it is still opening and stops saying so when it opens', () => {
  const { opening, el, clock } = page()
  opening.start('Maple House')
  clock.tick(STILL_AFTER_MS - 1)
  assert.notEqual(el('opening-still').textContent, STILL_OPENING)
  clock.tick(1)
  assert.equal(el('opening-still').textContent, STILL_OPENING)
  assert.equal(el('opening-still').hidden, false)
  opening.end()
  assert.equal(el('opening-still').hidden, true)
  opening.start('Lake cabin')
  assert.equal(el('opening-still').hidden, true, 'the next place starts its own wait')
  opening.end()
  assert.equal(clock.pending, 0)
})

test('search and the tools wait while it opens and come on with the view', () => {
  const { doc, opening, el } = page()
  opening.start('Maple House')
  assert.deepEqual([doc.body.classList.contains('is-opening'), el('find-thing').disabled, el('btn-plan').hasAttribute('inert'), el('loading-overlay').classList.contains('visible')], [true, true, true, true])
  assert.equal(opening.opening, true)
  assert.equal(el('sidebar-reopen-tab').hasAttribute('inert'), false, 'the list can be opened meanwhile')
  opening.end()
  assert.deepEqual([doc.body.classList.contains('is-opening'), el('find-thing').disabled, el('btn-plan').hasAttribute('inert'), el('loading-overlay').classList.contains('visible')], [false, false, false, false])
  assert.equal(opening.opening, false)
})

test('Try again puts the rooms asked for back on their way and no other', () => {
  const { opening } = page()
  opening.start('Maple House')
  opening.rooms('Maple House', ROOMS)
  for (const id of ['s1', 's2', 's3']) opening.scanIn(id)
  opening.scanOut('s4', 'the server answered 500.')
  opening.end()
  opening.again(['s4'])
  assert.deepEqual([opening.of('bed'), opening.of('kitchen')], ['waiting', 'in'])
  assert.deepEqual(opening.out(), [])
  opening.scanIn('s4')
  assert.equal(opening.of('bed'), 'in')
})

test("the words for rooms that didn't open", () => {
  assert.equal(roomsDidntOpen(['Bedroom']), "Bedroom didn't open in 3D.")
  assert.equal(roomsDidntOpen(['Bedroom', 'Hall', 'Kitchen']), "Bedroom, Hall and Kitchen didn't open in 3D.")
  assert.equal(noneArrived(4), 'None of its 4 rooms arrived.')
  assert.equal(noneArrived(1), "Its room didn't arrive.")
  assert.equal(inRoomsThatOpened(null, 'bed', roomsDidntOpen(['Bedroom'])), "Nothing called bed in the rooms that opened. Bedroom didn't open in 3D.")
  assert.equal(inRoomsThatOpened('2 things called lamp', 'lamp', roomsDidntOpen(['Hall'])), "2 things called lamp in the rooms that opened. Hall didn't open in 3D.")
  assert.deepEqual(['fetch /scans/s4/scan.glb responded with 500: Internal Server Error', 'Failed to fetch', 'Unexpected end of JSON input'].map(openFailureWhy), ['the server answered 500.', 'no answer came.', "its file couldn't be read."])
})
