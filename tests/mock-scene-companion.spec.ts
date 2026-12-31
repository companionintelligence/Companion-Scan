/** Real editor and live walk, with a scripted answer at each Scan API boundary. */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { PLACE_ACCESS_KEY } from '../src/shared/storage-keys'
import { openSampleHome, sampleHome, sampleHomeDrawn } from './support/sample-home'
import { askPage, closeShow, openAsk, openShow } from './support/editor-page'
import { expectInitialCapture, startArScan, withoutSavedPlaces } from './support/start-scan'

test.use({ serviceWorkers: 'block' })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Ask Companion' })
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

test('iOS editor waits for the Keychain before binding Companion to its saved Place', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 })
  await page.addInitScript(() => {
    const server = location.origin
    localStorage.setItem('companion-scan-server', server)
    const ScanKeychain = {
      async get({ key }: { key: string }) {
        if (key !== 'companion-scan-shell-session') return {}
        document.documentElement.dataset['keychain'] = 'waiting'
        await new Promise<void>(resolve => window.addEventListener('release-keychain', () => resolve(), { once: true }))
        return { value: JSON.stringify({ server, token: 'mock-ios-grant' }) }
      },
    }
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { ScanKeychain } } })
  })
  await sampleHome(page)
  await page.route(/\/worlds\/project-home\/ask$/, route => route.fulfill({ json: { answer: 'The saved Place has a desk.' } }))
  await page.goto('/editor?project=home&mock=editor', { waitUntil: 'commit' })
  await page.waitForSelector('html[data-keychain="waiting"]', { state: 'attached' })
  const trigger = page.locator('#editor-companion').getByRole('button', { name: 'Ask Companion' })
  await expect(trigger).toBeHidden()
  await expect(page.locator('#tab-btn-ask')).toBeDisabled()
  await page.evaluate(() => window.dispatchEvent(new Event('release-keychain')))
  await sampleHomeDrawn(page)
  // Check the toolbar's readiness separately from Chromium's pointer delivery
  // during the first 3D render. Use the same real click as the other editor tests.
  await expect(trigger).toBeInViewport({ ratio: 1, timeout: 5000 })
  await trigger.click()
  const chat = askPage(page)
  await expect(chat).toContainText('Home · Whole Place')
  const request = page.waitForRequest(/\/worlds\/project-home\/ask$/)
  const input = chat.getByRole('textbox', { name: 'Question' })
  await input.fill('What did I save?')
  await input.press('Enter')
  await expect(chat).toContainText('The saved Place has a desk.')
  expect((await request).headers()['authorization']).toBe('Bearer mock-ios-grant')
})

test('signed-in editors can select a Hub model for a saved room without sharing a Place token', async ({ page }) => {
  await sampleHome(page)
  const requests: unknown[] = []
  let reads = 0
  await page.route(/\/authenticate\/status$/, route => route.fulfill({ json: { enabled: true } }))
  await page.route(/\/authenticate\/whoami$/, route => route.fulfill({ json: { name: 'Editor' } }))
  await page.route(/\/capture\/ask\/models$/, route => {
    reads++
    expect(route.request().headers()['authorization']).toBeUndefined()
    return route.fulfill({ json: { defaultModel: 'chat:4b', models: ['chat:4b', 'chat:9b'] } })
  })
  await page.route(/\/worlds\/project-home\/ask$/, route => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: { answer: 'Here is a plan for the room.' } })
  })
  await openSampleHome(page)
  await expect(page.locator('#account-say')).toHaveText(/Editor/)
  await openAsk(page)
  const chat = askPage(page)
  expect(reads).toBe(0)
  await chat.locator('.sc-models summary').click()
  const choice = chat.getByLabel('AI model for this conversation')
  await expect(choice.locator('option[value="chat:9b"]')).toHaveCount(1)
  await choice.selectOption('chat:9b')
  await shot(page, 'editor-model')
  const question = chat.getByRole('textbox', { name: 'Question' })
  await question.fill('How would you arrange the room for a party?')
  await question.press('Enter')
  await expect(chat).toContainText('Here is a plan for the room.')
  expect(reads).toBe(1)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ modelId: 'chat:9b' })
})

