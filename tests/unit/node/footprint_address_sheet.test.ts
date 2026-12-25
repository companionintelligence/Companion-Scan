/**
 * Type the address (A03) while it checks the server. Back, Escape, the scrim, a drag, the browser closing the dialog
 * itself and the busy sheet's Cancel each stop the check: the sheet stays up with the address as typed, ready to change.
 * Once the address is saved the sheet waits for the next page, and if that page doesn't come up it is an ordinary sheet
 * again. Drawn in a fake DOM (tests/support/fake-dom.ts) on the page's shared back stack, so it has a file of its own.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_address_sheet.test.ts
 */
import test, { after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { ADDRESS_COPY, openAddressSheet, type AddressSheetOptions } from '../../../src/ui/fp/first-run.ts'
import { asDocument, fake, FakeDocument, FakeEvent, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const ADDRESS = 'scan.example.ts.net'
/** The sheet's controls as the tests read them. The fake DOM keeps `hidden` and `readOnly` as plain properties. */
type Control = FakeElement & { hidden: boolean, readOnly: boolean }

/** A request that never answers by itself: it fails only when its signal is aborted, as fetch does. */
function hang(init?: RequestInit): Promise<never> {
  return new Promise<never>((_, reject) => {
    const signal = init?.signal
    if (signal?.aborted) reject(signal.reason)
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

// The shared back stack reads the page's own history the first time a layer opens and keeps it, so every test in this
// file uses the same one. Each test leaves it as it found it, with no sheet up.
const history = new FakeHistory()
const globals = globalThis as unknown as { window?: unknown, fetch: typeof fetch }
const pageBefore = globals.window
globals.window = { history, addEventListener: history.addEventListener.bind(history) }
after(() => { globals.window = pageBefore })

/** The address sheet on that page, with `fetchFn` as the page's fetch. Put back after the test. */
function addressSheet(t: TestContext, fetchFn: typeof fetch, onConnected: AddressSheetOptions['onConnected'] = async () => {}) {
  const fetchBefore = globals.fetch
  globals.fetch = fetchFn
  t.after(() => { globals.fetch = fetchBefore })
  const fakeDoc = new FakeDocument()
  const sheet = openAddressSheet({ doc: asDocument(fakeDoc), onConnected, onCompanion: () => {} })
  const dialog = fake(sheet.element)
  dialog.rect = { top: 600, left: 0, width: 411, height: 360 }
  const input = dialog.querySelector('input')! as Control
  const [connect, cancel] = dialog.querySelectorAll('.fp-sheet-actions button') as Control[]
  assert.ok(connect)
  const back = async () => {
    history.back()
    history.flush()
    await settle()
    history.flush()
  }
  return { sheet, dialog, input, connect, cancel, back }
}

test('Back, Escape, the scrim, a drag and the browser closing the dialog stop a check under way and leave the address to change', async (t) => {
  const asked: RequestInit[] = []
  // The server's health check never answers by itself; every other request fails at once.
  const ui = addressSheet(t, (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/health')) {
      asked.push(init ?? {})
      return hang(init)
    }
    throw new TypeError('Failed to fetch')
  }) as typeof fetch)
  const { dialog, input, connect, sheet } = ui
  const cancel = ui.cancel!
  assert.equal(cancel.hidden, true, 'no Cancel until a check runs')

  const routes: Array<[string, () => Promise<void> | void]> = [
    ['Back', () => ui.back()],
    ['Escape', () => { dialog.dispatchEvent(new FakeEvent('cancel')) }],
    ['a tap on the scrim', () => { dialog.click({ clientX: 200, clientY: 300 }) }],
    ['a drag down', () => {
      const grab = dialog.querySelector('.fp-sheet-top')!
      grab.dispatchEvent(new FakeEvent('pointerdown', { clientY: 610, pointerId: 1 }))
      grab.dispatchEvent(new FakeEvent('pointerup', { clientY: 900, pointerId: 1 }))
    }],
    ['the browser closing the dialog', () => { dialog.close() }],
  ]
  for (const [how, leave] of routes) {
    input.value = ADDRESS
    connect.click()
    await settle()
    assert.equal(dialog.getAttribute('aria-busy'), 'true', `${how}: Connecting`)
    assert.equal(input.readOnly, true, `${how}: the address is locked while it checks`)
    assert.equal(cancel.hidden, false, `${how}: Cancel shows while it checks`)
    await leave()
    history.flush()
    await settle()
    history.flush()
    assert.equal(sheet.open, true, how)
    assert.ok(dialog.open, `${how}: the dialog is up`)
    assert.equal(history.depth, 1, `${how}: its entry is back`)
    assert.equal(asked.at(-1)?.signal?.aborted, true, `${how}: the health check is stopped`)
    assert.equal(dialog.getAttribute('aria-busy'), null, `${how}: no longer Connecting`)
    assert.equal(input.readOnly, false, `${how}: the address can be changed`)
    assert.equal(input.value, ADDRESS, `${how}: the address is as typed`)
    assert.equal(cancel.hidden, true, `${how}: Cancel goes`)
    assert.doesNotMatch(dialog.textContent, new RegExp(ADDRESS_COPY.noAnswer.slice(0, 20)), `${how}: no error for a check that was stopped`)
  }
  assert.equal(asked.length, routes.length, 'each Connect asked the server once')
  // With no check under way the sheet closes on Back as any sheet does.
  await ui.back()
  assert.equal(sheet.open, false)
  assert.equal(history.depth, 0)
})

test('Cancel on the busy sheet stops the check, an answer that comes late changes nothing and Connect checks again', async (t) => {
  const health: Array<() => void> = []
  // The first health check ignores its signal and fails only when the test says so, as a slow network might.
  const ui = addressSheet(t, (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/health')) {
      if (health.length === 0) {
        await new Promise<void>((resolve) => { health.push(resolve) })
        throw new TypeError('Failed to fetch')
      }
      health.push(() => {})
      return hang(init)
    }
    throw new TypeError('Failed to fetch')
  }) as typeof fetch)
  const { dialog, input, connect, sheet } = ui
  const cancel = ui.cancel!
  input.value = ADDRESS
  connect.click()
  await settle()
  assert.equal(dialog.getAttribute('aria-busy'), 'true')
  cancel.click()
  await settle()
  assert.equal(sheet.open, true)
  assert.equal(dialog.getAttribute('aria-busy'), null)
  assert.equal(input.readOnly, false)
  assert.equal(cancel.hidden, true)

  // The stopped check's answer arrives: the sheet says nothing about it and stays as it was.
  health[0]!()
  await settle()
  await settle()
  assert.equal(dialog.getAttribute('aria-busy'), null)
  assert.doesNotMatch(dialog.textContent, new RegExp(ADDRESS_COPY.noAnswer.slice(0, 20)))

  connect.click()
  await settle()
  assert.equal(health.length, 2, 'Connect asks the server again')
  assert.equal(dialog.getAttribute('aria-busy'), 'true')
  assert.equal(cancel.hidden, false)
  // The page's back stack is shared by the tests, so the sheet leaves it: Back stops this check, a second Back closes it.
  await ui.back()
  assert.equal(sheet.open, true)
  await ui.back()
  assert.equal(sheet.open, false)
})

test('Back also stops the sign-in questions that follow a health check that answered', async (t) => {
  const asked: Record<string, RequestInit> = {}
  // /health answers. /authenticate/whoami and /authenticate/status never answer by themselves.
  const ui = addressSheet(t, (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/health')) return Response.json({ status: 'ok', model: 'mock' })
    asked[new URL(url).pathname] = init ?? {}
    return hang(init)
  }) as typeof fetch)
  const { dialog, input, connect, sheet } = ui
  input.value = ADDRESS
  connect.click()
  for (let i = 0; i < 5 && !asked['/authenticate/whoami']; i++) await settle()
  assert.ok(asked['/authenticate/whoami'], 'the sign-in check is under way')
  await ui.back()
  assert.equal(asked['/authenticate/whoami']?.signal?.aborted, true, 'the sign-in check is stopped')
  await settle()
  assert.equal(asked['/authenticate/status'], undefined, 'nothing more is asked')
  assert.equal(sheet.open, true)
  assert.equal(dialog.getAttribute('aria-busy'), null)
  assert.equal(input.value, ADDRESS)
  await ui.back()
  assert.equal(sheet.open, false)
})

