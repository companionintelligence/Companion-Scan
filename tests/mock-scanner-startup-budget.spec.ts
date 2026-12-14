/**
 * Scanner startup budget — the way to the camera, held to measured limits.
 *
 * The startup had drifted into five full-screen tutorial steps (139 words of
 * copy naming SLAM, VLM, Gaussian Splats and GLB) in front of a start screen,
 * in front of a mandatory Place picker whose only non-creating button was
 * labelled "Cancel". Nothing failed, so nothing caught it — the one spec that
 * covered this screen (mock-ftue) had been red since #128 and CI never runs
 * Playwright at all.
 *
 * These are budgets, not pixel snapshots: they say "the camera stays the
 * subject and the words stay few" without freezing the design. Each ceiling
 * sits just above the measured value at the time of writing, so a real
 * regression trips it and a cosmetic tweak does not.
 *
 * The word budget is not held here. It went 20 words over in #223 and stayed
 * over, because this file only runs where a browser and a Vite server do. It
 * lives in tests/unit/node/startup_word_budget.test.ts, which computes the same
 * numbers from source for every state and device and runs in `npm run verify`,
 * hence on every push.
 *
 * What is left here is the half a model cannot have: this measures the DOM a
 * browser actually paints, and asserts it against the model rather than
 * against a literal. If tests/support/startup-budget.ts ever reads a screen
 * differently from the way Chrome renders it, this is what says so.
 *
 * Since wave 29 the screen the camera is one tap from is Home (src/ui/fp/home.ts,
 * 0004), and a phone that has not finished onboarding reads the first run
 * (src/ui/fp/first-run.ts) before it. The onboarding overlay opens only from
 * Settings and `?onboarding=1`; it keeps its own ceiling, measured first below.
 *
 * Run: npx playwright test --project=chromium-mock mock-scanner-startup-budget
 */
import { test, expect, type Page } from '@playwright/test'
import {
  HOME_MOCK,
  WORDS_BEFORE_CAMERA_MAX,
  countWords,
  firstRoomText,
  firstRunWords,
  homeWords,
} from './support/startup-budget.ts'
import { firstRoomView } from '../src/ui/fp/first-run.ts'
import { HOME_COPY } from '../src/ui/fp/home-copy.ts'

test.use({
  viewport: { width: 375, height: 812 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

/** Words in an element's rendered text, ignoring collapsed whitespace. */
async function wordCount(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel) as HTMLElement | null
    if (!el) return 0
    return (el.innerText || '').trim().split(/\s+/).filter(Boolean).length
  }, selector)
}

/**
 * Fraction of the viewport painted over by UI, as a percentage.
 *
 * Deliberately NOT elementFromPoint: the HUD is `pointer-events: none`, so a
 * hit-test walks straight through it and reports the camera as unobstructed
 * (measured 6.8% that way, against 23.6% actually painted). This rasterises
 * the union of every visible element that paints a background — which is what
 * "UI over the camera" means to someone holding the phone.
 */
async function occlusionPct(page: Page): Promise<number> {
  return page.evaluate(() => {
    const W = innerWidth, H = innerHeight, S = 8
    const painted: DOMRect[] = []
    const walk = (n: Element) => {
      for (const e of Array.from(n.children)) {
        const cs = getComputedStyle(e)
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
        const r = e.getBoundingClientRect()
        if (r.width < 2 || r.height < 2 || r.right <= 0 || r.bottom <= 0 || r.left >= W || r.top >= H) {
          walk(e)
          continue
        }
        const m = (cs.backgroundColor || '').match(/rgba?\(([^)]+)\)/)
        const parts = m ? m[1].split(',') : []
        const alpha = m ? (parts[3] !== undefined ? parseFloat(parts[3]) : 1) : 0
        if (alpha > 0.05 || cs.backdropFilter !== 'none') painted.push(r)
        walk(e)
      }
    }
    walk(document.body)

    const grid = new Set<string>()
    for (const r of painted) {
      const x0 = Math.max(0, r.left), x1 = Math.min(W, r.right)
      const y0 = Math.max(0, r.top), y1 = Math.min(H, r.bottom)
      for (let y = Math.floor(y0 / S) * S + S / 2; y < y1; y += S) {
        for (let x = Math.floor(x0 / S) * S + S / 2; x < x1; x += S) {
          if (x < x0 || y < y0) continue
          grid.add(`${x},${y}`)
        }
      }
    }
    return (grid.size / (Math.ceil(W / S) * Math.ceil(H / S))) * 100
  })
}

