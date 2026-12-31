/**
 * When a walk can't start (A32) and what Home and a Room page say of the server and its jobs (A33), wave 29's 0016, at
 * 411 x 960: each failed start's page with its buttons, the walk starting by itself once the camera is allowed, Try again
 * after a start that failed once, the ways round, each of Home's cards with its one action and Didn't build in Make more.
 *
 * The phone's AR is a stand-in ScanAR plugin, as tests/mock-native-ar.spec.ts has it, whose start can fail. The Scan
 * server is routed in the page. Words and the order of the cards are unit-tested in
 * tests/unit/node/footprint_problems.test.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-problems
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { CANT_START_COPY, cantStartWords, jobProblemText, SERVER_PROBLEM_COPY, serverProblemText } from '../src/ui/fp/problem-copy'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys'
import { saveWalk } from './support/finish.ts'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  // The apps ship no service worker and one would answer the requests page.route stands in for.
  serviceWorkers: 'block',
})

const CAMERA_REFUSED = 'Camera permission was not granted, so AR cannot start.'
const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/** A dev server's origin is https://localhost:<port>, so the server is called localhost. */
const SERVER = 'localhost'

interface ServerState {
  /** How `GET /projects` and `GET /health` answer. `other`: a web server that isn't Companion Scan. */
  answers: 'up' | 'down' | 'sign-in' | 'other'
  takesScans: boolean
  jobs: Record<string, unknown>[]
  queued: string[]
}

async function scanServer(page: Page): Promise<ServerState> {
  const state: ServerState = { answers: 'up', takesScans: true, jobs: [], queued: [] }
  const home = { projectId: 'home', name: 'Home', floors: [], createdAt: 1, updatedAt: 1, revision: 1, areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }] }
  const scans = [{
    scanId: 's-living', filename: 's-living.glb', areaId: 'living', capturedAt: new Date(Date.now() - 3_600_000).toISOString(),
    calibrationStatus: 'verified', localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, detectionCount: 18,
  }]
  const world = () => ({ scans, things: [], editPatches: [], comments: [], members: [], jobs: state.jobs })
  const other = (route: Route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Another app</title>' })
  const answer = (json: () => unknown) => (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    if (state.answers === 'down') return route.abort('connectionrefused')
    if (state.answers === 'other') return other(route)
    if (state.answers === 'sign-in') return route.fulfill({ status: 401, json: { error: 'Sign in' } })
    return route.fulfill({ json: json() })
  }
  await page.route('**/projects', answer(() => [home]))
  await page.route(/\/projects\/home$/, answer(() => home))
  await page.route(/\/projects\/[^/]+\/world$/, answer(world))
  await page.route(/\/worlds\/project-home$/, answer(world))
  await page.route('**/worlds/default', (route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/project-home/inventory', (route) => route.fulfill({ json: [] }))
  await page.route('**/worlds/project-home/jobs', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: state.jobs })
    const { type } = route.request().postDataJSON() as { type: string }
    state.queued.push(type)
    state.jobs = [...state.jobs, { jobId: `again-${state.queued.length}`, worldId: 'w', type, scanId: 's-living', status: 'queued', capabilities: [], createdAt: new Date().toISOString(), updatedAt: '' }]
    return route.fulfill({ status: 202, json: {} })
  })
  await page.route('**/health', (route) => {
    if (state.answers === 'down') return route.abort('connectionrefused')
    if (state.answers === 'other') return other(route)
    return route.fulfill({ json: { status: 'ok', version: '0.1.0', model: 'Ollama/qwen3-vl:4b', engineLoadState: 'ready' } })
  })
  await page.route('**/upload-scan', (route) => (state.takesScans
    ? route.fulfill({ json: { filename: 'room-scan-test.glb' } })
    : route.abort('connectionrefused')))
  await page.route('**/capabilities?versions=0', (route) => route.fulfill({
    json: { pipelines: ['lingbot-map-reconstruct', 'splat-train', 'floor-plan'].map((id) => ({ id, status: 'ready' })) },
  }))
  return state
}

interface PhoneOptions {
  /** What each start fails with, in order over the page's reloads; null and everything after the list starts. */
  starts?: (string | null)[]
  /** The phone has its own AR. Without it Details says it isn't supported. */
  supported?: boolean
  platform?: 'android' | 'ios'
}

