/**
 * The phone's 3D view of a room (wave 29's 0012, the design's A19 to A22): its words, which pages get it, how it frames
 * and draws a room from its dots, a thing's sheet rows and the view itself in the tests' stand-in document
 * (tests/support/fake-dom.ts). The browser's part is tests/mock-footprint-3d-view.spec.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { photoCrop, PHOTO_CROP_SHARE } from '../../../src/project/room-model.ts'
import { ROOM_VIEW_HINT_KEY } from '../../../src/shared/storage-keys.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'
import {
  compassAndScale,
  conditionWord,
  foundIn,
  howSure,
  isItThis,
  measureWords,
  namedOn,
  openingRoom,
  positionFromStart,
  roomDidntOpen,
  scaleWords,
  sizeWide,
  thingAdded,
  thingId,
  thingMoved,
  thingRemoved,
  thingsHere,
  thingWhere,
  thisWall,
  VIEW_COPY,
  wallsFrom,
  weightAbout,
} from '../../../src/ui/fp/view-copy.ts'
import { mountRoomView, type HomeViewHost, type MeasureView, type PlanView, type RoomViewHost, type ShowLayer, type ViewMode } from '../../../src/viewer/room-view.ts'
import {
  chipWords,
  namedThingIds,
  onTiles,
  percentileBox,
  roomPageHref,
  roomViewIntent,
  roomViewWanted,
  STILL_OPENING_MS,
  thingQuestion,
  thingRows,
  tilesFromPoints,
  viewThingUnsure,
  wallLength,
  type ViewThing,
} from '../../../src/viewer/room-view-model.ts'
import { asDocument, fake, FakeDocument, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

const settle = () => new Promise<void>((done) => setImmediate(done))
/** Hidden, as a browser reads it: the stand-in keeps the property and the attribute apart. The property wins once set. */
const isHidden = (element: FakeElement): boolean => (element as unknown as { hidden?: boolean }).hidden ?? element.hasAttribute('hidden')

// ── The words ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('A19 to A22\'s words, as the design writes them', () => {
  assert.equal(openingRoom('Living room'), 'Opening Living room in 3D.')
  assert.equal(VIEW_COPY.stillOpening, 'Still opening. Big rooms take longer on this phone.')
  assert.equal(roomDidntOpen('Living room'), 'Living room didn\'t open in 3D.')
  assert.equal(VIEW_COPY.failedHint, 'Try again, or open it on a computer.')
  assert.equal(VIEW_COPY.hint, 'Drag to look around. Pinch to zoom. Two fingers to move.')
  assert.deepEqual([VIEW_COPY.plan, VIEW_COPY.measure, VIEW_COPY.show, VIEW_COPY.recenter], ['Plan', 'Measure', 'Show', 'Recenter'])
  assert.deepEqual([VIEW_COPY.dots, VIEW_COPY.model, VIEW_COPY.photoReal], ['3D dots', '3D model', 'Photo-real'])
  assert.equal(VIEW_COPY.tapTwo, 'Tap two points.')
  assert.equal(VIEW_COPY.tapSecond, 'Tap the second point.')
  assert.equal(VIEW_COPY.tapCorners, 'Tap the corners. Tap the first corner again to close it.')
  assert.equal(VIEW_COPY.onDots, 'Measured on the 3D dots, so it\'s rough.')
  assert.equal(VIEW_COPY.miss, 'No surface there. Tap on the dots.')
  assert.equal(VIEW_COPY.planNotBuilt, 'Not built yet. It needs the 3D model first.')
  assert.equal(wallsFrom('beta-red'), 'Walls from beta-red\'s floor plan. Rough, not a survey.')
  assert.equal(thisWall(3.42), 'This wall: about 3.4 m')
  assert.equal(VIEW_COPY.hidden, 'Hidden from the 3D view and plans.')
  assert.equal(VIEW_COPY.notFound, ROOM_COPY.notFound, 'the Room page and the view say it alike')
  assert.equal(VIEW_COPY.tapWhere, 'Tap where it is.')
  assert.equal(thingsHere(1), '1 thing here')
  assert.equal(thingsHere(12), '12 things here')
})

