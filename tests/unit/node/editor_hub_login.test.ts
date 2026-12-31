/**
 * What the editor reads from its Scan server in the phone and desktop apps, with that server on a Companion Hub behind the
 * Hub's own login (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub"): its pictures and the files it
 * saves, how it tells that the login asks for a sign-in, and what it says then. The login reads the sign-in from the
 * `Authorization` header alone, and an image and a link send none.
 *
 * The app's own code runs against the stand-in of footprint_hub_login.test.ts (tests/support/hub-login.ts), with Scan's own
 * sign-in off unless a test says so: both switches at their defaults. The editor itself runs in a browser in
 * tests/mock-editor-hub-login.spec.ts.
 *
 * Every address, name and token is made up. Run: node --no-warnings --test tests/unit/node/editor_hub_login.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { needsShellFetch, saveServerAddress } from '../../../src/shared/api-base.ts'
import { lookAgain } from '../../../src/shared/portal-device-sign-in.ts'
import { MOST_SHARED_BYTES, sharedName } from '../../../src/shared/save-file.ts'
import { keepPortalSession, portalSession } from '../../../src/shared/portal-session.ts'
import { dropPicture, fetchPicture, freePicture, pictureUrl, showPicture } from '../../../src/shared/server-picture.ts'
import { downloadFile, installDownloadLinks, nameFromPath } from '../../../src/ui/fp/download-file.ts'
import { failureText } from '../../../src/ui/fp/failure-text.ts'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'
import { cantReach, DOWNLOAD_COPY, fileFailed, SHARE_COPY } from '../../../src/ui/fp/share-copy.ts'
import { loginAsks } from '../../../src/ui/server-setting.ts'
import { sendDeviceSplat } from '../../../src/viewer/device-splat-send.ts'
import { JobRequestUnsent, reached, unsentLine } from '../../../src/viewer/guided-workflow.ts'
import { nearPictures } from '../../../src/viewer/near-pictures.ts'
import { describeObject } from '../../../src/viewer/object-details.ts'
import { mountPlaceExport } from '../../../src/viewer/place-export.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { asDocument, FakeEvent, type FakeDocument, type FakeElement } from '../../support/fake-dom.ts'
import { approve, open, press, SCAN, settle, SIGN_IN_PAGE, standInScan, TOKEN, world, type App } from '../../support/hub-login.ts'

const APPS = ['android', 'ios', 'desktop'] as const
const PHOTO = '/sessions/s1/keyframes/1.jpg'
const PLAN = '/scans/Hall.floor-plan.svg'

/** What Scan was asked for, with the query: the stand-in keeps the path alone. */
let paths: string[] = []

/** The app on a page of its own, connected to Scan behind the Hub's login, which serves `files`. */
async function connected(app: App, files: Readonly<Record<string, () => Response>>, signedIn = true): Promise<FakeDocument> {
  const scan = standInScan(false, files)
  const doc = open({ login: true, signIn: false, app, scan: async (path, init) => {
    if (init.method !== 'OPTIONS') paths.push(path)
    return await scan(path, init)
  } })
  if (signedIn) {
    await approve()
    // The Portal names the server, and only a server it has named is sent its token.
    assert.equal((await lookAgain())?.scan?.origin, SCAN)
  } else saveServerAddress(SCAN)
  world.asked.length = 0
  paths = []
  return doc
}

const textAt = async (url: string): Promise<string | undefined> => await resolveObjectURL(url)?.text()
const kept = (url: string | null): boolean => url !== null && resolveObjectURL(url) !== undefined

// ── Pictures ────────────────────────────────────────────────────────────────────────────────────────────────────────

for (const app of APPS) {
  test(`${app}: a picture is read with the sign-in in the header, and with none it is not there`, async () => {
    const photo = { [PHOTO]: () => new Response('photo 1', { headers: { 'content-type': 'image/jpeg' } }) }
    await connected(app, photo)
    const url = await pictureUrl(PHOTO, 'member')
    assert.match(url ?? '', /^blob:/)
    assert.equal(await textAt(url!), 'photo 1')
    assert.deepEqual(world.asked, [{ path: PHOTO, token: TOKEN, by: 'page' }])
    assert.deepEqual(paths, [`${PHOTO}?token=member`], 'the Portal\'s token is not in the address')
    freePicture(url)
    assert.equal(kept(url), false)

    await connected(app, photo, false)
    assert.equal(await pictureUrl(PHOTO, ''), null)
    assert.deepEqual(world.asked.map((one) => one.token), [null])
    assert.deepEqual(world.strayed, [], 'the login\'s redirect is not followed')
  })
}

