/**
 * The Companion Account and Help on the scanner (G11 and G2), driven in a browser and in a faked Android app. The
 * scanner's Account item in More went with the scan's old rail (docs/factory/29-footprint-redesign/0008): Home's
 * Settings carries the account (0005), and More's Scanning tips opens Help during a walk. Which state each sign-in
 * shows, and the words, are unit-tested in tests/unit/node/account_chip.test.ts, tests/unit/node/footprint_settings.test.ts
 * and tests/unit/node/help_page.test.ts; this checks the page draws and opens them.
 *
 * Onboarding is skipped under ?mock (src/main.ts), so every item here is reached without it. No Portal is asked
 * anything: the app's code sign-in never starts. Sign-out is intercepted locally. Every name and token is made up.
 *
 * Run: npx playwright test --project=chromium-mock mock-account-chip
 */
import { test, expect, type Page } from '@playwright/test'
import { PORTAL_SESSION_KEY, SCAN_SERVER_KEY } from '../src/shared/storage-keys'
import { ACCOUNT_COPY, SETTINGS_COPY } from '../src/ui/fp/settings-copy'
import { WALK_COPY } from '../src/ui/fp/walk-copy'
import { NO_SIGN_IN_TEXT } from '../src/ui/help-page'
import { openScanMore } from './support/scan-more'
import { startArScan } from './support/start-scan'

// A phone-sized page, as tests/mock-ftue.spec.ts uses.
test.use({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

const SCAN = 'https://scan.example.org'

/** /authenticate/whoami on the server that served the page answers `status` with `body`. */
async function whoami(page: Page, status: number, body: unknown = {}): Promise<void> {
  await page.route('**/authenticate/whoami', (route) => route.fulfill({ status, json: body }))
}

/**
 * An Android app with no ScanAR or ScanKeychain plugin (the scanner takes the web runtime under ?mock=xr8, as in
 * tests/mock-export-offline-shell.spec.ts), holding `items` in its web storage before any page script runs.
 */
async function androidApp(page: Page, items: Record<string, string>): Promise<void> {
  await page.addInitScript((kept) => {
    ;(window as unknown as Record<string, unknown>).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {},
    }
    for (const [key, value] of Object.entries(kept)) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value)
    }
  }, items)
}

/** A Portal sign-in the app holds: made-up tokens, for Ada, with the Scan server it found (or null for none). */
function portalSignIn(scan: string | null): string {
  return JSON.stringify({
    portal: 'https://portal.example.org',
    accessToken: 'made-up-access-token',
    refreshToken: 'made-up-refresh-token',
    expiresAt: Date.now() + 3_600_000,
    device: 'urn:ci:device:hub-1',
    scan,
    account: 'Ada',
  })
}

const settings = (page: Page) => page.locator('.fp-page.fp-settings').last()
const row = (page: Page, title: string) => settings(page).locator('.fp-row').filter({ has: page.locator('.fp-row-title', { hasText: new RegExp(`^${title}$`) }) })

/** Opens the scanner on Home, then Home's Settings, where the account is. */
async function openSettingsFromHome(page: Page): Promise<void> {
  await page.goto('/?mock=xr8')
  await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click({ timeout: 30_000 })
  await expect(page.getByRole('heading', { level: 1, name: SETTINGS_COPY.title })).toBeVisible()
}

/** Opens Settings' Account row once the account has been read (the row is drawn only then), on the account page. */
async function openAccount(page: Page): Promise<void> {
  await row(page, SETTINGS_COPY.account).click({ timeout: 15_000 })
  await expect(settings(page).getByRole('heading', { level: 1, name: ACCOUNT_COPY.title })).toBeVisible()
}