test('a thing\'s sheet: where it is, how sure, its facts and its details', () => {
  assert.equal(thingWhere('Living room', 'Home'), 'Living room, Home')
  assert.equal(thingWhere('Living room', null), 'Living room')
  assert.equal(howSure(0.54, true), 'Not sure (54%)')
  assert.equal(howSure(0.92, false), 'Sure (92%)')
  assert.equal(isItThis('cabinet'), 'Is it a cabinet?')
  assert.equal(isItThis('umbrella'), 'Is it an umbrella?')
  assert.equal(sizeWide(0.84), 'About 0.8 m wide')
  assert.equal(weightAbout(450), 'About 450 g')
  assert.equal(weightAbout(2340), 'About 2.3 kg')
  assert.equal(weightAbout(12_500), 'About 13 kg')
  assert.equal(conditionWord('like_new'), 'Like new')
  assert.equal(conditionWord(undefined), null)
  assert.equal(namedOn('beta-red'), 'Named on: beta-red.')
  const at = Date.UTC(2026, 11, 14, 16, 20)
  assert.equal(foundIn(at, at, 214), 'Found in: today\'s scan, photo 214.')
  assert.equal(foundIn(null, at, null), 'Found in: this scan.')
  assert.equal(positionFromStart(1.2, 3.4), 'Position: 1.2 m right and 3.4 m ahead of where the walk started.')
  assert.equal(positionFromStart(-0.5, -2), 'Position: 0.5 m left and 2 m behind where the walk started.')
  assert.equal(thingId('7640c885-1f2e'), 'Id: 7640c885')
  assert.equal(thingMoved('Cabinet'), 'Cabinet moved.')
  assert.equal(thingRemoved('Cabinet'), 'Cabinet removed.')
  assert.equal(thingAdded('Toy box'), 'Toy box added.')
})

test('the editor\'s measure and scale words become the design\'s', () => {
  assert.equal(measureWords('≈ 2.50 m'), 'About 2.5 m')
  assert.equal(measureWords('≈ 2.34 m'), 'About 2.3 m')
  assert.equal(measureWords('2.50 units'), '2.5 units')
  assert.equal(measureWords('1.00 unit'), '1 unit')
  assert.equal(measureWords('≈ 2.50 m · unit not confirmed'), 'About 2.5 m, unit not checked')
  assert.equal(measureWords('11.50 m²'), 'About 11.5 m²')
  assert.equal(measureWords('≈ 48.4 cm'), 'About 48 cm')
  assert.equal(measureWords('something else'), 'something else', 'words it doesn\'t know are left alone')
  assert.equal(scaleWords('1 m'), '1 m')
  assert.equal(scaleWords('≈ 50 cm'), 'About 50 cm')
  assert.equal(compassAndScale(0, true, '1 m'), 'Compass, north is up. Scale bar, 1 m.')
  assert.equal(compassAndScale(Math.PI / 2, false, '1 m'), 'Compass, the start is to the right. Scale bar, 1 m.')
})

// ── Which pages get it ──────────────────────────────────────────────────────────────────────────────────────────────

test('the view is for a place\'s scan on a phone\'s layout, not for lining up and not on a computer', () => {
  assert.equal(roomViewWanted('?project=home&scan=s1', true), true)
  assert.equal(roomViewWanted('?project=home&scan=s1&edit=1', true), false, 'Line up keeps the editor')
  assert.equal(roomViewWanted('?project=home&scan=s1', false), false, 'a computer keeps the editor')
  assert.equal(roomViewWanted('?project=home', true), false, 'a place with no scan named keeps the editor')
  assert.equal(roomViewWanted('?world=default', true), false)
})

