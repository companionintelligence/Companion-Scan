/**
 * The editor with a loaded world, for the inventory fixes of wave 14 ticket 0005 (FN-075): the Scene layers rows (F-19,
 * F-21), the hidden-object list and its Show (F-20), the SenseNova result and the world GLB link (F-23), the Advanced
 * queue's scan guard (F-24), the reconstruction and placed-object panels' "not known" lines (F-22), and one access token
 * on every request (F-10).
 *
 * The world API is mocked with page.route, so no Scan server is needed and nothing is written anywhere. The fixture's
 * scan has no geometry (its GLB answers 404), a manifest that reports camera poses but no frame set, a Hide patch, and
 * a completed SenseNova job and world export.
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 npx playwright test --project=chromium-mock mock-editor-inventory
 */
import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { MASK_ENGINES } from '../src/shared/mask-engines.ts'
import { MASK_PRESETS } from '../src/shared/mask-presets.ts'
import { openEditorTab, openScanPanel } from './support/editor-page'

// The world API is mocked with page.route, which cannot see a request the editor's service worker makes. Once the
// worker controls the page, the Show button's POST went through it to the real test server, which has no such world
// and answered 404 (F-03), and the spec failed about eight times in ten. Block the worker, as the other mock specs
// that route the API do.
test.use({ serviceWorkers: 'block' })

const SLUG = 'inventory-fixture'
const TOKEN = 'inventory-test-token'
const NOW = '2026-11-20T10:00:00.000Z'

function layer(type: string, count: number | null) {
  return { id: `layer-${type}`, type, label: type, visibleByDefault: true, encodedInGlb: true, source: 'glb', count }
}

const HIDE_PATCH = { patchId: 'patch-hide', worldId: 'world-inventory', scope: 'object', scanId: 'scan-a', targetId: 'scan-a/0-chair', visible: false, createdAt: NOW }

/** What a test changes in the fixture: fields of its one scan and more jobs. */
interface FixtureChanges { scan?: Record<string, unknown>; jobs?: unknown[] }

function worldFixture(editPatches: unknown[], changes: FixtureChanges = {}): Record<string, unknown> {
  const noGeo = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
  return {
    worldId: 'world-inventory',
    name: 'Inventory fixture',
    shareSlug: SLUG,
    projectId: null,
    originGeoPose: noGeo,
    localFrame: { type: 'ENU_Y_UP', origin: noGeo, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    scans: [{
      scanId: 'scan-a',
      projectId: null,
      sessionId: 'sess-a',
      filename: 'scan-a.glb',
      name: 'Room A',
      glbUrl: '/scans/scan-a.glb',
      metadataUrl: '/scans/scan-a.json',
      geoPose: noGeo,
      localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      accuracyM: null,
      status: 'raw',
      capturedAt: NOW,
      detectionCount: 0,
      // The capture recorded 40 poses, but there is no frame set to draw them from.
      layerIndex: [layer('points', 1200), layer('cameraPath', 40), layer('cameraFrustums', 40)],
      ...changes.scan,
    }],
    things: [],
    thingObservations: [],
    members: [],
    comments: [],
    editPatches,
    jobs: [
      {
        jobId: 'job-sensenova', worldId: 'world-inventory', type: 'sensenova-vision', status: 'completed', scanId: 'scan-a',
        capabilities: [], payload: { task: 'bbox_detection' },
        result: 'SenseNova bbox_detection completed with 2 artifacts.',
        artifacts: [{ type: 'sensenova-output', label: 'Room A SenseNova', metadata: { task: 'bbox_detection', files: ['/srv/out/job-sensenova/a.json', '/srv/out/job-sensenova/b.png'], outputDir: '/srv/out/job-sensenova' } }],
        createdAt: NOW, updatedAt: NOW,
      },
      {
        jobId: 'job-export', worldId: 'world-inventory', type: 'export-world', status: 'completed', capabilities: [],
        result: `Exported 1 scan and 0 Things to ${SLUG}.world.glb.`,
        artifacts: [{ type: 'world-glb', label: 'export', url: `/worlds/${SLUG}/export.glb` }],
        createdAt: NOW, updatedAt: NOW,
      },
      ...changes.jobs ?? [],
    ],
    createdAt: NOW,
    updatedAt: NOW,
  }
}

interface Captured {
  urls: string[]
  posts: Array<{ url: string; authorization: string | null; body: Record<string, unknown> }>
}

async function mockApi(page: Page, changes: FixtureChanges = {}): Promise<Captured> {
  const captured: Captured = { urls: [], posts: [] }
  let patches: unknown[] = [HIDE_PATCH]
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const meshJobs: Record<string, unknown>[] = []
  await page.route('**/worlds/**', async (route) => {
    const request = route.request()
    captured.urls.push(request.url())
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>
      captured.posts.push({ url: request.url(), authorization: request.headers()['authorization'] ?? null, body })
      if (path.endsWith('/jobs')) {
        if (body.type === 'object-mesh') {
          const completed = {
            ...body, jobId:'job-123-1234abcd', status:'completed', updatedAt:NOW,
            artifacts:[{type:'object-mesh-glb',url:'/scans/scan-a.interactive/job-123-1234abcd.glb'}],
          }
          meshJobs.unshift(completed)
          return route.fulfill(json(completed, 202))
        }
        return route.fulfill(json({ ...body, jobId: 'masks', status: 'completed', updatedAt: NOW,
          artifacts: [{ type: 'grounded-sam2-output' }] }, 202))
      }
      const patch = { ...body, patchId: `patch-${captured.posts.length}`, worldId: 'world-inventory', createdAt: NOW }
      patches = [...patches, patch]
      await route.fulfill(json({ ok: true, patch, world: worldFixture(patches, changes) }))
      return
    }
    if (path.endsWith('/share')) return route.fulfill(json({ worldId: 'world-inventory', shareSlug: SLUG, links: {} }))
    if (path.endsWith('/jobs')) return route.fulfill(json([...meshJobs, ...(worldFixture(patches, changes) as { jobs: unknown[] }).jobs]))
    return route.fulfill(json(worldFixture(patches, changes)))
  })
  // Every scan artifact is missing: a JSON 404, as the artifact routes answer a missing file. The panoptic sidecar is
  // answered as today's generic /scans/:filename route answers a name that is not a .glb.
  await page.route('**/scans/**', (route) => {
    captured.urls.push(route.request().url())
    if (route.request().url().includes('.panoptic-lift.manifest.json')) return route.fulfill(json({ error: 'Only .glb files are served' }, 400))
    return route.fulfill(json({ error: 'Artifact not found' }, 404))
  })
  // No route serves the COLMAP report here: the framework's own text 404.
  await page.route('**/sessions/**', (route) => {
    captured.urls.push(route.request().url())
    return route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' })
  })
  await page.route('**/projects', (route) => route.fulfill(json([])))
  await page.route('**/project-locations', (route) => route.fulfill(json([])))
  await page.route('**/authenticate/**', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' }))
  return captured
}

async function openEditor(page: Page, changes: FixtureChanges = {}): Promise<Captured> {
  const captured = await mockApi(page, changes)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`/viewer.html?world=${SLUG}&token=${TOKEN}`)
  await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
  // The GLB 404s, so the scan settles on its "no geometry" line.
  await expect(page.locator('.scan-status')).toContainText(/No geometry yet/, { timeout: 30_000 })
  expect(errors, errors.join('\n')).toEqual([])
  return captured
}

