/**
 * The redesign's components (wave 29, docs/factory/29-footprint-redesign/0002): src/ui/fp/. What each builder puts on
 * the page in each state, the classes the stylesheet reads and what a screen reader is told, the confirm sheet's
 * focus, the toast's clock, and the back stack that every Back goes through. Drawn in a fake DOM
 * (tests/support/fake-dom.ts); tests/mock-footprint-components.spec.ts draws the same in Chromium.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_components.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LUCIDE_STROKE } from '../../../src/ui/icons.ts'
import { createBackStack, handleBackButton, innerBackStack, type BackStack, type CloseReason } from '../../../src/ui/fp/back-stack.ts'
import { fpButton, setButtonBusy, setButtonUnavailable } from '../../../src/ui/fp/button.ts'
import { fpChip, fpChips, setChipSelected } from '../../../src/ui/fp/chip.ts'
import { confirmSheet } from '../../../src/ui/fp/confirm.ts'
import { iconEl } from '../../../src/ui/fp/dom.ts'
import { fpField, setFieldError } from '../../../src/ui/fp/field.ts'
import { fpMark } from '../../../src/ui/fp/mark.ts'
import { fpEmpty, fpErrorCard, fpPrimer } from '../../../src/ui/fp/notices.ts'
import { openPage } from '../../../src/ui/fp/page.ts'
import { fpPill } from '../../../src/ui/fp/pill.ts'
import { fpList, fpRow } from '../../../src/ui/fp/row.ts'
import { fpSegmented } from '../../../src/ui/fp/segmented.ts'
import { openSheet, SHEET_LEAVE_MS, setSheetBusy, type SheetOptions } from '../../../src/ui/fp/sheet.ts'
import { fpSwitch, setSwitchBusy, setSwitchLocked } from '../../../src/ui/fp/switch.ts'
import { showToast, TOAST_MS, TOAST_WITH_ACTION_MS, type ToastClock } from '../../../src/ui/fp/toast.ts'
import { fpTopBar, setTopBarOffline, setTopBarScrolled } from '../../../src/ui/fp/topbar.ts'
import { asDocument, fake, FakeClock, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

/** A page: a fake document, its window's clock, a history and a back stack on it. */
function page(options: { window?: boolean } = {}) {
  const fakeDoc = new FakeDocument(options)
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  return { fakeDoc, doc: asDocument(fakeDoc), history, stack, clock: fakeDoc.defaultView?.clock ?? new FakeClock() }
}

const classes = (element: unknown) => fake(element).className.split(' ')
const attr = (element: unknown, name: string) => fake(element).getAttribute(name)
const click = (element: unknown) => fake(element).click()
const icons = (element: unknown) => fake(element).querySelectorAll('svg').map((svg) => svg.getAttribute('data-icon'))

