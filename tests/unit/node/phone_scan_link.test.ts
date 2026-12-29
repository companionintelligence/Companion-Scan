/**
 * "Scan with a phone" in the editor (src/viewer/device-link.ts `phoneScan`, src/viewer/scanner-share.ts) and the way a
 * phone that follows it signs in and comes back (src/shared/sign-in-link.ts `signInHref`): the link and the code name the
 * Place and, where a sign-in does the job, hold no key; a name that is not a well-formed one never reaches the address;
 * where the server asks for a key all the same the link stays as it was.
 *
 * The same rules against a real server are tests/unit/server/phone_scan_link.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/phone_scan_link.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { phoneScan, phoneScanInRoom, phoneScanLink, type DeviceAccess, type PhoneScan } from '../../../src/viewer/device-link.ts'
import { drawScannerShare, SCAN_ADDRESS_ON_THIS_COMPUTER } from '../../../src/viewer/scanner-share.ts'
import { placeName, placeSearch } from '../../../src/shared/place-link.ts'
import { SIGN_IN_HREF, signInHref } from '../../../src/shared/sign-in-link.ts'
import { loadCompiledQrCode } from '../../../scripts/lib/qr-code-compiled.mjs'
import { FakeWindow, type FakeElement } from './support/fake-event-dom.ts'

const PLACE = 'proj-1700000000000'
const SCANNER_KEY = 'scanner-3f2b1c9a-77de-4d21-9a6e-1b0c5d4e8f77'
const EDITOR_KEY = 'editor-0a1b2c3d-1111-4222-8333-444455556666'
/** The links GET /worlds/:slug/share gives: each holds its role's key. */
const LINKS = {
  scanner: `https://scan.example:5173/scanner.html?world=project-${PLACE}&token=${SCANNER_KEY}`,
  editor: `https://scan.example:5173/editor?world=project-${PLACE}&token=${EDITOR_KEY}`,
  viewer: 'https://scan.example:5173/editor?world=project-proj-1700000000000&token=viewer-1',
}
const ON_SCREEN = `world=project-${PLACE}&project=${PLACE}`
const access = (signIn: DeviceAccess['signIn'], signedIn: boolean, keyless: DeviceAccess['keyless']): DeviceAccess => ({ signIn, signedIn, keyless })

/** No key of any kind in an address: a `token` parameter, or either key above. */
function holdsNoKey(url: string): void {
  assert.ok(!/token/i.test(url), url)
  for (const key of [SCANNER_KEY, EDITOR_KEY, 'viewer-1']) assert.ok(!url.includes(key), url)
}

test('the link names the Place with ?project= and its world with ?world=, and carries no key', () => {
  const place = `?world=project-${PLACE}&project=${PLACE}`
  assert.equal(phoneScanLink(LINKS.scanner, ON_SCREEN, 'http://x'), `https://scan.example:5173/scanner.html${place}`)
  assert.equal(phoneScanLink(LINKS.editor, `project=${PLACE}&token=owner-1`, 'http://x'), `https://scan.example:5173/scanner.html${place}`)
  assert.equal(phoneScanLink('https://scan.example/editor?world=house&token=t', 'world=house', 'http://x'), 'https://scan.example/scanner.html?world=house')
  assert.equal(phoneScanLink('https://scan.example/editor?world=default&token=t', 'world=default&project=proj-default', 'http://x'),
    'https://scan.example/scanner.html?world=default&project=proj-default', 'the default world filtered to a Place')
  // A server behind a path prefix keeps it, and a link of the scanner's own page loses its page.
  assert.equal(phoneScanLink('https://hub.example/apps/scan/scanner.html?world=house&token=t', '', 'http://x'), 'https://hub.example/apps/scan/scanner.html?world=house')
  // Without share links: the page's own address and Place, and not the page's key.
  assert.equal(phoneScanLink(undefined, `project=${PLACE}&token=viewer-1`, 'http://192.168.1.20:8000/'), `http://192.168.1.20:8000/scanner.html${place}`)
  assert.equal(phoneScanLink('not a link', '', 'http://192.168.1.20:8000'), 'http://192.168.1.20:8000/scanner.html?world=default')
  for (const url of [phoneScanLink(LINKS.scanner, ON_SCREEN, 'http://x'), phoneScanLink(undefined, 'token=a&project=p1&world=w', 'http://h')]) holdsNoKey(url)
})

