import { expect, test, type Page } from '@playwright/test'
import { RECOVERY_SUSPECT_MS } from '../src/ar/frame-epoch'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys'
import { ADD_MANUAL_TAG_EVENT } from '../src/shared/scan-events'
import { capturePanel, panel, pressButton, watchPanelCanvas } from './support/xr-panel'
import { finishSheet } from './support/finish'

const walk = async (page: Page) => (await panel(page))?.state.walk
const chat = async (page: Page) => (await walk(page))?.conversation
const choices = async (page: Page) => (await panel(page))?.buttons.map(b => b.action) ?? []
const title = async (page: Page) => (await chat(page))?.title ?? ''
const body = async (page: Page) => (await chat(page))?.lines.join(' ') ?? ''

async function start(page: Page, omitCeiling = false) {
  await watchPanelCanvas(page)
  await page.addInitScript(key => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
  await page.goto('/?ar=webxr&xrscene=on&mock=webxr&mockscene=room&onboarding=0')
  await page.waitForFunction(() => '__iwerDevice' in window)
  if (omitCeiling) await page.evaluate(() => {
    const planes = (window as Window & { __iwerDevice?: import('iwer').XRDevice }).__iwerDevice!.sem!.trackedPlanes
    const ceiling = [...planes].find(p => p.semanticLabel === 'ceiling')
    if (!ceiling || !planes.delete(ceiling)) throw new Error('Missing IWER ceiling fixture')
    Object.assign(window, { restoreCeiling: () => planes.add(ceiling) })
  })
  await page.locator('#start-ar-btn').click()
  await expect.poll(async () => (await walk(page))?.things, { timeout: 30_000 }).toBe(2)
  await pressButton(page, 'ask', 'hand')
  await expect.poll(() => choices(page)).toContain('chat')
  await capturePanel(page, 'ask')
  await pressButton(page, 'chat', 'controller')
  await expect.poll(() => choices(page)).toContain('chat-overview')
  await capturePanel(page, 'questions')
}

// No microphone, voices, user account, model, or vendor runtime. IWER supplies
// simulated head/hand/controller poses. Use only an injected local speech engine.
async function speech(page: Page, phrases: string[] | null) {
  await page.addInitScript(phrases => {
    const log = { reads: [] as string[], stopped: 0, starts: 0, aborted: 0 }
    Object.assign(window, { __speechLog: log })
    Object.defineProperty(navigator, 'userAgentData', { value: { brands: [] } })
    class Local {
      static async available(opts: { processLocally: boolean }) { return opts.processLocally && phrases ? 'available' : 'unavailable' }
      get processLocally() { return true }
      set processLocally(_value: boolean) {}
      onresult?: (result: unknown) => void
      start() {
        log.starts++
        const transcript = phrases?.shift()
        if (transcript) this.onresult?.({ results: [{ 0: { transcript }, isFinal: true }], resultIndex: 0 })
      }
      abort() { log.aborted++ }
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: Local })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class { constructor(public text: string) {} } })
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ lang: 'en-US', localService: !!phrases }],
      speak(line: { text: string }) { log.reads.push(line.text) },
      cancel() { log.stopped++ },
    } })
  }, phrases)
  return () => page.evaluate(() => (window as unknown as {
    __speechLog: { reads: string[]; stopped: number; starts: number; aborted: number }
  }).__speechLog)
}

const profiles = {
  Quest: 'Mozilla/5.0 (Linux; Android 14; Quest 3) OculusBrowser/34.0 Mobile VR',
  PICO: 'Mozilla/5.0 (Linux; Android 16; Pico-emulator OS6.3.0; wv) Mobile VR',
  AndroidXR: 'Mozilla/5.0 (Linux; Android 14; AndroidXR) Mobile VR',
  Aura: 'Mozilla/5.0 (Linux; Android 14; XREAL_Aura) Mobile VR',
}

