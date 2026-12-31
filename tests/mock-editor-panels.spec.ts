/**
 * The editor's left panel in Chromium (docs/factory/30-editor-redesign/0004): the plan and the lists, a room from each of
 * the ways there, the panel open, as the rail and over the view, its edge dragged, a room added, renamed and removed.
 * tests/unit/node/home_panel.test.ts and editor_panels.test.ts have the rules.
 */
import { test, expect, type Page } from '@playwright/test'
import { roomGlb } from './support/room-glb'
import { homeWorld, hoursAgo, openSampleHome, ROOMS, sampleHome, sampleHomeDrawn, WINDOWS } from './support/sample-home'
import { ROOM_COPY } from '../src/ui/fp/room-copy'

test.use({ serviceWorkers: 'block' })

const rows = (page: Page, list = 'rooms') => page.locator(`#${list}-list .ed-row`)
const row = (page: Page, name: string, list = 'rooms') => rows(page, list).filter({ hasText: name }).locator('.ed-row-main')
const head = (page: Page) => page.locator('#home-here h1')
const tabs = (page: Page) => page.locator('#sidebar-tabs [role=tab]:visible')
const button = (page: Page) => page.locator('#btn-panel')
const width = (page: Page, panel: string) => page.locator(panel).evaluate((element) => element.getBoundingClientRect().width)

for (const size of WINDOWS) {
  test.describe(`at ${size.width} x ${size.height}`, () => {
    test.use({ viewport: size })

    test('opens on the plan and the rooms, and goes to a room and back', async ({ page }) => {
      await sampleHome(page)
      await openSampleHome(page)
      await expect(tabs(page)).toHaveText(['Ask', 'Rooms', 'Things', 'Photos', 'Notes'])
      await expect(rows(page)).toHaveCount(5)
      await expect(rows(page).filter({ hasText: 'Living room' })).toContainText('7 things')
      await expect(rows(page).filter({ hasText: 'Bedroom' })).toContainText('Not lined up')
      await expect(rows(page).filter({ hasText: 'Kids room' })).toContainText('No scan yet.')
      await expect(page.locator('#home-plan')).toContainText('Kitchen')

      await row(page, 'Living room').click()
      await expect(head(page)).toHaveText('Living room')
      await expect(tabs(page)).toHaveText(['Ask', 'Things', 'Scans', 'Photos', 'Notes'])
      await expect(row(page, 'Sofa', 'things')).toBeVisible()
      await expect(row(page, 'Fridge', 'things')).toHaveCount(0)
      // The plan, the head and the tabs stay where they are while the list scrolls.
      const at = (await tabs(page).first().boundingBox())!.y
      await page.locator('#sidebar-body').hover()
      await page.mouse.wheel(0, 2000)
      await expect(rows(page, 'things').last()).toBeInViewport()
      expect((await tabs(page).first().boundingBox())!.y).toBe(at)

      await page.locator('#home-here button').first().click()
      await expect(head(page)).toBeHidden()
      await expect(rows(page)).toHaveCount(5)
    })

    test('lists the things of the whole home and a row goes to its room', async ({ page }) => {
      await sampleHome(page)
      await openSampleHome(page)
      await page.locator('#tab-btn-things').click()
      await row(page, 'Fridge', 'things').click()
      await expect(head(page)).toHaveText('Kitchen')
      await expect(page.locator('.label3d.is-picked')).toHaveText('Fridge')
      await expect(page.locator('#things-list .ed-row.is-on')).toHaveText('Fridge')
    })

    test('closes to a rail, opens a list over the view from it and can be kept open again', async ({ page }) => {
      await sampleHome(page)
      await openSampleHome(page)
      const open = await width(page, '#sidebar')
      await expect(button(page)).toHaveText('Hide panel')
      await page.keyboard.press('Control+b')
      await expect(page.locator('#sidebar')).toBeHidden()
      const rail = await width(page, '#home-rail')
      expect(rail).toBeLessThan(open / 3)
      await page.reload()
      await sampleHomeDrawn(page)
      await expect(button(page)).toHaveText('Show panel')

      await page.locator('#home-rail button', { hasText: 'Things' }).click()
      await expect(page.locator('#sidebar')).toHaveClass(/is-over/)
      await expect(page.locator('#tab-things')).toBeVisible()
      await row(page, 'Desk', 'things').click()
      await expect(page.locator('#sidebar'), 'a pick puts it away').toBeHidden()
      await expect(page.locator('#room-here-name')).toHaveText('Living room')
      await page.locator('#home-rail button', { hasText: 'Scans' }).click()
      await expect(page.locator('#sidebar')).toHaveClass(/is-over/)
      await page.locator('#tab-scans .scan-item').first().click()
      await expect(page.locator('#sidebar'), 'and so does a scan').toBeHidden()

      await page.locator('#home-rail button', { hasText: 'Notes' }).click()
      await button(page).click()
      await expect(page.locator('#sidebar')).not.toHaveClass(/is-over/)
      await expect(button(page)).toHaveText('Hide panel')
    })
  })
}

