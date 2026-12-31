/**
 * Things and More during a walk (wave 29's 0008, the design's A12 to A14): the words, the unsure rule, the Things
 * sheet's groups, What is it?'s suggestions, More's rows and the questions that end a walk. The DOM is the footprint
 * tests' stand-in (tests/support/fake-dom.ts); the camera's own part is tests/unit/node/footprint_camera.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_walk.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { thingIsUnsure } from '../../../src/ui/detection-facts.ts'
import { editedDetection } from '../../../src/scene/store.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'
import { OTHER_LABEL, TAG_MENU_LABELS, tagMenuCategoryOf } from '../../../src/shared/thing-categories.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { fpButton } from '../../../src/ui/fp/button.ts'
import { openSheet, SHEET_LEAVE_MS } from '../../../src/ui/fp/sheet.ts'
import { showToast, TOAST_WITH_ACTION_MS, type ToastClock } from '../../../src/ui/fp/toast.ts'
import {
  WALK_COPY,
  addedToast,
  discardBody,
  discardSavedLine,
  isItA,
  notSureLine,
  photosWaiting,
  removedToast,
  sendingBody,
  sendingStopped,
  sendingTo,
  thingsHere,
  thingsOffline,
  thingsSoFar,
  thingTitle,
} from '../../../src/ui/fp/walk-copy.ts'
import { askLeaveScan, mountWalkMore, openThingsSheet, type ThingsSheetDeps, type WalkMoreDeps } from '../../../src/ui/fp/walk-sheets.ts'
import { MAX_SUGGESTIONS, nameCategory, nameSuggestions, walkThingGroups, type WalkThingSource } from '../../../src/ui/fp/walk-things.ts'
import { asDocument, fake, FakeClock, FakeDocument, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

/** A page: a fake document, its window's clock, a history and a back stack on it. */
function page() {
  const fakeDoc = new FakeDocument()
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  return { fakeDoc, doc: asDocument(fakeDoc), history, stack, clock: fakeDoc.defaultView?.clock ?? new FakeClock() }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const texts = (elements: FakeElement[]) => elements.map((element) => element.textContent)

// ── The words ──────────────────────────────────────────────────────────────────────────────────────────────────────

test('the walk\'s words are the design\'s, its counts in the singular too', () => {
  assert.equal(thingsSoFar(14), '14 things so far')
  assert.equal(thingsSoFar(1), '1 thing so far')
  assert.equal(thingsHere(12), '12 things here')
  assert.equal(photosWaiting(3), '3 photos are still being read.')
  assert.equal(photosWaiting(1), '1 photo is still being read.')
  assert.equal(thingsOffline('beta-red'), 'Things get named when beta-red is back.')
  assert.equal(thingsOffline('beta-red', true), 'Things get named once you sign in to beta-red again.')
  assert.equal(sendingTo('beta-red'), 'Sending to beta-red.')
  assert.equal(sendingBody('beta-red', 214), 'Sending photos to beta-red to build the room in 3D. 214 sent.')
  assert.equal(sendingStopped('beta-red'), 'Stopped. Photos already sent stay on beta-red until you delete them.')
  assert.equal(discardBody(14, 'beta-red', 214), 'The walk and its 14 things are deleted from this phone. Photos already sent for 3D stay on beta-red until you delete them in Settings.')
  assert.equal(discardBody(0, '', 0), 'The walk is deleted from this phone.', 'no server, so no photos were sent')
  assert.equal(discardBody(1, '127.0.0.1', 3, 'headset'), 'The walk and its 1 thing are deleted from this headset. Photos already sent for 3D stay on 127.0.0.1 until you delete them in Settings.')
  assert.equal(discardBody(0, '', 0, 'headset'), 'The walk is deleted from this headset.')
  // A named server alone isn't enough: Photos for 3D was off, or nothing had gone yet, so nothing waits there.
  assert.equal(discardBody(6, 'beta-red', 0), 'The walk and its 6 things are deleted from this phone.')
  assert.equal(discardBody(0, 'beta-red', 0), 'The walk is deleted from this phone.')
  assert.equal(discardBody(0, 'beta-red', 12), 'The walk is deleted from this phone. Photos already sent for 3D stay on beta-red until you delete them in Settings.')
  assert.equal(addedToast('toy box'), 'Toy box added.')
  assert.equal(removedToast('Curtain'), 'Curtain removed.')
  assert.equal(notSureLine(0.54), 'Not sure (54%)')
  assert.equal(WALK_COPY.miss, 'No surface there. Move closer and tap again.')
  assert.equal(WALK_COPY.plate, 'Point at the thing and tap it.')
  assert.equal(WALK_COPY.pauseLine, 'Stops photos for naming and for 3D until you turn it off.')
  assert.equal(WALK_COPY.leaveBody, 'Save it as a room, or keep scanning.')
})

test('Discard scan names the headset on any headset Scan knows, not only on a PICO', () => {
  const main = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), 'src/main.ts'), 'utf8')
  const ask = main.slice(main.indexOf('async function askDiscard(): Promise<void> {'), main.indexOf('async function discardScan('))
  assert.match(ask, /body: discardBody\(walkDetections\(\)\.size, walkServerName\(\), photos, headsetGuidance\(\) \? 'headset' : 'phone'\)/)
})

