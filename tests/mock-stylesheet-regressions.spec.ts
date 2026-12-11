/**
 * What the one stylesheet (public/styles/app.css) has to keep doing now that it stands in for each page's <style> blocks, inline
 * style attributes and style writes (#371). Each test is a rule that went missing, or lost the cascade, in that move, and measures
 * the rendered result in the browser, because the cascade is what decided it:
 *
 *   - the scanner and the editor have no body margin, so the page is the size of the screen and nothing sits 8px off it;
 *   - a dialog's buttons keep the weight and size their own classes give them, over the pages' `font: inherit` default;
 *   - the Navigate menu's button entries read like the link entries beside them;
 *   - a job row's long outcome is cut off in its own column, and does not push the time off the screen.
 *
 * The same rules, read as text, are in tests/unit/node/wp-stylesheet-cascade.test.ts. The native camera canvas is held by
 * mock-native-ar.spec.ts, and the Mac splat panel's Cancel by mock-mac-splat.spec.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-stylesheet-regressions
 */
import { test, expect, type Page } from '@playwright/test'

// An iPhone Pro's layout viewport (402x874), where 8px of margin push the editor's edges off the screen and stretch the page.
test.use({ viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })

/** A phone app's shell, as Capacitor injects it before any page script runs. */
async function installShell(page: Page): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as Record<string, unknown>)['Capacitor'] = { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: {} }
  })
}

for (const [name, path] of [['scanner', '/'], ['editor', '/viewer.html']] as const) {
  test(`${name}: the body has no margin, so the page is the size of the screen and starts at its corner`, async ({ page }) => {
    const screen = page.viewportSize()!
    await page.goto(path)
    const body = await page.evaluate(() => {
      const style = getComputedStyle(document.body)
      const box = document.body.getBoundingClientRect()
      const root = document.documentElement
      return {
        margin: style.margin, boxSizing: style.boxSizing, left: box.left, top: box.top,
        innerWidth, innerHeight, scrollWidth: root.scrollWidth, scrollHeight: root.scrollHeight,
      }
    })
    expect(body.margin).toBe('0px')
    expect(body.boxSizing).toBe('border-box')
    expect([body.left, body.top]).toEqual([0, 0])
    // Nothing in the document is wider or taller than the phone, so a phone's browser has no reason to stretch its layout viewport
    // or to let the page be dragged: with the browser's 8px margin the document is 16px more than the screen both ways.
    expect([body.innerWidth, body.innerHeight]).toEqual([screen.width, screen.height])
    expect(body.scrollWidth).toBeLessThanOrEqual(screen.width)
    expect(body.scrollHeight).toBeLessThanOrEqual(screen.height)
  })
}

test('editor: the toolbar starts at the screen\'s corner and the app does not run off its right and bottom edges', async ({ page }) => {
  const screen = page.viewportSize()!
  await page.goto('/viewer.html')
  const edges = await page.evaluate(() => {
    const rect = (selector: string) => {
      const box = document.querySelector(selector)!.getBoundingClientRect()
      return { left: box.left, top: box.top, right: box.right, bottom: box.bottom }
    }
    return { toolbar: rect('#top-toolbar'), app: rect('#app') }
  })
  expect([edges.toolbar.left, edges.toolbar.top]).toEqual([0, 0])
  expect([edges.app.left, edges.app.top]).toEqual([0, 0])
  expect(edges.app.right).toBeLessThanOrEqual(screen.width)
  expect(edges.app.bottom).toBeLessThanOrEqual(screen.height)
})

for (const [name, path] of [['scanner', '/'], ['editor', '/viewer.html']] as const) {
  test(`${name}: a dialog's buttons keep the weight and size of their own classes over the page's font default`, async ({ page }) => {
    await page.goto(path)
    const fonts = await page.evaluate(async () => {
      // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
      const { openServerDialog } = await import('/src/ui/server-setting.ts') as typeof import('../src/ui/server-setting')
      const dialog = openServerDialog()
      const read = (selector: string) => {
        const style = getComputedStyle(dialog.querySelector(selector)!)
        return { weight: style.fontWeight, size: style.fontSize }
      }
      return { save: read('.cs-btn-primary'), test: read('.cs-btn-quiet'), close: read('.cs-icon-btn') }
    })
    // .cs-btn is bold and .cs-icon-btn is 18px (the shell dialog's rules); `font: inherit` on the page's buttons is only a default.
    expect(fonts.save.weight).toBe('700')
    expect(fonts.test.weight).toBe('700')
    expect(fonts.close.size).toBe('18px')
  })
}

test('editor: the Navigate menu draws its button entries, Scan server and Legal notices, as it does the links beside them', async ({ page }) => {
  await installShell(page)
  await page.goto('/viewer.html')
  await page.locator('#shell-legal-link').waitFor({ state: 'attached' })
  const entries = await page.evaluate(() => {
    ;(document.getElementById('workspace-menu') as HTMLDetailsElement).open = true
    const textLeft = (node: Element) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return Math.round(range.getBoundingClientRect().left * 10) / 10
    }
    const measure = (id: string) => {
      const entry = document.getElementById(id)!
      return { title: textLeft(entry.querySelector('span')!), detail: textLeft(entry.querySelector('small')!), cursor: getComputedStyle(entry).cursor }
    }
    return { link: measure('shell-privacy-link'), server: measure('shell-server-link'), legal: measure('shell-legal-link') }
  })
  for (const button of [entries.server, entries.legal]) {
    expect(button.title, 'the title starts where a link entry\'s does, not centred').toBe(entries.link.title)
    expect(button.detail, 'and so does the line under it').toBe(entries.link.detail)
    expect(button.cursor).toBe('pointer')
  }
})

test('editor: a job whose outcome is a long unbroken run is cut off in its row, and its time stays on screen', async ({ page }) => {
  await page.goto('/viewer.html')
  const row = await page.evaluate(async () => {
    // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
    const { jobRowMarkup } = await import('/src/viewer/job-row.ts') as typeof import('../src/viewer/job-row')
    const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // The job list's own markup, in a column as wide as the editor's sheet on this phone.
    const column = document.createElement('div')
    column.style.width = '360px'
    const job = document.createElement('div')
    job.className = 'job-row'
    job.innerHTML = jobRowMarkup({ type: 'optimize-scan', status: 'failed', error: `${'/unbroken/path/segment'.repeat(12)}.glb` }, 'Kitchen', '2m ago', escape)
    column.append(job)
    document.body.append(column)
    const time = job.lastElementChild!.getBoundingClientRect()
    return { rowWidth: job.getBoundingClientRect().width, scrollWidth: job.scrollWidth, timeRight: time.right, columnRight: column.getBoundingClientRect().right }
  })
  expect(row.scrollWidth).toBeLessThanOrEqual(Math.ceil(row.rowWidth))
  expect(row.timeRight).toBeLessThanOrEqual(row.columnRight)
})
