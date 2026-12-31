/**
 * Settings (wave 29, docs/factory/29-footprint-redesign/0005): its words, what each row reads from the state it is
 * given, what the switches write and the server's report read as what it makes. The pages are drawn on the fake DOM
 * (tests/support/fake-dom.ts). tests/mock-footprint-settings.spec.ts walks the same in Chromium.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readServerStages } from '../../../src/shared/server-capabilities.ts'
import { SUGGEST_NEAREST_KEY } from '../../../src/shared/storage-keys.ts'
import type { ProvisioningStatus } from '../../../src/inference/model-provisioning.ts'
import { deviceModelSource, readDeviceModel, type DeviceModel } from '../../../src/ui/fp/device-model.ts'
import { openSettings, type SettingsHandlers, type SettingsServer, type SettingsView } from '../../../src/ui/fp/settings.ts'
import {
  deletePhotosBody,
  foundOnAccount,
  makesText,
  memoryNotReachableText,
  namingNotWorkingText,
  notAnsweringText,
  photosLine,
  scansOnPhone,
  signedInAs,
  waitingToSend,
} from '../../../src/ui/fp/settings-copy.ts'
import { memoryState, namingState, readSuggestNearest, saveSuggestNearest } from '../../../src/ui/fp/settings-screen.ts'
import { asDocument, fake, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

// ── The words ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('the Memory note promises no second try the server does not make', () => {
  // A send that can't reach Memory fails once, and nothing sends it again when Memory answers.
  assert.match(readFileSync(new URL('../../../server/memory_push.ts', import.meta.url), 'utf8'), /One attempt, whatever came of it/)
  const words = memoryNotReachableText('beta-red')
  assert.doesNotMatch(words, /waits|later|automatically/i)
  assert.match(words, /Send again from Share/)
})

test('the design\'s words, with the server\'s name in them', () => {
  assert.equal(notAnsweringText('beta-red'), 'beta-red isn\'t answering.')
  assert.equal(namingNotWorkingText('beta-red'), 'beta-red can\'t name things right now. Scans still save. Things get named once it works again.')
  assert.equal(memoryNotReachableText('beta-red'), 'beta-red can\'t reach Companion Memory right now. Sending won\'t work until it can. Send again from Share once Memory is back.')
  assert.equal(photosLine('beta-red'), 'Sends photos to beta-red while you walk, to build rooms in 3D.')
  assert.equal(scansOnPhone(1), 'Scans on this phone (1)')
  assert.equal(waitingToSend('beta-red'), 'Waiting to send to beta-red')
  assert.equal(signedInAs('you@example.com'), 'Signed in as you@example.com.')
  assert.equal(signedInAs(null), 'Signed in.')
})

test('Delete photos\' confirm counts the walks this phone remembers: the walk, the 12 walks', () => {
  assert.equal(
    deletePhotosBody(12, 'beta-red'),
    'This deletes the photos for 3D from the 12 walks this phone remembers sending to beta-red. The scans made from them '
      + 'are deleted too. That includes photos and scans still waiting on this phone. Walks this phone doesn\'t remember and walks from other phones aren\'t touched.',
  )
  assert.match(deletePhotosBody(1, 'beta-red'), /^This deletes the photos for 3D from the walk this phone remembers sending to beta-red\./)
})

test('Found on your account names the server and Companion Memory when the sign-in found them', () => {
  assert.equal(foundOnAccount('beta-red', true), 'Found on your account: beta-red and Companion Memory.')
  assert.equal(foundOnAccount('beta-red', false), 'Found on your account: beta-red.')
  assert.equal(foundOnAccount(null, true), 'Found on your account: Companion Memory.')
  assert.equal(foundOnAccount(null, false), null)
})

test('what the server makes, from the stages its report says are ready, then what isn\'t on it', () => {
  const all = { things: true, models: true, floorPlans: true, photoReal: true, deeper: true, deeperJob: 'panoptic-scan' as const, tripods: true }
  assert.equal(makesText(all, 'beta-red'), 'Makes things with photos, rough plans, 3D models, floor plans, photo-real 3D and deeper analysis.')
  assert.equal(
    makesText({ ...all, photoReal: false, deeper: false, deeperJob: null, tripods: true }, 'beta-red'),
    'Makes things with photos, rough plans, 3D models and floor plans. Not on beta-red: photo-real 3D and deeper analysis.',
  )
  assert.equal(
    makesText({ things: false, models: false, floorPlans: false, photoReal: false, deeper: false, deeperJob: null, tripods: true }, 'beta-red'),
    'Makes rough plans. Not on beta-red: 3D models, floor plans, photo-real 3D and deeper analysis.',
  )
})

test('the report\'s ready stages: naming, LingBot-Map, the floor plan, any splat trainer, a splat or panoptic analysis', () => {
  const report = (ready: string[]) => ({ pipelines: ['capture-inference', 'lingbot-map-reconstruct', 'floor-plan', 'splat-train-spirula', 'panoptic-scan']
    .map((id) => ({ id, status: ready.includes(id) ? 'ready' : 'missing' })) })
  assert.deepEqual(readServerStages(report(['capture-inference', 'lingbot-map-reconstruct', 'floor-plan'])), {
    things: true, models: true, floorPlans: true, photoReal: false, deeper: false, deeperJob: null, tripods: false,
  })
  assert.deepEqual(readServerStages(report(['splat-train-spirula', 'panoptic-scan'])), {
    things: false, models: false, floorPlans: false, photoReal: true, deeper: true, deeperJob: 'panoptic-scan', tripods: false,
  })
  assert.equal(readServerStages({ error: 'unauthorized' }), null)
  assert.equal(readServerStages(null), null)
})

// ── What each row reads ───────────────────────────────────────────────────────────────────────────────────────────

test('Companion Memory: Connected, Not reachable or Not connected; no answer, or one that wants a sign-in, has no row', () => {
  assert.equal(memoryState({ enabled: true, reachable: true }), 'connected')
  assert.equal(memoryState({ enabled: true }), 'connected', 'not probed yet')
  assert.equal(memoryState({ enabled: true, reachable: false }), 'not-reachable')
  assert.equal(memoryState({ enabled: false }), 'not-connected')
  assert.equal(memoryState(null), null)
  assert.equal(memoryState('signed-out'), null)
})

test('Naming things: Ready when the model is, Not working when it failed and no line while it loads', () => {
  assert.equal(namingState({ model: 'm', engineLoadState: 'ready' }), 'ready')
  assert.equal(namingState({ model: 'm', engineLoadState: 'failed' }), 'not-working')
  assert.equal(namingState({ model: 'm', engineLoadState: 'loading' }), null)
  assert.equal(namingState(null), null)
})

test('Suggest the nearest place is off until it is turned on. Off again removes the key', () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) },
  }
  assert.equal(readSuggestNearest(storage), false)
  saveSuggestNearest(true, storage)
  assert.equal(store.get(SUGGEST_NEAREST_KEY), '1')
  assert.equal(readSuggestNearest(storage), true)
  saveSuggestNearest(false, storage)
  assert.equal(store.has(SUGGEST_NEAREST_KEY), false)
  assert.equal(readSuggestNearest(null), false)
  assert.equal(readSuggestNearest({ getItem: () => { throw new Error('blocked') } }), false)
})

// ── The pages ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Settings opens as a page on the page's back stack, which is window.history's. */
function pageWithHistory() {
  const history = new FakeHistory()
  Object.assign(globalThis, {
    window: { history, addEventListener: history.addEventListener.bind(history), removeEventListener: () => {} },
  })
  return new FakeDocument()
}