test('Discard counts the photos of every keyframe session of the walk, not only the open one', () => {
  const main = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), 'src/main.ts'), 'utf8')
  // An autosave rotates the stream and the streamer's sent count starts again at 0 in the new session.
  assert.match(main, /photosSession = s\.sessionId \?\? photosSession\n\s+if \(photosSession\) photosSentBySession\.set\(photosSession, Math\.max\(photosSentBySession\.get\(photosSession\) \?\? 0, s\.sent\)\)/)
  assert.match(main, /const walkPhotosSent = \(\): number => \[\.\.\.photosSentBySession\.values\(\)\]\.reduce\(\(sum, sent\) => sum \+ sent, 0\)/)
})

test('Discard counts the photos kept on the phone and holds photos for 3D while it asks', () => {
  const main = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), 'src/main.ts'), 'utf8')
  const ask = main.slice(main.indexOf('async function askDiscard(): Promise<void> {'), main.indexOf('async function discardScan('))
  // Kept frames go to the server once it answers, so the sheet counts them with the ones it took.
  assert.match(ask, /const photos = walkPhotosSent\(\) \+ kfStreamer\.waiting\n/)
  // No frame goes while the sheet is open, so what it said stays true until the tap.
  assert.match(ask, /discardAsks = 'open'\n[\s\S]*confirmSheet\(document,[\s\S]*\.finally\([\s\S]*discardAsks = null\n/)
  assert.match(main, /hold: \(\) => [^\n]*finishSheet !== null \|\| discardAsks !== null \|\|/)
  // Each walk counts its own sessions: the tally starts again where the walk's other counts do.
  assert.match(main, /store\.startArRun\(\)[\s\S]{0,700}photosSentBySession\.clear\(\)\n\s+photosSession = null\n\s+roomSweep\.reset\(\)/)
})

test('Discard scan says what the app saved of the walk stays on the server, once it has saved some or is sending it', () => {
  assert.equal(discardSavedLine('beta-red'), 'Copies of the walk already saved on beta-red stay there until you delete them.')
  const main = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), 'src/main.ts'), 'utf8')
  const ask = main.slice(main.indexOf('async function askDiscard(): Promise<void> {'), main.indexOf('async function discardScan('))
  // The entry has its file name only once the server has answered. Until then the save on its way is pendingAutosaveEntry.
  assert.match(ask, /const saved = Boolean\(sessionScanEntry\?\.scanFilename \|\| pendingAutosaveEntry\)\n/)
  assert.match(ask, /also: saved \? discardSavedLine\(walkServerName\(\)\) : undefined,/)
  // No save starts under the open sheet, which would make it untrue. One that came due goes once the person keeps scanning.
  const save = main.slice(main.indexOf('async function runAutoSave('), main.indexOf('pendingAutosaveEntry = ensureSessionScanEntry()'))
  assert.match(save, /if \(discardAsks\) \{\n +discardAsks = 'due'\n[^}]*return\n +\}/)
  assert.match(ask, /if \(discardAsks === 'due'\) autoSaveQueued = true\n +discardAsks = null\n/)
  assert.match(ask, /else if \(autoSaveQueued && !autoSaveInFlight\) queueAutoSave\(\)/)
})

