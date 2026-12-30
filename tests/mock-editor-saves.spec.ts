/**
 * The editor's edits save themselves (wave 30's 0009): a field when it is left, with Undo for each. What doesn't reach the
 * server is sent again until it does.
 *
 *   VITE_URL=https://localhost:5199 npx playwright test --project=chromium-mock mock-editor-saves
 */
import { test, expect, type Page } from '@playwright/test'
import type { EditPatch, TransformPatch, WorldProject } from '../src/world/types'
import { planObjectRevert } from '../src/world/object-revert'
import { openPlaceSettings, openScanPanel, openShow, openThingPanel, unfold } from './support/editor-page'
import { homePlace, homeWorld, openSampleHome, sampleHome, WINDOWS } from './support/sample-home'

test.use({ serviceWorkers: 'block' })
test.describe.configure({ timeout: 120_000 })

interface Server {
  world: WorldProject
  delayReply?: (world: WorldProject) => Promise<WorldProject>
  /** Each edit of a thing it was sent, also one it didn't take. */
  posts: Array<Partial<EditPatch>>
  details: Record<'name' | 'notes', string | null> & { revision: number }
  place(): Record<string, unknown>
  /** It answers no edit while this is set, or with this status. */
  says: 'ok' | 'nothing' | number
}

/** The sample home on a server that keeps what it is sent, undoes it as the Scan server does and can stop answering. */
async function homeThatKeeps(page: Page): Promise<Server> {
  await sampleHome(page)
  let place = homePlace()
  const server: Server = {
    world: homeWorld() as unknown as WorldProject,
    posts: [],
    details: { name: 'Living room scan', notes: null, revision: 0 },
    place: () => place,
    says: 'ok',
  }
  const { world } = server
  const keep = (patch: Partial<EditPatch>): EditPatch => {
    world.patchRevision = (world.patchRevision ?? 0) + 1
    const kept = { ...patch, patchId: `p-${world.patchRevision}`, revision: world.patchRevision, createdAt: new Date().toISOString() } as unknown as EditPatch
    world.editPatches.push(kept)
    return kept
  }
  // Saving a field refreshes the active project. Do not serve a second, unedited
  // copy of Home when that read races with the panel redraw.
  await page.route(/\/(?:worlds\/project-home|projects\/home\/world)(\?|$)/, (route) => route.fulfill({ json: world }))
  await page.route(/\/worlds\/project-home\/patches(\?|$)/, async (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: world.editPatches })
    const body = route.request().postDataJSON() as Partial<EditPatch>
    server.posts.push(body)
    if (server.says === 'nothing') return route.abort('connectionrefused')
    if (typeof server.says === 'number') return route.fulfill({ status: server.says, json: { error: 'no' } })
    const patch = keep(body)
    return route.fulfill({ json: { ok: true, patch, world: server.delayReply ? await server.delayReply(world) : world } })
  })
  await page.route(/\/worlds\/project-home\/patches\/revert(\?|$)/, (route) => {
    const plan = planObjectRevert(world, route.request().postDataJSON() as { patchId: string, transform?: TransformPatch })
    if (!plan.ok) return route.fulfill({ status: plan.status, json: { error: plan.message } })
    return route.fulfill({ json: { ok: true, patch: keep(plan.patch), world } })
  })
  await page.route(/\/worlds\/project-home\/scans\/s-living\/details(\?|$)/, (route) => {
    const answer = () => ({ scanId: 's-living', filename: 's-living.glb', ...server.details })
    if (route.request().method() === 'GET') return route.fulfill({ json: answer() })
    const { expectedRevision, ...change } = route.request().postDataJSON() as { expectedRevision: number, name?: string, notes?: string | null }
    if (expectedRevision !== server.details.revision) return route.fulfill({ status: 409, json: { error: 'changed', current: answer() } })
    Object.assign(server.details, change, { revision: server.details.revision + 1 })
    const scan = world.scans.find((one) => one.scanId === 's-living')!
    scan.name = server.details.name!
    if (server.details.notes) scan.notes = server.details.notes
    else delete scan.notes
    return route.fulfill({ json: answer() })
  })
  await page.route(/\/projects\/home(\?|$)/, (route) => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: place })
    const { expectedUpdatedAt: _expected, ...body } = route.request().postDataJSON() as Record<string, unknown>
    place = { ...body, updatedAt: Number(place['updatedAt']) + 1 }
    return route.fulfill({ json: place })
  })
  return server
}