const SERVER: SettingsServer = {
  name: 'beta-red',
  host: 'beta-red.capybara-ulmer.ts.net:18443',
  state: 'connected',
  naming: 'ready',
  makes: 'Makes things with photos, rough plans, 3D models and floor plans. Not on beta-red: photo-real 3D and deeper analysis.',
  version: '0.1.0',
  model: 'Ollama/qwen3-vl:4b',
  signIn: true,
  canChange: true,
}

const VIEW: SettingsView = {
  server: SERVER,
  account: { state: 'signed-in', account: 'you@example.com', server: 'beta-red', memory: true },
  memory: 'connected',
  photos: true,
  waiting: 0,
  location: { suggestNearest: false, lookUp: false, lookup: null },
  theme: 'system',
  version: '0.2.2',
  naming: null,
  profile: 'home',
  autoPhotos: true,
}

/** Handlers that note what was asked. */
function handlers(): { calls: string[], handlers: SettingsHandlers } {
  const calls: string[] = []
  const note = (name: string) => (...args: unknown[]) => { calls.push(args.length ? `${name}:${args.join(',')}` : name) }
  return {
    calls,
    handlers: {
      retry: note('retry'),
      changeServer: note('changeServer'),
      setUpServer: note('setUpServer'),
      signIn: note('signIn'),
      signOut: note('signOut'),
      setPhotos: note('setPhotos'),
      deletePhotos: note('deletePhotos'),
      openWaiting: note('openWaiting'),
      setSuggestNearest: note('setSuggestNearest'),
      setLookUp: note('setLookUp'),
      setTheme: note('setTheme'),
      setNaming: note('setNaming'),
      setProfile: note('setProfile'),
    downloadModel: note('downloadModel'),
    removeModel: note('removeModel'),
      help: note('help'),
      privacy: note('privacy'),
      accountDeletion: note('accountDeletion'),
      legal: note('legal'),
      openTool: note('openTool'),
      setAutoPhotos: note('setAutoPhotos'),
    },
  }
}

