/**
 * What the editor's right panel says of what is picked (src/viewer/picked-panel-model.ts) and how it draws it
 * (src/viewer/picked-panel.ts) over a stand-in DOM.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/picked_panel.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeParts, photoWhere, PICKED_COPY, recordLines, scanRowWords, scanWhereLine, thingPanelTitle, thingParts, thingsToCheck, type MakeRowsView, type PanelPart, type PickedView, type ThingPanel } from '../../../src/viewer/picked-panel-model.ts'
import { createPickedPanel } from '../../../src/viewer/picked-panel.ts'
import type { ViewThing } from '../../../src/viewer/room-view-model.ts'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'

const NOW = new Date(2026, 11, 17, 18).getTime()
const nothing = (): void => {}

const thing = (over: Partial<ViewThing> = {}): ViewThing => ({
  id: 'sofa-1', name: 'Sofa', label: 'sofa', confidence: 0.93, named: false, byHand: false, metres: true, hidden: false, capturedAt: new Date(2026, 11, 17, 9, 5).getTime(), ...over,
})
const panel = (over: Partial<ThingPanel> = {}): ThingPanel => ({
  thing: thing(), canEdit: true, now: NOW, scans: 1, photos: 3, seePhotos: nothing, photo: null, notes: '', editNote: nothing, addBrand: nothing, yes: nothing, rename: nothing, remove: nothing, move: nothing, ...over,
})
const facts = (parts: readonly PanelPart[]) => parts.flatMap((part) => (part.kind === 'facts' ? part.rows : []))
const words = (parts: readonly PanelPart[]): string[] => facts(parts).map((row) => [row.label, row.value, row.action?.word].filter(Boolean).join(' | '))

test('a thing says what is known of it and what is not known has a button that adds it', () => {
  assert.deepEqual(words(thingParts(panel())), ['How sure | Sure (93%)', 'Brand | Add', 'Seen | Today at 9:05', 'Photos | See all 3', 'Notes | Add a note'])
  const known = thingParts(panel({ thing: thing({ facts: { brand: 'IKEA' } }), scans: 2, photos: 1, notes: ' By the window. ' }))
  assert.deepEqual(words(known), ['How sure | Sure (93%)', 'Brand | IKEA', 'Seen | In 2 scans, last today at 9:05', 'Photos | See it', 'Notes | By the window. | Change'])
  assert.deepEqual(words(thingParts(panel({ photos: 0 }))).slice(-2), ['Photos | None', 'Notes | Add a note'])
})

test('with a link that only looks there is nothing to change and a thing that is in no view has no photos or notes to count', () => {
  const rows = facts(thingParts(panel({ canEdit: false })))
  assert.deepEqual(rows.filter((row) => row.action).map((row) => row.action!.id), ['thing-photos'])
  assert.deepEqual(words(thingParts(panel({ photos: null, notes: null, addBrand: null }))), ['How sure | Sure (93%)', 'Seen | Today at 9:05'])
})

test('a thing the AI is not sure of is asked about once, with Yes, Rename and Remove', () => {
  const toy = thing({ name: 'Toy', label: 'toy', confidence: 0.54 })
  assert.equal(thingPanelTitle(toy), 'Toy?')
  assert.equal(thingPanelTitle(thing()), 'Sofa')
  const asked = thingParts(panel({ thing: toy })).find((part) => part.kind === 'ask')!
  assert.ok(asked.kind === 'ask')
  assert.equal(asked.question, 'Is it a toy?')
  assert.deepEqual(asked.actions.map((action) => action.word), ['Yes', 'Rename', 'Remove'])
  assert.equal(facts(thingParts(panel({ thing: toy }))).some((row) => row.value?.includes('isn\'t sure')), false, 'said in the question already')
  assert.equal(thingParts(panel({ thing: toy, canEdit: false })).some((part) => part.kind === 'ask'), false)
})

test('the record says its size, or that it is an estimate and what the AI called it', () => {
  const record = { size: { w: 2, h: 0.9, d: 0.95 }, estimated: false, scale: 'metric', ai: 'couch', confidence: 0.931, origin: 'vision' as const }
  assert.deepEqual(recordLines(record), ['Size: 2 × 0.9 × 0.95 m.', 'The AI called it couch, 93% sure.'])
  assert.equal(recordLines({ ...record, estimated: true })[0], 'Estimated size: 2 × 0.9 × 0.95 m.')
  assert.equal(recordLines({ ...record, scale: 'arbitrary' })[0], 'Size: 2 × 0.9 × 0.95 units.')
  assert.equal(recordLines({ ...record, scale: 'unrecorded' })[0], 'Size: about 2 × 0.9 × 0.95 m.')
  // Its marker is only drawn, so it has no size.
  assert.deepEqual(recordLines({ ...record, size: null, origin: 'user' }), ['Added by hand.'])
  assert.deepEqual(recordLines({ ...record, size: null, origin: 'scene' }), ['From the room\'s own setup.'])
  assert.deepEqual(recordLines({ ...record, size: null, confidence: null }), ['The AI called it couch.'])
})

test('a thing opened from its scan\'s things to check says what is in doubt about it', () => {
  const guessed = { code: 'object-position-guessed', suggestion: 'Its place was guessed. Move it to where it stands, or scan that spot again.' }
  const unsure = { code: 'object-unsure', suggestion: 'The model was unsure. Keep it, rename it or remove it.' }
  const said = (parts: readonly PanelPart[]) => parts.flatMap((part) => (part.kind === 'text' ? [part.text] : []))
  const parts = thingParts(panel({ doubts: [guessed] }))
  assert.deepEqual(said(parts), [guessed.suggestion])
  assert.ok(parts.findIndex((part) => part.kind === 'text') < parts.findIndex((part) => part.kind === 'facts'), 'above what is known')
  // The question asks the model's doubt itself; a sure name still gets the line.
  const toy = thing({ name: 'Toy', label: 'toy', confidence: 0.54 })
  assert.deepEqual(said(thingParts(panel({ thing: toy, doubts: [guessed, unsure] }))), [guessed.suggestion])
  assert.deepEqual(said(thingParts(panel({ doubts: [unsure] }))), [unsure.suggestion])
  // Yes keeps the AI's own name, which the list still counts as unsure: the page doesn't ask again in other words.
  assert.deepEqual(said(thingParts(panel({ thing: thing({ ...toy, named: true }), doubts: [guessed, unsure] }))), [guessed.suggestion])
  assert.deepEqual(said(thingParts(panel({ doubts: [guessed], canEdit: false }))), [], 'who can only look is told nothing to do')
  assert.deepEqual(said(thingParts(panel())), [])
})

test('a line on a thing\'s page names only a button the page has', () => {
  const guessed = { code: 'object-position-guessed', suggestion: 'Its place was guessed. Move it to where it stands, or scan that spot again.' }
  const toy = thing({ name: 'Toy', label: 'toy', confidence: 0.54 })
  let moved = 0
  const move = () => { moved += 1 }
  const lines = (parts: readonly PanelPart[]) => parts.flatMap((part) => (part.kind === 'text' ? [part] : []))
  // Asked about, its foot is empty: Move comes beside the line that asks for it.
  const [line] = lines(thingParts(panel({ thing: toy, doubts: [guessed], move })))
  assert.deepEqual([line!.text, line!.action?.id, line!.action?.word], [guessed.suggestion, 'thing-move', 'Move'])
  line!.action!.run()
  assert.equal(moved, 1)
  // A sure one has Move at its foot already.
  assert.equal(lines(thingParts(panel({ doubts: [guessed], move })))[0]!.action, undefined)
  // One that isn't in the view can't be moved from here.
  assert.deepEqual(lines(thingParts(panel({ thing: toy, doubts: [guessed], move: null }))), [{ kind: 'text', text: PICKED_COPY.guessedNoMove }])
  assert.doesNotMatch(PICKED_COPY.guessedNoMove, /\bMove\b/i)
})

test('a scan and a photo say where they are', () => {
  assert.equal(scanWhereLine('Kitchen', 1), 'A scan of Kitchen. 1 thing.')
  assert.equal(scanWhereLine('Kitchen', 12), 'A scan of Kitchen. 12 things.')
  assert.equal(scanWhereLine(null, 0), 'A scan in no room. 0 things.')
  assert.equal(thingsToCheck(1), '1 thing to check')
  // A link that can't answer is told what there is, not what to do.
  assert.equal(thingsToCheck(3, false), '3 things in doubt')
  assert.equal(thingsToCheck(1, false), '1 thing in doubt')
  assert.equal(photoWhere('Kitchen', new Date(2026, 11, 17, 9, 5).getTime(), NOW), 'Kitchen, today at 9:05')
  assert.equal(photoWhere('Kitchen', null, NOW), 'Kitchen')
})

test('a scan in the list goes by when it was made, unless it has a name of its own', () => {
  const now = Date.parse('2027-01-16T12:00:00')
  const scan = (name: string, capturedAt: string | null) => ({ name, filename: 'a.glb', capturedAt })
  assert.deepEqual(scanRowWords(scan('room-scan-2027-01-15T21-19-33', '2027-01-15T21:19:33'), 8, false, now), { title: 'Yesterday at 21:19', line: '8 things. Not lined up.' })
  assert.deepEqual(scanRowWords(scan('After the move', '2026-12-16T08:44:33'), 1, true, now), { title: 'After the move', line: '16 Dec 2026 at 8:44. 1 thing. Lined up.' })
  assert.equal(scanRowWords(scan('room-scan-2027-01-15T21-19-33', null), 0, false, now).title, 'room-scan-2027-01-15T21-19-33', 'with no date its file says which one it is')
})

test('Make more has one row for each thing a scan can become, with what can be done about it', () => {
  const view = (over: Partial<MakeRowsView> = {}): MakeRowsView => ({
    rows: [
      { kind: 'model', state: 'make', job: 'lingbot-map-reconstruct' }, { kind: 'photoReal', state: 'building', job: 'splat-train' },
      { kind: 'floorPlan', state: 'ready', job: 'floor-plan' }, { kind: 'deeper', state: 'failed', job: 'panoptic-scan', problem: { reason: 'failed' } as never },
    ],
    server: 'Beta', canEdit: true, now: NOW, madeAt: () => new Date(2026, 11, 17, 8).getTime(), shown: () => false, make: nothing, show: nothing,
    fromPictures: false, scanAgain: nothing, ...over,
  })
  const rows = (parts: readonly PanelPart[]) => parts.flatMap((part) => (part.kind === 'row' ? [[part.key, part.pill ?? part.action?.word ?? null]] : []))
  assert.deepEqual(rows(makeParts(view())), [['make-model', 'Make it'], ['make-photoReal', 'Building'], ['make-floorPlan', 'Show'], ['make-deeper', 'Try again']])
  const plan = makeParts(view({ shown: () => true })).find((part) => part.kind === 'row' && part.key === 'make-floorPlan')
  assert.ok(plan?.kind === 'row')
  assert.deepEqual([plan.sub, plan.action?.word], ['Ready. Built today at 8:00.', 'Hide'])
  const looking = makeParts(view({ canEdit: false }))
  assert.deepEqual(rows(looking), [['make-photoReal', 'Building'], ['make-floorPlan', 'Show']], 'who can\'t make any has what is made')
  assert.deepEqual(looking[0], { kind: 'group', title: 'Made from this scan' })
  assert.deepEqual(makeParts(view({ canEdit: false, rows: view().rows.slice(0, 1) })), [])
})

test('Make more: too few photos get Scan again from a walk or a video and any other failure gets Try again', () => {
  const asked: string[] = []
  const view = (fromPictures: boolean, reason: 'few-photos' | 'failed' = 'few-photos'): MakeRowsView => ({
    rows: [{ kind: 'model', state: 'failed', job: 'lingbot-map-reconstruct', problem: { reason, message: 'lingbot-map-reconstruct requires RGB keyframe observations' } }],
    server: 'Beta', canEdit: true, now: NOW, madeAt: () => null, shown: () => false, fromPictures,
    make: (row) => { asked.push(`make ${row.kind}`) }, show: nothing, scanAgain: () => { asked.push('scan again') },
  })
  const row = (parts: readonly PanelPart[]) => {
    const found = parts.find((part) => part.kind === 'row')
    assert.ok(found?.kind === 'row')
    return found
  }
  const walk = row(makeParts(view(false)))
  assert.deepEqual([walk.sub, walk.action?.word, walk.action?.icon], [
    'Didn\'t build. Beta couldn\'t build the 3D model. The walk sent too few photos for 3D. Scan the room again with Photos for 3D on.', 'Scan again', 'footprints',
  ])
  walk.action!.run()
  const video = row(makeParts(view(true)))
  assert.deepEqual([video.sub, video.action?.word], ['Didn\'t build. Beta couldn\'t build the 3D model. Too few photos were usable for 3D. Scan the room again.', 'Scan again'])
  video.action!.run()
  const broke = row(makeParts(view(true, 'failed')))
  assert.deepEqual([broke.sub, broke.action?.word], ['Didn\'t build. Beta couldn\'t build the 3D model.', 'Try again'])
  broke.action!.run()
  assert.deepEqual(asked, ['scan again', 'scan again', 'make model'])
})

/** The panel's page in viewer.html, as far as it is drawn into. */
function page() {
  const doc = new FakeDocument()
  const add = (tag: string, id: string, parent = doc.body, className = '') => {
    const el = doc.createElement(tag)
    el.id = id
    el.className = className
    parent.append(el)
    return el
  }
  const drawer = add('aside', 'details-drawer')
  const el = { title: add('h2', 'picked-title', drawer), where: add('p', 'picked-where', drawer), close: add('button', 'details-collapse-btn', drawer), host: add('div', 'details-panel-host', drawer), foot: add('div', 'picked-foot', drawer) }
  const pages = Object.fromEntries(['thing', 'scan'].map((name) => {
    const section = add('section', `picked-${name}`, el.host, 'ed-page')
    add('div', `${name}-top`, section, 'ed-page-top')
    const fold = add('details', `${name}-more`, section, 'ed-fold')
    return [name, { section, fold }]
  }))
  return { doc, el, pages, draw: createPickedPanel(asDocument(doc)) }
}

