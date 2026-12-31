/**
 * Share Home (A29) and Ask an AI about Home (A30) under their screens: the words, the links by role, the link another
 * phone scans into the place with, the files listed, the keys in force and what the setup holds. The sheets and the page
 * are driven in tests/mock-footprint-share.spec.ts. Ticket:
 * docs/factory/29-footprint-redesign/0015-share-and-ask-an-ai.md.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_share.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AGENT_CLIENTS, AGENT_KEY_PLACEHOLDER, agentSetup, maskKey, setupToCopy, setupToSend } from '../../../src/agents/agent-setup.ts'
import {
  downloadFiles, helperLink, jobWatcher, keysInForce, linkMember, linkToken, modelLeftOut, placeWorld, queueFullWaitMs, roleLink, serverBase,
  stoppedKeys, WATCH_MISSES, type PlaceShare, type WatchedJob,
} from '../../../src/project/share-model.ts'
import { helperPlace, placeSearch } from '../../../src/shared/place-link.ts'
import { shareText, type ShareEnv } from '../../../src/shared/share-text.ts'
import { contextText } from '../../../src/ui/fp/camera-copy.ts'
import { downloadFile } from '../../../src/ui/fp/download-file.ts'
import { memoryAddress, memoryKeepLine, type MemoryKeepState } from '../../../src/ui/fp/memory-keep.ts'
import * as words from '../../../src/ui/fp/share-copy.ts'
import type { WorldJob, WorldMember, WorldProject } from '../../../src/world/types.ts'

const NOW = Date.UTC(2026, 11, 15, 12)
const DAY = 24 * 60 * 60 * 1000
const BASE = 'https://beta-red.example'

const SHARE: PlaceShare = {
  role: 'editor',
  links: {
    viewer: `${BASE}/editor?world=project-home&token=tok-viewer`,
    commenter: `${BASE}/editor?world=project-home&token=tok-commenter`,
    editor: `${BASE}/editor?world=project-home&token=tok-editor`,
    scanner: `${BASE}/scanner.html?world=project-home&project=home`,
  },
}

// ── The words ────────────────────────────────────────────────────────────────

test('A29: the sheet\'s words are the design\'s, with the place and the server named', () => {
  assert.equal(words.shareTitle('Home'), 'Share Home')
  assert.deepEqual(words.LINK_ROLES.map((role) => words.SHARE_COPY.roles[role]), ['Can look', 'Can comment', 'Can edit'])
  assert.deepEqual(words.LINK_ROLES.map((role) => words.roleLine(role, 'Home')), [
    'They can look around Home in 3D and see its things.',
    'They can also add notes.',
    'They can also rename, move and remove things.',
  ])
  assert.equal(words.linkReach('Home'), 'People with a link see Home in their browser. They don\'t need the app.')
  assert.equal(words.SHARE_COPY.cantSwitchOff, 'You can\'t switch a link off from this phone yet. Send it only to people you trust.')
  assert.equal(words.letAnotherPhone('Home'), 'Let another phone scan into Home')
  assert.equal(words.helperTitle('Home'), 'Scan into Home from another phone')
  assert.equal(words.scanInto('Home'), 'Scan into Home?')
  assert.equal(words.scanIntoBody('Home', 'beta-red'), 'This link opens the scanner for Home on beta-red. Your access depends on the server settings.')
  assert.equal(words.memoryLine('Home'), 'Sends every scan of Home once. You see what goes first.')
})

test('A30: the page\'s words are the design\'s', () => {
  assert.equal(words.askTitle('Home'), 'Ask an AI about Home')
  assert.equal(words.askIntro('Home', 'beta-red'), 'An assistant on your computer can answer questions about Home, like what\'s in the living room. It reads Home through beta-red and can\'t change anything.')
  assert.deepEqual(words.KEY_LASTS.map((choice) => choice.label), ['1 day', '7 days', '30 days', '90 days', '1 year'])
  assert.equal(words.KEY_LASTS.find((choice) => choice.days === words.KEY_DAYS_FIRST)?.label, '30 days')
  assert.equal(words.keyWorks('Home', 'beta-red'), 'It works. The key can read Home on beta-red.')
  assert.equal(words.noAnswer('beta-red'), 'beta-red didn\'t answer the test. Try again in a moment.')
  assert.equal(words.accessOff('beta-red'), 'AI access is off on beta-red. Whoever set up beta-red can turn it on.')
  assert.equal(words.keysFull('Home'), 'Home has 20 keys in use, the most it can hold. A place frees up when a key ends.')
  assert.equal(words.ownerOnly('Home'), 'Only Home\'s owner can turn keys off. Each key stops on its end date.')
  // Where sign-in is off, nothing gives anyone the owner's link, so the line names sign-in instead of an owner.
  assert.equal(words.keysNeedSignIn('beta-red'), 'Turning keys off needs sign-in, which is off on beta-red. Each key stops on its end date.')
  // A key made there with the editor link is turned off with that link (server/world/world_members.ts, `revokeMember`).
  assert.equal(words.keysNeedSignIn('beta-red', true), 'Turning keys off needs sign-in, which is off on beta-red. Each key stops on its end date. It also stops if the editor link is turned off.')
})

test('turning off the editor link says the keys made with it stop too; the other links make no keys', () => {
  for (const role of ['viewer', 'commenter'] as const) {
    assert.equal(words.turnOffLinkBody('Home', role), 'Anyone with the link now loses access to Home. You can copy a new one.')
  }
  assert.equal(words.turnOffLinkBody('Home', 'editor'), 'Anyone with the link now loses access to Home. Keys made with this link stop working too. You can copy a new one.')
})

test('Memory not connected says where it gets connected: the Hub, the server\'s two settings, or who set the server up', () => {
  assert.equal(words.memoryNotConnected('beta-red', true), 'Connect Memory on Companion Scan\'s page in Companion Hub first.')
  assert.equal(words.memoryNotConnected('beta-red', false), 'Whoever set up beta-red can connect it with CI_SERVER_URL and CI_SERVER_TOKEN.')
  assert.equal(words.memoryNotConnected('beta-red', null), 'Whoever set up beta-red can connect it.')
  // Nothing in the app connects Memory, so no line sends the person to Settings for it.
  for (const hub of [true, false, null]) assert.doesNotMatch(words.memoryNotConnected('beta-red', hub), /Settings/)
})

test('a server open to requests with no token says a link is not what keeps the place unchanged', () => {
  assert.equal(words.openInstallLine('beta-red', 'Home'), 'Sign-in is off on beta-red, so anyone who can open it can change Home, with or without a link.')
})

test('AI access off names private mode, the setting the agent docs start from, not the older compatibility mode', () => {
  assert.equal(words.ASK_COPY.setting, 'AGENT_MCP_PRIVATE=1')
  assert.match(readFileSync(new URL('../../../docs/operations/AGENT_MCP.md', import.meta.url), 'utf8'), /^1\. Set `AGENT_MCP_PRIVATE=1` or `true` on the Scan \*\*server\*\*/m)
})