const text = (element: FakeElement | null | undefined) => element?.textContent.replace(/\s+/g, ' ').trim() ?? ''
/** The open page on top. */
const top = (doc: FakeDocument) => doc.body.querySelectorAll('.fp-page').at(-1)!
const rowTitled = (page: FakeElement, title: string) => page.querySelectorAll('.fp-row').find((row) => text(row.querySelector('.fp-row-title')) === title)

test('A31: Your server with its state, then Account, Memory and Photos for 3D, then the app\'s own rows', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  openSettings(asDocument(doc), VIEW, h)
  const page = top(doc)
  assert.equal(text(page.querySelector('.fp-topbar')), 'Home')
  assert.equal(text(page.querySelector('h1')), 'Settings')
  assert.equal(text(page.querySelector('h2')), 'Your server')
  const server = page.querySelector('.fp-set-server')!
  assert.equal(text(server.querySelector('.fp-row-title')), 'beta-red')
  assert.equal(text(server.querySelector('.fp-pill')), 'Connected')
  assert.equal(text(server.querySelector('.fp-row-meta')), 'Naming things: Ready')
  const lists = page.querySelectorAll('.fp-list')
  assert.deepEqual(lists[0]!.querySelectorAll('.fp-row-title').map(text), [
    'beta-red', 'Account', 'Companion Memory', 'Photos for 3D', 'Delete photos this phone sent',
  ])
  assert.equal(text(rowTitled(page, 'Companion Memory')?.querySelector('.fp-row-value')), 'Connected')
  assert.equal(page.querySelector('[role="switch"]')?.getAttribute('aria-checked'), 'true')
  assert.ok(rowTitled(page, 'Delete photos this phone sent')?.classList.contains('is-danger'), 'a red icon, Text words')
  assert.deepEqual(lists[1]!.querySelectorAll('.fp-row-title').map(text), [
    'Location', 'Appearance', 'Scan environment',
  ])
  assert.deepEqual(lists[2]!.querySelectorAll('.fp-row-title').map(text), [
    'Help and tips', 'Privacy policy', 'Legal notices', 'Other devices', 'About',
  ])
  for (const list of lists) for (const row of list.querySelectorAll('.fp-row')) {
    const icon = row.querySelector('.fp-row-lead')?.querySelector('svg')
    assert.equal(icon?.getAttribute('aria-hidden'), 'true', 'each settings row has a decorative leading icon')
  }
  assert.equal(text(rowTitled(page, 'Appearance')?.querySelector('.fp-row-value')), 'Match phone')
  assert.equal(rowTitled(page, 'Appearance')?.querySelectorAll('.fp-row-trail').length, 1, 'a value and a chevron')
  for (const title of ['Help and tips', 'Privacy policy', 'Legal notices']) rowTitled(page, title)!.click()
  rowTitled(page, 'Delete photos this phone sent')!.click()
  assert.deepEqual(calls, ['help', 'privacy', 'legal', 'deletePhotos'])
  rowTitled(page, 'Account')!.click()
  rowTitled(top(doc), 'Manage or delete account')!.click()
  assert.deepEqual(calls.at(-1), 'accountDeletion')
})

test('a server behind a login that wants a sign-in says so with Sign in, on Settings and on its own page', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  openSettings(asDocument(doc), { ...VIEW, server: { ...SERVER, state: 'sign-in', naming: null }, memory: null }, h)
  const server = top(doc).querySelector('.fp-set-server')!
  assert.equal(server.querySelector('.fp-pill'), null)
  assert.equal(text(server.querySelector('.fp-row-note')), 'beta-red asks you to sign in again.')
  assert.equal(rowTitled(top(doc), 'Try again'), undefined, 'asking again changes nothing')
  rowTitled(top(doc), 'Sign in')!.click()
  assert.deepEqual(calls, ['signIn'])
  server.click()
  assert.equal(text(top(doc).querySelector('.fp-set-problem')), 'beta-red asks you to sign in again.')
  top(doc).querySelectorAll('button').find((button) => text(button) === 'Sign in')!.click()
  assert.deepEqual(calls, ['signIn', 'signIn'])
})

