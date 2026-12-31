import { test, expect, type Page } from '@playwright/test'
import { homePlace, homeWorld, sampleHome } from './support/sample-home'
import { openLeftPanel } from './support/editor-page'

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 750 } })

async function indoor(page: Page, unassigned: boolean, target = '', world?: Record<string, unknown>) {
  const home = await sampleHome(page, { world })
  const place = homePlace()
  const level: Record<string, string> = { living: 'ground', kitchen: 'ground', bedroom: 'up', kids: 'up' }
  if (!unassigned) level['hall'] = 'ground'
  place['areas'] = [
    { areaId: 'ground', kind: 'floor', name: 'Entry' },
    { areaId: 'up', kind: 'floor', name: 'Upstairs' },
    ...(place['areas'] as Array<{ areaId: string }>).map((room) => ({ ...room, parentAreaId: level[room.areaId] })),
  ]
  await page.route((url) => url.pathname === '/projects', (route) => route.fulfill({ json: [place] }))
  await page.route((url) => url.pathname === '/projects/home', (route) => route.fulfill({ json: place }))
  await page.goto('/editor?project=home&mock=editor' + target)
  await expect(page.locator('#loading-overlay')).toBeHidden()
  return home
}

const titles = (page: Page) => page.locator('#rooms-list .ed-row-title')
const plates = (page: Page) => page.locator('#room-plates button')

test('the level picker keeps unknown rooms separate and scopes rooms, labels and uncertain things', async ({ page }) => {
  const home = await indoor(page, true)
  const level = page.getByRole('combobox', { name: 'Show floor' })
  await expect(level).toHaveValue('ground')
  await expect(level.locator('option')).toHaveText(['Entry · 2 rooms', 'Upstairs · 2 rooms', 'No floor set · 1 room'])
  await expect(titles(page)).toHaveText(['Living room', 'Kitchen'])
  await expect(plates(page)).toHaveCount(2)
  await level.selectOption('up')
  await expect(titles(page)).toHaveText(['Bedroom', 'Kids room'])
  await expect(plates(page)).toHaveText(['Bedroom'])
  await page.locator('#tab-btn-things').click()
  await expect(page.locator('#things-list .ed-row-title')).toHaveText([/bed/i])
  await level.selectOption({ label: 'No floor set · 1 room' })
  await expect(plates(page)).toHaveText(['Hall'])
  await expect(page.locator('#things-list .ed-row-title')).toHaveText([/coat rack/i])
  await page.locator('#tab-btn-rooms').click()
  await expect(titles(page)).toHaveText(['Hall'])
  expect(home.writes).toEqual([])
})

test('Find identifies a different level and selecting the result switches there', async ({ page }) => {
  await indoor(page, false)
  const upper = page.locator('#home-floors').getByRole('button', { name: 'Upstairs' })
  await expect(upper).toHaveAttribute('aria-pressed', 'false')
  await page.locator('#find-thing').fill('bed')
  const answer = page.locator('#find-results [role="option"]')
  await expect(answer).toContainText('Bedroom · Upstairs')
  await answer.click()
  await expect(upper).toHaveAttribute('aria-pressed', 'true')
  await expect(plates(page)).toHaveText(['Bedroom'])
  await expect(page.locator('#home-here h1')).toHaveText('Bedroom')
  await page.locator('#home-floors').getByRole('button', { name: 'Entry' }).click()
  await expect(plates(page)).toHaveCount(3)
  await expect(titles(page)).toHaveText(['Living room', 'Kitchen', 'Hall'])
})

test('the picker fits the phone panel and opens the selected floor', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await indoor(page, true)
  await openLeftPanel(page)
  const level = page.getByRole('combobox', { name: 'Show floor' })
  await level.selectOption('up')
  await expect(titles(page)).toHaveText(['Bedroom', 'Kids room'])
  await expect(plates(page)).toHaveText(['Bedroom'])
  // Choosing a floor rebuilds the picker while the phone drawer slides into view.
  // Re-resolve the visible control and check its whole hit area, including clipping by ancestors.
  await expect(level).toHaveValue('up')
  await expect(level).toBeInViewport({ ratio: 1 })
})

test('a bookmarked scan opens its own level instead of the newest floor', async ({ page }) => {
  await indoor(page, true, '&scan=s-bedroom')
  await expect(page.getByRole('combobox', { name: 'Show floor' })).toHaveValue('up')
  await expect(plates(page)).toHaveText(['Bedroom'])
  await expect(page.locator('#home-plan .fp-place-room')).toHaveCount(1)
})

test('Find narrows a thing to a room or a floor and opens the answer from another floor', async ({ page }) => {
  const home = await indoor(page, false)
  const box = page.locator('#find-thing')
  const results = page.locator('#find-results [role="option"]')
  await box.fill('lamp in Kitchen')
  await expect(results).toHaveCount(0)
  await box.fill('lamp in Living room')
  await expect(results).toContainText('Living room · Entry')
  await box.fill('bed in Upstairs')
  await expect(results).toContainText('Bedroom · Upstairs')
  await box.press('Enter')
  await expect(page.locator('#home-here h1')).toHaveText('Bedroom')
  await expect(box).toHaveValue('')
  await box.fill('in Kitchen')
  await expect(results).toHaveCount(2)
  await box.fill('table in Entry')
  await box.press('Enter')
  await expect(page.locator('#home-here h1')).toHaveText('Kitchen')
  await expect(page.locator('#picked-title')).toHaveText('Table')
  expect(home.writes).toEqual([])
})

test('a moved lamp has one Find result on the most recently observed level, regardless of scan order', async ({ page }) => {
  const world = homeWorld()
  const scans = world['scans'] as Array<{ scanId: string, capturedAt: string }>
  const things = world['things'] as Array<{ thingId: string, observations: string[], firstSeenScanId: string }>
  const sightings = world['thingObservations'] as Array<Record<string, unknown>>
  const lamp = things.find(t => t.thingId === 't-lamp')!
  lamp.firstSeenScanId = 's-bedroom'
  lamp.observations.unshift('o-old-lamp')
  sightings.unshift({ ...sightings.find(o => o['thingId'] === lamp.thingId),
    observationId: 'o-old-lamp', scanId: 's-bedroom', targetId: 's-bedroom:old-lamp:lod', observedAt: null })
  // Both observation times are unknown. The bedroom scan is 48 hours old and the living room one hour old.
  scans.reverse()
  await indoor(page, false, '', world)
  await page.locator('#find-thing').fill('lamp')
  const hits = page.locator('#find-results [role="option"]')
  await expect(hits).toHaveCount(1)
  await expect(hits).toContainText('Living room · Entry')
  await page.locator('#find-thing').fill('lamp in Upstairs')
  await expect(hits).toHaveCount(0)
})