test('only a well-formed name goes into the address, so a page address cannot point the link anywhere else', () => {
  const tricks = ['../../etc', 'a/b', 'a%2Fb', 'a.b', 'p1&token=stolen', 'p1#frag', 'p1?x=1', 'a b', '', 'x'.repeat(97), '\u0000', 'p1\r\nHost: evil.example']
  for (const trick of tricks) {
    for (const search of [new URLSearchParams({ project: trick }).toString(), new URLSearchParams({ world: trick }).toString()]) {
      const url = phoneScanLink(undefined, search, 'https://scan.example')
      assert.match(url, /^https:\/\/scan\.example\/scanner\.html(\?(world|project)=[A-Za-z0-9_-]+(&(world|project)=[A-Za-z0-9_-]+)?)?$/, `${JSON.stringify(trick)} gave ${url}`)
      assert.ok(trick === '' || /^[A-Za-z0-9_-]+$/.test(trick) || !url.includes(trick), `${JSON.stringify(trick)} reached ${url}`)
    }
  }
  assert.equal(phoneScanLink(undefined, 'project=../../etc', 'https://scan.example'), 'https://scan.example/scanner.html', 'the Place is left out, not guessed')
  assert.equal(phoneScanLink(undefined, 'world=default&project=../../etc', 'https://scan.example'), 'https://scan.example/scanner.html?world=default')
  assert.equal(phoneScanLink(undefined, 'world=../x&project=p1', 'https://scan.example'), 'https://scan.example/scanner.html?project=p1')
  // A share link's own world is read the same way.
  assert.equal(phoneScanLink('https://scan.example/editor?world=a%2F..%2Fb&token=t', '', 'http://x'), 'https://scan.example/scanner.html')
  assert.equal(placeName('proj-1700000000000'), 'proj-1700000000000')
  for (const bad of [null, undefined, '', 'a.b', 'a/b', 'a b', 'x'.repeat(97)]) assert.equal(placeName(bad), null, String(bad))
  assert.equal(placeSearch('?project=p1&token=t&world=w&scan=s&mock=1'), '?world=w&project=p1', 'nothing but the Place is kept')
})

test('with sign-in on the link holds no key, whatever the page was opened with, and says what the phone needs', () => {
  const here = phoneScan(LINKS, ON_SCREEN, 'http://x', access('on', true, 'change'))
  assert.equal(here.url, `https://scan.example:5173/scanner.html?world=project-${PLACE}&project=${PLACE}`)
  assert.equal(here.holdsKey, false)
  assert.match(here.text, /sign in on the phone with your Companion Account/)
  assert.equal(here.tone, 'info')
  // A page opened on a share link has no session: the link is still the keyless one, and the note says to sign in.
  const shared = phoneScan(LINKS, ON_SCREEN, 'http://x', access('on', false, 'look'))
  assert.equal(shared.url, here.url)
  assert.equal(shared.holdsKey, false)
  assert.equal(shared.tone, 'check')
  assert.match(shared.text, /holds no key.*has to sign in with a Companion Account/)
  for (const scan of [here, shared]) {
    holdsNoKey(scan.url)
    assert.match(scan.caption ?? '', /holds no key.*signs in/)
  }
  // A view link is given the scanner link too: its key is never read.
  holdsNoKey(phoneScan({ viewer: LINKS.viewer }, ON_SCREEN, 'http://x', access('on', false, 'look')).url)
  holdsNoKey(phoneScan(null, ON_SCREEN, 'http://x', access('on', false, 'look')).url)
})

test('with no sign-in the link holds no key where a device with none may change the Place', () => {
  const open = phoneScan(LINKS, ON_SCREEN, 'http://x', access('off', false, 'change'))
  assert.equal(open.url, `https://scan.example:5173/scanner.html?world=project-${PLACE}&project=${PLACE}`)
  assert.equal(open.holdsKey, false)
  holdsNoKey(open.url)
  assert.equal(open.text, 'Point a phone camera here to capture into this place.', 'the words it always had')
  assert.match(open.caption ?? '', /holds no key/)
})

test('where the server has no sign-in and still asks for a key, or cannot be asked, the link stays as it was, with the Place named', () => {
  for (const asked of [access('off', false, 'look'), access('off', false, 'none'), access('off', false, 'unknown'), access('unknown', false, 'look'), access('unknown', false, 'unknown')]) {
    const kept = phoneScan(LINKS, ON_SCREEN, 'http://x', asked)
    const url = new URL(kept.url)
    assert.equal(url.origin + url.pathname, 'https://scan.example:5173/scanner.html', JSON.stringify(asked))
    assert.equal(url.searchParams.get('token'), SCANNER_KEY, 'the scanner link the server gave')
    assert.equal(url.searchParams.get('world'), `project-${PLACE}`)
    assert.equal(url.searchParams.get('project'), PLACE, 'and the scanner is told the Place')
    assert.equal(kept.holdsKey, true)
    assert.equal(kept.caption, null, "the share codes' own words, which say the code holds a role")
    assert.ok(!kept.url.includes(EDITOR_KEY), 'only the scanner link is kept, never the key of another')
  }
  // Without a scanner link there is none to keep.
  const none = phoneScan({ editor: LINKS.editor }, ON_SCREEN, 'http://x', access('off', false, 'look'))
  assert.equal(none.url, `https://scan.example:5173/scanner.html?world=project-${PLACE}&project=${PLACE}`)
  assert.equal(none.holdsKey, false)
  assert.match(none.caption ?? '', /holds no key/)
})

