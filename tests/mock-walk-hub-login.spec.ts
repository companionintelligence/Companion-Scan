/**
 * A walk in the phone app whose sign-in ends on the way, with its Scan server on a Companion Hub behind the Hub's own login
 * (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub"). A phone's page can't read what that login answers,
 * so to the walk it looks like a server that is away. The walk is the mock 8th Wall engine's, and a real server stands in
 * for the Hub (./support/hub-server.ts).
 *
 * Run: npx playwright test --project=chromium-mock mock-walk-hub-login
 */
import { test, expect, type Page, type Request } from '@playwright/test'
import { notReachingText } from '../src/capture/coach'
import { KEYFRAME_CONSENT_COPY_VERSION } from '../src/capture/keyframe-consent'
import { KEYFRAME_CONSENT_KEY } from '../src/shared/storage-keys'
import { goesLater } from '../src/ui/fp/finish-copy'
import { serverNotAnswering, signInAfterWalk, thingsOffline } from '../src/ui/fp/walk-copy'
import { saveWalk } from './support/finish'
import { actAsPhone, PHONE_SCAN, startHubServer, type HubServer } from './support/hub-server'
import { startArScan } from './support/start-scan'

test.use({ viewport: { width: 411, height: 960 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
test.setTimeout(120_000)

const SESSION = 'sess-11111111-1111-4111-8111-111111111111'
let hub: HubServer
test.beforeEach(async () => {
  hub = await startHubServer({
    admitsPage: false,
    answers: { '/sessions': { sessionId: SESSION }, [`/sessions/${SESSION}/keyframes`]: {}, [`/sessions/${SESSION}/finalize`]: {}, '/infer': { detections: [] } },
  })
})
test.afterEach(async () => { await hub.close() })

// Saving locally reloads the projects list concurrently with finalize. Let
// every phone request finish or fail before detaching the route. Otherwise
// Playwright can resume an intercepted fetch while the Hub is answering.
function watchPhone(page: Page) {
  const pending = new Set<Request>()
  page.on('request', req => {
    if (req.url().startsWith(PHONE_SCAN + '/')) pending.add(req)
  })
  page.on('requestfinished', req => { pending.delete(req) })
  page.on('requestfailed', req => { pending.delete(req) })
  return async () => {
    await expect.poll(() => pending.size).toBe(0)
    await page.unrouteAll({ behavior: 'wait' })
  }
}

/** A walk that sends its photos for 3D, as on a phone that has agreed to it. */
async function walk(page: Page): Promise<void> {
  await actAsPhone(page, hub)
  await page.addInitScript(([key, copyVersion, server]) => {
    localStorage.setItem(key as string, JSON.stringify({ state: 'granted', at: '2026-12-20T10:00:00.000Z', copyVersion, server }))
  }, [KEYFRAME_CONSENT_KEY, KEYFRAME_CONSENT_COPY_VERSION, PHONE_SCAN])
  await startArScan(page)
  await expect.poll(() => hub.asked.filter((one) => one.path.endsWith('/keyframes') && one.token === 'right').length, { timeout: 30_000 }).toBeGreaterThan(0)
}

const plain = (toast: string): string => toast.replace(/^✕ /, '').replace('\n• ', '. ')

test('a sign-in that ends during a walk: a photo, the coach, Things and Finish ask for one, and none says the server is away', async ({ page }) => {
  const finishRoutes = watchPhone(page)
  await walk(page)
  hub.endSignIn()
  await page.locator('#capture-btn').click()
  await expect(page.locator('.fp-toast').last()).toContainText(plain(signInAfterWalk('scan')), { timeout: 20_000 })
  await page.screenshot({ path: test.info().outputPath('photo.png') })
  await expect(page.locator('#camera-hud .fp-coach-line')).toHaveText(notReachingText('scan', true), { timeout: 40_000 })
  await page.screenshot({ path: test.info().outputPath('coach.png') })
  await page.locator('#things-btn').click()
  const things = page.locator('dialog.fp-things-sheet[open]:not(.is-closing)')
  await expect(things).toContainText(thingsOffline('scan', true))
  await page.screenshot({ path: test.info().outputPath('things.png') })
  await things.locator('.fp-sheet-close').click()
  // Saving locally can finish before the Hub refuses the final request.
  // Observe the browser's refusal too, while the route is still installed.
  const refused = page.waitForEvent('requestfailed', req =>
    req.url() === PHONE_SCAN + '/sessions/' + SESSION + '/finalize')
  const sheet = await saveWalk(page, { name: 'Hall' })
  await expect(sheet).toContainText(goesLater('scan', true), { timeout: 40_000 })
  await refused
  expect(hub.asked.some(request => request.path === '/sessions/' + SESSION + '/finalize')).toBe(true)
  await page.screenshot({ path: test.info().outputPath('finish.png') })
  await finishRoutes()
})

test('a server that is really away during a walk is still said to be', async ({ page }) => {
  const finishRoutes = watchPhone(page)
  await walk(page)
  await page.route(`${PHONE_SCAN}/**`, (route) => route.abort('connectionrefused'))
  await hub.close()
  await page.locator('#capture-btn').click()
  await expect(page.locator('.fp-toast').last()).toContainText(plain(serverNotAnswering('scan', PHONE_SCAN)), { timeout: 20_000 })
  await expect(page.locator('#camera-hud .fp-coach-line')).toHaveText(notReachingText('scan'), { timeout: 40_000 })
  await page.locator('#things-btn').click()
  const things = page.locator('dialog.fp-things-sheet[open]:not(.is-closing)')
  await expect(things).toContainText(thingsOffline('scan'))
  await things.locator('.fp-sheet-close').click()
  await expect(await saveWalk(page, { name: 'Hall' })).toContainText(goesLater('scan', false), { timeout: 40_000 })
  await finishRoutes()
})