test('Place it and Add a thing ride on the address; Back names the room', () => {
  assert.deepEqual(roomViewIntent('?project=h&scan=s'), { kind: 'look' })
  assert.deepEqual(roomViewIntent('?project=h&scan=s&add=1'), { kind: 'add' })
  assert.deepEqual(roomViewIntent('?project=h&scan=s&place=curtain&name=curtain&from=s-new.glb'), { kind: 'place', objectId: 'curtain', name: 'curtain', from: 's-new.glb' })
  assert.equal(roomPageHref('home', 'living'), '/?project=home&room=living')
  assert.equal(roomPageHref('home', null), '/?project=home')
})

// ── Framing and the floor tiles ─────────────────────────────────────────────────────────────────────────────────────

/** A 4 x 3 m room of dots from the floor to 2.4 m, every 10 cm, with `strays` dots far outside it. */
function roomDots(strays = 0): Float32Array {
  const out: number[] = []
  for (let x = 0; x <= 4; x += 0.1) for (let z = 0; z <= 3; z += 0.1) for (const y of [0, 1.2, 2.4]) out.push(x, y, z)
  for (let i = 0; i < strays; i++) out.push(60, 30, -80)
  return new Float32Array(out)
}

test('the room is framed on the middle of its dots, so a few strays far off don\'t shrink it', () => {
  const box = percentileBox(roomDots(20))!
  assert.ok(box.max[0] < 5 && box.max[1] < 3 && box.min[2] > -1, `strays left out: ${JSON.stringify(box)}`)
  assert.ok(box.min[0] < 0.2 && box.max[0] > 3.8, 'the room is still all in')
  assert.equal(percentileBox(new Float32Array(0)), null)
})

test('floor tiles are the room\'s footprint from its dots, laid from the box\'s corner', () => {
  const tiles = tilesFromPoints(roomDots())!
  assert.ok(tiles.cols >= 8 && tiles.rows >= 6, `${tiles.cols} x ${tiles.rows}`)
  assert.ok(tiles.tiles.filter((tile) => tile === 'seen').length > tiles.tiles.length * 0.8, 'most of the room is seen')
  assert.deepEqual(onTiles(tiles, tiles.originX + 1, tiles.originZ + 0.5), { x: 1 / 0.5, y: 1 })
  assert.equal(tilesFromPoints(new Float32Array(0)), null)
})

test('the five biggest things are named; an unsure one asks', () => {
  const things = Array.from({ length: 8 }, (_, i) => ({ id: `t${i}`, size: i }))
  assert.deepEqual([...namedThingIds(things)].sort(), ['t3', 't4', 't5', 't6', 't7'])
  assert.equal(chipWords('Toy', true), 'Toy?')
  assert.equal(chipWords('Toy', false), 'Toy')
  assert.equal(wallLength([0, 0, 3, 4]), 5)
})

// ── A thing's rows ──────────────────────────────────────────────────────────────────────────────────────────────────

function viewThing(over: Partial<ViewThing> = {}): ViewThing {
  return { id: 'cabinet-1', name: 'Cabinet', label: 'cabinet', confidence: 0.92, named: false, byHand: false, metres: true, hidden: false, ...over }
}

test('a thing\'s rows: what it is, how sure, its size and the facts a person or the AI gave', () => {
  const now = Date.UTC(2026, 11, 14, 18)
  const rows = thingRows(viewThing({
    description: ' Dark wood, two doors ',
    boxWidth: 0.84,
    facts: { massG: 23_000, brand: 'IKEA', condition: 'good' },
    factSources: { massG: 'vision' },
    capturedAt: now,
  }), now)
  assert.deepEqual(rows.map((row) => row.key), ['what', 'sure', 'size', 'weight', 'brand', 'condition', 'seen'])
  assert.equal(rows[0]!.value, 'Dark wood, two doors')
  assert.equal(rows[1]!.value, 'Sure (92%)')
  assert.equal(rows[2]!.value, 'About 0.8 m wide')
  assert.equal(rows[3]!.note, '(AI guess)')
  assert.equal(thingRows(viewThing({ byHand: true }), now)[0]!.value, 'Added by you')
  const unsure = { confidence: 0.54, description: undefined }
  assert.equal(thingRows(viewThing(unsure), now)[0]!.value, 'The AI isn\'t sure what this is.')
  assert.notEqual(thingRows(viewThing({ ...unsure, confidence: 0.92 }), now)[0]!.key, 'what', 'a sure thing with no description says nothing')
  assert.equal(thingRows(viewThing({ named: true }), now).some((row) => row.key === 'sure'), false, 'a person named it')
  assert.equal(thingRows(viewThing({ metres: false, boxWidth: 3 }), now).some((row) => row.key === 'size'), false, 'no true size')
})