for (const [profile, userAgent] of Object.entries(profiles)) test.describe(profile + ' browser conversation on IWER', () => {
  test.use({ serviceWorkers: 'block', userAgent })
  test('a reviewed question, follow-up, interruption and spatial action', async ({ page }) => {
    test.setTimeout(95_000)
    const requests: { question: string; history: unknown[]; live: unknown }[] = []
    const available = profile !== 'AndroidXR'
    const voice = await speech(page, available ? ['Help me make space for a party.', 'Find the sofa'] : null)
    const answer = 'Check the table from another angle before moving it.'
    await page.route('**/capture/ask*', route => {
      requests.push(route.request().postDataJSON())
      return route.fulfill({ json: { answer: requests.length === 1 ? answer : answer.repeat(7),
        actions: [{ id: 'find:table' }], cameraAction: 'find:sofa' } })
    })
    await start(page)
    expect(requests).toHaveLength(0)
    expect((await voice()).starts).toBe(0)
    if (available) {
      await pressButton(page, 'chat-mic', 'hand')
      await expect.poll(() => body(page)).toContain('party')
      expect(requests).toHaveLength(0)
      await capturePanel(page, 'review')
      await pressButton(page, 'chat-send', 'controller')
    } else {
      expect(await choices(page)).not.toContain('chat-mic')
      await pressButton(page, 'chat-overview', 'hand')
    }
    await expect.poll(() => body(page)).toBe(answer)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.history).toEqual([])
    expect(Object.keys(requests[0]!).sort()).toEqual(['history', 'live', 'question'])
    await capturePanel(page, 'answer')
    if (available) {
      expect(requests[0]!.question).toBe('Help me make space for a party.')
      await pressButton(page, 'chat-read', 'hand')
      expect((await voice()).reads).toEqual([answer])
      await pressButton(page, 'chat-stop', 'controller')
      expect((await voice()).stopped).toBe(1)
    } else expect(await choices(page)).not.toContain('chat-read')
    await pressButton(page, 'chat-follow', 'controller')
    await expect.poll(() => title(page)).toMatch(/^1\//)
    expect(requests[1]!.history).toEqual([{ role: 'user', content: requests[0]!.question }, { role: 'assistant', content: answer }])
    await pressButton(page, 'chat-next', 'hand')
    await expect.poll(() => title(page)).toMatch(/^2\//)
    await capturePanel(page, 'follow-up')
    expect(await page.evaluate(() => window.__xrSessionPanel?.tabs.some(t => t.highlighted))).toBe(false)
    if (available) {
      await pressButton(page, 'chat-mic', 'hand')
      await pressButton(page, 'chat-send', 'hand')
    } else await pressButton(page, 'chat-find', 'controller')
    await expect.poll(async () => (await walk(page))?.context).toBe(available ? 'Find · sofa' : 'Find · table')
    await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.tabs.filter(t => t.highlighted).length)).toBe(1)
    await capturePanel(page, 'highlight')
    expect(requests).toHaveLength(2)
    await pressButton(page, 'dismiss-guide', 'hand')
    await pressButton(page, 'finish-scan', 'controller')
    await expect(finishSheet(page)).toBeVisible()
  })
})

