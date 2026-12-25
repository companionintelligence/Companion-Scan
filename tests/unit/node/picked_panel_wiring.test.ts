/**
 * What viewer.ts does for the right panel (wave 30 ticket 0005): Escape and Cancel in a move, Line up's buttons, Yes on
 * a thing the AI wasn't sure of, Place settings saved while words are typed in it, a note written on a scan, a thing
 * removed from its row, Spatial authoring's panel, a thing's row on a photo's page and where a toast sits.
 * picked_panel.test.ts covers the panel itself.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. These take its functions and members from the source
 * and run them with what they call standing in.
 *
 * Run: node --no-warnings --test tests/unit/node/picked_panel_wiring.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { showToast, type ToastOptions } from '../../../src/ui/fp/toast.ts'
import { LINE_UP_COPY } from '../../../src/ui/fp/view-copy.ts'
import { LINE_UP_NUDGE_M } from '../../../src/viewer/line-up-model.ts'
import { PICKED_COPY, photoTitle, photoWhere, thingPanelTitle, type PanelPart, type PickedView } from '../../../src/viewer/picked-panel-model.ts'
import { asDocument, FakeDocument, type FakeElement } from '../../support/fake-dom.ts'
import { heldNoteId, NOT_SENT_YET, NotesNotSent } from '../../../src/viewer/notes-not-sent.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts, async or not, types stripped, from its `function` line to the closing brace at column 0. */
function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** The members of an object literal in viewer.ts from `first` up to `next`, after `within`, as an object expression. */
function viewerMembers(within: string, first: string, next: string): string {
  const after = VIEWER.indexOf(within)
  assert.notEqual(after, -1, `viewer.ts has ${within}`)
  const from = VIEWER.indexOf(first, after)
  const to = VIEWER.indexOf(next, from)
  assert.ok(from !== -1 && to !== -1, `viewer.ts has ${first.trim()} before ${next.trim()}`)
  return stripTypeScriptTypes(`({\n${VIEWER.slice(from, to)}\n})`)
}

test('Escape that ends a move is Cancel on a computer. On a phone it leaves the thing where it is', () => {
  const members = viewerMembers('function initMoveMode(', '    changed: (chosen) =>', '\n    said:')
  const ended = (phone: boolean, doing: unknown): string[] => {
    const calls: string[] = []
    const { changed } = new Function('doing', 'sheetLayout', 'endMove', 'cancelMove', `return ${members}`)(
      doing, () => phone, (how: string) => calls.push(`end ${how}`), () => calls.push('cancel'),
    ) as { changed(chosen: boolean): void }
    changed(true)
    changed(false)
    return calls
  }
  // Cancel takes a room being lined up back to its room and its scan's page (cancelMove).
  assert.deepEqual(ended(false, { kind: 'lineup' }), ['cancel'])
  assert.deepEqual(ended(false, { kind: 'move' }), ['cancel'])
  assert.deepEqual(ended(true, { kind: 'move' }), ['end leave'], 'the banner has its own buttons on a phone')
  assert.deepEqual(ended(false, null), [], 'Move mode left with no move under way')
})

test('a move started from a photo opens the photo again on Cancel, as Escape does on a computer', () => {
  const calls: string[] = []
  const sofa = { scale: { x: 1 } }
  const photoInventory = {
    openPhoto: { scanId: 'scan-a', frameId: 'kf-00003' } as { scanId: string; frameId: string } | null,
    close() { this.openPhoto = null },
    show(scanId: string, frameId: string) {
      this.openPhoto = { scanId, frameId }
      calls.push(`photo ${frameId} of ${scanId}`)
    },
  }
  const { startMove, cancelMove } = new Function(
    'pickedThing', 'scanForObject', 'floorHandles', 'photoInventory', 'viewThingOf', 'loadedTransforms', 'setMeasuring', 'setAddToolActive',
    'faceThing', 'moveMode', 'closeSheets', 'updateTransformReadout', 'drawPicked', 'goToRoom', 'openScan', 'calls',
    `let doing = null, picked = 'thing', homePicked = null, planOn = false
    const canEdit = () => true
    function endMove(how) {
      if (!doing) return
      calls.push('end ' + how)
      doing = null
    }
    ${viewerFunction('startMove')}
    ${viewerFunction('cancelMove')}
    return { startMove, cancelMove }`,
  )(
    () => ({ node: sofa, row: null }), () => ({ manifest: { scanId: 'scan-a' } }), { show: () => {} }, photoInventory, () => ({ name: 'Sofa' }), new Map(),
    () => {}, () => {}, () => calls.push('faced'), { enter: () => {} }, () => {}, () => {}, () => {}, () => {}, () => {}, calls,
  ) as { startMove(): void; cancelMove(): void }

  startMove()
  assert.equal(photoInventory.openPhoto, null, 'the photo makes way for the move')
  cancelMove()
  assert.deepEqual(calls, ['faced', 'end back', 'photo kf-00003 of scan-a'])
  photoInventory.openPhoto = null
  calls.length = 0
  startMove()
  cancelMove()
  assert.deepEqual(calls, ['end back'], 'one started in the view stays there')
})