test('Scan on a room names the room as well, so the phone opens on it and its Scan again walks into it', () => {
  const room = 'area-0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9'
  const here = phoneScan(LINKS, ON_SCREEN, 'http://x', access('on', true, 'change'))
  const inRoom = phoneScanInRoom(here, room)
  assert.equal(inRoom.url, `https://scan.example:5173/scanner.html?world=project-${PLACE}&project=${PLACE}&room=${room}`)
  assert.deepEqual({ ...inRoom, url: here.url }, here, 'only the address changes')
  holdsNoKey(inRoom.url)
  // The scanner link the server gave keeps its key, with the room added.
  const kept = new URL(phoneScanInRoom(phoneScan(LINKS, ON_SCREEN, 'http://x', access('off', false, 'look')), room).url)
  assert.deepEqual(['token', 'project', 'room'].map((key) => kept.searchParams.get(key)), [SCANNER_KEY, PLACE, room])
  // No room, one that is not a well-formed name, or a link that names no Place: the link as it was.
  for (const bad of [null, '', 'a/b', 'x&token=stolen', 'a b', 'x'.repeat(97)]) assert.equal(phoneScanInRoom(here, bad), here, String(bad))
  const noPlace = phoneScan(null, 'world=house', 'https://scan.example', access('off', false, 'change'))
  assert.equal(phoneScanInRoom(noPlace, room), noPlace)
  // The phone takes it: scanner.html hands its query to Home, which opens that room's page once it has read the place.
  const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
  assert.match(read('scanner.html'), /location\.replace\('\/' \+ location\.search \+ location\.hash\)/)
  assert.match(read('src/main.ts'), /const roomId = url\.searchParams\.get\('room'\)/)
  // The editor names the room each Scan is for, and none for the scans in no room.
  const viewer = read('src/viewer/viewer.ts')
  assert.match(viewer, /scanRoom = room === null \|\| room\.id === NO_ROOM_ID \? null : room\.id\s*\/\/[^\n]*\s*const files = [^\n]*\s*files\.href = currentProject \? roomPageHref\(currentProject\.projectId, scanRoom\) : '\/'\s*renderScannerShare\(placeScan\)\s*pop\.showPopover\(\)/)
  assert.match(viewer, /placeScan = place\s*const scan = place && phoneScanInRoom\(place, scanRoom\)/)
})

test('the sign-in a phone starts from the scanner returns to the Place it opened, and to nothing else of the page', () => {
  assert.equal(signInHref(''), SIGN_IN_HREF, 'no Place: the scanner root, as before')
  assert.equal(signInHref('?mock=1&token=abc'), SIGN_IN_HREF)
  const href = signInHref(`?project=${PLACE}&token=abc&mock=1`)
  const target = new URL(href, 'https://scan.example')
  assert.equal(target.pathname, '/authenticate/oidc')
  assert.equal(target.searchParams.get('redirect'), `/?project=${PLACE}`)
  // The phone link's own query (the Place and its world) comes back whole.
  const fromLink = new URL(signInHref(`?world=project-${PLACE}&project=${PLACE}`), 'https://scan.example').searchParams.get('redirect')
  assert.equal(fromLink, `/?world=project-${PLACE}&project=${PLACE}`)
  assert.equal(new URL(signInHref('?world=house'), 'https://scan.example').searchParams.get('redirect'), '/?world=house')
  // A name that is not a well-formed one is not carried.
  for (const bad of ['?project=../x', '?project=a%2F..%2Fb&world=//evil.example', '?world=https://evil.example', '?project=a.b']) {
    assert.equal(signInHref(bad), SIGN_IN_HREF, bad)
  }
  assert.equal(new URL(signInHref('?project=p1&world=//evil.example'), 'https://scan.example').searchParams.get('redirect'), '/?project=p1')
})