test('the panel draws the page it is given and hides the others and another thing starts from the top with its folds closed', () => {
  const { el, pages, draw } = page()
  let moved = 0
  const view = (over: Partial<PickedView> = {}): PickedView => ({
    page: 'thing', key: 'sofa-1', title: 'Sofa', where: 'Living room, Home', top: [{ kind: 'facts', rows: [{ label: 'Brand', value: 'IKEA' }] }],
    foot: [{ id: 'thing-move', word: 'Move', run: () => { moved += 1 } }], ...over,
  })
  draw.show(view())
  assert.deepEqual([el.title.textContent, el.where.textContent, draw.page], ['Sofa', 'Living room, Home', 'thing'])
  assert.deepEqual([pages['thing']!.section.hidden, pages['scan']!.section.hidden], [false, true])
  assert.match(pages['thing']!.section.textContent, /Brand.*IKEA/)
  el.foot.querySelector('#thing-move')!.click()
  assert.equal(moved, 1)

  pages['thing']!.fold.setAttribute('open', '')
  ;(el.host as unknown as { scrollTop: number }).scrollTop = 120
  draw.show(view({ title: 'Couch' }))
  assert.equal(el.title.textContent, 'Couch')
  assert.deepEqual([pages['thing']!.fold.hasAttribute('open'), (el.host as unknown as { scrollTop: number }).scrollTop], [true, 120], 'the same thing drawn again keeps both')
  draw.show(view({ key: 'lamp-1', title: 'Lamp' }))
  assert.deepEqual([pages['thing']!.fold.hasAttribute('open'), (el.host as unknown as { scrollTop: number }).scrollTop], [false, 0])

  draw.show(view({ held: true, where: '', foot: [] }))
  assert.deepEqual([el.close.hidden, el.where.hidden, el.foot.hidden], [true, true, true], 'a move has no Close: Done and Cancel end it')
  draw.show(null)
  assert.deepEqual([draw.page, pages['thing']!.section.hidden], [null, true])
})