test('Yes on a thing the AI wasn\'t sure of opens the next one of its scan and says when that was the last', async () => {
  const calls: string[] = []
  const unsure = (key: string) => ({ key, findings: [{ code: 'object-unsure', severity: 'warning' }] })
  // The toy was just answered; the box's place was guessed, which Yes doesn't answer; the vase is next.
  const doubts = [unsure('scan-a:toy-1'), { key: 'scan-a:box-2', findings: [{ code: 'object-position-guessed', severity: 'warning' }] }, unsure('scan-a:vase-3')]
  const items = [{ source: 'detection', id: 'toy-1', scanId: 'scan-a' }, { source: 'detection', id: 'box-2', scanId: 'scan-a' }, { source: 'detection', id: 'vase-3', scanId: 'scan-a' }]
  const openNextUnsure = new Function(
    'objectDoubts', 'inventoryItems', 'world', 'focusItem', 'pickPage', 'say', 'PICKED_COPY',
    `${viewerFunction('itemTargetId')}${viewerFunction('openNextUnsure')}return openNextUnsure`,
  )(
    () => doubts, () => items, { thingObservations: [] }, (item: { id: string }) => calls.push(`focus ${item.id}`),
    (page: string) => calls.push(`page ${page}`), (said: { message: string }) => calls.push(said.message), PICKED_COPY,
  ) as (scanId: string, answered: string) => void

  // What the thing's page does with Yes: the name is saved, then the next opens, or why it didn't save is said.
  const yes = (problem: string | null) => (new Function(
    'saveThingName', 'node', 'row', 'thing', 'scan', 'sayIfNot', 'openNextUnsure',
    `return ${viewerMembers('function thingPage(', '      yes: () =>', '\n      rename,')}`,
  )(
    async () => problem, null, null, { id: 'toy-1', name: 'Toy', label: 'toy' }, { scanId: 'scan-a' },
    (said: string | null) => calls.push(`said ${said}`), openNextUnsure,
  ) as { yes(): void }).yes()

  yes(null)
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(calls.splice(0), ['focus vase-3', 'page thing'])
  doubts.splice(2, 1)
  yes(null)
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(calls.splice(0), [PICKED_COPY.lastAsked])
  yes('Not saved.')
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(calls.splice(0), ['said Not saved.'], 'one that did not save stays open')
})

