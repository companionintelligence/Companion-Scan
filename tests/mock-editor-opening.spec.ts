/**
 * A place opening in the editor (docs/factory/31-editor-opening/0001). The first paint is the finished layout from HTML and
 * CSS alone, with bars where the place's words will be. The view then names the place and ticks off each room as its first
 * file is drawn. It opens when every room is in or has failed. A room that didn't open says so on its row, over the tools and
 * in what search answers; none at all is a box in the view with Try again and Details.
 *
 *   VITE_URL=https://localhost:5231 npx playwright test --project=chromium-mock mock-editor-opening
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { homePlace, homeWorld, ROOMS, sampleHome, sampleHomeDrawn, WINDOWS } from './support/sample-home'
import { roomGlb } from './support/room-glb'
import { openEditorTab, openPlaceSettings, openRoom, unfold } from './support/editor-page'

test.use({ serviceWorkers: 'block' })

const PHONE = { width: 390, height: 844 }
const GLB = /\/scans\/(s-[a-z]+)\.glb$/

/** The page as HTML and CSS draw it: the editor's own script never runs. editor-start.js, in the head, still does. */
async function firstPaint(page: Page): Promise<void> {
  // An empty module leaves the first paint alone. A broken download would run the editor's startup recovery.
  await page.route(/\/src\/viewer\/viewer\.ts/, (route) => route.fulfill({ contentType: 'text/javascript', body: '' }))
  await page.goto('/editor?project=home&mock=editor')
  await expect(page.locator('#sidebar')).toBeAttached()
}

/** Holds a room's file back until `let go` is called, or answers it with a failure. */
async function holdRoom(page: Page, scanId: string): Promise<() => void> {
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route((url) => GLB.exec(url.pathname)?.[1] === scanId, async (route: Route) => {
    await held
    await route.fallback()
  })
  return release
}

async function failRooms(page: Page, scanIds: readonly string[]): Promise<void> {
  await page.route((url) => scanIds.includes(GLB.exec(url.pathname)?.[1] ?? ''), (route) => route.fulfill({ status: 500, body: 'no' }))
}

