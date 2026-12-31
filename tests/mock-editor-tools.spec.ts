/**
 * The editor's tools over the 3D view and its top bar on a computer (wave 30's 0006): one row with Plan, Measure, Add a
 * thing, Show and Recenter, the strip over it that says what to click next, Find a thing, the line for what the server is
 * making, Help, Account and Share.
 *
 *   VITE_URL=https://localhost:5199 npx playwright test --project=chromium-mock mock-editor-tools
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { closeShow, openShow, showSwitch } from './support/editor-page'
import { homeWorld, hoursAgo, openSampleHome, ROOMS, sampleHome, WINDOWS } from './support/sample-home'

test.use({ serviceWorkers: 'block' })

const tool = (page: Page, name: string): Locator => page.locator('#tool-dock').getByRole('button', { name })
const answers = (page: Page): Locator => page.locator('#find-results [role="option"]')

interface Hooks {
  __editorTest: {
    viewPixelOf(scanId: string, x: number, y: number, z: number): { x: number, y: number } | null
    cutAt(): number | null
    plan(): Array<{ walls: number, floors: number }> | null
  }
  __measureTool: { lastDistanceM: number | null }
}

/** Where a point of a room is drawn, in page pixels. */
const pixelOf = (page: Page, scanId: string, at: readonly number[]): Promise<{ x: number, y: number }> =>
  page.evaluate(([id, [x, y, z]]) => (window as unknown as Hooks).__editorTest.viewPixelOf(id, x!, y!, z!)!, [scanId, at] as const)

/** Waits until the view stands still. */
async function settled(page: Page): Promise<void> {
  let before = ''
  await expect.poll(async () => {
    const now = JSON.stringify([await pixelOf(page, 's-living', [0, 0, 0]), await pixelOf(page, 's-kitchen', [1, 1, 1])].map(({ x, y }) => [Math.round(x), Math.round(y)]))
    const still = now === before
    before = now
    return still
  }, { intervals: [200] }).toBe(true)
}

/** What of `within` a press would not land on: covered, clipped or off the screen. */
const covered = (page: Page, within: string): Promise<string[]> => page.locator(within).evaluate((root) =>
  [...root.querySelectorAll<HTMLElement>('button, summary, a[href], input, select')].flatMap((control) => {
    const box = control.getBoundingClientRect()
    if (box.width === 0 || box.height === 0 || getComputedStyle(control).visibility === 'hidden' || control.closest('details:not([open]) > :not(summary)')) return []
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return hit && (control === hit || control.contains(hit)) ? [] : [control.id || control.textContent!.trim()]
  }))