test('a place setting saved elsewhere leaves the words being typed under Part of a bigger place', async () => {
  const doc = new FakeDocument()
  const field = (tag: string, id: string): FakeElement => {
    const element = doc.createElement(tag)
    element.id = id
    doc.body.append(element)
    return element
  }
  field('section', 'project-hierarchy-editor')
  field('p', 'project-hierarchy-status')
  const [type, name, building, floor] = [field('select', 'project-place-type'), field('input', 'project-place-name'), field('input', 'project-building-name'), field('input', 'project-floor-name')]
  const place = { projectId: 'p1', name: 'Flat 2', placeType: 'room', floorName: 'First floor', updatedAt: 1 }
  const floorsShown: Array<[string, boolean]> = []
  const { savePlace, render } = new Function(
    'document', 'withAccessToken', 'fetch', 'putPlaceChange', 'readCreatedPlace', 'ROOM_COPY', 'nameThePage', 'renderPlaceMenu', 'drawHomeLabels',
    'refreshPanel', 'hierarchyContextFromAncestors', 'setHierarchySuggestions', 'hierarchyNameCandidates', 'syncProjectHierarchyFields',
    'updateProjectHierarchyPreview', 'place', 'showFloor',
    `let currentProject = place, knownProjects = [place], world = null
    const DESK_ON = true, homePicked = null, deskFloor = 'first'
    let panelNow = { floors: [], rooms: [] }, deskLevels = new Map()
    const panelState = () => panelNow ?? { floors: [{ id: 'first' }], rooms: [] }
    ${viewerFunction('initialFloor')}
    const setText = () => {}, refusedForGood = () => false, REFUSED_COPY = 'Refused.'
    ${viewerFunction('renderProjectHierarchyEditor')}
    ${VIEWER.includes('\nfunction redrawHierarchyKeepingTyped(') ? viewerFunction('redrawHierarchyKeepingTyped') : ''}
    ${viewerFunction('showSavedPlace')}
    ${viewerFunction('sendPlace')}
    // savePlace sends through sendPlace, inside savingSetting.
    return { savePlace: sendPlace, render: renderProjectHierarchyEditor }`,
  )(
    asDocument(doc), (path: string) => path,
    // The server answers with the place as it now is.
    async (_path: string, init: { body: string }) => ({ place: { ...JSON.parse(init.body), updatedAt: 2 } }),
    (send: (update: unknown) => unknown, kept: unknown, change: (base: unknown) => unknown) => send(change(kept)),
    (answer: { place: unknown }) => ({ ok: true, place: answer.place }), { notSaved: 'Not saved.' },
    () => {}, () => {}, () => {}, () => {}, () => '', () => {}, () => [], () => {}, () => {}, place,
    (id: string, refresh: boolean) => floorsShown.push([id, refresh]),
  ) as { savePlace(change: (base: typeof place) => typeof place, again: boolean): Promise<string | null>; render(): void }

  render()
  assert.deepEqual([type.value, name.value, building.value, floor.value], ['room', 'Flat 2', '', 'First floor'])
  // Somebody types the building's name, then renames the place under Name before saving the building.
  building.value = 'Tower B'
  assert.equal(await savePlace((base) => ({ ...base, name: 'Flat 2B' }), true), null)
  assert.deepEqual([type.value, name.value, building.value, floor.value], ['room', 'Flat 2B', 'Tower B', 'First floor'])
  assert.deepEqual(floorsShown, [['first', true]], 'the saved place refreshes the active floor from the new panel data')
})

test('a note written with a scan\'s page open is that scan\'s, so it shows with No room when the scan is in none', async () => {
  const doc = new FakeDocument()
  for (const [tag, id] of [['textarea', 'review-comment-input'], ['p', 'review-comment-status'], ['button', 'review-comment-submit']] as const) {
    const element = doc.createElement(tag)
    element.id = id
    doc.body.append(element)
  }
  const sent: unknown[] = []
  const world = { shareSlug: 'home', comments: [] as unknown[], scans: [{ scanId: 'scan-a' }, { scanId: 'scan-b', areaId: 'kitchen' }] }
  const note = new Function(
    'document', 'world', 'fetch', 'withAccessToken', 'NO_ROOM_ID', 'ROOM_COPY', 'refreshPanel', 'errorMessage', 'homeRooms', 'scanWhen',
    'notesNotSent', 'heldNoteId', 'NOT_SENT_YET',
    `let homePicked = null, page = null, selectedScanId = null
    const pickedPage = () => page
    ${viewerFunction('homeRoomOf')}
    ${viewerFunction('inRoomHere')}
    ${viewerFunction('addReviewComment')}
    ${viewerFunction('panelNotes')}
    return {
      async write(words, room, scanPage) {
        homePicked = room
        page = scanPage ? 'scan' : null
        selectedScanId = scanPage ?? 'scan-a'
        document.getElementById('review-comment-input').value = words
        await addReviewComment()
      },
      notes(room) {
        homePicked = room
        return panelNotes().map((one) => one.body)
      },
    }`,
  )(
    asDocument(doc), world,
    async (_path: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return { ok: true, headers: new Headers(), json: async () => ({ commentId: `c${sent.length}`, createdAt: `2026-12-18T10:0${sent.length}:00Z`, ...JSON.parse(init.body) }) }
    },
    (path: string) => path, '__no_room__', { noNote: 'Write a note first.' }, () => {}, String, () => [{ id: 'kitchen' }], () => 'Today',
    new NotesNotSent(), heldNoteId, NOT_SENT_YET,
  ) as { write(words: string, room: string | null, scanPage: string | null): Promise<void>; notes(room: string | null): string[] }

  // Scan A is in no room and B in the kitchen. With No room open, only a note written on A's page is about anything there.
  await note.write('Mind the step.', '__no_room__', 'scan-a')
  await note.write('Whole place.', '__no_room__', null)
  await note.write('By the sink.', 'kitchen', 'scan-b')
  assert.deepEqual(sent, [{ body: 'Mind the step.', scanId: 'scan-a' }, { body: 'Whole place.' }, { body: 'By the sink.', scanId: 'scan-b', areaId: 'kitchen' }])
  assert.deepEqual(note.notes('__no_room__'), ['Mind the step.'])
  assert.deepEqual(note.notes('kitchen'), ['By the sink.'])
  assert.deepEqual(note.notes(null), ['By the sink.', 'Whole place.', 'Mind the step.'])
})