/** A phone app whose ScanAR plugin starts as `starts` says and whose camera can be allowed in its settings. */
async function phoneApp(page: Page, options: PhoneOptions = {}): Promise<void> {
  await page.addInitScript(({ starts = [], supported = true, platform = 'android' }: PhoneOptions) => {
    const kept = (key: string): number => Number(sessionStorage.getItem(key) ?? '0')
    const bump = (key: string): void => { sessionStorage.setItem(key, String(kept(key) + 1)) }
    const listeners = new Map<string, ((event: unknown) => void)[]>()
    const emit = (name: string, data: unknown): void => { for (const listener of listeners.get(name) ?? []) listener(data) }
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const t = Math.tan(Math.PI / 6)
    const projection = [1 / (0.75 * t), 0, 0, 0, 0, 1 / t, 0, 0, 0, 0, -1.0002, -1, 0, 0, -0.02, 0]
    const timers: ReturnType<typeof setInterval>[] = []
    const plugin = {
      capabilities: () => Promise.resolve({ platform, engine: supported ? (platform === 'ios' ? 'arkit' : 'arcore') : 'none', supported, depth: false }),
      checkPermissions: () => Promise.resolve({ camera: kept('camera-allowed') ? 'granted' : 'denied' }),
      openSettings: () => {
        bump('settings-opened')
        return Promise.resolve()
      },
      start: () => {
        const failure = starts[kept('starts')] ?? null
        bump('starts')
        if (failure) return Promise.reject(new Error(failure))
        timers.push(setInterval(() => emit('pose', { timestamp: performance.now() / 1000, transform: identity, projection, tracking: 'normal' }), 33))
        timers.push(setInterval(() => {
          const points = Array.from({ length: 90 }, (_, at) => (at % 3 === 2 ? -1 - Math.random() * 2 : (Math.random() - 0.5) * 2))
          emit('points', { timestamp: performance.now() / 1000, points })
        }, 200))
        const width = window.innerWidth
        return Promise.resolve({ rect: { x: 0, y: (window.innerHeight - width / 0.75) / 2, width, height: width / 0.75 }, cameraAspect: 0.75 })
      },
      stop: () => {
        for (const timer of timers.splice(0)) clearInterval(timer)
        return Promise.resolve()
      },
      captureFrame: () => Promise.reject(new Error('no photo in this stand-in')),
      hitTest: () => Promise.resolve({ hit: false }),
      addListener: (event: string, listener: (event: unknown) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener])
        return Promise.resolve({ remove: () => Promise.resolve() })
      },
    }
    ;(window as unknown as Record<string, unknown>)['Capacitor'] = { isNativePlatform: () => true, getPlatform: () => platform, Plugins: { ScanAR: plugin } }
  }, options)
}

/** A browser whose AR is WebXR, with a session that never starts: `name` is the error's. */
async function noSession(page: Page, name: string, message: string): Promise<void> {
  await page.addInitScript(([errorName, text]) => {
    Object.defineProperty(navigator, 'xr', {
      value: { isSessionSupported: async () => true, requestSession: async () => { throw new DOMException(text, errorName) } },
      configurable: true,
    })
  }, [name, message] as const)
}

