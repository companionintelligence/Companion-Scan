/**
 * The editor from a link that can only look and from one that can comment (wave 30's 0008): the top bar says so, what that
 * person can't do is left out and what they can do is all there. Nothing on the page writes to the server.
 *
 *   VITE_URL=https://localhost:5199 npx playwright test --project=chromium-mock mock-editor-roles
 */
import { test, expect, type Page } from '@playwright/test'
import { openEditorTab, openThingPanel, unfold } from './support/editor-page'
import { openSampleHome, sampleHome, WINDOWS } from './support/sample-home'

test.use({ serviceWorkers: 'block' })

const member = (role: string, token = '') => ({ memberId: role, role, token, createdAt: '2026-12-01T10:00:00.000Z' })
const MEMBERS = ['owner', 'editor', 'commenter', 'viewer', 'scanner']
/** The home as the server gives it to a link: its own token and the others' blanked. The share route refuses it, with its role. */
const asLink = (role: string) => ({
  world: { members: MEMBERS.map((one) => member(one, one === role ? `${role}-key` : '')) },
  share: { status: 403, json: { error: 'editor capability required', role } },
})
const openAs = async (page: Page, role: string, over: Parameters<typeof sampleHome>[1] = {}, query = '') => {
  const home = await sampleHome(page, { ...asLink(role), ...over })
  await openSampleHome(page, `&token=${role}-key${query}`)
  return home
}
const visibleWords = (page: Page, root: string) => page.locator(`${root} :is(button, a, summary, select, textarea, input, [role="tab"])`).evaluateAll((all) =>
  all.filter((el) => (el as HTMLElement).checkVisibility()).map((el) => (el.textContent ?? '').trim() || el.getAttribute('aria-label') || el.id))

/** What only an editor may do, by the words on it. */
const EDITS = /^(Move|Add a thing|Add|Rename|Remove|Line up|Line up by hand|Scan|Scan again|Share|Place by numbers|Add a note|Change|Add a room|Place settings|Delete scan|Make it|Try again|Name and notes.*|On the map.*|Move it|Show it)$/

test.describe('a link that can only look', () => {
  test.setTimeout(120_000)

  for (const viewport of WINDOWS) {
    test.describe(`in a ${viewport.width} x ${viewport.height} window`, () => {
      test.use({ viewport })

      test('says so and leaves out what it can\'t do, on every page of the panels', async ({ page }) => {
        const home = await openAs(page, 'viewer', { photos: true })
        await expect(page.locator('#bar-role')).toHaveText('Can look')
        const seen: string[] = []
        const look = async (): Promise<void> => {
          for (const root of ['#top-toolbar', '#sidebar', '#room-here', '#tool-dock', '#details-drawer']) seen.push(...await visibleWords(page, root))
        }
        await look()
        await page.locator('#toolbar-project').click()
        await look()
        await page.keyboard.press('Escape')
        // The Bedroom isn't lined up and the Kids room has no scan. Both say it and neither has a button for it.
        await page.locator('.ed-row[data-room="bedroom"] .ed-row-main').click()
        await expect(page.locator('#home-note')).toContainText('Not lined up')
        await look()
        await page.keyboard.press('Escape')
        await page.locator('.ed-row[data-room="living"] .ed-row-main').click()
        for (const tab of ['things', 'scans', 'photos', 'notes'] as const) {
          await openEditorTab(page, tab)
          await look()
        }
        await openEditorTab(page, 'scans')
        await page.locator('.scan-item:visible').first().click()
        await expect(page.locator('#picked-scan')).toBeVisible()
        await look()
        await openThingPanel(page, 'Toy')
        await expect(page.locator('#picked-title')).toHaveText('Toy?')
        await look()
        expect([...new Set(seen)].filter((words) => EDITS.test(words))).toEqual([])
        // What stays.
        for (const id of ['#btn-plan', '#btn-measure', '#show-menu > summary', '#btn-reset-camera', '#find-thing']) await expect(page.locator(id), id).toBeVisible()
        expect(home.writes).toEqual([])
      })
    })
  }

  test('has what is known of a thing to read and nothing to fill in', async ({ page }) => {
    await openAs(page, 'viewer')
    await openThingPanel(page, 'Desk')
    await expect(page.locator('#picked-thing .ed-page-top .ed-facts')).toContainText('How sure')
    await expect(page.locator('#picked-thing .ed-page-top .ed-facts')).toContainText('NotesNone')
    await expect(page.locator('#picked-foot button')).toHaveCount(0)
    await expect(page.locator('#picked-thing :is(input, textarea, select):visible')).toHaveCount(0)
  })

  test('the keys that change something do nothing', async ({ page }) => {
    const home = await openAs(page, 'viewer')
    await openThingPanel(page, 'Desk')
    for (const key of ['Delete', 'Control+z', 'ArrowLeft', 'm', 'a']) await page.keyboard.press(key)
    await expect(page.locator('#picked-title')).toHaveText('Desk')
    await expect(page.locator('#picked-move')).toBeHidden()
    expect(home.writes).toEqual([])
  })

  test('a scan\'s results open without the buttons that lead to the tools', async ({ page }) => {
    await openAs(page, 'viewer')
    await openEditorTab(page, 'scans', { room: 'Living room' })
    await page.locator('.scan-item:visible .scan-name').first().click()
    await page.getByRole('button', { name: 'Scan results' }).click()
    const results = page.locator('.scan-results')
    await expect(results.locator('[aria-busy="false"]')).toBeVisible()
    await expect(results.locator('button:visible')).toHaveText(['Refresh', 'Close', 'Review photos', 'Inspect objects'])
  })

  test('a photo opens and a click on it adds nothing', async ({ page }) => {
    const home = await openAs(page, 'viewer', { photos: true }, '&room=living')
    await openEditorTab(page, 'photos')
    await page.locator('.photo-card').first().click()
    await expect(page.locator('#photo-viewer')).toBeVisible()
    await expect(page.locator('.pv-note')).toHaveText('')
    await page.locator('.pv-stage').click({ position: { x: 12, y: 12 } })
    await expect(page.locator('#add-object-prompt')).toBeHidden()
    expect(home.writes).toEqual([])
  })

  test('with the left panel closed to the rail, the corner of the view has no Scan or Line up', async ({ page }) => {
    const home = await openAs(page, 'viewer')
    await page.keyboard.press('Control+b')
    await expect(page.locator('#home-rail')).toBeVisible()
    // The Bedroom isn't lined up and the Kids room has no scan. The rail is kept, so each opens beside it.
    for (const [room, name] of [['bedroom', 'Bedroom'], ['kids', 'Kids room']]) {
      await openSampleHome(page, `&token=viewer-key&room=${room}`)
      await expect(page.locator('#room-here-name')).toHaveText(name)
      await expect(page.locator('#room-here-do')).toBeHidden()
      for (const root of ['#room-here', '#home-rail']) expect((await visibleWords(page, root)).filter((words) => EDITS.test(words)), root).toEqual([])
    }
    expect(home.writes).toEqual([])
  })

  test('Place settings, however it is reached, says what is set and has nothing that changes the Place', async ({ page }) => {
    const home = await openAs(page, 'viewer')
    await expect(page.locator('#place-menu-settings')).toBeHidden()
    // No way in is offered. The place menu's own entry, pressed by script, opens it as any other way in would.
    await page.locator('#place-menu-settings').evaluate((entry) => (entry as HTMLButtonElement).click())
    await expect(page.locator('#picked-place')).toBeVisible()
    await unfold(page, '#picked-place')
    const facts = page.locator('#picked-place .ed-page-top .ed-facts')
    // Kids room has no scan and is counted too, as the left panel lists it and the phone's Place settings counts it (panelRoomCount).
    for (const words of ['NameHome', 'TypeNot set', 'AddressNot set', 'Part of a bigger placeNone', 'Rooms and floors5 rooms']) await expect(facts).toContainText(words)
    const changes = /^(Name|Address|Rooms and floors|Part of a bigger place|Place on map|Save as approximate|Confirm location and heading|Clear location|Save Place structure|Apply.*|Check with photos|Go back to this|Delete place)/
    expect((await visibleWords(page, '#details-drawer')).filter((words) => changes.test(words))).toEqual([])
    await expect(page.locator('#place-kind')).toBeHidden()
    await expect(page.locator('#picked-place input:visible:not([readonly])')).toHaveCount(0)
    expect(home.writes).toEqual([])
  })

  test('signed out where sign-in is on, Sign in stands where Account is', async ({ page }) => {
    await openAs(page, 'viewer', { account: true })
    await expect(page.locator('#bar-sign-in')).toBeVisible()
    await expect(page.locator('#account-menu')).toBeHidden()
    await page.route('**/authenticate/oidc**', (route) => route.fulfill({ contentType: 'text/html', body: 'sign in here' }))
    await page.locator('#bar-sign-in').click()
    await page.waitForURL(/\/authenticate\/oidc\?redirect=%2Feditor/)
  })
})