test('a key\'s end is a day and a month, with the year on one about a year away', () => {
  assert.equal(words.keyMade('Laptop', NOW + 30 * DAY, NOW), 'Key made for Laptop. It ends 14 Jan.')
  assert.equal(words.endsWhen(NOW + 7 * DAY, NOW), 'Ends 22 Dec.')
  assert.equal(words.endsWhen(NOW + 365 * DAY, NOW), 'Ends 15 Dec 2027.')
})

test('the camera\'s label on a helper\'s phone names the place it scans into', () => {
  assert.equal(contextText('Home', true), 'Scanning into Home')
  assert.equal(contextText('Home'), 'New room in Home')
  assert.equal(contextText(null, true), 'New room')
})

// ── The links ────────────────────────────────────────────────────────────────

test('a role\'s link is the server\'s own, and opens on the room it was shared from', () => {
  assert.equal(roleLink(SHARE, 'commenter', null), SHARE.links.commenter)
  const room = new URL(roleLink(SHARE, 'commenter', 's living')!)
  assert.equal(room.searchParams.get('scan'), 's living')
  assert.equal(room.searchParams.get('token'), 'tok-commenter')
  assert.equal(room.searchParams.get('world'), 'project-home')
  assert.equal(roleLink({ role: 'editor', links: {} }, 'viewer', null), null)
})