test('a fact\'s button stands apart from its value', () => {
  const { pages, draw } = page()
  const change = { id: 'thing-add-note', word: 'Change', look: 'text' as const, run: nothing }
  draw.show({
    page: 'thing', key: 'sofa-1', title: 'Sofa', where: '', foot: [],
    top: [{ kind: 'facts', rows: [{ label: 'Notes', value: 'Note on the sofa', action: change }, { label: 'Brand', action: { ...change, id: 'thing-add-brand', word: 'Add' } }] }],
  })
  const [notes, brand] = [...pages['thing']!.section.querySelectorAll('dd')]
  assert.equal(notes!.textContent, 'Note on the sofa Change')
  assert.equal(brand!.textContent, 'Add', 'a button alone has nothing to stand apart from')
})

test('a page the panel stops showing closes its folds, so what one runs while open stops with it', () => {
  const { pages, draw } = page()
  const view = (over: Partial<PickedView> = {}): PickedView => ({ page: 'thing', key: 'sofa-1', title: 'Sofa', where: '', top: [], foot: [], ...over })
  draw.show(view())
  // Advanced, where Spatial authoring runs, is open on the sofa's page. The scan's page shows instead.
  pages['thing']!.fold.setAttribute('open', '')
  draw.show(view({ page: 'scan', key: 'scan-1', title: 'Today at 9:05' }))
  assert.equal(pages['thing']!.fold.hasAttribute('open'), false, 'the page that went closed its own')
  pages['scan']!.fold.setAttribute('open', '')
  draw.show(null)
  assert.equal(pages['scan']!.fold.hasAttribute('open'), false, 'so does one that went with the panel')
})

