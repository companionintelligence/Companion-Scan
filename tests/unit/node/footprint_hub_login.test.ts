/**
 * A Scan server on a Companion Hub, behind the Hub's own login, as the phone, headset and desktop apps meet it
 * (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 *
 * The Hub puts its login in front of an app on Public web unless someone switches it off, and Scan's own sign-in is off
 * unless someone switches it on. The first tests are each row of those two switches, both ways in: a typed address, and
 * the Companion Account. The apps' own sheets and forms run in a fake DOM (tests/support/fake-dom.ts) against a stand-in
 * for the login, the server and the Portal (tests/support/hub-login.ts). The last test is what a phone does once it has
 * connected, with both switches at their defaults: it saves, lists and opens a scan on the real server/main.ts, behind the
 * same stand-in login. The editor's own requests are in editor_hub_login.test.ts.
 *
 * Every address, name and token is made up. Run: node --no-warnings --test tests/unit/node/footprint_hub_login.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { destinationFetch, sendScan } from '../../../src/capture/scan-outbox-page.ts'
import { createPageUploadQueue, type QueuedRequest } from '../../../src/page-upload-queue.ts'
import { serverProblem } from '../../../src/project/server-problem.ts'
import { apiBase, apiUrl, isNativeShell, saveServerAddress, shellSessionToken } from '../../../src/shared/api-base.ts'
import { lookAgain } from '../../../src/shared/portal-device-sign-in.ts'
import { startDestination } from '../../../src/shared/scan-destination.ts'
import { ADDRESS_COPY, openAddressSheet } from '../../../src/ui/fp/first-run.ts'
import { openSettingsScreen } from '../../../src/ui/fp/settings-screen.ts'
import { SIGN_IN_COPY } from '../../../src/ui/fp/sign-in-page.ts'
import { readPlaceWorld } from '../../../src/ui/server-library.ts'
import { CHECK_TEXT, checkServer, mountServerForm } from '../../../src/ui/server-setting.ts'
import { startServer } from '../server/server_core_harness.ts'
import { asDocument, type FakeDocument, type FakeElement } from '../../support/fake-dom.ts'
import { approve, connectWithAccount, labels, nodeFetch, open, press, SCAN, settle, TOKEN, world, type Scan } from '../../support/hub-login.ts'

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

  const nothing = () => undefined
  const settings = openSettingsScreen({
    doc: asDocument(doc), waiting: async () => 0, openWaiting: nothing, help: nothing, changed: nothing, naming: null,
    profile: { get: () => 'home', set: nothing }, autoPhotos: { on: () => true, set: nothing },
  })
  await settle()
  const page = doc.body.querySelector('.fp-page')!
  assert.equal(page.querySelector('.fp-set-server .fp-row-note')?.textContent, 'scan asks you to sign in again.')
  page.querySelectorAll('.fp-row').find((row) => row.querySelector('.fp-row-title')?.textContent === 'Sign in')!.click()
  const sheet = doc.body.querySelector('.fp-server-sign-in')!
  assert.equal(sheet.querySelector('.fp-sheet-title')?.textContent, SIGN_IN_COPY.signInFirst('scan'))
  assert.deepEqual(labels(sheet), [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
  settings.close()
  await settle()
  assert.deepEqual(world.asked.filter((one) => one.token !== null), [])
  assert.deepEqual(world.strayed, [])
})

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
    assert.deepEqual(walk, { server: SCAN, subject: null })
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