test('the server\'s other states: not answering with Try again, Not working and No server yet', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  const settings = openSettings(asDocument(doc), { ...VIEW, server: { ...SERVER, state: 'not-answering' }, memory: null }, h)
  let page = top(doc)
  const server = page.querySelector('.fp-set-server')!
  assert.equal(text(server.querySelector('.fp-pill')), 'Not answering')
  assert.equal(text(server.querySelector('.fp-row-note')), 'beta-red isn\'t answering.')
  assert.equal(server.querySelector('.fp-row-meta'), null, 'nothing about naming from a server that doesn\'t answer')
  assert.equal(rowTitled(page, 'Companion Memory'), undefined)
  page.querySelectorAll('button').find((button) => text(button) === 'Try again')!.click()
  assert.deepEqual(calls, ['retry'])

  settings.update({ ...VIEW, server: { ...SERVER, naming: 'not-working' } })
  page = top(doc)
  assert.equal(text(page.querySelector('.fp-set-server .fp-row-meta')), 'Naming things: Not working')
  assert.equal(page.querySelectorAll('button').find((button) => text(button) === 'Try again'), undefined)

  settings.update({ ...VIEW, server: null, memory: null })
  page = top(doc)
  assert.deepEqual(page.querySelectorAll('.fp-list')[0]!.querySelectorAll('.fp-row-title').map(text), ['No server yet', 'Account'])
  rowTitled(page, 'No server yet')!.click()
  assert.deepEqual(calls, ['retry', 'changeServer'])
})

test('a site without a server: No server here, how to set one up and nothing that needs one', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  const naming = { where: 'server', device: true } as const
  const settings = openSettings(asDocument(doc), { ...VIEW, server: null, siteWithoutServer: true, memory: null, account: { state: 'hidden' }, naming, waiting: 0 }, h)
  let page = top(doc)
  const titles = () => page.querySelectorAll('.fp-list')[0]!.querySelectorAll('.fp-row-title').map(text)
  assert.deepEqual(titles(), ['No server here', 'How to set one up'], 'only status and setup are offered until there is a server')
  assert.ok(rowTitled(page, 'How to set one up')?.querySelector('.fp-row-lead'))
  assert.equal(text(rowTitled(page, 'No server here')?.querySelector('.fp-row-meta')), 'Scans stay on this phone and nothing gets named.')
  assert.equal(rowTitled(page, 'Where things get named'), undefined, 'a device\'s model comes from the server too')
  page.querySelectorAll('button').find((button) => text(button) === 'How to set one up')!.click()
  assert.deepEqual(calls, ['setUpServer'])

  settings.update({ ...VIEW, server: null, siteWithoutServer: true, memory: null, account: { state: 'hidden' }, naming, waiting: 2 })
  page = top(doc)
  assert.deepEqual(titles(), ['No server here', 'How to set one up', 'Scans on this phone (2)'])
  assert.doesNotMatch(text(rowTitled(page, 'Scans on this phone (2)')), /Waiting to send/, 'they are not going anywhere')
  rowTitled(page, 'Scans on this phone (2)')!.click()
  assert.deepEqual(calls, ['setUpServer', 'openWaiting'])
})

test('Memory not reachable takes a warning pill and says what waits; a waiting scan gets its row', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  openSettings(asDocument(doc), { ...VIEW, memory: 'not-reachable', waiting: 2, account: { state: 'hidden' } }, h)
  const page = top(doc)
  const memory = page.querySelector('.fp-set-memory')!
  assert.ok(memory.querySelector('.fp-pill')?.classList.contains('is-warning'))
  assert.equal(text(memory.querySelector('.fp-row-note')), 'beta-red can\'t reach Companion Memory right now. Sending won\'t work until it can. Send again from Share once Memory is back.')
  assert.equal(rowTitled(page, 'Account'), undefined, 'no account on a server with sign-in off')
  assert.ok(rowTitled(page, 'Manage or delete account'), 'management is still available without server sign-in')
  const waiting = rowTitled(page, 'Scans on this phone (2)')!
  assert.equal(text(waiting.querySelector('.fp-row-meta')), 'Waiting to send to beta-red')
  waiting.click()
  assert.deepEqual(calls, ['openWaiting'])
})

