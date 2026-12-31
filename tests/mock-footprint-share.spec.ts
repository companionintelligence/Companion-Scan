/**
 * Share Home (A29) and Ask an AI about Home (A30), wave 29's 0015, at 411 x 960: the links by role with their codes, the
 * links the owner can turn off, another phone that scans into the place, Companion Memory, the files, and an assistant's
 * key made, set up, sent and tested.
 *
 * The Scan server is routed in the page, as tests/mock-footprint-room.spec.ts routes it. What the routes answer is what
 * server/main.ts answers; tests/unit/server covers that side.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { isIPv4 } from 'node:net'
import { LAST_SAVED_SCAN_KEY, MEMORY_ASKED_KEY, ONBOARDING_KEY } from '../src/shared/storage-keys'
import { MEMORY_GOES, MEMORY_KEEP_TERMS } from '../src/shared/memory-keep'
import { MEMORY_KEEP_COPY, memoryAskTitle, memoryAskWhere, memoryKeepLine, memoryNotChanged, memoryOn, type MemoryKeepState } from '../src/ui/fp/memory-keep'
import {
  accessOff, askIntro, ASK_COPY, askTitle, chatGptReach, endsWhen, helperTitle, keyMade, keysFull, keysNeedSignIn, keyWorks, letAnotherPhone, linkReach, memoryLine,
  memoryNotConnected, memorySentWithoutModels, noAnswer, openInstallLine, ownerOnly, roleLine, scanInto, scanIntoBody, SHARE_COPY, shareTitle, turnedOff, turnOffLinkTitle,
} from '../src/ui/fp/share-copy'
import { WALK_PERMISSIONS } from './support/walk-permissions.ts'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  permissions: [...WALK_PERMISSIONS, 'clipboard-read', 'clipboard-write'],
})

function hostLabel(page: Page): string {
  const host = new URL(page.url()).hostname
  return isIPv4(host) ? host : host.split('.')[0]!
}

const DAY = 86_400_000
const BASE = 'https://beta-red.example.ts.net:18443'
const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const scan = (scanId: string, areaId: string, daysAgo: number) => ({
  scanId, filename: `${scanId}.glb`, areaId, capturedAt: new Date(Date.now() - daysAgo * DAY).toISOString(), calibrationStatus: 'verified',
  localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, detectionCount: 4,
})
const OFF: MemoryKeepState = { on: false, again: null, sent: 0, incomplete: 0, others: 0, scans: 3 }
const YES = { on: true, terms: MEMORY_KEEP_TERMS }
const member = (role: string, extra: Record<string, unknown> = {}) => ({ memberId: `m-${role}`, role, createdAt: '', ...extra })

interface ServerState {
  role: 'owner' | 'editor' | 'viewer'
  links: Record<string, string>
  world: { scans: unknown[], things: unknown[], jobs: Record<string, unknown>[], editPatches: unknown[], comments: unknown[], members: Record<string, unknown>[] }
  memory: Record<string, unknown>
  /** Whether scans go to Memory by themselves. Absent, the server is too old to say (404). */
  keep?: MemoryKeepState
  /** What the switch and the question asked for, with the key each came with. */
  keepAsked: { on: boolean, terms?: number, token: string | null }[]
  keepFails?: boolean
  agentUrlKeys?: boolean
  agentPrivate?: boolean
  /** The share answer's `openInstall`: the server takes a request with no token. */
  openInstall?: boolean
  agents: 'on' | 'off'
  mcp: 'works' | 'refused' | 'gone'
  keysFull: boolean
  queued: { type: string, scanId?: string, token: string | null }[]
  /** The `?token=` each job request came with, or null, taken or not. */
  jobTokens: (string | null)[]
  /** Reads of the share links. */
  shareReads: number
  /** How many job requests are refused as a full queue before one is taken. */
  full: number
  /** What a scan's push said about its 3D model, by scan id, as server/main.ts writes it into the push job's artifact. */
  pushed?: Record<string, Record<string, unknown>>
  /** Reads of the job list, and how many jobs had been queued at the first one. */
  polls: number
  queuedAtFirstPoll: number | null
  made: { label: string, days: number, scope?: 'facts' | 'spatial' }[]
  /** The `?token=` each key request came with, or null. */
  keyTokens: (string | null)[]
  revoked: string[]
}

