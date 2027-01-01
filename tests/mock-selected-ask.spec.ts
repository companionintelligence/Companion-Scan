import { test, expect } from '@playwright/test'
import { openMovingTag, startArScan, withoutSavedPlaces } from './support/start-scan'

test.use({ serviceWorkers: 'block', viewport: { width: 411, height: 915 }, isMobile: true, hasTouch: true })
test.beforeEach(withoutSavedPlaces)

test('@rescan-replay a tap on the second of two matching objects binds Ask and its ring to only that tag', async ({ page }) => {
  const requests: { live: { focus?: { kind: string; token: string; ordinal: number } } }[] = []
  await page.route(/\/capture\/ask$/, route => {
    const body = route.request().postDataJSON()
    requests.push(body)
    return route.fulfill({ json: { focus: body.live.focus, answer: 'Compare the label on this camera.',
      actions: [{ id: 'find:camera' }] } })
  })
  await startArScan(page)
  await page.evaluate(() => {
    type Hooks = { placeThings(things: Array<{ label: string; x: number; y: number; z: number; description: string }>): Promise<boolean> }
    return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings([
      { label: 'camera', x: -1.2, y: 1, z: -8, description: 'private kit' },
      { label: 'camera', x: 0, y: 1.3, z: -8, description: 'secret asset' },
    ])
  })
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 2')
  await openMovingTag(page, 'camera:1', 'camera')
  await page.locator('dialog.fp-thing-card[open]').getByRole('button', { name: 'Ask about this' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await expect(chat.locator('.sc-selected')).toContainText('Selected · camera tag 2')
  await chat.getByRole('textbox', { name: 'Question' }).fill('What should I check on this one?')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat.locator('.sc-log')).toContainText('Compare the label')
  expect(requests).toHaveLength(1)
  expect(requests[0].live.focus).toEqual({ kind: 'camera', ordinal: 2, token: expect.stringMatching(/^[0-9a-f]{24}$/) })
  expect(JSON.stringify(requests)).not.toMatch(/private kit|secret asset|camera:1|test-1|worldPos/)
  await expect(chat.getByRole('button', { name: 'Find camera', exact: true })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('ask-selected.png') })
  await chat.locator('.sc-log').getByRole('button', { name: 'Show camera tag 2' }).tap()
  const ring = page.locator('.fp-ar.is-companion-match')
  await expect(ring).toHaveCount(1)
  await expect(ring).toHaveAttribute('data-key', 'camera:1')
  await expect(page.locator('.fp-guide-title')).toContainText('Follow the rings')
  await page.screenshot({ path: test.info().outputPath('show-selected.png') })
  await page.getByRole('button', { name: 'Ask Companion' }).tap()
  await chat.getByRole('button', { name: 'Clear selection' }).tap()
  await expect(chat.locator('.sc-log')).toBeEmpty()
  await expect(ring).toHaveCount(0)
})

test('@rescan-replay seeing a second camera again cannot confirm the selected camera', async ({ page }) => {
  await startArScan(page)
  const put = (first: number, second: number) => page.evaluate(({ first, second }) => {
    type Hooks = { placeThings(rows: object[]): Promise<boolean> }
    return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings([
      { label: 'camera', x: 0, y: 1.3, z: -8, captureIndex: first },
      { label: 'camera', x: .85, y: 1.3, z: -8, captureIndex: second },
    ])
  }, { first, second })
  await put(1, 1)
  await openMovingTag(page, 'camera:1', 'camera')
  await page.locator('dialog.fp-thing-card[open]').getByRole('button', { name: 'Ask about this' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  const guide = page.getByRole('region', { name: 'Companion guide' })
  const ask = async (question: string) => {
    await chat.getByRole('textbox', { name: 'Question' }).fill(question)
    await chat.getByRole('button', { name: 'Send question' }).tap()
  }
  await ask('Rescan this camera')
  await expect(guide).toContainText('Waiting for a new sighting')
  const ring = page.locator('.fp-ar.is-companion-match')
  await expect(ring).toHaveAttribute('data-key', 'camera:1')
  await put(2, 1)
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  await ask('Did you get this one?')
  await expect(chat.locator('.sc-log')).toContainText('Waiting for a new sighting')
  await put(2, 3)
  await expect(guide).toContainText('Tag confirmed')
  await ask('Did you get it?')
  await expect(chat.locator('.sc-log')).toContainText('dimensions are still unverified')
  await page.screenshot({ path: test.info().outputPath('ask-confirmed.png') })
})

test('@rescan-replay a late answer cannot target a different camera reusing the same bucket', async ({ page }) => {
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/selection-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body></body>',
  }))
  await page.goto('/selection-fixture')
  const result = await page.evaluate(async () => {
    const modulePath = '/src/agents/scene-companion.ts', focusPath = '/src/ar/walk-focus.ts'
    const { mountSceneCompanion } = await import(/* @vite-ignore */ modulePath) as typeof import('../src/agents/scene-companion')
    const { walkFocus } = await import(/* @vite-ignore */ focusPath) as typeof import('../src/ar/walk-focus')
    let identity = 'A'
    const focus = walkFocus(() => 'current', () => [{ key: 'bucket', name: 'camera', identity,
      point: { x: 0, y: 0, z: -2 }, unsure: false, pinned: false }],
      () => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }))
    const actions: string[] = []
    let resolve!: () => void
    let signal!: AbortSignal
    const companion = mountSceneCompanion({
      host: document.body, surface: 'scanner', scope: () => ({ key: 'current', walkKey: 'walk', label: 'Two cameras' }),
      focus, walkLabels: () => ['camera'], onAction: id => { actions.push(id) },
      ask: (_q, _h, s) => new Promise(done => {
        signal = s
        resolve = () => done({ answer: 'Stale result', cameraAction: 'show-selected' })
      }),
    })
    companion.open()
    const field = document.querySelector<HTMLTextAreaElement>('.scene-companion textarea')!
    document.querySelector<HTMLButtonElement>('.sc-selected button')!.click()
    field.value = 'Which one?'
    field.form!.requestSubmit()
    identity = 'B'
    companion.checkSelection()
    resolve()
    await new Promise(r => setTimeout(r, 0))
    const bound = focus.snapshot().focus
    const stale = document.body.textContent?.includes('Stale result')
    const draft = field.value
    companion.destroy()
    return { aborted: signal.aborted, actions, stale, selected: !!bound, draft }
  })
  expect(result).toEqual({ aborted: true, actions: [], stale: false, selected: false, draft: 'Which one?' })
})
