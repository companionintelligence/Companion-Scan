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
  downloadFiles, eachAtMost, helperLink, keysInForce, linkMember, linkToken, MEMORY_SENDS_AT_ONCE, placeWorld, queueFullWaitMs, roleLink, serverBase,
  type PlaceShare,
} from '../../../src/project/share-model.ts'
import { downloadFile } from '../../../src/shared/download-file.ts'
import { helperPlace, placeSearch } from '../../../src/shared/place-link.ts'
import { shareText, type ShareEnv } from '../../../src/shared/share-text.ts'
import { contextText } from '../../../src/ui/fp/camera-copy.ts'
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
  assert.equal(words.memoryLine('Home'), 'Sends Home\'s rooms and things to your Memory.')
})

test('A30: the page\'s words are the design\'s', () => {
  assert.equal(words.askTitle('Home'), 'Ask an AI about Home')
  assert.equal(words.askIntro('Home', 'beta-red'), 'An assistant on your computer can answer questions about Home, like what\'s in the living room. It reads Home through beta-red and can\'t change anything.')
  assert.deepEqual(words.KEY_LASTS.map((choice) => choice.label), ['7 days', '30 days', '90 days', '1 year'])
  assert.equal(words.KEY_LASTS.find((choice) => choice.days === words.KEY_DAYS_FIRST)?.label, '30 days')
  assert.equal(words.keyWorks('Home', 'beta-red'), 'It works. The key can read Home on beta-red.')
  assert.equal(words.noAnswer('beta-red'), 'beta-red didn\'t answer the test. Try again in a moment.')
  assert.equal(words.accessOff('beta-red'), 'AI access is off on beta-red. Whoever set up beta-red can turn it on.')
  assert.equal(words.keysFull('Home'), 'Home has 20 keys in use, the most it can hold. A place frees up when a key ends.')
  assert.equal(words.ownerOnly('Home'), 'Only Home\'s owner can turn keys off. Each key stops on its end date.')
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
]

test('the keys in force are the members that end and haven\'t, the soonest first', () => {
  assert.deepEqual(keysInForce(MEMBERS, NOW).map((key) => [key.memberId, key.name]), [['k-soon', 'Laptop'], ['k-late', 'Work PC'], ['k-plain', 'Key']])
})

test('a role\'s link in use is the member that never ends, never a key', () => {
  assert.equal(linkMember(MEMBERS, 'viewer'), 'm-view')
  assert.equal(linkMember(MEMBERS, 'editor'), 'm-edit')
  assert.equal(linkMember(MEMBERS, 'commenter'), null)
})

// ── Memory ───────────────────────────────────────────────────────────────────

/**
 * The jobs a world may hold waiting before the server refuses a new one: JOB_REQUEST_MAX_WAITING in
 * server/world/job_request.ts, written out here because this file is type-checked with the page's code, not the server's.
 */
const JOB_REQUEST_MAX_WAITING = 200

/**
 * A world's queue as the server keeps it: a new job is refused once JOB_REQUEST_MAX_WAITING wait. One job runs at a time.
 * `runJob` stands for share.ts's: it queues a scan's job and answers whether it ran.
 */
function oneAtATime() {
  let tail: Promise<void> = Promise.resolve()
  let waiting = 0
  const seen = { most: 0, refused: 0, ran: [] as string[] }
  const runJob = (scanId: string): Promise<boolean> => {
    if (waiting >= JOB_REQUEST_MAX_WAITING) {
      seen.refused += 1
      return Promise.resolve(false)
    }
    waiting += 1
    seen.most = Math.max(seen.most, waiting)
    tail = tail.then(async () => {
      waiting -= 1
      await new Promise((resolve) => setImmediate(resolve))
      seen.ran.push(scanId)
    })
    return tail.then(() => true)
  }
  return { runJob, seen }
}

test('Memory sends a place of more scans than a world\'s queue takes a few at a time so every one is taken', async () => {
  const scans = Array.from({ length: JOB_REQUEST_MAX_WAITING + 100 }, (_, i) => `scan-${i}`)
  const server = oneAtATime()
  const sent = await eachAtMost(scans, MEMORY_SENDS_AT_ONCE, server.runJob)
  assert.equal(sent.length, scans.length)
  assert.ok(sent.every(Boolean), 'every scan was sent')
  assert.equal(server.seen.refused, 0)
  assert.ok(server.seen.most <= MEMORY_SENDS_AT_ONCE, `at most ${MEMORY_SENDS_AT_ONCE} waited at once, not ${server.seen.most}`)
  assert.deepEqual(server.seen.ran, scans, 'in the place\'s order')
  // Queued all at once, as they were, the scans past the bound are refused.
  const allAtOnce = oneAtATime()
  const before = await eachAtMost(scans, scans.length, allAtOnce.runJob)
  assert.equal(allAtOnce.seen.refused, 100)
  assert.equal(before.filter(Boolean).length, JOB_REQUEST_MAX_WAITING)
})

test('a few at a time keeps the answers in order and runs each item once', async () => {
  const started: number[] = []
  const answers = await eachAtMost([30, 10, 20, 0, 5], 2, async (ms) => {
    started.push(ms)
    await new Promise((resolve) => setTimeout(resolve, ms))
    return ms * 2
  })
  assert.deepEqual(answers, [60, 20, 40, 0, 10])
  assert.deepEqual([...started].sort((a, b) => a - b), [0, 5, 10, 20, 30])
  assert.deepEqual(await eachAtMost([], 8, async () => 1), [])
  assert.deepEqual(await eachAtMost([1, 2], 0, async (n) => n), [1, 2], 'a limit under one still runs them, one at a time')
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
    assert.ok(copied.includes(key), `${client}: what is copied holds the key`)
    const sent = setupToSend(setup)
    assert.ok(sent.startsWith(`${setup.title}: `), `${client}: what is sent names the assistant`)
    assert.ok(sent.includes(key) && sent.includes(setup.snippet), `${client}: what is sent holds the setup`)
    assert.equal(maskKey(copied, key).includes(key), false, `${client}: what is drawn holds no key`)
  }
})

test('a setup drawn before there is a key shows dots for it', () => {
  for (const client of AGENT_CLIENTS) {
    const drawn = maskKey(setupToCopy(agentSetup(client, { url: `${BASE}/api/mcp`, key: AGENT_KEY_PLACEHOLDER })), AGENT_KEY_PLACEHOLDER)
    assert.match(drawn, /••••/)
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
