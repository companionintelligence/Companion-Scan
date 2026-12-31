/**
 * The redesign's components (wave 29, docs/factory/29-footprint-redesign/0002), src/ui/fp/, drawn in Chromium at the
 * Fold7's width in the dark and light themes: the sizes the design sets, the theme's colours, Manrope, and a
 * screenshot of each for a person to look at (in the test's output folder). Then Back: the browser's Back closes the
 * top sheet and leaves the scan page where it was. What each builder puts on the page, and the back stack's rules,
 * are unit-tested in tests/unit/node/footprint_components.test.ts.
 *
 * The components are drawn on the agents page with its own script turned away and its body given the scan page's
 * class, so nothing else draws over them; the Back test runs on the scan page itself.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-components
 */
import { test, expect, type Page } from '@playwright/test'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

type Theme = 'dark' | 'light'

const BACKGROUND: Record<Theme, string> = { dark: 'rgb(4, 22, 32)', light: 'rgb(243, 250, 247)' }
const PRIMARY: Record<Theme, string> = { dark: 'rgb(197, 232, 220)', light: 'rgb(10, 99, 88)' }

/** A blank scan-page body, in `theme`, with the components' module loaded as `window.fp`. */
async function blankScanPage(page: Page, theme: Theme): Promise<void> {
  await page.route('**/src/agents/agents-page.ts', (route) => route.fulfill({ contentType: 'text/javascript', body: 'export {}' }))
  await page.goto('/agents.html')
  await page.evaluate(async (chosen) => {
    document.documentElement.setAttribute('data-theme', chosen)
    document.body.className = 'page-scan'
    document.body.replaceChildren()
    // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
    const fp = await import('/src/ui/fp/index.ts') as typeof import('../src/ui/fp/index')
    ;(window as unknown as { fp: typeof fp }).fp = fp
  }, theme)
}

/** Every component on one page, in each of its states that shows. */
async function drawGallery(page: Page): Promise<void> {
  await page.evaluate(() => {
    const fp = (window as unknown as { fp: typeof import('../src/ui/fp/index') }).fp
    const d = document
    const main = d.createElement('main')
    main.className = 'fp-page'
    main.id = 'gallery'
    d.body.append(main)
    const section = (name: string, ...children: HTMLElement[]) => {
      const box = d.createElement('section')
      box.dataset['part'] = name
      // A page's 16 px gutter; the page shell that sets it comes with the first screens.
      box.style.padding = '8px 16px'
      box.append(...children)
      main.append(box)
    }
    const noop = () => {}
    main.append(fp.fpTopBar(d, { kind: 'home', actions: [{ icon: 'settings', label: 'Settings', onClick: noop }] }))
    const roomBar = fp.fpTopBar(d, {
      kind: 'page',
      back: { label: 'Home', onBack: noop },
      actions: [{ icon: 'share-2', label: 'Share', onClick: noop }, { icon: 'ellipsis', label: 'More', onClick: noop, menu: true }],
    })
    fp.setTopBarScrolled(roomBar, true)
    fp.setTopBarOffline(d, roomBar, true)
    main.append(roomBar)

    const busy = fp.fpButton(d, { label: 'Send', kind: 'primary', block: true })
    fp.setButtonBusy(d, busy, 'Sending')
    const unavailable = fp.fpButton(d, { label: 'Send to Hub', kind: 'secondary', block: true })
    const reason = fp.setButtonUnavailable(d, unavailable, 'No Hub picked')!
    section('buttons',
      fp.fpButton(d, { label: 'Start a scan', kind: 'primary', icon: 'camera', block: true }),
      fp.fpButton(d, { label: 'Finish', kind: 'primary', camera: true }),
      fp.fpButton(d, { label: 'Keep it', kind: 'secondary', block: true }),
      fp.fpButton(d, { label: 'Not now', kind: 'text' }),
      fp.fpButton(d, { label: 'Delete', kind: 'danger-text' }),
      busy, unavailable, reason)

    const wifi = fp.fpSwitch(d, { label: 'Wi-Fi only', on: true })
    const upload = fp.fpSwitch(d, { label: 'Send by itself' })
    const thumb = d.createElement('div')
    section('rows', fp.fpList(d, [
      fp.fpRow(d, { title: 'Kitchen', secondary: 'Today, 12 photos', icon: 'house', pills: [fp.fpPill(d, { label: 'Sent', kind: 'success' })], trailing: { kind: 'chevron' }, onClick: noop }),
      fp.fpRow(d, { title: 'Living room', secondary: '2 scans', thumb, trailing: { kind: 'chevron' }, onClick: noop }),
      fp.fpRow(d, { title: 'Theme', trailing: { kind: 'value', text: 'Match phone' }, onClick: noop }),
      fp.fpRow(d, { title: 'Dark', trailing: { kind: 'check', text: 'Selected' }, onClick: noop }),
      fp.fpRow(d, { title: 'Wi-Fi only', secondary: 'Send scans only on Wi-Fi', trailing: { kind: 'control', element: wifi } }),
      fp.fpRow(d, { title: 'Send by itself', trailing: { kind: 'control', element: upload } }),
      fp.fpRow(d, { title: 'Send to Hub', icon: 'cloud-upload', unavailable: 'No Hub picked' }),
    ], 'Examples'))

    section('chips', fp.fpChips(d, [
      fp.fpChip(d, { label: 'Kitchen', selected: true }),
      fp.fpChip(d, { label: 'Hall' }),
      fp.fpChip(d, { label: 'Garage', unavailable: true }),
    ], 'Room'))
    const pills = d.createElement('div')
    pills.className = 'fp-row-pills'
    pills.append(
      fp.fpPill(d, { label: 'Sent', kind: 'success' }),
      fp.fpPill(d, { label: 'Waiting', kind: 'warning' }),
      fp.fpPill(d, { label: 'Sending', kind: 'info' }),
      fp.fpPill(d, { label: 'Not sent', kind: 'danger' }),
      fp.fpPill(d, { label: 'Offline', kind: 'neutral', icon: 'cloud-off' }),
    )
    section('pills', pills)

    const name = fp.fpField(d, { label: 'Name', value: 'Kitchen', help: 'Shown on beta-red' })
    const server = fp.fpField(d, { label: 'Server', value: 'beta-red', prefix: 'https://' })
    fp.setFieldError(d, server, 'That address didn\'t answer.')
    section('fields', name.element, server.element)
    section('segmented', fp.fpSegmented(d, { label: 'Show', options: [{ label: 'Rooms' }, { label: 'Things' }], selected: 0 }))
    section('notices',
      fp.fpPrimer(d, { text: 'Your phone asks to use the camera next.' }),
      fp.fpEmpty(d, { icon: 'footprints', what: 'No notes yet.', nudge: 'Notes are for you and the people you share Home with.', action: fp.fpButton(d, { label: 'Add a note' }) }),
      fp.fpErrorCard(d, { message: 'beta-red didn\'t take the scan.', note: 'Photos and things stay on this phone.', actions: [fp.fpButton(d, { label: 'Try again' })] }),
      fp.fpErrorCard(d, { message: 'You\'re offline. Scans wait on this phone.', banner: true, tone: 'neutral', icon: 'cloud-off' }))
  })
  await page.evaluate(() => document.fonts.ready)
}