test('a link\'s key is read for the calls that ask for one, and is empty where there is none', () => {
  assert.equal(linkToken(SHARE, 'editor'), 'tok-editor')
  assert.equal(linkToken(SHARE, 'owner'), '')
  assert.equal(linkToken(null, 'editor'), '')
})

test('the server\'s address comes from its own links', () => {
  assert.equal(serverBase(SHARE), BASE)
  assert.equal(serverBase({ role: 'viewer', links: { viewer: 'https://host.example/scan/editor?world=w&token=t' } }), 'https://host.example/scan')
  assert.equal(serverBase({ role: null, links: {} }), null)
})

test('the other phone\'s link names the place, asks first and holds no key', () => {
  for (const share of [SHARE, { role: null, links: {} } satisfies PlaceShare]) {
    const link = new URL(helperLink(share, 'home', BASE))
    assert.equal(link.origin, BASE)
    assert.match(link.pathname, /scanner/)
    assert.equal(link.searchParams.get('project'), 'home')
    assert.equal(link.searchParams.get('world'), placeWorld('home'))
    assert.equal(helperPlace(link.search), 'home')
    assert.equal(link.searchParams.get('token'), null)
  }
})

test('a helper\'s address is one that says so and names a place, and signing in keeps it', () => {
  assert.equal(helperPlace('?project=home&world=project-home&helper=1'), 'home')
  assert.equal(helperPlace('?project=home&world=project-home'), null)
  assert.equal(helperPlace('?project=home&helper=0'), null)
  assert.equal(helperPlace('?helper=1'), null)
  assert.equal(helperPlace('?project=../up&helper=1'), null)
  const kept = new URLSearchParams(placeSearch('?project=home&world=project-home&helper=1&token=tok-editor&debug=remote'))
  assert.deepEqual([...kept.keys()].sort(), ['helper', 'project', 'world'])
  assert.equal(new URLSearchParams(placeSearch('?project=home&world=project-home')).has('helper'), false)
})

// ── The keys and the links in use ────────────────────────────────────────────

const member = (memberId: string, extra: Partial<WorldMember>): WorldMember =>
  ({ memberId, role: 'viewer', createdAt: new Date(NOW).toISOString(), ...extra }) as WorldMember
const at = (time: number): string => new Date(time).toISOString()

const MEMBERS: WorldMember[] = [
  member('m-off', { revokedAt: at(NOW - DAY) }),
  member('m-view', {}),
  member('m-edit', { role: 'editor' }),
  member('k-late', { label: 'Work PC', expiresAt: at(NOW + 60 * DAY) }),
  member('k-soon', { label: 'Laptop', expiresAt: at(NOW + 3 * DAY) }),
  member('k-ended', { label: 'Old', expiresAt: at(NOW - DAY) }),
  member('k-revoked', { label: 'Lost', expiresAt: at(NOW + DAY), revokedAt: at(NOW) }),
  member('k-plain', { label: '  ', expiresAt: at(NOW + 90 * DAY) }),
  member('k-stopped', { label: 'Their PC', expiresAt: at(NOW + 5 * DAY), stopped: true }),
  member('k-stopped-ended', { label: 'Their old PC', expiresAt: at(NOW - DAY), stopped: true }),
  member('k-stopped-revoked', { label: 'Their lost PC', expiresAt: at(NOW + DAY), revokedAt: at(NOW), stopped: true }),
]

