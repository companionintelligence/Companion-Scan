import type { Page } from '@playwright/test'

/**
 * Keep the actual server manifests, geometry, optimizer and edit log. The shared
 * default Place grows with unrelated uploads, making a four-load round trip take
 * minutes on software WebGL. Limit only the set of scans drawn in this browser.
 */
export async function drawSeededScans(page: Page, keep: (file: string) => boolean): Promise<void> {
  await page.route(/\/worlds\/default(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const world = await response.json() as { scans: Array<{ filename: string }> }
    const scans = world.scans.filter((scan) => keep(scan.filename))
    await route.fulfill({ response, json: { ...world, scans } })
  })
}