test('a line with a button is drawn with the button under it', () => {
  const { el, pages, draw } = page()
  let moved = 0
  draw.show({
    page: 'thing', key: 'toy-1', title: 'Toy?', where: '', foot: [],
    top: [{ kind: 'text', text: 'Its place was guessed.', action: { id: 'thing-move', word: 'Move', run: () => { moved += 1 } } }, { kind: 'text', text: 'It looks like another entry.' }],
  })
  const top = pages['thing']!.section.querySelector('.ed-page-top')!
  assert.match(top.textContent, /Its place was guessed\.Move/)
  top.querySelector('#thing-move')!.click()
  assert.equal(moved, 1)
  assert.equal(el.foot.hidden, true)
})

test('the keyboard stays on a button that is drawn again', () => {
  const { doc, el, draw } = page()
  const view: PickedView = { page: 'thing', key: 'sofa-1', title: 'Sofa', where: '', top: [], foot: [{ id: 'thing-move', word: 'Move', run: nothing }, { id: 'thing-remove', word: 'Remove', run: nothing }] }
  draw.show(view)
  el.foot.querySelector('#thing-remove')!.focus()
  draw.show({ ...view, title: 'Couch' })
  assert.equal(doc.activeElement?.id, 'thing-remove')
})

test('a whole photo is aimed at the thing in it and the scan\'s own crop of a thing is not', async () => {
  const { draw, pages } = page()
  const top = pages.thing!.section
  const at = { u: 581, v: 1874, width: 1440, height: 1920 }
  const view = (photo: ThingPanel['photo']): PickedView => ({ page: 'thing', key: 'sofa-1', title: 'Sofa', where: '', top: thingParts(panel({ photo })), foot: [] })
  draw.show(view({ read: async () => 'blob:whole', open: null, at }))
  await new Promise((done) => setTimeout(done, 0))
  const whole = top.querySelector('.ed-picture')!
  assert.ok(whole.classList.contains('is-aimed'))
  assert.deepEqual(['--photo-ratio', '--photo-u', '--photo-v'].map((name) => Number(whole.style.getPropertyValue(name)).toFixed(3)), ['0.750', '0.403', '0.976'])
  // The 3D file came in with a crop: another picture, with nothing to aim at.
  draw.show(view({ read: async () => 'blob:crop', open: null }))
  await new Promise((done) => setTimeout(done, 0))
  const crop = top.querySelector('.ed-picture')!
  assert.equal(crop.classList.contains('is-aimed'), false)
  assert.equal(crop.querySelector('img')!.getAttribute('src'), 'blob:crop')
})