test('Photos for 3D\'s switch says what it does and keeps focus when the page is drawn again', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  const settings = openSettings(asDocument(doc), { ...VIEW, photos: false }, h)
  let toggle = top(doc).querySelector('[role="switch"]')!
  assert.equal(text(doc.getElementById(toggle.getAttribute('aria-labelledby')!)), 'Photos for 3D')
  assert.equal(text(doc.getElementById(toggle.getAttribute('aria-describedby')!)), 'Sends photos to beta-red while you walk, to build rooms in 3D.')
  toggle.focus()
  toggle.click()
  assert.deepEqual(calls, ['setPhotos:true'])
  settings.update({ ...VIEW, photos: true })
  toggle = top(doc).querySelector('[role="switch"]')!
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.equal(doc.activeElement, toggle, 'the new switch has focus')
})

test('the arrow keys on Appearance and Where things get named keep the focus on the choice as the page is drawn again', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  let view: SettingsView = { ...VIEW, naming: { where: 'server', device: true } }
  // As the screen does (settings-screen.ts): each choice is saved and the page drawn again at once.
  const settings = openSettings(asDocument(doc), view, {
    ...h,
    setTheme: (theme) => { h.setTheme(theme); view = { ...view, theme }; settings.update(view) },
    setNaming: (where) => { h.setNaming(where); view = { ...view, naming: { ...view.naming!, where } }; settings.update(view) },
  })
  const press = (key: string) => {
    ;(doc.activeElement as FakeElement).dispatchEvent(new FakeEvent('keydown', { bubbles: true, key }))
    doc.refocusIfGone()
  }
  /** What has the focus: the page itself, a control drawn over and gone, or a radio on the page and whether it is chosen. */
  const focus = () => {
    const active = doc.activeElement as FakeElement
    if (active === doc.body) return 'the page'
    if (!active.isConnected) return 'a control that is gone'
    return `${active.getAttribute('role')}: ${text(active)}${active.getAttribute('aria-checked') === 'true' ? ', chosen' : ''}`
  }

  rowTitled(top(doc), 'Appearance')!.click()
  top(doc).querySelectorAll('[role="radio"]')[0]!.focus()
  press('ArrowRight')
  assert.equal(focus(), 'radio: Light, chosen', 'the page drawn again has Light focused')
  press('ArrowRight')
  assert.equal(focus(), 'radio: Dark, chosen', 'a second press goes on to Dark')
  press('ArrowRight')
  assert.equal(focus(), 'radio: Match phone, chosen', 'and wraps')
  top(doc).querySelectorAll('[role="radio"]')[1]!.click()
  assert.equal(focus(), 'radio: Light, chosen', 'a tap keeps it there too')
  ;(top(doc).querySelector('.fp-topbar button') as FakeElement).click()

  rowTitled(top(doc), 'Where things get named')!.click()
  top(doc).querySelectorAll('[role="radio"]')[0]!.focus()
  press('ArrowRight')
  assert.equal(focus(), 'radio: On this device, chosen')
  press('ArrowLeft')
  assert.equal(focus(), 'radio: On beta-red, chosen')
  assert.deepEqual(calls, ['setTheme:light', 'setTheme:dark', 'setTheme:system', 'setTheme:light', 'setNaming:device', 'setNaming:server'])
})

test('Your server: host, state, naming, what it makes, Change server in an app and Details closed', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  openSettings(asDocument(doc), VIEW, h)
  top(doc).querySelector('.fp-set-server')!.click()
  const page = top(doc)
  assert.equal(text(page.querySelector('.fp-topbar')), 'Settings')
  assert.equal(text(page.querySelector('h1')), 'beta-red')
  assert.equal(text(page.querySelector('.fp-set-host')), 'beta-red.capybara-ulmer.ts.net:18443')
  assert.equal(text(page.querySelector('.fp-set-status')), 'Connected')
  assert.match(text(page), /Naming things: Ready/)
  assert.match(text(page), /Makes things with photos, rough plans, 3D models and floor plans\. Not on beta-red: photo-real 3D and deeper analysis\./)
  const details = page.querySelectorAll('button').find((button) => text(button) === 'Details')!
  assert.equal(details.getAttribute('aria-expanded'), 'false')
  const list = page.querySelector('.fp-set-details-list')!
  const shown = () => !(list as unknown as { hidden: boolean }).hidden
  assert.equal(shown(), false)
  details.click()
  assert.equal(shown(), true)
  assert.deepEqual(list.querySelectorAll('.fp-row').map((row) => [text(row.querySelector('.fp-row-title')), text(row.querySelector('.fp-row-value'))]), [
    ['Version', '0.1.0'],
    ['Model', 'Ollama/qwen3-vl:4b'],
    ['Sign-in', 'On'],
  ])
  page.querySelectorAll('button').find((button) => text(button) === 'Change server')!.click()
  assert.deepEqual(calls, ['changeServer'])
})

