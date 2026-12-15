/**
 * Line up by hand (wave 29's 0013, the design's A26 and A26b) at 411 x 960: Line up opens the place's plan with the room
 * picked up. A drag, Turn and Nudge move it; Done saves the move as the scan's patch and goes back where Line up was
 * pressed, which says so with Undo; Cancel and Back leave it where it was. With a lined-up scan under it, Match asks the
 * server and the sheet's Accept match saves its answer, Discard puts the room back. On a computer the same address is
 * today's editor.
 *
 * The Scan server's place is routed in the page, as tests/mock-footprint-home-3d.spec.ts routes it: Home with a Living
 * room, a Kitchen and a Hall lined up side by side and a Bedroom that isn't. With `older`, the Bedroom has an older scan
 * that is lined up, under the new one, which is what Match matches to: a match is only between scans of one room while
 * the server keeps other rooms out of it. Nothing is written to the server under test. Set SHOTS to a folder to keep a
 * screenshot of each state.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { join } from 'node:path'
import { notChanged } from '../src/ui/fp/room-copy'
import { dragInto, LINE_UP_COPY, linedUpWith, lineUpTitle, matchBusy, matchTo, placedByHand } from '../src/ui/fp/view-copy'
import { roomGlb, type GlbThing } from './support/room-glb'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

const NOW = Date.now()
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString()
/** A scan's matrix: the room's middle `x` and `z` metres from the Living room's. */
const moved = (x: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1]

const box = (id: string, label: string, at: [number, number, number], size: [number, number, number]): GlbThing =>
  ({ id, label, confidence: 0.93, size, at })

const ROOMS = [
  { areaId: 'living', name: 'Living room' },
  { areaId: 'kitchen', name: 'Kitchen' },
  { areaId: 'hall', name: 'Hall' },
  { areaId: 'bedroom', name: 'Bedroom' },
] as const

interface Scan { scanId: string, areaId: string, name: string, matrix: number[], hours: number, status: string }

const LINED_UP: Scan[] = [
  { scanId: 's-living', areaId: 'living', name: 'Living room', matrix: moved(0, 0), hours: 1, status: 'verified' },
  { scanId: 's-kitchen', areaId: 'kitchen', name: 'Kitchen', matrix: moved(4.2, 0), hours: 30, status: 'verified' },
  { scanId: 's-hall', areaId: 'hall', name: 'Hall', matrix: moved(0, -3.2), hours: 120, status: 'provisional' },
]
/** The Bedroom's new scan, not lined up: below the Living room. */
const BEDROOM: Scan = { scanId: 's-bedroom', areaId: 'bedroom', name: 'Bedroom', matrix: moved(0.6, 3.6), hours: 2, status: 'uncalibrated' }
/** Its older scan, lined up, 40 cm right of and 30 cm below where the new one sits. */
const BEDROOM_OLDER: Scan = { scanId: 's-bedroom-1', areaId: 'bedroom', name: 'Bedroom', matrix: moved(1, 3.9), hours: 200, status: 'verified' }

const GLB = roomGlb([box('bed', 'bed', [0, 0.3, 0], [2, 0.6, 1.6]), box('sofa', 'sofa', [-0.8, 0.45, -1], [2, 0.9, 0.9])])

const place = () => ({
  projectId: 'home',
  name: 'Home',
  floors: [],
  areas: ROOMS.map((room) => ({ areaId: room.areaId, name: room.name, kind: 'room' })),
  createdAt: 1,
  updatedAt: 1,
  revision: 1,
})

/** What the server answers Match with, one answer a request: a JSON body, or a status with one. */
type MatchReply = { json: unknown, status?: number }

interface ServerState {
  patches: Array<Record<string, unknown>>
  reverts: Array<Record<string, unknown>>
  matches: Array<Record<string, unknown>>
  matchReplies: MatchReply[]
}