test('the keys in force are the members that end and haven\'t, the soonest first', () => {
  assert.deepEqual(keysInForce(MEMBERS, NOW).map((key) => [key.memberId, key.name]), [['k-soon', 'Laptop'], ['k-late', 'Work PC'], ['k-plain', 'Key']])
})

test('a key whose account is no longer let in is stopped: out of the keys in force, listed apart while it would still be current', () => {
  assert.deepEqual(stoppedKeys(MEMBERS, NOW).map((key) => [key.memberId, key.name]), [['k-stopped', 'Their PC']])
  assert.equal(words.stoppedKey('Scan on core-6'), 'Stopped. Scan on core-6 no longer lets in the account that made it.')
})

test('a stopped link is still the link in use, so the owner can turn it off and get a new one', () => {
  assert.equal(linkMember([member('m-left', { role: 'editor', stopped: true })], 'editor'), 'm-left')
})

test('a role\'s link in use is the member that never ends, never a key', () => {
  assert.equal(linkMember(MEMBERS, 'viewer'), 'm-view')
  assert.equal(linkMember(MEMBERS, 'editor'), 'm-edit')
  assert.equal(linkMember(MEMBERS, 'commenter'), null)
})

// ── Memory ───────────────────────────────────────────────────────────────────

/**
 * A job list read by hand: each `tick()` lets the watcher's one wait end, and `lists` are what its reads get, in turn.
 * `reads` counts them.
 */
function jobList(lists: Array<readonly WatchedJob[] | null>) {
  const waits: Array<() => void> = []
  const state = { reads: 0 }
  const read = async (): Promise<readonly WatchedJob[] | null> => {
    state.reads += 1
    return lists.shift() ?? null
  }
  const wait = () => new Promise<void>((resolve) => { waits.push(resolve) })
  const tick = async (): Promise<void> => {
    while (waits.length === 0) await new Promise((resolve) => setImmediate(resolve))
    waits.shift()!()
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { read, wait, tick, state }
}

const row = (jobId: string, status: WatchedJob['status'], outcome?: WatchedJob['outcome']): WatchedJob => ({ jobId, status, ...(outcome ? { outcome } : {}) })

test('Memory follows every scan\'s push with one read of the job list at a time, however many there are', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => `job-${i}`)
  const list = jobList([ids.map((id) => row(id, 'completed'))])
  const watcher = jobWatcher(list.read, list.wait)
  const all = Promise.all(ids.map((id) => watcher.watch(id)))
  await list.tick()
  assert.deepEqual(await all, ids.map(() => true))
  assert.equal(list.state.reads, 1, 'one read for thirty jobs')
})

test('each watched job settles by its own row: completed is sent; failed, skipped or gone is not', async () => {
  const list = jobList([
    [row('a', 'processing'), row('b', 'failed'), row('c', 'completed', 'skipped'), row('e', 'queued')],
    [row('a', 'completed'), row('e', 'queued')],
    [row('e', 'completed')],
  ])
  const watcher = jobWatcher(list.read, list.wait)
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((id) => watcher.watch(id))
  await list.tick()
  assert.equal(await b, false)
  assert.equal(await c, false)
  assert.equal(await d, false, 'a job no longer listed')
  await list.tick()
  assert.equal(await a, true)
  await list.tick()
  assert.equal(await e, true)
  assert.equal(list.state.reads, 3, 'the reads stop once nothing is watched')
  // A job watched twice, as two taps that the server answered with one job, settles both.
  const again = jobList([[row('x', 'completed')]])
  const twice = jobWatcher(again.read, again.wait)
  const both = Promise.all([twice.watch('x'), twice.watch('x')])
  await again.tick()
  assert.deepEqual(await both, [true, true])
})