test.describe('the tools and the top bar', () => {
  test.setTimeout(120_000)

  for (const viewport of WINDOWS) {
    test(`nothing covers a tool or a button of the top bar and Tab reaches each, at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await sampleHome(page, { account: true })
      await openSampleHome(page)
      for (const name of ['Plan', 'Measure', 'Add a thing', 'Recenter']) await expect(tool(page, name)).toBeVisible()
      await expect(page.locator('#show-menu > summary')).toBeVisible()
      for (const strip of [null, '#btn-measure', '#btn-add-object']) {
        if (strip) await page.locator(strip).click()
        expect(await covered(page, '#top-toolbar'), `the top bar with ${strip ?? 'nothing'} on`).toEqual([])
        expect(await covered(page, '#view-dock'), `the tools with ${strip ?? 'nothing'} on`).toEqual([])
      }
      await page.keyboard.press('Escape')

      const reached = new Set<string>()
      await page.locator('#toolbar-project').focus()
      for (let press = 0; press < 120 && !reached.has('btn-reset-camera'); press++) {
        reached.add(await page.evaluate(() => document.activeElement?.id || document.activeElement?.parentElement?.id || ''))
        await page.keyboard.press('Tab')
      }
      for (const id of ['toolbar-project', 'btn-panel', 'find-thing', 'help-menu', 'account-menu', 'btn-share', 'btn-plan', 'btn-measure', 'btn-add-object', 'show-menu', 'btn-reset-camera']) {
        expect([...reached], 'reached with Tab').toContain(id)
      }
    })

    test(`every line of Show can be reached with the wheel at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await sampleHome(page)
      await openSampleHome(page)
      await openShow(page)
      const panel = page.locator('#show-panel')
      const box = (await panel.boundingBox())!
      const bar = (await page.locator('#top-toolbar').boundingBox())!
      expect(box.y, 'it starts under the top bar').toBeGreaterThanOrEqual(bar.y + bar.height)
      await page.mouse.move(box.x + 8, box.y + box.height / 2)
      await page.mouse.wheel(0, 5000)
      await expect(page.locator('#splat-list')).toBeInViewport()
      await page.mouse.wheel(0, -5000)
      await expect(page.locator('[data-look="dots"]')).toBeInViewport({ ratio: 1 })
    })
  }

  test('Plan looks straight down with the ceilings cut off and gives the view back', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await settled(page)
    // The first visit's hint is about turning the view, which Plan doesn't do.
    await expect(page.locator('#strip-hint')).toBeVisible()
    const before = await pixelOf(page, 's-kitchen', [1, 1, 1])
    expect(await page.evaluate(() => (window as unknown as Hooks).__editorTest.cutAt())).toBeNull()

    await tool(page, 'Plan').click()
    await expect(tool(page, 'Plan')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#strip-hint')).toBeHidden()
    await settled(page)
    expect(await page.evaluate(() => (window as unknown as Hooks).__editorTest.cutAt())).toBeGreaterThan(1)
    // A foot and a head of the same spot lie on each other and the rooms keep their places: the Kitchen is right of the Living room.
    const [foot, head] = [await pixelOf(page, 's-living', [0, 0, 0]), await pixelOf(page, 's-living', [0, 1.8, 0])]
    expect(Math.hypot(foot.x - head.x, foot.y - head.y)).toBeLessThan(60)
    const kitchen = await pixelOf(page, 's-kitchen', [0, 0, 0])
    expect(kitchen.x).toBeGreaterThan(foot.x + 50)
    expect(Math.abs(kitchen.y - foot.y)).toBeLessThan(20)

    await tool(page, 'Plan').click()
    await settled(page)
    const after = await pixelOf(page, 's-kitchen', [1, 1, 1])
    expect(Math.hypot(after.x - before.x, after.y - before.y), 'the view it had').toBeLessThan(3)
    expect(await page.evaluate(() => (window as unknown as Hooks).__editorTest.cutAt())).toBeNull()
  })

  test('Measure says what to click, what it measured and steps back with Esc', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#rooms-list .ed-row', { hasText: 'Living room' }).locator('.ed-row-main').click()
    await tool(page, 'Plan').click()
    await settled(page)
    await tool(page, 'Measure').click()
    const say = page.locator('#measure-say')
    await expect(say).toHaveText('Click two points.')
    // Across the sofa, which is 2 m long.
    const [a, b] = [await pixelOf(page, 's-living', [-1.6, 0.9, -1]), await pixelOf(page, 's-living', [0, 0.9, -1])]
    await page.mouse.click(a.x, a.y)
    await expect(say).toHaveText('Click the second point.')
    await page.mouse.click(b.x, b.y)
    await expect(say).toContainText(/^About .*m/)
    const metres = await page.evaluate(() => (window as unknown as Hooks).__measureTool.lastDistanceM)
    expect(metres).toBeGreaterThan(1.4)
    expect(metres).toBeLessThan(1.8)
    // The thing under the click isn't picked while a tool is on.
    await expect(page.locator('#picked-thing')).toBeHidden()

    await page.keyboard.press('Escape')
    await expect(say).toHaveText('Click two points.')
    await page.keyboard.press('Escape')
    await expect(page.locator('#measure-strip')).toBeHidden()
    await expect(tool(page, 'Plan'), 'one step at a time').toHaveAttribute('aria-pressed', 'true')
  })

  test('Add a thing and Measure take turns and Cancel puts the tool away', async ({ page }) => {
    const home = await sampleHome(page)
    await openSampleHome(page)
    await tool(page, 'Add a thing').click()
    await expect(page.locator('#strip-add')).toHaveText(/^Click where it is\.\s*Cancel$/)
    await tool(page, 'Measure').click()
    await expect(page.locator('#strip-add')).toBeHidden()
    await expect(page.locator('#measure-strip')).toBeVisible()
    await tool(page, 'Add a thing').click()
    await expect(page.locator('#measure-strip')).toBeHidden()
    await page.locator('#strip-add-cancel').click()
    await expect(page.locator('#strip-add')).toBeHidden()
    await expect(tool(page, 'Add a thing')).toHaveAttribute('aria-pressed', 'false')
    expect(home.writes).toEqual([])
  })

  test('Show switches what is drawn and says why something can\'t be', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#rooms-list .ed-row', { hasText: 'Living room' }).locator('.ed-row-main').click()
    await openShow(page)
    await expect(page.locator('[data-look="photoReal"]')).toBeDisabled()
    await expect(page.locator('#show-look-say')).toContainText('Photo-real. A scan\'s own panel makes')
    await expect(showSwitch(page, 'path')).toBeDisabled()
    await expect(page.locator('#show-why-path')).toHaveText('No scan here kept the path.')

    // Without its name a thing is a dot.
    const sofa = page.locator('.label3d:visible', { hasText: 'Sofa' })
    await expect(sofa).not.toHaveClass(/label3d-dot/)
    await showSwitch(page, 'names').uncheck()
    await expect(sofa).toHaveClass(/label3d-dot/)
    await showSwitch(page, 'things').uncheck()
    await expect(sofa).toHaveCount(0)
    await showSwitch(page, 'things').check()
    await showSwitch(page, 'names').check()
    await expect(sofa).not.toHaveClass(/label3d-dot/)
    // The things' shapes, the scans' meshes and the line-up marks are drawn until switched off, so More layers counts them.
    await expect(showSwitch(page, 'mesh')).toBeChecked()
    await expect(page.locator('#show-more-on')).toHaveText('3 on')
    await showSwitch(page, 'mesh').uncheck()
    await expect(page.locator('#show-more-on')).toHaveText('2 on')
    // The colour is the dots' own: outlines are in the colour of each kind.
    await expect(page.locator('#show-colour')).toBeHidden()
    await page.locator('[data-look="dots"]').click()
    await expect(page.locator('#show-colour')).toBeVisible()

    await page.selectOption('#show-scans', 'ticked')
    await expect(page.locator('#show-ticks input')).toHaveCount(ROOMS.length)
    await page.locator('#show-ticks label', { hasText: 'Kitchen' }).click()
    await expect(page.locator('#show-ticks label', { hasText: 'Kitchen' }).locator('input')).not.toBeChecked()
    await closeShow(page)
  })

  for (const mode of ['room', 'ticked']) {
    test(`Find reveals a hidden scan with Show set to ${mode} and Home restores the right list`, async ({ page }) => {
      await sampleHome(page)
      await openSampleHome(page)
      const plates = page.locator('#room-plates button')
      await plates.filter({ hasText: 'Living room' }).click()
      await openShow(page)
      await page.selectOption('#show-scans', mode)
      if (mode === 'ticked') {
        for (const name of ['Kitchen', 'Hall']) await page.locator('#show-ticks label', { hasText: name }).click()
      }
      await closeShow(page)
      await expect(plates.filter({ hasText: 'Kitchen' })).toHaveCount(0)
      await page.keyboard.press('/')
      await page.locator('#find-thing').fill('frid')
      await expect(answers(page)).toHaveCount(1)
      await page.keyboard.press('Enter')
      await expect(page.locator('#home-here h1')).toHaveText('Kitchen')
      await expect(page.locator('#picked-title')).toHaveText('Fridge')
      await expect(plates.filter({ hasText: 'Kitchen' })).toHaveCount(1)
      if (mode === 'room') await expect(plates).toHaveCount(1)
      await page.locator('#home-here button').first().click()
      await expect(page.locator('#home-here')).toBeHidden()
      await expect(plates).toHaveCount(mode === 'room' ? ROOMS.length : ROOMS.length - 1)
    })
  }

  test('Find a thing looks in every room and an answer goes there', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await page.keyboard.press('/')
    const box = page.locator('#find-thing')
    await expect(box).toBeFocused()
    await expect(box).toHaveAttribute('placeholder', 'Find a thing in Home')
    await box.fill('la')
    await expect(page.locator('#find-results [role="status"]')).toHaveText('2 things called la')
    await expect(answers(page)).toHaveCount(2)
    await box.fill('frid')
    await expect(answers(page)).toHaveText([/^Fridge\s*Kitchen\. /])
    await page.keyboard.press('Enter')
    await expect(page.locator('#home-here h1')).toHaveText('Kitchen')
    await expect(page.locator('#picked-title')).toHaveText('Fridge')
    await expect(box).toHaveValue('')

    await page.keyboard.press('/')
    await box.fill('drill')
    await expect(page.locator('#find-results')).toHaveText('Nothing called drill in Home. Try another word, or look in another place.')
    await page.keyboard.press('Escape')
    await expect(box).toHaveValue('')
    await expect(page.locator('#find-results')).toBeHidden()
    await expect(page.locator('#picked-title'), 'Esc only emptied the box').toHaveText('Fridge')
  })

  test('the top bar says what the server is making and lists it, with the reason when something didn\'t build', async ({ page }) => {
    const job = (jobId: string, type: string, scanId: string, status: string, over: Record<string, unknown> = {}) =>
      ({ jobId, worldId: 'w', scanId, type, status, createdAt: hoursAgo(1), updatedAt: hoursAgo(1), ...over })
    const world = homeWorld()
    world['jobs'] = [
      job('j-a', 'splat-train', 's-kitchen', 'processing'), job('j-b', 'floor-plan', 's-living', 'completed'),
      job('j-c', 'lingbot-map-reconstruct', 's-hall', 'failed', { error: 'no space left on device' }),
    ]
    await sampleHome(page, { world })
    await page.route('**/worlds/project-home/jobs', (route) => route.fulfill({ json: world['jobs'] }))
    await openSampleHome(page)
    await expect(page.locator('#toolbar-jobs')).toHaveText('Building Kitchen\'s photo-real 3D')
    await page.locator('#toolbar-jobs').click()
    const rows = page.locator('#jobs-list .ed-row')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Building')
    await expect(rows.nth(1)).toContainText('Hall\'s 3D model')
    await expect(rows.nth(1).getByRole('button', { name: /^Try again/ })).toBeVisible()
    await expect(rows.nth(2)).toContainText('Ready')
    await rows.nth(0).locator('.ed-row-main').click()
    await expect(page.locator('#jobs-menu')).toHaveJSProperty('open', false)
    await expect(page.locator('#picked-scan')).toBeVisible()
  })

  test('a walk that sent too few photos is scanned again from the list, not built again from the same photos', async ({ page }) => {
    const world = homeWorld()
    world['jobs'] = [{
      jobId: 'j-c', worldId: 'w', scanId: 's-hall', type: 'lingbot-map-reconstruct', status: 'failed', createdAt: hoursAgo(1), updatedAt: hoursAgo(1),
      error: 'lingbot-map-reconstruct requires RGB keyframe observations, and the server has none for this scan. Scan it again with Camera frames turned on.',
    }]
    let queued = 0
    await sampleHome(page, { world })
    await page.route('**/worlds/project-home/jobs', (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: world['jobs'] })
      queued += 1
      return route.fulfill({ status: 201, json: {} })
    })
    await openSampleHome(page)
    await page.locator('#toolbar-jobs').click()
    const row = page.locator('#jobs-list .ed-row')
    await expect(row).toContainText('The walk sent too few photos for 3D.')
    await expect(row.getByRole('button', { name: /^Try again/ })).toHaveCount(0)
    await row.getByRole('button', { name: 'Scan again, Hall\'s 3D model' }).click()
    await expect(page.locator('#jobs-menu')).toHaveJSProperty('open', false)
    await expect(page.locator('#add-room-title')).toHaveText('Scan Hall')
    expect(queued).toBe(0)
  })

  test('after Scan again the new walk\'s 3D model takes the old walk\'s failure off the top bar', async ({ page }) => {
    const world = homeWorld()
    const scans = world['scans'] as Array<Record<string, unknown>>
    const hall = scans.find((scan) => scan['scanId'] === 's-hall')!
    scans.push({ ...hall, scanId: 's-hall-again', name: 'Hall again', capturedAt: hoursAgo(1) })
    world['jobs'] = [{
      jobId: 'j-old', worldId: 'w', scanId: 's-hall', type: 'lingbot-map-reconstruct', status: 'failed', createdAt: hoursAgo(3), updatedAt: hoursAgo(3),
      error: 'lingbot-map-reconstruct requires RGB keyframe observations, and the server has none for this scan. Scan it again with Camera frames turned on.',
    }, {
      jobId: 'j-new', worldId: 'w', scanId: 's-hall-again', type: 'lingbot-map-reconstruct', status: 'completed', createdAt: hoursAgo(0.5), updatedAt: hoursAgo(0.5),
    }]
    await sampleHome(page, { world })
    await page.route('**/worlds/project-home/jobs', (route) => route.fulfill({ json: world['jobs'] }))
    await openSampleHome(page)
    // The list has the new walk's row alone, so nothing over it says the old walk didn't build.
    await expect(page.locator('#jobs-list .ed-row')).toHaveCount(1)
    await expect(page.locator('#jobs-list .ed-row')).toHaveAttribute('data-job', 'j-new')
    await expect(page.locator('#jobs-menu')).toBeHidden()
  })

  test('with nothing being made there is no such line and no Save or Undo with nothing changed', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    // Nor an Account, on a server without sign-in.
    for (const id of ['#jobs-menu', '#btn-save-changes', '#edit-undo-btn', '#account-menu']) await expect(page.locator(id)).toBeHidden()
  })

  test('Share gives a link for looking, commenting or editing', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const links = { viewer: 'https://scan.example/v', commenter: 'https://scan.example/c', editor: 'https://scan.example/e' }
    await sampleHome(page, { share: { status: 200, json: { role: 'editor', worldId: 'w', shareSlug: 'project-home', links } } })
    await openSampleHome(page)
    await page.locator('#btn-share').click()
    const sheet = page.getByRole('dialog', { name: 'Share Home' })
    await expect(sheet.getByRole('radio')).toHaveText(['Can look', 'Can comment', 'Can edit'])
    await expect(sheet.getByRole('radio', { name: 'Can look' })).toHaveAttribute('aria-checked', 'true')
    await sheet.getByRole('radio', { name: 'Can comment' }).click()
    await sheet.getByRole('button', { name: 'Copy link' }).click()
    await expect(page.locator('.fp-toast')).toHaveText('Link copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(links.commenter)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(page).toHaveURL(/\/editor\?project=home/)
  })

  test('Help has the mouse and the keys and no key to the colours', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#help-menu > summary').click()
    const help = page.locator('#help-menu .ed-menu')
    for (const words of ['Drag with the right button', 'Find a thing', 'Hide or show the panel', 'Move a thing 10 cm']) await expect(help).toContainText(words)
    await page.keyboard.press('Escape')
    await expect(page.locator('#help-menu')).toHaveJSProperty('open', false)
  })

  test('the server not answering is said over the tools, with a way to try again', async ({ page }) => {
    await sampleHome(page)
    // Simulate a disconnected stream even when Vite has a live API behind its proxy.
    // The editor checks /health after a socket closes.
    await page.routeWebSocket('**/events', (socket) => socket.close())
    let down = false
    await page.route('**/health', (route) => (down ? route.abort() : route.fulfill({ json: { ok: true } })))
    await openSampleHome(page)
    await expect(page.locator('#strip-trouble')).toBeHidden()
    down = true
    await expect(page.locator('#strip-trouble')).toContainText('isn\'t answering. What you change is saved when it\'s back, so keep this page open.', { timeout: 15_000 })
    down = false
    await page.locator('#strip-again').click()
    await expect(page.locator('#strip-trouble')).toBeHidden()
  })
})


test('a partial Plan measurement cannot be finished with a 3D point', async ({ page }) => {
  await sampleHome(page)
  await openSampleHome(page)
  await page.locator('#rooms-list .ed-row', { hasText: 'Living room' }).locator('.ed-row-main').click()
  await tool(page, 'Plan').click()
  await settled(page)
  await tool(page, 'Measure').click()
  const point = await pixelOf(page, 's-living', [-1.6, 0.9, -1])
  await page.mouse.click(point.x, point.y)
  await expect(page.locator('#measure-say')).toHaveText('Click the second point.')
  await tool(page, 'Plan').click()
  await expect(page.locator('#measure-say')).toHaveText('Click two points.')
})