test('Account: signed in with what it found and Sign out; signed out with the line and Sign in', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  const settings = openSettings(asDocument(doc), VIEW, h)
  rowTitled(top(doc), 'Account')!.click()
  let page = top(doc)
  assert.equal(text(page.querySelector('h1')), 'Companion Account')
  assert.deepEqual(page.querySelectorAll('p').map(text), ['Signed in as you@example.com.', 'Found on your account: beta-red and Companion Memory.'])
  page.querySelectorAll('button').find((button) => text(button) === 'Sign out')!.click()
  settings.update({ ...VIEW, account: { state: 'signed-out' } })
  page = top(doc)
  assert.deepEqual(page.querySelectorAll('p').map(text), ['Finds your server and Companion Memory on your account.'])
  page.querySelectorAll('button').find((button) => text(button) === 'Sign in with Companion Account')!.click()
  assert.deepEqual(calls, ['signOut', 'signIn'])
})

test('Account keeps access to waiting scans and management through a sign-in state change', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  const settings = openSettings(asDocument(doc), { ...VIEW, waiting: 2 }, h)
  rowTitled(top(doc), 'Account')!.click()
  const page = top(doc)
  rowTitled(page, 'Scans on this phone (2)')!.click()
  assert.deepEqual(calls, ['openWaiting'])
  settings.update({ ...VIEW, account: { state: 'hidden' } })
  assert.equal(rowTitled(page, 'Scans on this phone (2)'), undefined)
  assert.doesNotMatch(text(page), /Signed in as|Sign in with Companion Account|Sign out/)
  rowTitled(page, 'Manage or delete account')!.click()
  assert.deepEqual(calls, ['openWaiting', 'accountDeletion'])
})

test('Scan environment shows on the phone server path, reflects the selection and hides for local naming', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  const settings = openSettings(asDocument(doc), { ...VIEW, naming: { where: 'device', device: true } }, h)
  assert.equal(rowTitled(top(doc), 'Scan environment'), undefined)
  settings.update({ ...VIEW, server: null })
  assert.equal(rowTitled(top(doc), 'Scan environment'), undefined)
  settings.update(VIEW)
  const row = rowTitled(top(doc), 'Scan environment')!
  assert.equal(text(row.querySelector('.fp-row-value')), 'Home')
  row.click()
  assert.deepEqual(top(doc).querySelectorAll('.fp-row-title').map(text), [
    'Home', 'Office', 'Warehouse', 'Restaurant', 'Farm', 'Street',
  ])
  assert.equal(rowTitled(top(doc), 'Home')?.getAttribute('aria-current'), 'true')
  rowTitled(top(doc), 'Street')!.click()
  assert.deepEqual(calls, ['setProfile:street'])
  settings.update({ ...VIEW, profile: 'street' })
  assert.equal(rowTitled(top(doc), 'Street')?.getAttribute('aria-current'), 'true')
  assert.equal(rowTitled(top(doc), 'Home')?.getAttribute('aria-current'), null)
})

test('Location, Appearance and Where things get named write what is chosen', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  openSettings(asDocument(doc), {
    ...VIEW,
    naming: { where: 'server', device: false },
    location: { suggestNearest: false, lookUp: false, lookup: { provider: 'opencage', via: 'companion-hub' } },
  }, h)
  assert.equal(text(rowTitled(top(doc), 'Where things get named')?.querySelector('.fp-row-value')), 'On beta-red')
  rowTitled(top(doc), 'Location')!.click()
  let page = top(doc)
  const switches = page.querySelectorAll('[role="switch"]')
  assert.deepEqual(switches.map((element) => [element.getAttribute('aria-label'), element.getAttribute('aria-checked')]), [
    ['Suggest the nearest place', 'false'],
    ['Look up street addresses', 'false'],
  ])
  assert.match(text(page), /When Scan knows where this phone is, a new place is saved there\./)
  assert.match(text(page), /Your Scan server sends a scan's position, rounded to about 11 m, to OpenCage through Companion's cloud, to name the street\./)
  switches[0]!.click()
  switches[1]!.click()
  ;(doc.body.querySelectorAll('.fp-page').at(-1)!.querySelector('.fp-topbar button') as FakeElement).click()

  rowTitled(top(doc), 'Appearance')!.click()
  page = top(doc)
  const segments = page.querySelectorAll('[role="radio"]')
  assert.deepEqual(segments.map(text), ['Match phone', 'Light', 'Dark'])
  assert.equal(segments[0]!.getAttribute('aria-checked'), 'true')
  segments[1]!.click()
  ;(page.querySelector('.fp-topbar button') as FakeElement).click()

  rowTitled(top(doc), 'Where things get named')!.click()
  const where = top(doc).querySelectorAll('[role="radio"]')
  assert.deepEqual(where.map(text), ['On beta-red', 'On this device'])
  assert.equal(where[1]!.getAttribute('aria-disabled'), 'true', 'no on-device naming on this browser')
  assert.deepEqual(calls, ['setSuggestNearest:true', 'setLookUp:true', 'setTheme:light'])
})

