/**
 * Type the address (A03) while it checks the server: the sheet stays up through Back, Escape, the scrim, a drag and
 * the browser closing the dialog itself. It closes as any sheet does once the check has answered, and once a next page
 * that never came up has left it. Drawn in a fake DOM (tests/support/fake-dom.ts) on the page's shared back stack, so it
 * has a file of its own.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_address_sheet.test.ts
 */
import test, { after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { ADDRESS_COPY, openAddressSheet, type AddressSheetOptions } from '../../../src/ui/fp/first-run.ts'
import { asDocument, fake, FakeDocument, FakeEvent, FakeHistory } from '../../support/fake-dom.ts'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const ADDRESS = 'scan.example.ts.net'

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
  const input = dialog.querySelector('input')!
  const connect = dialog.querySelector('.fp-sheet-actions button')!
  const back = async () => {
    history.back()
    history.flush()
    await settle()
    history.flush()
  }
  return { sheet, dialog, input, connect, back }
}

test('while it reads Connecting the address sheet stays up and closes on Back once the check has answered', async (t) => {
  const health: { answer?: () => void } = {}
  // The server's health check hangs until the test lets it fail; every other request fails at once.
  const ui = addressSheet(t, (async (input: string | URL | Request) => {
    if (String(input).endsWith('/health') && !health.answer) {
      await new Promise<void>((resolve) => { health.answer = resolve })
    }
    throw new TypeError('Failed to fetch')
  }) as typeof fetch)
  const { dialog, input, connect, sheet } = ui
  input.value = ADDRESS
  connect.click()
  await settle()
  assert.equal(dialog.getAttribute('aria-busy'), 'true', 'Connecting')
  assert.equal(history.depth, 1)

  const stillUp = async (how: string) => {
    history.flush()
    await settle()
    history.flush()
    assert.equal(sheet.open, true, how)
    assert.ok(dialog.open, `${how}: the dialog is up`)
    assert.equal(history.depth, 1, `${how}: its entry is back`)
  }
  history.back()
  await stillUp('Back')
  dialog.dispatchEvent(new FakeEvent('cancel'))
  await stillUp('Escape')
  dialog.click({ clientX: 200, clientY: 300 })
  await stillUp('a tap on the scrim')
  const grab = dialog.querySelector('.fp-sheet-top')!
  grab.dispatchEvent(new FakeEvent('pointerdown', { clientY: 610, pointerId: 1 }))
  grab.dispatchEvent(new FakeEvent('pointerup', { clientY: 900, pointerId: 1 }))
  await stillUp('a drag down')
  dialog.close()
  await stillUp('the browser closing the dialog')

  // The check answers: no answer from that address, so the field says so and the sheet is an ordinary sheet again.
  assert.ok(health.answer, 'the health check is waiting')
  health.answer()
  await settle()
  await settle()
  assert.equal(dialog.getAttribute('aria-busy'), null)
  assert.equal(sheet.open, true)
  assert.match(dialog.textContent, new RegExp(ADDRESS_COPY.noAnswer.slice(0, 20)))
  // It still asks. The answer is now yes: the second traversal closes it.
  await ui.back()
  assert.equal(sheet.open, false, 'Back closes it once the check has answered')
  assert.equal(history.depth, 0)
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
  const { dialog, input, connect, sheet } = ui
  input.value = ADDRESS
  connect.click()
  for (let i = 0; i < 5 && !nextPage; i++) await settle()
  assert.ok(nextPage, 'the server answered and the next page is on its way')
  assert.equal(dialog.getAttribute('aria-busy'), 'true', 'still Connecting')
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
