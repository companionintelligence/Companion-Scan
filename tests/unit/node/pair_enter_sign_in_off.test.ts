/**
 * The page a phone types its sign-in code into (`/pair.html?enter=1`, src/pair/main.ts) asks the server first whether
 * sign-in is on. On a server with sign-in off it said "Enter your sign-in code", took the eight letters and only then,
 * when the join answered 404, said device sign-in is unavailable. The computer's page (`/pair.html`) has always said it
 * at once.
 *
 * The page runs against a stand-in DOM built from pair.html's own elements, as in pair_page_no_app_scheme.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { FakeWindow } from './support/fake-event-dom.ts'

const ROOT = new URL('../../../', import.meta.url)
const ORIGIN = 'https://scan.example.invalid:18443'

// The QR renderer sits on the vendored encoder, which Node cannot strip. The code page draws no QR.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../ui/qr-code.ts' && context.parentURL?.includes('/src/pair/main.ts')) {
      return { url: 'data:text/javascript,' + encodeURIComponent('export function qrCodeSvg() { return "" }'), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

type Status = { enabled: boolean } | 'unreachable' | 404

/** Opens `/pair.html?enter=1` with `/authenticate/status` answering `status`, and returns what the page shows. */
async function openCodePage(status: Status, run: string) {
  const win = new FakeWindow()
  const doc = win.document
  for (const [, tag, attributes] of readFileSync(new URL('pair.html', ROOT), 'utf8').matchAll(/<(\w+)([^>]*)>/g)) {
    if (!['a', 'h1', 'p', 'nav', 'div', 'form', 'input', 'output', 'aside', 'button', 'span', 'strong', 'li', 'footer', 'header', 'section', 'label'].includes(tag!)) continue
    const element = doc.createElement(tag!)
    element.id = /\sid="([^"]+)"/.exec(attributes!)?.[1] ?? ''
    element.hidden = /\shidden(?=[\s>]|$)/.test(attributes!)
    doc.body.append(element)
  }
  const asked: string[] = []
  Object.assign(win, { top: win, self: win, setTimeout, clearTimeout, setInterval, clearInterval })
  Object.assign(globalThis, {
    window: win,
    document: doc,
    location: { hash: '', search: '?enter=1', origin: ORIGIN, host: new URL(ORIGIN).host, replace() {}, reload() {} },
    history: { replaceState() {} },
    fetch: async (url: string) => {
      asked.push(url)
      if (url !== '/authenticate/status') return new Promise(() => {})
      if (status === 'unreachable') throw new TypeError('fetch failed')
      if (status === 404) return new Response('Not Found', { status: 404 })
      return Response.json(status)
    },
  })
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' }, configurable: true })
  await import('../../../src/pair/main.ts?enter=' + run)
  const byId = (id: string) => doc.body.findAll(() => true).find(element => element.id === id)!
  // The page asks once and draws what it was told.
  await new Promise(resolve => setTimeout(resolve, 20))
  return {
    asked,
    title: byId('title').textContent,
    message: byId('message').textContent,
    form: !byId('manual').hidden,
    actions: byId('actions').children.map(choice => choice.textContent),
  }
}

function clean(t: { after: (fn: () => void) => void }) {
  t.after(() => {
    for (const name of ['window', 'document', 'location', 'history', 'fetch', 'navigator']) Reflect.deleteProperty(globalThis, name)
  })
}

test('with sign-in off the code page says device sign-in is unavailable and asks for no code', async t => {
  clean(t)
  const page = await openCodePage({ enabled: false }, 'off')
  assert.equal(page.title, 'Device sign-in is unavailable')
  assert.equal(page.message, 'This server needs Companion Account sign-in enabled and a version of Scan that supports QR sign-in.')
  assert.equal(page.form, false)
  assert.deepEqual(page.actions, ['Back to Scan'])
  assert.deepEqual(page.asked, ['/authenticate/status'])
})

test('with sign-in on the code page asks for the eight letters', async t => {
  clean(t)
  const page = await openCodePage({ enabled: true }, 'on')
  assert.equal(page.title, 'Enter your sign-in code')
  assert.equal(page.form, true)
  assert.deepEqual(page.actions, ['Back to Scan'])
  assert.deepEqual(page.asked, ['/authenticate/status'])
})

test('a server that cannot say still gets the code form, and the code\'s own answer says what is wrong', async t => {
  clean(t)
  for (const [status, run] of [['unreachable', 'down'], [404, 'old']] as const) {
    const page = await openCodePage(status, run)
    assert.equal(page.title, 'Enter your sign-in code', String(status))
    assert.equal(page.form, true, String(status))
  }
})