async function scanServer(page: Page): Promise<ServerState> {
  const state: ServerState = {
    role: 'editor',
    links: Object.fromEntries(['viewer', 'commenter', 'editor'].map((role) => [role, `${BASE}/editor?world=project-home&token=tok-${role}`])),
    world: {
      scans: [scan('s-living', 'living', 1), scan('s-living-old', 'living', 5), scan('s-kitchen', 'kitchen', 5)],
      things: [], editPatches: [], comments: [],
      jobs: [{ jobId: 'fp', worldId: 'w', type: 'floor-plan', scanId: 's-living', status: 'completed', capabilities: [], createdAt: '', updatedAt: '' }],
      members: [member('owner'), member('editor'), member('commenter'), member('viewer')],
    },
    memory: { enabled: true, baseUrl: 'https://memory.example.ts.net' },
    agents: 'on',
    mcp: 'works',
    keysFull: false,
    keepAsked: [], queued: [], jobTokens: [], shareReads: 0, made: [], keyTokens: [], revoked: [], full: 0, polls: 0, queuedAtFirstPoll: null,
  }
  const home = {
    projectId: 'home', name: 'Home', floors: [], createdAt: 1, updatedAt: 1, revision: 1,
    areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }, { areaId: 'kitchen', name: 'Kitchen', kind: 'room' }],
  }
  const access = (): Record<string, unknown> => (state.role === 'viewer' ? { access: { owned: false, role: 'viewer' } } : {})
  await page.route('**/projects', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: [{ ...home, ...access() }] }) : route.fallback()))
  await page.route(/\/projects\/home$/, (route: Route) => route.fulfill({ json: { ...home, ...access() } }))
  await page.route(/\/projects\/[^/]+\/world$/, (route: Route) => route.fulfill({ json: state.world }))
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/project-home/inventory', (route: Route) => route.fulfill({ json: [] }))
  await page.route(/\/worlds\/project-home$/, (route: Route) => route.fulfill({ json: state.world }))
  await page.route('**/worlds/project-home/share', (route: Route) => {
    state.shareReads += 1
    return state.role === 'viewer'
      ? route.fulfill({ status: 403, json: { error: 'no' } })
      : route.fulfill({ json: { worldId: 'w', shareSlug: 'project-home', role: state.role, links: state.links, agentUrlKeys: state.agentUrlKeys, agentPrivate: state.agentPrivate, openInstall: state.openInstall } })
  })
  await page.route('**/memory/status', (route: Route) => route.fulfill({ json: state.memory }))
  await page.route(/\/worlds\/project-home\/memory-keep(\?.*)?$/, (route: Route) => {
    if (!state.keep) return route.fulfill({ status: 404, json: { error: 'Not found' } })
    if (route.request().method() === 'GET') return route.fulfill({ json: state.keep })
    const asked = route.request().postDataJSON() as { on: boolean, terms?: number }
    const { on } = asked
    state.keepAsked.push({ ...asked, token: new URL(route.request().url()).searchParams.get('token') })
    if (state.keepFails) return route.fulfill({ status: 503, json: { error: 'no' } })
    state.keep = { ...state.keep, on, again: null }
    return route.fulfill({ json: { on, queued: on ? 3 : 0 } })
  })
  await page.route(/\/worlds\/project-home\/jobs(\?.*)?$/, (route: Route) => {
    if (route.request().method() === 'GET') {
      // Asked after once: the job has finished.
      state.polls += 1
      state.queuedAtFirstPoll ??= state.queued.length
      state.world.jobs = state.world.jobs.map((job) => {
        const metadata = job['type'] === 'memory-push' ? state.pushed?.[job['scanId'] as string] : undefined
        return { ...job, status: 'completed', ...(metadata ? { artifacts: [{ type: 'memory-event', label: 'in Companion Memory', metadata }] } : {}) }
      })
      return route.fulfill({ json: state.world.jobs })
    }
    const token = new URL(route.request().url()).searchParams.get('token')
    state.jobTokens.push(token)
    // A link turned off is no member of the world any more.
    if (token && !Object.values(state.links).some((link) => new URL(link).searchParams.get('token') === token)) {
      return route.fulfill({ status: 403, json: { error: 'Invalid or expired world token' } })
    }
    if (state.full > 0) {
      state.full -= 1
      return route.fulfill({ status: 503, headers: { 'Retry-After': '1' }, json: { error: '200 jobs are already waiting in this world. Try again when some have finished.', code: 'queue-full' } })
    }
    const body = route.request().postDataJSON() as { type: string, scanId?: string }
    state.queued.push({ ...body, token })
    const job = { jobId: `j${state.queued.length}`, worldId: 'w', type: body.type, scanId: body.scanId ?? null, status: 'queued', capabilities: [], createdAt: '', updatedAt: '' }
    state.world.jobs = [...state.world.jobs, job]
    return route.fulfill({ status: 202, json: job })
  })
  await page.route(/\/worlds\/project-home\/members(\?.*)?$/, (route: Route) => {
    if (state.keysFull) return route.fulfill({ status: 409, json: { error: 'full' } })
    const body = route.request().postDataJSON() as { label: string, days: number, scope?: 'facts' | 'spatial' }
    const token = new URL(route.request().url()).searchParams.get('token')
    state.keyTokens.push(token)
    // These routes have no session, so a request with no token holds no role, as on a server with sign-in off.
    if (body.scope && !token) return route.fulfill({ status: 401, json: { error: 'Open this Place with an editor or owner credential.' } })
    // A link turned off is no member of the world any more.
    if (token && !Object.values(state.links).some((link) => new URL(link).searchParams.get('token') === token)) {
      return route.fulfill({ status: 403, json: { error: 'Invalid or expired world token' } })
    }
    state.made.push(body)
    const key = member('viewer', { memberId: `k${state.made.length}`, label: body.label, agentScope: body.scope, expiresAt: new Date(Date.now() + body.days * DAY).toISOString() })
    state.world.members.push(key)
    return route.fulfill({ status: 201, json: { member: key, token: `viewer-${body.scope ?? 'secret'}-${state.made.length}` } })
  })
  await page.route(/\/worlds\/project-home\/members\/[^/]+\/revoke$/, (route: Route) => {
    const memberId = new URL(route.request().url()).pathname.split('/')[4]!
    state.revoked.push(memberId)
    const gone = state.world.members.find((item) => item['memberId'] === memberId)
    state.world.members = state.world.members.filter((item) => item !== gone)
    // A share link's member is replaced at once by a new one of its role.
    if (gone && !gone['expiresAt']) {
      const role = String(gone['role'])
      state.world.members.push(member(role, { memberId: `m-${role}-2` }))
      state.links[role] = `${BASE}/editor?world=project-home&token=tok-${role}-2`
    }
    return route.fulfill({ json: { status: 'revoked' } })
  })
  await page.route('**/api/mcp', (route: Route) => {
    const request = route.request()
    if (state.agents === 'off') return route.fulfill({ status: 404, json: { error: 'Not found' } })
    if (request.method() === 'GET') return route.fulfill({ status: 401, json: { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'A key is required' } } })
    if (state.mcp === 'gone') return route.abort()
    const { id, method } = request.postDataJSON() as { id: number, method: string }
    if (state.mcp === 'refused' || !/^Bearer viewer-(secret|facts|spatial)-/.test(request.headers()['authorization'] ?? '')) {
      return route.fulfill({ status: 401, json: { jsonrpc: '2.0', id, error: { code: -32001, message: 'This key opens nothing' } } })
    }
    const result = method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {} } : { structuredContent: { name: 'Home', place: 'project-home' }, content: [] }
    return route.fulfill({ json: { jsonrpc: '2.0', id, result } })
  })
  await page.route('**/capabilities?versions=0', (route: Route) => route.fulfill({ json: { pipelines: [{ id: 'lingbot-map-reconstruct', status: 'ready' }] } }))
  return state
}

