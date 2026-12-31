/** Script only the reply and the sightings. Drive the actual scanner, AR marks, and sheet. */
import { test, expect, type Page } from '@playwright/test'
import { openMovingTag, startArScan, withoutSavedPlaces } from './support/start-scan'

test.use({ serviceWorkers: 'block', viewport: { width: 411, height: 915 }, isMobile: true, hasTouch: true })
test.beforeEach(withoutSavedPlaces)

// These two component fixtures mount the real sheet on document.body.
// Keep unrelated login navigation and Vite reloads out of their in-memory draft.
async function mountDraftHost(page: Page) {
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/draft-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body></body>',
  }))
  await page.goto('/draft-fixture')
}

test('a tracking reset preserves a draft for review and switching walks discards it', async ({ page }) => {
  await mountDraftHost(page)
  const values = await page.evaluate(async () => {
    const path = '/src/agents/scene-companion.ts'
    const { mountSceneCompanion } = await import(/* @vite-ignore */ path) as typeof import('../src/agents/scene-companion')
    let current = { key: 'kitchen/1', walkKey: 'kitchen', label: 'Kitchen' }
    const companion = mountSceneCompanion({
      host: document.body, surface: 'scanner', scope: () => current, walkLabels: () => ['table'],
      ask: async () => { throw new Error('A draft must never be sent automatically') },
    })
    try {
      companion.open('Which side of the table?')
      const input = document.querySelector<HTMLTextAreaElement>('.scene-companion:not([hidden]) textarea')!
      current = { ...current, key: 'kitchen/2' }
      companion.refresh()
      const sameWalk = input.value
      current = { key: 'office/1', walkKey: 'office', label: 'Office' }
      companion.refresh()
      return [sameWalk, input.value]
    } finally { companion.destroy() }
  })
  expect(values).toEqual(['Which side of the table?', ''])
})

test('resetting tracking cancels a pending answer and never runs its late camera action', async ({ page }) => {
  await mountDraftHost(page)
  const state = await page.evaluate(async () => {
    const path = '/src/agents/scene-companion.ts'
    const { mountSceneCompanion } = await import(/* @vite-ignore */ path) as typeof import('../src/agents/scene-companion')
    let key = 'kitchen/1'
    let answer!: () => void
    let calls = 0
    let aborted = false
    const actions: string[] = []
    const companion = mountSceneCompanion({
      host: document.body, surface: 'scanner', scope: () => ({ key, walkKey: 'kitchen', label: 'Kitchen' }),
      walkLabels: () => ['table'], onAction: id => { actions.push(id) },
      ask: (_, __, signal) => new Promise(resolve => {
        calls++
        signal.addEventListener('abort', () => { aborted = true })
        answer = () => resolve({ answer: 'Stale answer', cameraAction: 'find:table' })
      }),
    })
    try {
      companion.open('Find my table')
      const input = document.querySelector<HTMLTextAreaElement>('.scene-companion:not([hidden]) textarea')!
      input.form!.requestSubmit()
      key = 'kitchen/2'
      companion.refresh()
      answer()
      await new Promise(resolve => setTimeout(resolve, 0))
      return { calls, aborted, actions, draft: input.value, stale: document.body.innerText.includes('Stale answer') }
    } finally { companion.destroy() }
  })
  expect(state).toEqual({ calls: 1, aborted: true, actions: [], draft: 'Find my table', stale: false })
})

test('review before saving leaves the camera running and does not contact Ask or upload a scan', async ({ page }) => {
  await startArScan(page)
  await place(page, .28)
  const requests: string[] = []
  page.on('request', r => { if (/\/(capture\/ask|upload-scan)$/.test(r.url())) requests.push(r.url()) })
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await chat.getByRole('button', { name: 'Check before saving' }).tap()
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat.getByRole('log')).toContainText('On this device')
  await expect(chat.getByRole('log')).toContainText('3D photos')
  await expect(page.locator('dialog.fp-finish-sheet[open]')).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('before-saving.png') })
  await chat.getByRole('button', { name: 'Guide rescan' }).tap()
  await expect(page.getByRole('button', { name: 'Dismiss guide' })).toBeVisible()
  expect(requests).toEqual([])
})