test(`a watched job is taken for lost after ${WATCH_MISSES} reads in a row with no answer, or when the page leaves it`, async () => {
  const list = jobList([null, null, [row('a', 'queued')], ...Array.from({ length: WATCH_MISSES }, () => null)])
  const watcher = jobWatcher(list.read, list.wait)
  let settled: boolean | undefined
  void watcher.watch('a').then((ran) => { settled = ran })
  for (let i = 0; i < 2 + 1 + WATCH_MISSES - 1; i += 1) await list.tick()
  assert.equal(settled, undefined, 'a read with an answer starts the count again')
  await list.tick()
  assert.equal(settled, false)
  let stop = false
  const left = jobList([])
  const stopping = jobWatcher(left.read, left.wait, () => stop)
  const pending = stopping.watch('b')
  stop = true
  await left.tick()
  assert.equal(await pending, false)
  assert.equal(left.state.reads, 0, 'nothing is read once the page has left')
})

/** A memory-push job's row as the server lists it once done (server/main.ts), with what its push said about the model. */
const pushed = (jobId: string, metadata: Record<string, unknown>): WatchedJob =>
  ({ ...row(jobId, 'completed'), artifacts: [{ type: 'memory-event', label: 'Bedroom in Companion Memory', metadata }] })

test('a watched job that ended is handed back as its row; one that failed, was skipped or is gone is not', async () => {
  const sent = pushed('a', { glbFileId: null, glbSkippedReason: 'glb is 2306867200 bytes, over the 536870912 limit' })
  const list = jobList([[sent, row('b', 'failed'), row('c', 'completed', 'skipped')]])
  const watcher = jobWatcher(list.read, list.wait)
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => watcher.ended(id))
  await list.tick()
  assert.deepEqual(await a, sent)
  assert.equal(await b, null)
  assert.equal(await c, null)
  assert.equal(await d, null)
})

test('a push that went without the 3D model is told apart by the reason the server gave', () => {
  assert.equal(modelLeftOut(pushed('p', { glbFileId: 'file-1', glbSkippedReason: null })), null, 'the model went with it')
  assert.equal(modelLeftOut(row('o', 'completed')), null, 'a job that is not a push')
  assert.equal(modelLeftOut(pushed('p', { glbFileId: null, glbSkippedReason: 'glb is 2306867200 bytes, over the 536870912 limit' })), 'too-big')
  assert.equal(modelLeftOut(pushed('p', { glbFileId: null, glbSkippedReason: 'glb not found on disk' })), 'missing')
  assert.equal(modelLeftOut(pushed('p', { glbFileId: null, glbSkippedReason: 'upload failed (HTTP 413)' })), 'refused')
  assert.equal(modelLeftOut(pushed('p', { glbFileId: null, glbSkippedReason: 'upload returned no file id' })), 'failed')
  // A session may finish with or without a model.
  const session = { filename: 'sess-video-1.glb', sessionId: 'sess-video-1' }
  assert.equal(modelLeftOut(pushed('p', { glbSkippedReason: 'glb is 2306867200 bytes, over the 536870912 limit' }), session), 'too-big')
  assert.equal(modelLeftOut(pushed('p', { glbSkippedReason: 'upload failed (HTTP 413)' }), session), 'refused')
  const noGlb = pushed('p', { glbFileId: null, glbSkippedReason: 'glb not found on disk' })
  assert.equal(modelLeftOut(noGlb, { filename: 'sess-video-1.glb', sessionId: 'sess-video-1' }), null, 'a session-backed scan')
  assert.equal(modelLeftOut(noGlb, { filename: '1700000000000_kitchen.glb', sessionId: 'sess-video-1' }), 'missing', 'an upload whose file went')
  // What a server before the 2 GiB read fix said for a scan that size.
  const tooLarge = 'upload error: RangeError [ERR_FS_FILE_TOO_LARGE]: File size (2306867200) is greater than 2 GiB'
  assert.equal(modelLeftOut(pushed('p', { glbFileId: null, glbSkippedReason: tooLarge })), 'failed')
})