/** One computed style of the first element `selector` finds. */
function style(page: Page, selector: string, property: string): Promise<string> {
  return page.locator(selector).first().evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property)
}

function box(page: Page, selector: string) {
  return page.locator(selector).first().boundingBox()
}

for (const theme of ['dark', 'light'] as const) {
  test(`every component, ${theme}, at the Fold7's width`, async ({ page }) => {
    await blankScanPage(page, theme)
    await drawGallery(page)

    expect(await style(page, '#gallery', 'background-color')).toBe(BACKGROUND[theme])
    expect(await page.evaluate(() => document.fonts.check('500 17px Manrope'))).toBe(true)
    expect(await style(page, '#gallery', 'font-family')).toMatch(/^Manrope/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(411)

    // Buttons: 52 px on pages, 56 on the camera, the primary filled; unavailable is dashed, never faded.
    expect((await box(page, '[data-part="buttons"] .fp-btn.is-primary'))?.height).toBe(52)
    expect((await box(page, '.fp-btn.is-camera'))?.height).toBe(56)
    expect(await style(page, '[data-part="buttons"] .fp-btn.is-primary', 'background-color')).toBe(PRIMARY[theme])
    expect(await style(page, '.fp-btn.is-unavailable', 'border-top-style')).toBe('dashed')
    expect(await style(page, '.fp-btn.is-unavailable', 'opacity')).toBe('1')
    expect((await box(page, '.fp-btn.is-text'))?.height).toBeGreaterThanOrEqual(48)

    // Rows: 56 px, 72 with a thumbnail; the switch is a 48 px target round a 52 x 32 track.
    expect((await box(page, '.fp-row.no-lead'))?.height).toBeGreaterThanOrEqual(56)
    expect((await box(page, '.fp-row.has-thumb'))?.height).toBeGreaterThanOrEqual(72)
    const toggle = await box(page, '.fp-switch')
    expect([toggle?.width, toggle?.height]).toEqual([52, 48])
    expect(await page.locator('.fp-switch.is-on').first().evaluate((element) => getComputedStyle(element, '::before').height)).toBe('32px')

    // Chips are 40 px pills; each part of the segmented control is 44 px in a 50 px frame; the text field's words are 17 px,
    // so iOS never zooms.
    expect((await box(page, '.fp-chip'))?.height).toBe(40)
    expect((await box(page, '.fp-seg'))?.height).toBe(50)
    expect((await box(page, '.fp-seg-item'))?.height).toBe(44)
    expect(await style(page, '.fp-input-el', 'font-size')).toBe('17px')
    expect(await style(page, '.fp-input.is-error', 'border-top-width')).toBe('2px')

    // The top bar is the one translucent layer on a page.
    expect(await style(page, '.fp-topbar', 'backdrop-filter')).toContain('blur(16px)')
    expect(await style(page, '.fp-topbar', 'position')).toBe('sticky')

    // The scan page's body doesn't scroll, so the window grows to the gallery for the picture.
    const height = await page.locator('#gallery').evaluate((element) => Math.ceil(element.scrollHeight))
    await page.setViewportSize({ width: 411, height })
    await page.screenshot({ path: test.info().outputPath(`fp-components-${theme}.png`) })
  })

  test(`a sheet with pinned actions and a toast above them, then the confirm sheet, ${theme}`, async ({ page }) => {
    await blankScanPage(page, theme)
    await drawGallery(page)
    await page.evaluate(() => {
      const fp = (window as unknown as { fp: typeof import('../src/ui/fp/index') }).fp
      fp.openSheet(document, {
        title: 'Send scan',
        body: [fp.fpSheetNote(document, 'The scan goes to beta-red.')],
        actions: [fp.fpButton(document, { label: 'Send', kind: 'primary', block: true })],
      })
      fp.toast({ message: 'Link copied', kind: 'ok' })
    })
    const sheet = page.locator('dialog.fp-sheet')
    await expect(sheet).toBeVisible()
    await expect(page.locator('.fp-sheet-title')).toBeFocused()
    expect(await style(page, 'dialog.fp-sheet', 'border-top-left-radius')).toBe('20px')
    const toast = page.locator('.fp-toast')
    await expect(toast).toBeVisible()
    expect(await toast.evaluate((element) => element.matches(':popover-open'))).toBe(true)
    expect(await style(page, '.fp-toast', 'border-top-left-radius')).toBe('10px')
    await page.waitForTimeout(400)
    const actions = await box(page, '.fp-sheet-actions')
    const toastBox = await toast.boundingBox()
    expect(Math.round(actions!.y - (toastBox!.y + toastBox!.height))).toBe(12)
    await page.screenshot({ path: test.info().outputPath(`fp-sheet-toast-${theme}.png`) })

    // Back closes it, and the confirm sheet opens with focus on Keep it.
    await page.goBack()
    await expect(sheet).toHaveCount(0)
    const answer = page.evaluate(() => {
      const fp = (window as unknown as { fp: typeof import('../src/ui/fp/index') }).fp
      return fp.confirm({ title: 'Delete Living room?', body: 'Its 2 scans with their photos and its 18 things are deleted from beta-red. This can\'t be undone.', action: 'Delete room' })
    })
    const confirm = page.locator('dialog.fp-confirm')
    await expect(confirm).toBeVisible()
    await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused()
    await page.waitForTimeout(400)
    await page.screenshot({ path: test.info().outputPath(`fp-confirm-${theme}.png`) })
    await confirm.getByRole('button', { name: 'Delete room' }).click()
    expect(await answer).toBe(true)
    await expect(confirm).toHaveCount(0)
  })
}

test('the browser\'s Back closes the top sheet and leaves the scan page where it was', async ({ page }) => {
  await page.goto('/?mock=xr8')
  await page.evaluate(async () => {
    // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
    const fp = await import('/src/ui/fp/index.ts') as typeof import('../src/ui/fp/index')
    ;(window as unknown as { stayed: boolean }).stayed = true
    fp.openSheet(document, { title: 'Lower', body: ['Under.'] })
    fp.openSheet(document, { title: 'Upper', body: ['On top.'] })
  })
  const url = page.url()
  await expect(page.locator('dialog.fp-sheet[open]')).toHaveCount(2)

  await page.goBack()
  await expect(page.locator('dialog.fp-sheet')).toHaveCount(1)
  await expect(page.locator('.fp-sheet-title')).toHaveText('Lower')

  await page.keyboard.press('Escape')
  await expect(page.locator('dialog.fp-sheet')).toHaveCount(0)
  expect(page.url()).toBe(url)
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
  expect(await page.evaluate(() => (history.state as { fpDepth?: number } | null)?.fpDepth ?? 0)).toBe(0)
})