test('a Check tap across a tracking reset cannot start a different guide', { tag: '@rescan-replay' }, async ({ page }) => {
  await mountDraftHost(page)
  const actions = await page.evaluate(async () => {
    const path = '/src/agents/scene-companion.ts'
    const { mountSceneCompanion } = await import(/* @vite-ignore */ path) as typeof import('../src/agents/scene-companion')
    let key = 'room/1'
    const calls: string[] = []
    const companion = mountSceneCompanion({
      host: document.body, surface: 'scanner', scope: () => ({ key, walkKey:'room', label:'Room' }),
      walkLabels: () => ['cabinet'], guiding: () => key === 'room/1',
      ask: async () => { calls.push('ask'); return { answer: '' } }, onAction: id => calls.push(id),
    })
    try {
      companion.open()
      const button = document.querySelector<HTMLButtonElement>('.sc-walk-tools [aria-label="Check rescan"]')!
      key = 'room/2'
      button.click()
      return calls
    } finally { companion.destroy() }
  })
  expect(actions).toEqual([])
})

test('a Guide tap can cross a tracking reset, but cannot cross walks', { tag: '@rescan-replay' }, async ({ page }) => {
  await page.goto('/?onboarding=0')
  const actions = await page.evaluate(async () => {
    const path = '/src/agents/scene-companion.ts'
    const { mountSceneCompanion } = await import(/* @vite-ignore */ path) as typeof import('../src/agents/scene-companion')
    let current = { key: 'garden/1', walkKey: 'garden', label: 'Garden' }
    const calls: string[] = []
    const companion = mountSceneCompanion({
      host: document.body, surface: 'scanner', scope: () => current, walkLabels: () => ['bench'],
      ask: async () => ({ answer: '' }), onAction: id => calls.push(current.key + '/' + id),
    })
    try {
      // Click before the periodic scope refresh. A tap can land on the icon.
      companion.open()
      const button = document.querySelector<HTMLButtonElement>('.scene-companion:not([hidden]) .sc-walk-tools [aria-label="Guide rescan"]')!
      current = { ...current, key: 'garden/2' }
      button.querySelector('svg')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      companion.open()
      current = { key: 'workshop/1', walkKey: 'workshop', label: 'Workshop' }
      button.click()
      return calls
    } finally { companion.destroy() }
  })
  expect(actions).toEqual(['garden/2/guide'])
})

async function observe(page: Page, names: string[]) {
  return page.evaluate(labels => {
    type Hooks = { placeThings(things: Array<{ label: string, x: number, y: number, z: number }>): Promise<boolean> }
    return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(
      labels.map((label, i) => ({ label, x: .4 * i, y: 1, z: -8 })))
  }, names)
}

async function place(page: Page, confidence: number, crowd = false) {
  await page.evaluate(({ confidence, crowd }) => {
    type Hooks = { placeThings(things: Array<{ label: string, x: number, y: number, z: number, confidence?: number, captureIndex?: number }>): Promise<boolean> }
    return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings([
      { label: 'chair', x: 0, y: 1.3, z: -8, confidence, captureIndex: confidence < .5 ? 1 : 2 },
      { label: 'lamp', x: 0, y: crowd ? 1.3 : .5, z: -8 },
    ])
  }, { confidence, crowd })
}

async function ask(page: Page, action: string, crowd = false) {
  let sends = 0
  await page.route(/\/capture\/ask$/, route => {
    sends++
    return route.fulfill({ json: { answer: 'Review the chair.', actions: [{ id: 'guide' }, { id: 'find:chair' }] } })
  })
  await startArScan(page)
  await place(page, .28, crowd)
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 2')
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  if (action === 'Guide rescan') await chat.getByRole('button', { name: 'What should I scan next?' }).tap()
  else await chat.getByRole('textbox', { name: 'Question' }).fill('Which things need checking?')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  if (action !== 'Guide rescan') {
    await expect(page.locator('.fp-guide')).toBeHidden()
    await chat.getByRole('button', { name: action }).tap()
  }
  await expect(chat).toBeHidden()
  return () => sends
}

test('scan-next reply automatically starts the camera guide and waits for a fresh sighting', async ({ page }) => {
  const sends = await ask(page, 'Guide rescan')
  const guide = page.getByRole('region', { name: 'Companion guide' })
  await expect(guide).toContainText('Try another angle on the chair')
  await expect(page.locator('.fp-ar.is-companion-match[aria-label="chair"] .fp-ar-word')).toHaveText('chair?')
  await expect(page.locator('.fp-ar[aria-label="lamp"]')).not.toHaveClass(/is-companion-match/)
  await page.screenshot({ path: test.info().outputPath('before.png') })
  await place(page, .95)
  await expect(guide).toContainText('Unsure → clearer')
  await page.screenshot({ path: test.info().outputPath('after.png') })
  await guide.getByRole('button', { name: 'Next' }).tap()
  await expect(guide).toContainText('Tiles seen')
  await guide.getByRole('button', { name: 'Dismiss guide' }).tap()
  await expect(guide).toBeHidden()
  await expect(page.locator('.is-companion-match')).toHaveCount(0)
  expect(sends()).toBe(1)
})