test('only an address of the Scan server is read with the sign-in', async () => {
  await connected('desktop', {})
  assert.equal(needsShellFetch(`${SCAN}/scans/Hall.glb`), true)
  for (const url of [SCAN, `${SCAN}.evil.example/scans/Hall.glb`, 'https://scan.example/scans/Hall.glb', '/scans/Hall.glb', SIGN_IN_PAGE, '']) {
    assert.equal(needsShellFetch(url), false, url)
  }
})

test('a browser is given the server\'s own address and reads nothing itself', async () => {
  await connected('desktop', {})
  Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__')
  assert.equal(await pictureUrl(PHOTO, 'member'), `${PHOTO}?token=member`)
  assert.deepEqual(world.asked, [])
})

test('a picture is kept in memory until its image has read it, and no longer', async () => {
  const doc = await connected('desktop', { [PHOTO]: () => new Response('photo 1') })
  const image = doc.createElement('img')
  const shown = image as unknown as HTMLImageElement
  const next = async (): Promise<string> => (await fetchPicture(`${SCAN}${PHOTO}`))!

  for (const end of ['load', 'error']) {
    const url = await next()
    showPicture(shown, url)
    assert.equal(shown.src, url)
    assert.ok(kept(url))
    image.dispatchEvent(new FakeEvent(end))
    assert.equal(kept(url), false, `freed on ${end}`)
  }
  const [first, second] = [await next(), await next()]
  showPicture(shown, first)
  showPicture(shown, second)
  assert.deepEqual([kept(first), kept(second)], [false, true], 'a picture that takes another\'s place frees it')
  dropPicture(shown)
  assert.equal(kept(second), false)
  showPicture(shown, null)
  assert.equal(shown.src, '', 'one that couldn\'t be read leaves the alt text')

  const stop = new AbortController()
  const stopped = fetchPicture(`${SCAN}${PHOTO}`, stop.signal)
  stop.abort()
  assert.equal(await stopped, null)
})

test('a long list of photos holds the ones near its view, and lets go of the rest', async (t) => {
  const doc = await connected('android', Object.fromEntries([1, 2, 3].map((n) => [`/sessions/s1/keyframes/${n}.jpg`, () => new Response(`photo ${n}`)])))
  /** The one observer the list makes, which the test moves. */
  let look: (seen: readonly [Element, boolean][]) => void = () => undefined
  const watched = new Set<Element>()
  const globals = globalThis as { document?: unknown, IntersectionObserver?: unknown }
  t.after(() => { delete globals.document; delete globals.IntersectionObserver })
  globals.document = doc
  globals.IntersectionObserver = class {
    constructor(tell: (entries: { target: Element, isIntersecting: boolean }[]) => void) {
      look = (seen) => tell(seen.map(([target, isIntersecting]) => ({ target, isIntersecting })))
    }
    observe(element: Element): void { watched.add(element) }
    disconnect(): void { watched.clear() }
  }
  const made: string[] = []
  const list = nearPictures(null, async (path, signal) => {
    const url = await pictureUrl(path, '', signal)
    if (url) made.push(url)
    return url
  })
  const draw = (...numbers: number[]): FakeElement[] => {
    const cards = numbers.map((n) => {
      const card = doc.createElement('button')
      card.append(list.image(String(n), `/sessions/s1/keyframes/${n}.jpg`) as unknown as FakeElement)
      return card
    })
    list.drawn()
    return cards
  }
  const box = (card: FakeElement): Element => card as unknown as Element
  const src = (card: FakeElement): string => (card.children[0] as unknown as HTMLImageElement).src
  const [one, two, three] = draw(1, 2, 3) as [FakeElement, FakeElement, FakeElement]
  assert.equal(watched.size, 3)
  await settle()
  assert.deepEqual(world.asked, [], 'nothing is read before it is near')

  look([[box(one), true], [box(two), true], [box(three), false]])
  await settle()
  assert.deepEqual(paths, ['/sessions/s1/keyframes/1.jpg', '/sessions/s1/keyframes/2.jpg'])
  assert.equal(await textAt(src(one)), 'photo 1')

  // Drawn again without the second: the first keeps its image, and what the second held is freed.
  const [again] = draw(1, 3) as [FakeElement, FakeElement]
  assert.equal(again.children[0], one.children[0] ?? again.children[0])
  assert.equal(src(again), made[0])
  assert.deepEqual(made.map(kept), [true, false])

  // Scrolled away while it is read, a photo is stopped, and scrolled back to it is read again.
  look([[box(again), false]])
  assert.equal(kept(made[0]!), false)
  look([[box(again), true]])
  look([[box(again), false]])
  await settle()
  assert.equal(made.filter(kept).length, 0)
  look([[box(again), true]])
  await settle()
  assert.equal(made.filter(kept).length, 1)
})