test('an unsure thing asks "Is it a toy?"; one a person named or added never does', () => {
  const toy = viewThing({ name: 'toy', label: 'toy', confidence: 0.54 })
  assert.equal(viewThingUnsure(toy), true)
  assert.equal(thingQuestion(toy), 'Is it a toy?')
  assert.equal(thingQuestion({ ...toy, named: true }), null)
  assert.equal(thingQuestion({ ...toy, byHand: true }), null)
})

test('a photo\'s crop centres the thing and stops at the photo\'s edges', () => {
  const middle = photoCrop({ url: '', u: 320, v: 240, width: 640, height: 480 }, 56, PHOTO_CROP_SHARE)
  assert.equal(Math.round(middle.width), 160)
  assert.equal(Math.round(middle.left), -52)
  const corner = photoCrop({ url: '', u: 0, v: 0, width: 640, height: 480 }, 56, PHOTO_CROP_SHARE)
  assert.deepEqual([corner.left, corner.top], [0, 0])
})

// ── The view ────────────────────────────────────────────────────────────────────────────────────────────────────────

function viewPage(over: { hintSeen?: boolean, plan?: PlanView | null, look?: boolean, notes?: string, home?: HomeViewHost, room?: string } = {}) {
  const fakeDoc = new FakeDocument()
  const doc = asDocument(fakeDoc)
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  const clock = fakeDoc.defaultView!.clock
  const calls: string[] = []
  let measure: MeasureView = { kind: 'distance', points: 0, result: null, missed: false, closed: false }
  const layers = new Map<ShowLayer, boolean>([['things', true], ['names', true], ['floorTiles', true]])
  let hintMarked = 0
  const host: RoomViewHost = {
    roomName: () => over.room ?? 'Living room',
    placeName: () => 'Home',
    serverName: () => 'beta-red',
    canEdit: () => over.look !== true,
    back: () => calls.push('back'),
    share: () => calls.push('share'),
    retry: () => calls.push('retry'),
    recenter: () => calls.push('recenter'),
    turnUp: () => calls.push('turn up'),
    modes: () => ({ model: true, photoReal: false }),
    setMode: (mode: ViewMode) => calls.push(`mode ${mode}`),
    layer: (key) => layers.get(key) ?? false,
    setLayer: (key, on) => { layers.set(key, on); calls.push(`${key} ${on}`) },
    hasLidar: () => false,
    scans: () => [{ id: 's-new', when: 'Today at 21:20' }],
    shownScan: () => null,
    showScan: (id) => calls.push(`scan ${id}`),
    measure: {
      start: (kind) => calls.push(`measure ${kind}`),
      stop: () => calls.push('measure stop'),
      undo: () => calls.push('measure undo'),
      clear: () => calls.push('measure clear'),
      view: () => measure,
    },
    plan: () => (over.plan === undefined ? null : over.plan),
    makeFloorPlan: () => Promise.resolve(true),
    thing: {
      photo: () => Promise.resolve(null),
      details: () => ({ named: 'Named on: beta-red.', found: 'Found in: today\'s scan, photo 214.', position: null, id: 'Id: 7640c885' }),
      yes: () => Promise.resolve(true),
      rename: () => Promise.resolve(true),
      hide: (thing) => calls.push(`hide ${thing.id}`),
      show: (thing) => calls.push(`show ${thing.id}`),
      remove: (thing) => calls.push(`remove ${thing.id}`),
      undo: () => calls.push('undo'),
      focus: (thing) => calls.push(`focus ${thing.id}`),
      move: (thing) => calls.push(`move ${thing.id}`),
      moveDone: () => Promise.resolve(true),
      moveCancel: () => calls.push('move cancel'),
      notes: () => over.notes ?? '',
      saveNotes: () => Promise.resolve(true),
    },
    place: {
      begin: () => calls.push('place begin'),
      cancel: () => calls.push('place cancel'),
    },
    ...(over.home ? { home: over.home } : {}),
  }
  const view = mountRoomView(doc, host, {
    hintSeen: () => over.hintSeen === true,
    markHintSeen: () => { hintMarked += 1 },
    now: () => Date.UTC(2026, 11, 14, 18),
    stack,
    toastClock: { setTimeout: (run, ms) => clock.setTimeout(run, ms), clearTimeout: (id) => clock.clearTimeout(id), now: () => clock.now },
  })
  fakeDoc.body.append(fake(view.element))
  const el = fake(view.element)
  return {
    fakeDoc, doc, history, stack, clock, calls, view, el,
    setMeasure: (next: Partial<MeasureView>) => { measure = { ...measure, ...next } },
    hintMarked: () => hintMarked,
    // The newest of an id: a sheet that is leaving keeps its id until it has gone.
    byId: (id: string): FakeElement => {
      const found = fakeDoc.body.descendants().reverse().find((node) => node.getAttribute('id') === id)
      assert.ok(found, `#${id}`)
      return found
    },
  }
}

