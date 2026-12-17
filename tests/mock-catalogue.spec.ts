/**
 * Desktop catalogue on a mocked world: the Things tab and the Items tree.
 *
 * The world holds three Things seen across two scans, and one of them is already
 * relabelled. The spec types into the search box, picks a label and a scan,
 * relabels one row and clears another, then checks the rows that show and the
 * bodies posted to the patch endpoint.
 *
 * Every /worlds and /scans response is mocked. This covers the client only: a
 * real multi-scan place on a real scan set is not exercised here.
 *
 * Run: npx playwright test --project=chromium-mock mock-catalogue
 */
import { test, expect, type Page } from '@playwright/test'
import { openEditorTab, renamePicked } from './support/editor-page'

const SLUG = 'default'
const WORLD_ID = 'world-catalogue'
const ORIGIN = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function scan(scanId: string, name: string, capturedAt: string) {
  return {
    scanId,
    projectId: 'proj-default',
    sessionId: `sess-${scanId}`,
    filename: `${scanId}.glb`,
    name,
    glbUrl: `/scans/${scanId}.glb`,
    geoPose: ORIGIN,
    localToWorld: IDENTITY,
    accuracyM: null,
    geoDistanceM: null,
    capturedAt,
    pointCount: null,
    detectionCount: 0,
    layerIndex: [],
    status: 'ready',
  }
}

function thing(thingId: string, label: string, observationIds: string[], firstSeen: string, lastSeen: string) {
  return {
    thingId,
    worldId: WORLD_ID,
    canonicalLabel: label,
    representativeTargetId: `${firstSeen}/${label}`,
    position: { x: 0, y: 0, z: 0 },
    firstSeenScanId: firstSeen,
    lastSeenScanId: lastSeen,
    observationIds,
    createdAt: '',
    updatedAt: '',
    origin: 'matcher',
  }
}

function observation(observationId: string, thingId: string, scanId: string, label: string, x: number, confidence: number) {
  return {
    observationId,
    thingId,
    scanId,
    sessionId: `sess-${scanId}`,
    targetId: `${scanId}/${label}`,
    label,
    canonicalLabel: label,
    confidence,
    worldPos: { x, y: 0.5, z: -1 },
    observedAt: null as string | null,
    origin: 'matcher',
  }
}