test('find highlights a group, then lists only the requested kind', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const sends = await ask(page, 'Find chair', true)
  const guide = page.getByRole('region', { name: 'Companion guide' })
  await expect(guide).toContainText('Tags · 1 → 1')
  await expect(page.locator('.fp-ar.is-companion-match .fp-ar-count')).toHaveText('2')
  await page.screenshot({ path: test.info().outputPath('group.png') })
  await guide.getByRole('button', { name: 'List' }).tap()
  const sheet = page.locator('dialog.fp-things-sheet[open]')
  await expect(sheet).toContainText(/chair/i)
  await expect(sheet).not.toContainText(/lamp/i)
  expect(sends()).toBe(1)
})

test('List opens once when the camera feed moves on touch release', async ({ page }) => {
  const sends = await ask(page, 'Find chair')
  const list = page.getByRole('region', { name: 'Companion guide' }).getByRole('button', { name: 'List' })
  const sheet = page.locator('dialog.fp-things-sheet[open]')
  // The camera can reframe between finger-up and WebKit's synthetic mouse click.
  // Shift the projected feed at release, after the button has received the touch.
  const bottom = await list.evaluate(button => {
    const guide = button.closest<HTMLElement>('.fp-guide')!
    const bottom = button.getBoundingClientRect().bottom
    document.addEventListener('touchend', () => {
      guide.style.top = bottom + 'px'
    }, { once: true })
    return bottom
  })
  await list.tap()
  await expect(sheet).toHaveCount(1)
  await expect(sheet).toContainText(/chair/i)
  await expect(sheet).not.toContainText(/lamp/i)
  expect(await page.locator('.fp-guide-step').evaluate(button => button.getBoundingClientRect().top)).toBeGreaterThan(bottom)
  await sheet.getByRole('button', { name: 'Close' }).tap()
  await expect(sheet).toHaveCount(0)
  await expect(list).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(sheet).toHaveCount(1)
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(sheet).toHaveCount(0)
  await list.click()
  await expect(sheet).toHaveCount(1)
  expect(sends()).toBe(1)
})

test('a direct highlight immediately returns to live rings and the local picker never contacts the Hub', async ({ page }) => {
  let sends = 0
  await page.route(/\/capture\/ask$/, route => { sends++; return route.abort() })
  await startArScan(page)
  await place(page, .95)
  const open = page.getByRole('button', { name: 'Ask Companion' })
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  const guide = page.getByRole('region', { name: 'Companion guide' })
  await open.tap()
  await chat.getByRole('textbox', { name: 'Question' }).fill('Please highlight the chairs.')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat).toBeHidden()
  await expect(guide).toContainText('Follow the rings')
  await expect(guide).toBeInViewport()
  await expect(guide.getByRole('button', { name: 'List' })).toBeVisible()
  await expect(page.locator('.is-companion-match[aria-label="chair"] .fp-ar-dot')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('automatic.png') })
  await open.tap()
  await chat.getByRole('button', { name: 'Find a tag' }).tap()
  await expect(chat.locator('.sc-picker')).toContainText('lamp')
  await page.screenshot({ path: test.info().outputPath('picker.png') })
  await chat.locator('.sc-picker').getByRole('button', { name: /lamp/ }).tap()
  await expect(guide).toContainText('Lamp')
  await expect(page.locator('.is-companion-match[aria-label="chair"]')).toHaveCount(0)
  await guide.getByRole('button', { name: 'Dismiss guide' }).tap()
  await open.tap()
  await chat.getByRole('button', { name: 'Guide rescan' }).tap()
  await expect(guide).toBeVisible()
  expect(sends).toBe(0)
})