async function scanServer(page: Page, options: { older?: boolean } = {}): Promise<ServerState> {
  const state: ServerState = { patches: [], reverts: [], matches: [], matchReplies: [] }
  const scans = [...LINED_UP, ...(options.older ? [BEDROOM_OLDER] : []), BEDROOM]
  const world = {
    worldId: 'w', projectId: 'home', name: 'Home', shareSlug: 'project-home',
    scans: scans.map((scan) => ({
      scanId: scan.scanId, projectId: 'home', areaId: scan.areaId, filename: `${scan.scanId}.glb`, name: scan.name, glbUrl: `/scans/${scan.scanId}.glb`,
      capturedAt: at(scan.hours), calibrationStatus: scan.status, localToWorld: scan.matrix,
      ...(scan.status === 'uncalibrated' ? {} : { calibratedLocalToWorld: scan.matrix }),
      pointCount: 9000, detectionCount: 2, status: 'ready', layerIndex: [],
    })),
    things: [], thingObservations: [], members: [], comments: [], jobs: [],
    editPatches: [] as Array<Record<string, unknown>>, createdAt: at(300), updatedAt: at(1), patchRevision: 0,
  }
  await page.addInitScript(() => localStorage.setItem('companion-scan-onboarded', '1'))
  await page.route('**/projects', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: [place()] }) : route.fallback()))
  await page.route(/\/projects\/home$/, (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: place() }) : route.fallback()))
  await page.route(/\/projects\/home\/world$/, (route: Route) => route.fulfill({ json: world }))
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/project-home/inventory', (route: Route) => route.fulfill({ json: [] }))
  // The place's edit log: a patch is stored with the next revision and answered with the world.
  await page.route('**/worlds/project-home/patches', (route: Route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const body = route.request().postDataJSON() as Record<string, unknown>
    state.patches.push(body)
    const revision = world.patchRevision + 1
    const patch = { ...body, patchId: `p${revision}`, worldId: 'w', revision, createdAt: new Date().toISOString(), actorId: 'me' }
    world.editPatches = [...world.editPatches, patch]
    world.patchRevision = revision
    return route.fulfill({ json: { ok: true, patch, world } })
  })
  // Undo: a patch that reverts the one it names.
  await page.route('**/worlds/project-home/patches/revert', (route: Route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    state.reverts.push(body)
    const revision = world.patchRevision + 1
    const patch = { scope: 'scan', scanId: body['scanId'], revertsPatchId: body['patchId'], patchId: `p${revision}`, worldId: 'w', revision, createdAt: new Date().toISOString(), actorId: 'me' }
    world.editPatches = [...world.editPatches, patch]
    world.patchRevision = revision
    return route.fulfill({ json: { ok: true, patch, reverted: body['patchId'], revision, world } })
  })
  await page.route('**/worlds/project-home/neighbour-match', (route: Route) => {
    state.matches.push(route.request().postDataJSON() as Record<string, unknown>)
    const reply = state.matchReplies.shift() ?? { status: 500, json: { error: 'no reply set' } }
    return route.fulfill({ status: reply.status ?? 200, json: reply.json })
  })
  await page.route(/\/scans\/(s-[a-z0-9-]+)\.glb(\?.*)?$/, (route: Route) => (route.request().method() === 'GET'
    ? route.fulfill({ contentType: 'model/gltf-binary', body: GLB })
    : route.fallback()))
  return state
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['SHOTS']
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

