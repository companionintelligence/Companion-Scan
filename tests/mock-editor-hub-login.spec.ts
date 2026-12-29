/**
 * The editor in the desktop and phone apps, with its Scan server on a Companion Hub behind the Hub's own login
 * (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub"). That login reads the sign-in from a request's
 * `Authorization` header alone, and an `<img>`, a link, a worker and a WebSocket send none. A real server stands in for the
 * Hub (./support/hub-server.ts), so what each of them sends is the browser's own.
 *
 * Run: npx playwright test --project=chromium-mock mock-editor-hub-login
 */
import { readFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { openEditorTab, openScanPanel, unfold } from './support/editor-page'
import { actAsDesktop, actAsPhone, CORRECTED_PLAN, HUB_SLUG, HUB_TOKEN, PLAN_SVG, startHubServer, tinySplat, type HubServer } from './support/hub-server'
import { tinyPlaceLoaded } from './support/tiny-place'

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
test.setTimeout(120_000)

/** Every address the page asked for, and the ones that left with the token in the wrong place. */
function watch(page: Page): { urls: string[], tokenElsewhere: string[] } {
  const seen = { urls: [] as string[], tokenElsewhere: [] as string[] }
  page.on('request', (request) => {
    const url = request.url()
    seen.urls.push(url)
    const { hostname, port } = new URL(url)
    const toScan = hostname === 'scan.example.test' || (hostname === 'localhost' && port === scanPort)
    if (url.includes(HUB_TOKEN) || (!toScan && (request.headers()['authorization'] ?? '').includes(HUB_TOKEN))) seen.tokenElsewhere.push(url)
  })
  return seen
}
let scanPort = ''
let hub: HubServer

async function start(options: Parameters<typeof startHubServer>[0] = {}): Promise<HubServer> {
  hub = await startHubServer(options)
  scanPort = new URL(hub.origin).port
  return hub
}
test.afterEach(async ({ page }) => {
  // An account dialog can be ready while the phone is still fetching the
  // project list. Finish those requests before taking away their server.
  try {
    await page.unrouteAll({ behavior: 'wait' })
  } finally {
    await hub?.close()
  }
})

async function openPlace(page: Page): Promise<void> {
  await page.goto(`/viewer.html?world=${HUB_SLUG}&mock=editor`)
  await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
  await tinyPlaceLoaded(page)
}

/** The picture is drawn: it arrived and could be read. */
const drawn = (image: Locator): Promise<boolean> =>
  image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)

/** Goes through the editor's pictures: the photo list, one photo, a photo with its tags, the floor plan and the walk's own photos. */
async function seePictures(page: Page): Promise<void> {
  await openEditorTab(page, 'photos')
  const cards = page.locator('.photo-card img')
  await expect(cards).toHaveCount(3, { timeout: 30_000 })
  for (const index of [0, 1, 2]) await expect.poll(() => drawn(cards.nth(index)), `photo ${index} of the list`).toBe(true)
  await page.locator('.photo-card').nth(1).click()
  await expect.poll(() => drawn(page.locator('.pv-stage img')), 'the open photo').toBe(true)

  await openEditorTab(page, 'scans')
  await page.locator('.scan-item').first().locator('.scan-name').click()
  await openEditorTab(page, 'photos')
  const tagged = page.locator('#frame-tags')
  await tagged.getByRole('button', { name: 'Show photo' }).click()
  await expect(tagged.locator('.frame-tags-stage span'), 'the box is drawn once the photo is there').toBeVisible()
  await tagged.getByRole('button', { name: 'Next tagged photo' }).click()
  await expect(tagged).toContainText('Frame #2')
  await expect(tagged.locator('.frame-tags-stage span')).toBeVisible()

  await openScanPanel(page)
  await page.locator('#floor-plan-section > summary').click()
  await expect(page.locator('#floor-plan-status')).toContainText('Floor plan ready')
  await expect.poll(() => drawn(page.locator('#floor-plan-preview-img')), 'the floor plan').toBe(true)

  await page.locator('#review-walk').click()
  const walk = page.getByRole('dialog', { name: 'Review scan' })
  await expect(walk.getByRole('heading')).toHaveText('Walk · 3 photos', { timeout: 15_000 })
  await expect.poll(() => drawn(walk.getByRole('img', { name: /^Photo \d/ })), 'a photo of the walk').toBe(true)
  await walk.getByRole('button', { name: 'Back to editor' }).click()
}

