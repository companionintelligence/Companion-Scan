/**
 * What the splat specs (mock-splat-train, mock-splat-toolbox, mock-editor-quality) share.
 *
 * They skip without the synthetic splat fixture (scripts/make-splat-fixture.mjs). They looked for it in the repo's
 * scans/ only, but scripts/test-box.mjs generates it on every run into its own store (.test-run/scans), which is the
 * one its API server serves: under `npm run test:box` they skipped unless the repo's scans/ happened to hold a copy as
 * well. `splatFixtureServed` asks the server instead, as mock-floor-plan.spec.ts does, which works for the box and a
 * dev server alike.
 */
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openEditorTab, openScanPanel } from './editor-page'

/**
 * Whether the server under test serves `/scans/<name>`. With API_URL it is asked; without, the file is looked for in
 * the repo's scans/, where `npm run test:splat:make-fixture` writes the fixture for a dev server.
 */
export async function splatFixtureServed(name: string): Promise<boolean> {
  const apiUrl = process.env['API_URL'] ?? ''
  if (!apiUrl) return existsSync(join(process.cwd(), 'scans', name))
  const reply = await fetch(`${apiUrl}/scans/${name}`).catch(() => null)
  return reply?.ok === true
}

/**
 * The Splat tools section is a <details> that starts closed, so every control in it is hidden until it is opened.
 * Open it the way a person does, by its summary, unless it is open already.
 */
export async function openSplatTools(page: Page): Promise<void> {
  const section = page.locator('#splat-toolbox-section')
  if (!(await section.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await section.locator(':scope > summary').click()
  }
  await expect(section).toHaveJSProperty('open', true)
}

/** Wait for the initial Place to settle before toggling the Scans panel. */
export async function openSplatFixture(page: Page): Promise<void> {
  await page.goto('/viewer.html?world=default')
  const scan = page.locator('.scan-item[data-filename="splat-fixture.glb"]')
  await expect(scan).toBeAttached({ timeout: 30_000 })
  await openEditorTab(page, 'scans')
  await scan.click()
  await openScanPanel(page)
}