test.describe('scanner startup budget', () => {
  test.setTimeout(90_000)

  test('onboarding is short, plain, and jargon-free', async ({ page }) => {
    // The overlay Settings opens until the Settings page (0005); `?onboarding=1` opens it at boot.
    await page.goto('/?mock=xr8&onboarding=1')
    await expect(page.locator('#onboarding-overlay')).toBeVisible({ timeout: 15_000 })

    // Two steps. This is the only thing between a first-run visitor and the
    // camera; it went 3 → 5 once without anyone noticing.
    await expect(page.locator('.onboard-step')).toHaveCount(2)
    // The dots are the progress affordance — a mismatch silently lies about
    // how much is left, which is exactly what a five-dot/five-step wall did.
    await expect(page.locator('.onboard-dot')).toHaveCount(2)

    const words = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.onboard-desc'))
        .reduce((a, e) => a + ((e as HTMLElement).textContent || '').trim().split(/\s+/).filter(Boolean).length, 0))
    expect(words, 'total onboarding body words (was 139)').toBeLessThanOrEqual(60)

    // Implementation vocabulary belongs in the repo, not on a first-run screen.
    const copy = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.onboard-title, .onboard-desc'))
        .map(e => (e as HTMLElement).textContent || '').join(' '))
    for (const term of ['SLAM', 'VLM', 'Gaussian', 'GLB', 'keyframe', 'pipeline']) {
      expect(copy, `onboarding copy must not say "${term}"`).not.toMatch(new RegExp(term, 'i'))
    }
  })

  test('Home reads what the model counts, and the camera is one tap from it', async ({ page }) => {
    // The mock's Home (HOME_MOCK in tests/support/startup-budget.ts): `?mock=xr8` loads the in-browser engine and
    // nothing else, the place list answers with no places and the capability report with a server that builds 3D. So
    // Home reads No rooms yet with the empty plan, every way to scan and Scan a room, with no Offline pill.
    let listed = 0
    await page.route('**/projects', (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      listed += 1
      return route.fulfill({ json: [] })
    })
    await page.route('**/capabilities?versions=0', (route) => route.fulfill({
      json: { pipelines: [{ id: 'lingbot-map-reconstruct', status: 'ready' }] },
    }))
    await page.goto('/?mock=xr8')
    await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled', { timeout: 15_000 })
    await expect.poll(() => listed, { timeout: 15_000, message: 'Home reads the place list' }).toBeGreaterThan(0)
    // The button is counted once it can be pressed: until then its status line is there for a screen reader.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await expect(page.locator('#home-place-meta')).toHaveText(HOME_COPY.noRooms)
    await expect(page.locator('#home-plan')).toBeVisible()

    // Parity first, because a budget met by a model that has stopped seeing half the screen is worse than no budget:
    // the numbers must agree before either is trusted. Polled, because Home draws again once the place list is read.
    const model = homeWords(HOME_MOCK.state, HOME_MOCK.device)
    await expect.poll(() => wordCount(page, '#start-screen'), {
      timeout: 15_000,
      message: 'Home\'s words: browser vs tests/support/startup-budget.ts',
    }).toBe(model.total)
    await expect(page.locator('.fp-topbar-offline')).toHaveCount(0)
    expect(model.total, 'words shown before the camera').toBeLessThanOrEqual(WORDS_BEFORE_CAMERA_MAX)

    // Every way to scan is on Home, with no drawer to open, and Scan a room is pinned at its foot.
    for (const id of ['whole-home', 'object', 'person', 'tripod', 'video', 'photos']) {
      await expect(page.locator('#home-way-' + id), id).toBeVisible()
    }
    await expect(page.locator('#home-ways-off')).toBeHidden()

    // One tap: Scan a room opens the camera, with no Place sheet on the way (the walk names the place at Finish).
    await page.locator('#start-ar-btn').click()
    await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('#scan-stats')).toHaveText(/\d+ pts/, { timeout: 25_000 })
  })

  test('the camera stays the subject once scanning', async ({ page }) => {
    await page.goto('/?mock=xr8')
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.locator('#start-ar-btn').click()
    await expect(page.locator('#scan-stats')).toHaveText(/\d+ pts/, { timeout: 30_000 })

    // No fix yet under mocks: the chip must be hidden, not showing "Locating…"
    // / "Compass waiting" as if stuck. Asserted BEFORE the chip is populated
    // below — order matters, these two assertions describe opposite states.
    await expect(page.locator('#geo-chip')).toBeHidden()

    // The steady-state status must fit #status-row (~211px, about 25
    // characters) on one line. "Tracking — tap to capture" wrapped, leaving
    // "capture" dangling under the quality chip.
    // Poll rather than sample once: setStatus() also carries transient notices
    // (e.g. "Point cloud thinned to save memory"), so a single read can catch
    // one mid-flight and fail on copy that is allowed to be long.
    await expect.poll(
      async () => ((await page.locator('#status-text').textContent()) ?? '').trim().length,
      { timeout: 20_000, message: 'steady-state status copy must fit #status-row on one line' },
    ).toBeLessThanOrEqual(28)

    // Now measure the WORST case, not the convenient one. Under mocks there is
    // never a GPS fix, so the HUD is at its smallest — which is exactly what
    // made the desktop number (21.4%) look comfortable while a real phone with
    // a fix measured 32.3% on the same build. Populate the chip the way
    // updateGeoIndicator() does on hardware and hold the budget against that.
    await page.evaluate(() => {
      const chip = document.getElementById('geo-chip')
      const address = document.getElementById('geo-address')
      if (!chip || !address) return
      address.textContent = '12345 Old Sample Road, Example City, California 00000'
      chip.style.display = 'flex'
    })

    const pct = await occlusionPct(page)
    expect(pct, 'viewport painted over by UI, geo chip populated (device measured 32.3 before)')
      .toBeLessThanOrEqual(25)
  })

  test('the first run reads what the model counts, on Welcome and on Your first room', async ({ page }) => {
    // Parity for firstRunWords(), as the start screen's above. `?firstrun=welcome` opens Welcome and connect as a phone
    // with no server sees it; `?firstrun=1` opens Your first room on this page's own server, whose capability report is
    // answered here so the line under the photos question is the one for a server that builds 3D.
    await page.route('**/capabilities?versions=0', (route) => route.fulfill({
      json: { pipelines: [{ id: 'lingbot-map-reconstruct', status: 'ready' }] },
    }))
    // Home is a page too (#start-screen, under the first run): the first run's page is the other one.
    const pageWords = () => page.locator('.fp-page:not(.fp-home)').evaluate((el) => (el as HTMLElement).innerText.trim().split(/\s+/).filter(Boolean).length)

    await page.goto('/?mock=xr8&firstrun=welcome')
    await expect(page.locator('.fp-welcome')).toBeVisible({ timeout: 15_000 })
    const { welcome } = firstRunWords()
    expect(await pageWords(), 'Welcome and connect: browser vs tests/support/startup-budget.ts').toBe(welcome)

    await page.goto('/?mock=xr8&firstrun=1')
    await expect(page.locator('.fp-first-room')).toBeVisible({ timeout: 15_000 })
    const host = new URL(page.url()).host
    const camera = await page.evaluate(async () => (await navigator.permissions.query({ name: 'camera' as PermissionName })).state)
    const view = firstRoomView({
      name: host.split(':')[0]!, host, builds: 'yes', consentGiven: false, ios: false, cameraAllowed: camera === 'granted',
    })
    const model = firstRoomText(view).reduce((a, t) => a + countWords(t), 0)
    const words = await pageWords()
    expect(words, 'Your first room: browser vs tests/support/startup-budget.ts').toBe(model)
    expect(words, 'Your first room before the camera').toBeLessThanOrEqual(WORDS_BEFORE_CAMERA_MAX)
  })
})