test.describe('PICO window and immersive handoff on IWER', () => {
  test.use({ serviceWorkers: 'block', userAgent: profiles.PICO })
  test('selection and explicit holding transfer between interfaces and retire on tracking loss', async ({ page }) => {
    test.setTimeout(80_000)
    const requests: string[] = []
    await speech(page, null)
    await page.route('**/capture/ask*', route => { requests.push('unexpected'); return route.abort() })
    await start(page)
    await page.evaluate(event => window.dispatchEvent(new CustomEvent(event, {
      detail: { label: 'cup', worldPos: { x: 0, y: 1.6, z: -1.2 } },
    })), ADD_MANUAL_TAG_EVENT)
    await pressButton(page, 'back', 'hand')
    await pressButton(page, 'things', 'hand')
    await expect.poll(async () => (await panel(page))?.buttons.some(b => b.label === 'cup')).toBe(true)
    const cup = (await panel(page))!.buttons.find(b => b.label === 'cup')!
    await pressButton(page, cup.action, 'hand')
    await expect.poll(async () => (await walk(page))?.context).toBe('Find · cup')
    await page.getByRole('button', { name: 'Hide XR panel' }).press('Enter')
    await page.getByRole('button', { name: 'Ask Companion', exact: true }).press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Ask Companion' })
    await dialog.getByRole('button', { name: 'Mark cup as held' }).press('Enter')
    await expect(dialog.getByRole('button', { name: 'Release cup' })).toBeVisible()
    await dialog.getByRole('textbox', { name: 'Question' }).fill('What have I selected?')
    await dialog.getByRole('button', { name: 'Send question' }).press('Enter')
    await expect(dialog.getByRole('log')).toContainText('Selected tag · cup')
    await dialog.screenshot({ path: test.info().outputPath('window.png') })
    await dialog.getByRole('button', { name: 'Close companion' }).press('Enter')
    await page.getByRole('button', { name: 'Show XR panel' }).press('Enter')
    // The next tracked pose places the card. Do not aim at an unplaced button.
    await expect.poll(async () => (await panel(page))?.buttons.find(b => b.action === 'ask')?.world).toBeTruthy()
    await pressButton(page, 'ask', 'controller')
    await pressButton(page, 'chat', 'controller')
    await expect.poll(() => body(page)).toContain('Selected tag · cup')
    await pressButton(page, 'chat-again', 'controller')
    await pressButton(page, 'chat-focus', 'hand')
    await expect.poll(() => body(page)).toContain('marked cup as held')
    // Emulate positional tracking loss without touching any real XR runtime.
    await page.evaluate(() => { Object.defineProperty(XRViewerPose.prototype, 'emulatedPosition', { configurable: true, value: true }) })
    await expect.poll(() => body(page)).toContain('no clear tag')
    expect(await choices(page)).not.toContain('chat-held')
    const pausedAt = await page.evaluate(() => performance.now())
    await pressButton(page, 'chat-look', 'hand')
    await expect.poll(() => body(page)).toContain('Tracking paused')
    await capturePanel(page, 'tracking-paused')
    // A sustained loss starts a new tracking epoch. Do not let frame rate or
    // screenshot time decide whether the previous conversation survives.
    await page.waitForFunction(until => performance.now() >= until, pausedAt + RECOVERY_SUSPECT_MS)
    await page.evaluate(() => { Reflect.deleteProperty(XRViewerPose.prototype, 'emulatedPosition') })
    await expect.poll(() => choices(page)).toContain('chat')
    await pressButton(page, 'chat', 'hand')
    await expect.poll(() => choices(page)).toContain('chat-focus')
    await pressButton(page, 'chat-focus', 'hand')
    await expect.poll(() => body(page)).toContain('Near center: cup')
    expect(await choices(page)).not.toContain('chat-held')
    expect(requests).toEqual([])
    await pressButton(page, 'finish-scan', 'hand')
    await expect(finishSheet(page)).toBeVisible()
  })
})

