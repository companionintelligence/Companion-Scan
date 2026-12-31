import { test, expect } from '@playwright/test'
import { askPage, openAsk } from './support/editor-page'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block' })
for (const width of [1440, 390]) {
  test('the assistant stands in the scene, with one conversation and one text box, at ' + width, async ({ page }) => {
    // Three figures are fetched and drawn, here without a graphics card.
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: 844 })
    const home = await sampleHome(page)
    await openSampleHome(page)
    await expect(page.getByRole('button', { name: 'Guide', exact: true }), 'the assistant is the only one in the bar').toHaveCount(0)
    await openAsk(page)
    const panel = askPage(page)
    const asset = (guide: string) =>
      page.waitForResponse((r) => new URL(r.url()).pathname === '/guides/' + guide + '.glb' && r.ok())
    const actor = asset('oscar')
    await panel.getByRole('button', { name: 'Show in the scene' }).click()
    await actor
    await expect(panel.getByRole('textbox')).toHaveCount(1)
    for (const name of ['June', 'Iris']) {
      const next = asset(name.toLowerCase())
      await panel.getByRole('button', { name, exact: true }).click()
      await next
      await expect(panel.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    if (width === 390) {
      // The lists and the assistant share the sheet: a tab away from each other, with a way out, and the figure stays up.
      await page.locator('#tab-btn-rooms').click()
      await expect(panel).toBeHidden()
      await expect(page.locator('#sidebar-close')).toBeInViewport({ ratio: 1 })
      for (const height of [844, 568]) {
        await page.setViewportSize({ width: height === 844 ? 390 : 320, height })
        await page.locator('#rooms-list .ed-row-main').first().click({ trial: true })
        await expect(page.locator('#rooms-list .ed-row-main').first()).toBeInViewport({ ratio: 1 })
      }
      await page.setViewportSize({ width, height: 844 })
      await page.locator('#sidebar-close').click()
      await expect(page.locator('#sidebar')).toHaveClass(/collapsed/)
      await openAsk(page)
      await expect(panel.getByRole('button', { name: 'Iris', exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    await panel.getByRole('button', { name: 'Move here' }).click()
    await panel.getByRole('button', { name: 'Face guide' }).click()
    await expect(panel.getByRole('button', { name: 'Back to scan' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('assistant-in-scene-' + width + '.png') })
    await panel.getByRole('button', { name: 'Back to scan' }).click()

    // The microphone opens only after what it does has been said.
    await panel.getByRole('button', { name: 'Talk', exact: true }).click()
    await expect(panel).toContainText('Your words are asked as if you had typed them.')
    await panel.getByRole('button', { name: 'Talk', exact: true }).click()

    // The panel's own box is the one the figure listens through too. What needs no model is answered here.
    const input = panel.getByRole('textbox', { name: 'Question' })
    await input.fill('Are you a real person?')
    await input.press('Enter')
    await expect(panel.getByRole('log')).toContainText('I’m an AI guide in Companion Scan.')
    await page.screenshot({ path: test.info().outputPath('assistant-answer.png') })

    await panel.getByRole('button', { name: 'Hide from the scene' }).click()
    await expect(panel.getByRole('button', { name: 'June', exact: true })).toHaveCount(0)
    await expect(panel.getByRole('log'), 'the conversation stays').toContainText('I’m an AI guide')
    expect(home.writes).toEqual([])
  })
}

test('with no Hub, a count is answered from the scan\'s labels, and any other question says what is missing', async ({ page }) => {
  await sampleHome(page)
  await page.route('**/worlds/*/ask', (route) => route.fulfill({ status: 503, json: { code: 'unconfigured' } }))
  await openSampleHome(page)
  await openAsk(page)
  const panel = askPage(page)
  const input = panel.getByRole('textbox', { name: 'Question' })
  await input.fill('How many unicorns in my house?')
  await input.press('Enter')
  await expect(panel.getByRole('log')).toContainText('No unicorn is labelled here.')
  await expect(panel.getByRole('log')).toContainText('From this scan’s labels')
  await input.fill('Write a poem about it')
  await input.press('Enter')
  await expect(panel.getByRole('status').first()).toContainText('Connect this Scan server to a Companion Hub model')
})
