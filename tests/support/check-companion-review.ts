/** Check the portable review with networking disabled, including its mobile navigation. */
import { chromium } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { rehearsals } from './companion-cases.ts'

const file = pathToFileURL(process.argv[2] || 'test-results/companion-sim/review.html')
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 990 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(file.href)
  for (const [i, scene] of rehearsals.entries()) {
    await page.locator('#pages button').nth(i).click()
    assert.equal(await page.locator('h1').textContent(), scene.title)
    assert.deepEqual(await page.locator('article h2').allTextContents(), [scene.question, scene.follow])
    assert.equal(await page.locator('#review').textContent(), scene.review)
    const changes = 'after' in scene ? scene.after.map(t => t.replace(/\?$/, ' (uncertain)')) : []
    assert.deepEqual(await page.locator('#conversation .observations span').allTextContents(), changes)
    for (const profile of ['0', '1']) {
      await page.selectOption('#device', profile)
      for (const step of ['Question', 'Evidence', 'Highlight']) {
        await page.getByRole('button', { name: step, exact: true }).click()
        const shot = page.locator('#shot')
        assert.equal(await shot.getAttribute('alt'), scene.title + ' · ' + step)
        await shot.evaluate((node: HTMLImageElement) => node.decode())
      }
    }
  }
  await page.locator('#pages button').first().click()
  if (process.argv[3]) await page.screenshot({ path: process.argv[3] + '/preview.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  for (const [index, scene] of rehearsals.entries()) {
    await page.selectOption('#choose', String(index))
    assert.equal(await page.locator('h1').textContent(), scene.title)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), scene.title)
  }
  if (process.argv[3]) await page.screenshot({ path: process.argv[3] + '/preview-mobile.png' })
  assert.deepEqual(errors, [])
  console.log('Verified offline navigation and ' + rehearsals.length * 6 + ' screenshots.')
} finally {
  await browser.close()
}