test.describe("Account in Home's Settings, without onboarding", () => {
  test.setTimeout(90_000)

  test("signed out in a browser, Account offers sign-in and goes to the server's sign-in page", async ({ page }) => {
    await whoami(page, 401, { error: 'not signed in' })
    await page.route('**/authenticate/oidc**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Sign in</title>' }))
    await openSettingsFromHome(page)
    await expect(page.locator('#onboarding-overlay')).toBeHidden()
    await openAccount(page)

    const account = settings(page)
    await expect(account).toContainText(ACCOUNT_COPY.signInLine)
    await expect(account.getByRole('button', { name: ACCOUNT_COPY.signOut })).toHaveCount(0)
    // A browser that is not signed in goes to its server's sign-in page, not to a dialog.
    await account.getByRole('button', { name: ACCOUNT_COPY.signIn }).click()
    await expect(page).toHaveURL(/\/authenticate\/oidc\?redirect=%2F$/)
  })

  test('signed in in a browser, Account names the account and offers Sign out', async ({ page }) => {
    await whoami(page, 200, { sub: 'user-1', name: 'Ada' })
    await openSettingsFromHome(page)
    await openAccount(page)

    const account = settings(page)
    await expect(account.getByText('Signed in as Ada.')).toBeVisible()
    await expect(account.getByRole('button', { name: ACCOUNT_COPY.signOut })).toBeVisible()
    await expect(account.getByRole('button', { name: ACCOUNT_COPY.signIn })).toHaveCount(0)
    // Back is Settings, as every Settings page's is.
    await account.locator('.fp-topbar').getByRole('button', { name: SETTINGS_COPY.title }).click()
    await expect(page.getByRole('heading', { level: 1, name: SETTINGS_COPY.title })).toBeVisible()
    await expect(page.locator('.fp-page.fp-settings')).toHaveCount(1)
  })

  test('with sign-in off at the server, Settings has no Account row, as the editor removes its chip', async ({ page }) => {
    await whoami(page, 404, { error: 'not found' })
    let asked = 0
    page.on('requestfinished', (request) => { if (request.url().endsWith('/authenticate/whoami')) asked++ })
    await page.goto('/?mock=xr8')
    const settingsBtn = page.locator('#home-topbar').getByRole('button', { name: 'Settings' })
    await expect(settingsBtn).toBeVisible({ timeout: 30_000 })
    const before = asked
    await settingsBtn.click()
    await expect(page.getByRole('heading', { level: 1, name: SETTINGS_COPY.title })).toBeVisible()
    // Settings draws before whoami answers, and draws no row for "off", so an absent row says nothing until Settings
    // has asked whoami itself.
    await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(before)
    await expect(row(page, SETTINGS_COPY.accountDeletion)).toBeVisible()
    await expect(row(page, SETTINGS_COPY.account)).toHaveCount(0)
  })

  test('in the Android app, a Portal sign-in that found no Scan server: Account names it, and nothing found on it', async ({ page }) => {
    await androidApp(page, { [PORTAL_SESSION_KEY]: portalSignIn(null) })
    // Nothing here may reach a Portal: no renewal, and no sign-out.
    await page.route('https://portal.example.org/**', (route) => route.abort())
    await openSettingsFromHome(page)

    await openAccount(page)
    const account = settings(page)
    await expect(account.getByText('Signed in as Ada.')).toBeVisible()
    // The sign-in found nothing, so there is no "Found on your account" line.
    await expect(account).not.toContainText('Found on your account')
    await expect(account.getByRole('button', { name: ACCOUNT_COPY.signOut })).toBeVisible()
  })

  test('phone developer tools keep capture controls and omit pages missing from the app bundle', async ({ page }) => {
    await androidApp(page, {})
    await openSettingsFromHome(page)
    await row(page, 'About').tap()
    await row(page, 'Developer tools').tap()
    await expect(settings(page).getByRole('switch', { name: 'Auto photos' })).toBeVisible()
    await expect(settings(page)).not.toContainText(/Camera check|Compass bench|Smoke page|Gimbal link/)
  })

  test('in the Android app, signed out at its server, Account offers the Portal sign-in', async ({ page }) => {
    await androidApp(page, { [SCAN_SERVER_KEY]: SCAN })
    await page.route(`${SCAN}/**`, (route) => (
      route.request().url().endsWith('/authenticate/whoami')
        ? route.fulfill({ status: 401, json: { error: 'not signed in' } })
        : route.fulfill({ status: 404, json: { error: 'not found' } })
    ))
    await openSettingsFromHome(page)
    await openAccount(page)

    const account = settings(page)
    await expect(account).toContainText(ACCOUNT_COPY.signInLine)
    await expect(account.getByRole('button', { name: ACCOUNT_COPY.signIn })).toBeVisible()
    await expect(account.getByRole('button', { name: ACCOUNT_COPY.signOut })).toHaveCount(0)
  })
})

test.describe('Help from More during a walk', () => {
  test.setTimeout(90_000)

  test("More's Scanning tips is thumb-sized and opens Help, which says how to sign in", async ({ page }) => {
    await whoami(page, 200, { sub: 'user-1', name: 'Ada' })
    await startArScan(page, { waitForPoints: false })
    await openScanMore(page)

    const more = page.locator('dialog.fp-more-sheet')
    const tips = more.locator('.fp-row').filter({ has: page.locator('.fp-row-title', { hasText: new RegExp(`^${WALK_COPY.tips}$`) }) })
    // The sheet rises into place: measure where it comes to rest.
    await more.evaluate((sheet) => Promise.all(sheet.getAnimations({ subtree: true }).map((animation) => animation.finished)))
    // Held to the sheet's rules (tests/ar-scan.spec.ts): thumb-sized and on the screen.
    const viewport = page.viewportSize()!
    const box = (await tips.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(47)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)

    await tips.click()
    await expect(more).toBeHidden()
    const help = page.getByRole('dialog', { name: 'Help' })
    await expect(help).toBeVisible()
    await expect(help.getByRole('heading', { level: 3 })).toHaveText(['Scanning', 'Signing in', 'The controls'])
    await expect(help.getByText('Walk slowly.', { exact: true })).toBeVisible()
    await expect(help).toContainText('Tap Settings at the top of Home.')
  })

  test('with sign-in off at the server, Help says there is nothing to sign in to', async ({ page }) => {
    await whoami(page, 404, { error: 'not found' })
    await startArScan(page, { waitForPoints: false })
    // The page keeps the account's state for Help (src/ui/account-chip.ts) once whoami has answered.
    await expect(page.locator('body')).toHaveAttribute('data-account', 'hidden')
    await openScanMore(page)
    await page.locator('dialog.fp-more-sheet .fp-row-title', { hasText: new RegExp(`^${WALK_COPY.tips}$`) }).click()
    const help = page.getByRole('dialog', { name: 'Help' })
    await expect(help).toContainText(NO_SIGN_IN_TEXT)
    await expect(help).not.toContainText('Tap Settings at the top of Home.')
  })
})