// ── The reason ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the app's page gets for a request to Scan: a status, or 0 for no answer. */
const statusOf = (path: string): Promise<number> => fetch(`${SCAN}${path}`).then((response) => response.status, () => 0)

for (const app of APPS) {
  test(`${app}: a login that asks for a sign-in is told from a server that doesn't answer, and from the server's own refusal`, async () => {
    const files = { '/worlds/home': () => new Response(null, { status: 403 }) }
    await connected(app, files, false)
    assert.equal(await statusOf('/worlds/home'), 0, 'the login\'s redirect is no answer to the page')
    assert.equal(await loginAsks(0), true, 'no sign-in')
    assert.deepEqual(world.asked.filter((one) => one.token !== null), [])
    world.offline = true
    assert.equal(await loginAsks(0), false, 'nothing answers')

    await connected(app, files)
    assert.equal(await loginAsks(await statusOf('/worlds/home')), false, 'Scan itself refuses the place')
    assert.equal(await loginAsks(0), false, 'one request that failed by itself')
    // A sign-in the Hub no longer takes. A phone's page can't read that answer either.
    assert.ok(await keepPortalSession({ ...portalSession()!, accessToken: 'made-up-old-token' }))
    const refused = await statusOf('/worlds/home')
    assert.equal(refused, app === 'desktop' ? 401 : 0)
    assert.equal(await loginAsks(refused), true)
    assert.deepEqual(world.asked.filter((one) => one.by === 'native' && one.token !== null), [], 'asked again with no token')
  })
}

test('a status that no login gives is not asked about, and nothing is in a browser', async () => {
  await connected('desktop', {}, false)
  for (const status of [200, 404, 500, 502]) assert.equal(await loginAsks(status), false, String(status))
  Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__')
  for (const status of [0, 401, 403]) assert.equal(await loginAsks(status), false, String(status))
  assert.deepEqual(world.asked, [])
})

/** What the editor says of a request to Scan that got nowhere, by what asked. */
const SAID: Readonly<Record<string, (doc: FakeDocument) => Promise<string>>> = {
  'a job': async () => {
    const error = await reached(fetch(`${SCAN}/worlds/home/jobs`, { method: 'POST' })).then(() => null, (reason: unknown) => reason)
    assert.ok(error instanceof JobRequestUnsent)
    return unsentLine('scan', error)
  },
  'the whole Place': async (doc) => {
    const [button, note, menu] = [['button', 'place-export'], ['p', 'place-export-note'], ['details', 'place-menu']].map(([tag, id]) => {
      const element = doc.createElement(tag!)
      element.id = id!
      doc.body.append(element)
      return element
    })
    button!.append(doc.createElement('span'))
    const place = { shareSlug: 'home', worldId: 'home', scans: [{}] } as unknown as WorldProject
    mountPlaceExport({ place: () => place, canEdit: () => false, unsaved: () => false, notify: () => undefined, send: (path, init) => fetch(SCAN + path, init) }, asDocument(doc))
    button!.click()
    await settle()
    return note!.textContent
  },
  'the details of an object': async () => {
    const answer = await describeObject(new Blob(['photo']), 'chair', `${SCAN}/infer`, failureText)
    return answer.ok ? '' : answer.message
  },
  'a splat of this device': async () => (await sendDeviceSplat({
    upload: { scanFile: 'Hall.glb', trained: 'own-session', background: 0 }, ply: new Blob(['ply\nformat binary_little_endian 1.0\nend_header\n']), url: (path) => SCAN + path, failed: failureText,
  })).text,
}
const AWAY: Readonly<Record<string, string>> = {
  'a job': "Can't reach scan. Nothing was sent, so try again once it's back.",
  'the whole Place': 'Could not reach the server. Check the connection and retry.',
  'the details of an object': 'Could not reach the server to ask the vision model.',
  'a splat of this device': 'The connection to the server ended before it answered. Try again.',
}

