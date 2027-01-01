/**
 * The first run (wave 29, docs/factory/29-footprint-redesign/0003): Welcome and connect (A01), Sign in with Companion
 * Account (A02, A02b), Type the address (A03) with No server yet? and Your first room (A04). The words of each screen
 * and state, word for word; the address field's folding; what the capability report says about building 3D and that it
 * is asked once; the photos-for-3D answer written into the consent record against the server; the drawing and the page
 * shell in a fake DOM (tests/support/fake-dom.ts). tests/mock-footprint-first-run.spec.ts walks the same in Chromium.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_first_run.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  KEYFRAME_CONSENT_COPY,
  KEYFRAME_CONSENT_COPY_VERSION,
  KeyframeConsent,
  firstRunWhere,
  serverHost,
  type ConsentStorage,
} from '../../../src/capture/keyframe-consent.ts'
import { CAPABILITIES_PATH, forgetBuilds3d, readBuilds3d, serverBuilds3d, serverStages } from '../../../src/shared/server-capabilities.ts'
import { KEYFRAME_CONSENT_KEY } from '../../../src/shared/storage-keys.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { h } from '../../../src/ui/fp/dom.ts'
import {
  ADDRESS_COPY,
  FIRST_ROOM_COPY,
  NO_SERVER_COPY,
  WELCOME_COPY,
  addressProblemText,
  connectedText,
  firstRoomView,
  foldAddress,
  motionAsked,
  openFirstRun,
  serverSignInNeed,
  typedAddress,
  type FirstRoomInput,
} from '../../../src/ui/fp/first-run.ts'
import { openPage } from '../../../src/ui/fp/page.ts'
import { ROOM_ART_ALT, ROOM_ART_THINGS, fpRoomArt } from '../../../src/ui/fp/room-art.ts'
import { SIGN_IN_COPY, SIGN_IN_ERRORS, foundLine, serverName, signInErrorView } from '../../../src/ui/fp/sign-in-page.ts'
import { asDocument, fake, FakeDocument, FakeHistory } from '../../support/fake-dom.ts'

const ORIGIN = 'https://beta-red.capybara-ulmer.ts.net:18443'
const HOST = 'beta-red.capybara-ulmer.ts.net:18443'
const PORTAL = 'hub.ci.computer'

// ── A01 and No server yet? ───────────────────────────────────────────────────────────────────────────────────────

test('A01 says what the design says, the drawing\'s names and its alt text with it', () => {
  assert.deepEqual({ ...WELCOME_COPY }, {
    title: 'Scan a room in 3D',
    body: 'Walk around a room with your phone. Your own server names what\'s in it and keeps the scan.',
    heading: 'Connect your server',
    signIn: 'Sign in with Companion Account',
    signInNote: 'Finds your server and Companion Memory on your account.',
    typeAddress: 'Type the address',
    noServer: 'No server yet?',
  })
  assert.deepEqual(ROOM_ART_THINGS.map((thing) => thing.name), ['tv', 'lamp', 'rug', 'cabinet'])
  assert.equal(ROOM_ART_ALT, 'A floor plan of a room with a TV, a lamp, a rug and a cabinet on it.')
})

test('No server yet? says what the design says', () => {
  assert.deepEqual({ ...NO_SERVER_COPY }, {
    title: 'You need a server first',
    body: 'Companion Scan keeps your scans on a server you own. The quickest way to get one is Companion Hub. Install Companion Scan from its store, then come back here.',
    setUp: 'How to set one up',
    without: 'Try it without a server',
    note: 'Without a server, nothing gets named and nothing is built in 3D. Your scans wait on this phone until you connect.',
  })
})

test('the drawing is the Living room: 80 tiles, four things with their names, one image for a screen reader', () => {
  const doc = asDocument(new FakeDocument())
  const art = fake(fpRoomArt(doc))
  assert.equal(art.className, 'fp-art')
  const svg = art.querySelector('svg')!
  assert.equal(svg.getAttribute('role'), 'img')
  assert.equal(svg.getAttribute('aria-label'), ROOM_ART_ALT)
  assert.equal(svg.getAttribute('viewBox'), '0 0 260 176')
  assert.equal(svg.querySelectorAll('.fp-seen').length, 73)
  assert.equal(svg.querySelectorAll('.fp-unseen').length, 5)
  assert.equal(svg.querySelectorAll('.fp-little').length, 2)
  assert.equal(svg.querySelectorAll('.fp-dot').length, 4)
  assert.equal(svg.querySelectorAll('.fp-dot-ring').length, 4)
  assert.deepEqual(svg.querySelectorAll('.fp-name').map((name) => name.textContent), ['tv', 'lamp', 'rug', 'cabinet'])
})

// ── A03 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

test('A03 says what the design says and its http error keeps today\'s words, which name https://', () => {
  assert.deepEqual({ ...ADDRESS_COPY }, {
    title: 'Your server\'s address',
    label: 'Address',
    prefix: 'https://',
    placeholder: 'scan.example.ts.net',
    help: 'It\'s in Companion Hub under Apps > Companion Scan.',
    connect: 'Connect',
    busy: 'Connecting',
    cancel: 'Cancel',
    notHttps: 'Use an https:// address. The app does not send your sign-in over plain http.',
    notAddress: 'That isn\'t a web address. Check for a typo.',
    noAnswer: 'No answer from that address. Check it, then check that this phone is on the same network as the server.',
    wrongServer: 'Something answered, but it isn\'t a Companion Scan server. Check the address in Companion Hub.',
  })
  assert.match(ADDRESS_COPY.notHttps, /https:\/\//)
  assert.equal(connectedText('beta-red'), 'Connected to beta-red')
})

test('a pasted https:// folds into the prefix; another scheme hides the prefix so the field reads as typed', () => {
  assert.deepEqual(foldAddress('beta-red.capybara-ulmer.ts.net'), { value: 'beta-red.capybara-ulmer.ts.net', prefix: true })
  assert.deepEqual(foldAddress(`  ${ORIGIN}`), { value: HOST, prefix: true })
  assert.deepEqual(foldAddress('HTTPS://Beta-Red.example.ts.net'), { value: 'Beta-Red.example.ts.net', prefix: true })
  assert.deepEqual(foldAddress('http://beta-red.example.ts.net'), { value: 'http://beta-red.example.ts.net', prefix: false })
  assert.deepEqual(foldAddress(''), { value: '', prefix: true })
  // Folding twice changes nothing: the field folds on every keystroke.
  assert.deepEqual(foldAddress(foldAddress(ORIGIN).value), { value: HOST, prefix: true })
})

test('what the field holds is an origin, or the error the design gives for it', () => {
  assert.deepEqual(typedAddress(HOST), { ok: true, origin: ORIGIN })
  assert.deepEqual(typedAddress(`${ORIGIN}`), { ok: true, origin: ORIGIN })
  assert.deepEqual(typedAddress(' beta-red.capybara-ulmer.ts.net:18443 '), { ok: true, origin: ORIGIN })
  const problem = (value: string) => {
    const address = typedAddress(value)
    assert.equal(address.ok, false, value)
    return address.ok ? '' : addressProblemText(address)
  }
  assert.equal(problem('http://beta-red.example.ts.net'), ADDRESS_COPY.notHttps)
  assert.equal(problem(''), ADDRESS_COPY.notAddress)
  assert.equal(problem('beta red'), ADDRESS_COPY.notAddress)
  assert.equal(problem(`${HOST}/scanner`), ADDRESS_COPY.notAddress, 'a path is refused, not dropped')
})

test('a typed server asks for a sign-in when whoami refuses a caller with no session', async () => {
  const answering = (status: number) => (async () => new Response('{}', { status })) as typeof fetch
  assert.equal(await serverSignInNeed(ORIGIN, answering(401)), 'asks')
  assert.equal(await serverSignInNeed(ORIGIN, answering(403)), 'asks')
  assert.equal(await serverSignInNeed(ORIGIN, answering(404)), 'open', 'sign-in off: no route')
  assert.equal(await serverSignInNeed(ORIGIN, async () => Response.json({ sub: 'mock-user' })), 'open')
  assert.equal(await serverSignInNeed(ORIGIN, answering(200)), 'unknown', 'no identity in the response')
  assert.equal(await serverSignInNeed(ORIGIN, answering(503)), 'unknown')
  assert.equal(await serverSignInNeed(ORIGIN, answering(429)), 'unknown')
  assert.equal(await serverSignInNeed(ORIGIN, async () => new Response('<html>Log in</html>')), 'unknown')
  assert.equal(await serverSignInNeed(ORIGIN, (async () => { throw new TypeError('offline') }) as typeof fetch), 'unknown')
  let asked = ''
  await serverSignInNeed(ORIGIN, (async (url: string) => { asked = url; return new Response('{}', { status: 404 }) }) as unknown as typeof fetch)
  assert.equal(asked, `${ORIGIN}/authenticate/whoami`)
})

// ── A02 and A02b ─────────────────────────────────────────────────────────────────────────────────────────────────

test('A02 and A02b say what the design says', () => {
  assert.equal(SIGN_IN_COPY.back, 'Back')
  assert.equal(SIGN_IN_COPY.title, 'Sign in with Companion Account')
  assert.equal(SIGN_IN_COPY.asking(PORTAL), 'Asking hub.ci.computer for a code')
  assert.equal(`${SIGN_IN_COPY.body} ${PORTAL}/device.`,
    'Open the sign-in page to approve this phone, or enter the code on another device at hub.ci.computer/device.')
  assert.equal(SIGN_IN_COPY.open, 'Open sign-in page')
  assert.equal(SIGN_IN_COPY.copy, 'Copy code')
  assert.equal(SIGN_IN_COPY.copied, 'Code copied')
  assert.equal(SIGN_IN_COPY.waiting, 'Waiting for approval')
  assert.equal(SIGN_IN_COPY.newCode, 'New code')
  assert.equal(SIGN_IN_COPY.typeAddress, 'Type the address')
  assert.equal(SIGN_IN_COPY.approved, 'Approved. Finding your server and Companion Memory.')
  assert.equal(SIGN_IN_COPY.foundTitle('beta-red'), 'Connect to beta-red?')
  assert.equal(foundLine('Companion Memory'), 'Found on your account, with Companion Memory. This phone sends its scans to your server. You choose if Memory gets them.')
  assert.equal(foundLine(null), 'Found on your account.')
  assert.equal(SIGN_IN_COPY.connect, 'Connect')
  assert.equal(SIGN_IN_COPY.cancel, 'Cancel')
  assert.equal(SIGN_IN_COPY.connecting('beta-red'), 'Connecting to beta-red')
  assert.equal(SIGN_IN_COPY.serverAsks('beta-red'), 'beta-red asks you to sign in.')
  assert.equal(SIGN_IN_COPY.serverInstead('beta-red'), 'Sign in at beta-red instead')
})

test('each A02 error has the design\'s words and the fixes it lists, the first one primary', () => {
  const view = (error: Parameters<typeof signInErrorView>[0]) => signInErrorView(error, PORTAL)
  assert.deepEqual(view({ kind: 'ended', why: 'denied' }), {
    message: 'The sign-in was declined. Get a new code to try again.', fixes: ['new-code'],
  })
  assert.deepEqual(view({ kind: 'ended', why: 'expired' }), {
    message: 'This code has run out. Get a new code to try again.', fixes: ['new-code'],
  })
  assert.deepEqual(view({ kind: 'code', problem: 'unreachable' }), {
    message: 'Can\'t reach hub.ci.computer. Check the network and try again.', fixes: ['try-again', 'type-address'],
  })
  assert.deepEqual(view({ kind: 'scan', problem: 'lookup-failed' }), {
    message: 'Can\'t reach hub.ci.computer. Check the network and try again.', fixes: ['try-again', 'type-address'],
  })
  assert.deepEqual(view({ kind: 'scan', problem: 'no-device' }), {
    message: 'No Hub was picked when you approved, so no server was looked for. Sign in again and pick your Hub.', fixes: ['new-code'],
  })
  assert.deepEqual(view({ kind: 'scan', problem: 'none-listed' }), {
    message: 'You\'re signed in, but there\'s no Companion Scan server on your account yet.', fixes: ['type-address', 'no-server'],
  })
  const notAnswering = {
    message: 'Your server is on your account, but it didn\'t answer from here. Check that this phone is on the same network as your Hub.',
    fixes: ['try-again', 'type-address'],
  }
  assert.deepEqual(view({ kind: 'not-answering' }), notAnswering)
  assert.deepEqual(view({ kind: 'scan', problem: 'no-answer' }), notAnswering)
  assert.deepEqual(view({ kind: 'scan', problem: 'unusable' }), notAnswering)
  assert.equal(SIGN_IN_ERRORS.notAnswering, notAnswering.message)
  // The states the design gives no words for keep today's and still say what fixes them.
  for (const error of [
    { kind: 'code', problem: 'refused' }, { kind: 'ended', why: 'invalid-grant' }, { kind: 'ended', why: 'spent' },
    { kind: 'not-kept' }, { kind: 'scan', problem: 'not-kept' },
  ] as const) {
    const shown = view(error)
    assert.ok(shown.message.length > 0, JSON.stringify(error))
    assert.ok(shown.fixes.length > 0, JSON.stringify(error))
  }
})

test('a server goes by the first label of its host, an IP address by the whole of it', () => {
  assert.equal(serverName(ORIGIN), 'beta-red')
  assert.equal(serverName('https://scan.example.ts.net'), 'scan')
  assert.equal(serverName('https://100.64.0.7:8443'), '100.64.0.7')
  assert.equal(serverName('https://[fd7a::1]'), '[fd7a::1]')
  assert.equal(serverName('not a url'), 'not a url')
  assert.equal(serverHost(ORIGIN), HOST, 'the host on the found sheet keeps its port')
})

// ── A04 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const state = (over: Partial<FirstRoomInput> = {}): FirstRoomInput => ({
  name: 'beta-red', host: HOST, builds: 'yes', consentGiven: false, ios: false, cameraAllowed: false, ...over,
})

test('A04 says what the design says, for a server that builds 3D', () => {
  const view = firstRoomView(state())
  assert.deepEqual(view, {
    status: 'Connected to beta-red',
    title: 'Your first room',
    tips: ['Hold your phone up', 'Walk slowly along the walls', 'Tilt down to the floor, then up to the ceiling'],
    getHeading: 'You\'ll get',
    get: 'The room as a 3D model, the things in it with a photo of each and a plan of the floor.',
    ask: {
      title: 'Send photos for 3D?',
      body: 'While you walk, your phone sends camera photos and where it stood to your server, which builds the room in 3D from them. Photos can show people, screens and papers.',
      server: 'beta-red can build 3D now.',
      where: 'They go only to beta-red.capybara-ulmer.ts.net:18443. To stop at any time, tap Sending on the camera. Photos already sent stay on your server until you delete them.',
      host: HOST,
    },
    given: null,
    noServer: null,
    starts: ['Start with photos for 3D', 'Start without them'],
    primer: 'Your phone asks to use the camera next.',
    otherWays: 'Other ways to scan',
  })
  assert.deepEqual(FIRST_ROOM_COPY.tips.map((tip) => tip.icon), ['smartphone', 'footprints', 'grid-2x2-check'])
})

test('A04 for a server that can\'t build 3D yet and for one that didn\'t say', () => {
  const no = firstRoomView(state({ builds: 'no' }))
  assert.equal(no.get, 'The things in the room with a photo of each, a rough plan of the floor and 3D dots.')
  assert.equal(no.ask?.server, 'beta-red can\'t build 3D yet. It keeps the photos for later.')
  const unknown = firstRoomView(state({ builds: 'unknown' }))
  assert.equal(unknown.get, 'The things in the room with a photo of each and a rough plan of the floor.')
  assert.equal(unknown.ask?.server, 'beta-red didn\'t say if it builds 3D. It keeps the photos for later.')
  // The rest of the screen does not move with the answer.
  for (const view of [no, unknown]) {
    assert.equal(view.ask?.where, firstRunWhere(HOST))
    assert.deepEqual(view.starts, ['Start with photos for 3D', 'Start without them'])
  }
})

test('A04 with photos already answered yes for this server: one line and one Start', () => {
  const view = firstRoomView(state({ consentGiven: true }))
  assert.equal(view.ask, null)
  assert.equal(view.given, 'Photos for 3D are on. Change it in Settings.')
  assert.deepEqual(view.starts, ['Start with photos for 3D'])
})

test('A04 on a site without a server: nothing connected, no photos asked for and one Start', () => {
  // The public site, scan.ci.computer, has no API behind it and its host goes by the name "scan".
  const view = firstRoomView(state({ name: 'scan', host: 'scan.ci.computer', builds: 'unknown', noServer: true }))
  assert.deepEqual(view, {
    ...firstRoomView(state()),
    status: 'Local only · No server',
    getHeading: 'Scan your own room',
    get: 'Make a rough floor plan. Your scan stays on this phone.',
    ask: null,
    noServer: {
      simulation: 'Practice without using your camera.',
      server: 'Using a Scan server',
      body: 'For object names and 3D models, open Companion Scan from your Companion Hub.',
      setUp: 'How to set one up',
    },
    starts: ['Start scanning'],
  })
  assert.doesNotMatch(JSON.stringify(view), /scan\.ci\.computer|Connected|photos/i, 'the site is never named as a server')
  // A yes once given to a server at this address doesn't bring photos back.
  assert.deepEqual(firstRoomView(state({ builds: 'unknown', consentGiven: true, noServer: true })), { ...view })
})

test('A04\'s primer: the camera, the camera and motion where a motion prompt follows, none once the camera is allowed', () => {
  assert.equal(firstRoomView(state()).primer, 'Your phone asks to use the camera next.')
  assert.equal(firstRoomView(state({ ios: true })).primer, 'Your phone asks to use the camera and motion next.')
  assert.equal(firstRoomView(state({ cameraAllowed: true })).primer, null)
  assert.equal(firstRoomView(state({ cameraAllowed: true, ios: true })).primer, null)
})

// ── The capability report ────────────────────────────────────────────────────────────────────────────────────────

test('a server builds 3D when a reconstruction stage is ready, can\'t when none is and didn\'t say without a report', () => {
  const report = (...stages: Array<[string, string]>) => ({ pipelines: stages.map(([id, status]) => ({ id, status })) })
  assert.equal(readBuilds3d(report(['lingbot-map-reconstruct', 'ready'])), 'yes')
  assert.equal(readBuilds3d(report(['ingest', 'ready'], ['splat-train-spirula', 'ready'])), 'yes')
  assert.equal(readBuilds3d(report(['splat-train', 'ready'])), 'yes')
  assert.equal(readBuilds3d(report(['splat-train-splatkit', 'ready'])), 'yes')
  assert.equal(readBuilds3d(report(['lingbot-map-reconstruct', 'missing'], ['splat-train', 'skipped'])), 'no')
  assert.equal(readBuilds3d(report(['ingest', 'ready'], ['vlm-detect', 'ready'])), 'no', 'naming things is not building 3D')
  assert.equal(readBuilds3d(report()), 'no')
  assert.equal(readBuilds3d({}), 'unknown')
  assert.equal(readBuilds3d(null), 'unknown')
  assert.equal(readBuilds3d('not json'), 'unknown')
  assert.equal(readBuilds3d({ pipelines: 'ready' }), 'unknown')
})

test('the report is asked for once per server for the page\'s life and a failed request reads as didn\'t say', async () => {
  forgetBuilds3d()
  const asked: string[] = []
  const answering = (body: unknown, status = 200) => (async (url: string) => {
    asked.push(url)
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  const ready = { pipelines: [{ id: 'lingbot-map-reconstruct', status: 'ready' }] }

  assert.equal(await serverBuilds3d(ORIGIN, answering(ready)), 'yes')
  assert.equal(await serverBuilds3d(ORIGIN, answering({ pipelines: [] })), 'yes', 'kept for the session')
  assert.deepEqual(asked, [`${ORIGIN}${CAPABILITIES_PATH}`])

  assert.equal(await serverBuilds3d('https://other.example.ts.net', answering({ pipelines: [] })), 'no', 'another server is asked')
  assert.equal(await serverBuilds3d('https://down.example.ts.net', answering({}, 503)), 'unknown')
  assert.equal(await serverBuilds3d('https://gone.example.ts.net', (async () => { throw new TypeError('offline') }) as typeof fetch), 'unknown')
  assert.equal(asked.length, 3)

  forgetBuilds3d()
  assert.equal(await serverBuilds3d(ORIGIN, answering({ pipelines: [] })), 'no', 'asked again once forgotten')
  forgetBuilds3d()
})

test('a failed request is not kept: a server that was down is read by the next screen and then kept', async () => {
  forgetBuilds3d()
  const asked: string[] = []
  const ready = { pipelines: [{ id: 'lingbot-map-reconstruct', status: 'ready' }, { id: 'floor-plan', status: 'ready' }] }
  let answer: 'offline' | 503 | 200 = 'offline'
  const send = (async (url: string) => {
    asked.push(url)
    if (answer === 'offline') throw new TypeError('offline')
    return Response.json(answer === 503 ? {} : ready, { status: answer })
  }) as unknown as typeof fetch

  // Home and Settings asking at once while the server is down share one request.
  assert.deepEqual(await Promise.all([serverBuilds3d(ORIGIN, send), serverStages(ORIGIN, send)]), ['unknown', null])
  assert.equal(asked.length, 1)
  assert.equal(await serverBuilds3d(ORIGIN, send), 'unknown', 'still down')
  assert.equal(asked.length, 2, 'asked again, not read from the failure')
  answer = 503
  assert.equal(await serverStages(ORIGIN, send), null, 'a 503 is a failure too')
  assert.equal(asked.length, 3)

  answer = 200
  assert.equal(await serverBuilds3d(ORIGIN, send), 'yes', 'read once the server answers')
  assert.equal((await serverStages(ORIGIN, send))?.floorPlans, true)
  answer = 'offline'
  assert.equal(await serverBuilds3d(ORIGIN, send), 'yes', 'the report it gave is kept for the page\'s life')
  assert.equal(asked.length, 4)
  assert.deepEqual(new Set(asked), new Set([`${ORIGIN}${CAPABILITIES_PATH}`]))
  forgetBuilds3d()
})

// ── Photos for 3D: the consent record ────────────────────────────────────────────────────────────────────────────

function memoryStorage(): ConsentStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: (key) => { data.delete(key) },
  }
}

test('the first run\'s question keeps every claim of today\'s consent words, adds the host and how to stop, at version 1', () => {
  const asked = [KEYFRAME_CONSENT_COPY.firstRun.title, KEYFRAME_CONSENT_COPY.firstRun.body, firstRunWhere(HOST)].join(' ')
  assert.match(asked, /camera photos/, 'what is sent')
  assert.match(asked, /where it stood/, 'with the phone\'s pose')
  assert.match(asked, /to your server/, 'where it goes')
  assert.match(asked, /builds the room in 3D/, 'what for')
  assert.match(asked, /people, screens and papers/, 'what a photo of a room can show')
  assert.match(asked, /only to beta-red\.capybara-ulmer\.ts\.net:18443\./, 'the host, by name')
  assert.match(asked, /To stop at any time/, 'that it can stop')
  assert.match(asked, /already sent stay on your server until you delete them/, 'and what happens to what was sent')
  for (const text of [...Object.values(KEYFRAME_CONSENT_COPY.firstRun), firstRunWhere(HOST)]) {
    // ADR 0005 rule 3, as tests/unit/node/wp-15b-keyframe-consent.test.ts holds today's words to it.
    assert.doesNotMatch(text, /verified|secure|encrypt|anonymi|private|safe|guarantee|never|delete[sd]? (them )?(automatically|for you)/i, text)
  }
  assert.equal(KEYFRAME_CONSENT_COPY_VERSION, 1, 'the claims are the same, so an earlier yes still counts')
})

test('Start with photos for 3D writes a yes against this server and Start without them a no', () => {
  const storage = memoryStorage()
  let server = ORIGIN
  const at = new Date('2026-12-14T10:00:00Z')
  const consent = new KeyframeConsent({ storage, server: () => server, now: () => at })
  assert.equal(consent.granted, false)

  consent.grant()
  assert.deepEqual(JSON.parse(storage.data.get(KEYFRAME_CONSENT_KEY)!), {
    state: 'granted', at: at.toISOString(), copyVersion: 1, server: ORIGIN,
  })
  assert.equal(new KeyframeConsent({ storage, server: () => ORIGIN }).granted, true, 'A04 then shows the one line')
  server = 'https://other.example.ts.net'
  assert.equal(new KeyframeConsent({ storage, server: () => server }).granted, false, 'another server is asked again')

  const no = new KeyframeConsent({ storage, server: () => ORIGIN })
  no.withdraw()
  assert.equal(JSON.parse(storage.data.get(KEYFRAME_CONSENT_KEY)!).state, 'withdrawn')
  assert.equal(new KeyframeConsent({ storage, server: () => ORIGIN }).granted, false)
})

// ── The page shell ───────────────────────────────────────────────────────────────────────────────────────────────

test('a root page makes what is behind it inert and gives it back; a page with a Back is a layer', () => {
  const fakeDoc = new FakeDocument()
  const doc = asDocument(fakeDoc)
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  const behind = fakeDoc.createElement('main')
  const already = fakeDoc.createElement('aside')
  already.setAttribute('inert', '')
  fakeDoc.body.append(behind)
  fakeDoc.body.append(already)

  const heading = h(doc, 'h1', '', {}, ['Scan a room in 3D'])
  const root = openPage(doc, { heading, body: [heading] }, stack)
  const element = fake(root.element)
  assert.equal(element.getAttribute('role'), 'dialog')
  assert.equal(element.getAttribute('aria-modal'), 'true')
  assert.equal(element.getAttribute('aria-labelledby'), heading.id)
  assert.equal(fake(heading).getAttribute('tabindex'), '-1')
  assert.equal(fakeDoc.activeElement, fake(heading), 'focus goes to the heading')
  assert.equal(behind.hasAttribute('inert'), true)
  assert.equal(element.querySelector('.fp-topbar'), null, 'no Back on a root page')
  assert.equal(history.depth, 0, 'no layer on the back stack')

  const title = h(doc, 'h1', '', {}, ['Sign in with Companion Account'])
  const layer = openPage(doc, { heading: title, body: [title], back: { label: 'Back' } }, stack)
  assert.equal(history.depth, 1, 'a layer on the back stack')
  assert.ok(fake(layer.element).querySelector('.fp-topbar'), 'with its Back')
  assert.equal(element.hasAttribute('inert'), true, 'the root page is behind the layer')
  layer.close()
  history.flush()
  assert.equal(layer.open, false)
  assert.equal(history.depth, 0)
  assert.equal(element.hasAttribute('inert'), false)

  root.close()
  assert.equal(root.open, false)
  assert.equal(element.isConnected, false)
  assert.equal(behind.hasAttribute('inert'), false, 'given back')
  assert.equal(already.hasAttribute('inert'), true, 'what was inert before stays inert')
})

test('opened from Home, Welcome and connect names Home and Back goes there; as the first screen it has no Back', () => {
  const history = new FakeHistory()
  const globals = globalThis as unknown as { window?: unknown }
  const before = globals.window
  // The shared back stack reads the page's own history the first time a layer opens.
  globals.window = { history, addEventListener: history.addEventListener.bind(history) }
  try {
    const fakeDoc = new FakeDocument()
    const home = fakeDoc.createElement('main')
    fakeDoc.body.append(home)
    const ends: string[] = []
    const open = (back?: { label: string }) => openFirstRun({ doc: asDocument(fakeDoc), welcome: true, startWalk: () => null, onEnd: (how) => ends.push(how), ...(back ? { back } : {}) })

    const first = open()
    assert.equal(fakeDoc.body.querySelector('.fp-welcome .fp-topbar'), null)
    assert.equal(history.depth, 0)
    first.close()

    for (const leave of ['bar', 'phone']) {
      ends.length = 0
      const run = open({ label: 'Home' })
      assert.equal(history.depth, 1, 'a layer, so the phone has something to go back from')
      const button = fakeDoc.body.querySelector('.fp-welcome .fp-topbar button')!
      assert.equal(button.textContent, 'Home')
      if (leave === 'bar') button.click()
      else history.back()
      history.flush()
      assert.equal(run.open, false, leave)
      assert.deepEqual(ends, ['back'], leave)
      assert.equal(fakeDoc.body.querySelector('.fp-welcome'), null)
      assert.equal(home.hasAttribute('inert'), false, 'Home is back')
      assert.equal(history.depth, 0)
    }
  } finally {
    globals.window = before
  }
})

// Android's WebView has requestPermission too now, so the Fold7's "Your first room" page said "the camera and motion".
test('only an iPhone or iPad browser asks for motion', () => {
  const asks = { DeviceMotionEvent: { requestPermission: () => Promise.resolve('granted') } }
  const on = (userAgent: string, maxTouchPoints = 5) => ({ ...asks, navigator: { userAgent, maxTouchPoints } })
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1'
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15'
  const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36'
  assert.equal(motionAsked(on(IPHONE), null), true)
  assert.equal(motionAsked(on(MAC), null), true, 'an iPad says it is a Mac')
  assert.equal(motionAsked(on(MAC, 0), null), false, 'a Mac')
  assert.equal(motionAsked(on(ANDROID), null), false)
  assert.equal(motionAsked(on(ANDROID), 'android'), false)
  assert.equal(motionAsked(on(IPHONE), 'ios'), false, 'the iOS app grants it without a prompt')
  assert.equal(motionAsked({ navigator: { userAgent: IPHONE, maxTouchPoints: 5 } }, null), false, 'a browser with nothing to ask')
})

test('headsets explain image limits even with a 3D server and preserve both consent choices', () => {
  const phone = firstRoomView(state())
  const room = firstRoomView(state({ headset: true }))
  assert.equal(phone.primer, 'Your phone asks to use the camera next.')
  assert.deepEqual(room.starts, phone.starts)
  assert.equal(room.ask?.host, HOST)
  assert.match(room.ask!.body, /If your headset provides camera images/)
  assert.match(room.ask!.where, /open More and choose Stop photos/)
  assert.match(room.get, /preview only/)
  // Once the headset has let the page use the camera, it gets what the phone does.
  const allowed = firstRoomView(state({ headset: true, cameraAllowed: true }))
  assert.deepEqual([allowed.getHeading, allowed.get, allowed.primer], [phone.getHeading, phone.get, null])
  // On a PICO the permission says nothing of the images.
  assert.match(firstRoomView(state({ headset: true, cameraAllowed: true, importsOnly: true })).get, /preview only/)
  assert.match(room.tips.join(' '), /floor.*ceiling/)
  assert.doesNotMatch(JSON.stringify(room), /phone/i)
  const offline = firstRoomView(state({ headset: true, noServer: true }))
  assert.equal(offline.ask, null)
  assert.doesNotMatch(JSON.stringify(offline), /phone|measured/i)
})