test('signing out hides mirrored room names immediately, after a redirect and on a direct project link', async ({ page }) => {
  const place = {
    projectId: 'proj-1', name: 'Private place', floors: [], createdAt: 1, updatedAt: 2,
    areas: [{ areaId: 'area-1', name: 'Twilight kitchen', kind: 'room' }],
  }
  let signedIn = true
  let redirects = 0
  await page.route('**/authenticate/whoami', route => route.fulfill(signedIn
    ? { status: 200, json: { sub: 'user-1', name: 'Ada' } }
    : { status: 401, json: {} }))
  await page.route('**/authenticate/logout', route => {
    signedIn = false
    return route.fulfill({ status: 200, json: {} })
  })
  await page.route('**/projects', route => {
    if (signedIn) return route.fulfill({ json: [place] })
    redirects++
    return route.fulfill({ status: 302, headers: { location: '/hub-sign-in' } })
  })
  await page.route('**/hub-sign-in', route => route.fulfill({ contentType: 'text/html', body: '<title>Sign in</title>' }))
  await page.route('**/projects/*/world', route => {
    const scans = signedIn && route.request().url().endsWith('/projects/proj-1/world')
      ? [{ scanId: 'scan-1', filename: 'scan-1.glb', areaId: 'area-1', capturedAt: new Date().toISOString() }] : []
    return route.fulfill({ json: { scans, things: [], jobs: [], editPatches: [] } })
  })
  const url = '/?mock=xr8&project=proj-1'
  const home = page.locator('#start-screen')
  await page.goto(url)
  await expect(home).toContainText('Twilight kitchen', { timeout: 30_000 })
  await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
  await openAccount(page)
  await settings(page).getByRole('button', { name: ACCOUNT_COPY.signOut }).click()
  await expect.poll(() => redirects).toBeGreaterThan(0)
  await expect(home).not.toContainText(/Private place|Twilight kitchen/)
  const before = redirects
  await page.goto(url)
  await expect.poll(() => redirects, { timeout: 30_000 }).toBeGreaterThan(before)
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await expect(home).not.toContainText(/Private place|Twilight kitchen/)
  await page.locator('.fp-place-switch').click({ timeout: 5_000 })
  const places = page.getByRole('dialog', { name: 'Your places' })
  await expect(places).toBeVisible()
  await expect(places).not.toContainText(/Private place|Twilight kitchen/)
})

test('Past scans keeps an interrupted walk private until its owner returns', async ({ page }) => {
  let user = 'user-a'
  // Destination binding adds ?optional=1. Both reads must see the same synthetic session.
  await page.route(url => url.pathname === '/authenticate/whoami', route => route.fulfill(user
    ? { status: 200, json: { sub: user } } : { status: 401, json: {} }))
  await page.route('**/authenticate/logout', route => {
    user = ''
    return route.fulfill({ json: {} })
  })
  await page.route('**/projects', route => route.fulfill(user ? { json: [] } : { status: 401, json: {} }))
  await startArScan(page, { waitForPoints: false })
  await page.waitForFunction(() => typeof (window as unknown as { __playwright_hooks?: { placeThings?: unknown } }).__playwright_hooks?.placeThings === 'function')
  await page.evaluate(() => {
    const hooks = (window as unknown as {
      __playwright_hooks: { placeThings(things: Array<{ label: string; x: number; y: number; z: number }>): Promise<boolean> }
    }).__playwright_hooks
    return hooks.placeThings([{ label: 'Local bench', x: 0.4, y: 0.6, z: -8 }])
  })
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
  const past = page.getByRole('button', { name: 'Past scans' })
  await page.reload()
  await expect(past).toBeVisible({ timeout: 15_000 })
  await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
  await openAccount(page)
  await settings(page).getByRole('button', { name: ACCOUNT_COPY.signOut }).click()
  await expect.poll(() => user).toBe('')
  await expect(page.locator('#home-notice-kept-walk')).toHaveCount(0)
  for (user of ['', 'user-b', 'user-a']) {
    await page.reload()
    await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled', { timeout: 15_000 })
    if (user !== 'user-a') await expect(past).toHaveCount(0)
  }
  await past.click()
  await page.locator('.ui-hist-header').first().click()
  await expect(page.locator('#history-body')).toContainText('Local bench')
})