/** Three Things across two scans. The lamp already carries a user label from an earlier save. */
function initialWorld() {
  return {
    worldId: WORLD_ID,
    name: 'Catalogue test place',
    shareSlug: SLUG,
    projectId: 'proj-default',
    originGeoPose: ORIGIN,
    localFrame: { type: 'ENU_Y_UP', origin: ORIGIN, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    scans: [
      scan('scan-a', 'Living room', '2026-11-01T10:00:00.000Z'),
      scan('scan-b', 'Kitchen', '2026-11-02T10:00:00.000Z'),
    ],
    things: [
      thing('thing-chair', 'chair', ['obs-chair-a', 'obs-chair-b'], 'scan-a', 'scan-b'),
      thing('thing-lamp', 'lamp', ['obs-lamp-a'], 'scan-a', 'scan-a'),
      thing('thing-table', 'table', ['obs-table-b'], 'scan-b', 'scan-b'),
    ],
    thingObservations: [
      observation('obs-chair-a', 'thing-chair', 'scan-a', 'chair', 1, 0.91),
      observation('obs-chair-b', 'thing-chair', 'scan-b', 'chair', 1.2, 0.84),
      observation('obs-lamp-a', 'thing-lamp', 'scan-a', 'lamp', -2, 0.77),
      observation('obs-table-b', 'thing-table', 'scan-b', 'table', 0, 0.9),
    ],
    members: [],
    comments: [],
    jobs: [],
    editPatches: [{
      patchId: 'patch-seed-lamp',
      worldId: WORLD_ID,
      scanId: 'scan-a',
      targetId: 'thing-lamp',
      scope: 'thing',
      label: 'floor lamp',
      originTargetId: 'scan-a/lamp',
      actorId: 'local-editor',
      createdAt: '2026-11-03T09:00:00.000Z',
    }],
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-03T09:00:00.000Z',
  }
}

/**
 * Mock the world API. The patch endpoint keeps what was posted the way the
 * server does (an explicit null label stays null) and answers with the world,
 * so the page re-reads the same state the server would hold.
 */
async function mockCatalogueApi(page: Page, posts: Array<Record<string, unknown>>, world = initialWorld()): Promise<void> {
  // Typed loosely: the posted bodies are what the spec checks, not a patch schema.
  const editPatches: Array<Record<string, unknown>> = world.editPatches
  await page.route('**/worlds/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === `/worlds/${SLUG}` && request.method() === 'GET') {
      return route.fulfill({ json: world })
    }
    if (path === `/worlds/${SLUG}/patches` && request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>
      posts.push(body)
      const patch = {
        patchId: `patch-posted-${posts.length}`,
        worldId: WORLD_ID,
        scanId: body['scanId'],
        targetId: body['targetId'],
        scope: body['scope'],
        label: body['label'],
        originTargetId: body['originTargetId'],
        actorId: 'local-editor',
        createdAt: new Date().toISOString(),
      }
      editPatches.push(patch)
      return route.fulfill({ json: { ok: true, patch, world } })
    }
    if (path === `/worlds/${SLUG}/patches`) {
      return route.fulfill({ json: editPatches })
    }
    if (path === `/worlds/${SLUG}/share`) {
      return route.fulfill({ json: { worldId: WORLD_ID, shareSlug: SLUG, links: [] } })
    }
    // Jobs, comments and anything else the viewer polls: an empty list is a valid answer.
    return route.fulfill({ json: [] })
  })
  await page.route('**/scans/**', (route) => route.fulfill({ status: 404, json: { error: 'not in this mock' } }))
  await page.route('**/projects', (route) => route.fulfill({ json: [] }))
  await page.route('**/project-locations', (route) => route.fulfill({ json: [] }))
  await page.route('**/authenticate/whoami', (route) => route.fulfill({ status: 401, json: { error: 'not signed in' } }))
}