test('opening: the room\'s name, then "Still opening" after 10 s; the tools are unlit until it is drawn', () => {
  const p = viewPage()
  p.view.loading(true)
  assert.equal(p.byId('room-view-back-label').textContent, 'Living room')
  assert.match(p.byId('room-view-opening').textContent, /Opening Living room in 3D\./)
  const still = p.el.querySelector('.room-view-still')!
  assert.equal(isHidden(still), true)
  p.clock.tick(STILL_OPENING_MS)
  assert.equal(isHidden(still), false)
  p.byId('room-view-tool-recenter').click()
  assert.deepEqual(p.calls, [], 'a tool does nothing until the room is drawn')
  p.view.ready()
  assert.equal(isHidden(p.byId('room-view-opening')), true)
  p.byId('room-view-tool-recenter').click()
  assert.deepEqual(p.calls, ['recenter'])
})

test('didn\'t open: the room\'s name, Try again and today\'s reason under Details', () => {
  const p = viewPage()
  p.view.loading(true)
  p.view.failed('Nothing could be drawn.')
  const failed = p.byId('room-view-failed')
  assert.equal(isHidden(failed), false)
  assert.match(failed.textContent, /Living room didn't open in 3D\./)
  assert.match(failed.textContent, /Try again, or open it on a computer\./)
  const detail = p.byId('room-view-fail-detail')
  assert.equal(isHidden(detail), true)
  failed.querySelector('.room-view-fail-details')!.click()
  assert.equal(isHidden(detail), false)
  assert.equal(detail.textContent, 'Nothing could be drawn.')
  failed.querySelector('.fp-btn.is-primary')!.click()
  assert.deepEqual(p.calls, ['retry'])
})

test('didn\'t open because the server asks for a sign-in: that is said, and Sign in is the one thing to press', () => {
  const p = viewPage()
  const shown = () => p.byId('room-view-failed').querySelectorAll('.fp-btn').filter((button) => !isHidden(button))
  p.view.failed('beta-red asks you to sign in again.', () => p.calls.push('sign in'))
  assert.equal(p.byId('room-view-failed').querySelector('.room-view-failed-hint')?.textContent, 'beta-red asks you to sign in again.')
  assert.deepEqual(shown().map((button) => button.textContent), ['Sign in'])
  shown()[0]!.click()
  assert.deepEqual(p.calls, ['sign in'])
  p.view.failed('The Scan server did not answer.')
  assert.equal(p.byId('room-view-failed').querySelector('.room-view-failed-hint')?.textContent, VIEW_COPY.failedHint)
  assert.deepEqual(shown().map((button) => button.textContent), ['Try again', 'Details'])
})

test('a room with no name yet, as when its place is not on the server: "This room" and a back button that says Back', () => {
  assert.equal(openingRoom(''), 'Opening this room in 3D.')
  assert.equal(roomDidntOpen(''), 'This room didn\'t open in 3D.')
  const p = viewPage({ room: '' })
  p.view.loading(true)
  assert.equal(p.byId('room-view-back-label').textContent, 'Back')
  assert.match(p.byId('room-view-opening').textContent, /Opening this room in 3D\./)
  p.view.failed('This Place is not on this server.')
  assert.match(p.byId('room-view-failed').textContent, /This room didn't open in 3D\./)
  p.view.named()
  assert.equal(p.byId('room-view-back-label').textContent, 'Back', 'still Back when the name is read again and is still empty')
  assert.match(p.byId('room-view-failed').textContent, /This room didn't open in 3D\./)
})

test('the first-time hint shows once the room is drawn; it goes for good at the first drag', () => {
  const p = viewPage()
  p.view.ready()
  const hint = p.byId('room-view-hint')
  assert.equal(isHidden(hint), false)
  assert.equal(hint.textContent, VIEW_COPY.hint)
  p.view.touched()
  assert.equal(isHidden(hint), true)
  assert.equal(p.hintMarked(), 1)
  const again = viewPage({ hintSeen: true })
  again.view.ready()
  assert.equal(isHidden(again.byId('room-view-hint')), true)
  assert.equal(ROOM_VIEW_HINT_KEY, 'companion-scan-3d-hint')
})

test('moving a thing: Back and a tool both cancel it and leave nothing behind, Done keeps it', async () => {
  const p = viewPage()
  p.view.ready()
  const start = (): void => {
    p.view.openThing(viewThing())
    p.byId('room-view-thing-move').click()
    p.history.flush()
    assert.equal(p.view.isMoving, true)
    assert.match(p.byId('room-view-plate').textContent, /Drag it along the floor\./)
  }
  start()
  p.history.back()
  p.history.flush()
  assert.deepEqual(p.calls, ['move cabinet-1', 'move cancel'], 'Back cancels the move and stays in the view')
  assert.equal(p.view.isMoving, false)
  assert.equal(isHidden(p.byId('room-view-plate')), true)

  start()
  p.byId('room-view-tool-plan').click()
  p.history.flush()
  assert.equal(p.calls.at(-1), 'move cancel')
  assert.equal(isHidden(p.byId('room-view-plate')), true, 'Plan has the screen to itself')
  assert.equal(isHidden(p.byId('room-view-plan')), false)
  p.byId('room-view-tool-plan').click()

  const cancelled = p.calls.filter((call) => call === 'move cancel').length
  start()
  p.byId('room-view-move-done').click()
  await new Promise((done) => setImmediate(done))
  p.history.flush()
  assert.equal(p.calls.filter((call) => call === 'move cancel').length, cancelled, 'Done is no Cancel')
  assert.equal(p.view.isMoving, false)
  assert.equal(p.stack.depth, 1, 'only the view is left')
  assert.match(p.fakeDoc.body.querySelector('.fp-toast')!.textContent, /moved\./)
})

test('Back with nothing open goes to the Room page', () => {
  const p = viewPage()
  p.byId('room-view-back').click()
  assert.deepEqual(p.calls, ['back'])
  p.history.back()
  p.history.flush()
  assert.deepEqual(p.calls, ['back', 'back'], 'Android Back too')
})

test('Measure: the switch, each step\'s line, the result in the design\'s words and a miss', () => {
  const p = viewPage()
  p.view.ready()
  p.byId('room-view-tool-measure').click()
  assert.equal(p.byId('room-view-tool-measure').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(p.calls, ['measure distance'])
  assert.equal(p.byId('room-view-measure-title').textContent, 'Tap two points.')
  assert.equal(p.byId('room-view-measure-undo').disabled, true)
  p.setMeasure({ points: 1 })
  p.view.measured()
  assert.equal(p.byId('room-view-measure-title').textContent, 'Tap the second point.')
  p.setMeasure({ points: 2, result: 'About 2.3 m' })
  p.view.measured()
  assert.equal(p.byId('room-view-measure-title').textContent, 'About 2.3 m')
  assert.match(p.byId('room-view-plate').textContent, /Measured on the 3D dots, so it's rough\./)
  p.setMeasure({ missed: true })
  p.view.measured()
  assert.equal(p.byId('room-view-measure-title').textContent, 'No surface there. Tap on the dots.')
  p.byId('room-view-tool-measure').click()
  assert.equal(p.calls.at(-1), 'measure stop')
  assert.equal(isHidden(p.byId('room-view-plate')), true)
})

test('Plan before any is built says so', () => {
  const p = viewPage()
  p.view.ready()
  p.byId('room-view-tool-plan').click()
  assert.match(p.byId('room-view-plan').textContent, /Not built yet\. It needs the 3D model first\./)
})

test('Show: the drawing\'s modes with one not built; its switches drive the editor\'s layers', () => {
  const p = viewPage()
  p.view.ready()
  p.byId('room-view-tool-show').click()
  const show = p.byId('room-view-show')
  assert.match(show.textContent, /Not built yet/)
  for (const key of ['things', 'names', 'floorTiles', 'path', 'photos', 'surfaces']) p.byId(`room-view-layer-${key}`)
  assert.equal(show.querySelector('#room-view-layer-lidar'), null, 'LiDAR only for a scan that has it')
  p.byId('room-view-layer-path').click()
  assert.equal(p.calls.at(-1), 'path true')
  assert.equal(p.byId('room-view-scans-value').textContent, 'All scans')
})

test('a thing\'s sheet: an unsure one asks, a hidden one says so and Remove has Undo', () => {
  const p = viewPage()
  p.view.ready()
  p.view.openThing(viewThing({ name: 'toy', label: 'toy', confidence: 0.54 }))
  const sheet = p.byId('room-view-thing')
  assert.match(sheet.textContent, /Living room, Home/)
  assert.match(sheet.textContent, /Not sure \(54%\)/)
  assert.match(sheet.textContent, /Is it a toy\?/)
  assert.equal(sheet.querySelector('#room-view-thing-hide')?.textContent, 'Hide')
  p.byId('room-view-thing-remove').click()
  assert.equal(p.calls.at(-1), 'remove cabinet-1')
  const toast = p.fakeDoc.body.querySelector('.fp-toast')!
  assert.match(toast.textContent, /toy removed\./, 'the host names it')
  toast.querySelector('.fp-btn')!.click()
  assert.equal(p.calls.at(-1), 'undo')

  p.view.openThing(viewThing({ hidden: true }))
  const hidden = p.byId('room-view-thing')
  assert.match(hidden.textContent, /Hidden from the 3D view and plans\./)
  assert.match(hidden.textContent, /Show it/)
  assert.equal(hidden.querySelector('#room-view-thing-hide'), null)
})

test('a link that can only look: a thing\'s sheet says what is known and has nothing that changes it', () => {
  const p = viewPage({ look: true, notes: 'By the window.' })
  p.view.ready()
  for (const thing of [viewThing({ name: 'toy', label: 'toy', confidence: 0.54 }), viewThing({ hidden: true })]) {
    p.view.openThing(thing)
    const sheet = p.byId('room-view-thing')
    for (const id of ['thing-rename', 'thing-move', 'thing-hide', 'thing-remove', 'thing-notes']) assert.equal(sheet.querySelector(`#room-view-${id}`), null, id)
    assert.doesNotMatch(sheet.textContent, /Is it a|Show it|Add a note/)
    assert.match(sheet.textContent, /By the window\./)
    assert.ok(sheet.querySelector('#room-view-thing-focus'), 'it can still be looked at')
  }
})

test('Home in 3D: Line up is an editor\'s and follows the role, which the share route can change after the view is drawn', () => {
  const kitchen = { id: 'kitchen', name: 'Kitchen', things: null }
  const home: HomeViewHost = {
    rooms: () => [], things: () => null, notLinedUp: () => kitchen, apart: () => false, openRoom: () => undefined, lineUp: () => undefined,
    roomShown: () => true, showRoom: () => undefined, plan: () => null,
  }
  const p = viewPage({ look: true, home })
  p.view.ready()
  assert.equal(isHidden(p.byId('room-view-not-shown')), false, 'the room that isn\'t lined up is said to anybody')
  const lineUp = p.byId('room-view-line-up')
  // The body's `data-may` leaves it out (public/styles/app.css), not a `hidden` worked out once at ready().
  assert.equal(lineUp.hasAttribute('data-edit'), true)
  assert.equal(lineUp.hasAttribute('hidden'), false)
  assert.match(read('public/styles/app.css'), /\.page-viewer\[data-may\] \[data-edit\] \{ display: none !important; \}/)
})

test('placing: the plate says "Tap where it is." with the thing\'s name; Cancel stops it; a placed one has Undo', async () => {
  const p = viewPage()
  p.view.ready()
  p.view.placing({ name: 'Curtain', photo: Promise.resolve(null) })
  assert.equal(p.view.isPlacing, true)
  assert.equal(p.byId('room-view-place-title').textContent, 'Tap where it is.')
  assert.match(p.byId('room-view-plate').textContent, /Curtain/)
  assert.deepEqual(p.calls, ['place begin'])
  await settle()
  assert.ok(p.byId('room-view-plate').querySelector('.room-view-thing-photo.is-none'), 'no photo: the box icon')
  p.byId('room-view-place-cancel').click()
  assert.equal(p.view.isPlacing, false)
  assert.equal(p.calls.at(-1), 'place cancel')

  p.view.placing({ name: null, photo: null })
  p.view.placed('toy box')
  assert.equal(isHidden(p.byId('room-view-plate')), true)
  assert.match(p.fakeDoc.body.querySelector('.fp-toast')!.textContent, /Toy box added\./)
})

test('every id the view sets starts with room-view-', () => {
  const ids = [...read('src/viewer/room-view.ts').matchAll(/\bid: [`']([^`']+)[`']|\.id = [`']([^`']+)[`']/g)].map((m) => m[1] ?? m[2])
  assert.ok(ids.length > 20)
  for (const id of ids) assert.match(id, /^room-view(-|$)/)
})

// ── The pages around it ─────────────────────────────────────────────────────────────────────────────────────────────

test('the Room page offers Place it on a thing whose spot wasn\'t found; Add a thing ends Things', () => {
  assert.equal(ROOM_COPY.placeIt, 'Place it')
  assert.equal(ROOM_COPY.addThing, 'Add a thing')
  const page = read('src/ui/fp/room-page.ts')
  assert.match(page, /handlers\.placeIt\(thing\)/)
  assert.match(page, /handlers\.addThing\(\)/)
  const home = read('src/ui/fp/home-screen.ts')
  assert.match(home, /\{ place: thing\.objectId, name: thing\.label, from: thing\.filename \}/)
  assert.match(home, /\{ add: '1' \}/)
})

test('Back from the view lands on the Room page: Home reads ?room= once and opens it when its place is read', () => {
  const main = read('src/main.ts')
  assert.match(main, /roomFirst: takeRoomFirst\(\)/)
  assert.match(main, /url\.searchParams\.delete\('room'\)/)
  const home = read('src/ui/fp/home-screen.ts')
  assert.match(home, /openRoomFirst\(\)/)
  assert.match(read('src/viewer/viewer.ts'), /roomPageHref\(activeProjectId \?\? '', roomArea\?\.areaId \?\? NO_ROOM_ID\)/)
})

test('the view hides the editor\'s chrome only on its own page', () => {
  const css = read('public/styles/app.css')
  assert.match(css, /body\.room-view-body :is\(#top-toolbar, #sidebar/)
  assert.match(read('src/viewer/viewer.ts'), /document\.body\.classList\.add\('page-scan', 'room-view-body'\)/)
})