test('Location has no address switch when the Scan server has no address lookup', () => {
  const doc = pageWithHistory()
  const { handlers: h } = handlers()
  openSettings(asDocument(doc), { ...VIEW, location: { suggestNearest: true, lookUp: true, lookup: null } }, h)
  rowTitled(top(doc), 'Location')!.click()
  const page = top(doc)
  assert.deepEqual(page.querySelectorAll('[role="switch"]').map((element) => element.getAttribute('aria-label')), ['Suggest the nearest place'])
  assert.doesNotMatch(text(page), /street/)
})

const GB = 1024 ** 3

test('Where things get named: the AI model this device needs, downloaded, carried on, removed', () => {
  const doc = pageWithHistory()
  const { calls, handlers: h } = handlers()
  const model = (next: Partial<DeviceModel>): SettingsView => ({
    ...VIEW,
    naming: { where: 'device', device: true, model: { state: 'absent', have: 0, total: 2.2 * GB, mayGo: false, ...next } },
  })
  const settings = openSettings(asDocument(doc), model({}), h)
  rowTitled(top(doc), 'Where things get named')!.click()
  const button = (): FakeElement => top(doc).querySelector('.fp-set-rows .fp-btn') as FakeElement
  assert.equal(text(top(doc).querySelector('.fp-set-model')), 'This device needs the AI model before it can name things. It\'s 2.2 GB.')
  assert.equal(text(button()), 'Download it')
  button().click()

  settings.update(model({ state: 'downloading', have: 1.1 * GB }))
  assert.equal(text(top(doc).querySelector('.fp-set-model')), 'Downloading the AI model')
  assert.equal(top(doc).querySelector('.fp-progress')?.getAttribute('aria-valuenow'), '50')
  assert.equal(text(top(doc).querySelector('.fp-progress-meta')), '1.1 GB of 2.2 GB')
  assert.equal(button(), null, 'nothing to press while it downloads')

  settings.update(model({ state: 'partial', have: 1.1 * GB, mayGo: true }))
  assert.equal(text(top(doc).querySelector('.fp-set-model')), 'The AI model isn\'t all here yet: 1.1 GB of 2.2 GB. Nothing gets named on this device until it is.')
  assert.match(text(top(doc)), /Your browser may delete it when space runs low\./)
  assert.equal(text(button()), 'Finish the download')

  settings.update(model({ state: 'no-room' }))
  assert.equal(text(top(doc).querySelector('.fp-set-model')), 'This device doesn\'t have enough free space for the AI model. It\'s 2.2 GB.')
  assert.equal(text(button()), 'Try again')
  settings.update(model({ state: 'failed', have: GB }))
  assert.equal(text(top(doc).querySelector('.fp-set-model')), 'The AI model didn\'t finish downloading. What\'s here is kept.')

  settings.update(model({ state: 'ready', have: 2.2 * GB }))
  assert.equal(text(top(doc).querySelector('.fp-set-model')), 'The AI model is on this device, 2.2 GB.')
  assert.equal(text(button()), 'Remove it from this device')
  button().click()
  assert.deepEqual(calls, ['downloadModel', 'removeModel'])

  // A browser that can't name things has no model to talk about.
  settings.update({ ...VIEW, naming: { where: 'server', device: false, model: null } })
  assert.equal(top(doc).querySelector('.fp-set-model'), null)
})