async function shot(page: Page, name: string): Promise<void> {
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/${name}.png` })
}

async function openHome(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const followed: string[] = []
    Object.assign(window, { followed })
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (!this.hasAttribute('download')) return click.call(this)
      const url = new URL(this.href)
      followed.push(`${url.pathname}${url.search}`)
    }
  })
  await page.goto('/?mock=xr8&project=home')
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
}

async function openShare(page: Page): Promise<void> {
  await openHome(page)
  await page.locator('#home-share').click()
  await expect(page.locator('#share-sheet')).toBeVisible()
  await expect(page.locator('#share-memory')).toBeVisible({ timeout: 15_000 })
}

async function openAsk(page: Page): Promise<void> {
  await openShare(page)
  await page.locator('#share-ask').click()
  await expect(page.locator('#ask-page')).toBeVisible()
  // Nothing under a sheet takes a tap until it has left. The page's heading has the focus then.
  await expect(page.locator('#share-sheet')).toHaveCount(0)
  await expect(page.locator('#ask-page h1')).toBeFocused()
}

/** The downloads asked for: a browser fetches a download outside the page's routes, so the links are read as they are followed. */
const fetched = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { followed?: string[] }).followed ?? [])

const clipboard = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText())
const toastText = (page: Page) => page.locator('.fp-toast-msg').last()

test.describe('Share Home', () => {
  test.setTimeout(90_000)

  test('A29: each role has its line, its link and its code', async ({ page }) => {
    await scanServer(page)
    await openShare(page)
    const sheet = page.locator('#share-sheet')
    await expect(sheet.locator('.fp-sheet-title')).toHaveText(shareTitle('Home'))
    await expect(sheet.locator('.fp-share-role')).toHaveText(roleLine('viewer', 'Home'))
    await expect(sheet.locator('.fp-share-reach')).toHaveText(linkReach('Home'))
    await expect(sheet.locator('.fp-caution:not(.fp-share-open)')).toHaveText(SHARE_COPY.cantSwitchOff)
    await expect(sheet.locator('.fp-share-open')).toBeHidden()
    await expect(sheet.locator('.fp-share-in-use')).toBeEmpty()
    await expect(sheet.locator('.fp-share-rows .fp-row-title')).toHaveText([letAnotherPhone('Home'), askTitle('Home'), SHARE_COPY.memory, SHARE_COPY.download])
    await expect(page.locator('#share-memory .fp-row-meta')).toHaveText(memoryLine('Home'))
    // Everything on the sheet is on screen at once, as it is drawn.
    const body = await sheet.locator('.fp-sheet-body').evaluate((el) => [el.scrollHeight, el.clientHeight])
    expect(body[0]).toBeLessThanOrEqual(body[1]! + 1)
    await page.waitForTimeout(400)
    await shot(page, 'share')

    await sheet.getByRole('radio', { name: SHARE_COPY.roles.commenter }).click()
    await expect(sheet.locator('.fp-share-role')).toHaveText(roleLine('commenter', 'Home'))
    await sheet.getByRole('button', { name: SHARE_COPY.copyLink }).click()
    await expect(toastText(page)).toHaveText(SHARE_COPY.linkCopied)
    expect(await clipboard(page)).toBe(`${BASE}/editor?world=project-home&token=tok-commenter`)

    await sheet.getByRole('button', { name: SHARE_COPY.showCode }).click()
    const code = page.locator('#share-code-sheet')
    await expect(code.locator('.fp-sheet-title')).toHaveText(SHARE_COPY.roles.commenter)
    await expect(code.locator('.fp-code-symbol svg')).toBeVisible()
    await expect(sheet).toHaveCount(0)
    // The link is in the code and nowhere else on the page.
    expect(await page.content()).not.toContain('tok-commenter')
    await page.waitForTimeout(400)
    await shot(page, 'code')
  })

  test('A29: opened from a room, the link opens on that room and Download has its files', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await page.locator('#home-rooms .fp-row', { hasText: 'Living room' }).first().click()
    await page.locator('#room-page-share').click()
    await expect(page.locator('#share-memory')).toBeVisible({ timeout: 15_000 })
    await page.locator('#share-sheet').getByRole('button', { name: SHARE_COPY.copyLink }).click()
    await expect(toastText(page)).toHaveText(SHARE_COPY.linkCopied)
    expect(await clipboard(page)).toBe(`${BASE}/editor?world=project-home&token=tok-viewer&scan=s-living`)

    await page.locator('#share-download').click()
    const sheet = page.locator('#share-download-sheet')
    await expect(sheet.locator('.fp-row-title')).toHaveText([
      `${SHARE_COPY.roomFile} ${SHARE_COPY.glb}`, `${SHARE_COPY.placeFile} ${SHARE_COPY.glb}`, SHARE_COPY.summary, SHARE_COPY.floorPlan,
    ])
    await page.waitForTimeout(400)
    await shot(page, 'download')
    for (const kind of ['summary', 'floorPlan', 'room']) await page.locator(`#share-file-${kind}`).click()
    await expect.poll(() => fetched(page)).toEqual(['/worlds/project-home/summary.md?scan=s-living&token=tok-editor', '/scans/s-living.floor-plan.svg', '/scans/s-living.glb'])
  })

  test('A29b2: the whole place is made when it is asked for', async ({ page }) => {
    const state = await scanServer(page)
    await openShare(page)
    await page.locator('#share-download').click()
    const row = page.locator('#share-file-place')
    await expect(page.locator('#share-download-sheet .fp-row-title')).toHaveText([`${SHARE_COPY.placeFile} ${SHARE_COPY.glb}`, SHARE_COPY.summary])
    await row.click()
    await expect(row.locator('.fp-row-busy')).toHaveText(SHARE_COPY.building)
    await expect(row.locator('.fp-row-busy')).toHaveCount(0)
    await expect.poll(() => fetched(page)).toEqual(['/worlds/project-home/export.glb?token=tok-editor'])
    expect(state.queued).toEqual([{ type: 'export-world', token: 'tok-editor' }])
  })

  test('A29b2: the whole place is still made after the editor link was turned off while the sheet was open', async ({ page }) => {
    const state = await scanServer(page)
    await openShare(page)
    // The owner turned the editor link off somewhere else: the sheet still holds the old one.
    state.links['editor'] = `${BASE}/editor?world=project-home&token=tok-editor-2`
    await page.locator('#share-download').click()
    await page.locator('#share-file-place').click()
    await expect.poll(() => fetched(page)).toEqual(['/worlds/project-home/export.glb?token=tok-editor-2'])
    expect(state.jobTokens).toEqual(['tok-editor', 'tok-editor-2'])
    expect(state.queued).toEqual([{ type: 'export-world', token: 'tok-editor-2' }])
  })

  test('A29b2: the whole place is still made when the editor link is turned off while the job waits for room', async ({ page }) => {
    const state = await scanServer(page)
    state.full = 1
    let posts = 0
    await page.route(/\/worlds\/project-home\/jobs(\?.*)?$/, async (route: Route) => {
      // The owner turned the editor link off somewhere else while the queue was full.
      if (route.request().method() === 'POST' && ++posts === 2) state.links['editor'] = `${BASE}/editor?world=project-home&token=tok-editor-2`
      await route.fallback()
    })
    await openShare(page)
    await page.locator('#share-download').click()
    await page.locator('#share-file-place').click()
    await expect.poll(() => fetched(page), { timeout: 10_000 }).toEqual(['/worlds/project-home/export.glb?token=tok-editor-2'])
    expect(state.jobTokens).toEqual(['tok-editor', 'tok-editor', 'tok-editor-2'])
    expect(state.queued).toEqual([{ type: 'export-world', token: 'tok-editor-2' }])
  })

  test('A29: the owner sees the links in use and turns one off', async ({ page }) => {
    const state = await scanServer(page)
    state.role = 'owner'
    await openShare(page)
    const sheet = page.locator('#share-sheet')
    await expect(sheet.locator('.fp-caution:not(.fp-share-open)')).toHaveText(SHARE_COPY.trust)
    const rows = sheet.locator('.fp-share-in-use .fp-row')
    await expect(rows.locator('.fp-row-title')).toHaveText([SHARE_COPY.roles.viewer, SHARE_COPY.roles.commenter, SHARE_COPY.roles.editor])
    await page.waitForTimeout(400)
    await shot(page, 'owner')
    await rows.first().getByRole('button').click()
    const confirm = page.locator('.fp-confirm')
    await expect(confirm.locator('.fp-sheet-title')).toHaveText(turnOffLinkTitle('viewer'))
    await confirm.getByRole('button', { name: SHARE_COPY.turnOff }).click()
    await expect(toastText(page)).toHaveText(turnedOff(SHARE_COPY.roles.viewer))
    expect(state.revoked).toEqual(['m-viewer'])
    await expect(sheet).toBeVisible()
    await sheet.getByRole('button', { name: SHARE_COPY.copyLink }).click()
    await expect.poll(() => clipboard(page)).toBe(`${BASE}/editor?world=project-home&token=tok-viewer-2`)
  })

  test('A29b1: the other phone\'s code holds no key', async ({ page }) => {
    await scanServer(page)
    await openShare(page)
    await page.locator('#share-helper').click()
    const sheet = page.locator('#share-helper-sheet')
    await expect(sheet.locator('.fp-sheet-title')).toHaveText(helperTitle('Home'))
    await expect(sheet.locator('.fp-sheet-text')).toHaveText([SHARE_COPY.helperHow, SHARE_COPY.helperScope])
    await page.waitForTimeout(400)
    await shot(page, 'helper')
    await sheet.getByRole('button', { name: SHARE_COPY.copyInstead }).click()
    await expect(toastText(page)).toHaveText(SHARE_COPY.linkCopied)
    expect(await clipboard(page)).toBe(`${BASE}/scanner.html?world=project-home&project=home&helper=1`)
  })

  /** Send to Companion Memory, and yes to its question. */
  async function sendByHand(page: Page): Promise<void> {
    await page.locator('#share-memory').click()
    await page.locator('#memory-ask-sheet').getByRole('button', { name: MEMORY_KEEP_COPY.send, exact: true }).click()
  }

  test('A29: Memory gets each scan with the editor link\'s key, and says when it has them', async ({ page }) => {
    const state = await scanServer(page)
    await openShare(page)
    // What goes, and to whose Memory, is said before anything does.
    await page.locator('#share-memory').click()
    const question = page.locator('#memory-ask-sheet')
    await expect(question.getByText(memoryAskWhere('Home', hostLabel(page), { at: 'memory.example.ts.net', once: true }))).toBeVisible()
    await expect(question.getByRole('listitem')).toHaveText([...MEMORY_GOES])
    await page.waitForTimeout(400)
    await shot(page, 'memory-send-question')
    await question.getByRole('button', { name: MEMORY_KEEP_COPY.notNow }).click()
    await expect(question).toHaveCount(0)
    expect(state.queued).toEqual([])
    await sendByHand(page)
    await expect(page.locator('#share-memory .fp-row-busy')).toHaveText(SHARE_COPY.memorySending)
    await expect(toastText(page)).toHaveText(SHARE_COPY.memorySent, { timeout: 10_000 })
    // The server knows Memory's API address only, so the toast has no button that would open it.
    await expect(page.locator('.fp-toast').getByRole('button')).toHaveCount(0)
    await shot(page, 'memory')
    expect(state.queued).toEqual(['s-living', 's-living-old', 's-kitchen'].map((scanId) => ({ type: 'memory-push', scanId, token: 'tok-editor' })))
  })

  test('A29: Memory says when a scan went without its 3D model and why', async ({ page }) => {
    const state = await scanServer(page)
    state.pushed = { 's-kitchen': { glbFileId: null, glbSkippedReason: 'glb is 2306867200 bytes, over the 536870912 limit' } }
    await openShare(page)
    await sendByHand(page)
    await expect(toastText(page)).toHaveText(memorySentWithoutModels(1, 3, 'too-big', hostLabel(page)), { timeout: 10_000 })
    await expect(page.locator('.fp-toast.is-warn')).toBeVisible()
    await shot(page, 'memory-without-model')
  })

  test('A29: Memory still gets each scan after the editor link was turned off while the sheet was open', async ({ page }) => {
    const state = await scanServer(page)
    await openShare(page)
    // The owner turned the editor link off somewhere else: the sheet still holds the old one.
    state.links['editor'] = `${BASE}/editor?world=project-home&token=tok-editor-2`
    const reads = state.shareReads
    await sendByHand(page)
    await expect(toastText(page)).toHaveText(SHARE_COPY.memorySent, { timeout: 10_000 })
    expect(state.queued.map((item) => item.token)).toEqual(['tok-editor-2', 'tok-editor-2', 'tok-editor-2'])
    expect(state.queued.map((item) => item.scanId).sort()).toEqual(['s-kitchen', 's-living', 's-living-old'])
    expect(state.jobTokens.filter((token) => token === 'tok-editor')).toHaveLength(3)
    // All three refusals are answered by one read of the place.
    expect(state.shareReads - reads).toBe(1)
  })

  test('A29: Memory queues every scan at once and follows them all with one read at a time', async ({ page }) => {
    const state = await scanServer(page)
    const scanIds = Array.from({ length: 20 }, (_, i) => `s-room-${i}`)
    state.world.scans = scanIds.map((scanId) => scan(scanId, 'living', 1))
    // The world's queue is full for the first request. The server says to ask again in a second.
    state.full = 1
    await openShare(page)
    await sendByHand(page)
    await expect(toastText(page)).toHaveText(SHARE_COPY.memorySent, { timeout: 30_000 })
    expect(state.full).toBe(0)
    expect(state.queued.map((item) => item.scanId).sort()).toEqual([...scanIds].sort())
    // Every push is queued before the first read, so the server holds them all whatever the page does next. The one the
    // full queue turned away waits its second, so it may come after.
    expect(state.queuedAtFirstPoll).toBeGreaterThanOrEqual(scanIds.length - 1)
    // One read of the job list at a time follows all twenty.
    expect(state.polls).toBeLessThanOrEqual(3)
  })

  test('Memory: the switch asks what goes first, and off stops at once', async ({ page }) => {
    const state = await scanServer(page)
    state.keep = OFF
    await openShare(page)
    const row = page.locator('#share-memory-keep')
    const toggle = row.getByRole('switch', { name: MEMORY_KEEP_COPY.row })
    await expect(row.locator('.fp-row-meta')).toHaveText(memoryKeepLine('Home', state.keep))
    await page.waitForTimeout(400)
    await shot(page, 'memory-switch-off')
    await toggle.click()
    const question = page.locator('#memory-ask-sheet')
    await expect(question.getByRole('listitem')).toHaveText([...MEMORY_GOES])
    await question.getByRole('button', { name: MEMORY_KEEP_COPY.notNow }).click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(state.keepAsked).toEqual([])

    await toggle.click()
    await question.getByRole('button', { name: MEMORY_KEEP_COPY.turnOn }).click()
    await expect(toastText(page)).toHaveText(memoryOn('Home'))
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('#share-memory')).toBeVisible()
    state.keep = { ...OFF, on: true, sent: 3 }
    await page.keyboard.press('Escape')
    await expect(page.locator('#share-sheet')).toHaveCount(0)
    await page.locator('#home-share').click()
    await expect(row.locator('.fp-row-meta')).toHaveText(memoryKeepLine('Home', state.keep))
    // A change made after a scan went is sent by hand, or with the place's next job.
    await expect(page.locator('button#share-memory')).toBeVisible()
    await page.waitForTimeout(400)
    await shot(page, 'memory-switch-on')
    await toggle.click()
    await expect(toastText(page)).toHaveText(MEMORY_KEEP_COPY.off)
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(state.keepAsked).toEqual([{ ...YES, token: 'tok-editor' }, { on: false, token: 'tok-editor' }])
  })

  test('Memory: a yes can be taken back while no Memory is connected', async ({ page }) => {
    const state = await scanServer(page)
    state.memory = { enabled: false, hub: true, reason: 'x' }
    state.keep = { ...OFF, on: true, sent: 3 }
    await openShare(page)
    const row = page.locator('#share-memory-keep')
    await expect(row.locator('.fp-row-meta')).toHaveText(memoryKeepLine('Home', state.keep, false))
    await row.getByRole('switch', { name: MEMORY_KEEP_COPY.row }).click()
    await expect(toastText(page)).toHaveText(MEMORY_KEEP_COPY.off)
    await expect(row).toHaveCount(0)
    expect(state.keepAsked).toEqual([{ on: false, token: 'tok-editor' }])
  })

  /** On a small phone `height` px high, all that goes and how to stop it is in view with the buttons. */
  async function questionFits(page: Page, height: number): Promise<void> {
    await page.setViewportSize({ width: 360, height })
    await page.waitForTimeout(400)
    const [text, seen] = await page.locator('#memory-ask-sheet .fp-sheet-body').evaluate((el) => [el.scrollHeight, el.clientHeight])
    expect(text).toBeLessThanOrEqual(seen!)
  }

  /** Home as it opens after a Finish whose scan the server has. */
  async function openAfterSave(page: Page): Promise<void> {
    await page.goto('/?mock=xr8&project=home')
    await page.evaluate((key) => {
      sessionStorage.setItem(key, JSON.stringify({ where: 'uploaded', projectId: 'home', areaId: 'living', name: 'Living room', held: 0 }))
    }, LAST_SAVED_SCAN_KEY)
    await page.goto('/?mock=xr8&project=home')
    await expect(page.locator('.fp-toast', { hasText: 'Living room saved' })).toBeVisible({ timeout: 30_000 })
  }

  test('Memory: the first save asks once, and yes turns it on', async ({ page }) => {
    const state = await scanServer(page)
    state.keep = OFF
    await openAfterSave(page)
    const question = page.locator('#memory-ask-sheet')
    await expect(question.getByRole('heading', { name: memoryAskTitle('Home') })).toBeVisible({ timeout: 10_000 })
    await questionFits(page, 640)
    await shot(page, 'memory-question')
    await question.getByRole('button', { name: MEMORY_KEEP_COPY.turnOn }).click()
    await expect(toastText(page)).toHaveText(memoryOn('Home'))
    expect(state.keepAsked).toEqual([{ ...YES, token: 'tok-editor' }])
    expect(await page.evaluate((key) => localStorage.getItem(key), MEMORY_ASKED_KEY)).toBe('["home"]')
  })

  test('Memory: each yes that no longer holds is asked for once more; Not now is not', async ({ page }) => {
    const state = await scanServer(page)
    await page.goto('/?mock=xr8&project=home')
    await page.evaluate((key) => localStorage.setItem(key, '["home"]'), MEMORY_ASKED_KEY)
    const question = page.locator('#memory-ask-sheet')
    const asks = async (yes: boolean): Promise<void> => {
      await openAfterSave(page)
      if (yes) await expect(question).toBeVisible({ timeout: 10_000 })
      else await page.waitForTimeout(4000)
      await expect(question).toHaveCount(yes ? 1 : 0)
    }
    state.keep = OFF
    await asks(false)
    state.keep = { ...OFF, again: '2026-12-30T10:00:00.000Z' }
    await asks(true)
    await expect(question.getByText(MEMORY_KEEP_COPY.again)).toBeVisible()
    await questionFits(page, 740)
    await shot(page, 'memory-question-again')
    await question.getByRole('button', { name: MEMORY_KEEP_COPY.notNow }).click()
    await asks(false)
    // Turned on again since, and then the server got another Memory.
    state.keep = { ...OFF, again: '2026-12-31T10:00:00.000Z' }
    await asks(true)
    expect(state.keepAsked).toEqual([])
  })

  test('Memory: Not now sends nothing and is not asked again, and a failure says so', async ({ page }) => {
    const state = await scanServer(page)
    state.keep = OFF
    state.keepFails = true
    await openAfterSave(page)
    const question = page.locator('#memory-ask-sheet')
    await question.getByRole('button', { name: MEMORY_KEEP_COPY.notNow }).click({ timeout: 10_000 })
    await expect(question).toHaveCount(0)
    expect(state.keepAsked).toEqual([])
    await openAfterSave(page)
    await page.waitForTimeout(4000)
    await expect(question).toHaveCount(0)
    await page.evaluate((key) => localStorage.removeItem(key), MEMORY_ASKED_KEY)
    await openAfterSave(page)
    await question.getByRole('button', { name: MEMORY_KEEP_COPY.turnOn }).click({ timeout: 10_000 })
    await expect(toastText(page)).toHaveText(memoryNotChanged(hostLabel(page)))
  })

  test('Memory: nothing is asked where no Memory is connected, or it is on already', async ({ page }) => {
    const state = await scanServer(page)
    state.keep = { ...OFF, on: true, sent: 3 }
    await openAfterSave(page)
    await page.waitForTimeout(4000)
    await expect(page.locator('#memory-ask-sheet')).toHaveCount(0)
    state.keep = OFF
    state.memory = { enabled: false, hub: true, reason: 'x' }
    await openAfterSave(page)
    await page.waitForTimeout(4000)
    await expect(page.locator('#memory-ask-sheet')).toHaveCount(0)
  })

  test('A29: Memory not connected says where it gets connected, with no button', async ({ page }) => {
    const state = await scanServer(page)
    state.memory = { enabled: false, hub: false, reason: 'x' }
    await openShare(page)
    await expect(page.locator('#share-memory .fp-row-meta')).toHaveText(memoryNotConnected(hostLabel(page), false))
    await expect(page.locator('#share-memory').getByRole('button')).toHaveCount(0)
    await page.waitForTimeout(400)
    await shot(page, 'memory-off')
  })

  test('A29: on a Hub, Memory not connected points to the Hub', async ({ page }) => {
    const state = await scanServer(page)
    state.memory = { enabled: false, hub: true, reason: 'x' }
    await openShare(page)
    await expect(page.locator('#share-memory .fp-row-meta')).toHaveText(memoryNotConnected(hostLabel(page), true))
    await expect(page.locator('#share-memory').getByRole('button')).toHaveCount(0)
  })

  test('A31: a server that takes a request with no token says a link is not what keeps the place safe', async ({ page }) => {
    const state = await scanServer(page)
    state.openInstall = true
    await openShare(page)
    await expect(page.locator('.fp-share-open')).toBeVisible()
    await expect(page.locator('.fp-share-open')).toHaveText(openInstallLine(hostLabel(page), 'Home'))
    await page.waitForTimeout(400)
    await shot(page, 'open-install')
  })

  test('A29: someone who can look gets Download alone', async ({ page }) => {
    const state = await scanServer(page)
    state.role = 'viewer'
    await openHome(page)
    await page.locator('#home-share').click()
    await expect(page.locator('#share-sheet .fp-share-rows .fp-row-title')).toHaveText([SHARE_COPY.download], { timeout: 15_000 })
    await expect(page.locator('#share-sheet .fp-seg')).toBeHidden()
    await page.locator('#share-download').click()
    await expect(page.locator('#share-download-sheet .fp-row-title')).toHaveText([SHARE_COPY.summary])
  })
})