test('filter new tags without losing a draft or sharing the search', async ({ page }) => {
  let sends = 0
  await page.route(/\/capture\/ask$/, route => { sends++; return route.abort() })
  await page.setViewportSize({ width: 320, height: 568 })
  await startArScan(page)
  await observe(page, ['lamp', 'desk', 'plant', 'pillow'])
  const open = page.getByRole('button', { name: 'Ask Companion' })
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  const draft = chat.getByRole('textbox', { name: 'Question' })
  const find = chat.getByRole('button', { name: 'Find a tag' })
  const search = chat.getByRole('searchbox', { name: 'Filter tags on this device' })
  const row = chat.getByRole('button', { name: /private planter/ })
  await open.tap()
  await draft.fill('Help me plan my garden')
  await find.tap()
  await expect(draft).toBeHidden()
  await search.fill('PriVate')
  await search.press('Enter')
  await expect(chat.getByRole('status')).toContainText('No matching tags')
  await observe(page, ['lamp', 'desk', 'plant', 'pillow', 'private planter', 'private planter'])
  await expect(row).toBeVisible()
  await expect(row).toContainText('2')
  await expect(chat.locator('.sc-picker button:visible')).toHaveCount(1)
  await page.screenshot({ path: test.info().outputPath('local-filter.png') })
  await search.press('Escape')
  await expect(find).toBeFocused()
  await expect(draft).toHaveValue('Help me plan my garden')
  await find.tap()
  await expect(search).toHaveValue('')
  await row.tap()
  await expect(page.locator('.fp-guide')).toContainText('Follow the rings')
  await open.tap()
  await expect(draft).toHaveValue('Help me plan my garden')
  expect(sends).toBe(0)
})

test('a removed tag in an earlier answer opens current choices instead of an empty camera guide', async ({ page }) => {
  let sends = 0
  await page.route(/\/capture\/ask$/, route => { sends++; return route.abort() })
  await startArScan(page)
  await observe(page, ['lamp', 'desk'])
  const open = page.getByRole('button', { name: 'Ask Companion' })
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await open.tap()
  await chat.getByRole('textbox', { name: 'Question' }).fill('Highlight lamp')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await page.getByRole('button', { name: 'Dismiss guide' }).tap()
  await openMovingTag(page, 'lamp:0', 'lamp')
  await page.locator('dialog.fp-thing-card[open]').getByRole('button', { name: 'Remove' }).tap()
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
  await open.tap()
  await chat.getByRole('button', { name: 'Find lamp' }).tap()
  await expect(chat.getByRole('status')).toContainText('That tag is gone')
  await expect(page.locator('.fp-guide')).toBeHidden()
  await chat.locator('.sc-picker').getByRole('button', { name: /desk/ }).tap()
  await expect(page.locator('.fp-guide')).toContainText('Desk')
  expect(sends).toBe(0)
})

test('long answers and untrusted tools cannot hide or auto-start the camera controls', async ({ page }) => {
  await page.route(/\/capture\/ask$/, route => route.fulfill({ json: {
    answer: 'Inspect the tags. '.repeat(180), cameraAction: 'find:chair', actions: [{ id: 'find:chair' }],
  } }))
  await startArScan(page)
  await place(page, .95)
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await page.getByRole('button', { name: 'Ask Companion' }).tap()
  await chat.getByRole('textbox', { name: 'Question' }).fill('How many seats did I see?')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat.getByRole('button', { name: 'Find chair' })).toBeInViewport()
  await expect(page.locator('.fp-guide')).toBeHidden()
  await page.screenshot({ path: test.info().outputPath('long-reply.png') })
  await chat.locator('.sc-scroll').evaluate(el => el.scrollTop = el.scrollHeight)
  await expect(chat.getByRole('button', { name: 'Find a tag' })).toBeInViewport()
  await expect(chat.getByRole('button', { name: 'Guide rescan' })).toBeInViewport()
})