test('Line up\'s Turn and Nudge have the phone\'s words and steps', () => {
  const doc = new FakeDocument()
  const add = (tag: string, parent: FakeElement, words = ''): FakeElement => {
    const element = doc.createElement(tag)
    element.textContent = words
    parent.append(element)
    return element
  }
  const page = add('section', doc.body)
  page.id = 'picked-lineup'
  const headings = [add('span', add('h3', page)), add('span', add('h3', page), 'Nudge 10 cm')]
  for (const heading of headings) heading.parentElement!.className = 'ed-group'
  const ways = ['turn-left', 'turn-right', 'left', 'right', 'up', 'down']
  const buttons = ways.map((way) => {
    const button = add('button', page)
    button.dataset['lineUp'] = way
    return button
  })
  const calls: string[] = []
  new Function('document', 'LINE_UP_COPY', 'turnStep', 'turnRoomBy', 'nudge', `${viewerFunction('initLineUpButtons')}initLineUpButtons()`)(
    asDocument(doc), LINE_UP_COPY, (way: string) => `the phone's turn ${way}`, (by: string) => calls.push(`turn by ${by}`), (way: string) => calls.push(`nudge ${way}`),
  )
  assert.deepEqual(headings.map((heading) => heading.textContent), [LINE_UP_COPY.turn, 'Nudge 10 cm'])
  assert.deepEqual(buttons.map((button) => button.textContent), [LINE_UP_COPY.turnLeft, LINE_UP_COPY.turnRight, LINE_UP_COPY.left, LINE_UP_COPY.right, LINE_UP_COPY.up, LINE_UP_COPY.down])
  for (const button of buttons) button.click()
  assert.deepEqual(calls, ['turn by the phone\'s turn left', 'turn by the phone\'s turn right', 'nudge left', 'nudge right', 'nudge up', 'nudge down'])

  // The 15° turns go to the line-up tools, about the pivot Place by numbers names. Then the match note is read again.
  const turned: unknown[] = []
  const turnRoomBy = new Function('doing', 'stitch', 'readMatch', `${viewerFunction('turnRoomBy')}return turnRoomBy`)(
    { kind: 'lineup' }, { turnAttached: (by: number) => { turned.push(by); return true } }, () => turned.push('read'),
  ) as (yawDeg: number) => void
  turnRoomBy(15)
  assert.deepEqual(turned, [15, 'read'])
  assert.doesNotMatch(viewerFunction('turnRoomBy'), /scansBox/, 'not about the middle of the scan\'s box, which a turn moves')

  // A Nudge, or an arrow key, goes the phone's Nudge step.
  const steps: unknown[] = []
  const nudge = new Function(
    'selectedTransformTarget', 'scanForObject', 'doing', 'screenWay', 'camera', 'THREE', 'stepInScan', 'transformControls', 'LINE_UP_NUDGE_M',
    `${viewerFunction('nudge')}return nudge`,
  )(
    {}, () => ({ root: { getWorldQuaternion: () => null } }), { kind: 'move' }, () => ({ right: 1, ahead: -1 }), { quaternion: null },
    { Quaternion: class {} }, (_root: unknown, _node: unknown, step: unknown) => steps.push(step), null, LINE_UP_NUDGE_M,
  ) as (way: string) => void
  nudge('right')
  assert.deepEqual(steps, [{ right: LINE_UP_NUDGE_M, ahead: -LINE_UP_NUDGE_M }])
})

test('a toast sits over the view\'s tools, or at the foot of the screen when they are hidden', () => {
  const doc = new FakeDocument()
  const dock = doc.createElement('div')
  dock.id = 'view-dock'
  doc.body.append(dock)
  // The window is 960 px high (FakeWindow). A clock that never runs keeps the toast up.
  const still = { setTimeout: () => 0, clearTimeout: () => {}, now: () => 0 }
  const say = new Function('document', 'showToast', 'panels', `${viewerFunction('say')}return say`)(
    asDocument(doc), (on: Document, options: ToastOptions) => showToast(on, options, still), { cover: () => ({ left: 0, right: 0 }) },
  ) as (options: ToastOptions) => void
  const over = (): string => doc.querySelector('.fp-toast')!.style.getPropertyValue('--fp-toast-over')

  dock.rect = { top: 880, left: 12, width: 900, height: 68 }
  say({ message: 'Sofa moved' })
  assert.equal(over(), '80px', 'over the tools, as the editor has them')
  // The phone's view hides the tools, and so does an open photo.
  dock.rect = null
  say({ message: 'Can\'t reach Beta' })
  assert.equal(over(), '', 'the foot of the screen, not above its top')
})