for (const app of APPS) {
  test(`${app}: a request of the editor that the login turned away says so, and one that got no answer keeps its words`, async () => {
    for (const [what, said] of Object.entries(SAID)) {
      for (const signedIn of [false, true]) {
        const doc = await connected(app, {}, signedIn)
        // A sign-in that the Hub no longer takes.
        if (signedIn) assert.ok(await keepPortalSession({ ...portalSession()!, accessToken: 'made-up-old-token' }))
        const text = await said(doc)
        assert.ok(text.startsWith('scan asks you to sign in again.'), `${what}: ${text}`)
        assert.doesNotMatch(text, /reach|connection/)
      }
      const doc = await connected(app, {})
      world.scanAway = true
      assert.equal(await said(doc), AWAY[what])
    }
    assert.deepEqual(world.strayed, [])
  })
}

// ── Files ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The links the page follows by itself, as the browser would be asked to. */
function followed(doc: FakeDocument): { href: string, download: string }[] {
  const links: { href: string, download: string }[] = []
  const create = doc.createElement.bind(doc)
  doc.createElement = (tag) => {
    const element = create(tag)
    if (tag === 'a') {
      element.addEventListener('click', () => {
        const { href, download } = element as unknown as HTMLAnchorElement
        links.push({ href, download })
      })
    }
    return element
  }
  return links
}

/** The phones' share sheet, and what was put on it. `end` is how the person leaves it. */
function shareSheet(t: TestContext, end: () => void = () => undefined): { name: string, text: string }[] {
  const shared: { name: string, text: string }[] = []
  const { Capacitor } = globalThis as unknown as { Capacitor: { Plugins: Record<string, unknown> } }
  Object.assign(Capacitor.Plugins, {
    ScanExport: {
      prepare: async ({ name, base64 }: { name: string, base64: string }) => {
        shared.push({ name, text: Buffer.from(base64, 'base64').toString() })
        return { uri: `file:///cache/${name}` }
      },
    },
    Share: { share: async () => end() },
  })
  const globals = globalThis as { FileReader?: unknown }
  t.after(() => { delete globals.FileReader })
  globals.FileReader = class {
    result = ''
    onload: () => void = () => undefined
    readAsDataURL(file: Blob): void {
      void file.arrayBuffer().then((bytes) => {
        this.result = `data:${file.type};base64,${Buffer.from(bytes).toString('base64')}`
        this.onload()
      })
    }
  }
  return shared
}

const said = (doc: FakeDocument): string | null => doc.body.querySelector('.fp-toast-msg')?.textContent ?? null
const plan = { [PLAN]: () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }) }

test('the desktop app reads a file with the sign-in and saves it under its name', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const doc = await connected('desktop', plan)
  const links = followed(doc)
  const done = downloadFile(asDocument(doc), PLAN, { name: 'Hall.floor-plan.svg', token: 'member' })
  assert.equal(said(doc), DOWNLOAD_COPY.preparing)
  t.mock.timers.tick(20_000)
  assert.equal(said(doc), DOWNLOAD_COPY.preparing, 'which stays for as long as it takes')
  await done
  assert.equal(links.length, 1)
  assert.equal(links[0]!.download, 'Hall.floor-plan.svg')
  assert.equal(await textAt(links[0]!.href), '<svg/>')
  assert.equal(said(doc), DOWNLOAD_COPY.started)
  assert.deepEqual(world.asked, [{ path: PLAN, token: TOKEN, by: 'page' }])
  assert.deepEqual(paths, [PLAN], 'a world\'s token goes to the world\'s own routes alone')
  t.mock.timers.tick(60_000)
  assert.equal(kept(links[0]!.href), false, 'and is let go')
})