/** Corrects the floor plan in its own window. */
async function correctPlan(page: Page): Promise<Locator> {
  await openScanPanel(page)
  await page.locator('#floor-plan-section > summary').click()
  await page.locator('#btn-floor-plan-review').click()
  const plan = page.getByRole('dialog', { name: 'Check floor plan' })
  await plan.getByLabel('X (m)').fill('-0.5')
  await plan.getByRole('button', { name: 'Move corner' }).click()
  await expect(plan.locator('.pr-dim')).toContainText('12.75 m²')
  return plan
}

/** Every request for a file or a photo brought the sign-in, and none was sent on to the sign-in page. */
function everyFileSignedIn(): void {
  const files = hub.asked.filter(({ path }) => /^\/(scans|sessions)\//.test(path))
  expect(files.length).toBeGreaterThan(0)
  expect(files.filter(({ token }) => token !== 'right')).toEqual([])
  expect(hub.signInPage).toEqual([])
}

test('the desktop app shows the photos and the floor plan', async ({ page }) => {
  await start()
  const seen = watch(page)
  await actAsDesktop(page, hub)
  await openPlace(page)
  await seePictures(page)
  everyFileSignedIn()
  expect(seen.tokenElsewhere).toEqual([])
})

test('a phone app shows the photos and the floor plan', async ({ page }) => {
  await start({ admitsPage: false })
  const seen = watch(page)
  await actAsPhone(page, hub)
  await openPlace(page)
  await seePictures(page)
  everyFileSignedIn()
  expect(seen.tokenElsewhere).toEqual([])
})

test('the desktop app draws a trained splat, which a worker of its own would ask for with no sign-in', async ({ page }) => {
  await start()
  await actAsDesktop(page, hub)
  await openPlace(page)
  await openScanPanel(page)
  await expect(page.locator('#splat-layer-status')).toContainText('Trained splat ready', { timeout: 30_000 })
  everyFileSignedIn()
})

test('the desktop app saves the files its links name', async ({ page }) => {
  await start()
  const seen = watch(page)
  await actAsDesktop(page, hub)
  await openPlace(page)
  await openScanPanel(page)
  for (const [link, name, bytes] of [
    ['#floor-plan-download-svg', 'Hall.floor-plan.svg', Buffer.from(PLAN_SVG)],
    ['#splat-download-link', 'Hall.splat.ply', tinySplat()],
  ] as const) {
    await expect(page.locator(link)).toBeVisible({ timeout: 30_000 })
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator(link).click()])
    expect(download.suggestedFilename()).toBe(name)
    expect((await readFile(await download.path())).equals(bytes), `${name} is whole`).toBe(true)
  }
  expect(page.url(), 'the editor stays open').toContain('/viewer.html')
  everyFileSignedIn()
  expect(seen.tokenElsewhere).toEqual([])
})

test('a phone app hands the file a link names to the share sheet', async ({ page }) => {
  await start({ admitsPage: false })
  const phone = await actAsPhone(page, hub)
  await openPlace(page)
  await openScanPanel(page)
  await expect(page.locator('#floor-plan-download-svg')).toBeVisible({ timeout: 30_000 })
  await page.locator('#floor-plan-download-svg').click()
  await expect.poll(() => phone.shared()).toEqual([{ name: 'Hall-floor-plan.svg', text: PLAN_SVG }])
  everyFileSignedIn()
})

test('the desktop app saves a corrected floor plan, and says so when the sign-in has ended', async ({ page }) => {
  await start()
  await actAsDesktop(page, hub)
  await openPlace(page)
  const plan = await correctPlan(page)
  const [download] = await Promise.all([page.waitForEvent('download'), plan.getByRole('button', { name: 'DXF' }).click()])
  expect(download.suggestedFilename()).toBe('sess-hall.reviewed.dxf')
  expect(await readFile(await download.path(), 'utf8')).toBe(CORRECTED_PLAN)
  await expect(plan.getByRole('status')).toHaveText('Download ready.')
  everyFileSignedIn()

  hub.takesToken = false
  await plan.getByRole('button', { name: 'SVG' }).click()
  await expect(plan.getByRole('status')).toContainText('asks you to sign in again.')
})