// A browser's session cookie can change in a second tab without a reload here.
// Exercise the same storage notification as beginPlaceSignOut/forgetPlaceAccess.
async function switchAccountInOtherTab(page: Page) {
  const other = await page.context().newPage()
  await other.route('**/mock-account', route => route.fulfill({ contentType: 'text/html', body: '<title>Sign out</title>' }))
  await other.goto('/mock-account')
  await other.evaluate(async () => {
    // @ts-expect-error Vite resolves the application module inside the second tab.
    const { signOut } = await import('/src/shared/sign-out.ts') as typeof import('../src/shared/sign-out')
    await signOut({ fetchFn: async () => new Response(null, { status: 204 }) })
    document.cookie = 'mock-login=next; path=/'
  })
  await other.close()
  await page.bringToFront()
}

async function verifyConversationRevoked(page: Page, chat: Locator) {
  let turns = 0
  await page.route(/\/capture\/ask\/models$/, route => route.fulfill({ json: {
    defaultModel: 'chat:4b', models: ['chat:4b', 'chat:9b'],
  } }))
  await page.route(/\/(capture|worlds\/project-home)\/ask$/, route => {
    turns++
    return route.fulfill({ json: { answer: 'Private room ideas.' } })
  })
  await chat.locator('.sc-models summary').click()
  const choice = chat.getByLabel('AI model for this conversation')
  await choice.selectOption('chat:9b')
  const input = chat.getByRole('textbox', { name: 'Question' })
  await input.fill('How should I rearrange the room?')
  await input.press('Enter')
  await expect(chat).toContainText('Private room ideas.')
  await input.fill('Private draft')
  await switchAccountInOtherTab(page)
  await expect(chat).not.toContainText('Private room ideas.')
  await expect(choice.locator('option')).toHaveCount(0)
  await expect(input).toHaveValue('')
  await expect(input).toBeDisabled()
  await input.evaluate(el => (el as HTMLTextAreaElement).form!.requestSubmit())
  expect(turns).toBe(1)
}

test('saved Ask retires its transcript, draft and model when another tab signs out', async ({ page }) => {
  await sampleHome(page)
  await page.route(/\/authenticate\/status$/, route => route.fulfill({ json: { enabled: true } }))
  await page.route(/\/authenticate\/whoami$/, route => route.fulfill({ json: { name: 'Editor' } }))
  await openSampleHome(page)
  await expect(page.locator('#account-say')).toHaveText(/Editor/)
  await openAsk(page)
  // Browsing a shared Place can happen before loading a list. Even when
  // there is no mirror to remove, sign-out must still notify the first tab.
  await page.evaluate(key => localStorage.removeItem(key), PLACE_ACCESS_KEY)
  await verifyConversationRevoked(page, askPage(page))
})