test('the question on an unsure find takes a or an, and a name in capitals keeps them', () => {
  assert.equal(isItA('toy'), 'Is it a toy?')
  assert.equal(isItA('Umbrella'), 'Is it an umbrella?')
  assert.equal(isItA('TV'), 'Is it a TV?')
  assert.equal(thingTitle('  lamp '), 'Lamp')
  assert.equal(thingTitle('tv'), 'TV')
})

// ── The unsure rule ────────────────────────────────────────────────────────────────────────────────────────────────

test('a find is unsure when a model named it under the line and no person named or confirmed it', () => {
  const low = 0.6
  assert.equal(thingIsUnsure({ confidence: 0.4 }, low), true)
  assert.equal(thingIsUnsure({ confidence: 0.4, origin: 'vision' }, low), true)
  assert.equal(thingIsUnsure({ confidence: 0.6 }, low), false, 'at the line is sure')
  assert.equal(thingIsUnsure({ confidence: 0.4, labelSource: 'user' }, low), false, 'a person named or confirmed it')
  assert.equal(thingIsUnsure({ confidence: 0.4, origin: 'user' }, low), false, 'a tag a person placed')
  assert.equal(thingIsUnsure({ confidence: 0.4, origin: 'scene' }, low), false, 'an object of the room setup')
})

test('Yes makes the model\'s label the person\'s, and changes nothing else', () => {
  const det = { label: 'toy', confidence: 0.4, position: { x: 0, y: 0, z: 0 } } as unknown as WorldDetection
  const yes = editedDetection(det, { confirmed: true })!
  assert.equal(yes.label, 'toy')
  assert.equal(yes.labelSource, 'user')
  assert.equal(yes.aiLabel, undefined, 'no relabel, so no model label is kept beside it')
  assert.equal(thingIsUnsure(yes, 0.6), false)
  assert.equal(editedDetection(det, {})!.labelSource, undefined)
})

// ── The Things sheet's groups ──────────────────────────────────────────────────────────────────────────────────────

const thing = (label: string, at: number, over: Partial<WalkThingSource> = {}): WalkThingSource =>
  ({ label, confidence: 0.9, captureTimestamp: at, ...over })

test('Things lists the finds, Check these and Spot not found, each newest first', () => {
  const groups = walkThingGroups([
    ['cabinet', thing('cabinet', 1, { description: ' Dark wood ', thumbnailDataUrl: 'data:image/jpeg;base64,AA' })],
    ['rug', thing('rug', 3)],
    ['toy', thing('toy', 2, { confidence: 0.3 })],
    ['curtain', thing('curtain', 4, { placement: 'fallback', confidence: 0.3 })],
  ], 0.6)
  assert.deepEqual(groups.found.map((row) => row.key), ['rug', 'cabinet'])
  assert.deepEqual(groups.check.map((row) => row.key), ['toy'])
  assert.deepEqual(groups.lost.map((row) => row.key), ['curtain'], 'a thing with no spot is there whether or not it is sure')
  assert.equal(groups.count, 4)
  assert.equal(groups.found[1]!.description, 'Dark wood')
  assert.equal(groups.found[1]!.photo, 'data:image/jpeg;base64,AA')
  assert.equal(groups.found[0]!.photo, null)
  const bubble = walkThingGroups([['rug', thing('rug', 3)], ['toy', thing('toy', 2)]], 0.6, new Set(['toy']))
  assert.equal(bubble.count, 1, 'a count bubble lists only its things')
})