test('a phone app hands a corrected floor plan to the share sheet', async ({ page }) => {
  await start({ admitsPage: false })
  const phone = await actAsPhone(page, hub)
  await openPlace(page)
  const plan = await correctPlan(page)
  await plan.getByRole('button', { name: 'DXF' }).click()
  await expect.poll(() => phone.shared()).toEqual([{ name: 'sess-hall-reviewed.dxf', text: CORRECTED_PLAN }])
  await expect(plan.getByRole('button', { name: 'DXF' })).toBeEnabled()
  everyFileSignedIn()
})

for (const app of ['desktop', 'phone'] as const) {
  test(`the editor in the ${app} app names the account it holds, with Sign out, and Help says where`, async ({ page }) => {
    await start({ admitsPage: app === 'desktop' })
    await (app === 'desktop' ? actAsDesktop : actAsPhone)(page, hub)
    await openPlace(page)
    await page.locator('#editor-help-link').evaluate((link: HTMLElement) => link.click())
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('Open Account in the top bar, then tap your account.')
    await expect(dialog).not.toContainText('There is no sign-in here now')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await page.locator('#account-menu > summary').click()
    await expect(page.locator('#account-say')).toHaveText('Signed in as Ada.')
    await page.locator('#account-chip').click()
    await expect(dialog).toContainText('Ada')
    await expect(dialog.getByRole('button', { name: 'Sign out' })).toBeVisible()
  })

  test(`once the sign-in has ended, the editor in the ${app} app asks for it`, async ({ page }) => {
    await start({ admitsPage: app === 'desktop' })
    await (app === 'desktop' ? actAsDesktop : actAsPhone)(page, hub, { signedIn: false })
    await page.goto(`/viewer.html?world=${HUB_SLUG}&mock=editor`)
    const placeholder = page.locator('#viewer-placeholder')
    await expect(placeholder).toContainText('asks you to sign in again.', { timeout: 30_000 })
    await expect(placeholder).not.toContainText('did not answer')
    await placeholder.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('dialog')).toContainText('Companion Account')
  })
}

test('an account that Scan itself refuses is asked for here: the server\'s own sign-in would be turned away', async ({ page }) => {
  await start()
  await actAsDesktop(page, hub)
  // Scan's own sign-in is on, and answers what the Hub's login lets through.
  for (const [path, status, json] of [[`/worlds/${HUB_SLUG}`, 401, {}], ['/authenticate/status', 200, { enabled: true }]] as const) {
    await page.route((url) => url.origin === hub.origin && url.pathname === path, (route) =>
      route.request().headers()['authorization'] === `Bearer ${HUB_TOKEN}` ? route.fulfill({ status, json }) : route.continue())
  }
  await page.goto(`/viewer.html?world=${HUB_SLUG}&mock=editor`)
  const placeholder = page.locator('#viewer-placeholder')
  await expect(placeholder).toContainText('only shows it to people who are signed in', { timeout: 30_000 })
  await placeholder.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('dialog')).toContainText('Companion Account')
  await expect(page.getByRole('dialog').getByRole('button', { name: /instead$/ })).toHaveCount(0)
})

test('nothing waits for a login that is slow to answer, and its answer still counts', async ({ page }) => {
  await start()
  await actAsDesktop(page, hub, { signedIn: false })
  let answer = (): void => {}
  const answered = new Promise<void>((resolve) => { answer = resolve })
  await page.route(`${hub.origin}/health`, async (route) => {
    await answered
    await route.continue()
  })
  const placeholder = page.locator('#viewer-placeholder')
  try {
    await page.goto(`/viewer.html?world=${HUB_SLUG}&mock=editor`)
    await expect(placeholder).toContainText('The Scan server did not answer', { timeout: 30_000 })
    await expect(page.locator('#account-menu'), 'where another server is chosen').toBeVisible()
  } finally {
    // Teardown also drains this route if an assertion fails.
    answer()
  }
  await expect(placeholder).toContainText('asks you to sign in again.')
  await expect(placeholder.getByRole('button')).toHaveText(['Sign in'])
})

