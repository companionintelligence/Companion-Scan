/**
 * A Scan server on a Companion Hub, behind the Hub's own login, as the phone, headset and desktop apps and a browser
 * meet it (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 *
 * The Hub puts its login in front of an app on Public web unless someone switches it off, and Scan's own sign-in is off
 * unless someone switches it on. The first tests are each row of those two switches, both ways in: a typed address, and
 * the Companion Account. The apps' own sheets and forms run in a fake DOM (tests/support/fake-dom.ts) against a stand-in
 * for the login, the server and the Portal (tests/support/hub-login.ts). Then Settings: what it says of the server and the
 * account in an app and in a browser on the server's own site. Then the app's other screens once that sign-in has ended.
 * The last test is what a phone does once it has connected, with both switches at their defaults: it saves, lists and opens
 * a scan on the real server/main.ts, behind the same stand-in login. The editor's own requests are in
 * editor_hub_login.test.ts.
 *
 * Every address, name and token is made up. Run: node --no-warnings --test tests/unit/node/footprint_hub_login.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { ingestBody, readIngestAnswer, type IngestAnswer, type IngestRequest } from '../../../src/capture/ingest-send.ts'
import { KeyframeSessionLedger } from '../../../src/capture/keyframe-consent.ts'
import { destinationFetch, sendScan } from '../../../src/capture/scan-outbox-page.ts'
import { PLACE_ACCESS_ENDED } from '../../../src/shared/place-access.ts'
import { addPhotos, beginSweep, createStationCapture, endSweep, nextSpot, skipDistance } from '../../../src/capture/station-capture.ts'
import { newSpotKey, tripodMetaOf } from '../../../src/capture/tripod-persistence.ts'
import { createPageUploadQueue, RETRY_HELD_EVENT, type QueuedRequest } from '../../../src/page-upload-queue.ts'
import { serverProblem } from '../../../src/project/server-problem.ts'
import { requestRoom, RoomError } from '../../../src/project/shared-room.ts'
import { apiBase, apiUrl, isNativeShell, saveServerAddress, shellSessionToken } from '../../../src/shared/api-base.ts'
import { lookAgain, savePortalAddress } from '../../../src/shared/portal-device-sign-in.ts'
import { dropPortalSession, keepPortalSession, portalSession } from '../../../src/shared/portal-session.ts'
import { startDestination } from '../../../src/shared/scan-destination.ts'
import { readServerStages } from '../../../src/shared/server-capabilities.ts'
import { refreshAccountState } from '../../../src/ui/account-chip.ts'
import { ADDRESS_COPY, openAddressSheet, openFirstRun } from '../../../src/ui/fp/first-run.ts'
import { createHomeScreen, type HomeScreen, type HomeScreenOptions } from '../../../src/ui/fp/home-screen.ts'
import type { Home } from '../../../src/ui/fp/home.ts'
import { SERVER_PROBLEM_COPY } from '../../../src/ui/fp/problem-copy.ts'
import { cantRead } from '../../../src/ui/fp/room-copy.ts'
import { openSettingsScreen, signInAgain } from '../../../src/ui/fp/settings-screen.ts'
import { accessSignIn, cantReach } from '../../../src/ui/fp/share-copy.ts'
import type { ShareHost } from '../../../src/ui/fp/share.ts'
import { openSharedRoom } from '../../../src/ui/fp/shared-room.ts'
import { SIGN_IN_COPY } from '../../../src/ui/fp/sign-in-page.ts'
import { notAnswering } from '../../../src/ui/fp/tripod-copy.ts'
import { openTripodPage } from '../../../src/ui/fp/tripod.ts'
import { noAnswer } from '../../../src/ui/fp/upload-copy.ts'
import { openUploadPage } from '../../../src/ui/fp/upload-page.ts'
import { renderFtueStatus } from '../../../src/ui/ftue-status.ts'
import { signInOffered } from '../../../src/ui/help-page.ts'
import { settingsPhotos } from '../../../src/ui/keyframe-consent-ui.ts'
import { PHONE_CODE_LABEL, SCAN_QR_LABEL } from '../../../src/ui/pair-entry.ts'
import { openPortalSignIn } from '../../../src/ui/portal-sign-in-dialog.ts'
import { showQueueNotice } from '../../../src/ui/queue-notice.ts'
import { readPlaces, readPlaceWorld } from '../../../src/ui/server-library.ts'
import { CHECK_TEXT, checkServer, mountServerForm } from '../../../src/ui/server-setting.ts'
import type { Project } from '../../../src/world/types.ts'
import { startServer } from '../server/server_core_harness.ts'
import { asDocument, FakeEvent, type FakeDocument, type FakeElement } from '../../support/fake-dom.ts'
import { approve, connectWithAccount, labels, nodeFetch, open, PORTAL, press, SCAN, settle, standInScan, TOKEN, world, type Scan, type Setting } from '../../support/hub-login.ts'

// Share's codes sit on the vendored QR encoder, which Node cannot strip. No test here reads a code.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../qr-code.ts' && context.parentURL?.endsWith('/src/ui/fp/code-plate.ts')) {
      return { url: 'data:text/javascript,' + encodeURIComponent('export function qrCodeSvg() { return "" }'), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { openShare } = await import('../../../src/ui/fp/share.ts')
const { openAskPage } = await import('../../../src/ui/fp/ask-ai.ts')

/** What a phone or a headset shows once Connect is pressed on a typed address. */
interface Shown { connected: string | null, title: string, error: string | null, text: string, buttons: string[] }

/** Type the address, as the first run and Settings > Change server open it, and press Connect. */
async function typeTheAddress(doc: FakeDocument): Promise<{ shown: Shown, sheet: FakeElement, companion: () => number }> {
  let companion = 0
  let connected: string | null = null
  openAddressSheet({
    doc: asDocument(doc),
    onConnected: async (server, above) => { connected = server.origin; above?.close() },
    onCompanion: () => { companion += 1 },
  })
  const address = doc.body.querySelector('.fp-address')!
  Object.assign(address.querySelector('input')!, { value: 'scan.example.org' })
  press(address, ADDRESS_COPY.connect)
  await settle()
  const sheet = doc.body.querySelectorAll('dialog').at(-1) ?? address
  return {
    shown: {
      connected,
      title: sheet.querySelector('.fp-sheet-title')?.textContent ?? '',
      error: sheet.querySelector('.fp-field-error-text')?.textContent ?? null,
      text: sheet.textContent,
      buttons: labels(sheet),
    },
    sheet,
    companion: () => companion,
  }
}