async function shot(page: Page, name: string): Promise<void> {
  if (!process.env['SHOTS']) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${process.env['SHOTS']}/${name}.png` })
}

async function openHome(page: Page, url = '/?mock=xr8&project=home'): Promise<void> {
  await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
  await page.goto(url)
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
}

const cantStart = (page: Page) => page.locator('#cant-start')
const walking = (page: Page) => expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
const kept = (page: Page, key: string) => page.evaluate((name) => sessionStorage.getItem(name), key)

/** Scan a room, then the page that says why it didn't start. */
async function failToStart(page: Page, problem: 'camera' | 'motion' | 'no-live' | 'didnt-start', shell: 'android' | 'ios' | null): Promise<void> {
  await page.locator('#start-ar-btn').click()
  await expect(cantStart(page)).toHaveAttribute('data-problem', problem, { timeout: 30_000 })
  const words = cantStartWords(problem, shell)
  await expect(cantStart(page).getByRole('heading', { level: 1, name: words.title })).toBeVisible()
  await expect(cantStart(page)).toContainText(words.body)
  await expect(page.locator('#camera-hud'), 'the camera that waited over Home has gone').toBeHidden()
}

test.describe('when a walk can\'t start', () => {
  test.setTimeout(120_000)

  test('A32: the camera refused in the Android app: Open Settings and the walk starts once it is allowed', async ({ page }) => {
    await scanServer(page)
    await phoneApp(page, { starts: [CAMERA_REFUSED] })
    await openHome(page, '/?ar=native&onboarding=0&project=home')
    await failToStart(page, 'camera', 'android')
    await shot(page, 'cant-start-camera')
    await page.locator('#cant-start-settings').click()
    await expect.poll(() => kept(page, 'settings-opened')).toBe('1')
    // Back from Settings with nothing changed: the page stays.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForTimeout(500)
    await expect(cantStart(page)).toBeVisible()
    // And with the camera allowed there: the walk starts by itself, in the place Home showed.
    await page.evaluate(() => {
      sessionStorage.setItem('camera-allowed', '1')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await walking(page)
    await expect(cantStart(page)).toHaveCount(0)
    expect(new URL(page.url()).search, 'a reload shows Home').toBe('?ar=native&onboarding=0&project=home')
    expect(await kept(page, 'starts')).toBe('2')
  })

  test('A32: the way round a refused camera is Home\'s ways to scan and Back leaves Home as it was', async ({ page }) => {
    await scanServer(page)
    await phoneApp(page, { starts: [CAMERA_REFUSED, CAMERA_REFUSED] })
    await openHome(page, '/?ar=native&onboarding=0&project=home')
    await failToStart(page, 'camera', 'android')
    await page.goBack()
    await expect(cantStart(page)).toHaveCount(0)
    await expect(page.locator('#start-ar-btn')).toBeEnabled()
    await expect(page.locator('#home-place-name')).toHaveText('Home')

    // Scan a room again: the runtime was used up, so the walk is tried on a page loaded again.
    await failToStart(page, 'camera', 'android')
    expect(await kept(page, 'starts')).toBe('2')
    await page.locator('#cant-start-other').click()
    await expect(cantStart(page)).toHaveCount(0)
    await expect(page.locator('#home-ways-heading')).toBeInViewport()
    await expect(page.locator('#home-way-video')).toBeVisible()
  })

  test('A32b: a start that fails once: Try again starts the walk', async ({ page }) => {
    await scanServer(page)
    // Neither the phone's AR nor the browser's engine: the engine's file doesn't load.
    await page.route(/\/xr(?:extras)?\.js/, (route) => route.abort())
    await phoneApp(page, { starts: ['ARCore session could not be created'] })
    await openHome(page, '/?ar=native&onboarding=0&project=home')
    await failToStart(page, 'didnt-start', 'android')
    await shot(page, 'cant-start-again')
    await expect(cantStart(page).getByRole('button')).toHaveText(['Home', CANT_START_COPY.tryAgain, CANT_START_COPY.tripodInstead])
    await page.locator('#cant-start-again').click()
    await walking(page)
    expect(await kept(page, 'starts')).toBe('2')
  })

  test('A32b: Use a tripod instead opens Tripod over Home', async ({ page }) => {
    await scanServer(page)
    await noSession(page, 'InvalidStateError', 'There is already an active session')
    await openHome(page, '/?ar=webxr&onboarding=0&project=home')
    await failToStart(page, 'didnt-start', null)
    await page.locator('#cant-start-tripod').click()
    await expect(cantStart(page)).toHaveCount(0)
    await expect(page.locator('.fp-page.fp-tripod')).toBeVisible()
  })

  test('A32d: a phone that can\'t scan as you walk: what was tried and the three ways that need no live scanning', async ({ page }) => {
    await scanServer(page)
    // Nothing to scan with: no ARCore, a browser session the phone can't give and an engine whose file doesn't load. The
    // page forces neither, since a phone sent to the browser's engine (?ar=webxr) isn't asked about ARCore.
    await page.route(/\/xr(?:extras)?\.js/, (route) => route.abort())
    await phoneApp(page, { supported: false })
    await noSession(page, 'NotSupportedError', 'The specified session configuration is not supported.')
    await openHome(page, '/?onboarding=0&project=home')
    await failToStart(page, 'no-live', 'android')
    await shot(page, 'cant-start-no-live')
    const details = page.locator('#cant-start-details')
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    await details.click()
    const tried = page.locator(`#${await details.getAttribute('aria-controls')}`)
    await expect(tried.locator('span')).toHaveText(['ARCore isn\'t supported on this phone.', 'The browser engine didn\'t start.'])
    await shot(page, 'cant-start-no-live-details')
    await page.locator('#cant-start-video').click()
    await expect(cantStart(page)).toHaveCount(0)
    await expect(page.locator('#upload-choose')).toBeVisible({ timeout: 15_000 })
    await page.goBack()
    // Home knows the phone now: Tripod is the pinned way and the walks are set apart.
    await expect(page.locator('#home-use-tripod')).toBeVisible()
    await expect(page.locator('#home-ways-off')).toBeVisible()
  })

  test('A32c: motion access refused: the camera doesn\'t open', async ({ page }) => {
    await scanServer(page)
    await page.addInitScript(() => {
      for (const type of [DeviceOrientationEvent, DeviceMotionEvent]) Object.assign(type, { requestPermission: () => Promise.resolve('denied') })
    })
    await openHome(page)
    await failToStart(page, 'motion', null)
    await shot(page, 'cant-start-motion-browser')
    await expect(page.locator('#cant-start-again')).toBeVisible()
    await page.goBack()
    // Asked again on the next tap and allowed there: the walk starts on this page, whose runtime was never used.
    await page.evaluate(() => {
      for (const type of [DeviceOrientationEvent, DeviceMotionEvent]) Object.assign(type, { requestPermission: () => Promise.resolve('granted') })
    })
    await expect(cantStart(page)).toHaveCount(0)
    await page.locator('#start-ar-btn').click()
    await walking(page)
  })

  test('A32c: in the iPhone app, Open Settings', async ({ page }) => {
    await scanServer(page)
    await phoneApp(page, { platform: 'ios' })
    await page.addInitScript(() => {
      for (const type of [DeviceOrientationEvent, DeviceMotionEvent]) Object.assign(type, { requestPermission: () => Promise.resolve('denied') })
    })
    await openHome(page, '/?ar=native&onboarding=0&project=home')
    await failToStart(page, 'motion', 'ios')
    await shot(page, 'cant-start-motion')
    await page.locator('#cant-start-settings').click()
    await expect.poll(() => kept(page, 'settings-opened')).toBe('1')
    expect(await kept(page, 'starts'), 'no session was started').toBeNull()
  })
})

