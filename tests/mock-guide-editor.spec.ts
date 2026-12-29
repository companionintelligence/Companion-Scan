import { test, expect } from '@playwright/test'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block' })
for (const width of [1440, 390]) {
  test('Guide in an editable project is local and temporary at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const home = await sampleHome(page)
    await openSampleHome(page)
    const open = page.locator('#scan-room-guide')
    await expect(open).toBeVisible()
    const panel = page.getByRole('complementary', { name: 'Scan guide' })
    const asset = (guide: string) =>
      page.waitForResponse((r) => new URL(r.url()).pathname === '/guides/' + guide + '.glb' && r.ok())
    const actor = asset('oscar')
    await open.click({ timeout: 5000 })
    await actor
    await expect(panel).toBeVisible()
    const input = panel.getByRole('textbox', { name: 'Message your guide' })
    await input.fill('Which scans are visible?')
    await input.press('Enter')
    await expect(panel).toContainText('In view:')
    for (const name of ['June', 'Iris']) {
      const next = asset(name.toLowerCase())
      await panel.getByRole('button', { name, exact: true }).click()
      await next
      await expect(panel).toContainText('Talk with ' + name)
    }
    await panel.getByRole('button', { name: 'Move here' }).click()
    await panel.getByRole('button', { name: 'Face guide' }).click()
    await expect(panel.getByRole('button', { name: 'Back to scan' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('guide-editor.png') })
    await panel.getByRole('button', { name: 'Back to scan' }).click()
    await panel.getByRole('button', { name: 'Close guide' }).click()
    await expect(panel).toHaveCount(0)
    await expect(open).toHaveAttribute('aria-pressed', 'false')
    expect(home.writes).toEqual([])
  })
}