test('Sent to Companion Memory without a 3D model says how many went without and why', () => {
  assert.equal(words.memorySentWithoutModels(1, 1, 'too-big', 'beta-red'), 'Sent to Companion Memory without the scan\'s 3D model. It\'s bigger than beta-red sends to Memory.')
  assert.equal(words.memorySentWithoutModels(2, 2, 'refused', 'beta-red'), 'Sent to Companion Memory without the scans\' 3D models. Memory didn\'t take them.')
  assert.equal(words.memorySentWithoutModels(2, 3, 'missing', 'beta-red'), 'Sent to Companion Memory without 2 of the 3 scans\' 3D models. beta-red no longer has their files.')
  assert.equal(words.memorySentWithoutModels(1, 3, 'failed', 'beta-red'), 'Sent to Companion Memory without 1 of the 3 scans\' 3D models. beta-red couldn\'t send it.')
})

test('Share says that all scans are sent only when each went as it is now, with its 3D files', () => {
  const keep: MemoryKeepState = { on: true, again: null, sent: 3, incomplete: 0, others: 0, scans: 3 }
  assert.equal(memoryKeepLine('Home', keep), 'All 3 scans are sent.')
  assert.equal(memoryKeepLine('Home', { ...keep, sent: 1, scans: 1 }), 'The scan is sent.')
  assert.equal(memoryKeepLine('Home', { ...keep, sent: 2 }), '2 of 3 scans are sent as they are now.')
  assert.equal(memoryKeepLine('Home', { ...keep, sent: 1, incomplete: 1, others: 1 }),
    '1 of 3 scans are sent as they are now. 1 went without all its 3D files. 1 from other accounts doesn\'t go.')
  assert.equal(memoryKeepLine('Home', { ...keep, on: false }), 'Each scan of Home goes there by itself.')
  assert.equal(memoryKeepLine('Home', { ...keep, on: false, again: '2026-12-30T10:00:00.000Z' }), 'Nothing goes until you read what goes and turn it on again.')
  assert.equal(memoryKeepLine('Home', keep, false), 'Nothing goes while no Memory is connected.')
  // An older server also counts a scan that changed since, or went without its 3D files.
  assert.equal(memoryKeepLine('Home', { ...keep, others: null }), 'Each scan of Home goes there by itself.')
  assert.equal(memoryKeepLine('Home', { ...keep, sent: 0, scans: 0 }), 'Each scan of Home goes there by itself.')
})

test('the question names the Memory by an address a person can check, not by a Hub\'s name for it', () => {
  assert.equal(memoryAddress('https://memory.example.ts.net/api'), 'memory.example.ts.net')
  assert.equal(memoryAddress('http://192.168.1.20:4000'), '192.168.1.20:4000')
  assert.equal(memoryAddress('http://gateway:8642/api'), null)
  assert.equal(memoryAddress(undefined), null)
})

test('a full queue is asked again after the wait it names; any other refusal is not', () => {
  const full = { error: '200 jobs are already waiting in this world. Try again when some have finished.', code: 'queue-full' }
  assert.equal(queueFullWaitMs(503, full, '60'), 60_000)
  assert.equal(queueFullWaitMs(503, full, '1'), 1_000)
  assert.equal(queueFullWaitMs(503, full, '3600'), 60_000, 'a minute at most')
  assert.equal(queueFullWaitMs(503, full, null), 60_000)
  assert.equal(queueFullWaitMs(503, full, 'Wed, 21 Oct 2026 07:28:00 GMT'), 60_000)
  // A proxy's 503 while the server is down is a failure, as it was.
  assert.equal(queueFullWaitMs(503, { error: 'Service Unavailable' }, '5'), null)
  assert.equal(queueFullWaitMs(503, null, '5'), null)
  assert.equal(queueFullWaitMs(401, { ...full }, '5'), null)
})

// ── Download ─────────────────────────────────────────────────────────────────

