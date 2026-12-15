/**
 * WebKit sizes an auto-height dialog with a zero flex basis differently from Chromium.
 * Exercise real hit testing in the body between the pinned title and action.
 * Run with npx playwright test --project=webkit-iphone15 tests/footprint-sheet.spec.ts
 */
import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'

for (const height of [960, 320]) {
  test(`More keeps its rows reachable between header and actions at ${height}px`, async ({ page }) => {
    await page.setViewportSize({ width: 411, height })
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1">
      <body class="page-scan">
        <dialog class="fp-sheet fp-more-sheet">
          <div class="fp-sheet-top"><div class="fp-sheet-head">More</div></div>
          <div class="fp-sheet-body">
            <div style="height:144px"></div>
            <button class="fp-row" id="add-thing-btn" style="height:56px">Add a thing</button>
            <div style="height:112px"></div>
          </div>
          <div class="fp-sheet-actions"><button class="fp-btn">Done</button></div>
        </dialog>
      </body>`)
    await page.addStyleTag({ path: resolve('public/styles/app.css') })
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal())
    const body = page.locator('.fp-sheet-body')
    expect(await body.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(56)
    await page.getByRole('button', { name: 'Add a thing' }).click({ timeout: 5_000 })
    await expect(page.getByRole('button', { name: 'Done' })).toBeInViewport()
  })
}