test('saved Place • review the evidence before choosing a view', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const home = await sampleHome(page, { photos: true })
  const answer = 'I found a desk and a lamp. Check the photos for items that share the desk.'
  await page.route(/\/worlds\/project-home\/ask$/, route => route.fulfill({ json: {
    answer, evidence: ['Living room · desk', 'Living room · lamp'],
    actions: [{ id: 'photos', label: 'Untrusted caption' }, { id: 'delete', label: 'Delete' },
      { id: 'find:desk', label: 'bad' }, { id: 'find:custom note', label: 'bad' }],
  } }))
  await openSampleHome(page)
  await shot(page, 'editor-overview')
  await page.locator('.ed-row[data-room="living"] .ed-row-main').click()
  const chat = await openAsk(page)
  const question = chat.getByRole('textbox', { name: 'Question' })
  await expect(chat).toContainText('Home · Living room')
  await shot(page, 'editor-ideas')
  await chat.getByRole('button', { name: 'Inventory my office' }).click()
  await expect(question).toHaveValue(/inventory/)
  expect(home.writes).toEqual([])
  const prompt = await question.inputValue()
  await question.press('Enter')
  await expect(chat).toContainText(answer)
  await expect(chat).toContainText('Saved scene · Companion Hub')
  expect(home.writes).toEqual([{ method: 'POST', path: expect.stringMatching(/\/worlds\/project-home\/ask$/), body: { question: prompt, history: [], scanId: 's-living' } }])
  await chat.getByText('Scene evidence (3)').click()
  await expect(chat.locator('.sc-proof')).toContainText('Desk · Living room')
  await expect(chat.getByText('Living room · desk')).toBeVisible()
  await expect(chat.getByText(/Delete|Untrusted caption|bad|custom note/)).toHaveCount(0)
  await expect(page.locator('#find-thing')).toHaveValue('')
  await expect(page.locator('#tab-photos')).toBeHidden()
  await shot(page, 'editor-evidence')
  await chat.getByRole('button', { name: 'Find desk in Place' }).click()
  await expect(chat, 'the drawer is beside the view, so it stays').toBeVisible()
  await expect(page.locator('#find-thing')).toHaveValue('desk')
  await expect(page.locator('#find-results')).toBeVisible()
  await shot(page, 'editor-found')
  await page.keyboard.press('Escape')
  await chat.getByRole('button', { name: 'Review photos' }).click()
  await expect(chat).toBeHidden()
  await expect(page.locator('#tab-photos')).toBeVisible()
})

test('whole Place • stop a follow-up and leave the conversation behind when entering a room', async ({ page }) => {
  const home = await sampleHome(page)
  const answer = 'Look for the <img src="invalid"> label.'
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/worlds\/project-home\/ask$/, async route => {
    if (route.request().postDataJSON().history.length) {
      await pending
      return route.fulfill({ json: { answer: 'Late reply' } })
    }
    return route.fulfill({ json: { answer, evidence: ['<button>Delete</button>'] } })
  })
  await openSampleHome(page)
  const chat = await openAsk(page)
  const question = chat.getByRole('textbox', { name: 'Question' })
  await expect(chat).toContainText('Whole Place')
  await question.fill('Which areas need a closer look?')
  await question.press('Enter')
  await expect(chat.getByText(answer)).toBeVisible()
  expect(home.writes[0]?.body).toEqual({ question: 'Which areas need a closer look?', history: [] })
  await chat.getByText('Scene evidence (1)').click()
  await expect(chat.getByText('<button>Delete</button>')).toBeVisible()
  await expect(chat.locator('article img, article li button')).toHaveCount(0)
  try {
    await question.fill('Where?')
    await question.press('Enter')
    await expect.poll(() => home.writes.length).toBe(2)
    expect(home.writes[1]?.body).toEqual({ question: 'Where?', history: [
      { role: 'user', content: 'Which areas need a closer look?' }, { role: 'assistant', content: answer },
    ] })
    await chat.getByRole('button', { name: 'Stop response' }).click()
    await expect(question).toHaveValue('Where?')
  } finally {
    release()
  }
  await page.locator('#tab-btn-rooms').click()
  await expect(chat).toBeHidden()
  await page.locator('.ed-row[data-room="kitchen"] .ed-row-main').click()
  await openAsk(page)
  await expect(question).toHaveValue('')
  await expect(chat.getByRole('log')).toBeEmpty()
  await question.fill('What is in the kitchen?')
  await question.press('Enter')
  await expect(chat.getByText(answer)).toBeVisible()
  expect(home.writes[2]?.body).toEqual({ question: 'What is in the kitchen?', scanId: 's-kitchen', history: [] })
  await expect(chat.getByText('Late reply')).toHaveCount(0)
  await chat.getByRole('button', { name: 'Clear conversation' }).click()
  await expect(chat.getByRole('log')).toBeEmpty()
})