type WorldScan = WorldProject['scans'][number]
const scan = (scanId: string): WorldScan => ({ scanId, filename: `${scanId}.glb`, capturedAt: at(NOW) }) as WorldScan
const job = (type: WorldJob['type'], scanId: string, extra: Partial<WorldJob> = {}): WorldJob => ({ jobId: `${type}-${scanId}`, type, scanId, status: 'completed', ...extra }) as WorldJob
const world = (scans: WorldScan[], jobs: WorldJob[]): Pick<WorldProject, 'scans' | 'jobs'> => ({ scans, jobs })

test('Download lists the room\'s files from a room and the place\'s from a place', () => {
  const home = world([scan('s-living'), scan('s-hall')], [job('floor-plan', 's-living')])
  for (const canEdit of [false, true]) {
    assert.deepEqual(downloadFiles(home, 'home', 's-gone', canEdit), [], 'a missing room must not return a Place summary')
  }
  assert.deepEqual(downloadFiles(home, 'home', 's-living', true), [
    { kind: 'room', path: '/scans/s-living.glb' },
    { kind: 'place', path: null },
    { kind: 'summary', path: '/worlds/project-home/summary.md?scan=s-living' },
    { kind: 'floorPlan', path: '/scans/s-living.floor-plan.svg' },
  ])
  assert.deepEqual(downloadFiles(home, 'home', null, true).map((file) => file.kind), ['place', 'summary'])
  assert.deepEqual(downloadFiles(home, 'home', 's-hall', true).map((file) => file.kind), ['room', 'place', 'summary'])
})

test('a room made from a video lists its 3D file once the server has made it, not once its LingBot-Map cloud is ready', () => {
  const video = { ...scan('s-hall'), source: 'video-ingest', status: 'processing' } as WorldScan
  const cloud = job('lingbot-map-reconstruct', 's-hall')
  assert.deepEqual(downloadFiles(world([video], [cloud]), 'home', 's-hall', true).map((file) => file.kind), ['place', 'summary'])
  assert.deepEqual(downloadFiles(world([{ ...video, status: 'ready' }], [cloud]), 'home', 's-hall', true).map((file) => file.kind), ['room', 'place', 'summary'])
})

test('a summary is of the world the sheet shows, which for scans in no place is not the place\'s own', () => {
  const home = world([scan('s-living')], [])
  assert.deepEqual(downloadFiles(home, 'home', 's-living', true, 'default').find((file) => file.kind === 'summary'),
    { kind: 'summary', path: '/worlds/default/summary.md?scan=s-living' })
  assert.match(readFileSync(new URL('../../../src/ui/fp/share.ts', import.meta.url), 'utf8'),
    /downloadFiles\(world, host\.projectId, host\.scanId, canEdit, worldOf\(host\)\)/)
})

test('the whole place is offered to someone who may ask for it to be made, and an empty place has no files', () => {
  assert.deepEqual(downloadFiles(world([scan('s-living')], []), 'home', null, false).map((file) => file.kind), ['summary'])
  assert.deepEqual(downloadFiles(world([], []), 'home', null, true), [])
})

test('a floor plan that was skipped or failed is not listed', () => {
  for (const extra of [{ outcome: 'skipped' }, { status: 'failed' }] as Array<Partial<WorldJob>>) {
    const kinds = downloadFiles(world([scan('s-living')], [job('floor-plan', 's-living', extra)]), 'home', 's-living', true).map((file) => file.kind)
    assert.equal(kinds.includes('floorPlan'), false)
  }
})

test('a world\'s key goes on the world\'s own downloads and on no other', async () => {
  const followed: Array<{ href: string, download: string }> = []
  const doc = { createElement: () => ({ href: '', download: '', click() { followed.push({ href: this.href, download: this.download }) } }) } as unknown as Document
  await downloadFile(doc, '/worlds/project-home/summary.md?scan=s1', { token: 'tok-editor' })
  await downloadFile(doc, '/scans/s1.glb', { token: 'tok-editor', name: 'Living room.glb' })
  assert.match(followed[0]!.href, /\/worlds\/project-home\/summary\.md\?scan=s1&token=tok-editor$/)
  assert.equal(followed[0]!.download, '')
  assert.doesNotMatch(followed[1]!.href, /tok-editor/)
  assert.equal(followed[1]!.download, 'Living room.glb')
})