/** Lets promise callbacks run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

// ── icons and the mark ────────────────────────────────────────────────────────────────────────────────────────────

test('an icon is a hidden 20 px Lucide outline at the design stroke, named for the tests', () => {
  const { doc } = page()
  const svg = fake(iconEl(doc, 'trash-2'))
  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg')
  assert.equal(svg.getAttribute('class'), 'fp-icon')
  assert.equal(svg.getAttribute('width'), '20')
  assert.equal(svg.getAttribute('stroke-width'), String(LUCIDE_STROKE))
  assert.equal(svg.getAttribute('aria-hidden'), 'true')
  assert.equal(svg.getAttribute('data-icon'), 'trash-2')
  assert.match(svg.innerHTML, /<path /)
  assert.equal(fake(iconEl(doc, 'check', 16)).getAttribute('height'), '16')
})

test('the mark is the app icon\'s room, with no name unless it is given one', () => {
  const { doc } = page()
  const picture = (mark: HTMLElement) => fake(mark).children[0]!
  assert.equal(picture(fpMark(doc, 24)).getAttribute('src'), '/brand-mark.svg')
  assert.equal(picture(fpMark(doc, 24)).getAttribute('alt'), '')
  assert.equal(picture(fpMark(doc, 40, 'Companion Scan')).getAttribute('alt'), 'Companion Scan')
  const art = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim()
  assert.equal(art('public/brand-mark.svg'), art('scripts/icon-source/scan-room.svg'), 'the file the icons are made from')
})

// ── buttons ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('a button carries its kind, size and words', () => {
  const { doc } = page()
  assert.deepEqual(classes(fpButton(doc, { label: 'Start a scan', kind: 'primary', camera: true, block: true })), ['fp-btn', 'is-primary', 'is-camera', 'is-block'])
  assert.deepEqual(classes(fpButton(doc, { label: 'Keep it' })), ['fp-btn', 'is-secondary'])
  for (const kind of ['text', 'danger-text', 'danger'] as const) {
    assert.ok(classes(fpButton(doc, { label: 'x', kind })).includes(`is-${kind}`))
  }
  const withIcon = fake(fpButton(doc, { label: 'Share', kind: 'text', icon: 'share-2' }))
  assert.equal(withIcon.getAttribute('type'), 'button')
  assert.deepEqual(icons(withIcon), ['share-2'])
  assert.equal(withIcon.querySelector('.fp-btn-label')?.textContent, 'Share')
})

test('busy shows a spinner and the -ing word, keeps focus and swallows the click, then gives the words back', () => {
  const { doc } = page()
  let clicks = 0
  const button = fpButton(doc, { label: 'Send', kind: 'primary', onClick: () => { clicks += 1 } })
  doc.body.append(button)
  button.focus()
  setButtonBusy(doc, button, 'Sending')
  const el = fake(button)
  assert.ok(el.classList.contains('is-busy'))
  assert.equal(el.getAttribute('aria-busy'), 'true')
  assert.equal(el.getAttribute('aria-disabled'), 'true')
  assert.equal(el.disabled, false, 'never disabled, so focus stays on the button just pressed')
  assert.equal(doc.activeElement, button)
  assert.equal(el.firstElementChild?.className, 'fp-spin')
  assert.equal(el.querySelector('.fp-btn-label')?.textContent, 'Sending')
  click(button)
  assert.equal(clicks, 0)
  setButtonBusy(doc, button, 'Sending')
  assert.equal(el.querySelectorAll('.fp-spin').length, 1, 'one spinner, however often it is set')

  setButtonBusy(doc, button, null)
  assert.equal(el.querySelector('.fp-spin'), null)
  assert.equal(el.querySelector('.fp-btn-label')?.textContent, 'Send')
  assert.equal(el.getAttribute('aria-busy'), null)
  assert.equal(el.getAttribute('aria-disabled'), null)
  click(button)
  assert.equal(clicks, 1)
})

test('unavailable is dashed and not pressable, with one reason line the button is described by', () => {
  const { doc } = page()
  let clicks = 0
  const button = fpButton(doc, { label: 'Send to Hub', kind: 'primary', onClick: () => { clicks += 1 } })
  const reasonLine = setButtonUnavailable(doc, button, 'No Hub picked')!
  const reason = fake(reasonLine)
  const el = fake(button)
  assert.ok(el.classList.contains('is-unavailable'))
  assert.equal(el.getAttribute('aria-disabled'), 'true')
  assert.equal(reason.className, 'fp-btn-reason')
  assert.equal(reason.textContent, 'No Hub picked')
  assert.equal(el.getAttribute('aria-describedby'), reason.id)
  click(button)
  assert.equal(clicks, 0)

  // Not on the page yet, and still the same line.
  assert.equal(setButtonUnavailable(doc, button, 'Sign in first'), reasonLine)
  assert.equal(reason.textContent, 'Sign in first')

  doc.body.append(button, reasonLine)
  assert.equal(setButtonUnavailable(doc, button, undefined), null, 'unavailable without a reason')
  assert.equal(reason.isConnected, false)
  assert.equal(el.getAttribute('aria-describedby'), null)

  setButtonUnavailable(doc, button, null)
  assert.equal(el.getAttribute('aria-disabled'), null)
  assert.ok(!el.classList.contains('is-unavailable'))
  click(button)
  assert.equal(clicks, 1)
})

test('a busy button stays not pressable when it is made available, and the other way round', () => {
  const { doc } = page()
  const button = fpButton(doc, { label: 'Send', kind: 'primary' })
  setButtonUnavailable(doc, button, 'No Hub picked')
  setButtonBusy(doc, button, 'Sending')
  setButtonUnavailable(doc, button, null)
  assert.equal(attr(button, 'aria-disabled'), 'true')
  setButtonUnavailable(doc, button, '')
  setButtonBusy(doc, button, null)
  assert.equal(attr(button, 'aria-disabled'), 'true')
})

// ── top bar ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('Home\'s bar has the app icon, and the gear alone; a page\'s has Back naming its parent, and words on its actions', () => {
  const { doc } = page()
  let settings = 0
  const home = fake(fpTopBar(doc, { kind: 'home', actions: [{ icon: 'settings', label: 'Settings', iconOnly: true, onClick: () => { settings += 1 } }] }))
  assert.equal(home.localName, 'header')
  assert.equal(home.className, 'fp-topbar')
  assert.equal(home.querySelector('.fp-brand')?.textContent, '', 'the icon says whose app it is')
  assert.ok(home.querySelector('.fp-brand > .fp-app-icon'))
  const settingsButton = home.querySelector('.fp-bar-btn')!
  assert.equal(settingsButton.textContent, '')
  assert.equal(attr(settingsButton, 'aria-label'), 'Settings')
  assert.ok(settingsButton.classList.contains('ci-icon-button'))
  assert.equal(settingsButton.querySelector('.fp-icon')?.getAttribute('aria-hidden'), 'true')
  click(settingsButton)
  assert.equal(settings, 1)

  let back = 0
  const room = fake(fpTopBar(doc, {
    kind: 'page',
    back: { label: 'Home', onBack: () => { back += 1 } },
    actions: [{ icon: 'share-2', label: 'Share', onClick: () => {} }, { icon: 'ellipsis', label: 'More', onClick: () => {}, menu: true }],
  }))
  assert.ok(room.classList.contains('is-page'))
  const [backButton, share, more] = room.querySelectorAll('button')
  assert.equal(backButton!.className, 'fp-bar-btn is-back')
  assert.deepEqual(icons(backButton), ['chevron-left'])
  assert.equal(backButton!.textContent, 'Home')
  assert.equal(share!.textContent, 'Share')
  assert.equal(more!.getAttribute('aria-haspopup'), 'menu')
  click(backButton)
  assert.equal(back, 1)
})

test('the bar shows a hairline once scrolled and one Offline pill while offline', () => {
  const { doc } = page()
  const bar = fpTopBar(doc, { kind: 'page', back: { label: 'Home', onBack: () => {} }, actions: [{ icon: 'ellipsis', label: 'More', onClick: () => {} }] })
  setTopBarScrolled(bar, true)
  assert.ok(fake(bar).classList.contains('is-scrolled'))
  setTopBarScrolled(bar, false)
  assert.ok(!fake(bar).classList.contains('is-scrolled'))

  setTopBarOffline(doc, bar, true)
  setTopBarOffline(doc, bar, true)
  const pills = fake(bar).querySelectorAll('.fp-topbar-offline')
  assert.equal(pills.length, 1)
  assert.equal(pills[0]!.textContent, 'Offline')
  assert.deepEqual(icons(pills[0]), ['cloud-off'])
  assert.equal(fake(bar).children.indexOf(pills[0]!), fake(bar).children.findIndex((child) => child.className === 'fp-spacer') + 1, 'before the actions')
  setTopBarOffline(doc, bar, false)
  assert.equal(fake(bar).querySelector('.fp-topbar-offline'), null)
})

// ── pills, rows, lists, chips ─────────────────────────────────────────────────────────────────────────────────────

test('a pill is a dot or an icon and its word, and a button only when it does something', () => {
  const { doc } = page()
  const sent = fake(fpPill(doc, { label: 'Sent', kind: 'success' }))
  assert.equal(sent.localName, 'span')
  assert.equal(sent.className, 'fp-pill is-success')
  assert.equal(sent.firstElementChild?.className, 'fp-pill-dot')
  assert.equal(sent.firstElementChild?.getAttribute('aria-hidden'), 'true')
  assert.equal(sent.querySelector('.fp-pill-label')?.textContent, 'Sent')

  let taps = 0
  const rec = fake(fpPill(doc, { label: 'Offline', kind: 'neutral', icon: 'cloud-off', glass: true, recording: true, onClick: () => { taps += 1 } }))
  assert.equal(rec.localName, 'button')
  assert.deepEqual(rec.className.split(' '), ['fp-pill', 'is-neutral', 'has-icon', 'is-glass', 'is-rec', 'is-tap'])
  assert.equal(fake(rec.firstElementChild).getAttribute('width'), '16')
  click(rec)
  assert.equal(taps, 1)
})

test('a row is one button when it opens something, and not when it holds its own control or is unavailable', () => {
  const { doc } = page()
  let opened = 0
  const kitchen = fake(fpRow(doc, { title: 'Kitchen', secondary: 'Today, 12 photos', icon: 'house', pills: [fpPill(doc, { label: 'Sent', kind: 'success' })], trailing: { kind: 'chevron' }, onClick: () => { opened += 1 } }))
  assert.equal(kitchen.localName, 'button')
  assert.equal(kitchen.querySelector('.fp-row-title')?.textContent, 'Kitchen')
  assert.equal(kitchen.querySelector('.fp-row-meta')?.textContent, 'Today, 12 photos')
  assert.ok(kitchen.querySelector('.fp-row-pills > .fp-pill'))
  assert.deepEqual(icons(kitchen), ['house', 'chevron-right'])
  click(kitchen)
  assert.equal(opened, 1)

  const dark = fake(fpRow(doc, { title: 'Dark', trailing: { kind: 'check', text: 'Selected' }, onClick: () => {} }))
  assert.ok(dark.classList.contains('is-selected'))
  assert.equal(dark.getAttribute('aria-current'), 'true')
  assert.equal(dark.querySelector('.fp-row-check')?.textContent, 'Selected')

  const toggle = fpSwitch(doc, { label: 'Wi-Fi only' })
  const wifi = fake(fpRow(doc, { title: 'Wi-Fi only', trailing: { kind: 'control', element: toggle }, onClick: () => { opened += 1 } }))
  assert.equal(wifi.localName, 'div', 'a row holding a switch is not also a button')
  assert.ok(wifi.contains(fake(toggle)))

  const hub = fake(fpRow(doc, { title: 'Send to Hub', icon: 'cloud-upload', unavailable: 'No Hub picked', onClick: () => { opened += 1 } }))
  assert.equal(hub.localName, 'div')
  assert.ok(hub.classList.contains('is-unavailable'))
  assert.equal(hub.getAttribute('aria-disabled'), 'true')
  assert.equal(hub.querySelector('.fp-row-reason')?.textContent, 'No Hub picked')
  click(hub)
  assert.equal(opened, 1)

  assert.ok(fake(fpRow(doc, { title: 'Theme', trailing: { kind: 'value', text: 'Match phone' } })).classList.contains('no-lead'))
})

test('a list is a ul, one li per row, so its length is read out', () => {
  const { doc } = page()
  const list = fake(fpList(doc, [fpRow(doc, { title: 'Kitchen' }), fpRow(doc, { title: 'Hall' })], 'Rooms'))
  assert.equal(list.localName, 'ul')
  assert.equal(list.getAttribute('aria-label'), 'Rooms')
  assert.deepEqual(list.children.map((item) => item.localName), ['li', 'li'])
  assert.deepEqual(list.children.map((item) => item.firstElementChild?.className.split(' ')[0]), ['fp-row', 'fp-row'])
})

test('a chip says whether it is selected, and an unavailable one cannot be pressed', () => {
  const { doc } = page()
  let picks = 0
  const chip = fake(fpChip(doc, { label: 'Kitchen', onClick: () => { picks += 1 } }))
  assert.equal(chip.getAttribute('aria-pressed'), 'false')
  setChipSelected(chip as unknown as HTMLElement, true)
  assert.equal(chip.getAttribute('aria-pressed'), 'true')
  assert.ok(chip.classList.contains('is-selected'))
  click(chip)
  assert.equal(picks, 1)

  const hall = fake(fpChip(doc, { label: 'Hall', unavailable: true, onClick: () => { picks += 1 } }))
  assert.equal(hall.getAttribute('aria-disabled'), 'true')
  assert.equal(hall.disabled, false)
  click(hall)
  assert.equal(picks, 1)

  const group = fake(fpChips(doc, [chip as unknown as HTMLElement], 'Room'))
  assert.equal(group.getAttribute('role'), 'group')
  assert.equal(group.getAttribute('aria-label'), 'Room')
})

// ── switch, field, segmented ──────────────────────────────────────────────────────────────────────────────────────

test('a switch is role="switch" with aria-checked, and ignores taps while busy or locked', () => {
  const { doc } = page()
  const changes: boolean[] = []
  let atChange: Element | null = null
  const button = fpSwitch(doc, { label: 'Wi-Fi only', onChange: (on) => {
    atChange = doc.activeElement
    changes.push(on)
  } })
  const el = fake(button)
  assert.equal(el.getAttribute('role'), 'switch')
  assert.equal(el.getAttribute('aria-label'), 'Wi-Fi only')
  assert.equal(el.getAttribute('aria-checked'), 'false')
  assert.equal(el.querySelector('.fp-switch-thumb')?.getAttribute('aria-hidden'), 'true')
  click(button)
  assert.equal(atChange, button, 'a switch can be identified before its row redraws')
  assert.equal(el.getAttribute('aria-checked'), 'true')
  assert.ok(el.classList.contains('is-on'))
  assert.deepEqual(changes, [true])

  setSwitchBusy(button, true)
  assert.equal(el.getAttribute('aria-busy'), 'true')
  click(button)
  assert.deepEqual(changes, [true])
  setSwitchBusy(button, false)
  assert.equal(el.getAttribute('aria-busy'), null)

  const reason = fake(doc.createElement('p'))
  setSwitchLocked(button, true, reason as unknown as HTMLElement)
  assert.equal(el.getAttribute('aria-disabled'), 'true')
  assert.ok(reason.id)
  assert.equal(el.getAttribute('aria-describedby'), reason.id)
  click(button)
  assert.deepEqual(changes, [true])
  setSwitchLocked(button, false)
  assert.equal(el.getAttribute('aria-disabled'), null)
  assert.equal(el.getAttribute('aria-describedby'), null)
  click(button)
  assert.deepEqual(changes, [true, false])
})

test('a field is labelled and described, and an error goes first in its description', () => {
  const { doc } = page()
  const field = fpField(doc, { label: 'Hub address', value: 'hub.local', prefix: 'https://', help: 'Shown on the Hub', inputMode: 'url', autocomplete: 'off' })
  const input = fake(field.input)
  const label = fake(field.element).querySelector('label')!
  assert.equal(label.getAttribute('for'), input.id)
  assert.equal(input.className, 'fp-input-el')
  assert.equal(input.value, 'hub.local')
  assert.equal(input.getAttribute('inputmode'), 'url')
  assert.equal(fake(field.element).querySelector('.fp-input-prefix')?.getAttribute('aria-hidden'), 'true')
  const help = fake(field.element).querySelector('.fp-field-help')!
  assert.equal(input.getAttribute('aria-describedby'), help.id)

  setFieldError(doc, field, 'That address did not answer')
  const error = fake(field.element).querySelector('.fp-field-error')!
  assert.deepEqual(icons(error), ['circle-alert'])
  assert.equal(error.querySelector('svg')?.getAttribute('width'), '16')
  assert.equal(error.textContent, 'That address did not answer')
  assert.ok(fake(field.element).querySelector('.fp-input')?.classList.contains('is-error'))
  assert.equal(input.getAttribute('aria-invalid'), 'true')
  assert.equal(input.getAttribute('aria-describedby'), `${error.id} ${help.id}`)
  setFieldError(doc, field, 'Type the full address')
  assert.equal(fake(field.element).querySelectorAll('.fp-field-error').length, 1)
  assert.equal(error.textContent, 'Type the full address')

  setFieldError(doc, field, null)
  assert.equal(fake(field.element).querySelector('.fp-field-error'), null)
  assert.equal(input.getAttribute('aria-invalid'), null)
  assert.equal(input.getAttribute('aria-describedby'), help.id)
})

test('the segmented control is a radio group: one Tab stop, arrows move the choice and skip what isn\'t there', () => {
  const { fakeDoc, doc } = page()
  const chosen: number[] = []
  const group = fake(fpSegmented(doc, {
    label: 'Show',
    options: [{ label: 'Rooms' }, { label: 'Things' }, { label: 'Layers', unavailable: true }, { label: 'Notes' }],
    selected: 0,
    onChange: (index) => chosen.push(index),
  }))
  // On the page, as a browser only moves focus to what is on it.
  fakeDoc.body.append(group)
  const items = group.children
  const checked = () => items.map((item) => item.getAttribute('aria-checked'))
  const stops = () => items.map((item) => item.tabIndex)
  assert.equal(group.getAttribute('role'), 'radiogroup')
  assert.equal(group.getAttribute('aria-label'), 'Show')
  assert.deepEqual(items.map((item) => item.getAttribute('role')), ['radio', 'radio', 'radio', 'radio'])
  assert.deepEqual(checked(), ['true', 'false', 'false', 'false'])
  assert.deepEqual(stops(), [0, -1, -1, -1])
  assert.equal(items[2]!.getAttribute('aria-disabled'), 'true')

  click(items[1])
  assert.deepEqual(checked(), ['false', 'true', 'false', 'false'])
  assert.ok(items[1]!.classList.contains('is-on'))
  click(items[2])
  click(items[1])
  assert.deepEqual(chosen, [1], 'neither the missing segment nor the one already chosen counts')

  const key = (name: string) => {
    const event = new FakeEvent('keydown', { bubbles: true, key: name })
    items[0]!.dispatchEvent(event)
    return event.defaultPrevented
  }
  assert.equal(key('ArrowRight'), true)
  assert.deepEqual(checked(), ['false', 'false', 'false', 'true'], 'past the missing one')
  assert.equal(doc.activeElement, items[3])
  key('ArrowRight')
  assert.deepEqual(checked(), ['true', 'false', 'false', 'false'], 'wraps')
  key('ArrowLeft')
  assert.deepEqual(stops(), [-1, -1, -1, 0])
  key('Home')
  assert.deepEqual(checked(), ['true', 'false', 'false', 'false'])
  key('End')
  assert.deepEqual(checked(), ['false', 'false', 'false', 'true'])
  assert.equal(key('Tab'), false, 'Tab leaves the group')
  assert.deepEqual(chosen, [1, 3, 0, 3, 0, 3])
})

// ── notices ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('the primer, the empty state and the error card hold their words and icons', () => {
  const { doc } = page()
  const primer = fake(fpPrimer(doc, { text: 'Your phone asks to use the camera next.' }))
  assert.equal(primer.textContent, 'Your phone asks to use the camera next.')
  assert.deepEqual(icons(primer), ['camera'])

  const empty = fake(fpEmpty(doc, { icon: 'footprints', what: 'No notes yet.', nudge: 'Notes are for you and the people you share Home with.', action: fpButton(doc, { label: 'Add a note' }) }))
  assert.equal(empty.querySelector('svg')?.getAttribute('width'), '24')
  assert.equal(empty.querySelector('.fp-empty-what')?.textContent, 'No notes yet.')
  assert.ok(empty.querySelector('.fp-empty-nudge'))
  assert.equal(empty.querySelectorAll('button').length, 1)

  const actions = ['Try again', 'Keep on phone', 'Third'].map((label) => fpButton(doc, { label }))
  const card = fake(fpErrorCard(doc, { message: 'beta-red didn\'t take the scan.', note: 'Photos and things stay on this phone.', actions }))
  assert.equal(card.className, 'fp-error')
  assert.equal(card.getAttribute('role'), 'alert')
  assert.deepEqual(icons(card).slice(0, 1), ['circle-alert'])
  assert.equal(card.querySelector('.fp-error-msg')?.textContent, 'beta-red didn\'t take the scan.')
  assert.equal(card.querySelectorAll('.fp-error-actions > button').length, 2, 'two actions at most')

  const banner = fake(fpErrorCard(doc, { message: 'You\'re offline.', banner: true, tone: 'neutral' }))
  assert.deepEqual(banner.className.split(' '), ['fp-error', 'is-banner', 'is-neutral'])
  assert.equal(banner.getAttribute('role'), 'status')
  assert.deepEqual(icons(banner), ['info'])
  assert.deepEqual(icons(fpErrorCard(doc, { message: 'Storage almost full', tone: 'warn' })), ['triangle-alert'])
})

// ── sheet ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function openTestSheet(p: ReturnType<typeof page>, options: Partial<SheetOptions> = {}) {
  const opener = p.doc.createElement('button')
  p.doc.body.append(opener)
  opener.focus()
  const sheet = openSheet(p.doc, { title: 'Send scan', body: ['The scan goes to your Hub.'], ...options }, p.stack)
  return { opener, sheet, dialog: fake(sheet.element) }
}

test('a sheet is a modal dialog named by its title, with Close only when nothing is pinned', () => {
  const p = page()
  const { dialog } = openTestSheet(p)
  assert.equal(dialog.localName, 'dialog')
  assert.ok(dialog.open)
  assert.ok(dialog.isConnected)
  const title = dialog.querySelector('.fp-sheet-title')!
  assert.equal(title.localName, 'h2')
  assert.equal(title.textContent, 'Send scan')
  assert.equal(dialog.getAttribute('aria-labelledby'), title.id)
  assert.equal(p.doc.activeElement, title, 'focus goes to the title')
  assert.equal(dialog.querySelector('.fp-sheet-grab')?.getAttribute('aria-hidden'), 'true')
  assert.equal(dialog.querySelector('.fp-sheet-close')?.textContent, 'Close')
  assert.equal(dialog.querySelector('.fp-sheet-actions'), null)
  assert.ok(fake(p.doc.documentElement).style.getPropertyValue('--vv-h'), 'the visible height is published for its max height')

  const pinned = fake(openSheet(p.doc, { title: 'Send', body: [], actions: [fpButton(p.doc, { label: 'Send', kind: 'primary' })], full: true }, p.stack).element)
  assert.equal(pinned.querySelector('.fp-sheet-close'), null)
  assert.equal(pinned.querySelector('.fp-sheet-actions')?.textContent, 'Send')
  assert.ok(pinned.classList.contains('is-full'))
})

test('Close closes the sheet at once, gives focus back and takes its history entry off without a Back', () => {
  const p = page()
  let closed = 0
  const { opener, sheet, dialog } = openTestSheet(p, { onClose: () => { closed += 1 } })
  assert.equal(p.history.depth, 1)
  assert.equal(p.stack.depth, 1)
  click(dialog.querySelector('.fp-sheet-close'))
  assert.equal(closed, 1)
  assert.equal(sheet.open, false)
  assert.ok(dialog.classList.contains('is-closing'), 'it falls before it goes')
  assert.ok(dialog.isConnected)
  p.clock.tick(SHEET_LEAVE_MS)
  assert.equal(dialog.isConnected, false)
  assert.equal(p.doc.activeElement, opener)
  p.history.flush()
  assert.equal(p.history.depth, 0)
  assert.equal(closed, 1)
})

test('the falling animation ending takes the sheet off before the timer', () => {
  const p = page()
  const { sheet, dialog } = openTestSheet(p)
  sheet.close()
  dialog.dispatchEvent(new FakeEvent('animationend', { bubbles: true }))
  assert.equal(dialog.isConnected, false)
})

test('without a window the sheet leaves at once', () => {
  const p = page({ window: false })
  const { sheet, dialog } = openTestSheet(p)
  sheet.close()
  assert.equal(dialog.isConnected, false)
})

test('Back, Escape and the scrim each close the sheet through the history', () => {
  for (const how of ['back', 'escape', 'scrim'] as const) {
    const p = page()
    const { sheet, dialog } = openTestSheet(p)
    dialog.rect = { top: 600, left: 0, width: 411, height: 360 }
    if (how === 'back') p.history.back()
    if (how === 'escape') {
      const cancel = new FakeEvent('cancel')
      dialog.dispatchEvent(cancel)
      assert.ok(cancel.defaultPrevented, 'the dialog does not close itself')
    }
    if (how === 'scrim') {
      dialog.click({ clientX: 200, clientY: 700 })
      assert.ok(sheet.open, 'a tap inside the sheet does nothing')
      dialog.click({ clientX: 200, clientY: 300 })
    }
    assert.ok(sheet.open, `${how}: waits for the history`)
    p.history.flush()
    assert.equal(sheet.open, false, how)
    assert.equal(p.history.depth, 0)
    assert.equal(p.history.pendingTraversals, 0)
  }
})

test('a dialog the browser closed by itself is a Back; one that asks comes back up to ask', async () => {
  const p = page()
  const { sheet, dialog } = openTestSheet(p)
  dialog.close()
  p.history.flush()
  assert.equal(sheet.open, false)
  assert.equal(p.history.depth, 0)

  const q = page()
  let asked = 0
  const asking = openTestSheet(q, { ask: () => { asked += 1; return false } })
  asking.dialog.close()
  assert.ok(asking.dialog.open, 'up again')
  q.history.flush()
  await settle()
  assert.equal(asked, 1)
  assert.equal(asking.sheet.open, true)
  assert.equal(q.history.depth, 1)
})

test('Back closes only the top sheet', () => {
  const p = page()
  const lower = openTestSheet(p)
  const upper = openTestSheet(p)
  assert.equal(p.history.depth, 2)
  p.history.back()
  p.history.flush()
  assert.equal(upper.sheet.open, false)
  assert.equal(lower.sheet.open, true)
  assert.equal(p.history.depth, 1)
})

test('a sheet that asks stays open on a no and closes on a yes', async () => {
  const p = page()
  const answers = [false, true]
  let asked = 0
  const { sheet } = openTestSheet(p, { ask: () => { asked += 1; return answers.shift()! } })
  p.history.back()
  p.history.flush()
  await settle()
  assert.equal(asked, 1)
  assert.equal(sheet.open, true)
  assert.equal(p.history.depth, 1, 'its entry is back')
  p.history.back()
  p.history.flush()
  await settle()
  p.history.flush()
  assert.equal(asked, 2)
  assert.equal(sheet.open, false)
  assert.equal(p.history.depth, 0)
})

test('a busy sheet says so', () => {
  const p = page()
  const { sheet, dialog } = openTestSheet(p)
  setSheetBusy(sheet, true)
  assert.equal(dialog.getAttribute('aria-busy'), 'true')
  setSheetBusy(sheet, false)
  assert.equal(dialog.getAttribute('aria-busy'), null)
})

// ── confirm sheet ─────────────────────────────────────────────────────────────────────────────────────────────────

function openConfirm(p: ReturnType<typeof page>) {
  const answer = confirmSheet(p.doc, {
    title: 'Delete Living room?',
    body: 'Its 2 scans with their photos and its 18 things are deleted from beta-red. This can\'t be undone.',
    action: 'Delete room',
  }, p.stack)
  const dialog = fake(p.fakeDoc.querySelector('dialog.fp-confirm'))
  const [danger, keep] = dialog.querySelectorAll('.fp-sheet-actions > button')
  return { answer, dialog, danger: danger!, keep: keep! }
}

test('the confirm sheet is an alert dialog that names the action, with focus on Keep it', () => {
  const p = page()
  const { dialog, danger, keep } = openConfirm(p)
  assert.equal(dialog.getAttribute('role'), 'alertdialog')
  const body = dialog.querySelector('.fp-confirm-body')!
  assert.equal(dialog.getAttribute('aria-describedby'), body.id)
  assert.equal(dialog.querySelector('.fp-sheet-title')?.textContent, 'Delete Living room?')
  assert.deepEqual(danger.className.split(' '), ['fp-btn', 'is-danger', 'is-block'])
  assert.equal(danger.textContent, 'Delete room')
  assert.deepEqual(keep.className.split(' '), ['fp-btn', 'is-secondary', 'is-block'])
  assert.equal(keep.textContent, 'Keep it')
  assert.equal(p.doc.activeElement, keep, 'focus starts on Keep it')
  assert.equal(dialog.querySelector('.fp-sheet-close'), null)
})

test('the confirm sheet says what else stays after its body, in the text that describes it', () => {
  const p = page()
  void confirmSheet(p.doc, { title: 'Discard this scan?', body: 'The walk goes.', action: 'Discard scan', also: 'A copy stays.' }, p.stack)
  const dialog = fake(p.fakeDoc.querySelector('dialog.fp-confirm'))
  const body = dialog.querySelector('.fp-confirm-body')!
  assert.equal(body.textContent, 'The walk goes. A copy stays.')
  assert.equal(dialog.getAttribute('aria-describedby'), body.id)
})

test('the confirm sheet answers yes only for its action', async () => {
  for (const [how, expected] of [['action', true], ['keep', false], ['back', false]] as const) {
    const p = page()
    const { answer, danger, keep } = openConfirm(p)
    if (how === 'action') click(danger)
    if (how === 'keep') click(keep)
    if (how === 'back') p.history.back()
    p.history.flush()
    assert.equal(await answer, expected, how)
    assert.equal(p.history.depth, 0, how)
    assert.equal(p.stack.depth, 0, how)
  }
})

// ── toast ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function toastClock(clock: FakeClock): ToastClock {
  return { setTimeout: (run, ms) => clock.setTimeout(run, ms), clearTimeout: (id) => clock.clearTimeout(id), now: () => clock.now }
}

test('a toast shows in the one polite live region with its type\'s icon, and goes after 4 s', () => {
  const p = page()
  const clock = new FakeClock()
  const handle = showToast(p.doc, { message: 'Connected to beta-red', kind: 'ok' }, toastClock(clock))
  const host = fake(p.fakeDoc.querySelector('.fp-toast-host'))
  assert.equal(host.getAttribute('role'), 'status')
  assert.equal(host.getAttribute('aria-live'), 'polite')
  const toast = fake(handle.element)
  assert.equal(toast.parentNode, host)
  assert.equal(toast.className, 'fp-toast is-ok')
  assert.equal(toast.getAttribute('popover'), 'manual')
  assert.ok(toast.popoverShown, 'in the top layer, over any open sheet')
  assert.deepEqual(icons(toast), ['circle-check'])
  assert.equal(toast.querySelector('.fp-toast-msg')?.textContent, 'Connected to beta-red')
  clock.tick(TOAST_MS - 1)
  assert.ok(toast.isConnected)
  clock.tick(1)
  assert.equal(toast.isConnected, false)
  assert.equal(toast.popoverShown, false)
  assert.ok(host.isConnected, 'the live region stays')

  const kinds = { info: 'info', warn: 'triangle-alert', err: 'circle-alert', plain: 'info' } as const
  for (const [kind, icon] of Object.entries(kinds)) {
    assert.deepEqual(icons(showToast(p.doc, { message: 'x', kind: kind as keyof typeof kinds }, toastClock(clock)).element), [icon])
  }
  assert.equal(p.fakeDoc.querySelectorAll('.fp-toast-host').length, 1)
})

test('a toast with an action stays 8 s, and the action runs once and closes it', () => {
  const p = page()
  const clock = new FakeClock()
  let undone = 0
  const handle = showToast(p.doc, { message: 'Cabinet removed.', icon: 'trash-2', action: { label: 'Undo', run: () => { undone += 1 } } }, toastClock(clock))
  const toast = fake(handle.element)
  assert.deepEqual(icons(toast), ['trash-2'])
  clock.tick(TOAST_MS)
  assert.ok(toast.isConnected)
  clock.tick(TOAST_WITH_ACTION_MS - TOAST_MS - 1)
  assert.ok(toast.isConnected)
  const undo = toast.querySelector('button')!
  assert.equal(undo.textContent, 'Undo')
  click(undo)
  assert.equal(undone, 1)
  assert.equal(toast.isConnected, false)
  assert.equal(clock.pending, 0)
})

test('the toast\'s clock stops while it is touched or focused, and runs on with the time left', () => {
  const p = page()
  const clock = new FakeClock()
  const toast = fake(showToast(p.doc, { message: 'Link copied' }, toastClock(clock)).element)
  clock.tick(3000)
  toast.dispatchEvent(new FakeEvent('pointerdown'))
  clock.tick(60_000)
  assert.ok(toast.isConnected, 'held')
  toast.dispatchEvent(new FakeEvent('focusin'))
  toast.dispatchEvent(new FakeEvent('pointerup'))
  clock.tick(60_000)
  assert.ok(toast.isConnected, 'still focused')
  toast.dispatchEvent(new FakeEvent('focusout'))
  clock.tick(TOAST_MS - 3000 - 1)
  assert.ok(toast.isConnected)
  clock.tick(1)
  assert.equal(toast.isConnected, false)
})

test('a toast for something still going on has no clock, and goes when it is taken away or its action is pressed', () => {
  const p = page()
  const clock = new FakeClock()
  let stopped = 0
  const preparing = { message: 'Preparing file…', stays: true, action: { label: 'Cancel', run: () => { stopped += 1 } } }
  const first = showToast(p.doc, preparing, toastClock(clock))
  for (const type of ['pointerdown', 'pointerup', 'focusin', 'focusout']) fake(first.element).dispatchEvent(new FakeEvent(type))
  clock.tick(60 * 60_000)
  assert.ok(first.element.isConnected)
  first.dismiss()
  assert.equal(first.element.isConnected, false)
  assert.equal(stopped, 0)
  const second = fake(showToast(p.doc, preparing, toastClock(clock)).element)
  second.querySelector('button')!.click()
  assert.deepEqual([second.isConnected, stopped], [false, 1])
})

test('one toast at a time: a new one replaces the one showing', () => {
  const p = page()
  const clock = new FakeClock()
  const first = fake(showToast(p.doc, { message: 'Saved.' }, toastClock(clock)).element)
  const second = fake(showToast(p.doc, { message: 'Link copied' }, toastClock(clock)).element)
  assert.equal(first.isConnected, false)
  assert.ok(second.isConnected)
  assert.equal(p.fakeDoc.querySelectorAll('.fp-toast').length, 1)
  assert.equal(clock.pending, 1)
})

test('over an open sheet the toast is inside it, so its Undo takes the tap and it goes back to the page when the sheet closes', () => {
  const p = page()
  const clock = p.clock
  const { sheet, dialog } = openTestSheet(p)
  let undone = 0
  const gone: boolean[] = []
  const handle = showToast(p.doc, {
    message: 'Lamp removed.', icon: 'trash-2', action: { label: 'Undo', run: () => { undone += 1 } }, onDismiss: (acted) => gone.push(acted),
  }, toastClock(clock))
  const toast = fake(handle.element)
  // A modal dialog makes everything outside it inert: a toast in the page's live region would be drawn but not tapped.
  assert.equal(toast.closest('dialog'), dialog)
  assert.equal(attr(toast.parentNode, 'role'), 'status')
  assert.equal(attr(toast.parentNode, 'aria-live'), 'polite')
  assert.ok(toast.popoverShown, 'still in the top layer')
  clock.tick(3000)
  sheet.close()
  // While the sheet slides away it is still the modal dialog. The toast stays in it.
  assert.equal(toast.closest('dialog'), dialog)
  clock.tick(SHEET_LEAVE_MS)
  assert.equal(dialog.isConnected, false)
  assert.ok(toast.isConnected, 'the toast outlives its sheet')
  assert.equal(toast.closest('dialog'), null)
  assert.equal(toast.parentNode?.parentNode, p.fakeDoc.body)
  assert.ok(toast.popoverShown)
  assert.equal(p.fakeDoc.querySelectorAll('.fp-toast-host').length, 1)
  assert.deepEqual(gone, [])
  toast.querySelector('button')!.click()
  assert.equal(undone, 1)
  assert.deepEqual(gone, [true])
})

test('a toast over two open sheets goes in the top one, then the one under it and leaves no empty live region', () => {
  const p = page()
  const under = openTestSheet(p)
  const over = openTestSheet(p, { title: 'Rename' })
  const handle = showToast(p.doc, { message: 'Cabinet removed.' }, toastClock(p.clock))
  const toast = fake(handle.element)
  assert.equal(toast.closest('dialog'), over.dialog)
  over.sheet.close()
  p.clock.tick(SHEET_LEAVE_MS)
  assert.equal(toast.closest('dialog'), under.dialog)
  handle.dismiss()
  assert.equal(p.fakeDoc.querySelectorAll('.fp-toast-host').length, 0)
  under.sheet.close()
  p.clock.tick(SHEET_LEAVE_MS)
  assert.equal(p.fakeDoc.querySelectorAll('.fp-toast-host').length, 0)
})

test('a focused toast that moves with its closing sheet runs its clock again once focus has gone', () => {
  const p = page()
  const { opener, sheet } = openTestSheet(p)
  const gone: boolean[] = []
  const handle = showToast(p.doc, {
    message: 'Lamp removed.', action: { label: 'Undo', run: () => {} }, onDismiss: (acted) => gone.push(acted),
  }, toastClock(p.clock))
  const toast = fake(handle.element)
  p.clock.tick(3000)
  toast.querySelector('button')!.focus()
  // Nothing to give focus back to, so it leaves with the toast and no focusout, as in Firefox.
  opener.remove()
  sheet.close()
  p.clock.tick(SHEET_LEAVE_MS)
  assert.ok(toast.isConnected)
  assert.notEqual(p.fakeDoc.activeElement, toast.querySelector('button'))
  p.clock.tick(TOAST_WITH_ACTION_MS - 3000 - 1)
  assert.ok(toast.isConnected)
  p.clock.tick(1)
  assert.equal(toast.isConnected, false)
  assert.deepEqual(gone, [false])
})

test('a toast that moves after its sheet closes stays on screen when the block it sat above has gone', () => {
  const p = page()
  const panel = p.doc.createElement('div')
  fake(panel).rect = { top: 760, left: 0, width: 411, height: 200 }
  p.doc.body.append(panel)
  const { sheet } = openTestSheet(p)
  const toast = fake(showToast(p.doc, { message: 'Storage nearly full', kind: 'warn', above: panel }, toastClock(p.clock)).element)
  assert.equal(toast.style.getPropertyValue('--fp-toast-over'), '200px')
  // Leaving the camera hides its panel as the sheet over it closes. Measured now it would put the toast above the window.
  fake(panel).rect = null
  sheet.close()
  p.clock.tick(SHEET_LEAVE_MS)
  assert.equal(toast.closest('dialog'), null)
  assert.equal(toast.style.getPropertyValue('--fp-toast-over'), '', 'the bottom inset')
})

test('a toast sits 12 px above the open sheet\'s pinned actions, or the page\'s pinned block', () => {
  const p = page()
  const clock = toastClock(new FakeClock())
  const pinned = p.doc.createElement('div')
  pinned.className = 'fp-pinned'
  fake(pinned).rect = { top: 883, left: 0, width: 411, height: 77 }
  p.doc.body.append(pinned)
  const overPage = fake(showToast(p.doc, { message: 'Saved.' }, clock).element)
  assert.equal(overPage.style.getPropertyValue('--fp-toast-over'), '77px')

  const { dialog } = openTestSheet(p, { actions: [fpButton(p.doc, { label: 'Send', kind: 'primary' })] })
  const actions = fake(dialog.querySelector('.fp-sheet-actions'))
  dialog.rect = { top: 600, left: 0, width: 411, height: 360 }
  actions.rect = { top: 880, left: 0, width: 411, height: 80 }
  const overSheet = fake(showToast(p.doc, { message: 'Link copied' }, clock).element)
  assert.equal(overSheet.style.getPropertyValue('--fp-toast-over'), '80px')
  // Still sliding in, 300 px below where it comes to rest: the toast goes where the actions will be.
  dialog.rect = { top: 900, left: 0, width: 411, height: 360 }
  actions.rect = { top: 1180, left: 0, width: 411, height: 80 }
  const overSliding = fake(showToast(p.doc, { message: 'Link copied' }, clock).element)
  assert.equal(overSliding.style.getPropertyValue('--fp-toast-over'), '80px')

  const named = p.doc.createElement('div')
  fake(named).rect = { top: 700, left: 0, width: 136, height: 136 }
  const overNamed = fake(showToast(p.doc, { message: 'Saved.', above: named }, clock).element)
  assert.equal(overNamed.style.getPropertyValue('--fp-toast-over'), '260px')

  const bare = page()
  const alone = fake(showToast(bare.doc, { message: 'Saved.' }, clock).element)
  assert.equal(alone.style.getPropertyValue('--fp-toast-over'), '', 'the bottom inset only')
})

// ── back stack ────────────────────────────────────────────────────────────────────────────────────────────────────

function layers(stack: BackStack, history: FakeHistory, count: number) {
  const closed: string[] = []
  const handles = Array.from({ length: count }, (_, at) => stack.push({ close: () => closed.push(`L${at}`) }))
  assert.equal(history.depth, count)
  return { closed, handles }
}

test('with nothing open, Back is left alone', () => {
  const p = page()
  p.stack.back()
  assert.equal(p.history.pendingTraversals, 0)
  assert.equal(p.history.entries.length, 1)
})

// Chromium passes over a history entry added with no touch, so the WebView can't go back from a layer that opened by itself.
test("Android's Back closes the top layer even where the WebView says it can't go back", () => {
  const p = page()
  let press: ((event: { canGoBack?: boolean }) => void) | undefined
  handleBackButton(p.stack, p.history, { addListener: (event, listener) => {
    assert.equal(event, 'backButton')
    press = listener
  } })
  assert.ok(press)
  const { closed } = layers(p.stack, p.history, 2)
  press({ canGoBack: false })
  p.history.flush()
  assert.deepEqual(closed, ['L1'])
  press({ canGoBack: true })
  p.history.flush()
  assert.deepEqual(closed, ['L1', 'L0'])
})

test("with nothing open, Android's Back goes back where the WebView can and leaves the app where it can't", () => {
  const p = page()
  let press: ((event: { canGoBack?: boolean }) => void) | undefined
  let left = 0
  handleBackButton(p.stack, p.history, { addListener: (_event, listener) => { press = listener }, minimizeApp: async () => { left += 1 } })
  press?.({ canGoBack: false })
  assert.equal(p.history.pendingTraversals, 0)
  assert.equal(left, 1, 'the app goes to the background and keeps running')
  press?.({ canGoBack: true })
  assert.equal(p.history.pendingTraversals, 1)
  assert.equal(left, 1)
  p.history.flush()
  // Never with a layer open, whether or not it lets Back close it.
  p.stack.push({ close: () => {}, ask: () => false })
  press?.({ canGoBack: false })
  p.history.flush()
  assert.equal(p.stack.depth, 1)
  assert.equal(left, 1)
  // An app plugin that can't, or won't, leaves the page as it is.
  handleBackButton(page().stack, p.history, { addListener: (_event, listener) => { press = listener } })
  press?.({ canGoBack: false })
  // No App plugin: a browser, or an app with nothing to hand over.
  handleBackButton(p.stack, p.history, undefined)
})

test('two stacks on one page answer one press once: the page\'s own layer first, and the app is left only with both empty', () => {
  const p = page()
  const desk = innerBackStack({} as HTMLElement)
  const presses: Array<(event: { canGoBack?: boolean }) => void> = []
  let left = 0
  const app = { addListener: (_event: string, listener: (event: { canGoBack?: boolean }) => void) => { presses.push(listener) }, minimizeApp: async () => { left += 1 } }
  handleBackButton(desk, p.history, app)
  handleBackButton(p.stack, p.history, app)
  const press = () => { for (const listener of presses) listener({ canGoBack: false }); p.history.flush() }
  const closed: string[] = []
  desk.push({ close: () => closed.push('sheet') })
  p.stack.push({ close: () => closed.push('question') })
  press()
  assert.deepEqual([closed, left], [['question'], 0])
  press()
  assert.deepEqual([closed, left], [['question', 'sheet'], 0])
  press()
  assert.equal(left, 1)
})

test('each layer adds one entry for the same address, keeping what the state held', () => {
  const p = page()
  p.history.entries[0] = { route: 'home' }
  layers(p.stack, p.history, 2)
  assert.deepEqual(p.history.entries, [{ route: 'home' }, { route: 'home', fpDepth: 1 }, { route: 'home', fpDepth: 2 }])
})

test('dismissing a lower layer closes those above it too, in one step back', () => {
  const p = page()
  const { closed, handles } = layers(p.stack, p.history, 3)
  handles[1]!.dismiss()
  assert.deepEqual(closed, ['L2', 'L1'])
  assert.equal(handles[1]!.open, false)
  assert.equal(handles[0]!.open, true)
  assert.equal(p.history.pendingTraversals, 1)
  p.history.flush()
  assert.equal(p.history.depth, 1)
  assert.deepEqual(closed, ['L2', 'L1'], 'that step is not a Back')
  handles[1]!.dismiss()
  assert.equal(p.history.pendingTraversals, 0, 'a closed layer has nothing left to take off')
})

test('a layer opened while a dismissed one\'s entry is on its way adds its entry after it', () => {
  const p = page()
  const { closed, handles } = layers(p.stack, p.history, 1)
  handles[0]!.dismiss()
  const next = p.stack.push({ close: () => closed.push('next') })
  assert.equal(p.history.depth, 1, 'not yet: the step back would take it')
  p.history.flush()
  assert.equal(p.history.depth, 1)
  assert.equal(next.open, true)
  p.history.back()
  p.history.flush()
  assert.deepEqual(closed, ['L0', 'next'])
  assert.equal(p.history.depth, 0)
})

test('a layer opened and dismissed while waiting never touches the history', () => {
  const p = page()
  const { handles } = layers(p.stack, p.history, 1)
  handles[0]!.dismiss()
  p.stack.push({ close: () => {} }).dismiss()
  assert.equal(p.history.pendingTraversals, 1)
  p.history.flush()
  assert.equal(p.history.depth, 0)
  assert.equal(p.history.entries.length, 2, 'nothing was added after the first entry')
})

test('Back two levels at once closes both layers', () => {
  const p = page()
  const { closed } = layers(p.stack, p.history, 3)
  p.history.go(-2)
  p.history.flush()
  assert.deepEqual(closed, ['L2', 'L1'])
  assert.equal(p.stack.depth, 1)
})

test('a page reloaded on a sheet\'s entry counts its layers from there, so Back still closes the next sheet', () => {
  // On the Fold7 the app reloads after a sign-in; with a sheet open, the page comes back on that sheet's entry.
  const history = new FakeHistory()
  history.entries[0] = { route: 'home' }
  history.pushState({ route: 'home', fpDepth: 1 }, '')
  const stack = createBackStack(history, history)
  const closed: string[] = []
  const sheet = stack.push({ close: () => closed.push('sheet') })
  assert.deepEqual(history.state, { route: 'home', fpDepth: 2 })
  history.back()
  history.flush()
  assert.deepEqual(closed, ['sheet'])
  assert.equal(sheet.open, false)
  history.back()
  history.flush()
  assert.equal(history.index, 0, 'Back past where the page loaded is left to the browser')
  assert.equal(history.pendingTraversals, 0)
  const again = stack.push({ close: () => closed.push('again') })
  assert.deepEqual(history.state, { route: 'home', fpDepth: 2 }, 'still counted from the load')
  history.go(-2)
  history.flush()
  assert.equal(again.open, false, 'a Back below the load closes every layer')
  assert.equal(stack.depth, 0)
})

test('Forward onto an entry whose layer closed steps straight back', () => {
  const p = page()
  const { closed } = layers(p.stack, p.history, 1)
  p.history.back()
  p.history.flush()
  assert.deepEqual(closed, ['L0'])
  p.history.forward()
  p.history.flush()
  assert.equal(p.history.depth, 0)
  assert.equal(p.stack.depth, 0)
})

test('Back while a layer is still asking asks only once', async () => {
  const p = page()
  let asked = 0
  let answer: (leave: boolean) => void = () => {}
  const layer = p.stack.push({ close: () => {}, ask: () => { asked += 1; return new Promise<boolean>((resolve) => { answer = resolve }) } })
  p.history.back()
  p.history.flush()
  p.history.back()
  p.history.flush()
  assert.equal(asked, 1)
  assert.equal(p.history.depth, 1)
  answer(true)
  await settle()
  p.history.flush()
  assert.equal(layer.open, false)
  assert.equal(p.history.depth, 0)
})

test('the question a layer asks can itself be a layer: Leave this scan? over the camera', async () => {
  const p = page()
  let cameraClosed = 0
  const camera = p.stack.push({
    close: () => { cameraClosed += 1 },
    ask: () => confirmSheet(p.doc, { title: 'Leave this scan?', body: 'Photos so far stay on this phone.', action: 'Leave' }, p.stack),
  })
  p.history.back()
  p.history.flush()
  await settle()
  assert.equal(p.history.depth, 2, 'the camera\'s entry, and the question\'s')
  const keep = fake(p.fakeDoc.querySelector('dialog.fp-confirm')).querySelectorAll('.fp-sheet-actions > button')[1]!
  click(keep)
  p.history.flush()
  await settle()
  assert.equal(camera.open, true)
  assert.equal(p.history.depth, 1)

  p.history.back()
  p.history.flush()
  await settle()
  const leave = fake(p.fakeDoc.querySelectorAll('dialog.fp-confirm:not(.is-closing)').at(-1)).querySelector('.fp-sheet-actions > button')!
  click(leave)
  await settle()
  p.history.flush()
  assert.equal(cameraClosed, 1)
  assert.equal(camera.open, false)
  assert.equal(p.history.depth, 0)
  assert.equal(p.stack.depth, 0)
})

// A page whose Back opens what it came from (Ask an AI opens Share again) must not do it when the editor clears its sheets.
test('a layer is told whether a Back closed it or something else did', async () => {
  const p = page()
  const closed: string[] = []
  const open = (name: string) => p.stack.push({ close: (reason: CloseReason) => closed.push(`${name} ${reason}`) })
  const share = open('share')
  open('code')
  p.stack.back()
  p.history.flush()
  open('links')
  share.dismiss()
  p.history.flush()
  assert.deepEqual(closed, ['code back', 'links closed', 'share closed'], 'Back, then a lower layer\'s Close under another')

  closed.length = 0
  open('share')
  const ask = open('ask')
  open('send')
  ask.dismiss('back')
  p.history.flush()
  assert.deepEqual(closed, ['send closed', 'ask back'], 'a layer\'s own Back is a Back for it alone')

  closed.length = 0
  open('ask')
  open('send')
  p.history.go(-2)
  p.history.flush()
  assert.deepEqual(closed, ['send closed', 'ask back'], 'Back past two layers goes back from the lower one')

  closed.length = 0
  open('ask')
  const cleared = p.stack.clear()
  p.history.flush()
  await cleared
  assert.deepEqual(closed, ['ask closed', 'share closed'], 'clear is no Back')
})

test('a page tells its onClose whether its Back closed it', () => {
  const p = page()
  const reasons: CloseReason[] = []
  const heading = () => p.doc.createElement('h1')
  const open = () => {
    const title = heading()
    return openPage(p.doc, { heading: title, body: [title], back: { label: 'Share' }, onClose: (reason) => reasons.push(reason) }, p.stack)
  }
  const first = open()
  click(fake(first.element).querySelector('.fp-bar-btn.is-back'))
  p.history.flush()
  open()
  p.stack.back()
  p.history.flush()
  open().close()
  p.history.flush()
  open()
  void p.stack.clear()
  p.history.flush()
  const root = heading()
  openPage(p.doc, { heading: root, body: [root], onClose: (reason) => reasons.push(reason) }, p.stack).close()
  assert.deepEqual(reasons, ['back', 'back', 'closed', 'closed', 'closed'])
})

test('the fake DOM\'s selectors match as a browser\'s do', () => {
  const doc = new FakeDocument()
  const outer = doc.createElement('div')
  outer.className = 'a'
  const inner = doc.createElement('dialog')
  inner.className = 'fp-sheet is-closing'
  inner.setAttribute('open', '')
  const child = doc.createElement('span')
  child.className = 'b'
  inner.append(child)
  outer.append(inner)
  doc.body.append(outer)
  const ids = (found: FakeElement[]) => found.map((element) => element.localName)
  assert.deepEqual(ids(doc.querySelectorAll('.fp-sheet[open]')), ['dialog'])
  assert.deepEqual(ids(doc.querySelectorAll('.fp-sheet[open]:not(.is-closing)')), [])
  assert.deepEqual(ids(doc.querySelectorAll('.a > dialog > .b, .a .b')), ['span'])
  assert.deepEqual(ids(doc.querySelectorAll('.a > .b')), [])
  assert.deepEqual(ids(inner.querySelectorAll('.a .b')), ['span'], 'ancestors outside the scope still count')
})