test('the open assistant retires Compare when a room narrows two scans to one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const home = await sampleHome(page)
  await openSampleHome(page)
  await openShow(page)
  await page.selectOption('#show-scans', 'ticked')
  for (const name of ['Hall', 'Bedroom']) {
    await page.locator('#show-ticks label', { hasText: name }).click()
  }
  await closeShow(page)
  await openAsk(page)
  const chat = askPage(page)
  const compare = chat.getByRole('button', { name: 'Compare these scans' })
  await expect(compare).toBeVisible()
  await compare.click()
  const question = chat.getByRole('textbox', { name: 'Question' })
  await expect(question).toHaveValue(/between these two scans/)
  await page.locator('#tab-btn-rooms').click()
  await page.locator('.ed-row[data-room="living"] .ed-row-main').click()
  await openAsk(page)
  await expect(chat).toContainText('Home · Living room')
  await expect(question).toHaveValue('')
  await expect(compare).toHaveCount(0)
  await expect(chat.getByRole('button', { name: 'Inventory my office' })).toBeVisible()
  expect(home.writes).toEqual([])
})

test('a view-only share link cannot open the assistant', async ({ page }) => {
  const home = await sampleHome(page, {
    world: { members: [{ memberId: 'viewer', role: 'viewer', token: 'viewer-key', createdAt: '2026-12-01T10:00:00.000Z' }] },
    share: { status: 403, json: { role: 'viewer', error: 'editor capability required' } },
  })
  await openSampleHome(page, '&token=viewer-key')
  await expect(page.locator('#bar-role')).toHaveText('Can look')
  await expect(page.locator('#editor-companion')).toBeHidden()
  await expect(page.locator('#tab-btn-ask')).toBeHidden()
  expect(home.writes).toEqual([])
})

test.describe('mobile editor', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  test('the toolbar and assistant fit and take taps down to 320px', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    const orb = page.getByRole('button', { name: 'Ask Companion' })
    const chat = askPage(page)
    for (const [width, height] of [[390, 844], [320, 568]] as const) {
      await page.setViewportSize({ width, height })
      await shot(page, `editor-bar-${width}`)
      expect.soft(await page.locator('#top-toolbar').evaluate(el => el.scrollWidth - el.clientWidth), `bar at ${width}`).toBe(0)
      expect.soft(await orb.evaluate(el => {
        const r = el.getBoundingClientRect()
        return [0.1, 0.5, 0.9].every(x => [0.2, 0.8].every(y =>
          el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y))))
      }), `orb taps at ${width}`).toBe(true)
      await orb.tap()
      await expect(chat).toBeInViewport({ ratio: 0.99 })
      await shot(page, `editor-ask-${width}`)
      // The on-screen keyboard takes the foot of the screen (src/ui/keyboard.ts). The question stands on it.
      await page.evaluate(h => document.documentElement.style.setProperty('--vv-h', h + 'px'), height - 260)
      await expect.poll(async () => { const b = await chat.locator('.sc-composer').boundingBox(); return b!.y >= 0 && b!.y + b!.height <= height - 260 }).toBe(true)
      await page.evaluate(h => document.documentElement.style.setProperty('--vv-h', h + 'px'), height)
      await page.locator('#sidebar-close').tap()
      await expect(chat).toBeHidden()
    }
    // On its side there is no room for two columns: the conversation has the sheet, and its way out.
    await page.setViewportSize({ width: 568, height: 320 })
    await orb.tap()
    await expect(chat.locator('.sc-composer')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('#sidebar-close')).toBeInViewport({ ratio: 1 })
    await shot(page, 'editor-ask-landscape')
    await orb.tap()
    await expect(chat, 'its own button puts it away too').toBeHidden()
    // The lists' button still opens a list.
    await expect(page.locator('#sidebar-reopen-tab')).toHaveAccessibleName('Rooms')
  })
})