// ── The setup ────────────────────────────────────────────────────────────────

test('every assistant\'s setup is sent and copied whole, and drawn without the key', () => {
  const key = 'tok-laptop'
  for (const client of AGENT_CLIENTS) {
    const setup = agentSetup(client, { url: `${BASE}/api/mcp`, key })
    const copied = setupToCopy(setup)
    assert.equal(copied.includes(key), client !== 'chatgpt', `${client}: bridge settings never include the key`)
    const sent = setupToSend(setup)
    assert.ok(sent.startsWith(`${setup.title}: `), `${client}: what is sent names the assistant`)
    assert.ok(sent.includes(setup.snippet), `${client}: what is sent holds the setup`)
    assert.equal(sent.includes(key), client !== 'chatgpt')
    assert.equal(maskKey(copied, key).includes(key), false, `${client}: what is drawn holds no key`)
  }
})

test('a setup drawn before there is a key shows dots for it', () => {
  for (const client of AGENT_CLIENTS) {
    const drawn = maskKey(setupToCopy(agentSetup(client, { url: `${BASE}/api/mcp`, key: AGENT_KEY_PLACEHOLDER })), AGENT_KEY_PLACEHOLDER)
    if (client === 'chatgpt') assert.doesNotMatch(drawn, /••••/)
    else assert.match(drawn, /••••/)
    assert.equal(drawn.includes(AGENT_KEY_PLACEHOLDER), false)
  }
})

// ── The phone's share sheet ──────────────────────────────────────────────────

const SENT = { title: 'Companion Scan, Claude Code', text: 'the setup' }
const throws = (name: string, message: string) => (): Promise<never> => Promise.reject(Object.assign(new Error(message), { name }))

test('the app\'s share sheet comes before the browser\'s, and a page with neither says so', async () => {
  const asked: string[] = []
  const env: ShareEnv = {
    plugin: { share: (options) => { asked.push(`app ${options.dialogTitle}`); return Promise.resolve({}) } },
    share: () => { asked.push('browser'); return Promise.resolve() },
  }
  assert.equal(await shareText(SENT, env), 'shared')
  assert.deepEqual(asked, ['app Companion Scan, Claude Code'])
  assert.equal(await shareText(SENT, { share: env.share }), 'shared')
  assert.deepEqual(asked, ['app Companion Scan, Claude Code', 'browser'])
  assert.equal(await shareText(SENT, {}), 'unavailable')
})

test('leaving the share sheet is no failure; a refusal lets the caller copy instead', async () => {
  assert.equal(await shareText(SENT, { plugin: { share: throws('Error', 'Share canceled') } }), 'closed')
  assert.equal(await shareText(SENT, { share: throws('AbortError', 'The user aborted a request.') }), 'closed')
  assert.equal(await shareText(SENT, { share: throws('NotAllowedError', 'Must be handling a user gesture.') }), 'unavailable')
})

test('a walk too short to build lists no 3D file of the room: the server skipped its solve and made none', () => {
  const walk = { ...scan('s-porch'), sessionId: 's-porch', source: 'quest-passthrough', status: 'needs-rescan' } as WorldScan
  const skipped = job('colmap-poses', 's-porch', { outcome: 'skipped', artifacts: [{ type: 'colmap-poses-skip', label: 'COLMAP run skipped' }] })
  assert.deepEqual(downloadFiles(world([walk], [skipped]), 'home', 's-porch', true).map((file) => file.kind), ['place', 'summary'])
  const solved = job('colmap-poses', 's-porch', { jobId: 'again', artifacts: [{ type: 'scan-glb', label: 'x', url: '/scans/s-porch.glb' }] })
  assert.deepEqual(downloadFiles(world([walk], [skipped, solved]), 'home', 's-porch', true).map((file) => file.kind), ['room', 'place', 'summary'])
})