test('a live count comparison sends just the last answered view and forgets it on stop, local action or close', async ({ page }) => {
  await startArScan(page)
  const requests: Array<{ previousLive?: unknown; live: { observations: unknown[]; truncated: boolean } }> = []
  let pause = false
  await page.route(/\/capture\/ask$/, route => {
    requests.push(route.request().postDataJSON())
    if (!pause) return route.fulfill({ json: { answer: 'Reply ' + requests.length } })
  })
  await observe(page, ['fern', 'private planter'])
  const open = page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' })
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await open.tap()
  const compare = 'What changed since the previous view?'
  async function send(question: string) {
    const next = requests.length + 1
    await chat.getByRole('textbox', { name: 'Question' }).fill(question)
    await chat.getByRole('button', { name: 'Send question' }).tap()
    if (pause) await expect.poll(() => requests.length).toBe(next)
    else await expect(chat).toContainText('Reply ' + next)
  }
  await send('Which tags are here?')
  await observe(page, ['fern', 'desk', 'chair'])
  await send(compare)
  const { observations, truncated } = requests[0].live
  expect(requests[1].previousLive).toEqual({ observations, truncated })
  expect(requests[1].live.observations).not.toEqual(observations)
  await send('What else?')
  expect(JSON.stringify(requests[2])).not.toContain('Reply 2')
  pause = true
  await send('Count them again.')
  await chat.getByRole('button', { name: 'Stop response' }).tap()
  pause = false
  await send(compare)
  await chat.getByRole('textbox', { name: 'Question' }).fill('Check my tags')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat).toContainText('On this device')
  await send(compare)
  await chat.getByRole('button', { name: 'Close companion' }).tap()
  await open.tap()
  await send(compare)
  expect(requests.map(body => 'previousLive' in body)).toEqual([false, true, false, false, false, false, false])
  expect(JSON.stringify(requests)).not.toContain('private planter')
})

test('a tracking gap invalidates the previous counts even if tracking recovers before the next question', async ({ page }) => {
  await page.goto('/?onboarding=0')
  const posted: boolean[] = []
  await page.route(/\/capture\/ask$/, route => {
    posted.push('previousLive' in route.request().postDataJSON())
    return route.fulfill({ json: { answer: 'Answer ' + posted.length } })
  })
  await page.evaluate(async () => {
    const path = '/src/agents/scene-companion.ts'
    const { mountSceneCompanion } = await import(/* @vite-ignore */ path) as typeof import('../src/agents/scene-companion')
    const scope = { key: 'walk/1', walkKey: 'walk', label: 'Walk', limitedMs: 0 }
    let tracking = true
    const companion = mountSceneCompanion({
      host: document.body, surface: 'scanner', scope: () => scope,
      walkTarget: () => ({ live: { observations: [], truncated: false, tracking, photos: 0, planes: null } }),
    })
    try {
      companion.open()
      const input = document.querySelector<HTMLTextAreaElement>('.scene-companion:not([hidden]) textarea')!
      const ask = async () => {
        input.value = 'What changed since the previous view?'
        input.form!.requestSubmit()
        while (input.readOnly) await new Promise(resolve => setTimeout(resolve, 10))
      }
      await ask()
      await ask()
      scope.limitedMs++
      await ask()
      companion.trackingLost()
      await ask()
      tracking = false
      await ask()
      tracking = true
      await ask()
      scope.key = 'walk/2'
      companion.refresh()
      await ask()
      companion.reset()
      await ask()
    } finally { companion.destroy() }
  })
  expect(posted).toEqual([false, true, false, false, false, false, false, false])
})

test('the live walk prioritizes matching ideas and compares later tags without sharing them', async ({ page }) => {
  await startArScan(page)
  let sends = 0
  await page.route(/\/capture\/ask$/, route => {
    sends++
    return route.fulfill({ json: { answer: 'A possible plant.' } })
  })
  await observe(page, ['fern', 'flower'])
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await expect(chat.getByRole('button', { name: 'Write a garden poem' })).toBeVisible()
  await chat.getByRole('textbox', { name: 'Question' }).fill('What do you see?')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat).toContainText('A possible plant.')
  await observe(page, ['fern', 'flower', 'private planter'])
  await chat.getByRole('button', { name: 'What changed?' }).tap()
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat).toContainText('private planter · 0 → 1')
  await chat.getByRole('button', { name: 'Find private planter' }).tap()
  await expect(page.locator('.fp-guide')).toContainText('Follow the rings')
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  await chat.getByRole('button', { name: 'Clear conversation' }).tap()
  await chat.getByRole('textbox', { name: 'Question' }).fill('What changed?')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat).toContainText('first look')
  expect(sends).toBe(1)
})

test('Check my tags works locally and lets me inspect an uncertain tag before returning to the camera', async ({ page }) => {
  await startArScan(page)
  let sends = 0
  await page.route(/\/capture\/ask$/, route => { sends++; return route.abort() })
  await place(page, .28)
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await chat.getByRole('button', { name: 'Check my tags' }).tap()
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat.getByRole('log')).toContainText('chair · 1 of 1')
  await expect(chat.getByRole('log')).toContainText('On this device')
  await expect(chat.getByRole('button', { name: 'Find lamp', exact: true })).toHaveCount(0)
  await chat.getByRole('button', { name: 'Find chair', exact: true }).tap()
  await expect(chat).toBeHidden()
  await expect(page.locator('.is-companion-match[aria-label="chair"] .fp-ar-dot')).toBeInViewport()
  expect(sends).toBe(0)
})