test('dictation • only an installed local language can fill a draft, and sending stays manual', async ({ page }) => {
  await page.addInitScript(() => {
    // Simulate a desktop browser with a local recognizer. The headless engine has no speech service.
    Object.defineProperty(navigator, 'userAgentData', { value: { brands: [{ brand: 'Chromium' }] } })
    class Recognition {
      static available(options: { langs?: string[], processLocally?: boolean }) {
        const el = document.documentElement.dataset
        el.probe = JSON.stringify(options)
        return Promise.resolve(el.languagePack ?? 'downloadable')
      }
      static install() { document.documentElement.dataset.installed = 'unexpected' }
      private local = false
      get processLocally() { return this.local }
      set processLocally(value: boolean) { this.local = value }
      lang = ''
      onresult?: (event: unknown) => void
      onerror?: (event: unknown) => void
      start() {
        const el = document.documentElement.dataset
        el.started = this.local && this.lang === navigator.language ? 'local' : 'remote'
        // Keep the callback even after abort to force a stale event.
        window.addEventListener('test-speech', event => {
          const text = (event as CustomEvent<string>).detail
          if (!text) this.onerror?.({ error: 'not-allowed' })
          else this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] })
        }, { once: true })
      }
      abort() { delete document.documentElement.dataset.started }
    }
    Object.assign(window, { SpeechRecognition: Recognition })
  })
  const home = await sampleHome(page)
  await page.route(/\/worlds\/project-home\/ask$/, route => route.fulfill({ json: { answer: 'Check the table.' } }))
  await openSampleHome(page)
  const chat = askPage(page)
  const mic = chat.getByRole('button', { name: 'Dictate on this device' })
  const draft = chat.getByRole('textbox', { name: 'Question' })
  // Another page of the drawer, or the drawer put away: either ends what the assistant is doing.
  const close = page.locator('#tab-btn-rooms')
  const simulate = (text: string) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('test-speech', { detail })), text)
  await openAsk(page)
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-probe', JSON.stringify({ langs: [await page.evaluate(() => navigator.language)], processLocally: true }))
  await expect(mic).toBeHidden()
  await expect(root).not.toHaveAttribute('data-installed')
  await close.click()
  await root.evaluate(el => el.setAttribute('data-language-pack', 'available'))
  await openAsk(page)
  await expect(mic).toBeVisible()
  await expect(root).not.toHaveAttribute('data-started')
  await draft.fill('Where is')
  await mic.click()
  await expect(root).toHaveAttribute('data-started', 'local')
  await expect(chat.getByRole('button', { name: 'Send question' })).toBeDisabled()
  await shot(page, 'dictating')
  await simulate('')
  await expect(draft).toHaveValue('Where is')
  await expect(chat.getByRole('status')).toContainText('Allow microphone access')
  await mic.click()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Reflect.deleteProperty(document, 'hidden')
  })
  await expect(root).not.toHaveAttribute('data-started')
  await simulate('after backgrounding')
  await expect(draft).toHaveValue('Where is')
  await mic.click()
  await close.click()
  await expect(root).not.toHaveAttribute('data-started')
  await openAsk(page)
  await simulate('stale text')
  await expect(draft).toHaveValue('Where is')
  await mic.click()
  await simulate('the desk?')
  await expect(draft).toHaveValue('Where is the desk?')
  await expect(draft).toBeEditable()
  expect(home.writes).toEqual([])
  await draft.fill('Where is the table?')
  await chat.getByRole('button', { name: 'Send question' }).click()
  await expect(chat).toContainText('Check the table.')
  expect(home.writes.map(w => w.body)).toEqual([{ question: 'Where is the table?', history: [] }])
  await mic.click()
  await close.click()
  await page.locator('.ed-row[data-room="kitchen"] .ed-row-main').click()
  await expect(root).not.toHaveAttribute('data-started')
  await openAsk(page)
  await simulate('stale room')
  await expect(draft).toHaveValue('')
  await expect(chat.getByRole('log')).toBeEmpty()
  await draft.fill('Reset me')
  await mic.click()
  await chat.getByRole('button', { name: 'Clear conversation' }).click()
  await expect(root).not.toHaveAttribute('data-started')
  await simulate('after reset')
  await expect(draft).toHaveValue('')
})