test.describe('A helper\'s phone', () => {
  test.setTimeout(90_000)
  const LINK = '/?mock=xr8&world=project-home&project=home&helper=1'

  test('A09: asks before the camera, shows nothing of the place and walks as Scanning into Home', async ({ page }) => {
    await scanServer(page)
    await page.goto(LINK)
    const sheet = page.locator('#helper-sheet')
    await expect(sheet.locator('.fp-sheet-title')).toHaveText(scanInto('Home'), { timeout: 30_000 })
    await expect(sheet.locator('.fp-sheet-text')).toHaveText(scanIntoBody('Home', hostLabel(page)))
    await expect(page.locator('#home-rooms .fp-row')).toHaveCount(0)
    expect(await page.content()).not.toContain('Living room')
    await page.waitForTimeout(400)
    await shot(page, 'helper-ask')
    await page.locator('#helper-start').click()
    await expect(page.locator('.fp-coach-ctx').filter({ visible: true })).toHaveText('Scanning into Home', { timeout: 30_000 })
    await shot(page, 'helper-walk')
  })

  test('A09: Cancel goes to this phone\'s own Home and the place isn\'t kept', async ({ page }) => {
    await scanServer(page)
    await page.goto(LINK)
    await expect(page.locator('#helper-sheet')).toBeVisible({ timeout: 30_000 })
    await page.locator('#helper-cancel').click()
    await page.waitForURL((url) => url.pathname === '/' && url.search === '')
    // The first run comes first on a phone that never had the app open.
    await page.evaluate((key) => localStorage.setItem(key, '1'), ONBOARDING_KEY)
    await page.reload()
    // The server lists that place alone. This phone's Home still doesn't open it by itself.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Places', { timeout: 30_000 })
    await expect(page.locator('#home-rooms .fp-row')).toHaveCount(0)
    expect(await page.evaluate(() => [localStorage, sessionStorage].map((storage) => storage.getItem('ci-xr-place-selection')))).toEqual([0, 1].map(() => JSON.stringify({ projectId: null })))
  })
})