const box = async (page: Page, selector: string) => {
  const rect = await page.locator(selector).boundingBox()
  return rect && { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
}
/** What must not move. A phone's search is as wide as the place's name leaves it, so there it is the bar and the view. */
const layout = (phone: boolean) => (phone ? ['#top-toolbar', '#sidebar', '#viewport'] : ['#top-toolbar', '#sidebar', '#find-box', '#viewport'])

test.describe('a place opening', () => {
  test.setTimeout(120_000)

  for (const viewport of [...WINDOWS, PHONE]) {
    test.describe(`in a ${viewport.width} x ${viewport.height} window`, () => {
      test.use({ viewport })

      test('the first paint is the finished layout, and nothing moves when the editor takes it over', async ({ page }) => {
        await sampleHome(page)
        await firstPaint(page)
        const phone = viewport.width <= 720
        await expect(page.locator('body')).toHaveClass(/\bis-opening\b/)
        await expect(page.locator('#loading-overlay .spinner')).toBeVisible()
        await expect(page.locator('#loading-text')).toBeHidden()
        await expect(page.locator('#find-thing')).toBeDisabled()
        await expect(page.locator('#viewer-placeholder')).toBeHidden()
        // The old words are gone from the page, and every icon is drawn.
        await expect(page.locator('body')).not.toContainText('Loading world')
        await expect(page.locator('i[data-icon]')).toHaveCount(0)
        if (phone) {
          await expect(page.locator('html')).not.toHaveAttribute('data-left', 'open')
        } else {
          await expect(page.locator('#toolbar-project-name .ed-wait')).toBeVisible()
          await expect(page.locator('#rooms-list .ed-wait')).toHaveCount(8)
          await expect(page.locator('#rooms-list')).toHaveAttribute('aria-busy', 'true')
          await expect(page.locator('#home-rail [data-rail]')).toHaveCount(4)
        }
        const painted = await Promise.all(layout(phone).map((selector) => box(page, selector)))

        // The same page with its script: the panel, the bar and the view stay where they were painted.
        await page.unroute(/\/src\/viewer\/viewer\.ts/)
        const release = await holdRoom(page, 's-bedroom')
        await page.reload()
        await expect(page.locator('#loading-text')).toContainText('Opening Home in 3D.')
        expect(await Promise.all(layout(phone).map((selector) => box(page, selector)))).toEqual(painted)
        release()
        await sampleHomeDrawn(page)
        await expect(page.locator('html')).not.toHaveAttribute('data-left')
      })
    })
  }

  test.describe('in a 1536 x 649 window', () => {
    test.use({ viewport: WINDOWS[1] })

    test('the view names the place and ticks off each room, and the place opens once the last is in', async ({ page }) => {
      await sampleHome(page)
      const release = await holdRoom(page, 's-bedroom')
      await page.goto('/editor?project=home&mock=editor')
      // Wait for the place metadata. The held bedroom keeps the opening state observable.
      await page.locator('#rooms-list [data-room="bedroom"] .ed-row-main').waitFor({ state: 'attached' })
      await expect(page.locator('#loading-text')).toHaveText('Opening Home in 3D. 4 rooms.')
      const chips = page.locator('#opening-rooms .ed-room-chip')
      await expect(chips).toHaveText(ROOMS.map((room) => room.name))
      await expect(page.locator('#opening-rooms .ed-room-chip.is-in')).toHaveText(['Living room', 'Kitchen', 'Hall'])
      // The room on its way keeps its name in the list and waits for its second line. Search and the tools wait too.
      const bedroom = page.locator('#rooms-list .ed-row[data-room="bedroom"]')
      await expect(bedroom.locator('.ed-wait.ed-row-sub')).toBeVisible()
      // A real press can span this redraw. Check the same node, not a locator that finds a replacement.
      const roomButton = await bedroom.locator('button.ed-row-main').elementHandle()
      await expect(page.locator('#rooms-list .ed-row[data-room="kitchen"] .ed-row-sub')).not.toHaveClass(/ed-wait/)
      await expect(page.locator('#rooms-list')).toHaveAttribute('aria-busy', 'true')
      await expect(page.locator('#find-thing')).toBeDisabled()
      await expect(page.locator('#tool-dock')).toHaveAttribute('inert', '')
      await expect(page.locator('#account-menu')).toBeHidden()
      // Names, the room plates and the compass come with the open view.
      await expect(page.locator('.label3d:visible')).toHaveCount(0)
      await expect(page.locator('#room-plates')).toBeHidden()
      await expect(page.locator('#world-hud')).toBeHidden()
      release()
      await sampleHomeDrawn(page)
      await expect(page.locator('body')).not.toHaveClass(/\bis-opening\b/)
      await expect(page.locator('#find-thing')).toBeEnabled()
      await expect(page.locator('#tool-dock')).not.toHaveAttribute('inert', '')
      await expect(page.locator('#rooms-list')).not.toHaveAttribute('aria-busy', 'true')
      await expect(page.locator('#rooms-list .ed-wait')).toHaveCount(0)
      expect(await roomButton?.evaluate(el => el.isConnected), 'loading room updates keep the press target attached').toBe(true)
      await expect(page.locator('#strip-rooms')).toBeHidden()
    })

    test('a room opened while its scan is on its way is still open once the place is, whatever room the address names', async ({ page }) => {
      await sampleHome(page)
      const bedroom = await holdRoom(page, 's-bedroom')
      await page.goto('/editor?project=home&mock=editor')
      await openRoom(page, 'Bedroom')
      const here = page.locator('#home-here h1')
      await expect(here).toHaveText('Bedroom')
      await expect(page.locator('body')).toHaveClass(/\bis-opening\b/)
      bedroom()
      await sampleHomeDrawn(page)
      await expect(here).toHaveText('Bedroom')
      await expect(page).toHaveURL(/[?&]room=bedroom(&|$)/)
      // Its scan is the one picked, not the newest of the place.
      await openEditorTab(page, 'scans')
      await expect(page.locator('.scan-item.active')).toHaveAttribute('data-filename', 's-bedroom.glb')

      // A reload opens on the Bedroom, which the address names, unless another room is opened before the scans are in.
      const hall = await holdRoom(page, 's-hall')
      await page.reload()
      await openRoom(page, 'Kitchen')
      await expect(page.locator('body')).toHaveClass(/\bis-opening\b/)
      hall()
      await sampleHomeDrawn(page)
      await expect(here).toHaveText('Kitchen')
    })

    test('Place settings opened while a scan is on its way are still open once the place is', async ({ page }) => {
      await sampleHome(page)
      const bedroom = await holdRoom(page, 's-bedroom')
      await page.goto('/editor?project=home&mock=editor')
      await page.locator('#rooms-list [data-room="bedroom"] .ed-row-main').waitFor({ state: 'attached' })
      await openPlaceSettings(page)
      await expect(page.locator('body')).toHaveClass(/\bis-opening\b/)
      bedroom()
      await sampleHomeDrawn(page)
      await expect(page.locator('#picked-place')).toBeVisible()
    })

    test("a room that didn't open says so on its row, over the tools and in search, and Try again brings it", async ({ page }) => {
      // A place whose things matching hasn't met: search knows only what the rooms that opened hold.
      await sampleHome(page, { world: { things: [], thingObservations: [] } })
      let failing = true
      await page.route((url) => GLB.exec(url.pathname)?.[1] === 's-bedroom', (route) => (failing ? route.fulfill({ status: 500, body: 'no' }) : route.fallback()))
      await page.goto('/editor?project=home&mock=editor')
      await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 60_000 })
      await expect(page.locator('#rooms-list .ed-row[data-room="bedroom"] .ed-row-sub.is-error')).toHaveText("Didn't open in 3D.")
      const strip = page.locator('#strip-rooms')
      await expect(strip).toBeVisible()
      await expect(strip).toContainText("Bedroom didn't open in 3D.")
      await expect(page.locator('#strip-hint')).toBeHidden()
      await expect(page.locator('#viewer-placeholder')).toBeHidden()
      await page.locator('#find-thing').fill('sofa')
      await expect(page.locator('#find-results .ed-say')).toHaveText("1 thing called sofa in the rooms that opened. Bedroom didn't open in 3D.")
      await page.locator('#find-thing').fill('')

      failing = false
      await strip.getByRole('button', { name: 'Try again' }).click()
      await expect(strip).toBeHidden({ timeout: 30_000 })
      await expect(page.locator('#rooms-list .ed-row[data-room="bedroom"] .ed-row-sub')).not.toHaveClass(/is-error|ed-wait/)
      await page.locator('#find-thing').fill('sofa')
      await expect(page.locator('#find-results .ed-say')).toHaveText('1 thing called sofa')
    })

    test('a room still being built is no room that failed: its row says what it waits for and nothing asks to try again', async ({ page }) => {
      // The Bedroom's scan was taken in but its 3D file isn't made yet, so the server answers 404 for it.
      const scans = (homeWorld()['scans'] as Array<Record<string, unknown>>).map((scan) => (scan['scanId'] === 's-bedroom' ? { ...scan, status: 'processing' } : scan))
      await sampleHome(page, { world: { scans } })
      await page.route((url) => GLB.exec(url.pathname)?.[1] === 's-bedroom', (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }))
      await page.goto('/editor?project=home&mock=editor')
      await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 60_000 })
      await expect(page.locator('#rooms-list .ed-row[data-room="bedroom"]')).not.toContainText("Didn't open in 3D.")
      await expect(page.locator('#strip-rooms')).toBeHidden()
      await expect(page.locator('#viewer-placeholder')).toBeHidden()
      await page.locator('#find-thing').fill('bed')
      await expect(page.locator('#find-results [role="status"]')).not.toContainText("didn't open")
    })

    test('a place none of whose rooms is built yet keeps the words it had: nothing failed', async ({ page }) => {
      await sampleHome(page)
      await page.route((url) => GLB.test(url.pathname), (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }))
      await page.goto('/editor?project=home&mock=editor')
      const view = page.locator('#viewer-placeholder')
      await expect(view).toBeVisible({ timeout: 60_000 })
      await expect(view).toContainText('Nothing could be drawn')
      await expect(view).not.toHaveClass(/is-failed/)
      await expect(page.locator('#strip-rooms')).toBeHidden()
    })

    test('a thing moved on the preview stays moved when the full file takes over: Done saves it', async ({ page }) => {
      const home = await sampleHome(page)
      // The Living room has a quick preview with its things in. The full file waits until the sofa has been moved.
      const living = ROOMS.find((room) => room.scanId === 's-living')!
      let send = (): void => {}
      const asked = new Promise<void>((resolve) => { send = resolve })
      await page.route(/\/scans\/s-living\.glb\/manifest$/, (route) => route.fulfill({ json: { artifacts: {
        optimized: { filename: 's-living.full.glb', bytes: 9000, draco: false, quantized: false }, lods: [{ filename: 's-living.lod.glb', bytes: 900, points: 900, voxelM: 0.2 }],
      } } }))
      await page.route(/\/scans\/s-living\.lod\.glb$/, (route) => route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb(living.things, 1.5, 1.5) }))
      await page.route(/\/scans\/s-living\.full\.glb$/, async (route) => {
        await asked
        await route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb(living.things) })
      })
      await page.goto('/editor?project=home&mock=editor')
      await sampleHomeDrawn(page)
      const floors = () => page.locator('#home-plan .fp-place-room .fp-floor').evaluateAll((drawn) => drawn.map((floor) => floor.getAttribute('d')).join(' | '))
      const onPreview = await floors()

      await page.locator('#find-thing').fill('sofa')
      await page.locator('#find-results [role="option"]').first().click()
      await page.click('#thing-by-numbers')
      await unfold(page, '#picked-move', ['move-more'])
      await page.fill('#xf-position-x', '0.5')
      await page.press('#xf-position-x', 'Enter')

      send()
      // The full file is in once the plan draws another outline of the room's floor than the preview's.
      await expect.poll(floors, { timeout: 30_000 }).not.toBe(onPreview)
      await expect(page.locator('#xf-position-x')).toHaveValue('0.5')
      await page.click('#move-done')
      const saved = () => home.writes.filter((write) => write.method === 'POST' && JSON.stringify(write.body).includes('sofa'))
      await expect.poll(() => saved().length, { timeout: 15_000 }).toBe(1)
      expect((saved()[0]!.body as { transform: { position: { x: number } } }).transform.position.x).toBeCloseTo(0.5, 6)
    })

    test('a place keeps its things on record, so search still finds those of a room that did not open', async ({ page }) => {
      await sampleHome(page)
      await failRooms(page, ['s-bedroom'])
      await page.goto('/editor?project=home&mock=editor')
      await expect(page.locator('#strip-rooms')).toBeVisible({ timeout: 60_000 })
      await page.locator('#find-thing').fill('bed')
      await expect(page.locator('#find-results .ed-say')).toHaveText('1 thing called bed')
    })

    test('a place none of whose rooms came says so in the view, with Try again and what each file got back', async ({ page }) => {
      await sampleHome(page)
      await failRooms(page, ROOMS.map((room) => room.scanId))
      await page.goto('/editor?project=home&mock=editor')
      const placeholder = page.locator('#viewer-placeholder')
      await expect(placeholder).toBeVisible({ timeout: 60_000 })
      await expect(placeholder).toHaveClass(/\bis-failed\b/)
      await expect(placeholder).toHaveAttribute('role', 'alert')
      await expect(page.locator('#viewer-placeholder-text')).toHaveText("Home didn't open in 3D.")
      await expect(page.locator('#viewer-placeholder-hint')).toHaveText('None of its 4 rooms arrived.')
      await expect(page.locator('#loading-overlay')).toBeHidden()
      await expect(page.locator('#strip-rooms')).toBeHidden()
      const details = placeholder.getByRole('button', { name: 'Details' })
      await expect(details).toHaveAttribute('aria-expanded', 'false')
      await details.click()
      await expect(details).toHaveAttribute('aria-expanded', 'true')
      await expect(page.locator('#placeholder-detail li')).toHaveText(ROOMS.map((room) => `${room.name}: the server answered 500.`))
      await expect(placeholder.getByRole('button', { name: 'Try again' })).toBeVisible()
      await expect(page.locator('#home-plan .fp-empty, #home-plan svg')).toHaveCount(0)
    })

    test('a place picked while another is open is named at once, and nothing of the one left stays listed', async ({ page }) => {
      await sampleHome(page)
      const cabin = { projectId: 'cabin', name: 'Lake cabin', floors: [], createdAt: 1, updatedAt: 1, revision: 1, areas: [{ areaId: 'loft', name: 'Loft', kind: 'room' }] }
      const home = { projectId: 'home', name: 'Home', lat: null, lng: null, address: null, capturedAt: new Date().toISOString(), scanCount: ROOMS.length }
      await page.route(/\/project-locations$/, (route) => route.fulfill({ json: [home, { ...home, projectId: 'cabin', name: 'Lake cabin', scanCount: 0 }] }))
      let letGo: () => void = () => {}
      const held = new Promise<void>((resolve) => { letGo = resolve })
      await page.route(/\/(projects\/cabin\/world|worlds\/project-cabin)$/, async (route) => {
        await held
        await route.fulfill({ json: { worldId: 'w2', projectId: 'cabin', name: 'Lake cabin', shareSlug: 'project-cabin', scans: [], things: [], thingObservations: [], members: [], comments: [], jobs: [], editPatches: [], patchRevision: 0 } })
      })
      await page.route(/\/projects$/, (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [homePlace(), cabin] }) : route.fallback()))
      await page.goto('/editor?project=home&mock=editor')
      await sampleHomeDrawn(page)
      await page.locator('#toolbar-project').click()
      await page.locator('#place-menu [data-place]').filter({ hasText: 'Lake cabin' }).click()
      await expect(page.locator('#toolbar-project-name')).toHaveText('Lake cabin')
      await expect(page.locator('#loading-text')).toHaveText('Opening Lake cabin in 3D.')
      await expect(page.locator('#rooms-list .ed-row[data-room]')).toHaveCount(0)
      await expect(page.locator('#rooms-list .ed-wait')).toHaveCount(8)
      await expect(page.locator('#find-thing')).toBeDisabled()
      letGo()
      await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 30_000 })
      await expect(page.locator('#rooms-list .ed-row[data-room]')).toHaveText([/Loft/])
    })

    test('with reduced motion nothing sweeps or spins', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await sampleHome(page)
      await firstPaint(page)
      const moving = await page.evaluate(() => [...document.querySelectorAll('.ed-wait, .spinner')].map((el) => getComputedStyle(el).animationName))
      expect(moving.length).toBeGreaterThan(0)
      expect(new Set(moving)).toEqual(new Set(['none']))
    })
  })

  test('the phone pages over the editor say it their own way, and never wait on the editor opening', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await sampleHome(page)
    // A phone's 3D view of a room (room-view-model.ts roomViewWanted) on the same page.
    await page.goto('/editor?project=home&scan=s-kitchen')
    await expect(page.locator('body')).not.toHaveClass(/\bis-opening\b/, { timeout: 30_000 })
    await expect(page.locator('#find-thing')).toBeEnabled()
    await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 60_000 })
  })
})