/** What drawScannerShare asks of its parts, recorded. */
function drawBlock(scan: PhoneScan, reach: 'tailnet' | 'this-computer' = 'tailnet') {
  const doc = new FakeWindow().document
  const target = doc.createElement('div')
  doc.body.appendChild(target)
  const asked: Array<{ url: string; caption: string | null }> = []
  const copies: Array<{ url: string; secret: boolean }> = []
  const parts = {
    qr: (url: string, caption: string | null) => {
      asked.push({ url, caption })
      const button = doc.createElement('button')
      const panel = doc.createElement('div')
      panel.className = 'world-link-qr'
      button.className = 'qr-link-btn'
      return { button: button as unknown as HTMLElement, panel: panel as unknown as HTMLElement }
    },
    copy: (_button: HTMLButtonElement, url: string, secret: boolean) => { copies.push({ url, secret }) },
  }
  drawScannerShare(target as unknown as HTMLElement, scan, reach, parts)
  return { target: target as FakeElement, asked, copies }
}

test('the block gives the code and the copy button the keyless link, and says what the phone needs', () => {
  const scan = phoneScan(LINKS, ON_SCREEN, 'http://x', access('on', false, 'look'))
  const { target, asked, copies } = drawBlock(scan)
  assert.deepEqual(asked, [{ url: scan.url, caption: scan.caption }])
  holdsNoKey(asked[0]!.url)
  assert.deepEqual(copies, [{ url: scan.url, secret: false }], 'a link with no key is not copied as a secret')
  assert.equal(target.byClass('scanner-share-head')[0]?.title, scan.url)
  const note = target.byClass('scanner-share-head')[0]!.children[1]!
  assert.equal(note.textContent, scan.text)
  assert.equal(note.dataset['tone'], 'check')
  assert.equal(target.byClass('world-link-qr').length, 1)
  assert.deepEqual(target.byClass('ed-btn').map((button) => button.textContent || 'code'), ['code', 'Copy'])
})

test('a link that holds a key is copied as a secret, and a loopback address gets no code', () => {
  const kept = phoneScan(LINKS, ON_SCREEN, 'http://x', access('off', false, 'look'))
  assert.deepEqual(drawBlock(kept).copies, [{ url: kept.url, secret: true }])
  const local = drawBlock(phoneScan(LINKS, ON_SCREEN, 'http://x', access('on', true, 'change')), 'this-computer')
  assert.deepEqual(local.target.byClass('ed-btn').map((button) => button.textContent || 'code'), ['Copy'], 'no code a phone could not use')
  assert.equal(local.target.byClass('scanner-share-head')[0]!.children[1]!.textContent, SCAN_ADDRESS_ON_THIS_COMPUTER)
})

test('the code the block draws encodes the keyless link, and not the scanner link the server gave', async () => {
  const { qrCodeSvg, qrcodegen } = await loadCompiledQrCode() as {
    qrCodeSvg: (value: string, options?: Record<string, unknown>) => string
    qrcodegen: { QrCode: { encodeText(text: string, ecl: unknown): { size: number; getModule(x: number, y: number): boolean }; Ecc: { MEDIUM: unknown } } }
  }
  const modulesOf = (svg: string): Set<string> => new Set([...svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${Number(m[1]) - 4},${Number(m[2]) - 4}`))
  const encoded = (text: string): Set<string> => {
    const qr = qrcodegen.QrCode.encodeText(text, qrcodegen.QrCode.Ecc.MEDIUM)
    const out = new Set<string>()
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.getModule(x, y)) out.add(`${x},${y}`)
    return out
  }
  const scan = phoneScan(LINKS, ON_SCREEN, 'http://x', access('on', true, 'change'))
  // The viewer paints qrCodeSvg(url) of the url it is given (buildQrDisclosure); here that is the url the block asks for.
  const { asked } = drawBlock(scan)
  const drawn = modulesOf(qrCodeSvg(asked[0]!.url))
  assert.deepEqual([...drawn].sort(), [...encoded(scan.url)].sort(), 'the symbol is the keyless link')
  assert.notDeepEqual([...drawn].sort(), [...encoded(LINKS.scanner)].sort(), 'not the link with the key')
})

test("the editor's phone-scan block is fed the link of phoneScan and the code paints the url it is given", () => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  // The share payload's scanner link, key and all, is never handed to the block or to the code as it came.
  assert.ok(!/renderScannerShare\(\s*payload\.links/.test(viewer), 'the scanner link of the payload goes through phoneScan')
  assert.match(viewer, /renderScannerShare\(scan\)/)
  assert.match(viewer, /phoneScan\(payload\.links, onScreen\.toString\(\), apiBase\(\) \|\| location\.origin, await access\)/)
  assert.match(viewer, /drawScannerShare\(target, scan,/)
  assert.match(viewer, /phoneServer\?\.setScannerLink\(scan\?\.url\)/)
  // buildQrDisclosure paints the address it is given, which is the block's `url`.
  assert.match(viewer, /\$\{qrCodeSvg\(url, \{ size, label: `\$\{roleLabel\} link` \}\)\}/)
  assert.match(viewer, /qr: \(url, caption\) => buildQrDisclosure\(url,/)
})