test.describe('a link that can comment', () => {
  test('says so and adds a note', async ({ page }) => {
    const home = await openAs(page, 'commenter')
    await page.route('**/worlds/project-home/comments', (route) => route.fulfill({ json: { ok: true, comment: { commentId: 'c1', body: 'Is the desk for sale?', createdAt: new Date().toISOString(), author: 'commenter' } } }))
    await expect(page.locator('#bar-role')).toHaveText('Can comment')
    await expect(page.locator('#btn-share')).toBeHidden()
    await expect(page.locator('#btn-add-object')).toBeHidden()
    await openEditorTab(page, 'notes')
    await page.locator('#review-comment-input').fill('Is the desk for sale?')
    await page.locator('#review-comment-submit').click()
    await expect.poll(() => home.writes.map((write) => `${write.method} ${write.path}`)).toEqual(['POST /worlds/project-home/comments'])
  })
})

test.describe('who can edit', () => {
  const everything = async (page: Page): Promise<void> => {
    await expect(page.locator('#bar-role')).toBeHidden()
    await expect(page.locator('#btn-share')).toBeVisible()
    await expect(page.locator('#btn-add-object')).toBeVisible()
    await expect(page.locator('#btn-add-room')).toBeVisible()
  }

  test('an editor\'s link has everything and no pill', async ({ page }) => {
    await sampleHome(page, { world: { members: MEMBERS.map((one) => member(one, one === 'editor' ? 'editor-key' : '')) } })
    await openSampleHome(page, '&token=editor-key')
    await everything(page)
    await openThingPanel(page, 'Desk')
    await expect(page.locator('#picked-foot button')).toHaveText(['Move', 'Rename', 'Remove'])
    await unfold(page, '#picked-thing')
    await expect(page.locator('#details-input-brand')).toBeVisible()
  })

  test('someone signed in has everything, though their link can only look', async ({ page }) => {
    await sampleHome(page, { ...asLink('viewer'), share: { status: 200, json: { role: 'editor', worldId: 'w', shareSlug: 'project-home', links: {} } } })
    await openSampleHome(page, '&token=viewer-key')
    await everything(page)
  })

  test('a server that fails to say leaves everything in', async ({ page }) => {
    await sampleHome(page, { share: { status: 500, json: { error: 'no' } } })
    await openSampleHome(page)
    await everything(page)
  })
})