for (const app of ['android', 'ios'] as const) {
  test(`${app}: a file is read with the sign-in and goes to the share sheet`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const doc = await connected(app, { '/worlds/home/summary.md': () => new Response('# Home') })
    const links = followed(doc)
    let end = (): void => undefined
    const shared = shareSheet(t, () => end())
    await downloadFile(asDocument(doc), '/worlds/home/summary.md?scan=s1', { token: 'member' })
    assert.deepEqual(shared, [{ name: 'home-summary.md', text: '# Home' }])
    assert.deepEqual(paths, ['/worlds/home/summary.md?scan=s1&token=member'])
    assert.equal(said(doc), null, 'the sheet says it all')

    end = () => { throw new Error('Share canceled') }
    await downloadFile(asDocument(doc), '/worlds/home/summary.md', {})
    assert.equal(said(doc), null, 'closing it is no failure')
    end = () => { throw new Error('No app to share with') }
    await downloadFile(asDocument(doc), '/worlds/home/summary.md', {})
    assert.equal(said(doc), DOWNLOAD_COPY.notShared)
    assert.deepEqual(links, [])
    assert.deepEqual(world.asked.filter((one) => one.token !== TOKEN), [])
  })
}

test('a file too large for the app goes to the person\'s browser, with no sign-in in its address', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const size = String(MOST_SHARED_BYTES + 1)
  for (const app of ['android', 'desktop'] as const) {
    const doc = await connected(app, { '/scans/Hall.glb': () => new Response('glTF', { headers: { 'content-length': size } }) })
    const links = followed(doc)
    if (app === 'android') shareSheet(t)
    await downloadFile(asDocument(doc), '/scans/Hall.glb', { name: 'Hall.glb' })
    if (app === 'desktop') {
      assert.match(links[0]!.href, /^blob:/, 'a computer takes more than a phone does')
      continue
    }
    assert.deepEqual(links, [{ href: `${SCAN}/scans/Hall.glb`, download: 'Hall.glb' }])
    assert.equal(said(doc), DOWNLOAD_COPY.inBrowser)
  }
})

test('a file that doesn\'t come says why', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const app of APPS) {
    let doc = await connected(app, plan, false)
    await downloadFile(asDocument(doc), PLAN)
    assert.equal(said(doc), 'scan asks you to sign in again.', app)
    assert.deepEqual(world.asked.filter((one) => one.token !== null), [])
    assert.deepEqual(world.strayed, [])

    doc = await connected(app, plan)
    world.offline = true
    await downloadFile(asDocument(doc), PLAN)
    assert.equal(said(doc), cantReach('scan'), app)

    doc = await connected(app, { [PLAN]: () => new Response(null, { status: 503 }) })
    await downloadFile(asDocument(doc), PLAN)
    assert.equal(said(doc), fileFailed('scan'), app)

    // A room's file the server hasn't made yet: the room's Download says so, not that the server couldn't make it.
    for (const [missing, words] of [[ROOM_COPY.fileNotReady, ROOM_COPY.fileNotReady], [undefined, fileFailed('scan')]] as const) {
      doc = await connected(app, { '/scans/Hall.glb': () => new Response(JSON.stringify({ error: 'Scan not found' }), { status: 404 }) })
      await downloadFile(asDocument(doc), '/scans/Hall.glb', { name: 'Hall.glb', ...(missing ? { missing } : {}) })
      assert.equal(said(doc), words, app)
    }
  }
})

test('a file is read once however often it is pressed, and Cancel stops it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const doc = await connected('desktop', plan)
  const links = followed(doc)
  await Promise.all([downloadFile(asDocument(doc), PLAN), downloadFile(asDocument(doc), PLAN)])
  assert.deepEqual([paths.length, links.length], [1, 1])

  const stopped = downloadFile(asDocument(doc), PLAN)
  press(doc.body.querySelector('.fp-toast')!, SHARE_COPY.cancel)
  await stopped
  assert.equal(links.length, 1)
  assert.equal(said(doc), null)
  await downloadFile(asDocument(doc), PLAN)
  assert.equal(links.length, 2, 'and it can be asked for again')
})