test.describe('editor inventory fixes with a loaded world', () => {
  test('Show has a switch for what a scan has and says why the others are off', async ({ page }) => {
    await openEditor(page)
    // The missing GLB leaves a placeholder, with Show and none of the other tools.
    await expect(page.locator('#btn-plan')).toBeHidden()
    await page.locator('#show-menu > summary').click()
    await expect(page.locator('#show-menu [data-show="things"]')).toBeEnabled()
    // 40 recorded poses and no frame set: nothing is drawn and Show says so (F-21).
    await expect(page.locator('#show-menu [data-show="path"]')).toBeDisabled()
    await expect(page.locator('#show-why-path')).toHaveText('No scan here kept the path.')
    await expect(page.locator('#show-why-photos')).toHaveText('No scan here kept its photos.')
    // Few scans have LiDAR points or a person recorded in them, so without one they are not in the list.
    for (const key of ['lidar', 'person']) {
      await expect(page.locator(`#show-menu label:has([data-show="${key}"])`)).toBeHidden()
      await expect(page.locator(`#show-why-${key}`)).toBeHidden()
    }
  })


  test('a removed thing is listed under Things and Show it posts visible: true with one token', async ({ page }) => {
    const captured = await openEditor(page)
    await openEditorTab(page, 'things')
    await expect(page.locator('#hidden-objects-section')).toBeVisible()
    const row = page.locator('#hidden-objects-list .ed-row')
    await expect(row).toHaveCount(1)
    // Its scan has no 3D file here, so its id is all that is known of it.
    await expect(row).toContainText('Scan-a/0-chair')
    await expect(row).toContainText('No room set')
    await row.locator('button', { hasText: 'Show' }).click()
    await expect.poll(() => captured.posts.length).toBe(1)
    // With the revision of the log the editor drew (TAM-7): this mocked world gives no patch a revision, so 0.
    expect(captured.posts[0]!.body).toEqual({ scope: 'object', targetId: 'scan-a/0-chair', scanId: 'scan-a', visible: true, baseRevision: 0 })
    expect(new URL(captured.posts[0]!.url).searchParams.getAll('token')).toEqual([TOKEN])
    expect(captured.posts[0]!.authorization).toBeNull()
    // The world the server answers with leaves nothing hidden, so the list goes.
    await expect(page.locator('#hidden-objects-section')).toBeHidden()
  })

  test('the Grounded SAM 2 queue uses the selected scan and the masks link carries no Place token', async ({ page }) => {
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    const prompt = page.locator('#grounded-sam2-prompt')
    await expect(prompt).toBeHidden()
    await page.selectOption('#job-type', 'grounded-sam2')
    await expect(page.locator('#scan-tagged-glb')).toHaveAttribute('href', /\/worlds\/inventory-fixture\/scans\/scan-a\/tagged\.glb/)
    await prompt.fill('monitor, office chair')
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    expect(captured.posts[0]!.body).toMatchObject({ type: 'grounded-sam2', scanId: 'scan-a', payload: { prompt: 'monitor, office chair' } })
    expect(captured.posts[0]!.body.payload).not.toHaveProperty('preferForward')
    expect(captured.posts[0]!.body.payload).not.toHaveProperty('maxFrames')
    await expect(page.getByText('Download latest masks (.json)')).toHaveAttribute('href', /\/sessions\/sess-a\/grounded-sam2\.json$/)
  })

  test('the Grounded SAM 2 forward option is opt-in and limited to indoor masks', async ({ page }) => {
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    const option = page.getByLabel('Prioritize forward views for furniture')
    await expect(option).not.toBeChecked()
    await option.check()
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    expect(captured.posts[0]!.body.payload).toMatchObject({ engine: 'grounded-sam2', preferForward: true, maxFrames: 16 })
  })

  test('the fixed-class model and biological suggestions reach the selected scan job', async ({ page }) => {
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    await page.check('#mask-forward')
    await page.selectOption('#mask-engine', 'rf-detr-seg-nano')
    await expect(page.locator('#mask-forward')).toBeHidden()
    await page.getByRole('checkbox', { name: 'Suggest plant, fungus and animal labels with BioCLIP 2 (unconfirmed)' }).check()
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    expect(captured.posts[0]!.body.payload).not.toHaveProperty('preferForward')
    expect(captured.posts[0]!.body.payload).not.toHaveProperty('maxFrames')
    expect(captured.posts[0]!.body).toMatchObject({ type: 'grounded-sam2', scanId: 'scan-a', payload: { engine: 'rf-detr-seg-nano', bioclip: true } })
  })

  test('the mask picker separates custom names from COCO filters and restores the photo limit', async ({ page }) => {
    // This flow selects by the installed model's exact label. A test server
    // with no weights adds “Needs setup”, covered separately below.
    await page.route('**/capabilities*', route => route.fulfill({
      json: { pipelines: [], maskModelFiles: MASK_ENGINES.map(model => model.id) },
    }))
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', { label: 'Object masks' })
    const picker = page.getByLabel('Segmentation model')
    const prompt = page.locator('#grounded-sam2-prompt')
    const budget = page.getByLabel('Photo limit')
    await expect(picker.locator('option')).toHaveCount(MASK_ENGINES.length)
    await expect(picker).toHaveValue('grounded-sam2')
    await expect(budget).toHaveValue('8')
    await budget.selectOption('4')
    await prompt.fill('desk lamp')
    await page.check('#mask-forward')
    await expect(budget).toBeDisabled()
    await expect(budget).toHaveValue('16')
    await picker.selectOption('room-crosscheck')
    await expect(prompt).toBeHidden()
    await expect(page.locator('#mask-forward')).toBeHidden()
    await expect(page.locator('#mask-model-help')).toContainText('overlapping views with depth')
    await expect(budget).toHaveValue('4')
    for (const model of MASK_ENGINES.filter(m => m.kind === 'coco')) {
      await picker.selectOption({ label: model.label })
      await expect(picker).toHaveValue(model.id)
      await expect(page.locator('#mask-model-help')).toHaveText(model.description)
      await expect(prompt).toHaveValue('')
      await expect(prompt).toHaveAccessibleName(/COCO/)
      await expect(budget).toBeEnabled()
      await expect(budget).toHaveValue('4')
    }
    await picker.selectOption('eomt-small-coco')
    await page.getByRole('button', { name: 'Room surfaces' }).click()
    await expect(prompt).toHaveValue('floor, wall, ceiling')
    await picker.selectOption('rf-detr-seg-small')
    await expect(prompt).toHaveValue('')
    await expect(page.locator('#mask-surfaces')).toBeHidden()
    await page.locator('#mask-room').click()
    await expect(prompt).toHaveValue(/chair, couch, bed/)
    await prompt.fill('chair, cup')
    await picker.selectOption('eomt-small-coco')
    await expect(prompt).toHaveValue('floor, wall, ceiling')
    await picker.selectOption('grounded-sam2')
    await expect(prompt).toHaveValue('desk lamp')
    await expect(budget).toHaveValue('16')
    await picker.selectOption('rf-detr-seg-large')
    await expect(prompt).toHaveValue('chair, cup')
    await page.getByLabel('Min. score').selectOption('0.5')
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    const { payload } = captured.posts[0]!.body
    expect(payload).toMatchObject({ engine: 'rf-detr-seg-large', prompt: 'chair, cup', maxFrames: 4, threshold: 0.5 })
    expect(payload).not.toHaveProperty('preferForward')
    expect(payload).not.toHaveProperty('device')
    await expect(page.locator('.mask-job .job-title').first()).toHaveText('RF-DETR-Seg Large')
  })

  test('field presets preserve separate wide, close-up and custom drafts on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    const list = page.getByLabel('Object list', { exact: true })
    const prompt = page.locator('#grounded-sam2-prompt')
    await expect(list).toHaveValue('custom')
    await expect(list.locator('optgroup[label="Wide views"] option')).toHaveText(['Garden', 'Forest', 'Kitchen', 'PC workspace', 'Workshop'])
    await expect(list.locator('optgroup[label="Close-ups"] option')).toHaveText(['Garden', 'Forest', 'Cooking', 'PC build'])
    await prompt.fill('custom saw')
    await page.check('#mask-forward')
    for (const profile of MASK_PRESETS) {
      await list.selectOption(profile.id)
      await expect(prompt).toHaveValue(profile.prompt)
      await expect(page.locator('#mask-preset-help')).toHaveText(profile.view + ' · ' + profile.guidance)
      await expect(page.locator('#mask-preset-reset')).toBeHidden()
      await expect(page.locator('#mask-forward')).toBeHidden()
      await expect(page.locator('#mask-bioclip')).not.toBeChecked()
      await expect(page.locator('#mask-focus')).toBeChecked()
      await expect(page.locator('#mask-focus-first')).toHaveValue(profile.focusLabels[0])
      await expect(page.locator('#mask-focus-second')).toHaveValue(profile.focusLabels[1] ?? '')
      await expect(page.locator('#mask-species')).toBeDisabled()
      expect(await page.locator('#grounded-sam2-options').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      await prompt.fill(profile.id + ' draft')
      await expect(page.locator('#mask-focus')).toBeHidden()
    }
    await list.selectOption('custom')
    await expect(prompt).toHaveValue('custom saw')
    await expect(page.locator('#mask-forward')).not.toBeChecked()
    await expect(page.locator('#mask-budget')).toHaveValue('8')
    await list.selectOption('garden-wide')
    await expect(prompt).toHaveValue('garden-wide draft')
    await prompt.clear()
    await expect(page.locator('#mask-preset-help')).toContainText('common room objects')
    await page.click('#mask-preset-reset')
    await expect(prompt).toHaveValue('flower, shrub, tree, lawn, garden hose, hedge, fence, swimming pool, house, plant pot')
    await list.selectOption('garden')
    await expect(prompt).toHaveValue('garden draft')
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    const { payload } = captured.posts[0]!.body
    expect(payload).toMatchObject({ engine: 'grounded-sam2', prompt: 'garden draft', bioclip: false })
    for (const key of ['preset', 'preferForward', 'maxFrames', 'focusLabels', 'species']) expect(payload).not.toHaveProperty(key)
  })

  test('focus follows only requested names and keeps custom choices separate on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    const prompt = page.locator('#grounded-sam2-prompt')
    const focus = page.getByRole('checkbox', { name: 'Run a focused pass' })
    const first = page.getByRole('combobox', { name: 'Focus on', exact: true })
    const second = page.getByRole('combobox', { name: 'Also check', exact: true })
    const queue = async () => {
      const index = captured.posts.length
      await page.click('#btn-queue-job')
      await expect.poll(() => captured.posts.length).toBe(index + 1)
      return captured.posts[index]!.body.payload
    }
    await prompt.fill('tree trunk, Tree  trunk')
    await expect(focus).toBeHidden()
    await prompt.fill('fern, twig, stem')
    await expect(focus).not.toBeChecked()
    expect(await queue()).not.toHaveProperty('focusLabels')
    await focus.check()
    await expect(first).toHaveValue('fern')
    await first.selectOption('twig')
    await second.selectOption('stem')
    await expect(second.locator('option')).toHaveText(['None', 'fern', 'stem'])
    await first.selectOption('stem')
    await expect(second).toHaveValue('')
    await expect(second.locator('option')).toHaveText(['None', 'fern', 'twig'])
    expect(await queue()).toMatchObject({ focusLabels: 'stem' })
    await first.selectOption('twig')
    await second.selectOption('stem')
    expect(await queue()).toMatchObject({ focusLabels: 'twig, stem' })
    await page.selectOption('#mask-preset', 'forest-wide')
    await prompt.fill('plant, rock, shrub')
    await expect(first).toHaveValue('rock')
    await expect(second).toHaveValue('')
    expect(await queue()).toMatchObject({ focusLabels: 'rock', prompt: 'plant, rock, shrub' })
    await prompt.fill('plant, leaf, shrub')
    await expect(focus).not.toBeChecked()
    expect(await queue()).not.toHaveProperty('focusLabels')
    await page.click('#mask-preset-reset')
    await expect(focus).toBeChecked()
    await focus.uncheck()
    await page.selectOption('#mask-preset', 'custom')
    await expect(first).toHaveValue('twig')
    await expect(second).toHaveValue('stem')
    await page.selectOption('#mask-preset', 'forest-wide')
    await expect(focus).not.toBeChecked()
    await page.check('#mask-bioclip')
    await page.check('#mask-species')
    await page.uncheck('#mask-bioclip')
    await expect(page.locator('#mask-species')).toBeDisabled()
    await page.check('#mask-bioclip')
    await expect(page.locator('#mask-species')).not.toBeChecked()
    const payload = await queue()
    expect(payload).not.toHaveProperty('focusLabels')
    expect(payload).not.toHaveProperty('species')
  })

  for (const filter of ['', 'SSD, fan']) {
    test('local ONNX exports isolate filters and queue ' + (filter || 'all classes'), async ({ page }) => {
      await page.route('**/capabilities*', route => route.fulfill({ json: { pipelines: [], maskModelFiles: ['yolo26-seg'] } }))
      const captured = await openEditor(page)
      await openScanPanel(page)
      await page.locator('#queue-section > summary').click()
      await page.selectOption('#job-type', 'grounded-sam2')
      await page.selectOption('#mask-preset', 'pc-build')
      const picker = page.getByLabel('Segmentation model')
      const prompt = page.locator('#grounded-sam2-prompt')
      await expect(picker.locator('optgroup[label="Local ONNX exports"] option')).toHaveCount(4)
      await expect(picker.locator('option[value="yolo11-seg"]')).toContainText('Needs setup')
      await expect(picker.locator('option[value="yolo26-seg"]')).not.toContainText('Needs setup')
      for (const model of ['libreyolo26-seg', 'yolo26-seg', 'yolo11-seg', 'yolov8-seg']) {
        await picker.selectOption(model)
        await expect(prompt).toHaveValue('')
        await expect(prompt).toHaveAccessibleName('Exact export class names, separated by commas')
        for (const id of ['mask-preset', 'mask-forward', 'mask-filters', 'mask-focus']) await expect(page.locator('#' + id)).toBeHidden()
        await prompt.fill(model === 'yolo26-seg' ? filter : 'cable')
      }
      await picker.selectOption('yolo26-seg')
      await expect(prompt).toHaveValue(filter)
      await page.click('#btn-queue-job')
      await expect.poll(() => captured.posts.length).toBe(1)
      const { payload } = captured.posts[0]!.body
      expect(payload).toMatchObject({ engine: 'yolo26-seg', bioclip: false })
      if (filter) expect(payload).toHaveProperty('prompt', filter)
      else expect(payload).not.toHaveProperty('prompt')
      expect(payload).not.toHaveProperty('preferForward')
      expect(payload).not.toHaveProperty('focusLabels')
    })
  }

  test('EoMT can segment all classes without a custom prompt on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.route('**/capabilities*', route => route.fulfill({ json: { pipelines: [], maskModelFiles: ['eomt-small-coco'] } }))
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    await expect(page.locator('#mask-engine option[value="rf-detr-seg-small"]')).toContainText('Needs setup')
    await expect(page.locator('#mask-engine option[value="eomt-small-coco"]')).toHaveText('EoMT Small')
    await page.fill('#grounded-sam2-prompt', 'desk lamp')
    await page.selectOption('#mask-engine', 'eomt-small-coco')
    const panel = page.locator('#grounded-sam2-options')
    await expect(panel).toBeVisible()
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    const { payload } = captured.posts[0]!.body
    expect(payload).toMatchObject({ engine: 'eomt-small-coco' })
    for (const key of ['threshold', 'maxFrames', 'prompt', 'preferForward']) expect(payload).not.toHaveProperty(key)
  })

  async function maskPhoto(page: Page) {
    const { jpeg, png } = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 80
      canvas.height = 60
      const ctx = canvas.getContext('2d')!
      ctx.fillRect(0, 0, 80, 60)
      const jpeg = canvas.toDataURL('image/jpeg').split(',')[1]!
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 40, 80, 20)
      return { jpeg, png: canvas.toDataURL('image/png').split(',')[1]! }
    })
    const photo = Buffer.from(jpeg, 'base64')
    const sha256 = createHash('sha256').update(photo).digest('hex')
    return { photo, sha256, png }
  }

  test('verified focused masks show local species suggestions without relabeling or an external lookup', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const captured = await openEditor(page)
    const { photo, sha256, png } = await maskPhoto(page)
    const candidate = { taxonId: 51875, name: 'Trifolium pratense', cosine: 0.779 }
    const species = { status: 'unconfirmed', catalog: 'inat-field-v1', group: 'plant', compared: 186,
      candidates: [candidate, { taxonId: 55745, name: 'Trifolium repens', cosine: 0.716 }] }
    const plant = { label: 'flower', detectorScore: 0.72, maskPng: png, review: ['no-depth'] }
    const frame = {
      file: 'kf-00001.jpg', width: 80, height: 60, sha256,
      instances: [
        { ...plant, focusLabel: 'flower', species },
        { ...plant, recoveredAtScale: 320, focusLabel: 'other', species: { ...species, status: 'confirmed' } },
        { ...plant, species: { ...species, candidates: [{ ...candidate, name: '<img src="bad">' }] } },
        { ...plant, species: { ...species, candidates: [{ ...candidate, taxonId: -1 }] } },
        { ...plant, species: { ...species, catalog: 'other' } },
        { ...plant, species: { ...species, candidates: Array(4).fill(candidate) } },
        { ...plant, speciesSkipped: 'ambiguous' },
        { ...plant, speciesSkipped: 'small-crop' },
        { ...plant, speciesSkipped: 'unsupported' },
        { ...plant, review: ['conflicting-label'], focusLabel: 'flower', speciesSkipped: 'review' },
        { ...plant, recoveredAtScale: 448 },
      ],
    }
    const requests: string[] = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.protocol.startsWith('http') && url.origin !== new URL(page.url()).origin) requests.push(url.hostname)
    })
    await page.route('**/sessions/sess-a/grounded-sam2.json', route => route.fulfill({ json: {
      schemaVersion: 1, engine: 'grounded-sam2', sessionId: 'sess-a', scanId: 'scan-a', objects: [],
      frames: [frame, { ...frame, file: 'kf-00002.jpg' }],
    } }))
    await page.route('**/sessions/sess-a/keyframes/*.jpg', route => route.fulfill({
      body: route.request().url().endsWith('1.jpg') ? photo : Buffer.from('changed'), contentType: 'image/jpeg',
    }))
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    await page.selectOption('#mask-preset', 'garden')
    await page.check('#mask-bioclip')
    const optIn = page.getByRole('checkbox', { name: 'Suggest species from iNaturalist names' })
    await expect(optIn).not.toBeChecked()
    await expect(optIn).toHaveAccessibleDescription(/limited local list/)
    await optIn.check()
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    expect(captured.posts[0]!.body.payload).toMatchObject({
      engine: 'grounded-sam2', bioclip: true, species: true, focusLabels: 'flower, leaf',
    })
    await page.route('**/worlds/*/jobs*', route => route.fulfill({ json: [{
      ...captured.posts[0]!.body, status: 'completed', updatedAt: NOW, jobId: 'masks',
      artifacts: [{ type: 'grounded-sam2-output' }],
    }] }))
    await page.getByRole('button', { name: 'Review latest masks' }).click()
    const dialog = page.getByRole('dialog', { name: /Grounded SAM 2/ })
    const select = dialog.getByLabel('Mask in this photo')
    const note = dialog.locator('.mask-biology')
    const canvas = dialog.locator('canvas')
    await expect(note).toContainText('Unconfirmed species · Trifolium pratense, Trifolium repens.')
    await expect(note).toContainText('186 names from a limited local iNaturalist list')
    await expect(note).not.toContainText('%')
    await expect(canvas).toHaveAccessibleName(/flower · 72% score highlighted/)
    await expect(dialog).toContainText('No depth data for this view · Focused pass for flower')
    await expect(select).not.toContainText('Trifolium')
    for (const index of [1, 2, 3, 4, 5]) {
      await select.selectOption({ index })
      await expect(canvas).toBeVisible()
      await expect(note).toBeHidden()
      await expect(dialog).not.toContainText('Focused pass')
      await expect(dialog.locator('img')).toHaveCount(0)
      await expect(dialog).not.toContainText('second pass')
    }
    for (const [i, message] of ['No clear species match', 'Move closer', 'does not cover', 'Check this mask'].entries()) {
      await select.selectOption({ index: 6 + i })
      await expect(note).toContainText(message)
    }
    await expect(dialog).toContainText('Labels disagree · Focused pass for flower')
    await select.selectOption({ index: 10 })
    await expect(dialog).toContainText('No depth data for this view · Detected on a second pass of the same photo')
    await select.selectOption({ index: 0 })
    await expect(note).toBeVisible()
    await dialog.getByLabel('Source photo').selectOption({ index: 1 })
    await expect(dialog).toContainText('could not be verified')
    await expect(note).toBeHidden()
    await expect(dialog).not.toContainText('Trifolium')
    await expect(dialog).not.toContainText('Focused pass')
    expect(requests).toEqual([])
  })

  test('review 2D masks and unconfirmed BioCLIP suggestions, refusing changed or unrelated evidence', async ({ page }) => {
    const captured = await openEditor(page)
    const { photo, sha256, png } = await maskPhoto(page)
    const plant = { label: 'potted plant', review: ['no-depth'], detectorScore: 0.75, maskPng: png }
    const biology = { group: 'houseplant', status: 'unconfirmed', candidates: [
      { label: 'orchid', cosine: 0.313 }, { label: 'daisy', cosine: 0.216 }, { label: 'sunflower', cosine: 0.147 },
    ] }
    const frame = {
      file: 'kf-00001.jpg', width: 80, height: 60, sha256,
      instances: [
        { label: 'floor-wood', centroidPx: [40, 48], review: ['surface', 'no-depth'], detectorScore: 0.91, maskPng: png },
        { label: 'chair', review: ['no-depth'], detectorScore: 0.8, maskPng: png },
        { ...plant, biology },
        { ...plant, biology: { ...biology, candidates: [{ label: '<img src="bad">', cosine: 0.4 }] } },
        { ...plant, biology: { ...biology, status: 'confirmed' } },
        { ...plant, biologySkipped: 'ambiguous' },
        { ...plant, biologySkipped: 'small-crop' },
        { label: 'bed', review: ['conflicting-label', 'no-depth'], detectorScore: 0.84, maskPng: png },
        { label: 'desk', review: ['no-depth', 'overlapping-same-frame'], detectorScore: 0.59, maskPng: png },
      ],
    }
    const valid = { schemaVersion: 1, engine: 'eomt-small-coco', sessionId: 'sess-a', scanId: 'scan-a',
      objects: [], frames: [frame, { ...frame, file: 'kf-00002.jpg' }] }
    let sidecar = valid
    const requests: string[] = []
    await page.route(/\/sessions\/sess-a\/(grounded-sam2\.json|keyframes\/kf-\d+\.jpg)(\?.*)?$/, route => {
      const url = new URL(route.request().url())
      expect(url.search).toBe('')
      expect(route.request().headers().referer).toBeUndefined()
      requests.push(url.pathname)
      if (url.pathname.endsWith('/grounded-sam2.json')) return route.fulfill({ json: sidecar })
      return route.fulfill({ body: url.pathname.endsWith('1.jpg') ? photo : Buffer.from('changed'), contentType: 'image/jpeg' })
    })
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    await page.selectOption('#mask-engine', 'eomt-small-coco')
    await page.check('#mask-bioclip')
    await page.click('#btn-queue-job')
    await expect.poll(() => captured.posts.length).toBe(1)
    // Keep the completed job in the list after the automatic queue refresh.
    await page.route('**/worlds/*/jobs*', route => route.fulfill({ json: [{
      ...captured.posts[0]!.body, status: 'completed', updatedAt: NOW, jobId: 'masks',
      artifacts: [{ type: 'grounded-sam2-output', url: '/sessions/wrong/grounded-sam2.json' }],
    }] }))
    const review = page.getByRole('button', { name: 'Review latest masks' })
    await expect(review).toBeVisible()
    expect(requests).toEqual([])
    await review.click()
    const dialog = page.getByRole('dialog', { name: /EoMT Small/ })
    const select = dialog.getByLabel('Mask in this photo')
    const canvas = dialog.locator('canvas')
    await expect(dialog).toContainText('Surface mask')
    await expect(canvas).toHaveAccessibleName(/wood floor · 91% score highlighted/)
    // Optional end-to-end run with both verified SlimSAM graphs served by this checkout.
    if (process.env.SCAN_SLIMSAM_TEST === '1') {
      test.setTimeout(120_000)
      await dialog.getByRole('button', { name: /Try local mask/ }).click()
      const preview = dialog.getByLabel(/Local mask preview/)
      await expect(preview).toBeVisible()
      await expect(dialog).toContainText('Tap another point', { timeout: 90_000 })
      await preview.press('ArrowLeft')
      await expect(dialog).toContainText('Press Enter')
      await preview.press('Enter')
      await expect(dialog).toContainText('Tap another point')
      await dialog.getByRole('button', { name: 'Close local mask' }).click()
      await expect(preview).toHaveCount(0)
    }
    const green = (x = 22) => canvas.evaluate((c, x) => (c as HTMLCanvasElement).getContext('2d')!.getImageData(x, 52, 1, 1).data[1], x)
    expect(await green()).toBeGreaterThan(100)
    const compare = dialog.getByRole('slider', { name: 'Mask reveal' })
    await compare.press('Home')
    expect(await green()).toBe(0)
    await compare.press('ArrowRight')
    await expect(canvas).toHaveAccessibleName(/mask revealed on left 1%/)
    expect(await green()).toBe(0)
    await compare.fill('50')
    expect(await green()).toBeGreaterThan(100)
    expect(await green(58)).toBe(0)
    await compare.press('End')
    expect(await green()).toBeGreaterThan(100)
    await dialog.getByText('Hide mask').click()
    expect(await green()).toBe(0)
    await select.selectOption({ index: 1 })
    await expect(dialog).toContainText('No depth data')
    const note = dialog.locator('.mask-biology')
    await expect(note).toBeHidden()
    await select.selectOption({ index: 2 })
    await expect(canvas).toHaveAccessibleName(/potted plant · 75% score highlighted/)
    await expect(note).toHaveText('Unconfirmed BioCLIP suggestions · orchid, daisy, sunflower. Never use these suggestions to decide what to eat.')
    await expect(select.locator('option:checked')).not.toContainText('orchid')
    for (const index of [3, 4]) {
      await select.selectOption({ index })
      await expect(canvas).toBeVisible()
      await expect(note).toBeHidden()
      await expect(dialog.locator('img')).toHaveCount(0)
    }
    await select.selectOption({ index: 5 })
    await expect(note).toContainText('no clear match')
    await select.selectOption({ index: 6 })
    await expect(note).toContainText('closer photo')
    await select.selectOption({ index: 7 })
    await expect(dialog).toContainText('Photo only · Labels disagree')
    await expect(note).toBeHidden()
    await select.selectOption({ index: 2 })
    await expect(note).toBeVisible()
    expect(requests).toEqual(['/sessions/sess-a/grounded-sam2.json', '/sessions/sess-a/keyframes/kf-00001.jpg'])
    const next = dialog.getByRole('button', { name: 'Next flagged mask' })
    await expect(dialog).toContainText('4 flagged')
    await next.click()
    await expect(dialog).toContainText('Flag 1 of 4')
    await expect(canvas).toHaveAccessibleName(/Photo 1 · bed/)
    await expect(compare).toHaveValue('100')
    await next.click()
    await expect(dialog).toContainText('Flag 2 of 4')
    await expect(dialog).toContainText('Possible duplicate in this photo')
    await next.click()
    await expect(dialog).toContainText('Flag 3 of 4')
    await expect(dialog).toContainText('could not be verified')
    await expect(compare).toBeHidden()
    await dialog.getByRole('button', { name: 'Previous flagged mask' }).click()
    await expect(canvas).toHaveAccessibleName(/Photo 1 · desk/)
    await dialog.getByRole('button', { name: 'Previous flagged mask' }).click()
    await expect(canvas).toHaveAccessibleName(/Photo 1 · bed/)
    await expect(canvas).toBeVisible()
    await dialog.getByRole('button', { name: 'Previous flagged mask' }).click()
    await expect(dialog).toContainText('could not be verified')
    await expect(canvas).toBeHidden()
    await expect(note).toBeHidden()
    await expect(dialog).not.toContainText('orchid')
    await dialog.getByText('Close').click()
    for (const invalid of [
      { engine: 'rf-detr-seg-small' }, { scanId: 'other' }, { sessionId: 'other' },
      { frames: [{ ...frame, file: '../untrusted.jpg' }] }, { frames: Array(17).fill(frame) },
    ]) {
      sidecar = { ...valid, ...invalid }
      await review.click()
      await expect(dialog).toContainText('No matching masks')
      await expect(canvas).toBeHidden()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
    // Returning to the cached photo is local. Revisiting an unverified photo retries it.
    expect(requests.filter(p => p.includes('/keyframes/'))).toEqual([
      '/sessions/sess-a/keyframes/kf-00001.jpg',
      '/sessions/sess-a/keyframes/kf-00002.jpg',
      '/sessions/sess-a/keyframes/kf-00002.jpg',
    ])
    sidecar = { ...valid, frames: [{ ...frame, instances: frame.instances.slice(0, 2) }] }
    await review.click()
    await expect(canvas).toBeVisible()
    await expect(dialog.getByRole('navigation', { name: 'Flagged masks' })).toBeHidden()
    await page.keyboard.press('Escape')
  })

  test('MegaDetector omits room prompts and offers a separate wildlife download', async ({ page }) => {
    const captured = await openEditor(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'grounded-sam2')
    const prompt = page.locator('#grounded-sam2-prompt')
    await prompt.fill('chair')
    await page.check('#mask-forward')
    await page.selectOption('#mask-engine', 'megadetector-sam2')
    await expect(page.locator('#mask-forward')).toBeHidden()
    await expect(prompt).toBeDisabled()
    await expect(prompt).toBeHidden()
    await page.click('#btn-queue-job')
    await expect(page.getByText('Download latest animal sightings (.json)')).toHaveAttribute('href', /\/sessions\/sess-a\/megadetector-sam2\.json$/)
    expect(captured.posts[0]!.body.payload).not.toHaveProperty('preferForward')
    expect(captured.posts[0]!.body.payload).not.toHaveProperty('maxFrames')
    expect(captured.posts[0]!.body.payload).toMatchObject({ engine: 'megadetector-sam2' })
    expect(captured.posts[0]!.body.payload).not.toHaveProperty('prompt')
    await page.selectOption('#mask-engine', 'grounded-sam2')
    await expect(prompt).toBeEnabled()
    await expect(prompt).toHaveValue('chair')
  })

  test('generated assets open for review separately and a swapped tag is refused', async ({ page }) => {
    const { reviewMeshFixture } = await import('./support/review-mesh-fixture.ts')
    const captured = await openEditor(page)
    const objectId = 'rgbd-0123456789abcdef01234567'
    await page.route('**/scans/scan-a/mesh-inputs*', route => route.fulfill({json:{
      inputs:[{label:'cup', objectId, views:2, keyframe:'kf-00001.jpg'}], engines:['observed','sam-3d-objects'],
    }}))
    let same = true
    let observed = false
    await page.route('**/scans/scan-a.interactive/*.glb*', async route => route.fulfill({
      contentType:'model/gltf-binary', body: await reviewMeshFixture({ objectId, observed, scanId: same ? 'scan-a' : 'scan-b' })
    }))
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'object-mesh')
    await expect(page.locator('#object-mesh-input')).toHaveValue(objectId)
    await page.selectOption('#object-mesh-engine', 'sam-3d-objects')
    await expect(page.locator('#object-mesh-note')).toContainText('Its size is estimated when photos from two places show it')
    await page.click('#btn-queue-job')
    const review = page.getByRole('button',{ name:'Review object' })
    const dialog = page.getByRole('dialog',{ name:'Review object' })
    await review.click()
    await expect(dialog).toContainText('Generated from one masked photo')
    await expect(dialog).toContainText('about 8 cm wide, 11 cm high and 8 cm deep. It may face another way.')
    await expect(dialog).toContainText('Source frame 1 · 2 supporting views · 93% depth coverage')
    await expect(dialog.locator('canvas')).toBeVisible()
    await dialog.getByLabel('Object style').selectOption('wire')
    await dialog.getByRole('button',{ name:'Close' }).click()
    await expect(dialog).toHaveCount(0)
    same = false
    await review.click()
    await expect(dialog).toContainText('Could not verify')
    await expect(dialog.locator('canvas')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toHaveCount(0)
    expect(captured.posts.length).toBe(1)
    observed = same = true
    await page.selectOption('#object-mesh-engine', 'observed')
    await expect(page.locator('#object-mesh-note')).toContainText('scan coordinates')
    await page.click('#btn-queue-job')
    await review.first().click()
    await expect(dialog).toContainText('Visible surface from one depth view')
    await expect(dialog.locator('canvas')).toBeVisible()
    expect(captured.posts.length).toBe(2)
  })

  test('one object goes to the selected mesh worker and returns a separate GLB', async ({ page }) => {
    const captured = await openEditor(page)
    const objectId = 'rgbd-0123456789abcdef01234567'
    await page.route('**/scans/scan-a/mesh-inputs*', route => route.fulfill({json:{
      inputs:[{label:'cup', objectId, views:2, keyframe:'kf-00001.jpg'}], engines:['observed','trellis2'],
    }}))
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'object-mesh')
    await expect(page.locator('#object-mesh-input')).toHaveValue(objectId)
    await expect(page.locator('#object-mesh-engine')).toHaveValue('observed')
    await expect(page.locator('#object-mesh-engine option')).toHaveCount(2)
    await page.selectOption('#object-mesh-engine', 'trellis2')
    await page.click('#btn-queue-job')
    await expect(page.getByText('Download object GLB')).toHaveAttribute('href', /\/scans\/scan-a\.interactive\/job-123-1234abcd\.glb$/)
    expect(captured.posts[0]!.body).toMatchObject({type:'object-mesh',scanId:'scan-a',payload:{objectId,engine:'trellis2'}})
  })

  test('the page of a scan: the world GLB link, the SenseNova result and what its queue runs on', async ({ page }) => {
    const captured = await openEditor(page)
    await openScanPanel(page)
    await expect(page.locator('#world-export-section')).toBeVisible()
    const href = await page.locator('#world-export-link').getAttribute('href')
    const exportUrl = new URL(href!, 'https://placeholder.invalid')
    expect(exportUrl.pathname).toBe(`/worlds/${SLUG}/export.glb`)
    expect(exportUrl.searchParams.getAll('token')).toEqual([TOKEN])
    await expect(page.locator('#world-export-detail')).toHaveText(`Exported 1 scan and 0 Things to ${SLUG}.world.glb.`)

    await page.locator('#queue-section > summary').click()
    await page.selectOption('#job-type', 'splat-train')
    await expect(page.locator('#job-type-hint')).toHaveText('Runs on the selected scan, Room A.')
    expect(captured.posts).toEqual([])
    // The finished run, never a server path.
    await expect(page.locator('#sensenova-status')).toHaveText(/^SenseNova bbox_detection completed with 2 artifacts\./)
    await expect(page.locator('#sensenova-files')).toHaveText('Output: a.json, b.png.')
    await expect(page.locator('#sensenova-section')).not.toContainText('/srv/out')
  })

  test('a video the server hasn\'t built offers no tagged GLB, which comes once the server has made its GLB', async ({ page }) => {
    const video = { source: 'video-ingest', status: 'processing', sessionId: undefined, layerIndex: [] }
    await openEditor(page, { scan: video })
    await openScanPanel(page)
    const tagged = page.locator('#scan-tagged-glb')
    await expect(tagged).toBeHidden()
    await expect(tagged).not.toHaveAttribute('href')

    // LingBot-Map writes its cloud beside the scan (<name>.lingbot.glb), not the scan's GLB, so the server keeps the
    // scan 'processing' and still answers the tagged GLB with 404.
    const cloud = {
      jobId: 'job-lingbot', worldId: 'world-inventory', type: 'lingbot-map-reconstruct', status: 'completed', scanId: 'scan-a',
      capabilities: [], createdAt: NOW, updatedAt: NOW,
    }
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    const events: { send?: (event: unknown) => void } = {}
    await page.routeWebSocket('**/events', (ws) => { events.send = (event) => ws.send(JSON.stringify(event)) })
    const changes: FixtureChanges = { scan: video, jobs: [cloud] }
    await openEditor(page, changes)
    await openScanPanel(page)
    await expect(tagged).toBeHidden()

    // The COLMAP solve writes the scan's GLB and the server calls the scan ready. The open section offers the file then.
    const solve = { ...cloud, jobId: 'job-colmap', type: 'colmap-poses' }
    changes.scan = { ...video, status: 'ready' }
    changes.jobs = [cloud, solve]
    await expect.poll(() => events.send !== undefined).toBe(true)
    events.send!({ type: 'world-job-update', job: solve })
    await expect(tagged).toBeVisible()
    await expect(tagged).toHaveAttribute('href', /\/worlds\/inventory-fixture\/scans\/scan-a\/tagged\.glb/)
  })

  test('the reconstruction and placed-object panels say "not known" when nothing serves their record', async ({ page }) => {
    const captured = await openEditor(page)
    await openScanPanel(page)
    await expect(page.locator('#quality-verdict')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('#quality-verdict-headline')).toHaveText('Whether the camera tracked through this capture is not known.')
    await expect(page.locator('#panoptic-objects-status')).toContainText('Whether things were placed in this scan is not known.', { timeout: 15_000 })
    // Every request the editor made to the server carried the access token, once. The one exception is the question what a
    // device with no key may do (fetchDeviceAccess, src/viewer/device-link.ts): it asks the Place's share route with no
    // token, whatever key the page holds, so the answer is a keyless device's.
    const toServer = captured.urls.filter((url) => /\/(worlds|scans|sessions)\//.test(new URL(url).pathname))
    expect(toServer.length).toBeGreaterThan(3)
    const keylessProbe = (url: string): boolean => new URL(url).pathname === `/worlds/${SLUG}/share` && new URL(url).searchParams.getAll('token').length === 0
    for (const url of toServer.filter((url) => !keylessProbe(url))) expect(new URL(url).searchParams.getAll('token'), url).toEqual([TOKEN])
  })
})