/** A time of day on 28 December 2026, in milliseconds on the wall clock. */
const at = (time: string): number => Date.parse(`2026-12-28T${time}Z`)

test('Things lists newest found first, whether a photo found it or a person added it (#912)', () => {
  // Lamp added by hand at 17:09:29, a photo 7 s later (15 s after the page opened, on the camera's clock) that found a
  // counter, Vase added by hand at 17:09:53. A hand-added thing's captureTimestamp is the wall clock's, a photo's is not.
  const byHand = { origin: 'user' as const, labelSource: 'user' as const }
  const groups = walkThingGroups([
    ['lamp', thing('Lamp', at('17:09:29'), { ...byHand, foundAt: at('17:09:29') })],
    ['counter', thing('counter', 15_010, { foundAt: at('17:09:36') })],
    ['sofa', thing('sofa', 15_010, { foundAt: at('17:09:36'), placement: 'fallback' })],
    ['vase', thing('Vase', at('17:09:53'), { ...byHand, foundAt: at('17:09:53') })],
  ], 0.6)
  assert.deepEqual(groups.found.map((row) => row.key), ['vase', 'counter', 'lamp'], 'the counter was found after the lamp')
  assert.deepEqual(groups.lost.map((row) => row.key), ['sofa'])
})

test('Things puts what an earlier build saved where it was: a photo\'s find with no time under the rest, by its own clock', () => {
  // Records written before foundAt: a tag placed by hand has its time of day in captureTimestamp, a photo's find has
  // the camera's clock there, which says nothing about the time of day.
  const groups = walkThingGroups([
    ['old-rug', thing('rug', 12_000)],
    ['old-lamp', thing('Lamp', at('17:09:29'), { origin: 'user' })],
    ['old-chair', thing('chair', 15_000)],
    ['new-vase', thing('Vase', at('17:09:53'), { origin: 'user', foundAt: at('17:09:53') })],
    ['new-counter', thing('counter', 3_000, { foundAt: at('17:10:20') })],
  ], 0.6)
  assert.deepEqual(groups.found.map((row) => row.key), ['new-counter', 'new-vase', 'old-lamp', 'old-chair', 'old-rug'])
})

test('What is it? suggests the tag menu\'s labels that start with what is typed, and files a menu label under its group', () => {
  const so = nameSuggestions('So')
  assert.ok(so.length > 0 && so.length <= MAX_SUGGESTIONS)
  assert.ok(so.every((label) => label.startsWith('so') && TAG_MENU_LABELS.includes(label)))
  assert.equal(nameSuggestions('').length, MAX_SUGGESTIONS)
  assert.ok(!nameSuggestions('').includes(OTHER_LABEL))
  assert.deepEqual(nameSuggestions('zzz'), [])
  assert.equal(nameCategory(' Chair '), tagMenuCategoryOf('chair'))
  assert.equal(nameCategory('Film camera'), null, 'a typed name that is not a menu label is filed under none')
})

// ── Toasts and sheets the walk needs ───────────────────────────────────────────────────────────────────────────────

function toastClock(clock: FakeClock): ToastClock {
  return { setTimeout: (run, ms) => clock.setTimeout(run, ms), clearTimeout: (id) => clock.clearTimeout(id), now: () => clock.now }
}

test('a toast tells its owner once it has gone, and whether Undo was pressed', () => {
  const p = page()
  const clock = new FakeClock()
  const gone: boolean[] = []
  showToast(p.doc, { message: removedToast('lamp'), icon: 'trash-2', action: { label: WALK_COPY.undo, run: () => {} }, onDismiss: (acted) => gone.push(acted) }, toastClock(clock))
  clock.tick(TOAST_WITH_ACTION_MS)
  assert.deepEqual(gone, [false], 'timed out: the removal goes ahead')
  const undone = showToast(p.doc, { message: removedToast('rug'), icon: 'trash-2', action: { label: WALK_COPY.undo, run: () => {} }, onDismiss: (acted) => gone.push(acted) }, toastClock(clock))
  fake(undone.element).querySelector('button')!.click()
  assert.deepEqual(gone, [false, true])
})