test.describe('Spatial conversation on IWER', () => {
  test.use({ serviceWorkers: 'block', userAgent: profiles.Quest })
  test('a missing ceiling and uncertain tag wait for actual new evidence', async ({ page }) => {
    test.setTimeout(80_000)
    const observe = (confidence: number) => page.evaluate(confidence => {
      const tags = [{ label: 'lamp', x: .7, y: 1.3, z: -1.2, confidence, captureIndex: confidence < .5 ? 1 : 2 }]
      type Hooks = { placeThings(input: typeof tags): Promise<boolean> }
      return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(tags)
    }, confidence)
    let requests = 0
    await page.route('**/capture/ask*', route => { requests++; return route.abort() })
    await speech(page, null)
    await start(page, true)
    await observe(.28)
    await pressButton(page, 'chat-ready', 'hand')
    await pressButton(page, 'chat-guide', 'controller')
    await expect.poll(async () => (await walk(page))?.context).toContain('Ceiling not detected')
    await capturePanel(page, 'ceiling-missing')
    await page.evaluate(() => { (window as unknown as { restoreCeiling(): void }).restoreCeiling() })
    await expect.poll(async () => (await walk(page))?.coach).toBe('Ceiling detected')
    await capturePanel(page, 'ceiling-found')
    await pressButton(page, 'guide', 'controller')
    await expect.poll(async () => (await walk(page))?.coach).toContain('another angle')
    await capturePanel(page, 'check-tag')
    await observe(.94)
    await expect.poll(async () => (await walk(page))?.coach).toBe('Lamp seen again')
    await expect.poll(async () => (await walk(page))?.context).toContain('clearer')
    await capturePanel(page, 'tag-found')
    await pressButton(page, 'ask', 'hand')
    await pressButton(page, 'chat', 'controller')
    await pressButton(page, 'chat-again', 'hand')
    await expect.poll(() => choices(page)).toContain('chat-check')
    await pressButton(page, 'chat-check', 'hand')
    await expect.poll(() => body(page)).toContain('tag is confirmed')
    await capturePanel(page, 'check-same-tag')
    await pressButton(page, 'chat-retry-pin', 'controller')
    await expect.poll(async () => (await walk(page))?.context).toBe('Check · lamp')
    await expect.poll(async () => (await walk(page))?.coach).toContain('another angle')
    await capturePanel(page, 'retry-same-tag')
    expect(requests).toBe(0)
    await pressButton(page, 'finish-scan', 'hand')
    await expect(finishSheet(page)).toBeVisible()
  })

  test('spoken interruption, local changes, declared holding and fresh scan guidance', async ({ page }) => {
    test.setTimeout(105_000)
    const voice = await speech(page, [])
    const requests: { history: unknown[]; live: { spatial?: unknown } }[] = []
    let release!: () => void
    const delayed = new Promise<void>(resolve => { release = resolve })
    await page.route('**/capture/ask*', async route => {
      requests.push(route.request().postDataJSON())
      const late = requests.length === 1
      if (late) await delayed
      await route.fulfill({ json: { answer: late ? 'Stale' : 'Look more closely at the cup.' } }).catch(() => {})
    })
    await start(page)
    await pressButton(page, 'chat-mic', 'controller')
    await expect.poll(() => title(page)).toContain('Listening')
    await pressButton(page, 'chat-stop', 'hand')
    expect((await voice()).aborted).toBe(1)
    expect(requests).toHaveLength(0)
    await pressButton(page, 'chat-overview', 'controller')
    await expect.poll(() => title(page)).toContain('Thinking')
    await capturePanel(page, 'interrupt')
    await pressButton(page, 'chat-stop', 'hand')
    release()
    await expect.poll(() => choices(page)).toContain('chat-ready')
    await pressButton(page, 'chat-ready', 'hand')
    await expect.poll(() => title(page)).toContain('On this device')
    await capturePanel(page, 'before-save')
    await page.evaluate(event => window.dispatchEvent(new CustomEvent(event, {
      detail: { label: 'cup', worldPos: { x: 0, y: 1.6, z: -1.2 } },
    })), ADD_MANUAL_TAG_EVENT)
    await expect.poll(async () => (await walk(page))?.things).toBe(3)
    await pressButton(page, 'chat-again', 'controller')
    await pressButton(page, 'chat-change', 'hand')
    await expect.poll(() => body(page)).toContain('cup · 0 → 1')
    await capturePanel(page, 'changed')
    await pressButton(page, 'chat-find', 'controller')
    await expect.poll(async () => (await walk(page))?.context).toBe('Find · cup')
    await capturePanel(page, 'find-cup')
    await pressButton(page, 'ask', 'controller')
    await pressButton(page, 'chat', 'hand')
    await pressButton(page, 'chat-again', 'hand')
    await pressButton(page, 'chat-focus', 'hand')
    await expect.poll(() => body(page)).toContain('Selected: cup')
    await expect.poll(() => body(page)).toContain('Near center: cup')
    expect(await choices(page)).not.toContain('chat-held')
    await capturePanel(page, 'view')
    await pressButton(page, 'chat-hold', 'hand')
    await expect.poll(() => body(page)).toContain('marked cup as held')
    await capturePanel(page, 'held')
    await pressButton(page, 'chat-held', 'controller')
    await expect.poll(() => body(page)).toContain('You marked this as held · cup')
    expect(requests).toHaveLength(1)
    await pressButton(page, 'chat-again', 'hand')
    await pressButton(page, 'chat-overview', 'hand')
    await expect.poll(() => body(page)).toContain('more closely')
    expect(requests[1]!.history).toEqual([])
    expect(requests[1]!.live.spatial).toEqual({ selected: 'cup', lookingAt: 'cup', held: 'cup' })
    await pressButton(page, 'chat-again', 'controller')
    await pressButton(page, 'chat-focus', 'hand')
    await pressButton(page, 'chat-release', 'hand')
    await expect.poll(() => choices(page)).not.toContain('chat-held')
    await pressButton(page, 'chat-again', 'controller')
    await pressButton(page, 'chat-ready', 'hand')
    await pressButton(page, 'chat-guide', 'controller')
    await expect.poll(async () => (await walk(page))?.page).toBe('walk')
    await expect.poll(async () => (await walk(page))?.context).not.toContain('Find')
    await capturePanel(page, 'guide')
    await pressButton(page, 'finish-scan', 'controller')
    await expect(finishSheet(page)).toBeVisible()
  })
})

