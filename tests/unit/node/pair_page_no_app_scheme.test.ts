/**
 * The sign-in invitation never leaves a first-party page through an app's URL scheme.
 *
 * A phone that reads the computer's sign-in QR with its camera app opens `/pair.html#<invite>` (src/pair/main.ts). Any app
 * on the phone can register `com.companionintelligence.scan` or one of its variants. Whichever app answers a link to that
 * scheme holds the invitation: it can show the six digits the person expects and take the session the person approves on
 * the computer. So the page links to no app. It says which app to open and which of its buttons reads the QR. The
 * invitation reaches the server only when the person chooses to continue in the browser. The Scan apps keep their scheme
 * handlers (src/shared/shell-sign-in.ts, the Quest app's ImmersiveActivity), which these tests do not cover.
 *
 * The page runs here against a stand-in DOM built from pair.html's own elements. The real page, with its real QR, is
 * driven by tests/mock-qr-sign-in.spec.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { FakeElement, FakeWindow } from './support/fake-event-dom.ts'

const ROOT = new URL('../../../', import.meta.url)
const ORIGIN = 'https://scan.example.invalid:18443'
const INVITE = 'K'.repeat(43)

// The QR renderer sits on the vendored encoder, which Node cannot strip. A phone opening an invitation draws no QR.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../ui/qr-code.ts' && context.parentURL?.includes('/src/pair/main.ts')) {
      return { url: 'data:text/javascript,' + encodeURIComponent('export function qrCodeSvg() { return "" }'), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

interface Sent { url: string; body: string; credentials: unknown }

/** Opens `/pair.html#<invite>` as `userAgent` would and returns what the page drew and sent. */
async function openInvitation(userAgent: string, run: number) {
  const win = new FakeWindow()
  const doc = win.document
  // Every element pair.html declares, with its id, link and hidden state, so its static links are checked too.
  for (const [, tag, attributes] of readFileSync(new URL('pair.html', ROOT), 'utf8').matchAll(/<(\w+)([^>]*)>/g)) {
    if (!['a', 'h1', 'p', 'nav', 'div', 'form', 'input', 'output', 'aside', 'button', 'span', 'strong', 'li', 'footer', 'header', 'section'].includes(tag!)) continue
    const element = doc.createElement(tag!)
    element.id = /\sid="([^"]+)"/.exec(attributes!)?.[1] ?? ''
    const href = /\shref="([^"]+)"/.exec(attributes!)?.[1]
    if (href !== undefined) Object.assign(element, { href })
    element.hidden = /\shidden(?=[\s>]|$)/.test(attributes!)
    doc.body.append(element)
  }
  const sent: Sent[] = []
  const addresses: string[] = []
  Object.assign(win, { top: win, self: win, setTimeout, clearTimeout, setInterval, clearInterval })
  Object.assign(globalThis, {
    window: win,
    document: doc,
    location: {
      hash: '#' + INVITE, search: '', origin: ORIGIN, host: new URL(ORIGIN).host,
      replace: (url: string) => addresses.push(url), reload: () => addresses.push('reload'),
    },
    history: { replaceState: (_state: unknown, _title: string, url: string) => addresses.push(url) },
    // Held open, so the page waits for the server and starts no timer.
    fetch: (url: string, init: RequestInit) => {
      sent.push({ url, body: String(init.body), credentials: init.credentials })
      return new Promise(() => {})
    },
  })
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent }, configurable: true })
  await import('../../../src/pair/main.ts?agent=' + run)
  const elements = doc.body.findAll(() => true)
  const byId = (id: string) => elements.find(element => element.id === id)!
  return { doc, elements, sent, addresses, message: byId('message').textContent, actions: byId('actions') }
}

const browserOnly = ' Or continue in this browser.'
const agents = [
  ['Android OculusBrowser Quest 3', 'Open Scan for Quest and choose Scan QR to read the code on your computer.'],
  ['Android PICO Browser', 'Open Scan WebXR and choose Enter code or scan QR. Use the server address and the eight letters on your computer.'],
  ['Android XR', 'Open Scan WebXR and choose Enter code or scan QR. Use the server address and the eight letters on your computer.'],
  ['Android XREAL', 'Open Scan WebXR and choose Enter code or scan QR. Use the server address and the eight letters on your computer.'],
  ['Mozilla/5.0 (Linux; Android 15; Pixel 9)', 'Open Companion Scan and choose Scan sign-in QR to read the code on your computer. In Scan WebXR choose Enter code or scan QR.'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'Open Companion Scan and choose Scan sign-in QR to read the code on your computer.'],
] as const

agents.forEach(([agent, guidance], run) => {
  test(`the invitation page on ${agent} names the app that reads the QR and links to no app`, async t => {
    t.after(() => {
      for (const name of ['window', 'document', 'location', 'history', 'fetch', 'navigator']) Reflect.deleteProperty(globalThis, name)
    })
    const page = await openInvitation(agent, run)
    // Every link on the page, static or drawn, stays on the Scan server's origin.
    const links = page.elements.filter(element => element.tagName === 'A').map(element => String((element as FakeElement & { href?: string }).href))
    assert.ok(links.length > 0)
    for (const href of links) assert.equal(new URL(href, ORIGIN).origin, ORIGIN, href)
    // The invitation is in no link, text or markup. It has left the address bar too.
    for (const element of page.elements) {
      for (const value of [element.textContent, element.innerHTML, String((element as FakeElement & { href?: string }).href ?? '')]) {
        assert.ok(!value.includes(INVITE), `${element.tagName}#${element.id} carries the invitation`)
      }
    }
    assert.deepEqual(page.doc.markupWritten.filter(markup => markup.includes(INVITE)), [])
    assert.deepEqual(page.addresses, ['/pair.html?enter=1'])
    assert.deepEqual(page.sent, [])
    assert.equal(page.message, guidance + browserOnly)
    // The one way on from this page is to continue in the browser. The invitation then goes to this server alone.
    const choices = page.actions.children
    assert.deepEqual(choices.map(choice => [choice.tagName, choice.textContent]), [['BUTTON', 'Use this browser']])
    choices[0]!.click()
    assert.equal(page.sent.length, 1)
    assert.equal(page.sent[0]!.url, '/authenticate/pair/join')
    assert.equal(page.sent[0]!.credentials, 'same-origin')
    assert.equal(JSON.parse(page.sent[0]!.body).invite, INVITE)
  })
})

/** Every file under `dir` that a browser or the server serves or runs, skipping the vendored encoder. */
function sources(dir: URL): URL[] {
  return readdirSync(dir).flatMap(name => {
    const entry = new URL(name, dir)
    if (statSync(entry).isDirectory()) return name === 'third-party' ? [] : sources(new URL(name + '/', dir))
    return /\.(ts|mts|js|mjs|html|rs)$/.test(name) ? [entry] : []
  })
}

test('no first-party page, server route or desktop source builds a link to an app\'s pair host', () => {
  const files = [
    ...sources(new URL('src/', ROOT)), ...sources(new URL('server/', ROOT)), ...sources(new URL('public/', ROOT)),
    ...sources(new URL('desktop/src-tauri/src/', ROOT)),
    ...readdirSync(ROOT).filter(name => name.endsWith('.html')).map(name => new URL(name, ROOT)),
  ]
  assert.ok(files.some(file => file.pathname.endsWith('/src/pair/main.ts')))
  const found = files.filter(file => readFileSync(file, 'utf8').includes('://pair')).map(file => file.pathname.slice(ROOT.pathname.length))
  assert.deepEqual(found, [])
})
