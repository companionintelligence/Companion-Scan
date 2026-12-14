/**
 * Scanner startup budget — the first-run path, held to measured limits.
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
 * The word budget is no longer held here. It went 20 words over in #223 and
 * stayed over, because this file only runs where a browser and a Vite server
 * do — GitHub CI runs no Playwright at all, so the only thing that ever
 * executed the assertion was a local `npm run loop`. It now lives in
 * tests/unit/node/startup_word_budget.test.ts, which computes the same number
 * from index.html and `resolveCapture()` for every subject x device and runs
 * in `npm run verify`, hence on every push.
 *
 * What is left here is the half a model cannot have: this measures the DOM a
 * browser actually paints, and asserts it against the model rather than
 * against a literal. If the scanner in tests/support/startup-budget.ts ever
 * reads the markup differently from the way Chrome renders it, this is what
 * says so.
 *
 * It also holds the screen's shape: every method is on it, with no drawer to open,
 * because the owner asked for that on 2026-11-29 (the ceiling moved with it).
 *
 * Since wave 29 a phone that has not finished onboarding opens on the first run
 * (src/ui/fp/first-run.ts) instead of the overlay. The overlay is what the help
 * button opens and `?onboarding=1` still forces it here, so the start screen it
 * sits on keeps its measurement. The first run's own pages are measured by the
 * last test below, against firstRunWords() in the same model.
 *
 * Run: npx playwright test --project=chromium-mock mock-scanner-startup-budget
 */
import { test, expect, type Page } from '@playwright/test'
import {
  MOCK_CASE,
  WORDS_BEFORE_CAMERA_MAX,
  countWords,
  firstRoomText,
  firstRunWords,
  wordsBeforeCamera,
} from './support/startup-budget.ts'
import { firstRoomView } from '../src/ui/fp/first-run.ts'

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

  test('reaching the camera takes four taps and stays under a word budget', async ({ page }) => {
    await page.goto('/?mock=xr8&onboarding=1')
    await expect(page.locator('#onboarding-overlay')).toBeVisible({ timeout: 15_000 })
    // Onboarding opens before the AR probe lands (F-14). Until it does, the start screen reads every path as unknown
    // and adds a fallback note; the model counts the settled screen, so wait for the probe before counting.
    await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled', { timeout: 15_000 })

    const onboardingWords = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.onboard-desc'))
        .reduce((a, e) => a + ((e as HTMLElement).textContent || '').trim().split(/\s+/).filter(Boolean).length, 0))
    const startWords = await wordCount(page, '#start-screen')
    // The status rows are written at runtime, all at once: one row when no server
    // answers, three when one does. Count their parts, not textContent: a label and
    // its text are separate blocks that textContent would fuse.
    await expect(page.locator('#ftue-status li').first()).toBeAttached({ timeout: 15_000 })
    const statusWords = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#ftue-status .ftue-label, #ftue-status .ftue-text, #ftue-status .ftue-signin'))
        .map((e) => e.textContent || '').join(' ').trim().split(/\s+/).filter(Boolean).length)

    // `?mock=xr8` loads the in-browser engine and nothing else, and `room` is
    // preselected — the one screen out of 24 this run renders. Parity first,
    // because a budget met by a model that has stopped seeing half the screen
    // is worse than no budget: the numbers must agree before either is trusted.
    const model = wordsBeforeCamera(MOCK_CASE.subject, MOCK_CASE.device)
    expect(onboardingWords, 'onboarding words: browser vs tests/support/startup-budget.ts')
      .toBe(model.onboarding)
    expect(startWords, 'start-screen words: browser vs tests/support/startup-budget.ts')
      .toBe(model.total - model.onboarding - model.status)
    // The rows say what the three endpoints answer, which differs between a
    // bare mock and a running install. So they are held to their worst case.
    expect(statusWords, 'status-row words: browser vs the worst case in tests/support/startup-budget.ts')
      .toBeLessThanOrEqual(model.status)

    // Was 197, then 120, 155, 110, 142 and, since every method is on the screen,
    // 190: see the reasoning on WORDS_BEFORE_CAMERA_MAX.
    // Held here too so the ceiling is checked against a real render and not only
    // against the model.
    expect(onboardingWords + startWords + statusWords, 'words shown before the camera')
      .toBeLessThanOrEqual(WORDS_BEFORE_CAMERA_MAX)

    // Every method is on the screen, with no drawer to open, and each card is on it once.
    await expect(page.locator('#start-alt-toggle')).toHaveCount(0)
    await expect(page.locator('#start-paths [data-recommended="true"]')).toBeVisible()
    for (const id of ['start-tripod-card', 'start-upload-card', 'start-editor-card']) {
      await expect(page.locator('#' + id), '#' + id).toBeVisible()
    }

    // Taps 1 and 2 — Continue through the two onboarding steps. There is no Skip: the first step comes before the
    // permission prompts, and App Review 5.1.1(iv) wants one neutral button there.
    await expect(page.locator('#onboard-skip')).toHaveCount(0)
    await page.locator('#onboard-next-btn').click()
    await page.locator('#onboard-next-btn').click()
    // Tap 3 — choose the scan path.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.locator('#start-ar-btn').click()

    // Tap 4 — proceed without a Place. The label must read as "carry on", not
    // as "abandon": with no saved Places and no GPS fix, this and "Create New
    // Place Project" are the only choices, and a first-run visitor who reads
    // this one as Cancel has no way to the camera that does not involve
    // filling in a form they did not ask for.
    const skip = page.locator('#place-skip-btn')
    await expect(skip).toBeVisible({ timeout: 15_000 })
    await expect(skip).not.toHaveText(/^cancel$/i)
    await skip.click()

    await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator('#scan-stats')).toHaveText(/\d+ pts/, { timeout: 25_000 })
  })

  test('the camera stays the subject once scanning', async ({ page }) => {
    await page.goto('/?mock=xr8')
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.locator('#start-ar-btn').click()
    // Wait for the sheet rather than clicking straight through it: the Place
    // modal renders asynchronously (it reads the project store and waits on a
    // geo fix), and under a loaded worker that is well past Playwright's
    // default click timeout. Clicking blind passed alone and failed in the
    // full-suite run.
    const skip = page.locator('#place-skip-btn')
    await expect(skip).toBeVisible({ timeout: 20_000 })
    await skip.click()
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
    const pageWords = () => page.locator('.fp-page').evaluate((el) => (el as HTMLElement).innerText.trim().split(/\s+/).filter(Boolean).length)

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
