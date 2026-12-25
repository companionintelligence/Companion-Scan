/**
 * Type the address (A03) while it checks the server: the sheet stays up through Back, Escape, the scrim, a drag and
 * the browser closing the dialog itself. It closes as any sheet does once the check has answered. Drawn in a fake DOM
 * (tests/support/fake-dom.ts) on the page's shared back stack, so it has a file of its own.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_address_sheet.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { ADDRESS_COPY, openAddressSheet } from '../../../src/ui/fp/first-run.ts'
import { asDocument, fake, FakeDocument, FakeEvent, FakeHistory } from '../../support/fake-dom.ts'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test('while it reads Connecting the address sheet stays up and closes on Back once the check has answered', async () => {
  const history = new FakeHistory()
  const globals = globalThis as unknown as { window?: unknown, fetch: typeof fetch }
  const before = { window: globals.window, fetch: globals.fetch }
  // The shared back stack reads the page's own history the first time a layer opens.
  globals.window = { history, addEventListener: history.addEventListener.bind(history) }
  const health: { answer?: () => void } = {}
  // The server's health check hangs until the test lets it fail; every other request fails at once.
  globals.fetch = (async (input: string | URL | Request) => {
    if (String(input).endsWith('/health') && !health.answer) {
      await new Promise<void>((resolve) => { health.answer = resolve })
    }
    throw new TypeError('Failed to fetch')
  }) as typeof fetch
  try {
    const fakeDoc = new FakeDocument()
    const sheet = openAddressSheet({ doc: asDocument(fakeDoc), onConnected: async () => {}, onCompanion: () => {} })
    const dialog = fake(sheet.element)
    dialog.rect = { top: 600, left: 0, width: 411, height: 360 }
    const input = dialog.querySelector('input')!
    input.value = 'scan.example.ts.net'
    dialog.querySelector('.fp-sheet-actions button')!.click()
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
    history.back()
    history.flush()
    await settle()
    history.flush()
    assert.equal(sheet.open, false, 'Back closes it once the check has answered')
    assert.equal(history.depth, 0)
  } finally {
    globals.window = before.window
    globals.fetch = before.fetch
  }
})