test('once the address is saved the sheet waits for the next page, and a next page that never comes up leaves it to Back', async (t) => {
  let nextPage: (() => void) | undefined
  // A Scan server with sign-in off: /health answers and /authenticate/whoami is not there.
  const ui = addressSheet(t, (async (input: string | URL | Request) => {
    const url = String(input)
    if (url.endsWith('/health')) return Response.json({ status: 'ok', model: 'mock' })
    if (url.endsWith('/authenticate/whoami')) return new Response(null, { status: 404 })
    throw new TypeError('Failed to fetch')
  }) as typeof fetch, () => new Promise<void>((resolve) => { nextPage = resolve }))
  const { dialog, input, connect, cancel, sheet } = ui
  input.value = ADDRESS
  connect.click()
  for (let i = 0; i < 5 && !nextPage; i++) await settle()
  assert.ok(nextPage, 'the server answered and the next page is on its way')
  assert.equal(dialog.getAttribute('aria-busy'), 'true', 'still Connecting')
  assert.notEqual(cancel?.hidden, false, 'nothing left for Cancel to stop')
  await ui.back()
  assert.equal(sheet.open, true, 'Back waits for the next page')
  assert.equal(dialog.getAttribute('aria-busy'), 'true')

  // The next page returns without closing the sheet, as the first room does once the first run has ended.
  nextPage()
  await settle()
  assert.equal(dialog.getAttribute('aria-busy'), null, 'an ordinary sheet again')
  assert.equal(input.readOnly, false)
  await ui.back()
  assert.equal(sheet.open, false, 'Back closes it')
  assert.equal(history.depth, 0)
})