const card = (page: Page) => page.locator('.fp-home-banner')

test.describe('the server\'s problems on Home', () => {
  test.setTimeout(90_000)

  test('A33: not answering: what was asked under Details and Try again takes the card away once it answers', async ({ page }) => {
    const state = await scanServer(page)
    await openHome(page)
    await expect(page.locator('#home-rooms')).toContainText('Living room', { timeout: 15_000 })
    await expect(card(page)).toBeHidden()

    state.answers = 'down'
    await page.reload()
    await expect(card(page)).toContainText(serverProblemText({ kind: 'not-answering', status: null, lastAnswerAt: null }, SERVER), { timeout: 20_000 })
    await expect(page.locator('.fp-topbar-offline'), 'the phone itself is online').toHaveCount(0)
    await expect(page.locator('#start-ar-btn'), 'a walk works with no server').toBeEnabled()
    await shot(page, 'server-not-answering')
    await card(page).getByRole('button', { name: SERVER_PROBLEM_COPY.details }).click()
    const details = page.locator(`#${await page.locator('#home-server-details').getAttribute('aria-controls')}`)
    await expect(details).toHaveText(new RegExp(`^Last answer at \\d\\d:\\d\\d\\. Tried https://localhost:\\d+/health\\.$`))
    await shot(page, 'server-not-answering-details')

    const again = page.locator('#home-try-again')
    await again.click()
    await expect(details, 'the card it was opened on is still there').toBeVisible()
    await expect(again).toHaveText(SERVER_PROBLEM_COPY.tryAgain)
    state.answers = 'up'
    await again.click()
    await expect(card(page)).toBeHidden({ timeout: 15_000 })
  })

  test('A33: an ended sign-in is only ever that and Sign in goes to the server\'s', async ({ page }) => {
    const state = await scanServer(page)
    state.answers = 'sign-in'
    let asked = ''
    await page.route('**/authenticate**', (route) => {
      if (!route.request().isNavigationRequest()) return route.fulfill({ json: { enabled: false } })
      asked = route.request().url()
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Sign in</title>' })
    })
    await openHome(page)
    await expect(card(page)).toContainText(serverProblemText({ kind: 'sign-in' }, SERVER), { timeout: 20_000 })
    await expect(card(page).getByRole('button')).toHaveText([SERVER_PROBLEM_COPY.signIn])
    await shot(page, 'server-sign-in')
    await page.locator('#home-sign-in').click()
    await expect.poll(() => asked).not.toBe('')
  })

  test('A33: something else at the address, in an app: Open Settings', async ({ page }) => {
    const state = await scanServer(page)
    state.answers = 'other'
    await phoneApp(page)
    await openHome(page, '/?ar=native&onboarding=0&project=home')
    await expect(card(page)).toContainText(serverProblemText({ kind: 'wrong-server' }, SERVER), { timeout: 20_000 })
    await shot(page, 'server-wrong')
    await page.locator('#home-open-settings').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  })

  test('A33: offline is the phone\'s, says so in the top bar and goes by itself', async ({ page, context }) => {
    await scanServer(page)
    await openHome(page)
    await expect(page.locator('#home-rooms')).toContainText('Living room', { timeout: 15_000 })
    await context.setOffline(true)
    await expect(card(page)).toContainText(serverProblemText({ kind: 'offline' }, SERVER), { timeout: 15_000 })
    await expect(page.locator('.fp-topbar-offline')).toBeVisible()
    await expect(card(page).getByRole('button')).toHaveCount(0)
    await shot(page, 'server-offline')
    await context.setOffline(false)
    await expect(card(page)).toBeHidden({ timeout: 15_000 })
    await expect(page.locator('.fp-topbar-offline')).toHaveCount(0)
  })

  test('A33: a scan the server didn\'t answer for waits and Send now sends it', async ({ page }) => {
    const state = await scanServer(page)
    state.takesScans = false
    await phoneApp(page)
    await openHome(page, '/?ar=native&onboarding=0&project=home')
    await page.locator('#start-ar-btn').click()
    await walking(page)
    const sheet = await saveWalk(page)
    await expect(sheet.locator('.fp-sheet-title')).toContainText('phone', { timeout: 30_000 })
    await page.goBack()
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await expect(card(page)).toContainText(serverProblemText({ kind: 'waiting', scans: 1 }, SERVER), { timeout: 20_000 })
    await shot(page, 'server-waiting')
    state.takesScans = true
    await page.locator('#home-send-now').click()
    await expect(card(page)).toBeHidden({ timeout: 20_000 })
  })
})