test('a sheet with actions can keep its Close word, and says when it has left the page', () => {
  const p = page()
  let removed = 0
  const sheet = openSheet(p.doc, {
    title: WALK_COPY.more, body: [], actions: [fpButton(p.doc, { label: WALK_COPY.discard, kind: 'danger-text' })], closeWord: true, onRemoved: () => { removed += 1 },
  }, p.stack)
  const dialog = fake(sheet.element)
  assert.equal(dialog.querySelector('.fp-sheet-close')?.textContent, 'Close')
  sheet.close()
  assert.equal(removed, 0, 'not while it falls')
  p.clock.tick(SHEET_LEAVE_MS)
  assert.equal(removed, 1)
})

// ── Things (A13) ───────────────────────────────────────────────────────────────────────────────────────────────────

function thingsDeps(entries: Array<[string, WalkThingSource]>, over: Partial<ThingsSheetDeps> = {}) {
  const calls: string[] = []
  const deps: ThingsSheetDeps = {
    groups: (only) => walkThingGroups(entries, 0.6, only),
    waiting: () => 0,
    offline: () => false,
    server: () => 'beta-red',
    subscribe: () => () => {},
    addThing: () => calls.push('add'),
    rename: (key) => calls.push(`rename ${key}`),
    confirm: (key) => calls.push(`confirm ${key}`),
    remove: (key) => calls.push(`remove ${key}`),
    ...over,
  }
  return { deps, calls }
}

test('Things before anything is found: its title, Add a thing and the empty line', () => {
  const p = page()
  const { deps } = thingsDeps([])
  const dialog = fake(openThingsSheet(p.doc, deps, undefined, p.stack).element)
  assert.equal(dialog.querySelector('.fp-sheet-title')?.textContent, 'Things')
  assert.match(dialog.textContent, /Something missing\?/)
  assert.match(dialog.textContent, /Nothing found yet\./)
  assert.match(dialog.textContent, /Things appear as you walk\./)
})

test('Things lists its groups, asks about an unsure find, and Add a thing closes the sheet before it aims', () => {
  const p = page()
  const { deps, calls } = thingsDeps([['rug', thing('rug', 3)], ['toy', thing('toy', 2, { confidence: 0.3 })]], { waiting: () => 3 })
  const sheet = openThingsSheet(p.doc, deps, undefined, p.stack)
  const dialog = fake(sheet.element)
  assert.equal(dialog.querySelector('.fp-sheet-title')?.textContent, '2 things so far')
  assert.match(dialog.textContent, /3 photos are still being read\./)
  assert.deepEqual(texts(dialog.querySelectorAll('.fp-walk-group')), [WALK_COPY.checkThese])
  const check = dialog.querySelector('.fp-row.is-check')!
  assert.equal(check.querySelector('.fp-row-title')?.textContent, 'Toy?')
  assert.match(check.textContent, /Not sure/)
  assert.match(check.textContent, /Is it a toy\?/)
  check.querySelectorAll('button').find((button) => button.textContent === WALK_COPY.yes)!.click()
  assert.deepEqual(calls, ['confirm toy'])
  assert.equal(dialog.querySelector('.fp-walk-more')?.getAttribute('aria-label'), 'More for Rug')
  dialog.querySelector('.fp-walk-add')!.querySelector('button')!.click()
  assert.equal(sheet.open, false, 'the sheet goes first: Add a thing aims at the camera')
  assert.deepEqual(calls, ['confirm toy', 'add'])
})

// ── More (A14) ─────────────────────────────────────────────────────────────────────────────────────────────────────