test('once the sign-in has ended, the phone\'s 3D view of a room asks for it', async ({ page }) => {
  await start({ admitsPage: false })
  await actAsPhone(page, hub, { signedIn: false })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/viewer.html?world=${HUB_SLUG}&project=made-up&scan=hall&mock=editor`)
  const failed = page.locator('#room-view-failed')
  await expect(failed).toContainText('asks you to sign in again.', { timeout: 30_000 })
  await expect(failed.getByRole('button', { name: 'Try again' })).toBeHidden()
  await failed.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('dialog')).toContainText('Companion Account')
})

test('a sign-in that ends while a Place is open is asked for over the tools, and the Place stays', async ({ page }) => {
  // The editor looks whether the server answers when its live connection ends. An app's page asks for that connection for as
  // long as it is refused. This one is at a plain http address, which stops asking (src/viewer/event-stream-retry.ts), so
  // here it is let in first.
  await start({ letsSocketsIn: true })
  await actAsDesktop(page, hub)
  await openPlace(page)
  const strip = page.locator('#strip-trouble')
  await expect.poll(() => hub.socketsOpened).toBeGreaterThan(0)
  await expect(strip).toBeHidden()

  hub.endSignIn()
  await expect(strip).toContainText('asks you to sign in again. What you change isn\'t saved until you do, so keep this page open.', { timeout: 15_000 })
  await strip.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('dialog')).toContainText('Companion Account')
  await expect(page.locator('.scan-item')).toHaveCount(1)
  hub.takesToken = true
  await expect(strip).toBeHidden({ timeout: 15_000 })
})

for (const app of ['desktop', 'phone'] as const) {
  test(`in the ${app} app, what is asked of the server after the sign-in has ended says so, and Share leads to a new one`, async ({ page }) => {
    await start({ admitsPage: app === 'desktop' })
    await (app === 'desktop' ? actAsDesktop : actAsPhone)(page, hub)
    await openPlace(page)
    await openScanPanel(page)
    await unfold(page, '#picked-scan', ['queue-section'])
    hub.endSignIn()
    const asks = `${app === 'desktop' ? 'localhost' : 'scan'} asks you to sign in again.`

    await page.locator('#btn-queue-job').click()
    await expect(page.locator('#job-type-hint')).toHaveText(`${asks} Nothing was sent, so try again once you have.`)
    const authoring = page.locator('#scene-authoring')
    await authoring.locator('button', { hasText: 'Refresh' }).dispatchEvent('click')
    await expect(authoring).toContainText(asks)
    await page.locator('#editor-companion').getByRole('button', { name: 'Ask Companion' }).click()
    const companion = page.getByRole('dialog', { name: 'Ask Companion' })
    await companion.getByRole('textbox', { name: 'Question' }).fill('What is on the desk?')
    await page.keyboard.press('Enter')
    await expect(companion).toContainText(app === 'desktop' ? 'Sign in to Scan to ask Companion.' : asks)
    await companion.getByRole('button', { name: 'Close companion' }).click()

    await page.locator('#btn-share').click()
    const share = page.locator('#share-sheet')
    await expect(share.getByText(asks)).toBeVisible()
    await share.getByRole('button', { name: 'Sign in' }).click()
    await expect(share).toBeHidden()
    await expect(page.getByRole('dialog')).toContainText('Companion Account')
    await expect(page.locator('.scan-item'), 'the Place stays open').toHaveCount(1)
  })
}

test('a live connection brings no sign-in, so the Hub turns it away', async ({ page }) => {
  await start()
  await actAsDesktop(page, hub)
  await openPlace(page)
  await expect.poll(() => hub.sockets.length, 'the refused live connection is tried again').toBeGreaterThan(1)
  await expect(page.locator('#strip-trouble'), 'which is no trouble by itself: the server answers').toBeHidden()
  expect(hub.sockets.map(({ path, token }) => ({ path, token }))).toContainEqual({ path: '/events', token: 'none' })
  expect(hub.sockets.filter(({ token }) => token !== 'none')).toEqual([])
  expect(hub.socketsOpened).toBe(0)
})

test('with the Hub\'s login off, the live connection opens', async ({ page }) => {
  await start({ loginOff: true })
  await actAsDesktop(page, hub)
  await openPlace(page)
  await expect.poll(() => hub.socketsOpened).toBe(1)
})