test('in an app, a press on a link to one of the server\'s files saves it, and any other link is left alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const doc = await connected('desktop', { ...plan, '/worlds/home/export.glb': () => new Response('glTF') })
  const links = followed(doc)
  let press: (event: FakeEvent) => void = () => undefined
  Object.assign(doc.defaultView!, { addEventListener: (type: string, listener: typeof press, capture: boolean) => {
    assert.deepEqual([type, capture], ['click', true], 'before the page hears of it')
    press = listener
  } })
  installDownloadLinks(asDocument(doc))
  const pressed = async (href: string, download: string | null): Promise<boolean> => {
    const link = doc.createElement('a')
    link.setAttribute('href', href)
    if (download !== null) link.setAttribute('download', download)
    Object.assign(link, { href, download: download ?? '' })
    const words = doc.createElement('span')
    link.append(words)
    const event = new FakeEvent('click', { bubbles: true })
    event.target = words
    press(event)
    await settle()
    return event.defaultPrevented
  }
  assert.equal(await pressed(`${SCAN}${PLAN}?version=2&token=url-token`, 'Hall.floor-plan.svg'), true)
  assert.equal(await pressed(`${SCAN}/worlds/home/export.glb?token=member`, ''), true)
  assert.deepEqual(paths, [`${PLAN}?version=2`, '/worlds/home/export.glb?token=member'])
  assert.deepEqual(links.map((link) => link.download), ['Hall.floor-plan.svg', 'home-export.glb'])

  for (const [href, download] of [[`${SCAN}/scans/Hall.glb`, null], ['https://elsewhere.example/scans/Hall.glb', 'Hall.glb'], ['blob:tauri://localhost/1', 'a.csv']] as const) {
    assert.equal(await pressed(href, download), false, href)
  }
  assert.equal(paths.length, 2)
})

test('both phones take the name of every file the editor offers, and no other kind of file', () => {
  const mobile = new URL('../../../mobile/', import.meta.url)
  const rule = (file: string, pattern: RegExp): RegExp => {
    const found = pattern.exec(readFileSync(new URL(file, mobile), 'utf8'))?.[1]
    assert.ok(found, `${file} has its rule for a name`)
    return new RegExp(`^${found.replaceAll('\\\\', '\\')}$`)
  }
  const android = rule('android/app/src/main/java/com/companionintelligence/scan/ScanExportFiles.java', /Pattern NAME = Pattern\.compile\("([^"]+)"\)/)
  const ios = rule('ios/App/App/ScanBridgeViewController.swift', /name\.range\(of: #"\\A(.+)\\z"#/)
  assert.equal(ios.source, android.source)
  for (const [name, shared] of [
    ['Hall.floor-plan.svg', 'Hall-floor-plan.svg'], ['Hall.floor-plan.dxf', 'Hall-floor-plan.dxf'], ['Hall.floor-plan.json', 'Hall-floor-plan.json'],
    [nameFromPath('/scans/Hall.glb/floor-plan.ifc'), 'Hall-floor-plan.ifc'], [nameFromPath('/scans/Hall.glb/unsplat.zip'), 'Hall-unsplat.zip'],
    ['Hall.splat.ply', 'Hall-splat.ply'], ['Hall.sog', 'Hall.sog'], ['Hall.located.glb', 'Hall-located.glb'], ['Hall.geojson', 'Hall.geojson'],
    [nameFromPath('/scans/Hall.glb/point-cloud.las?source=live'), 'Hall-point-cloud.las'], [nameFromPath('/worlds/home/summary.md?scan=s1'), 'home-summary.md'],
    [nameFromPath('/scans/Mein%20B%C3%BCro.glb'), 'Mein-Buro.glb'], ['../../Café (2).GLB', 'Cafe-2.glb'], ['台所.glb', 'scan.glb'], [`${'x'.repeat(300)}.json`, `${'x'.repeat(180)}.json`],
    // The files of a room and its tour (src/explore/exports.ts and tour.ts), and a photo for Photo Time Machine.
    ['Hall-room.fbx', 'Hall-room.fbx'], ['Hall-room.usdz', 'Hall-room.usdz'], ['Hall-room.obj.zip', 'Hall-room-obj.zip'], ['Hall.compressed.ply', 'Hall-compressed.ply'],
    ['room-tour.png', 'room-tour.png'], ['room-tour.mp4', 'room-tour.mp4'], ['room-tour.webm', 'room-tour.webm'], ['scan-frame.png', 'scan-frame.png'],
  ] as const) {
    assert.equal(sharedName(name), shared)
    assert.match(shared, android)
  }
  for (const name of ['Hall.apk', 'Hall.html', 'Hall', '../Hall.glb', 'Hall.glb\n']) assert.doesNotMatch(name, android)
})