test.describe('in a laptop window', () => {
  test.use({ viewport: { width: 1536, height: 649 } })

  test('the edge drags to another width, and all the way in makes the rail', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    const before = await width(page, '#sidebar')
    const drag = async (to: number): Promise<void> => {
      const grip = (await page.locator('#sidebar-grip').boundingBox())!
      await page.mouse.move(grip.x + grip.width / 2, grip.y + 200)
      await page.mouse.down()
      await page.mouse.move(to, grip.y + 200, { steps: 6 })
      await page.mouse.up()
    }
    await drag(before + 80)
    expect(Math.abs(await width(page, '#sidebar') - before - 80)).toBeLessThan(8)
    await page.reload()
    await sampleHomeDrawn(page)
    expect(Math.abs(await width(page, '#sidebar') - before - 80)).toBeLessThan(8)
    await drag(20)
    await expect(page.locator('#sidebar')).toBeHidden()
    await expect(page.locator('#home-rail')).toBeVisible()
  })

  test('the plan goes to a room, and the rows and the address agree', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    const name = (await page.locator('#home-plan').getByText('Hall', { exact: true }).boundingBox())!
    await page.mouse.click(name.x + name.width / 2, name.y + name.height / 2)
    await expect(head(page)).toHaveText('Hall')
    await expect(page).toHaveURL(/[?&]room=hall(&|$)/)
    // The other three drop back on the plan.
    await expect(page.locator('#home-plan .fp-place-room[opacity="0.6"]')).toHaveCount(3)
  })

  test('a room\'s floor is drawn from the full file once it has taken the preview\'s place', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    // The outlines of the rooms' floors, as the plan draws them.
    const floors = () => page.locator('#home-plan .fp-place-room .fp-floor').evaluateAll((drawn) => drawn.map((floor) => floor.getAttribute('d')).join(' | '))
    await expect.poll(floors).not.toBe('')
    const full = await floors()

    // The server made a quick preview of the Living room, which holds a corner of it. The full file takes a while longer.
    const living = ROOMS.find((room) => room.scanId === 's-living')!
    let send = (): void => {}
    const asked = new Promise<void>((resolve) => { send = resolve })
    await page.route(/\/scans\/s-living\.glb\/manifest$/, (route) => route.fulfill({ json: { artifacts: {
      optimized: { filename: 's-living.full.glb', bytes: 9000, draco: false, quantized: false }, lods: [{ filename: 's-living.lod.glb', bytes: 900, points: 900, voxelM: 0.2 }],
    } } }))
    await page.route(/\/scans\/s-living\.lod\.glb$/, (route) => route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb([], 1.5, 1.5) }))
    await page.route(/\/scans\/s-living\.full\.glb$/, async (route) => {
      await asked
      await route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb(living.things) })
    })
    await page.reload()
    await expect(page.locator('#home-plan .fp-place-room')).toHaveCount(ROOMS.length, { timeout: 30_000 })
    expect(await floors()).not.toBe(full)
    send()
    await expect.poll(floors).toBe(full)
  })

  test('a room is renamed and removed on the place as the server has it', async ({ page }) => {
    const home = await sampleHome(page)
    const puts = () => home.writes.filter((write) => write.method === 'PUT').map((write) => (write.body as { areas: Array<{ areaId: string, name: string }> }).areas)
    await page.route(/\/projects\/home$/, (route) => (route.request().method() === 'PUT' ? route.fulfill({ json: { ...route.request().postDataJSON() as object, revision: 2 } }) : route.fallback()))
    await openSampleHome(page)
    await row(page, 'Kids room').click()
    const more = async (word: string): Promise<void> => {
      await page.locator('#home-here button', { hasText: 'More' }).click()
      await page.locator('#home-more button', { hasText: word }).click()
    }
    await more('Rename')
    await page.locator('dialog[open] input').fill('Play room')
    await page.locator('dialog[open] button', { hasText: 'Save' }).click()
    await expect(head(page)).toHaveText('Play room')
    expect(puts().at(-1)!.find((area) => area.areaId === 'kids')!.name).toBe('Play room')

    await more('Remove')
    await page.locator('dialog[open] button', { hasText: 'Remove' }).click()
    await expect(rows(page)).toHaveCount(4)
    expect(puts().at(-1)!.map((area) => area.areaId)).not.toContain('kids')
  })

  test('a room made from a video offers Download once the server has its 3D file and says when that file is missing', async ({ page }) => {
    // Kids room's one scan is a video. Its LingBot-Map cloud is ready: a layer beside the scan's own 3D file, which the
    // server hasn't made. The server keeps the scan processing and answers the file with 404.
    const video: Record<string, unknown> = {
      scanId: 's-kids', projectId: 'home', areaId: 'kids', filename: 'sess-kids.glb', name: 'Kids room', glbUrl: '/scans/sess-kids.glb',
      source: 'video-ingest', capturedAt: hoursAgo(2), localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], pointCount: 0,
      detectionCount: 0, status: 'processing', layerIndex: [],
    }
    const cloud = { jobId: 'j-kids', worldId: 'w', type: 'lingbot-map-reconstruct', status: 'completed', scanId: 's-kids', capabilities: [], createdAt: hoursAgo(2), updatedAt: hoursAgo(1) }
    await sampleHome(page, { world: { scans: [...homeWorld()['scans'] as unknown[], video], jobs: [cloud] } })
    await page.route(/\/worlds\/project-home\/jobs$/, (route) => route.fulfill({ json: [cloud] }))
    const menu = page.locator('#home-more button')
    const more = async (): Promise<void> => {
      await page.goto('/editor?project=home&mock=editor')
      await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 60_000 })
      await tabs(page).filter({ hasText: 'Rooms' }).click()
      await row(page, 'Kids room').click()
      await expect(head(page)).toHaveText('Kids room')
      await page.locator('#home-here button', { hasText: 'More' }).click()
    }
    await more()
    await expect(menu).toHaveText([ROOM_COPY.rename, ROOM_COPY.scanAgain, ROOM_COPY.removeRoom])

    // The server calls the scan ready, but its file isn't there: Download says the file isn't ready, not that the server
    // can't be reached.
    video['status'] = 'ready'
    await more()
    await expect(menu).toHaveText([ROOM_COPY.rename, ROOM_COPY.scanAgain, ROOM_COPY.download, ROOM_COPY.removeRoom])
    await menu.filter({ hasText: ROOM_COPY.download }).click()
    await expect(page.locator('.fp-toast')).toContainText(ROOM_COPY.fileNotReady)
  })

  test('Add a room adds one by its name and goes to it, and a room\'s Scan has the ways to scan it', async ({ page }) => {
    const home = await sampleHome(page)
    const puts = () => home.writes.filter((write) => write.method === 'PUT').map((write) => (write.body as { areas: Array<{ areaId: string, name: string }> }).areas)
    await page.route(/\/projects\/home$/, (route) => (route.request().method() === 'PUT' ? route.fulfill({ json: { ...route.request().postDataJSON() as object, revision: 2 } }) : route.fallback()))
    await openSampleHome(page)
    await rows(page).filter({ hasText: 'Kids room' }).getByRole('button', { name: /^Scan/ }).click()
    const pop = page.locator('#add-room')
    await expect(pop).toBeVisible()
    await expect(page.locator('#add-room-title')).toHaveText('Scan Kids room')
    await expect(pop.locator('a')).toContainText(['From a video or photos', 'With a headset'])
    // Scan's start page opens on the room, as the phone's link does, so a video sent from there goes into it.
    await expect(page.locator('#scan-place-link')).toHaveAttribute('href', '/?project=home&room=kids')
    await page.keyboard.press('Escape')
    await expect(pop).toBeHidden()

    await page.locator('#btn-add-room').click()
    await page.locator('dialog[open] input').fill('Study')
    await page.locator('dialog[open] button', { hasText: 'Add' }).click()
    await expect(head(page)).toHaveText('Study')
    await expect(page.locator('#home-here')).toContainText('No scan yet.')
    expect(puts().at(-1)!.map((area) => area.name)).toEqual(['Living room', 'Kitchen', 'Hall', 'Bedroom', 'Kids room', 'Study'])
    await page.locator('#home-note button', { hasText: 'Scan' }).click()
    await expect(pop).toBeVisible()
    await expect(page.locator('#add-room-title')).toHaveText('Scan Study')
    const study = puts().at(-1)!.find((area) => area.name === 'Study')!.areaId
    await expect(page.locator('#scan-place-link')).toHaveAttribute('href', `/?project=home&room=${encodeURIComponent(study)}`)
  })
})