test.describe('PICO model selection', () => {
  test.use({ serviceWorkers: 'block', userAgent: profiles.PICO })
  test('a model can be reviewed and applied in immersion before asking', async ({ page }) => {
    const questions: { modelId?: string }[] = []
    await page.route('**/capture/ask/models', route => route.fulfill({
      json: { defaultModel: 'local:4b', models: ['local:4b', 'chat:9b'] },
    }))
    await page.route('**/capture/ask', route => {
      questions.push(route.request().postDataJSON())
      return route.fulfill({ json: { answer: 'Check the table.' } })
    })
    await start(page)
    await pressButton(page, 'chat-model', 'hand')
    await expect.poll(() => body(page)).toContain('Server default')
    await pressButton(page, 'chat-prev-model', 'controller')
    await expect.poll(() => body(page)).toContain('chat:9b')
    await capturePanel(page, 'model')
    await pressButton(page, 'chat-use-model', 'hand')
    await expect.poll(() => body(page)).toContain('AI model set to chat:9b')
    expect(questions).toHaveLength(0)
    await pressButton(page, 'chat-overview', 'controller')
    await expect.poll(() => questions[0]?.modelId).toBe('chat:9b')
    await expect.poll(() => body(page)).toContain('Check the table.')
  })
  test('a stale model and a failed refresh offer one explicit fallback without resending', async ({ page }) => {
    const questions: { modelId?: string }[] = []
    await page.route('**/capture/ask/models', route => route.fulfill(questions.length
      ? { status: 503 } : { json: { defaultModel: 'local:4b', models: ['local:4b', 'chat:9b'] } }))
    await page.route('**/capture/ask', route => {
      questions.push(route.request().postDataJSON())
      return route.fulfill(questions.length === 1
        ? { status: 400, json: { code: 'invalid-model' } }
        : { json: { answer: 'Check the table.' } })
    })
    await start(page)
    await pressButton(page, 'chat-model', 'hand')
    await expect.poll(() => body(page)).toContain('Server default')
    await pressButton(page, 'chat-prev-model', 'controller')
    await expect.poll(() => body(page)).toContain('chat:9b')
    await pressButton(page, 'chat-use-model', 'hand')
    await pressButton(page, 'chat-overview', 'controller')
    await expect.poll(() => body(page)).toContain('That AI model is unavailable')
    expect(questions[0]?.modelId).toBe('chat:9b')
    await pressButton(page, 'chat-again', 'hand')
    await pressButton(page, 'chat-model', 'controller')
    await expect.poll(() => body(page)).toContain('Model list unavailable')
    expect(await choices(page)).not.toContain('chat-next-model')
    await pressButton(page, 'chat-use-model', 'hand')
    await expect.poll(() => body(page)).toContain('AI model set to Server default')
    expect(questions).toHaveLength(1)
    await pressButton(page, 'chat-overview', 'controller')
    await expect.poll(() => body(page)).toContain('Check the table.')
    expect(questions).toHaveLength(2)
    expect(questions[1]).not.toHaveProperty('modelId')
  })
})