/** Line up on the Bedroom's new scan, once the plan is drawn. */
async function openLineUp(page: Page, extra = ''): Promise<void> {
  await page.goto(`/editor?project=home&scan=s-bedroom&edit=1${extra}`)
  await expect(page.locator('#line-up')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#line-up-plan svg')).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('#line-up-plan')).toContainText('Bedroom')
}

/** The picked-up room's dashed outline on the plan: where it is drawn, in px, and its turn. */
async function dragged(page: Page): Promise<{ x: number, y: number, turn: string | null }> {
  const outline = page.locator('#line-up-plan svg > rect.fp-dash')
  await expect(outline).toHaveCount(1)
  return outline.evaluate((el) => ({ x: Number(el.getAttribute('x')), y: Number(el.getAttribute('y')), turn: el.getAttribute('transform') }))
}

/** The saved patch's matrix: where the scan was put. */
const savedMatrix = (patch: Record<string, unknown>) => ((patch['transform'] as { matrix: number[] }).matrix)

test.describe('Line up by hand', () => {
  test.setTimeout(120_000)
  test.use({ serviceWorkers: 'block' })

  test('A26: Nudge and Turn move the room; Done saves it and Home says so with Undo', async ({ page }) => {
    const state = await scanServer(page)
    await openLineUp(page)
    await expect(page.locator('#line-up-title')).toHaveText(lineUpTitle('Bedroom'))
    await expect(page.locator('#line-up-hint')).toHaveText(dragInto('Bedroom'))
    await expect(page.locator('#line-up-cancel')).toHaveText(LINE_UP_COPY.cancel)
    await expect(page.locator('#line-up-done')).toHaveText(LINE_UP_COPY.done)
    await expect(page.locator('#line-up-turn-label')).toHaveText(LINE_UP_COPY.turn)
    await expect(page.locator('#line-up-nudge-label')).toHaveText(LINE_UP_COPY.nudge)
    await expect(page.locator('.line-up-ctl .fp-btn')).toHaveText([
      LINE_UP_COPY.turnLeft, LINE_UP_COPY.turnRight, LINE_UP_COPY.left, LINE_UP_COPY.right, LINE_UP_COPY.up, LINE_UP_COPY.down,
    ])
    // No lined-up scan under the Bedroom: nothing to match to.
    await expect(page.locator('#line-up-match')).toBeHidden()
    // The other rooms are drawn where they are, named.
    for (const name of ['Living room', 'Kitchen', 'Hall']) await expect(page.locator('#line-up-plan')).toContainText(name)
    // The editor's chrome gives way.
    await expect(page.locator('#top-toolbar')).toBeHidden()
    await shot(page, 'a26-line-up')

    // The controls sit over the nav bar and every one is a full target.
    for (const id of ['#line-up-turn-left', '#line-up-nudge-down', '#line-up-done', '#line-up-cancel']) {
      const b = (await page.locator(id).boundingBox())!
      expect(b.height, id).toBeGreaterThanOrEqual(40)
      expect(b.y + b.height, id).toBeLessThanOrEqual(960)
    }

    const start = await dragged(page)
    expect(start.turn).toBeNull()
    for (let i = 0; i < 3; i++) await page.locator('#line-up-nudge-right').click()
    await page.locator('#line-up-nudge-up').click()
    const nudged = await dragged(page)
    expect(nudged.x).toBeGreaterThan(start.x)
    expect(nudged.y).toBeLessThan(start.y)
    await page.locator('#line-up-turn-left').click()
    // 15° left is counter-clockwise on the plan.
    expect((await dragged(page)).turn).toMatch(/^rotate\(-15 /)
    await shot(page, 'a26-moved')
    expect(state.patches, 'nothing is saved before Done').toEqual([])

    await page.locator('#line-up-done').click()
    await page.waitForURL(/\/\?project=home$/, { timeout: 30_000 })
    expect(state.patches).toHaveLength(1)
    const patch = state.patches[0]!
    expect(patch['scope']).toBe('scan')
    expect(patch['scanId']).toBe('s-bedroom')
    const matrix = savedMatrix(patch)
    // 30 cm right and 10 cm up the plan, turned 15° about the room's middle, at the same height.
    expect(matrix[13]).toBeCloseTo(0, 6)
    expect(Math.atan2(matrix[8]!, matrix[10]!) * 180 / Math.PI).toBeCloseTo(15, 3)
    const toast = page.locator('.fp-toast')
    await expect(toast).toContainText(placedByHand('Bedroom'), { timeout: 30_000 })
    await shot(page, 'a26-placed')
    await toast.getByRole('button', { name: LINE_UP_COPY.undo }).click()
    await expect.poll(() => state.reverts).toEqual([{ scanId: 's-bedroom', patchId: 'p1' }])
  })

  test('A26: a drag moves the room; Cancel and Back leave it where it was', async ({ page }) => {
    const state = await scanServer(page)
    await openLineUp(page)
    const start = await dragged(page)
    const plan = (await page.locator('#line-up-plan').boundingBox())!
    const from = { x: plan.x + start.x + 30, y: plan.y + start.y + 30 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 40, from.y - 30, { steps: 6 })
    await page.mouse.up()
    const after = await dragged(page)
    expect(after.x - start.x).toBeCloseTo(40, -1)
    expect(after.y - start.y).toBeCloseTo(-30, -1)

    await page.locator('#line-up-cancel').click()
    await page.waitForURL(/\/\?project=home$/, { timeout: 30_000 })
    await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.fp-toast')).toHaveCount(0)

    // Android Back is Cancel.
    await openLineUp(page)
    await page.locator('#line-up-nudge-left').click()
    await page.goBack()
    await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
    expect(state.patches).toEqual([])
  })

  test('A26: Line up from the Room page comes back to it', async ({ page }) => {
    const state = await scanServer(page)
    await page.goto('/?project=home&room=bedroom')
    await expect(page.locator('#room-page-title')).toHaveText('Bedroom', { timeout: 30_000 })
    await page.locator('#room-page-line-up').click()
    await page.waitForURL(/\/editor\?project=home&scan=s-bedroom&edit=1&back=room$/)
    await expect(page.locator('#line-up-plan svg')).toBeVisible({ timeout: 60_000 })
    await page.locator('#line-up-nudge-down').click()
    await page.locator('#line-up-done').click()
    await expect(page.locator('#room-page-title')).toHaveText('Bedroom', { timeout: 30_000 })
    await expect(page.locator('.fp-toast')).toContainText(placedByHand('Bedroom'))
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ project: 'home' })
    expect(state.patches).toHaveLength(1)
  })

  test('A26b: Match shows the server\'s answer; Discard puts the room back and Accept match saves it', async ({ page }) => {
    const state = await scanServer(page, { older: true })
    await openLineUp(page)
    const match = page.locator('#line-up-match')
    await expect(match).toBeVisible()
    await expect(match).toHaveText(matchTo('Bedroom'))
    const answer = {
      status: 'proposed', scanId: 's-bedroom', referenceScanId: 's-bedroom-1', referenceName: 's-bedroom-1.glb', from: BEDROOM.matrix,
      matrix: moved(1, 3.9), move: { translationM: 0.5, yawDeg: 0, dyM: 0, sizeRatio: 1 },
      fit: { inliers: 1199, cells: 1199, overlapFraction: 1, rmsM: 0.025, score: 0.9 }, reason: null, message: '',
    }
    const start = await dragged(page)
    state.matchReplies.push({ json: answer })
    await match.click()
    const sheet = page.locator('#line-up-match-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('heading')).toHaveText(matchTo('Bedroom'))
    await expect(page.locator('#line-up-match-move')).toHaveText('Moves it 50 cm and turns it 0.0°.')
    await expect(page.locator('#line-up-match-fit')).toHaveText('1199 of 1199 wall cells line up (100%), 2.5 cm apart.')
    expect(state.matches).toEqual([{ scanId: 's-bedroom', referenceScanId: 's-bedroom-1', placement: BEDROOM.matrix }])
    // The room is drawn where the match puts it, with a dashed outline where it was.
    await expect(page.locator('#line-up-plan svg > g.fp-place-room[opacity="0.5"]')).toHaveCount(1)
    await shot(page, 'a26b-match')

    await page.locator('#line-up-discard').click()
    await expect(sheet).toBeHidden()
    expect(await dragged(page)).toEqual(start)
    expect(state.patches).toEqual([])

    state.matchReplies.push({ json: answer })
    await match.click()
    await page.locator('#line-up-accept').click()
    await page.waitForURL(/\/\?project=home$/, { timeout: 30_000 })
    expect(state.patches).toHaveLength(1)
    expect(savedMatrix(state.patches[0]!).slice(12, 15).map((n) => Math.round(n * 1000) / 1000)).toEqual([1, 0, 3.9])
    await expect(page.locator('.fp-toast')).toContainText(linedUpWith('Bedroom', 'Bedroom'), { timeout: 30_000 })
  })

  test('A26b: no match and a busy server say so, and the room stays where it was', async ({ page }) => {
    const state = await scanServer(page, { older: true })
    await openLineUp(page)
    const start = await dragged(page)
    state.matchReplies.push({
      json: {
        status: 'refused', scanId: 's-bedroom', referenceScanId: 's-bedroom-1', referenceName: 's-bedroom-1.glb', from: BEDROOM.matrix, matrix: null,
        move: null, fit: null, reason: 'loose-fit', message: 'The walls do not line up closely enough: they are 9 cm apart (RMS), and a match needs 4 cm or less.',
      },
    })
    await page.locator('#line-up-match').click()
    const toast = page.locator('.fp-toast')
    await expect(toast).toHaveText('The walls do not line up closely enough: they are 9 cm apart, and a match needs 4 cm or less. Line it up by hand, or drag it closer and match again.')
    await expect(page.locator('#line-up-match-sheet')).toHaveCount(0)
    expect(await dragged(page)).toEqual(start)
    await shot(page, 'a26b-no-match')

    state.matchReplies.push({ status: 503, json: { error: 'busy', code: 'match-busy' } })
    await page.locator('#line-up-match').click()
    await expect(toast).toHaveText(matchBusy('localhost'))

    state.matchReplies.push({ status: 500, json: { error: 'down' } })
    await page.locator('#line-up-match').click()
    await expect(toast).toHaveText(notChanged('localhost'))
    expect(await dragged(page)).toEqual(start)
    expect(state.patches).toEqual([])
  })

  test('A26: on a computer the same address is the editor\'s Edit tab', async ({ page }) => {
    await scanServer(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/editor?project=home&scan=s-bedroom&edit=1')
    await expect(page.locator('#top-toolbar')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#line-up')).toHaveCount(0)
  })
})