/** Settings as Home opens it, once the server and the account have been read. */
async function openHomeSettings(doc: FakeDocument): Promise<{ close(): Promise<void> }> {
  const nothing = () => undefined
  const settings = openSettingsScreen({
    doc: asDocument(doc), waiting: async () => 0, openWaiting: nothing, help: nothing, changed: nothing, naming: null,
    profile: { get: () => 'home', set: nothing }, autoPhotos: { on: () => true, set: nothing },
  })
  await settle()
  return { close: async () => { settings.close(); await settle() } }
}

/** The page on top. */
const top = (doc: FakeDocument): FakeElement => doc.body.querySelectorAll('.fp-page').at(-1)!

const rowTitled = (inside: FakeElement, title: string): FakeElement | undefined =>
  inside.querySelectorAll('.fp-row').find((row) => row.querySelector('.fp-row-title')?.textContent === title)

const ROWS = [
  { login: true, signIn: false, name: 'Hub login on, Scan sign-in off (both defaults)' },
  { login: true, signIn: true, name: 'Hub login on, Scan sign-in on' },
  { login: false, signIn: false, name: 'Hub login off, Scan sign-in off' },
  { login: false, signIn: true, name: 'Hub login off, Scan sign-in on' },
] as const

for (const app of ['android', 'ios'] as const) {
  for (const { name, ...switches } of ROWS) {
    test(`${app}, ${name}: a typed address`, async () => {
      const { shown, sheet, companion } = await typeTheAddress(open({ ...switches, app }))
      if (switches.login) {
        // The one way through the Hub's login is the account. The server's own sign-in and a code would be turned away.
        assert.equal(shown.title, SIGN_IN_COPY.signInFirst('scan'))
        assert.ok(shown.text.includes(CHECK_TEXT.redirected), shown.text)
        assert.deepEqual(shown.buttons, [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
      } else if (switches.signIn) {
        assert.equal(shown.title, SIGN_IN_COPY.serverAsks('scan'))
        assert.ok(shown.buttons.includes(SIGN_IN_COPY.serverInstead('scan')), shown.buttons.join(', '))
      } else {
        assert.equal(shown.connected, SCAN)
        assert.equal(apiBase(), SCAN)
      }
      if (switches.login || switches.signIn) {
        assert.equal(shown.connected, null)
        assert.equal(apiBase(), '', 'nothing is kept until the sign-in')
        press(sheet, SIGN_IN_COPY.title)
        assert.equal(companion(), 1)
      }
      assert.deepEqual(world.asked.filter((one) => one.token !== null), [], 'a typed address is shown no token')
      assert.deepEqual(world.strayed, [], 'and its redirect is not followed')
    })

    test(`${app}, ${name}: Sign in with Companion Account`, async () => {
      assert.equal(await connectWithAccount(open({ ...switches, app })), SCAN)
      assert.equal(apiBase(), SCAN)
      await fetch(apiUrl('/scans'))
      assert.deepEqual(world.asked.at(-1), { path: '/scans', token: TOKEN, by: 'page' }, 'what the app asks next carries the token')
      assert.deepEqual(world.strayed, [])
    })
  }
}

for (const { name, ...switches } of ROWS) {
  test(`the desktop app, ${name}: a typed address and the account`, async () => {
    const doc = open({ ...switches, app: 'desktop' })
    const form = mountServerForm(asDocument(doc).body) as unknown as FakeElement
    Object.assign(form.querySelector('input')!, { value: SCAN })
    press(form, 'Test')
    await settle()
    const said = form.querySelector('.cs-result')!.textContent
    if (switches.login) assert.equal(said, CHECK_TEXT.redirected)
    else assert.ok(said.startsWith(CHECK_TEXT.ok), said)
    assert.deepEqual(world.asked, [{ path: '/health', token: null, by: 'page' }])

    await approve()
    const found = await lookAgain()
    assert.deepEqual(found?.scan, { origin: SCAN, name: 'scan', check: switches.signIn ? 'accepted' : 'open' })
    assert.equal(apiBase(), SCAN)
    await fetch(apiUrl('/scans'))
    assert.deepEqual(world.asked.at(-1), { path: '/scans', token: TOKEN, by: 'page' })
    assert.deepEqual(world.strayed, [])
  })
}

test('a headset gets the same way in, in words that fit it', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  const runtime = doc.createElement('meta')
  runtime.setAttribute('name', 'scan-ar-runtime')
  runtime.setAttribute('content', 'webxr')
  doc.documentElement.append(runtime)
  const { shown } = await typeTheAddress(doc)
  assert.equal(shown.title, SIGN_IN_COPY.signInFirst('scan'))
  assert.deepEqual(shown.buttons, [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
  assert.doesNotMatch(shown.text, /phone/i)

  // Once that server is its own, Settings offers the account too, and no code.
  saveServerAddress(SCAN)
  const settings = await openHomeSettings(doc)
  rowTitled(top(doc), 'Account')!.click()
  assert.ok(labels(top(doc)).includes(SIGN_IN_COPY.title), labels(top(doc)).join(', '))
  assert.deepEqual(labels(top(doc)).filter((label) => /code|QR/.test(label)), [])
  await settings.close()
  assert.deepEqual(world.strayed, [])
})

test('an address where nothing answers still says so, after one more look that carries nothing', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  world.offline = true
  const { shown } = await typeTheAddress(doc)
  assert.equal(shown.error, ADDRESS_COPY.noAnswer)
  assert.deepEqual(shown.buttons.includes(SIGN_IN_COPY.title), false)
})

test('once the sign-in is gone, Home and Settings ask for the account again, and offer nothing the Hub would turn away', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  saveServerAddress(SCAN)
  const check = await checkServer(SCAN)
  // What Home's card reads. Its Sign in hands `redirected` to signInAgain, as Settings' does below.
  assert.deepEqual(serverProblem({
    noServer: false, failure: { status: null }, online: true, check, addressCanChange: isNativeShell(), lastAnswerAt: Date.now(), waiting: 1,
  }), { kind: 'sign-in', redirected: true })

  const settings = await openHomeSettings(doc)
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note')?.textContent, 'scan asks you to sign in again.')
  rowTitled(top(doc), 'Sign in')!.click()
  const sheet = doc.body.querySelector('.fp-server-sign-in')!
  assert.equal(sheet.querySelector('.fp-sheet-title')?.textContent, SIGN_IN_COPY.signInFirst('scan'))
  assert.deepEqual(labels(sheet), [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
  await settings.close()
  assert.deepEqual(world.asked.filter((one) => one.token !== null), [])
  assert.deepEqual(world.strayed, [])
})

/** The ways of signing in that go to the server's own sign-in with no token, which the Hub's login turns away. */
const PAIRING = [SCAN_QR_LABEL, PHONE_CODE_LABEL, 'Switch account']

for (const { name, ...switches } of ROWS) {
  test(`Settings in an app signed in with Companion Account, ${name}: who, Sign out, and on a phone a QR or a code only where one works`, async () => {
    for (const app of ['android', 'ios', 'desktop'] as const) {
      const pairs = app !== 'desktop' && switches.signIn && !switches.login
      const doc = open({ ...switches, app })
      assert.equal(await connectWithAccount(doc), SCAN)
      const settings = await openHomeSettings(doc)
      assert.equal(top(doc).querySelector('.fp-set-server .fp-pill')?.textContent, 'Connected')
      const row = rowTitled(top(doc), 'Account')
      assert.ok(row, `${app}: Settings has Account`)
      assert.equal(row.querySelector('.fp-row-meta')?.textContent, pairs ? 'Scan QR or switch account' : undefined)
      row.click()
      assert.ok(top(doc).textContent.includes('Signed in as Ada.'), top(doc).textContent)
      assert.ok(labels(top(doc)).includes('Sign out'), labels(top(doc)).join(', '))
      assert.deepEqual(labels(top(doc)).filter((label) => PAIRING.includes(label)), pairs ? PAIRING : [])
      assert.equal(top(doc).textContent.includes('sign-in QR code'), pairs, top(doc).textContent)
      await settings.close()
      // Help reads the same state, and points to Settings.
      await refreshAccountState(asDocument(doc))
      assert.equal(signInOffered('scanner', asDocument(doc)), true)
      assert.deepEqual(world.strayed, [])
    }
  })
}

test('Sign out behind the Hub login ends the sign-in, and Settings then offers the account alone', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  savePortalAddress(PORTAL)
  await connectWithAccount(doc)
  const settings = await openHomeSettings(doc)
  rowTitled(top(doc), 'Account')!.click()
  const before = world.asked.length
  press(top(doc), 'Sign out')
  await settle(() => rowTitled(doc.body, 'Sign in') !== undefined && portalSession() === null)
  assert.ok(world.portalAsked.includes('/api/auth/oauth2/revoke'), 'the Portal is told')
  assert.deepEqual(world.asked.slice(before).filter((one) => one.token !== null).map((one) => one.path), ['/authenticate/logout'])
  assert.ok(labels(top(doc)).includes(SIGN_IN_COPY.title), 'the Account page is still open')
  assert.deepEqual(labels(top(doc)).filter((label) => PAIRING.includes(label)), [])
  // Nor on the way back in: the sheet that says why, then the account's own page.
  press(top(doc), SIGN_IN_COPY.title)
  assert.deepEqual(labels(doc.body.querySelector('.fp-server-sign-in')!), [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
  press(doc.body.querySelector('.fp-server-sign-in')!, SIGN_IN_COPY.title)
  await settle()
  const signIn = doc.body.querySelector('.fp-signin')!
  assert.equal(signIn.querySelector('.fp-signin-code')?.textContent, 'WDJB-MJHT')
  assert.deepEqual(labels(signIn).filter((label) => PAIRING.includes(label)), [])
  press(signIn, SIGN_IN_COPY.back)
  await settle()
  top(doc).querySelector('.fp-topbar button')!.click()
  await settle()
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note')?.textContent, 'scan asks you to sign in again.')
  assert.equal(rowTitled(top(doc), 'Account')!.querySelector('.fp-row-meta'), null, 'no word of a QR')
  await settings.close()
  assert.deepEqual(world.strayed, [])
})

test('a browser past the Hub login: Settings asks the server with that login\'s cookie and says it is connected', async () => {
  const doc = open({ login: true, signIn: false, app: 'browser' })
  const settings = await openHomeSettings(doc)
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-title')?.textContent, 'scan')
  assert.equal(top(doc).querySelector('.fp-set-server .fp-pill')?.textContent, 'Connected')
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note'), null)
  assert.equal(rowTitled(top(doc), 'Account'), undefined, 'Scan\'s own sign-in is off, and that is what a browser signs in to')
  await settings.close()
  assert.deepEqual(world.asked.filter((one) => one.cookie !== true), [])
  assert.deepEqual(world.strayed, [])
})

test('a browser whose session at the Hub has ended: Home and Settings ask for a sign-in, and it loads the page again', async () => {
  const doc = open({ login: true, signIn: false, app: 'browser' })
  world.hubSession = false
  assert.deepEqual(serverProblem({
    noServer: false, failure: { status: null }, online: true, check: await checkServer(SCAN), addressCanChange: isNativeShell(), lastAnswerAt: Date.now(), waiting: 0,
  }), { kind: 'sign-in', redirected: true })
  const settings = await openHomeSettings(doc)
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note')?.textContent, 'scan asks you to sign in again.')
  assert.equal(rowTitled(top(doc), 'Try again'), undefined, 'asking again changes nothing')
  rowTitled(top(doc), 'Sign in')!.click()
  // Scan's own sign-in page is a 404 there. Loading the page is what the Hub answers with its login.
  assert.deepEqual(world.went, ['reload'])
  await settings.close()
})

// ── The other places that offer a sign-in: a refused account's sheet, the shared room, Help, the Companion Account window
// and Your first room ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Scan's sign-in is on and doesn't take the account that the Hub's login let through. */
const refusingScan: Scan = (path, init) => {
  const headers = new Headers(init.headers)
  if (path === '/authenticate/whoami') headers.delete('authorization')
  return standInScan(true)(path, { ...init, headers })
}

/** An app that has connected to SCAN before. Its Companion Account sign-in is still for that server, unless it has `ended`. */
async function connectedBefore(setting: Setting, ended = false): Promise<FakeDocument> {
  const doc = open(setting)
  savePortalAddress(PORTAL)
  saveServerAddress(SCAN)
  if (ended) await dropPortalSession()
  else await approve(SCAN)
  return doc
}

/** Everything a person can press in `inside` to sign in with a QR, a code or the server's own sign-in. */
const OTHERS = [SCAN_QR_LABEL, 'Scan QR', PHONE_CODE_LABEL, 'Switch account', SIGN_IN_COPY.serverInstead('scan'), 'Sign in at scan.example.org instead']
const others = (inside: FakeElement): string[] => labels(inside).filter((label) => OTHERS.includes(label))

/** Check capture setup or Shared room, as Home and Settings open them, once it has read the server. */
async function openCapture(doc: FakeDocument, mode: 'setup' | 'room' = 'setup'): Promise<FakeElement> {
  const nothing = () => undefined
  openSharedRoom(asDocument(doc), mode, {
    current: () => null, choose: nothing, canWalk: () => true, scan: nothing, connect: nothing,
    signIn: (...how) => signInAgain(asDocument(doc), nothing, ...how),
  })
  await settle()
  return doc.body.querySelector('.fp-pair-sheet')!
}

const fact = (sheet: FakeElement, name: string): string | undefined =>
  sheet.querySelectorAll('.fp-pair-facts > div').find((pair) => pair.querySelector('dt')!.textContent === name)?.querySelector('dd')!.textContent

/** Help and tips' rows, once they have been read. They are drawn with the page's own document. */
async function openHelp(t: TestContext, doc: FakeDocument): Promise<FakeElement> {
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: doc })
  t.after(() => { Reflect.deleteProperty(globalThis, 'document') })
  const list = doc.createElement('ul')
  doc.body.append(list)
  await renderFtueStatus(list as unknown as HTMLElement)
  return list
}

/** The Companion Account window, once it shows a code. */
async function openAccountWindow(doc: FakeDocument): Promise<FakeElement> {
  openPortalSignIn({ doc: asDocument(doc) })
  await settle(() => doc.body.querySelector('.cs-portal [data-part="code"]') !== null)
  await settle()
  return doc.body.querySelector('.cs-portal')!
}

for (const { name, ...switches } of ROWS.filter((row) => row.signIn)) {
  test(`an account that Scan refuses, ${name}: a QR, a code or the server's own sign-in only where one works`, async (t) => {
    for (const app of ['android', 'ios', 'desktop'] as const) {
      const reached = !switches.login
      const pairs = reached && app !== 'desktop'
      const instead = reached ? [SIGN_IN_COPY.serverInstead('scan')] : []
      const setting = { ...switches, app, scan: refusingScan }

      // Settings > Account, and Home's card, which has asked nothing of the kind.
      let doc = await connectedBefore(setting)
      const settings = await openHomeSettings(doc)
      rowTitled(top(doc), 'Account')!.click()
      press(top(doc), SIGN_IN_COPY.title)
      await settle()
      let sheet = doc.body.querySelector('.fp-server-sign-in')!
      assert.equal(sheet.querySelector('.fp-sheet-title')?.textContent, SIGN_IN_COPY.serverAsks('scan'))
      assert.deepEqual(labels(sheet), [SIGN_IN_COPY.title, ...(pairs ? [SCAN_QR_LABEL, PHONE_CODE_LABEL] : []), ...instead, SIGN_IN_COPY.cancel], app)
      // The account's page is no dead end: another account can sign in there.
      press(sheet, SIGN_IN_COPY.title)
      await settle(() => doc.body.querySelector('.fp-signin-error button') !== null)
      assert.deepEqual(others(doc.body.querySelector('.fp-signin')!), pairs ? [SCAN_QR_LABEL] : [], app)
      assert.ok(labels(doc.body.querySelector('.fp-signin')!).includes(SIGN_IN_COPY.newCode))
      await settings.close()

      doc = await connectedBefore(setting)
      signInAgain(asDocument(doc), () => undefined)
      signInAgain(asDocument(doc), () => undefined)
      await settle()
      const sheets = doc.body.querySelectorAll('.fp-server-sign-in')
      assert.equal(sheets.length, 1, 'a second press opens no second sheet')
      assert.deepEqual(others(sheets[0]!), [...(pairs ? [SCAN_QR_LABEL, PHONE_CODE_LABEL] : []), ...instead], app)

      // The shared room.
      doc = await connectedBefore(setting)
      const room = await openCapture(doc, 'room')
      assert.equal(fact(room, 'Account'), 'Signed out')
      press(room, 'Sign in to share a room')
      assert.deepEqual(labels(room).filter((label) => label !== 'Close'), ['Sign in', ...(pairs ? [SCAN_QR_LABEL, PHONE_CODE_LABEL] : []), 'Check again'], app)
      press(room, 'Sign in')
      await settle()
      sheet = doc.body.querySelector('.fp-server-sign-in')!
      assert.deepEqual(others(sheet), [...(pairs ? [SCAN_QR_LABEL, PHONE_CODE_LABEL] : []), ...instead], app)

      // Help and tips.
      doc = await connectedBefore(setting)
      const help = await openHelp(t, doc)
      assert.deepEqual(others(help), pairs ? ['Scan QR', PHONE_CODE_LABEL] : [], app)
      assert.equal(help.querySelector('.ftue-signin')?.textContent, pairs ? 'Companion Account' : 'Sign in with Companion Account')

      // Nothing asked whether a QR works with the sign-in that a QR would not bring.
      assert.deepEqual(world.asked.filter((one) => one.path === '/authenticate/pair/status' && one.token !== null), [])
      assert.deepEqual(world.strayed, [])
    }
  })

  test(`Your first room, ${name}: a code only where one works`, async () => {
    const doc = await connectedBefore({ ...switches, app: 'android', scan: refusingScan })
    const run = openFirstRun({ doc: asDocument(doc), welcome: false, startWalk: () => null, onEnd: () => undefined })
    await settle(() => doc.body.querySelector('.fp-first-room') !== null)
    await settle()
    assert.deepEqual(others(doc.body.querySelector('.fp-first-room')!), switches.login ? [] : [PHONE_CODE_LABEL])
    run.close()
  })
}

for (const app of ['android', 'ios', 'desktop'] as const) {
  test(`${app}, a Hub with both defaults, signed in: Help and Check capture setup say whose sign-in the app holds`, async (t) => {
    const doc = await connectedBefore({ login: true, signIn: false, app })
    const help = await openHelp(t, doc)
    const row = help.querySelectorAll('.ftue-row').find((one) => one.querySelector('.ftue-label')?.textContent === 'Sign-in')!
    assert.match(row.textContent, /Signed in\./)
    assert.match(row.textContent, /Delete account/)
    assert.deepEqual(labels(row), ['Sign out'])
    assert.deepEqual(others(help), [])

    const setup = await openCapture(doc)
    assert.equal(fact(setup, 'Account'), 'Ada')
    assert.ok(setup.textContent.includes('Shared rooms need a server with sign-in enabled.'), 'which is as true as before')
    assert.deepEqual(world.asked.filter((one) => one.by === 'page' && one.token !== TOKEN && one.path !== '/authenticate/pair/status'), [])
    assert.deepEqual(world.strayed, [])
  })

  test(`${app}, a Hub with both defaults, the sign-in gone: every place asks for the account, and offers nothing the Hub would turn away`, async (t) => {
    const setting = { login: true, signIn: false, app }
    let doc = await connectedBefore(setting, true)
    const help = await openHelp(t, doc)
    assert.ok(help.textContent.includes('scan.example.org asks you to sign in again.'), help.textContent)
    assert.doesNotMatch(help.textContent, /did not answer/)
    assert.deepEqual(labels(help), ['Change', 'Legal notices'])
    assert.equal(help.querySelector('.ftue-signin')?.textContent, 'Sign in with Companion Account')
    help.querySelector('.ftue-signin')!.click()
    await settle(() => doc.body.querySelector('.cs-portal [data-part="code"]') !== null)
    await settle()
    const window = doc.body.querySelector('.cs-portal')!
    assert.equal(window.querySelector('[data-part="code"]')?.textContent, 'WDJB-MJHT')
    assert.deepEqual(others(window), [])
    doc.body.querySelector('dialog')!.close()

    for (const mode of ['setup', 'room'] as const) {
      doc = await connectedBefore(setting, true)
      const sheet = await openCapture(doc, mode)
      assert.ok(sheet.textContent.includes('scan asks you to sign in again.'), sheet.textContent)
      assert.doesNotMatch(sheet.textContent, /Could not reach|Sign-in off/)
      assert.deepEqual(labels(sheet).filter((label) => label !== 'Close'), ['Sign in', 'Check again'])
      press(sheet, 'Sign in')
      await settle()
      const signIn = doc.body.querySelector('.fp-server-sign-in')!
      assert.ok(signIn.textContent.includes(CHECK_TEXT.redirected))
      assert.deepEqual(labels(signIn), [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
    }
    assert.deepEqual(world.asked.filter((one) => one.token !== null), [])
  })
}

test('the Companion Account window keeps the QR and the server\'s own sign-in where they work, or where nothing says', async () => {
  const instead = 'Sign in at scan.example.org instead'
  const signedOut = { login: false, signIn: true, app: 'android' } as const
  let doc = await connectedBefore(signedOut, true)
  assert.deepEqual(others(await openAccountWindow(doc)), [SCAN_QR_LABEL, instead])
  doc.body.querySelector('dialog')!.close()

  // A server that is older than sign-in codes still has a sign-in of its own.
  doc = await connectedBefore({ ...signedOut, scan: (path, init) => standInScan(path !== '/authenticate/pair/status')(path, init) }, true)
  assert.deepEqual(others(await openAccountWindow(doc)), [instead])
  doc.body.querySelector('dialog')!.close()

  doc = await connectedBefore(signedOut, true)
  world.scanAway = true
  assert.deepEqual(others(await openAccountWindow(doc)), [SCAN_QR_LABEL, instead])
  doc.body.querySelector('dialog')!.close()
})

for (const { name, ...switches } of ROWS.filter((row) => !row.signIn)) {
  test(`the Companion Account window of an app that has signed in, ${name}: it calls sign-in off only with no login in front`, async () => {
    for (const app of ['android', 'ios', 'desktop'] as const) {
      const doc = open({ ...switches, app })
      assert.equal(await connectWithAccount(doc), SCAN)
      const dialog = openPortalSignIn({ doc: asDocument(doc) }) as unknown as FakeElement
      await settle()
      const said = dialog.textContent
      dialog.close()
      assert.match(said, /Signed in as Ada\./, app)
      assert.equal(said.includes('It has sign-in off.'), !switches.login, app)
    }
  })
}

/** The notice on uploads that a refused sign-in holds on the device, with its Sign in pressed. */
async function pressHeldSignIn(t: TestContext, setting: Setting): Promise<{ doc: FakeDocument, notice: FakeElement, tried: string[] }> {
  const doc = await connectedBefore(setting, true)
  const tried: string[] = []
  const page = globalThis as unknown as Record<string, unknown>
  const stand = {
    document: Object.assign(doc, { getElementById: (id: string) => doc.body.querySelector(`#${id}`) }),
    dispatchEvent: (event: Event) => tried.push(event.type) > 0,
  }
  for (const [name, value] of Object.entries(stand)) Object.defineProperty(page, name, { configurable: true, writable: true, value })
  t.after(() => { for (const name of Object.keys(stand)) Reflect.deleteProperty(page, name) })
  const opens = async (url: string) => { world.went.push(url) }
  if (setting.app === 'desktop') page['__TAURI__'] = { opener: { openUrl: opens } }
  else Object.assign((page['Capacitor'] as { Plugins: object }).Plugins, { Browser: { open: ({ url }: { url: string }) => opens(url), close: async () => undefined } })
  t.after(() => { delete page['__TAURI__'] })
  const held = { type: 'offline-held', count: 1, scans: 1, what: '1 scan upload', here: 1, elsewhere: [], added: true }
  t.after(() => { showQueueNotice({ ...held, count: 0 }) })
  showQueueNotice(held)
  const notice = doc.body.querySelector('#queue-held-banner')!
  press(notice, 'Sign in')
  return { doc, notice, tried }
}

for (const app of ['android', 'ios', 'desktop'] as const) {
  test(`${app}, uploads that wait for a sign-in: the notice asks for the account where the server's own sign-in would be turned away`, async (t) => {
    const own = await pressHeldSignIn(t, { login: false, signIn: true, app })
    await settle(() => world.went.length > 0)
    await settle()
    assert.equal(new URL(world.went[0]!).origin, SCAN)
    assert.ok(labels(own.notice).includes('Continue in your browser'))
    assert.equal(own.doc.body.querySelector('.cs-portal'), null)

    const { doc, notice, tried } = await pressHeldSignIn(t, { login: true, signIn: false, app })
    world.approves = true
    await settle(() => doc.body.querySelector('.cs-portal [data-part="code"]') !== null)
    await settle()
    const window = doc.body.querySelector('.cs-portal')
    assert.ok(window, 'the Companion Account window is open')
    assert.deepEqual(others(window), [])
    assert.deepEqual(world.went, [], 'no page of the server\'s, which is a 404 behind that login')
    assert.ok(labels(notice).includes('Sign in'), 'it can be pressed again')
    // Approved on any device, with this page in view all along.
    // Invalidate the previous account's local room list before retrying held uploads.
    await settle(() => tried.includes(RETRY_HELD_EVENT))
    assert.deepEqual(tried, [PLACE_ACCESS_ENDED, RETRY_HELD_EVENT])
    assert.equal(portalSession()?.scan, SCAN)
    doc.body.querySelector('dialog')!.close()
  })
}

test('a browser past the Hub login: Help and Check capture setup say that Scan\'s own sign-in is off, as it is', async (t) => {
  const doc = open({ login: true, signIn: false, app: 'browser' })
  assert.match((await openHelp(t, doc)).textContent, /Sign-inOff on this install\./)
  assert.equal(fact(await openCapture(doc), 'Account'), 'Sign-in off')
})

test('a browser whose session at the Hub has ended: Help and Check capture setup ask for a sign-in, and it loads the page again', async (t) => {
  let doc = open({ login: true, signIn: false, app: 'browser' })
  world.hubSession = false
  const help = await openHelp(t, doc)
  assert.ok(help.textContent.includes('scan.example.org asks you to sign in again.'), help.textContent)
  assert.doesNotMatch(help.textContent, /None answered/)
  const link = help.querySelector('.ftue-signin')!
  assert.equal(link.textContent, 'Sign in')
  link.click()
  // Scan's own sign-in page is a 404 there.
  assert.deepEqual(world.went, ['reload'])

  doc = open({ login: true, signIn: false, app: 'browser' })
  world.hubSession = false
  const setup = await openCapture(doc)
  assert.ok(setup.textContent.includes('scan asks you to sign in again.'), setup.textContent)
  press(setup, 'Sign in')
  await settle()
  assert.deepEqual(world.went, ['reload'])
})

// ── A sign-in that ends later: the screens that would say that the server can't be reached ───────────────────────────

const APPS = ['android', 'ios', 'desktop'] as const
const ASKS = 'scan asks you to sign in again.'
const HOME = { projectId: 'p-home', name: 'Home', areas: [{ areaId: 'a-hall', name: 'Hall', kind: 'room' }] } as unknown as Project
/** Home's world with one walk of Hall, as the server answers a place it lists: it builds the world on its first read. */
const HOME_WORLD = {
  worldId: 'project-p-home', projectId: 'p-home',
  scans: [{ scanId: 'hall-1', filename: 'hall-1.glb', areaId: 'a-hall', capturedAt: '2026-12-14T21:20:00Z', status: 'ready' }],
}

/** Why nothing comes back from Scan: the app has no sign-in left, the Hub no longer takes the one it has, or Scan is away. */
type Fault = 'gone' | 'stale' | 'away'
const ENDED = ['gone', 'stale'] as const

async function setFault(fault: Fault): Promise<void> {
  if (fault === 'gone') await dropPortalSession()
  if (fault === 'stale') assert.ok(await keepPortalSession({ ...portalSession()!, accessToken: 'made-up-old-token' }))
  world.scanAway = fault === 'away'
}

/** An app that was connected to Scan behind the Hub's login, until `fault`. */
async function until(fault: Fault, app: Setting['app'], scan?: Scan): Promise<FakeDocument> {
  const doc = await connectedBefore({ login: true, signIn: false, app, ...(scan ? { scan } : {}) })
  await setFault(fault)
  return doc
}

const nothing = (): void => undefined

/** What an open page does with its Sign in, as src/main.ts gives it: behind a login in front, the account alone. */
const signInOver = (doc: FakeDocument) => (done: () => void = nothing): void => signInAgain(asDocument(doc), done, true)

const homeOver = (doc: FakeDocument, more: Partial<HomeScreenOptions> = {}): HomeScreen => {
  const screen: HomeScreen = createHomeScreen({
    doc: asDocument(doc),
    home: { update: nothing, drawFloors: nothing, notice: nothing } as unknown as Home,
    selected: () => HOME, select: nothing, noServer: () => false,
    server: () => ({ online: true, addressCanChange: true, address: SCAN }), checkServer: () => checkServer(SCAN),
    live: () => true, rebuilds: async () => 'unknown', serverName: () => 'scan', waiting: async () => [],
    sendNewPlace: async () => null, patch: async () => null, putPlace: async () => null, remove: async () => null,
    openEditor: nothing, headset: async () => false,
    signIn: (redirected) => signInAgain(asDocument(doc), () => { void screen.refresh() }, redirected),
    ...more,
  })
  return screen
}

/** Home's place and its world with Hall's walk, behind the Hub's login. */
const homeScan = (): Scan => standInScan(false, { '/projects': () => Response.json([HOME]), [`/projects/${HOME.projectId}/world`]: () => Response.json(HOME_WORLD) })

/** The room's page, as Home opens it once it has read the server. */
async function openRoom(doc: FakeDocument, more: Partial<HomeScreenOptions> = {}): Promise<FakeElement> {
  const screen = homeOver(doc, more)
  await screen.refresh()
  screen.openRoom(screen.rooms()[0]!)
  await settle()
  return top(doc)
}

const shareHost = (doc: FakeDocument): ShareHost => ({
  projectId: HOME.projectId, placeName: 'Home', serverName: 'scan', serverUrl: SCAN, scanId: null, canEdit: true, token: '',
  request: (method, path, body) => fetch(apiUrl(path), { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(() => null),
  signIn: signInOver(doc),
})

/** What stands in the links' place on the Share sheet. Its other card is there too, hidden. */
async function openShareSheet(doc: FakeDocument): Promise<FakeElement> {
  openShare(asDocument(doc), shareHost(doc))
  await settle()
  const cards = doc.getElementById('share-sheet')!.querySelectorAll('.fp-error').filter((card) => !(card as unknown as HTMLElement).hidden)
  assert.equal(cards.length, 1)
  return cards[0]!
}

async function openAsk(doc: FakeDocument): Promise<FakeElement> {
  openAskPage(asDocument(doc), shareHost(doc))
  await settle()
  return doc.getElementById('ask-page')!
}

/** How Tripod, Video and Photos send: the stand-in has no XMLHttpRequest, so the page's fetch goes in its place. */
const sending = (doc: FakeDocument) => ({
  serverName: () => 'scan', canBuild: () => true, place: () => HOME, pickPlace: async () => null,
  target: async () => ({ place: HOME, areaId: 'a-hall' }),
  send: (request: IngestRequest) => ({
    answer: fetch(apiUrl(request.route), { method: 'POST', body: ingestBody(request) }).then(
      async (response) => readIngestAnswer(response.status, await response.text()),
      (): IngestAnswer => ({ kind: 'not-answering', status: 0, reached: false, error: null }),
    ),
    cancel: nothing,
  }),
  signIn: signInOver(doc),
})

const tap = async (doc: FakeDocument, id: string): Promise<void> => {
  const button = doc.getElementById(id)
  assert.ok(button, `#${id} is on the page`)
  button.click()
  await settle()
}

/** Video with a video chosen, its room named and Send pressed. */
async function sendVideo(doc: FakeDocument): Promise<FakeElement> {
  openUploadPage(asDocument(doc), { ...sending(doc), kind: 'video', canWalk: () => true, sent: nothing })
  await tap(doc, 'upload-choose')
  const picker = doc.body.querySelectorAll('input').find((input) => (input as unknown as HTMLInputElement).type === 'file')!
  Object.assign(picker, { files: [new File(['film'], 'hall.mp4', { type: 'video/mp4' })] })
  picker.dispatchEvent(new FakeEvent('change'))
  await settle()
  await tap(doc, 'upload-send')
  const name = doc.getElementById('upload-room-name')!
  name.value = 'Hall'
  name.dispatchEvent(new FakeEvent('input', { bubbles: true }))
  await tap(doc, 'upload-saves-done')
  return doc.getElementById('upload')!
}

/** Tripod with a kept capture of three spots, the fewest it sends, and Send pressed. */
async function sendTripod(doc: FakeDocument): Promise<FakeElement> {
  const photos = (): File[] => Array.from({ length: 4 }, (_, i) => new File([`photo ${i}`], `p${i}.jpg`, { type: 'image/jpeg' }))
  const keys = [0, 1, 2].map((spot) => newSpotKey(1, spot))
  const state = keys.reduce((so, _, spot) => endSweep(addPhotos(beginSweep(spot ? nextSpot(so) : so), 4)), createStationCapture())
  openTripodPage(asDocument(doc), {
    ...sending(doc),
    camera: () => ({ aim: async () => null, start: async () => null, stop: nothing, isRunning: false }),
    store: {
      load: async () => ({ meta: tripodMetaOf(skipDistance(state), keys, 5, { roomName: 'Hall', projectId: null }), banks: keys.map((id) => ({ id, files: photos() })) }),
      save: async () => true, deleteSpot: async () => undefined, clear: async () => undefined,
    },
    later: nothing, sent: nothing, seen: { get: () => true, set: nothing },
  } as Parameters<typeof openTripodPage>[1])
  await settle()
  await tap(doc, 'tripod-send')
  return doc.getElementById('tripod')!
}

/** The screens with a button for it, and what each says of a server that is really away. */
const WITH_A_BUTTON = [
  { name: 'a room\'s page', show: openRoom, away: cantRead('scan'), asks: 'room-page-signed-out', then: 'room-page-look' },
  // Share closes before the sign-in opens, so nothing is behind it.
  { name: 'Share', show: openShareSheet, away: cantReach('scan') },
  { name: 'Video', show: sendVideo, away: noAnswer('scan'), asks: 'upload-sign-in', then: 'upload-send' },
  { name: 'Tripod', show: sendTripod, away: notAnswering('scan'), asks: 'tripod-sign-in', then: 'tripod-send' },
]

for (const app of APPS) {
  for (const { name, show, away, asks, then } of WITH_A_BUTTON) {
    test(`${app}, a Hub with both defaults, ${name}: it asks for a sign-in that works, and says that the server is away only when it is`, async () => {
      for (const fault of ENDED) {
        // Only an account whose fresh list still includes Home may reopen Hall. Signed in again, the server reads Hall: a
        // room it can't read has no way into the 3D view.
        const scan = show === openRoom ? homeScan() : undefined
        const doc = await until(fault, app, scan)
        const screen = await show(doc)
        assert.ok(screen.textContent.includes(ASKS), `${fault}: ${screen.textContent}`)
        assert.ok(!screen.textContent.includes(away.split('.')[0]!), `${fault}: ${screen.textContent}`)
        press(screen, 'Sign in')
        await settle()
        const signIn = doc.body.querySelector('.fp-server-sign-in')
        assert.ok(signIn, 'the sign-in opens')
        assert.deepEqual(labels(signIn), [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel], 'with the account alone, which that login lets through')
        if (!asks) continue
        await approve()
        press(signIn, SIGN_IN_COPY.title)
        await settle(() => doc.body.querySelector('.fp-found') !== null)
        press(doc.body.querySelector('.fp-found')!, SIGN_IN_COPY.connect)
        await settle(() => doc.getElementById(asks) === null)
        assert.equal(doc.getElementById(asks), null, `${fault}: it asks no longer`)
        assert.ok(doc.getElementById(then), 'and goes on where it was')
        if (show === openRoom) {
          // Booleans, so a failure names no element: printing the fake page's tree would take the run down.
          assert.equal((doc.getElementById(then) as unknown as HTMLButtonElement).disabled, false, `${fault}: Look around in 3D opens Hall`)
          assert.equal(top(doc).textContent.includes(away.split('.')[0]!), false, `${fault}: and the server is not said to be away`)
        }
      }
      const screen = await show(await until('away', app))
      assert.ok(screen.textContent.includes(away), screen.textContent)
      assert.ok(!labels(screen).includes('Sign in'), labels(screen).join(', '))
      assert.deepEqual(world.strayed, [])
    })
  }

  test(`${app}, a Hub with both defaults, a room's page: the server away and back, its Try again brings the ways into the 3D view back`, async () => {
    const doc = await until('away', app, homeScan())
    // The server's report says what Make more offers: a page opened while the server is away hasn't read it.
    let reports = 0
    const page = await openRoom(doc, {
      readInventory: async () => (world.scanAway ? null : []),
      stages: async () => {
        if (world.scanAway) return null
        reports += 1
        return readServerStages({ pipelines: [{ id: 'lingbot-map-reconstruct', status: 'ready' }] })
      },
    })
    assert.ok(page.textContent.includes(cantRead('scan')), page.textContent)
    // Booleans, so a failure names no element: printing the fake page's tree would take the run down.
    assert.equal(doc.getElementById('room-page-look') === null, true, 'no Look around in 3D while the server is away')
    world.scanAway = false
    await settle()
    assert.equal(doc.getElementById('room-page-look') === null, true, 'the page asks the server again only when told to')
    press(page, SERVER_PROBLEM_COPY.tryAgain)
    await settle(() => doc.getElementById('room-page-look') !== null)
    assert.equal((doc.getElementById('room-page-look') as unknown as HTMLButtonElement | null)?.disabled, false, 'Look around in 3D opens Hall')
    assert.equal(page.textContent.includes(cantRead('scan').split('.')[0]!), false, 'and the server is not said to be away')
    assert.equal(doc.getElementById('room-page-try-again') === null, true, 'with nothing left to try again')
    await settle(() => doc.getElementById('room-page-make') !== null)
    assert.equal(doc.getElementById('room-page-make') !== null, true, "and Make more, from the server's report read once it answers")
    assert.equal(reports, 1)
    assert.deepEqual(world.strayed, [])
  })

  test(`${app}, a Hub with both defaults, Ask an AI: an assistant can't pass the login, signed in or not, and the server is there`, async () => {
    for (const fault of [null, ...ENDED]) {
      const doc = await connectedBefore({ login: true, signIn: false, app })
      if (fault) await setFault(fault)
      const page = await openAsk(doc)
      assert.ok(page.textContent.includes(accessSignIn('scan')), `${fault}: ${page.textContent}`)
      assert.ok(!page.textContent.includes(cantReach('scan')))
      // It is asked as an assistant would ask: the app's own sign-in would hide the login.
      assert.deepEqual(world.asked.filter((one) => one.path === '/api/mcp' && one.token !== null), [])
    }
    const page = await openAsk(await until('away', app))
    assert.ok(page.textContent.includes(cantReach('scan')), page.textContent)
    assert.deepEqual(world.strayed, [])
  })

  test(`${app}, a Hub with both defaults, requests with no page of their own: a login that asks for a sign-in is not a server that is away`, async () => {
    const join = () => requestRoom({ kind: 'join', code: '00123456' }, SCAN, new AbortController().signal)
    const reason = (expected: string) => (error: unknown) => error instanceof RoomError && error.reason === expected
    const sent = 'sess-11111111-1111-4111-8111-111111111111'
    for (const fault of ENDED) {
      await until(fault, app)
      assert.deepEqual(await readPlaces(), { ok: false, problem: 'sign-in' }, fault)
      assert.deepEqual(await readPlaceWorld(HOME.projectId), { ok: false, problem: 'sign-in' }, fault)
      await assert.rejects(join(), reason('sign-in'), fault)
      new KeyframeSessionLedger().add(sent)
      assert.equal(await settingsPhotos().deleteSent(), 'Your server asks you to sign in again. Nothing more was deleted.', fault)
      assert.equal(settingsPhotos().walks, 1, 'and it can be asked for again')
    }
    await until('away', app)
    assert.deepEqual(await readPlaces(), { ok: false, problem: 'offline' })
    assert.deepEqual(await readPlaceWorld(HOME.projectId), { ok: false, problem: 'offline' })
    await assert.rejects(join(), reason('offline'))
    new KeyframeSessionLedger().add(sent)
    assert.equal(await settingsPhotos().deleteSent(), 'Could not reach your server. Nothing more was deleted.')
  })
}

/** A binary glTF whose scene is empty: enough for a server to hold a scan of. */
function emptyGlb(): Uint8Array {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }] }).padEnd(64))
  const head = Buffer.alloc(20)
  ;[0x46546c67, 2, 20 + json.length, json.length, 0x4e4f534a].forEach((word, index) => head.writeUInt32LE(word, index * 4))
  return Buffer.concat([head, json])
}

test('past the Hub login, with Scan sign-in off, a phone saves a scan, sends an upload it kept, and lists and opens what it saved', async (t) => {
  const server = await startServer({ HUB_DEVICE_ID: 'hub-1' })
  t.after(() => server.stop())
  const scan: Scan = (path, init) => nodeFetch(`http://127.0.0.1:${server.port}${path}`, { ...init, redirect: 'manual' })
  for (const app of ['android', 'ios'] as const) {
    assert.equal(await connectWithAccount(open({ login: true, signIn: false, app, scan })), SCAN, server.log())
    const before = world.asked.length

    const made = await fetch(apiUrl('/projects'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `Kitchen ${app}` }),
    })
    assert.equal(made.status, 201)
    const { projectId } = await made.json() as { projectId: string }

    // A finished walk, as the outbox binds it and sends it (src/capture/scan-outbox-page.ts).
    const walk = await startDestination()
    assert.match(walk?.hubScope ?? '', /^[0-9a-f-]{36}$/)
    assert.deepEqual(walk, { server: SCAN, subject: null, hubScope: walk?.hubScope })
    const body = { glb: emptyGlb(), metadata: JSON.stringify({ projectId, scanName: `Walk ${app}`, poseCount: 12 }), roomPlan: null, crops: [] }
    const saved = await sendScan(destinationFetch(globalThis.fetch, walk!), body, `walk-${app}.glb`, `walk-${app}`)
    assert.equal(saved.status, 200, server.log())
    const { filename } = await saved.json() as { filename: string }

    // An upload the phone could not send at first, which its page queue keeps and sends again.
    const kept = new Map<string, QueuedRequest>()
    const queue = createPageUploadQueue({
      store: {
        keys: async () => [...kept.keys()],
        getAll: async () => [...kept.values()],
        put: async (record) => { kept.set(record.id, record) },
        delete: async (id) => { kept.delete(id) },
      },
      fetch: globalThis.fetch, notify: () => undefined, server: apiBase, credential: shellSessionToken,
    })
    const summary = new FormData()
    summary.append('file', new File(['# Walk'], `walk-${app}.md`, { type: 'text/markdown' }))
    world.offline = true
    assert.equal((await queue.fetch(apiUrl('/upload-summary'), { method: 'POST', body: summary })).status, 202)
    assert.equal(kept.size, 1)
    world.offline = false
    await queue.flush()
    assert.equal(kept.size, 0, 'the kept upload was sent')
    assert.ok((await readdir(server.summariesDir, { recursive: true })).some((name) => name.includes(`walk-${app}`)), 'and the server has it')

    const listed = await (await fetch(apiUrl('/scans'))).json() as { filename: string }[]
    assert.ok(listed.some((one) => one.filename === filename), 'the scan is listed')
    const place = await readPlaceWorld(projectId)
    assert.ok(place.ok, `the Place opens: ${JSON.stringify(place)}`)
    assert.ok(place.value.scans.some((one) => one.filename === filename), 'with the scan in it')
    assert.equal((await fetch(apiUrl(`/worlds/project-${projectId}`))).status, 200, 'and in the editor')

    const later = world.asked.slice(before)
    assert.ok(later.length > 8)
    assert.deepEqual(later.filter((one) => one.token !== TOKEN), [], 'every request carried the token')
    assert.deepEqual(world.strayed, [])
  }
})