function moreRig(over: Partial<WalkMoreDeps> = {}) {
  const p = page()
  let sending = false
  const calls: string[] = []
  const deps: WalkMoreDeps = {
    server: () => 'beta-red',
    sending: () => sending,
    setSending: (on) => { sending = on; calls.push(`sending ${on}`) },
    paused: () => false,
    setPaused: (on) => calls.push(`paused ${on}`),
    addThing: () => calls.push('add'),
    captureOff: () => null,
    personOffered: false,
    personBlocked: () => null,
    personRecording: () => null,
    person: () => calls.push('person'),
    roomOffered: () => false,
    roomOn: () => false,
    room: () => calls.push('room'),
    checkOffered: () => false,
    check: () => calls.push('check'),
    tips: () => calls.push('tips'),
    discard: () => calls.push('discard'),
    ...over,
  }
  const more = mountWalkMore(p.doc, deps, p.stack)
  const rowTitles = (dialog: FakeElement) => texts(dialog.querySelectorAll('.fp-row-title'))
  return { p, more, calls, rowTitles, setSendingState: (on: boolean) => { sending = on } }
}

test('More\'s rows are the design\'s, in its order, with Room outline and Check it lines up only where they apply', () => {
  const plain = moreRig()
  const dialog = fake(plain.more.open().element)
  assert.equal(dialog.querySelector('.fp-sheet-title')?.textContent, 'More')
  assert.deepEqual(plain.rowTitles(dialog), [WALK_COPY.photos3d, WALK_COPY.pausePhotos, WALK_COPY.addThing, WALK_COPY.tips])
  assert.equal(dialog.querySelector('#person-capture-btn'), null)
  assert.equal(dialog.querySelector('.fp-sheet-close')?.textContent, 'Close')
  assert.equal(dialog.querySelector('#discard-scan-btn')?.textContent, WALK_COPY.discard)
  const all = moreRig({ personOffered: true, roomOffered: () => true, checkOffered: () => true })
  assert.deepEqual(all.rowTitles(fake(all.more.open().element)), [
    WALK_COPY.photos3d, WALK_COPY.pausePhotos, WALK_COPY.addThing, WALK_COPY.recordPerson, WALK_COPY.roomOutline, WALK_COPY.checkLinesUp, WALK_COPY.tips,
  ])
})

test('Share live is in More only in a build with the live stream on, and its switch starts, stops and follows the stream', () => {
  assert.equal(fake(moreRig().more.open().element).querySelector('#share-live-btn'), null, 'the store build has no live stream')
  let live = false
  const asked: boolean[] = []
  const rig = moreRig({ live: { on: () => live, set: (on) => { asked.push(on); live = on } } })
  const dialog = fake(rig.more.open().element)
  assert.deepEqual(rig.rowTitles(dialog), [WALK_COPY.photos3d, WALK_COPY.pausePhotos, WALK_COPY.addThing, WALK_COPY.shareLive, WALK_COPY.tips])
  assert.match(dialog.textContent, /Shows this walk in the editor as you scan\./)
  // The editor is reached through the Scan server: a phone app with none hides the row (.needs-server).
  assert.ok(dialog.querySelectorAll('.needs-server').some((row) => row.textContent.includes(WALK_COPY.shareLive)))
  const toggle = dialog.querySelector('#share-live-btn')!
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  toggle.click()
  assert.deepEqual(asked, [true])
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  // Stopped without the switch (the camera's LIVE badge): the switch follows the stream.
  live = false
  rig.more.refresh()
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  toggle.click()
  assert.deepEqual(asked, [true, true])
})

test('Photos for 3D\'s switch stays on the page with the sheet shut, follows the stream and says where photos go', () => {
  const rig = moreRig()
  const holder = rig.p.fakeDoc.querySelector('.fp-walk-more-holder')!
  const streamSwitch = fake(rig.more.streamSwitch)
  assert.equal(streamSwitch.id, 'stream-btn')
  assert.equal(streamSwitch.parentNode, holder, 'parked for the headset panel')
  const sheet = rig.more.open()
  const dialog = fake(sheet.element)
  assert.ok(dialog.contains(streamSwitch))
  assert.match(dialog.textContent, /Off for this walk\./)
  streamSwitch.click()
  assert.deepEqual(rig.calls, ['sending true'])
  rig.more.refresh()
  assert.equal(streamSwitch.getAttribute('aria-checked'), 'true')
  assert.ok(streamSwitch.classList.contains('active'), 'the headset panel reads this class')
  assert.match(dialog.textContent, /Sending to beta-red\./)
  sheet.close()
  rig.p.clock.tick(SHEET_LEAVE_MS)
  assert.equal(streamSwitch.parentNode, holder, 'back in its holder once the sheet has gone')
})