test.describe('a job that didn\'t build', () => {
  test.setTimeout(90_000)
  const failed = (type: string, error: string) => ({ jobId: `f-${type}`, worldId: 'w', type, scanId: 's-living', status: 'failed', error, capabilities: [], createdAt: '2026-12-14T21:20:00Z', updatedAt: '' })
  const NO_PHOTOS = 'lingbot-map-reconstruct requires RGB keyframe observations, and the server has none for this scan. Scan it again with Camera frames turned on.'
  const LOST = 'The server could not record how this job ended, so it is shown as failed. Queue it again.'

  test('A33c: too few photos is Scan again, a server that stopped is Try again and the tool\'s words stay in Details', async ({ page }) => {
    const state = await scanServer(page)
    state.jobs = [failed('lingbot-map-reconstruct', NO_PHOTOS), failed('splat-train', LOST)]
    await openHome(page)
    await page.locator('#home-rooms .fp-row', { hasText: 'Living room' }).first().click()
    const model = page.locator('#room-page-make-model')
    await expect(model).toContainText('Didn\'t build', { timeout: 15_000 })
    await model.scrollIntoViewIfNeeded()
    await expect(model).toContainText(jobProblemText('model', 'few-photos', SERVER))
    await expect(model.getByRole('button')).toHaveText(['Scan again', 'Details'])
    const tool = page.locator('#room-page-tool-model')
    await expect(tool).toBeHidden()
    await model.getByRole('button', { name: 'Details' }).click()
    await expect(tool).toHaveText(NO_PHOTOS)
    await shot(page, 'job-problems')

    const splat = page.locator('#room-page-make-photoReal')
    await expect(splat).toContainText(jobProblemText('photoReal', 'stopped', SERVER))
    await splat.getByRole('button', { name: 'Try again' }).click()
    await expect(splat).toContainText('Building', { timeout: 15_000 })
    expect(state.queued).toEqual(['splat-train'])

    await model.getByRole('button', { name: 'Scan again' }).click()
    await walking(page)
  })
})
