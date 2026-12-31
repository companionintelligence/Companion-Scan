/**
 * "Phone on this network" in the desktop editor (src/viewer/phone-server.ts): what a phone is given to open, and what
 * the panel asks the app (desktop/src-tauri/src/phone_server.rs, whose own tests cover the server).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PHONE_SERVER_FIREWALL,
  PHONE_SERVER_NO_SERVER,
  PHONE_SERVER_PLAIN_CAPTION,
  PHONE_SERVER_WARNING,
  createPhoneServerPanel,
  phoneLink,
  sameServer,
  type PhoneServerStatus,
} from '../../../src/viewer/phone-server.ts'

const BASE = 'https://192.168.1.4:8443'

test("a phone opens the Place's scanner link on this computer's address", () => {
  assert.deepEqual(phoneLink(BASE, 'https://scan.example.ts.net/scanner.html?world=w1&token=t'),
    { url: `${BASE}/scanner.html?world=w1&token=t`, grantsAccess: true })
  // A link with no key names the Place and grants nothing: the phone signs in (src/viewer/device-link.ts, `phoneScan`).
  assert.deepEqual(phoneLink(BASE, '/scanner.html?world=w1'), { url: `${BASE}/scanner.html?world=w1`, grantsAccess: false })
  assert.deepEqual(phoneLink(BASE, 'https://scan.example/scanner.html?project=proj-1'), { url: `${BASE}/scanner.html?project=proj-1`, grantsAccess: false })
  assert.deepEqual(phoneLink(BASE, undefined), { url: `${BASE}/`, grantsAccess: false })
})

test('a server address is the same one when its origin is', () => {
  assert.equal(sameServer('https://scan.example', 'https://scan.example:443/'), true)
  assert.equal(sameServer('https://scan.example', 'https://other.example'), false)
  assert.equal(sameServer('', 'https://scan.example'), false)
})

/** What the panel uses of an element. */
class Fake {
  tag: string
  className = ''
  textContent = ''
  type = ''
  disabled = false
  children: Fake[] = []
  private handlers: Array<() => void> = []
  classList = { add: (name: string) => { this.className += ` ${name}` } }
  constructor(tag: string) { this.tag = tag }
  append(...nodes: Fake[]): void { this.children.push(...nodes) }
  replaceChildren(...nodes: Fake[]): void { this.children = nodes }
  addEventListener(_type: string, handler: () => void): void { this.handlers.push(handler) }
  click(): void { for (const handler of this.handlers) handler() }
  all(): Fake[] { return [this, ...this.children.flatMap((child) => child.all())] }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function mount(options: { server?: string; running?: PhoneServerStatus | null; fail?: string } = {}) {
  const calls: Array<[string, Record<string, unknown> | undefined]> = []
  const codes: Array<[string, string | null]> = []
  const copied: Array<[string, boolean]> = []
  const host = new Fake('div')
  let server = options.server ?? 'https://scan.example'
  const panel = createPhoneServerPanel({
    core: {
      async invoke(command, args) {
        calls.push([command, args])
        if (command === 'phone_server_status') return options.running ?? null
        if (command === 'phone_server_start') {
          if (options.fail) throw options.fail
          return { urls: [BASE], port: 8443, server: (args as { server: string }).server }
        }
        return null
      },
    },
    server: () => server,
    host: host as unknown as HTMLElement,
    qr: (url, caption) => {
      codes.push([url, caption])
      return { button: new Fake('button') as unknown as HTMLElement, panel: new Fake('div') as unknown as HTMLElement }
    },
    copy: (_button, url, secret) => { copied.push([url, secret]) },
    doc: { createElement: (tag: string) => new Fake(tag) } as unknown as Document,
  })
  const text = () => host.all().map((node) => node.textContent).filter(Boolean)
  const button = (label: string) => host.all().find((node) => node.tag === 'button' && node.textContent === label)
  return { panel, calls, codes, copied, host, text, button, setServer: (value: string) => { server = value } }
}

test('nothing is served until Start, and then the address and the code are shown', async () => {
  const page = mount()
  await settle()
  assert.deepEqual(page.calls.map(([command]) => command), ['phone_server_status'], 'opening the editor starts nothing')
  page.button('Start')!.click()
  await settle()
  assert.deepEqual(page.calls.at(-1), ['phone_server_start', { server: 'https://scan.example' }])
  assert.ok(page.text().includes(BASE))
  assert.ok(page.text().includes(PHONE_SERVER_WARNING))
  assert.deepEqual(page.codes.at(-1), [`${BASE}/`, PHONE_SERVER_PLAIN_CAPTION])
  page.panel.setScannerLink('https://scan.example/scanner.html?world=w1&token=t')
  assert.deepEqual(page.codes.at(-1), [`${BASE}/scanner.html?world=w1&token=t`, null], "the share codes' own caption: this one carries access")
  assert.deepEqual(page.copied.at(-1), [`${BASE}/scanner.html?world=w1&token=t`, true], 'copied as a secret')
  page.panel.setScannerLink('https://scan.example/scanner.html?project=proj-1')
  assert.deepEqual(page.codes.at(-1), [`${BASE}/scanner.html?project=proj-1`, PHONE_SERVER_PLAIN_CAPTION], 'a link with no key says it carries no access')
  assert.deepEqual(page.copied.at(-1), [`${BASE}/scanner.html?project=proj-1`, false], 'and is not copied as a secret')
  page.button('Stop')!.click()
  await settle()
  assert.equal(page.calls.at(-1)![0], 'phone_server_stop')
  assert.ok(page.button('Start'))
})

test("the panel says to let the app through the computer's firewall, before Start and while phones connect", async () => {
  assert.match(PHONE_SERVER_FIREWALL, /Companion Scan Editor/, 'the name the question is asked under')
  const page = mount()
  await settle()
  assert.ok(page.text().includes(PHONE_SERVER_FIREWALL), 'the computer may ask as soon as Start is pressed')
  page.button('Start')!.click()
  await settle()
  assert.ok(page.text().includes(PHONE_SERVER_FIREWALL), 'and a phone that cannot connect is why someone looks here again')
})

test('with no Scan server set there is nothing to pass phones on to', async () => {
  const page = mount({ server: '' })
  await settle()
  assert.equal(page.button('Start')!.disabled, true)
  assert.ok(page.text().includes(PHONE_SERVER_NO_SERVER))
  assert.ok(!page.text().includes(PHONE_SERVER_FIREWALL), 'nothing can listen yet')
})

test('a server running from before a reload is shown, and moved when the Scan server changed', async () => {
  const running = { urls: [BASE], port: 8443, server: 'https://scan.example' }
  const same = mount({ running })
  await settle()
  assert.deepEqual(same.calls.map(([command]) => command), ['phone_server_status'])
  assert.ok(same.text().includes(BASE))
  const moved = mount({ running, server: 'https://other.example' })
  await settle()
  assert.deepEqual(moved.calls.at(-1), ['phone_server_start', { server: 'https://other.example' }])
  const gone = mount({ running, server: '' })
  await settle()
  assert.equal(gone.calls.at(-1)![0], 'phone_server_stop', 'no server set: nothing is served')
})

test('why it would not start is said, and Start stays', async () => {
  const page = mount({ fail: 'The Scan server must be https, or http on this computer.' })
  await settle()
  page.button('Start')!.click()
  await settle()
  assert.ok(page.text().includes('The Scan server must be https, or http on this computer.'))
  assert.ok(page.button('Start'))
})