test('a Thing removed from its row hides its object in the row\'s scan, as a removal in the view does', async () => {
  const patches: unknown[] = []
  const world = {
    thingObservations: [
      { thingId: 'thing-7', scanId: 'scan-a', targetId: 'scan-a:chair-1' },
      { thingId: 'thing-7', scanId: 'scan-b', targetId: 'scan-b:chair-4' },
    ],
  }
  const removeThing = new Function(
    'worldGen', 'objectUndo', 'photoInventory', 'world', 'stableObjectId', 'scanForObject', 'hideObject', 'queueEditPatch',
    'visibilitySaveKey', 'refreshPanel', 'say', 'thingRemoved', 'VIEW_COPY', 'undoObjectEdit', 'staleUndo',
    `let picked = 'thing', openedRow = null
    ${viewerFunction('itemTargetId')}
    ${viewerFunction('removeThing')}
    return removeThing`,
  )(
    1, { newest: () => null, forToast: () => null }, { openPhoto: null, refresh: () => {} }, world, () => 'none', () => null,
    async () => true, async (_key: string, patch: unknown) => { patches.push(patch); return true },
    (patch: { scanId: string; targetId: string }) => `visible:${patch.scanId}:${patch.targetId}`, () => {}, () => {}, (name: string) => `${name} removed`,
    { undo: 'Undo' }, () => {}, () => {},
  ) as (thing: { node: null; row: { item: Record<string, string> } }, name: string) => Promise<void>

  await removeThing({ node: null, row: { item: { source: 'thing', id: 'thing-7', scanId: 'scan-b' } } }, 'Chair')
  await removeThing({ node: null, row: { item: { source: 'detection', id: 'scan-a:lamp-2', scanId: 'scan-a' } } }, 'Lamp')
  assert.deepEqual(patches, [
    { scope: 'object', targetId: 'scan-b:chair-4', scanId: 'scan-b', visible: false },
    { scope: 'object', targetId: 'scan-a:lamp-2', scanId: 'scan-a', visible: false },
  ])
})

test('Spatial authoring opens the right panel, where it is, under a thing\'s Advanced', () => {
  const calls: string[] = []
  const panels = { left: 'rail', setLeft: (to: string) => calls.push(`left ${to}`), setRight: (open: boolean) => calls.push(`right ${open}`) }
  const { reveal } = new Function('panels', `return ${viewerMembers('const sceneAuthoring = mountSceneAuthoring(', '  reveal() {', '\n  focus(')}`)(panels) as { reveal(): void }
  reveal()
  assert.deepEqual(calls, ['right true'])
})

test('a thing\'s row on a photo\'s page picks it and lights its name up on the photo', () => {
  const calls: string[] = []
  const sofa = { name: 'sofa' }
  const photoPage = new Function(
    'photoInventory', 'world', 'document', 'viewThingOf', 'thingPanelTitle', 'thingLine', 'thingPicture', 'selectEditableObject',
    'PICKED_COPY', 'photoTitle', 'photoWhere',
    `${viewerFunction('photoPage')}return photoPage`,
  )(
    {
      page: () => ({ scanId: 'scan-a', number: 1, count: 3, room: 'Living room', things: [{ node: sofa }], taken: '', fade: 0, look: () => {}, setFade: () => {} }),
      refresh: () => calls.push('photo drawn again'),
    },
    { scans: [] }, { getElementById: () => ({ textContent: '' }) },
    () => ({ id: 'sofa-1', name: 'Sofa', label: 'sofa', confidence: 0.93, named: false, byHand: false, metres: true, hidden: false }),
    thingPanelTitle, () => undefined, async () => null, (node: unknown) => calls.push(node === sofa ? 'sofa picked' : 'something else picked'),
    PICKED_COPY, photoTitle, photoWhere,
  ) as () => PickedView
  const row = photoPage().top.find((part: PanelPart) => part.kind === 'row' && part.key === 'sofa-1')
  assert.ok(row?.kind === 'row' && row.run)
  row.run()
  assert.deepEqual(calls, ['sofa picked', 'photo drawn again'])
})