test('the model\'s source: what the store says, one download at a time that never goes back, then removed', async () => {
  const status = (next: Partial<ProvisioningStatus>): ProvisioningStatus => ({ state: 'absent', files: [], bytesReady: 0, bytesTotal: 1000, persisted: null, ...next })
  let held = status({ state: 'partial', bytesReady: 400 })
  let runs = 0
  let progress: (stage: string, pct: number) => void = () => undefined
  let finish: (done: ProvisioningStatus) => void = () => undefined
  const source = deviceModelSource({
    status: async () => held,
    provision: (onProgress) => {
      runs++
      progress = onProgress
      return new Promise((resolve) => { finish = resolve })
    },
    remove: async () => { held = status({}) },
  })
  const seen: string[] = []
  source.onChange(() => seen.push(`${source.now!.state}:${source.now!.have}`))
  assert.equal(source.now, null)
  await source.read()
  const run = source.download()
  void source.download()
  progress('Checking model size…', 0)
  progress('Downloading', 0.6)
  await source.read()
  held = status({ state: 'ready', bytesReady: 1000, persisted: false })
  finish(held)
  await run
  assert.equal(runs, 1, 'a second tap starts nothing')
  assert.deepEqual(seen, ['partial:400', 'downloading:400', 'downloading:400', 'downloading:600', 'ready:1000'])
  assert.equal(source.now!.mayGo, true)
  await source.remove()
  assert.equal(source.now!.state, 'absent')
  assert.equal(readDeviceModel(status({ state: 'error', error: 'insufficient-storage' })).state, 'no-room')
  assert.equal(readDeviceModel(status({ state: 'error', error: 'HTTP 404' })).state, 'failed')
})

test('Other devices lists the three with a line each; About shows the version and Developer tools', () => {
  const doc = pageWithHistory()
  Object.assign(doc.defaultView!, { navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 0 } })
  const { calls, handlers: h } = handlers()
  openSettings(asDocument(doc), VIEW, h)
  rowTitled(top(doc), 'Other devices')!.click()
  assert.deepEqual(top(doc).querySelectorAll('.fp-row-title').map(text), ['Scan for Quest', 'Scan Mapper', 'Companion Scan Editor'])
  assert.equal(top(doc).querySelectorAll('.fp-row-meta').length, 3)
  ;(top(doc).querySelector('.fp-topbar button') as FakeElement).click()
  rowTitled(top(doc), 'About')!.click()
  assert.equal(text(top(doc).querySelector('.fp-set-version')), 'Version 0.2.2')
  rowTitled(top(doc), 'Developer tools')!.click()
  const tools = top(doc)
  assert.deepEqual(tools.querySelectorAll('.fp-row-title').map(text), ['Camera check', 'Compass bench', 'Smoke page', 'Gimbal link', 'Auto photos'])
  for (const title of ['Camera check', 'Compass bench', 'Smoke page', 'Gimbal link']) rowTitled(tools, title)!.click()
  tools.querySelector('[role="switch"]')!.click()
  assert.deepEqual(calls, ['openTool:camera-check', 'openTool:compass-bench', 'openTool:smoke', 'openTool:gimbal', 'setAutoPhotos:false'])
})

test('only a workstation browser offers the local Gimbal link', () => {
  for (const [navigator, available] of [
    [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 10 }, true],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, true],
    [{ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17)' }, false],
    [{ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 5 }, false],
    [{ userAgent: 'Mozilla/5.0 (Linux; Android 15)' }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', userAgentData: { platform: 'Android' } }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) OculusBrowser/32.0' }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) PICO 4' }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) XREAL' }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) XREAL_Aura' }, false],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AndroidXR' }, false],
    [{ userAgent: '' }, false],
  ] as const) {
    const doc = pageWithHistory()
    Object.assign(doc.defaultView!, { navigator })
    openSettings(asDocument(doc), VIEW, handlers().handlers)
    rowTitled(top(doc), 'About')!.click()
    rowTitled(top(doc), 'Developer tools')!.click()
    assert.equal(!!rowTitled(top(doc), 'Gimbal link'), available, navigator.userAgent)
    assert.ok(rowTitled(top(doc), 'Camera check'))
  }
})

test('Back on Settings closes every page over it and says so once', () => {
  const doc = pageWithHistory()
  let closed = 0
  const { handlers: h } = handlers()
  const settings = openSettings(asDocument(doc), VIEW, { ...h, closed: () => { closed += 1 } })
  rowTitled(top(doc), 'About')!.click()
  rowTitled(top(doc), 'Developer tools')!.click()
  assert.equal(doc.body.querySelectorAll('.fp-page').length, 3)
  settings.close()
  assert.equal(doc.body.querySelectorAll('.fp-page').length, 0)
  assert.equal(closed, 1)
  assert.equal(settings.open, false)
  assert.equal(fake(doc.body).querySelectorAll('.fp-settings').length, 0)
})