test.describe('catalogue on a mocked world', () => {
  test.setTimeout(90_000)
  // The viewer registers /sw.js, and a service worker sends the patch POST past page.route,
  // so the mock would never see it. Block the worker, as the other mock specs do.
  test.use({ serviceWorkers: 'block' })

  test('search, then rename and take the name back, reach the rows and the patch bodies', async ({ page }) => {
    const posts: Array<Record<string, unknown>> = []
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(String(error)))
    await mockCatalogueApi(page, posts)

    await page.goto('/viewer.html?world=default')
    await openEditorTab(page, 'things')

    const rowLabels = () => page.locator('#things-list .ed-row-title').allTextContents()
    const row = (label: string) => page.locator('#things-list .ed-row', { has: page.locator('.ed-row-title', { hasText: new RegExp(`^${label}$`) }) })

    // Three rows, each showing its own label: the relabelled lamp shows "Floor lamp", not its AI label.
    // The first render waits on a cold Vite compile of the viewer, so it gets the boot budget.
    await expect.poll(rowLabels, { timeout: 30_000 }).toEqual(['Chair', 'Floor lamp', 'Table'])

    // Find a thing reads the label the user set and the AI label, so "lamp" finds the relabelled lamp. The list stays.
    const found = page.locator('#find-results')
    await page.fill('#find-thing', 'lamp')
    await expect(found.locator('.ed-row-title')).toHaveText(['Floor lamp'])
    await page.fill('#find-thing', 'zzz')
    await expect(found.locator('[role="option"]')).toHaveCount(0)
    await expect(found).toContainText('Nothing called zzz')
    await page.fill('#find-thing', '')
    await expect(found).toBeHidden()
    expect(await rowLabels()).toEqual(['Chair', 'Floor lamp', 'Table'])

    // Rename the chair from its own panel. The save is a thing patch and the row shows the new label.
    await row('Chair').locator('button').click()
    await renamePicked(page, 'armchair')
    await expect.poll(rowLabels).toEqual(['Armchair', 'Floor lamp', 'Table'])
    // baseRevision is the revision of the log the editor drew (TAM-7): this mocked world gives no patch a revision, so 0.
    expect(posts[0]).toEqual({
      scope: 'thing',
      targetId: 'thing-chair',
      scanId: 'scan-a',
      originTargetId: 'scan-a/chair',
      label: 'armchair',
      baseRevision: 0,
    })

    // Take back the name somebody gave the lamp. The explicit null is posted and the row goes back to the AI label.
    await row('Floor lamp').locator('button').click()
    await page.click('#thing-rename')
    await page.getByRole('button', { name: 'Use the AI\'s name' }).click()
    await expect.poll(rowLabels).toEqual(['Armchair', 'Lamp', 'Table'])
    // With no name of its own there is nothing to take back.
    await page.click('#thing-rename')
    await expect(page.getByRole('dialog', { name: 'Rename' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Use the AI\'s name' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(posts[1]).toEqual({
      scope: 'thing',
      targetId: 'thing-lamp',
      scanId: 'scan-a',
      originTargetId: 'scan-a/lamp',
      label: null,
      baseRevision: 0,
    })
    expect(posts).toHaveLength(2)

    // This mock has no GLB files, so the viewer's own load of each scan fails with a 404. That
    // failure is expected. Anything else thrown on the page is a regression.
    const unexpected = pageErrors.filter(error => !/\/scans\/scan-[ab]\.glb/.test(error))
    expect(unexpected).toEqual([])
  })
})

/**
 * Two walks of one room, and what a person did on each. The names and hidden boxes are the desktop editor's (object
 * patches on one walk's own object), the tv's move is the headset's (a Thing patch).
 */
function editedWorld() {
  const world = initialWorld()
  const seen = [['chair', 1], ['lamp', -2], ['dog', 0], ['tv', 2]] as const
  world.things = seen.map(([label]) => thing(`thing-${label}`, label, [`obs-${label}-a`, `obs-${label}-b`], 'scan-a', 'scan-b'))
  // The later walk's sightings are filed first: only the capture times order them.
  world.thingObservations = [['b', 'scan-b', '2026-11-02T10:00:00.000Z'], ['a', 'scan-a', '2026-11-01T10:00:00.000Z']].flatMap(([tag, scanId, observedAt]) =>
    seen.map(([label, x]) => ({ ...observation(`obs-${label}-${tag}`, `thing-${label}`, scanId!, label, x, 0.8), observedAt })))
  const onWalk = (scanId: string, label: string, fields: Record<string, unknown>, n: number) =>
    ({ patchId: `patch-${n}`, worldId: WORLD_ID, scanId, targetId: `${scanId}/${label}`, scope: 'object', createdAt: `2026-11-03T09:00:0${n}.000Z`, ...fields })
  world.editPatches = [
    onWalk('scan-a', 'chair', { label: 'Reading chair' }, 1),
    onWalk('scan-b', 'lamp', { label: 'Wrong lamp' }, 2),
    onWalk('scan-b', 'lamp', { visible: false }, 3),
    onWalk('scan-a', 'dog', { visible: false }, 4),
    onWalk('scan-b', 'dog', { visible: false }, 5),
    { patchId: 'patch-6', worldId: WORLD_ID, scanId: 'scan-b', targetId: 'thing-tv', scope: 'thing', originTargetId: 'scan-b/tv', transform: { position: { x: 3, y: 0.5, z: -4 } }, createdAt: '2026-11-03T09:00:06.000Z' },
  ] as never
  return world
}

test.describe('what a person did, over two walks', () => {
  test.setTimeout(90_000)
  test.use({ serviceWorkers: 'block' })

  test('the Things tab shows it and leaves out what was deleted', async ({ page }) => {
    await mockCatalogueApi(page, [], editedWorld())
    await page.goto('/viewer.html?world=default')
    await openEditorTab(page, 'things')
    // By name, whatever the case. The lamp hidden in the later walk is still the earlier one's, and the dog is gone from both.
    await expect.poll(() => page.locator('#things-list .ed-row-title').allTextContents(), { timeout: 30_000 }).toEqual(['Lamp', 'Reading chair', 'Tv'])
  })
})
