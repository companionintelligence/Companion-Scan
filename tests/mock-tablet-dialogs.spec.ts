/**
 * Where a pop-up opens on a tablet (public/styles/app.css, src/ui/fp/sheet.ts, src/ui/shell-dialog.ts): a card in the
 * middle of the screen, not a phone's sheet stretched along its foot. A phone keeps its sheet.
 *
 * Run: npx playwright test --project=chromium-mock mock-tablet-dialogs
 */
import { test, expect, type Locator, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block', hasTouch: true })

const TABLETS = {
  'an iPad Pro on its side': { width: 1366, height: 1024 },
  'an iPad Pro upright': { width: 1024, height: 1366 },
  'an iPad mini upright': { width: 744, height: 1133 },
}
const WIDEST = 480

/** A blank scan page with a visible area `keyboard` px shorter than the screen (as mock-footprint-components draws one). */
async function blankScanPage(page: Page, keyboard = 0): Promise<void> {
  if (keyboard > 0) {
    await page.addInitScript((shut) => {
      const visual = Object.assign(new EventTarget(), { height: innerHeight - shut, width: innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 })
      Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => visual })
    }, keyboard)
  }
  await page.route('**/src/agents/agents-page.ts', (route) => route.fulfill({ contentType: 'text/javascript', body: 'export {}' }))
  await page.goto('/agents.html')
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark')
    document.body.className = 'page-scan'
    document.body.replaceChildren()
  })
}

async function openSheet(page: Page, { full = false, lines = 2 } = {}): Promise<Locator> {
  await page.evaluate(async ({ full, lines }) => {
    const source = '/src/ui/fp/index.ts'
    const { openSheet } = await import(/* @vite-ignore */ source) as typeof import('../src/ui/fp/index')
    const words = Array.from({ length: lines }, () => Object.assign(document.createElement('p'), { textContent: 'Walk along each wall, then look at the floor and the ceiling.' }))
    openSheet(document, { title: 'Before you start', body: words, full })
  }, { full, lines })
  const sheet = page.locator('.fp-sheet')
  await expect(sheet).toBeVisible()
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((each) => each.finished)))
  return sheet
}

async function expectCard(card: Locator, screen: { width: number, height: number }): Promise<void> {
  const box = (await card.boundingBox())!
  expect(box.width).toBeLessThanOrEqual(WIDEST)
  expect(Math.abs(box.x + box.width / 2 - screen.width / 2), 'in the middle across').toBeLessThanOrEqual(1)
  expect(Math.abs(box.y + box.height / 2 - screen.height / 2), 'in the middle down').toBeLessThanOrEqual(1)
  expect(box.y).toBeGreaterThanOrEqual(16)
  expect(box.y + box.height).toBeLessThanOrEqual(screen.height - 16)
}

for (const [name, size] of Object.entries(TABLETS)) {
  test.describe(name, () => {
    test.use({ viewport: size })

    test('a pop-up is a card in the middle, a long one too, and a tap beside it closes it', async ({ page }) => {
      await blankScanPage(page)
      let sheet = await openSheet(page)
      await expectCard(sheet, size)
      await page.touchscreen.tap(20, size.height / 2)
      await expect(sheet).toHaveCount(0)
      sheet = await openSheet(page, { lines: 60 })
      await expectCard(sheet, size)
      await expect(sheet.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 })
      expect(await sheet.locator('.fp-sheet-body').evaluate((body) => body.scrollHeight > body.clientHeight), 'its words scroll').toBe(true)
      await sheet.getByRole('button', { name: 'Close' }).tap()
      await expect(sheet).toHaveCount(0)
      sheet = await openSheet(page, { full: true })
      await expectCard(sheet, size)
    })

    test('with the keyboard up it is in the middle of what is left', async ({ page }) => {
      await blankScanPage(page, 420)
      await expectCard(await openSheet(page), { width: size.width, height: size.height - 420 })
    })

    test('a page keeps its words and its buttons to one column in the middle', async ({ page }) => {
      await blankScanPage(page)
      await page.evaluate(async () => {
        const source = '/src/ui/fp/page.ts'
        const { openPage } = await import(/* @vite-ignore */ source) as typeof import('../src/ui/fp/page')
        const block = (id: string): HTMLElement => Object.assign(document.createElement('p'), { id, textContent: 'Kitchen' })
        openPage(document, { heading: Object.assign(document.createElement('h1'), { textContent: 'Kitchen' }), body: [block('words')], pinned: [block('pinned')], back: { label: 'Home' } })
      })
      for (const id of ['words', 'pinned']) {
        const box = (await page.locator(`#${id}`).boundingBox())!
        expect(box.width).toBeLessThanOrEqual(680)
        expect(Math.abs(box.x + box.width / 2 - size.width / 2), id).toBeLessThanOrEqual(1)
      }
    })

    test('the shell dialog and its question are cards in the middle', async ({ page }) => {
      await blankScanPage(page)
      for (const question of [false, true]) {
        await page.evaluate(async (question) => {
          const source = '/src/ui/shell-dialog.ts'
          const { openShellDialog } = await import(/* @vite-ignore */ source) as typeof import('../src/ui/shell-dialog')
          const dialog = openShellDialog('Scan server', [Object.assign(document.createElement('p'), { textContent: 'Where your scans are kept.' })])
          if (question) dialog.classList.add('cs-sheet')
        }, question)
        const dialog = page.getByRole('dialog', { name: 'Scan server' })
        await expectCard(dialog, size)
        await dialog.getByRole('button', { name: 'Close' }).tap()
        await expect(dialog).toHaveCount(0)
      }
    })
  })
}

for (const [name, size] of Object.entries({ 'a phone upright': { width: 393, height: 852 }, 'a phone on its side': { width: 852, height: 393 } })) {
  test.describe(name, () => {
    test.use({ viewport: size })
    test('keeps its sheet at the foot of the screen', async ({ page }) => {
      await blankScanPage(page)
      const box = (await (await openSheet(page)).boundingBox())!
      expect(box.y + box.height).toBeCloseTo(size.height, 0)
      expect(box.width).toBe(Math.min(size.width, 640))
    })
  })
}