test('Ask is the first thing in the left rail and opens in the drawer there, at every width with a rail', async ({ page }) => {
  await sampleHome(page)
  await page.route(/\/worlds\/project-home\/ask$/, route => route.fulfill({ json: { answer: 'Two chairs.' } }))
  for (const [width, how] of [[1440, 'beside'], [900, 'over']] as const) {
    await page.setViewportSize({ width, height: 800 })
    await openSampleHome(page)
    if (width === 1440) await page.locator('#btn-panel').click()
    const rail = page.locator('#home-rail button')
    await expect(rail.first()).toHaveAccessibleName('Ask Companion')
    await expect(rail.nth(1)).toHaveText('Rooms')
    await expect(page.locator('#editor-companion'), 'the bar has no second button for it').toBeHidden()
    await shot(page, `rail-${width}`)
    const chat = await openAsk(page)
    const input = chat.getByRole('textbox', { name: 'Question' })
    await expect(input).toBeFocused()
    await input.fill('How many chairs?')
    await input.press('Enter')
    await expect(chat).toContainText('Two chairs.')
    await shot(page, `drawer-${width}`)
    const [drawer, form] = [await page.locator('#sidebar').boundingBox(), await chat.locator('form').boundingBox()]
    expect(drawer!.x).toBe(0)
    expect(form!.x + form!.width).toBeLessThanOrEqual(drawer!.width)
    expect(form!.y + form!.height).toBeLessThanOrEqual(801)
    await page.locator('#viewport canvas').first().click({ position: { x: width - 60, y: 420 } })
    if (how === 'beside') {
      await expect(chat, 'moving the view leaves the conversation').toBeVisible()
      await page.locator('#tab-btn-things').click()
      await expect(chat).toBeHidden()
    } else await expect(page.locator('#sidebar')).toHaveClass(/collapsed/)
    await openAsk(page)
    await expect(chat, 'the conversation is kept').toContainText('Two chairs.')
  }
})