test('a photo-only tag with a confident name still needs a position in Ask and Find', async ({ page }) => {
  await startArScan(page)
  await page.evaluate(async () => {
    type Hooks = { placeThings(things: Array<{ label: string, x: number, y: number, z: number, fallback: boolean }>): Promise<boolean> }
    await (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings([
      { label: 'table', x: 0, y: 1, z: -5, fallback: true },
    ])
  })
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  await chat.getByRole('button', { name: 'Check my tags' }).tap()
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(chat.getByRole('log')).toContainText('1 sighting has no measured position')
  await page.screenshot({ path: test.info().outputPath('photo-only-review.png') })
  await chat.getByRole('button', { name: 'Find table', exact: true }).tap()
  const guide = page.getByRole('region', { name: 'Companion guide' })
  await expect(guide).toContainText('Depth unknown for 1 of 1')
  await page.screenshot({ path: test.info().outputPath('photo-only-find.png') })
  await guide.getByRole('button', { name: 'List' }).tap()
  await expect(page.locator('dialog.fp-things-sheet[open]')).toContainText(/table/i)
})

test('a live question crosses the local Scan API, carries its subject and offers a real camera match', async ({ page }) => {
  const { startSceneFixture } = await import('./unit/server/scene_agent_fixture')
  const fx = await startSceneFixture()
  try {
    // Forward the exact client body to the disposable server. Only the sign-in and Hub are fixtures.
    await page.route(/\/capture\/ask$/, async route => {
      const response = await fx.server.post('/capture/ask', route.request().postDataJSON(), { bearer: fx.bearer })
      await route.fulfill({ status: response.status, contentType: 'application/json', body: response.text })
    })
    await startArScan(page)
    await place(page, .28)
    await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
    const chat = page.getByRole('dialog', { name: 'Ask Companion' })
    const send = async (question: string) => {
      await chat.getByRole('textbox', { name: 'Question' }).fill(question)
      await chat.getByRole('button', { name: 'Send question' }).tap()
    }
    await send('Inventory the chairs in this office.')
    await expect(chat.getByRole('log')).toContainText('Simulated inventory response')
    await send('How many of those are there?')
    await expect(chat.getByRole('log')).toContainText('1 match for “chair”. 1 needs review.')
    await chat.getByRole('button', { name: 'Find chair', exact: true }).tap()
    await expect(chat).toBeHidden()
    await expect(page.locator('.is-companion-match[aria-label="chair"] .fp-ar-dot')).toBeInViewport()
    expect(fx.requests).toHaveLength(2) // First question and tool result. The count needs no model.
  } finally { await fx.stop() }
})

test('review an uncertain tag in Things, remove it and undo without losing confidence', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 })
  await startArScan(page)
  await place(page, .28)
  const things = page.locator('#things-btn')
  await expect(things).toHaveAttribute('aria-label', 'Things, 2')
  await things.tap()
  const sheet = page.locator('dialog.fp-things-sheet[open]')
  const check = sheet.locator('.fp-row.is-check')
  await expect(check).toContainText('Chair?')
  const remove = check.getByRole('button', { name: 'Remove' })
  await remove.scrollIntoViewIfNeeded()
  expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await remove.tap()
  await expect(check).toHaveCount(0)
  await expect(things).toHaveAttribute('aria-label', 'Things, 1')
  await sheet.locator('.fp-sheet-close').tap()
  await page.locator('.fp-toast').last().getByRole('button', { name: 'Undo' }).tap()
  await expect(things).toHaveAttribute('aria-label', 'Things, 2')
  await things.tap()
  await expect(check).toContainText('Chair?')
})