test('a row runs its action once the sheet is shut, and Discard scan asks through its owner', () => {
  const rig = moreRig({ roomOffered: () => true })
  const sheet = rig.more.open()
  fake(sheet.element).querySelector('#add-thing-btn')!.click()
  assert.equal(sheet.open, false)
  assert.deepEqual(rig.calls, ['add'])
  const again = rig.more.open()
  fake(again.element).querySelector('#discard-scan-btn')!.click()
  assert.equal(again.open, false)
  assert.deepEqual(rig.calls, ['add', 'discard'])
})

test('a page that captures nothing, or a person the phone can\'t record, leaves those rows unavailable, with the reason', () => {
  const off = moreRig({ personOffered: true, captureOff: () => 'AR did not start' })
  const dialog = fake(off.more.open().element)
  for (const id of ['add-thing-btn', 'person-capture-btn']) {
    const row = dialog.querySelector(`#${id}`)!
    assert.equal(row.getAttribute('aria-disabled'), 'true', id)
    assert.match(row.textContent, /AR did not start/)
  }
  assert.equal(fake(off.more.streamSwitch).disabled, true)
  const blocked = moreRig({ personOffered: true, personBlocked: () => 'native' })
  const person = fake(blocked.more.open().element).querySelector('#person-capture-btn')!
  assert.equal(person.getAttribute('aria-disabled'), 'true')
  assert.match(person.textContent, new RegExp(WALK_COPY.personUnavailable.replace(/[.>]/g, '\\$&')))
  // Photos for 3D and Record a person here need a Scan server: a phone app with none hides them (.needs-server).
  assert.ok(person.classList.contains('needs-server'))
})

// ── Leave this scan? (A14c1) ───────────────────────────────────────────────────────────────────────────────────────

test('Leave this scan? starts on Keep scanning, and each answer is its own', async () => {
  for (const [word, answer] of [[WALK_COPY.saveRoom, 'save'], [WALK_COPY.keepScanning, 'keep'], [WALK_COPY.discard, 'discard']] as const) {
    const p = page()
    const asking = askLeaveScan(p.doc, p.stack)
    const dialog = fake(p.fakeDoc.querySelector('dialog.fp-leave-sheet'))
    assert.equal(dialog.getAttribute('role'), 'alertdialog')
    assert.equal(dialog.querySelector('.fp-sheet-title')?.textContent, WALK_COPY.leaveTitle)
    assert.equal(p.doc.activeElement?.textContent, WALK_COPY.keepScanning)
    dialog.querySelectorAll('button').find((button) => button.textContent === word)!.click()
    await settle()
    assert.equal(await asking, answer)
  }
})

test('More offers the two-tap sync flow on capable walks and closes before it starts', () => {
  let started = false
  const rig = moreRig({ syncPoint: () => ({ placed: started, start() { started = true } }) })
  const sheet = rig.more.open()
  const button = fake(sheet.element).querySelector('#sync-point-btn')!
  assert.match(button.textContent, /Set sync point/)
  button.click()
  assert.equal(sheet.open, false)
  assert.equal(started, true)
  assert.match(fake(rig.more.open().element).querySelector('#sync-point-btn')!.textContent, /Replace sync point/)
  const blocked = moreRig({ syncPoint: () => ({ placed: false, start: assert.fail }), captureOff: () => 'Offline' })
  assert.equal(fake(blocked.more.open().element).querySelector('#sync-point-btn')!.getAttribute('aria-disabled'), 'true')
})