test.describe('live walk', () => {
  test.use({ viewport: { width: 411, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  test.beforeEach(withoutSavedPlaces)

  test('live Ask retires its transcript, draft and model when another tab signs out', async ({ page }) => {
    await startArScan(page)
    await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ server: location.origin, signed: false, ids: ['home'] })), PLACE_ACCESS_KEY)
    await verifyConversationRevoked(page, panel(page))
  })

  for (const offline of [false, true]) test(offline
    ? 'a rejected model allows explicit default selection during a catalog outage'
    : 'a rejected model can be refreshed without losing the unsent question', async ({ page }) => {
    let reads = 0
    const sent: (string | undefined)[] = []
    await page.route(/\/capture\/ask\/models$/, route => route.fulfill(offline && reads ? { status: 503 } : { json: {
      defaultModel: 'chat:4b', models: ['chat:4b', ++reads === 1 ? 'chat:9b' : 'chat:8b'],
    } }))
    await page.route(/\/capture\/ask$/, route => {
      sent.push(route.request().postDataJSON().modelId)
      return route.fulfill(sent.length === 1
        ? { status: 400, json: { code: 'invalid-model' } }
        : { json: { answer: 'Try the kitchen.' } })
    })
    await startArScan(page)
    await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
    const chat = panel(page)
    const model = chat.locator('.sc-models')
    await model.locator('summary').tap()
    const choice = chat.getByLabel('AI model for this conversation')
    await choice.selectOption('chat:9b')
    const input = chat.getByRole('textbox', { name: 'Question' })
    const question = 'Which area should I scan next?'
    await input.fill(question)
    await input.press('Enter')
    await expect(chat).toContainText('That AI model is unavailable')
    await expect(input).toHaveValue(question)
    await input.press('Enter')
    await expect(chat).toContainText('Choose another AI model or use the server default.')
    expect(sent).toEqual(['chat:9b'])
    await model.locator('summary').tap()
    if (offline) await expect(model).toContainText('Model list unavailable')
    await expect(choice).toHaveValue('?')
    await expect(input).toHaveValue(question)
    await choice.selectOption(offline ? '' : 'chat:8b')
    expect(sent).toEqual(['chat:9b'])
    await input.press('Enter')
    await expect(chat).toContainText('Try the kitchen.')
    expect(sent).toEqual(['chat:9b', offline ? undefined : 'chat:8b'])
  })
  test('Clear reprioritizes prompts for tags added while Ask stayed open', async ({ page }) => {
    await startArScan(page)
    await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
    const chat = panel(page)
    const garden = chat.getByRole('button', { name: 'Write a garden poem' })
    await expect(garden).toBeHidden()
    await chat.getByRole('textbox', { name: 'Question' }).fill('Draft')
    await page.evaluate(() => {
      type Hooks = { placeThings(things: Array<{ label: string, x: number, y: number, z: number }>): Promise<boolean> }
      return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings([
        { label: 'fern', x: 0, y: 1, z: -8 }, { label: 'flower', x: .4, y: 1, z: -8 },
      ])
    })
    await chat.getByRole('button', { name: 'Clear conversation' }).tap()
    await expect(garden).toBeVisible()
    await expect(chat.getByRole('textbox', { name: 'Question' })).toHaveValue('')
  })

  test('a tap sends counts without raw labels or poses, and opens Things only by request', async ({ page }) => {
    await page.route(/\/capture\/ask$/, route => route.fulfill({ json: {
      answer: 'Move closer to the chair to confirm it.', evidence: ['Chair · 1'],
      actions: [{ id: 'things' }, { id: 'photos' }],
    } }))
    await startArScan(page)
    await page.evaluate(() => {
      type Hooks = { placeThings(things: Array<{ label: string, x: number, y: number, z: number }>): Promise<boolean> }
      return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings([
        { label: 'chair', x: -0.6, y: 1.2, z: -8 }, { label: 'my writing desk', x: 0.6, y: 1, z: -8 },
      ])
    })
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 2')
    await shot(page, 'scanner-walk')
    await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
    const chat = panel(page)
    await expect(chat).toContainText('Current walk')
    await shot(page, 'scanner-ideas')
    await chat.getByRole('textbox', { name: 'Question' }).fill('What did I capture?')
    const request = page.waitForRequest(/\/capture\/ask$/)
    await chat.getByRole('button', { name: 'Send question' }).tap()
    const sent = await request
    expect(sent.method()).toBe('POST')
    const body = sent.postDataJSON()
    const capture = expectInitialCapture(body)
    expect(body).toEqual({
      question: 'What did I capture?', history: [],
      live: {
        capture,
        observations: [{ kind: 'chair', count: 1, uncertain: 0 }, { kind: 'object', count: 1, uncertain: 0 }],
        truncated: false, tracking: expect.any(Boolean), photos: expect.any(Number), planes: null,
      },
    })
    await expect(chat).toContainText('Live walk · Companion Hub')
    await expect(chat.getByText('Review photos')).toHaveCount(0)
    await chat.getByText('Scene evidence (1)').tap()
    await expect(chat.getByText('Chair · 1')).toBeVisible()
    const things = page.locator('dialog.fp-things-sheet[open]')
    await expect(things).toBeHidden()
    await shot(page, 'scanner-evidence')
    await chat.getByRole('button', { name: 'Show things' }).tap()
    await expect(chat).toBeHidden()
    await expect(things).toContainText('2 things so far')
  })

  test('an unconfigured Hub returns the draft and leaves the walk usable', async ({ page }) => {
    await page.route(/\/capture\/ask$/, route => route.fulfill({ status: 503, json: { code: 'unconfigured' } }))
    await startArScan(page)
    await page.getByRole('button', { name: 'Ask Companion' }).tap()
    const chat = panel(page)
    const draft = chat.getByRole('textbox', { name: 'Question' })
    await draft.fill('How many walls have I mapped?')
    await chat.getByRole('button', { name: 'Send question' }).tap()
    await expect(chat.getByRole('status')).toContainText('Connect this Scan server to a Companion Hub model')
    await expect(draft).toHaveValue('How many walls have I mapped?')
    await expect(chat.getByRole('log')).toBeEmpty()
    await chat.getByRole('button', { name: 'Close companion' }).tap()
    await page.locator('#things-btn').tap()
    await expect(page.locator('dialog.fp-things-sheet[open]')).toBeVisible()
  })
})
