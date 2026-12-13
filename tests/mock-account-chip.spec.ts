/**
 * The Companion Account chip on the scanner's start screen, and Account and Help in its More sheet (G11 and G2):
 * src/ui/account-chip.ts and src/ui/help-page.ts, driven in a browser and in a faked Android app. Which state each
 * sign-in shows, and that the words are the account screen's own, is unit-tested in
 * tests/unit/node/account_chip.test.ts and tests/unit/node/help_page.test.ts; this checks the page draws and opens them.
 *
 * Onboarding is skipped under ?mock (src/main.ts), so every chip here is reached without it. No Portal is asked
 * anything: the app's code sign-in is never started, and nothing is signed out. Every name and token is made up.
 *
 * Run: npx playwright test --project=chromium-mock mock-account-chip
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { PORTAL_SESSION_KEY, SCAN_SERVER_KEY } from '../src/shared/storage-keys'
import { openScanMore } from './support/scan-more'
import { dismissPlacePicker } from './support/start-scan'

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

interface Box { id: string; x: number; y: number; right: number; bottom: number; width: number; height: number }

/** Where each visible element of `locator` is drawn, by id (or tag name). */
async function boxes(locator: Locator): Promise<Box[]> {
  return locator.evaluateAll((elements) => elements
    .filter((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')
    .map((element) => {
      const rect = element.getBoundingClientRect()
      return { id: element.id || element.tagName, x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
    }))
}

function apart(a: Box, b: Box): boolean {
  return a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y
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

test.describe('the Companion Account chip and Help, without onboarding', () => {
  test.setTimeout(90_000)

  test("signed out in a browser, the chip is on the start screen and goes to the server's sign-in page", async ({ page }) => {
    await whoami(page, 401, { error: 'not signed in' })
    await page.route('**/authenticate/oidc**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Sign in</title>' }))
    await page.goto('/?mock=xr8')

    const chip = page.locator('#start-account-chip')
    await expect(chip).toBeVisible({ timeout: 15_000 })
    await expect(chip).toHaveAttribute('data-state', 'signed-out')
    await expect(chip).toHaveAccessibleName('Companion Account: Not signed in.')
    await expect(page.locator('#onboarding-overlay')).toBeHidden()
    // An icon: the start screen's word budget (tests/mock-scanner-startup-budget.spec.ts) gains nothing.
    expect((await chip.innerText()).trim()).toBe('')

    // A thumb-sized target at the top left, clear of the start screen's own content and of the help button.
    const viewport = page.viewportSize()!
    const [drawn] = await boxes(chip)
    expect(drawn!.width).toBeGreaterThanOrEqual(44)
    expect(drawn!.height).toBeGreaterThanOrEqual(44)
    expect(drawn!.x).toBeGreaterThanOrEqual(0)
    expect(drawn!.y).toBeGreaterThanOrEqual(0)
    expect(drawn!.right).toBeLessThanOrEqual(viewport.width)
    // The title block is read by what it draws: its own box is as wide as the title, and reaches up beside the chip where
    // only the centred mark is drawn.
    for (const other of await boxes(page.locator('#start-screen > :not(#start-account-chip):not(#start-brand), #start-brand > *, #help-btn'))) {
      expect(apart(drawn!, other), `the chip and #${other.id} do not overlap`).toBeTruthy()
    }

    await chip.click()
    await expect(page).toHaveURL(/\/authenticate\/oidc\?redirect=%2F$/)
  })

  test('signed in in a browser, the chip names the account and opens the account screen; More has Account and Help', async ({ page }) => {
    await whoami(page, 200, { sub: 'user-1', name: 'Ada' })
    await page.goto('/?mock=xr8')

    const chip = page.locator('#start-account-chip')
    await expect(chip).toHaveAttribute('data-state', 'signed-in', { timeout: 15_000 })
    await expect(chip).toBeVisible()
    await expect(chip).toHaveAccessibleName('Companion Account: Signed in as Ada.')
    await chip.click()
    const account = page.getByRole('dialog', { name: 'Companion Account' })
    await expect(account.getByText('Signed in as Ada.')).toBeVisible()
    await expect(account.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await account.getByRole('button', { name: 'Done' }).click()
    await expect(account).toHaveCount(0)

    // The More sheet is on the capture screen.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.click('#start-ar-btn')
    await dismissPlacePicker(page)
    await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 10_000 })
    await openScanMore(page)

    const item = page.locator('#account-rail-btn')
    await expect(item).toBeVisible()
    await expect(item).toHaveAccessibleName('Account: Signed in as Ada.')
    await expect(item.locator('.rail-state')).toHaveText('Ada')

    // Account and Help are held to the sheet's rules (tests/ar-scan.spec.ts): thumb-sized, above the bar, apart.
    const viewport = page.viewportSize()!
    const barTop = Math.min(...(await boxes(page.locator('#scan-bar > *'))).map((box) => box.y))
    const sheet = await boxes(page.locator('#scanner-action-rail > button, #scanner-action-rail > a'))
    const ours = sheet.filter((box) => box.id === 'account-rail-btn' || box.id === 'help-rail-btn')
    expect(ours.map((box) => box.id)).toEqual(['account-rail-btn', 'help-rail-btn'])
    for (const box of ours) {
      expect(box.width, box.id).toBeGreaterThanOrEqual(47)
      expect(box.height, box.id).toBeGreaterThanOrEqual(47)
      expect(box.y, box.id).toBeGreaterThanOrEqual(0)
      expect(box.bottom, box.id).toBeLessThanOrEqual(barTop)
      expect(box.right, box.id).toBeLessThanOrEqual(viewport.width)
      for (const other of sheet.filter((each) => each.id !== box.id)) {
        expect(apart(box, other), `${box.id} and ${other.id} do not overlap`).toBeTruthy()
      }
    }

    await item.click()
    await expect(page.getByRole('dialog', { name: 'Companion Account' }).getByText('Signed in as Ada.')).toBeVisible()
    await page.getByRole('dialog', { name: 'Companion Account' }).getByRole('button', { name: 'Done' }).click()

    await openScanMore(page)
    await page.click('#help-rail-btn')
    const help = page.getByRole('dialog', { name: 'Help' })
    await expect(help).toBeVisible()
    await expect(help.getByRole('heading', { level: 3 })).toHaveText(['Scanning', 'Signing in', 'The controls'])
    await expect(help.getByText('Walk slowly.', { exact: true })).toBeVisible()
  })

  test('with sign-in off at the server, neither is shown, as the editor removes its chip', async ({ page }) => {
    await whoami(page, 404, { error: 'not found' })
    await page.goto('/?mock=xr8')
    const chip = page.locator('#start-account-chip')
    // Drawn, and hidden: data-state is set once whoami has answered.
    await expect(chip).toHaveAttribute('data-state', 'hidden', { timeout: 15_000 })
    await expect(chip).toBeHidden()
    await expect(page.locator('#account-rail-btn')).toBeHidden()
  })

  test('in the Android app, a Portal sign-in that found no Scan server says so on the chip and on the account screen', async ({ page }) => {
    await androidApp(page, { [PORTAL_SESSION_KEY]: portalSignIn(null) })
    // Nothing here may reach a Portal: no renewal, and no sign-out.
    await page.route('https://portal.example.org/**', (route) => route.abort())
    await page.goto('/?mock=xr8')

    const chip = page.locator('#start-account-chip')
    await expect(chip).toHaveAttribute('data-state', 'no-server', { timeout: 15_000 })
    await expect(chip).toBeVisible()
    await expect(chip).toHaveAccessibleName('Companion Account: Signed in as Ada. No Scan server was found for this sign-in.')
    await chip.click()
    const account = page.getByRole('dialog', { name: 'Companion Account' })
    await expect(account.getByText('Signed in as Ada.')).toBeVisible()
    await expect(account.getByText('No Scan server was found for this sign-in.')).toBeVisible()
    await expect(account.getByRole('button', { name: 'Look again' })).toBeVisible()
    await account.getByRole('button', { name: 'Done' }).click()
  })

  test('in the Android app, signed out at its server, the chip offers the Portal sign-in', async ({ page }) => {
    await androidApp(page, { [SCAN_SERVER_KEY]: SCAN })
    await page.route(`${SCAN}/**`, (route) => (
      route.request().url().endsWith('/authenticate/whoami')
        ? route.fulfill({ status: 401, json: { error: 'not signed in' } })
        : route.fulfill({ status: 404, json: { error: 'not found' } })
    ))
    await page.goto('/?mock=xr8')

    const chip = page.locator('#start-account-chip')
    await expect(chip).toHaveAttribute('data-state', 'signed-out', { timeout: 15_000 })
    await expect(chip).toBeVisible()
    await expect(chip).toHaveAccessibleName('Companion Account: Not signed in.')
  })
})
