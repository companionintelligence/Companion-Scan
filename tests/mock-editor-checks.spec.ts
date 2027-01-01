import { test, expect } from '@playwright/test'
import { askPage, openAsk } from './support/editor-page'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block', viewport: { width: 1376, height: 928 } })
test('a saved follow-up can be resumed privately and checked again without another model turn', async ({ page }) => {
  await page.routeWebSocket('**/events**', () => {})
  await sampleHome(page)
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
  await page.route('**/authenticate/whoami**', route => route.fulfill({ json: { name: 'Test operator', sub: 'mock-owner' } }))
  const first = { reference: 'a'.repeat(32), kind: 'lamp', capturedAt: '2026-11-10T18:00:00.000Z',
    device: 'iPhone', confidence: 'high', measured: true, needsReview: false }
  let asks = 0
  await page.route('**/worlds/project-home/ask', route => {
    asks++
    return route.fulfill({ json: { mode: 'evidence', answer: 'I found a saved lamp sighting.', citations: [first] } })
  })
  const second = { ...first, reference: 'b'.repeat(32), fromReference: first.reference, capturedAt: '2026-11-11T18:00:00.000Z',
    device: 'Quest', from: 'first sighting', distanceM: .4 }
  const check = { id: 'c'.repeat(32), checkpoint: 'd'.repeat(32), version: 'e'.repeat(32), intent: 'compare',
    review: { start: first, later: second, state: 'compare', next: 'Check both views and their calibration before inferring a move.' } }
  let confirmedAt: string | null = null
  const commands: string[] = []
  let stale = false
  await page.route('**/worlds/project-home/scene-checks', route => {
    expect(route.request().headers()['x-scan-owner']).toBe('mock-owner')
    const { command } = route.request().postDataJSON()
    commands.push(command.action)
    if (stale) return route.fulfill({ status: 409, json: {} })
    if (command.action === 'save') expect(command).toEqual({ action: 'save', intent: 'compare', reference: first.reference })
    if (command.action === 'confirm') confirmedAt = '2026-11-11T19:00:00.000Z'
    if (command.action === 'reopen') confirmedAt = null
    return route.fulfill({ json: { checks: [{ ...check, confirmedAt }] } })
  })
  await openSampleHome(page)
  const chat = askPage(page)
  await openAsk(page)
  const ask = chat.getByRole('textbox', { name: 'Question' })
  await ask.fill('Where is my lamp?')
  await ask.press('Enter')
  await chat.getByText('Follow up', { exact: true }).click()
  await chat.getByRole('button', { name: 'Compare visits' }).click()
  const card = chat.locator('.sc-check')
  await expect(card).toContainText('Two views to review')
  await expect(card.getByText('Use another agent')).toHaveCount(0)
  await card.getByText('Compare two sightings').click()
  await expect(card).toContainText('0.4 m from first sighting')
  await expect(card.getByRole('button', { name: /Show both/ })).toHaveCount(1)
  await page.screenshot({ path: test.info().outputPath('compare.png') })
  await card.getByRole('button', { name: 'I checked it' }).click()
  await expect(card).toContainText('You checked this')
  await expect(card).toContainText('Check both views and their calibration')
  await ask.fill('Resume my checks')
  await ask.press('Enter')
  await expect.poll(() => commands).toEqual(['save', 'confirm', 'list'])
  await card.getByRole('button', { name: 'Reopen' }).click()
  await expect(card).toContainText('Two views to review')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('button', { name: 'Ask Companion' }).first()).toBeVisible()
  if (!await chat.isVisible()) await openAsk(page)
  await chat.getByRole('button', { name: 'My follow-ups' }).click()
  await expect(card).toContainText('Two views to review')
  await expect(card).toBeVisible()
  await expect.poll(() => card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('phone.png') })
  stale = true
  await card.getByRole('button', { name: 'I checked it' }).click()
  await expect(chat).toContainText('Your selection changed')
  await expect(card).toHaveCount(0)
  expect(asks).toBe(1)
})