test('a shutter already encoding when the guide starts cannot satisfy the pin', { tag: '@rescan-replay' }, async ({ page }) => {
  await startArScan(page)
  // Delay the first JPEG at the CaptureModule boundary. Keep the production
  // shutter, counter, update and command paths in place. The sighting is scripted.
  await page.evaluate(async () => {
    const path = '/src/capture/capture.ts'
    const { CaptureModule } = await import(/* @vite-ignore */ path) as typeof import('../src/capture/capture')
    const original = CaptureModule.prototype.capture
    CaptureModule.prototype.capture = async function (deadline) {
      const photo = await original.call(this, deadline)
      document.body.dataset['encoding'] = 'true'
      await new Promise<void>(resolve => window.addEventListener('release-photo', () => resolve(), { once: true }))
      CaptureModule.prototype.capture = original
      return photo
    }
  })
  const sighting = (index: number) => page.evaluate(async captureIndex => {
    type Hooks = { placeThings(rows: Array<{ label: string, x: number, y: number, z: number, captureIndex: number }>): Promise<boolean> }
    await (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(
      [{ label: 'cabinet', x: 0, y: 1.3, z: -8, captureIndex }])
  }, index)
  await sighting(0)
  await page.locator('#capture-btn').tap()
  await expect(page.locator('body')).toHaveAttribute('data-encoding', 'true')
  const chat = page.getByRole('dialog', { name: 'Ask Companion' })
  const guide = page.getByRole('region', { name: 'Companion guide' })
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  await chat.getByRole('textbox', { name: 'Question' }).fill('Rescan the cabinet')
  await chat.getByRole('button', { name: 'Send question' }).tap()
  await expect(guide).toContainText('Waiting for a new sighting')
  await page.evaluate(() => window.dispatchEvent(new Event('release-photo')))
  await sighting(1)
  await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
  await chat.getByRole('button', { name: 'Check rescan' }).tap()
  // The mock detector can briefly occlude the ring with another tag. Both
  // outcomes require another photo and neither should confirm this cabinet.
  await expect(chat.getByRole('log')).toContainText(/Waiting for a new sighting|No ring in view/)
  await expect(chat.getByRole('log')).not.toContainText('tag is confirmed')
  await sighting(2)
  await expect(guide).toContainText('Tag confirmed')
})

test('Ask pins a cabinet, checks for new evidence and stops locally without ending the walk', { tag: '@rescan-replay' }, async ({ page }, info) => {
  const requests: string[] = []
  page.on('request', r => { if (r.url().endsWith('/capture/ask')) requests.push(r.url()) })
  await startArScan(page)
  const put = (index: number, count = 1) => page.evaluate(async ({index, count}) => {
    type Hooks = { placeThings(rows: Array<{ label: string, x: number, y: number, z: number, captureIndex: number }>): Promise<boolean> }
    return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(
      Array.from({length:count}, (_, i) => ({ label:'cabinet', x:i * 2.5, y:1.3, z:-8, captureIndex:index })))
  }, {index, count})
  await put(1)
  const chat = page.getByRole('dialog', {name:'Ask Companion'})
  const guide = page.getByRole('region', {name:'Companion guide'})
  async function send(q:string) {
    if (!(await chat.isVisible())) await page.locator('.walk-companion').getByRole('button',{name:'Ask Companion'}).tap()
    await chat.getByRole('textbox', {name:'Question'}).fill(q)
    await chat.getByRole('button', {name:'Send question'}).tap()
  }
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label','Things, 1')
  await send('Could you please rescan the cabinet?')
  await expect(guide).toContainText('Waiting for a new sighting')
  await expect(page.locator('.fp-ar.is-companion-match[aria-label="cabinet"]')).toHaveCount(1)
  await page.screenshot({path:info.outputPath('cabinet-wait.png')})
  await page.locator('.walk-companion').getByRole('button',{name:'Ask Companion'}).tap()
  await chat.getByRole('button',{name:'Check rescan'}).tap()
  await expect(chat).toContainText('Waiting for a new sighting')
  await chat.getByRole('button',{name:'Help aiming'}).tap()
  await expect(chat.getByRole('textbox')).toHaveValue('Rescan help')
  await chat.getByRole('button',{name:'Send question'}).tap()
  await expect(chat).toContainText('same tag with a position')
  await put(2)
  await expect(guide).toContainText('Tag confirmed')
  await send('Did you get the cabinet?')
  await expect(chat).toContainText('dimensions are still unverified')
  await page.screenshot({path:info.outputPath('cabinet-answer.png')})
  await chat.getByRole('button',{name:'Retry same target'}).tap()
  await expect(chat.getByRole('textbox')).toHaveValue('Rescan it')
  await chat.getByRole('button',{name:'Send question'}).tap()
  await expect(guide).toContainText('Waiting for a new sighting')
  await expect(chat).toBeHidden()
  await page.screenshot({path:info.outputPath('cabinet-retry.png')})
  await send('Stop guiding')
  await expect(chat).toBeHidden()
  await expect(guide).toBeHidden()
  await expect(page.locator('.is-companion-match')).toHaveCount(0)
  await put(3, 2)
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label','Things, 2')
  await send('Rescan my cabinet')
  await expect(chat).toContainText('2 matching tags')
  await expect(guide).toBeHidden()
  await expect(chat.getByRole('button',{name:'Show matches'})).toBeVisible()
  await page.screenshot({path:info.outputPath('cabinet-pick.png')})
  await chat.getByRole('button',{name:'Show matches'}).tap()
  await guide.getByRole('button',{name:'List'}).tap()
  const menu = page.getByRole('button',{name:'More for Cabinet'})
  await expect(menu).toHaveCount(2)
  await menu.last().tap()
  await page.getByText('Rescan this one', {exact:true}).filter({visible:true}).last().tap()
  await expect(guide).toContainText('Waiting for a new sighting')
  await expect(page.locator('.fp-ar.is-companion-match[aria-label="cabinet"]')).toHaveCount(1)
  await page.screenshot({path:info.outputPath('cabinet-single.png')})
  expect(requests).toEqual([])
})

test('a rescan that a tracking reset ends says so, and starts again from Things (#969)', { tag: '@rescan-replay' }, async ({ page }, info) => {
  await startArScan(page)
  await page.evaluate(() => (window as unknown as { __playwright_hooks: { placeThings(rows: object[]): Promise<boolean> } })
    .__playwright_hooks.placeThings([{ label: 'cabinet', x: 0, y: 1.3, z: -8, captureIndex: 1 }]))
  const guide = page.getByRole('region', { name: 'Companion guide' })
  const rescan = async () => {
    await page.locator('#things-btn').tap()
    await page.getByRole('button', { name: 'More for Cabinet' }).tap()
    await page.getByText('Rescan this one', { exact: true }).filter({ visible: true }).last().tap()
    await expect(guide).toContainText('Waiting for a new sighting')
  }
  await rescan()
  await page.evaluate(() => (window as unknown as { XR8: { jumpAt(tick: number): void } }).XR8.jumpAt(0))
  await expect(guide).toContainText('Rescan stopped')
  await expect(guide).toContainText('Tracking started over. Open Things to rescan it.')
  await page.screenshot({ path: info.outputPath('rescan-stopped.png') })
  await rescan()
  await expect(guide).not.toContainText('Rescan stopped')
  await page.evaluate(() => (window as unknown as { XR8: { jumpAt(tick: number | null): void } }).XR8.jumpAt(null))
  await expect(guide).toContainText('Rescan stopped')
  await guide.getByRole('button', { name: 'Dismiss guide' }).tap()
  await expect(guide).toBeHidden()
})

test('a stalled turn releases the composer, preserves the question and cannot act after timeout', { tag: '@rescan-replay' }, async ({page}) => {
  await mountDraftHost(page)
  await page.clock.install()
  await page.evaluate(async () => {
    const path = '/src/agents/scene-companion.ts'
    const { mountSceneCompanion } = await import(/* @vite-ignore */ path) as typeof import('../src/agents/scene-companion')
    const companion = mountSceneCompanion({
      host:document.body, surface:'scanner', scope:() => ({key:'a', label:'Local test'}),
      ask: (_, __, signal) => new Promise(resolve => {
        signal.addEventListener('abort', () => {
          document.body.dataset['cancelled'] = 'yes'
          resolve({answer:'Should never arrive',local:true, cameraAction:'find:cup'})
        })
      }),
      onAction: () => { document.body.dataset['acted'] = 'yes' },
    })
    companion.open('Are there any cups?')
    document.querySelector('form')!.requestSubmit()
  })
  await page.clock.fastForward(6000)
  await expect(page.getByRole('status')).toContainText('Waiting for Companion')
  await page.clock.fastForward(40000)
  await expect(page.getByRole('status')).toContainText('Answer timed out')
  await expect(page.getByRole('textbox')).toHaveValue('Are there any cups?')
  await expect(page.locator('body')).toHaveAttribute('data-cancelled','yes')
  await expect(page.locator('body')).not.toHaveAttribute('data-acted','yes')
  await expect(page.getByRole('log')).not.toContainText('Should never arrive')
})
