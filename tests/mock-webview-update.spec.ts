/**
 * The page the Android app shows when the phone's WebView is too old for the app (mobile/webview-update.html), in Chromium.
 * The engine picks the words with `@supports`, so the page is served with the rule it asks about renamed, as an engine
 * before Chrome 111 reads it. The app opens it at #chrome where the WebView comes from Chrome, as on most phones with
 * Android 7 to 9 (WebViewUpdatePage.java and its unit test).
 *
 * Run: npx playwright test --project=chromium-mock mock-webview-update
 */
import { readFileSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'

test.use({ viewport: { width: 411, height: 960 }, isMobile: true, hasTouch: true })

const PAGE = readFileSync(new URL('../mobile/webview-update.html', import.meta.url), 'utf8')

async function open(page: Page, hash: string, engine: 'old' | 'new' = 'old'): Promise<void> {
  const body = engine === 'old' ? PAGE.replace('color-mix(in srgb, red, red)', 'not-in-this-engine(red)') : PAGE
  await page.route('**/webview-update.html', (route) => route.fulfill({ contentType: 'text/html', body }))
  await page.goto(`/webview-update.html${hash}`)
}

for (const [hash, app, id, other] of [
  ['', 'Android System WebView', 'com.google.android.webview', 'Chrome'],
  ['#chrome', 'version of Chrome', 'com.android.chrome', 'WebView'],
] as const) {
  test(`an engine that is too old, at "${hash}": the page names ${id} alone and links to it`, async ({ page }) => {
    await open(page, hash)
    await expect(page.getByRole('heading')).toHaveText('Companion Scan can\'t run on this phone yet')
    const words = page.locator('p:visible')
    await expect(words).toHaveText([`It needs a newer ${app}. Update it from Google Play, then open the app again.`])
    await expect(words).not.toContainText(other)
    const link = page.getByRole('link')
    await expect(link).toHaveCount(1)
    await expect(link).toHaveText('Open Google Play')
    await expect(link).toHaveAttribute('href', `https://play.google.com/store/apps/details?id=${id}`)
    expect(await page.evaluate(() => scrollY), 'the page opens at its top').toBe(0)
  })

  test(`a new enough engine, at "${hash}": the app didn't open, and there is nothing to update`, async ({ page }) => {
    await open(page, hash, 'new')
    await expect(page.getByRole('heading')).toHaveText('Companion Scan didn\'t open')
    await expect(page.locator('p:visible')).toHaveText(['Close it, then open it again.'])
    await expect(page.getByRole('link')).toHaveCount(0)
  })
}