test.describe('Ask an AI about Home', () => {
  test.setTimeout(90_000)

  test('A30: a key is made, the setup is chosen, shown without the key, copied and tested', async ({ page }) => {
    const state = await scanServer(page)
    await page.route('**/authenticate/status', (route: Route) => route.fulfill({ json: { enabled: false } }))
    await openAsk(page)
    const ask = page.locator('#ask-page')
    await expect(ask.locator('h1')).toHaveText(askTitle('Home'))
    await expect(ask.locator('.fp-ask-intro')).toHaveText(askIntro('Home', hostLabel(page)))
    await expect(ask.locator('.fp-ask-steps')).toBeVisible()
    await expect(page.locator('#ask-keys')).toBeHidden()
    await page.waitForTimeout(200)
    await shot(page, 'ask')

    // Two things to do: choose the assistant, and Connect. Nothing to send, copy or test yet.
    await expect(ask.locator('.fp-ask-step:visible')).toHaveCount(1)
    await expect(page.locator('#ask-key-name')).toBeHidden()
    await expect(page.locator('#ask-send')).toBeHidden()
    await expect(page.locator('#ask-test')).toBeHidden()

    // The key is named after the assistant, and tested as soon as it is made.
    await page.locator('#ask-make-key').click()
    await expect(page.locator('#ask-key-made')).toHaveText(keyMade('Claude Code', Date.now() + 30 * DAY, Date.now()))
    await expect(page.locator('#ask-result')).toHaveText(keyWorks('Home', hostLabel(page)))
    await expect(ask.locator('.fp-ask-step:visible')).toHaveCount(2)
    await page.waitForTimeout(200)
    await shot(page, 'ask-works')
    expect(state.made).toEqual([{ label: 'Claude Code', days: 30 }])
    // With the editor link's key, as Memory's jobs are sent: a phone with sign-in off has no credential of its own.
    expect(state.keyTokens).toEqual(['tok-editor'])
    await expect(page.locator('#ask-keys .fp-row-title')).toHaveText(['Claude Code'])
    await expect(page.locator('#ask-keys .fp-row-value')).toHaveText(endsWhen(Date.now() + 30 * DAY, Date.now()))
    // The server turns that key off with the editor link too, so the line says so.
    await expect(page.locator('#ask-keys .fp-ask-owner')).toHaveText(keysNeedSignIn(hostLabel(page), true))

    await ask.getByRole('button', { name: 'ChatGPT' }).click()
    await expect(ask.locator('.fp-ask-step-body .fp-caution:visible')).toHaveText(chatGptReach(hostLabel(page)))
    // A bridge has a key of its own, so there is nothing to set up with this one.
    await expect(ask.locator('.fp-ask-step:visible')).toHaveCount(1)
    await expect(page.locator('#ask-result')).toBeHidden()
    await expect(page.locator('#ask-make-key')).toBeVisible()

    await ask.getByRole('button', { name: 'Claude Code' }).click()
    await expect(page.locator('#ask-page .fp-ask-step-body .fp-caution').filter({ hasText: ASK_COPY.holdsKey })).toBeVisible()
    await page.locator('#ask-show').click()
    await expect(page.locator('#ask-setup')).toContainText('claude mcp add')
    await expect(page.locator('#ask-setup')).not.toContainText('viewer-secret')
    expect(await page.content()).not.toContain('viewer-secret')
    await page.waitForTimeout(300)
    await shot(page, 'ask-made')
    await page.locator('#ask-copy').click()
    await expect(toastText(page)).toHaveText(ASK_COPY.copied)
    expect(await clipboard(page)).toContain('--header "Authorization: Bearer viewer-secret-1"')
    // This page came from localhost, which no other computer reaches: the setup names the server as its links do.
    expect(await clipboard(page)).toContain(`"${BASE}/api/mcp"`)

    // Back is Share, where this was opened.
    await page.goBack()
    await expect(page.locator('#share-sheet')).toBeVisible()
    await expect(ask).toHaveCount(0)
  })

  test('A30: a test with no answer can be run again, and a key the server refuses makes way for another', async ({ page }) => {
    const state = await scanServer(page)
    await openAsk(page)
    state.mcp = 'gone'
    await page.locator('#ask-make-key').click()
    await expect(page.locator('#ask-result')).toHaveText(noAnswer(hostLabel(page)))
    state.mcp = 'refused'
    await page.locator('#ask-test').click()
    await expect(page.locator('#ask-result')).toHaveText(ASK_COPY.refused)
    // The way to a new one comes back under the one that didn't work, and nothing sends the old one.
    await expect(page.locator('#ask-make-key')).toBeVisible()
    await expect(page.locator('#ask-send')).toBeHidden()
    await shot(page, 'ask-refused')
  })

  test('A30: Home opens it too, and Back is Home', async ({ page }) => {
    await scanServer(page)
    await openHome(page)
    await page.waitForTimeout(300)
    await shot(page, 'home-ask')
    await page.locator('#home-switch').getByRole('radio', { name: 'Details' }).click()
    await page.locator('.fp-home').getByRole('button', { name: 'Use your own AI' }).click()
    await expect(page.locator('#ask-page h1')).toBeFocused()
    await page.goBack()
    await expect(page.locator('#ask-page')).toHaveCount(0)
    await expect(page.locator('#share-sheet')).toHaveCount(0)
    await expect(page.locator('#home-ask-ai')).toBeVisible()
  })

  test('A30: ChatGPT uses a fresh facts grant, a private key file and a separate OAuth endpoint', async ({ page }) => {
    const state = await scanServer(page)
    state.agentUrlKeys = true
    await openAsk(page)
    await page.locator('#ask-page [data-client=chatgpt]').click()
    await expect(page.locator('#ask-key-scope')).toBeDisabled()
    await expect(page.locator('#ask-key-lasts')).toBeDisabled()
    await expect(page.locator('#ask-key-lasts')).toHaveValue('1')
    await page.locator('#ask-options').click()
    await page.locator('#ask-key-name').fill('Bridge')
    await page.locator('#ask-make-key').click()
    await expect(page.locator('#ask-key-made')).toBeVisible()
    expect(state.made).toEqual([{ label: 'Bridge', days: 1, scope: 'facts' }])
    await expect(page.locator('#ask-test')).toBeHidden()
    await expect(page.locator('#ask-send')).toBeHidden()
    await expect(page.locator('#ask-bridge-steps')).toContainText('OAuth')
    await page.locator('#ask-show').click()
    await expect(page.locator('#ask-setup')).toContainText('SCAN_PLACE="project-home"')
    await expect(page.locator('#ask-setup')).not.toContainText('?token=')
    await page.locator('#ask-copy').click()
    await expect.poll(() => clipboard(page)).toContain('SCAN_VIEWER_FILE')
    expect(await clipboard(page)).not.toContain('viewer-facts')
    await page.locator('#ask-bridge-key').click()
    await expect.poll(() => clipboard(page)).toBe('viewer-facts-1')
    expect(await page.content()).not.toContain('viewer-facts-1')
    if (process.env['SHOTS']) {
      await expect(toastText(page)).toBeHidden({ timeout: 8000 })
      await shot(page, 'chatgpt-bridge')
    }
    await page.locator('#ask-page [data-client=hermes]').click()
    await expect(page.locator('#ask-make-key')).toBeVisible()
    await expect(page.locator('#ask-key-lasts')).toHaveValue('30')
    await expect(page.locator('#ask-bridge-key')).toBeHidden()
    await page.locator('#ask-page [data-client=chatgpt]').click()
    await expect(page.locator('#ask-key-made')).toBeVisible()
    await expect(page.locator('#ask-bridge-key')).toBeEnabled()
  })

  test('A30: private access defaults to facts, supports spatial OpenCode setup and refuses URL keys', async ({ page }) => {
    const state = await scanServer(page)
    state.role = 'owner'
    state.agentPrivate = true
    state.agentUrlKeys = true // A stale URL-key setting must never override private access.
    await openAsk(page)
    const scope = page.locator('#ask-key-scope')
    await expect(scope).toHaveValue('facts')
    await expect(page.locator('#ask-page [data-client=chatgpt]')).toBeVisible()
    await scope.selectOption('spatial')
    await page.locator('#ask-options').click()
    await page.locator('#ask-key-name').fill('Office')
    await page.locator('#ask-make-key').click()
    await expect(page.locator('#ask-key-made')).toBeVisible()
    expect(state.made).toEqual([{ label: 'Office', days: 30, scope: 'spatial' }])
    await page.locator('#ask-page').getByRole('button', { name: 'OpenCode' }).click()
    await page.locator('#ask-show').click()
    await expect(page.locator('#ask-setup')).toContainText('COMPANION_SCAN_KEY=••••••••')
    expect(await page.content()).not.toContain('viewer-spatial-1')
    await page.locator('#ask-copy').click()
    await expect.poll(() => clipboard(page)).toContain('COMPANION_SCAN_KEY=viewer-spatial-1')
    expect(await clipboard(page)).toContain('Bearer {env:COMPANION_SCAN_KEY}')
    expect(await clipboard(page)).not.toContain('?token=')
    await page.locator('#ask-page [data-client=chatgpt]').click()
    await expect(page.locator('#ask-bridge-key')).toBeHidden()
    await expect(page.locator('#ask-key-scope')).toHaveValue('facts')
    await expect(page.locator('#ask-make-key')).toBeVisible()
    await page.locator('#ask-page [data-client=opencode]').click()
    await expect(page.locator('#ask-result')).toHaveText(keyWorks('Home', hostLabel(page)))
  })

  test('A30: a private key request cannot silently downgrade to a viewer token', async ({ page }) => {
    const state = await scanServer(page)
    state.agentPrivate = true
    await page.route(/\/worlds\/project-home\/members(\?.*)?$/, route => route.fulfill({ status: 201, json: {
      token: 'viewer-secret-downgraded', member: { expiresAt: '2099-01-01', memberId: 'wrong-scope' },
    } }))
    await openAsk(page)
    await page.locator('#ask-options').click()
    await page.locator('#ask-key-name').fill('Laptop')
    await page.locator('#ask-make-key').click()
    await expect(page.locator('.fp-ask-form .fp-field-error')).toContainText('did not confirm this access level')
    await expect(page.locator('#ask-key-made')).toBeHidden()
    await expect(page.locator('#ask-copy')).toBeHidden()
  })

  test('A30: the keys line says a key stops with the editor link only where it is made with that link', async ({ page }) => {
    const state = await scanServer(page)
    let signIn = true
    await page.route('**/authenticate/status', (route: Route) => route.fulfill({ json: { enabled: signIn } }))
    state.world.members.push(member('viewer', { memberId: 'k-laptop', label: 'Laptop', expiresAt: new Date(Date.now() + 27 * DAY).toISOString() }))
    // With sign-in on the page can't tell whether a key answers to an account or to the link: the design's line.
    await openAsk(page)
    await expect(page.locator('#ask-keys .fp-row-title')).toHaveText(['Laptop'])
    await expect(page.locator('#ask-keys .fp-ask-owner')).toHaveText(ownerOnly('Home'))
    // Sign-in off with no editor link here: a key is asked for with no link, so no link turns it off.
    signIn = false
    delete state.links['editor']
    await openAsk(page)
    await expect(page.locator('#ask-keys .fp-row-title')).toHaveText(['Laptop'])
    await expect(page.locator('#ask-keys .fp-ask-owner')).toHaveText(keysNeedSignIn(hostLabel(page)))
  })

  test('A30: a key is still made after the editor link was turned off while the page was open', async ({ page }) => {
    const state = await scanServer(page)
    await openAsk(page)
    // The owner turned the editor link off somewhere else: the page still holds the old one.
    state.links['editor'] = `${BASE}/editor?world=project-home&token=tok-editor-2`
    await page.locator('#ask-options').click()
    await page.locator('#ask-key-name').fill('Laptop')
    await page.locator('#ask-make-key').click()
    await expect(page.locator('#ask-key-made')).toHaveText(keyMade('Laptop', Date.now() + 30 * DAY, Date.now()))
    expect(state.keyTokens).toEqual(['tok-editor', 'tok-editor-2'])
    expect(state.made).toEqual([{ label: 'Laptop', days: 30 }])
  })

  test('A30c2: the setup is sent through the phone\'s share sheet, after saying that it holds the key', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', { configurable: true, value: (data: unknown) => { (window as unknown as { shared: unknown }).shared = data; return Promise.resolve() } })
    })
    await scanServer(page)
    await openAsk(page)
    await page.locator('#ask-options').click()
    await page.locator('#ask-key-name').fill('Laptop')
    await page.locator('#ask-make-key').click()
    await expect(page.locator('#ask-key-made')).toBeVisible()
    await page.locator('#ask-page').getByRole('button', { name: 'OpenClaw' }).click()
    await expect(page.locator('#ask-page .fp-caution').filter({ hasText: ASK_COPY.holdsKey })).toBeVisible()
    await shot(page, 'ask-send')
    await page.locator('#ask-send').click()
    await expect.poll(() => page.evaluate(() => 'shared' in window)).toBe(true)
    const shared = await page.evaluate(() => (window as unknown as { shared: { title: string, text: string } }).shared)
    expect(shared.title).toBe('Companion Scan, OpenClaw')
    expect(shared.text).toContain('COMPANION_SCAN_KEY=viewer-secret-1')
    expect(shared.text).toContain(`"url": "${BASE}/api/mcp"`)
  })

  test('A30b: AI access off says so, with the setting under Details and no steps', async ({ page }) => {
    const state = await scanServer(page)
    state.agents = 'off'
    await openAsk(page)
    const card = page.locator('#ask-off')
    await expect(card.locator('.fp-error-msg')).toHaveText(accessOff(hostLabel(page)))
    await expect(page.locator('.fp-ask-steps')).toBeHidden()
    await card.getByRole('button', { name: ASK_COPY.details }).click()
    await expect(card.locator('.fp-error-note')).toHaveText('The setting is AGENT_MCP_PRIVATE=1.')
    await shot(page, 'ask-off')

    // Turned on while the page is open: Try again asks the server again and the steps come.
    state.agents = 'on'
    await card.getByRole('button', { name: SHARE_COPY.tryAgain }).click()
    await expect(page.locator('#ask-off')).toHaveCount(0)
    await expect(page.locator('.fp-ask-steps')).toBeVisible()
  })

  test('A30b: with AI access off, the owner still turns off a key made before', async ({ page }) => {
    const state = await scanServer(page)
    state.role = 'owner'
    state.agents = 'off'
    state.world.members.push(member('viewer', { memberId: 'k-laptop', label: 'Laptop', expiresAt: new Date(Date.now() + 27 * DAY).toISOString() }))
    await openAsk(page)
    await expect(page.locator('#ask-off')).toBeVisible()
    await expect(page.locator('.fp-ask-steps')).toBeHidden()
    const rows = page.locator('#ask-keys .fp-row')
    await expect(rows.locator('.fp-row-title')).toHaveText(['Laptop'])
    await expect(rows.first()).toBeVisible()
    await shot(page, 'ask-off-keys')
    await rows.first().getByRole('button').click()
    await page.locator('.fp-confirm').getByRole('button', { name: ASK_COPY.turnOff }).click()
    await expect(toastText(page)).toHaveText(turnedOff('Laptop'))
    await expect(page.locator('#ask-keys')).toBeHidden()
    expect(state.revoked).toEqual(['k-laptop'])
  })

  test('A30: twenty keys is the most, and the owner turns one off', async ({ page }) => {
    const state = await scanServer(page)
    state.role = 'owner'
    state.keysFull = true
    state.world.members.push(
      member('viewer', { memberId: 'k-desktop', label: 'Claude Desktop', expiresAt: new Date(Date.now() + 49 * DAY).toISOString() }),
      member('viewer', { memberId: 'k-laptop', label: 'Laptop', expiresAt: new Date(Date.now() + 27 * DAY).toISOString() }),
      member('viewer', { memberId: 'k-old', label: 'Old', expiresAt: new Date(Date.now() - DAY).toISOString() }),
    )
    await openAsk(page)
    await page.locator('#ask-options').click()
    await page.locator('#ask-key-name').fill('Tablet')
    await page.locator('#ask-make-key').click()
    await expect(page.locator('.fp-ask-form .fp-field-error')).toHaveText(keysFull('Home'))
    const rows = page.locator('#ask-keys .fp-row')
    await expect(rows.locator('.fp-row-title')).toHaveText(['Laptop', 'Claude Desktop'])
    await page.locator('#ask-keys').scrollIntoViewIfNeeded()
    await shot(page, 'ask-owner')
    await rows.first().getByRole('button').click()
    await page.locator('.fp-confirm').getByRole('button', { name: ASK_COPY.turnOff }).click()
    await expect(toastText(page)).toHaveText(turnedOff('Laptop'))
    await expect(rows.locator('.fp-row-title')).toHaveText(['Claude Desktop'])
    expect(state.revoked).toEqual(['k-laptop'])
  })
})