const undo = (page: Page) => page.locator('#edit-undo-btn')
const notSaved = (page: Page) => page.locator('#btn-save-changes')

test.describe('the phone editor toolbar', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('Undo stays inside its own touch target next to Ask after a note saves', async ({ page }) => {
    await homeThatKeeps(page)
    await openSampleHome(page)
    await openThingPanel(page, 'Sofa', { room: 'Living room' })
    await page.locator('#thing-add-note').tap()
    await page.locator('#edit-notes').fill('Keep this seat by the window.')
    await page.locator('#edit-notes-done').tap()
    await expect(page.locator('#edit-notes')).toBeHidden()
    const button = undo(page)
    await expect(button).toBeEnabled()
    await expect(button).toHaveAccessibleName(/Undo/)
    await expect(page.locator('#editor-companion')).toBeVisible()
    expect(await button.evaluate(el => {
      const target = el.getBoundingClientRect()
      const icon = el.querySelector('svg')!.getBoundingClientRect()
      return icon.left >= target.left && icon.right <= target.right && el.scrollWidth <= el.clientWidth
    })).toBe(true)
    await button.tap()
    await expect(button).toBeHidden()
  })
})

test.describe('an edit saves itself', () => {
  for (const viewport of WINDOWS) {
    test(`a thing's note, weight and brand are saved as each is left and Undo takes each back, at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      const server = await homeThatKeeps(page)
      await openSampleHome(page)
      await openThingPanel(page, 'Sofa', { room: 'Living room' })
      await page.locator('#thing-add-note').click()
      await page.locator('#edit-notes').fill('Goes with the desk.')
      await page.locator('#edit-notes-done').click()
      await expect(page.locator('#picked-thing .ed-page-top .ed-facts')).toContainText('Goes with the desk.')
      await expect.poll(() => server.posts.map(({ notes }) => notes)).toEqual(['Goes with the desk.'])

      await unfold(page, '#picked-thing', ['thing-more'])
      await page.locator('#details-input-mass').fill('32')
      expect(server.posts).toHaveLength(1)
      await page.locator('#details-input-mass').press('Tab')
      await expect.poll(() => server.posts.length).toBe(2)
      expect(server.posts[1]!.facts).toEqual({ massG: 32_000 })
      await page.locator('#details-input-brand').fill('Muuto')
      await page.locator('#details-input-brand').press('Enter')
      await expect.poll(() => server.posts.length).toBe(3)
      expect(server.posts[2]!.facts).toEqual({ brand: 'Muuto' })

      await undo(page).click()
      await expect(page.locator('#details-input-brand')).toHaveValue('')
      await expect(page.locator('#details-input-mass')).toHaveValue('32')
      await expect(undo(page)).toBeEnabled()
      await undo(page).click()
      await expect(page.locator('#details-input-mass')).toHaveValue('')
      await expect(undo(page)).toBeEnabled()
      await undo(page).click()
      await expect(page.locator('#picked-thing .ed-page-top .ed-facts')).not.toContainText('Goes with the desk.')
      await expect(undo(page)).toBeHidden()
      await expect(page.locator('#picked-panel, #details-drawer').getByRole('button', { name: /^Save/ })).toHaveCount(0)
    })
  }

  test('Done closes a wrapping note in one press and a keyboard edit still saves on blur', async ({ page }) => {
    const server = await homeThatKeeps(page)
    await openSampleHome(page)
    await openThingPanel(page, 'Sofa', { room: 'Living room' })
    const field = page.locator('#edit-notes')
    const done = page.locator('#edit-notes-done')
    const note = 'A comfortable sofa next to the dining table. Add a second seat along the window.'
    await page.locator('#thing-add-note').click()
    await field.fill(note)
    await done.click()
    await expect(field).toBeHidden()
    await expect.poll(() => server.posts.map(({ notes }) => notes)).toEqual([note])

    await page.locator('#thing-add-note').click()
    await expect(field).toHaveValue(note)
    await field.fill('By the window.')
    await field.press('Tab')
    await expect.poll(() => server.posts.map(({ notes }) => notes)).toEqual([note, 'By the window.'])
    await expect(done).toBeFocused()
    await done.press('Enter')
    await expect(field).toBeHidden()
    expect(server.posts).toHaveLength(2)
  })

  test('what can\'t be read stays as it was typed, is marked and isn\'t sent', async ({ page }) => {
    const server = await homeThatKeeps(page)
    await openSampleHome(page)
    await openThingPanel(page, 'Sofa', { room: 'Living room' })
    await unfold(page, '#picked-thing', ['thing-more'])
    const weight = page.locator('#details-input-mass')
    await weight.fill('heavy')
    await weight.press('Tab')
    await expect(weight).toHaveAttribute('aria-invalid', 'true')
    await expect(page.locator('#details-status')).not.toHaveText('')
    await expect(weight).toHaveValue('heavy')
    expect(server.posts).toEqual([])
    await weight.fill('30')
    await weight.press('Tab')
    await expect(weight).not.toHaveAttribute('aria-invalid', 'true')
    await expect.poll(() => server.posts.map(({ facts }) => facts)).toEqual([{ massG: 30_000 }])
  })

  test('the place\'s kind, name and building save themselves and Undo puts them back', async ({ page }) => {
    const server = await homeThatKeeps(page)
    await openSampleHome(page)
    await openPlaceSettings(page)
    await page.locator('#project-place-type').selectOption('building')
    await expect(page.locator('#project-hierarchy-status')).toHaveText('Saved.')
    expect(server.place()).toMatchObject({ placeType: 'building', buildingName: 'Home' })
    await page.locator('#project-place-name').fill('Maple House')
    await page.locator('#project-place-name').press('Tab')
    await expect(page.locator('#toolbar-project-name')).toHaveText('Maple House')
    await expect(undo(page)).toHaveAttribute('title', 'Undo the place\'s name')
    await undo(page).click()
    await expect(page.locator('#toolbar-project-name')).toHaveText('Home')
    await expect(page.locator('#project-place-name')).toHaveValue('Home')
    await undo(page).click()
    await expect(page.locator('#project-place-type')).toHaveValue('')
    expect(server.place()['placeType']).toBeUndefined()
    await expect(undo(page)).toBeHidden()
    await page.locator('#project-place-name').fill('')
    await page.locator('#project-place-name').press('Tab')
    await expect(page.locator('#project-hierarchy-status')).toHaveText('Give the place a name.')
    expect(server.place()['name']).toBe('Home')
  })

  test('a scan\'s name and notes save themselves, on top of what somebody else changed', async ({ page }) => {
    const server = await homeThatKeeps(page)
    await openSampleHome(page)
    await openScanPanel(page, { room: 'Living room' })
    await page.locator('#scan-details').click()
    const form = page.locator('.scan-details-form')
    await form.getByLabel('Name').fill('After the paint')
    await form.getByLabel('Name').press('Tab')
    await expect(form.locator('.scan-details-status')).toHaveText('Saved.')
    await expect(page.locator('#scan-details')).toContainText('After the paint')

    // Somebody else changes the name while the notes are typed: both stay.
    Object.assign(server.details, { name: 'Living room, blue', revision: 5 })
    await form.getByLabel('Notes').fill('North wall is new.')
    await form.getByRole('button', { name: 'Done' }).click()
    await expect(form).toHaveCount(0)
    expect(server.details).toEqual({ name: 'Living room, blue', notes: 'North wall is new.', revision: 6 })

    // Somebody else changes the notes too: it asks whose stay.
    await page.locator('#scan-details').click()
    await expect(form.getByLabel('Notes')).toHaveValue('North wall is new.')
    Object.assign(server.details, { notes: 'South wall is new.', revision: 7 })
    await form.getByLabel('Notes').fill('Both walls are new.')
    await form.getByLabel('Notes').press('Tab')
    await expect(form.locator('.scan-details-status')).toHaveText('Someone else changed the notes while this was open.')
    expect(server.details.notes).toBe('South wall is new.')
    await form.getByRole('button', { name: 'Use yours' }).click()
    await expect(form.locator('.scan-details-status')).toHaveText('Saved.')
    expect(server.details.notes).toBe('Both walls are new.')
    await undo(page).click()
    await expect.poll(() => server.details.notes).toBe('South wall is new.')

    // Reopening reads the project route, which must show the same revision as the edit route.
    await openSampleHome(page)
    await openScanPanel(page, { room: 'Living room' })
    await expect(page.locator('#scan-details')).toContainText('Living room, blue')
    await expect(page.locator('#scan-details')).toContainText('South wall is new.')
  })

  test('a scan filed under another room goes back with Undo', async ({ page }) => {
    const filed: unknown[] = []
    const server = await homeThatKeeps(page)
    await page.route(/\/projects\/home\/scans\/s-living(\?|$)/, (route) => {
      const areaId = (route.request().postDataJSON() as { areaId?: string | null }).areaId
      filed.push(areaId)
      // As the Scan server does (rewriteScanProject): the world's row of the scan names its room.
      const scan = server.world.scans.find((one) => one.scanId === 's-living')!
      if (areaId) scan.areaId = areaId
      else delete scan.areaId
      return route.fulfill({ json: { ok: true } })
    })
    // The Place's world as the editor reads it again once the scan is filed.
    await page.route(/\/projects\/home\/world(\?|$)/, (route) => route.fulfill({ json: server.world }))
    await openSampleHome(page)
    await openScanPanel(page, { room: 'Living room' })
    await page.locator('#scan-room').selectOption('kids')
    await expect(undo(page)).toHaveAttribute('title', 'Undo the scan\'s room')
    await undo(page).click()
    await expect.poll(() => filed).toEqual(['kids', 'living'])
  })
})

test.describe('an edit that doesn\'t arrive', () => {
  const renameSofa = async (page: Page, server: Server, says: Server['says']): Promise<void> => {
    await openSampleHome(page)
    await openThingPanel(page, 'Sofa', { room: 'Living room' })
    await unfold(page, '#picked-thing', ['thing-more'])
    server.says = says
    await page.locator('#details-input-brand').fill('Muuto')
    await page.locator('#details-input-brand').press('Tab')
    await expect(notSaved(page)).toBeVisible()
  }

  test('is sent again by itself once the server is back', async ({ page }) => {
    const server = await homeThatKeeps(page)
    await renameSofa(page, server, 'nothing')
    await expect(notSaved(page)).toHaveText('Not saved. Try again')
    await expect(page.locator('#edit-save-status')).toHaveText('Not saved yet. Trying again by itself.')
    await expect(page.locator('#details-input-brand')).toHaveValue('Muuto')
    server.says = 'ok'
    await expect(page.locator('#edit-save-status')).toHaveText('Saved', { timeout: 20_000 })
    await expect(notSaved(page)).toBeHidden()
    expect(server.world.editPatches).toHaveLength(1)
  })

  test('is sent at once on a press of Try again', async ({ page }) => {
    const server = await homeThatKeeps(page)
    await renameSofa(page, server, 503)
    server.says = 'ok'
    await notSaved(page).click()
    await expect(page.locator('.fp-toast')).toContainText('Saved.')
    expect(server.world.editPatches).toHaveLength(1)
  })

  test('and was refused says why and isn\'t sent again', async ({ page }) => {
    const server = await homeThatKeeps(page)
    await renameSofa(page, server, 400)
    await expect(notSaved(page)).toHaveText('Not saved')
    await notSaved(page).click()
    await expect(page.locator('.fp-toast')).toContainText('Not saved. The server refused this change.')
    await page.waitForTimeout(3_000)
    expect(server.posts).toHaveLength(1)
  })
})

test('leaving the page asks about a field that is still being typed in and about nothing else', async ({ page }) => {
  const server = await homeThatKeeps(page)
  await openSampleHome(page)
  await openThingPanel(page, 'Sofa', { room: 'Living room' })
  await unfold(page, '#picked-thing', ['thing-more'])
  await page.locator('#details-input-brand').fill('Muuto')
  server.says = 'nothing'
  const asked = page.waitForEvent('dialog')
  await page.close({ runBeforeUnload: true })
  const dialog = await asked
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
  server.says = 'ok'
  await expect(page.locator('#edit-save-status')).toHaveText('Saved', { timeout: 20_000 })
  const closed = page.waitForEvent('close')
  await page.close({ runBeforeUnload: true })
  await closed
})

test('a late save is acknowledged without offering a deleted scan in Show', async ({ page }) => {
  let send: ((event: object) => void) | undefined
  await page.routeWebSocket('**/events*', socket => {
    send = event => socket.send(JSON.stringify(event))
  })
  const server = await homeThatKeeps(page)
  await openSampleHome(page)
  await expect.poll(() => typeof send).toBe('function')
  await openThingPanel(page, 'Sofa', { room: 'Living room' })
  await unfold(page, '#picked-thing', ['thing-more'])
  // Record even an entry that disappears by itself before the next assertion.
  const ticks = page.locator('#show-ticks')
  await ticks.evaluate(list => {
    new MutationObserver(() => {
      if (list.querySelector('[data-scan="deleted"]')) list.setAttribute('data-saw-deleted', 'yes')
    }).observe(list, { childList: true, subtree: true })
  })
  // A slow phone can open Show after the 800 ms reconciliation read has already
  // replaced the stale receipt. Hold that one read until the list has drawn.
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  server.delayReply = async world => {
    const stale = structuredClone(world)
    stale.scans.push({ ...world.scans[0]!, scanId: 'deleted', filename: 'deleted.glb' })
    // The socket announces a deletion while the save is in flight. Wait for the
    // following addition to refresh the list before delivering the older receipt.
    const refreshed = page.waitForResponse('**/projects/home/world')
    send!({ type: 'scan-deleted', filename: 'deleted.glb' })
    send!({ type: 'scan-added', filename: 'elsewhere.glb', size: 100 })
    await (await refreshed).finished()
    await page.route('**/projects/home/world', async route => {
      await pending
      await route.fallback()
    }, { times: 1 })
    return stale
  }
  const receipt = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/worlds/project-home/patches')
  await page.locator('#details-input-brand').fill('Muuto')
  await page.locator('#details-input-brand').press('Tab')
  await (await receipt).finished()
  try {
    await expect(undo(page)).toBeVisible()
    await expect(undo(page)).toBeEnabled()
    await expect(notSaved(page)).toBeHidden()
    await openShow(page)
    await page.selectOption('#show-scans', 'ticked')
    await expect(ticks.locator('input')).toHaveCount(server.world.scans.length)
    const reconciled = page.waitForResponse('**/projects/home/world')
    release()
    await (await reconciled).finished()
  } finally {
    release()
  }
  await expect(ticks.locator('input')).toHaveCount(server.world.scans.length)
  await expect(ticks).not.toHaveAttribute('data-saw-deleted', 'yes')
  expect(server.posts.map(post => post.facts)).toEqual([{ brand: 'Muuto' }])
})
