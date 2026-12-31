import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { importRoom } from '../src/viewer/guide/reconstruction-import.ts'
import { roomFile } from './support/guide-room.ts'
import { memoryFixture } from './support/guide-design.ts'

test.use({ serviceWorkers: 'block', permissions: [], timezoneId: 'UTC', locale: 'en-US' })

async function open(memory: Page, base: string, consent = false) {
  const origin = new URL(base).origin
  await memory.context().route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin || url.origin === 'http://127.0.0.1:52681') return route.continue()
    return route.abort()
  })
  await memoryFixture(memory, origin, true)
  const popup = memory.waitForEvent('popup')
  await memory.getByRole('button', { name: 'Open kitchen' }).click()
  const editor = await popup
  const accept = editor.getByRole('button', { name: 'Open in Scan' })
  await expect(accept).toBeVisible()
  if (consent) await capture(editor, 'consent')
  await accept.click()
  await editor.getByRole('button', { name: 'What if', exact: true }).click()
  await expect(editor.locator('.sg-design')).toContainText('Saved in Memory · v1')
  await expect(editor.locator('.sg-design-compare')).toContainText('6 items')
  await editor.evaluate(() => document.fonts.ready)
  return editor
}

async function capture(page: Page, name: string) {
  const dir = process.env.SCAN_EDITOR_SCREENS
  if (dir) {
    await page.waitForTimeout(700)
    await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
  }
}

test('a private room label disappears on revocation', async ({ page, baseURL }) => {
  const editor = await open(page, baseURL!)
  await expect(editor.locator('#top-toolbar')).toContainText('Kitchen')
  await page.evaluate(() => window.anchorReview.revoke())
  await expect(editor.getByText('This review has ended.')).toBeVisible()
  await expect(editor.locator('body')).not.toContainText('Kitchen')
})

test('the room, all views and the guide stay reachable across screen sizes', async ({ page, baseURL }) => {
  test.setTimeout(90000)
  const editor = await open(page, baseURL!)
  for (const [name, width, height] of [
    ['desktop', 1440, 900],
    ['tablet', 768, 1024],
    ['landscape', 844, 390],
    ['phone', 390, 844],
    ['compact', 320, 568],
    ['small-landscape', 568, 320],
  ] as const) {
    await editor.setViewportSize({ width, height })
    await expect(editor.getByRole('group', { name: 'Visit' })).toBeVisible()
    await expect(editor.getByRole('group', { name: 'Room view' })).toBeVisible()
    await expect(editor.getByText(/^Captured /).filter({ visible: true })).toHaveCount(1)
    await expect(editor.getByRole('button', { name: 'Move guide', exact: true })).toHaveCount(0)
    for (const label of ['Reviewed points', 'Fit room', 'Top view', 'Face guide']) {
      await expect
        .soft(editor.getByRole('button', { name: label, exact: true }), name + ' ' + label)
        .toBeInViewport({ ratio: 0.99 })
    }
    await expect(editor.locator('#viewer-canvas')).toBeInViewport({ ratio: 0.99 })
    expect(
      await editor.evaluate(() => {
        const bottom = document.getElementById('viewer-canvas')!.getBoundingClientRect().bottom
        return ['.sg-help', '.sg-controls'].every(
          (sel) => document.querySelector(sel)!.getBoundingClientRect().top >= bottom - 1,
        )
      }),
      name + ' clear plan',
    ).toBe(true)
    await capture(editor, name)
    const spill = await editor.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '.sg-toolbar, .sg-toolbar > div, .sg-controls, .sg-panel, .sg-work, #app',
        ),
      )
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
    )
    expect.soft(spill, name + ' controls').toEqual([])
  }
})

test('switch views and ask each guide about a layout without saving it or the question', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(90000)
  const editor = await open(page, baseURL!, true)
  const btn = (name: string) => editor.getByRole('button', { name, exact: true })
  const input = editor.getByRole('textbox', { name: 'Message your guide' })
  await editor.setViewportSize({ width: 1280, height: 800 })
  await btn('Scan plan').click()
  await expect(btn('Top view')).toHaveCount(0)
  await expect(btn('Ask guide')).toHaveCount(0)
  await expect(btn('Move guide')).toBeVisible()
  await capture(editor, 'plan')
  await btn('Reviewed points').click()
  await expect(btn('Reviewed points')).toHaveAttribute('aria-pressed', 'true')
  await capture(editor, 'points')
  await btn('What if').click()
  await expect(editor.locator('.sg-design-compare')).toContainText('6 items')
  await btn('Top view').click()
  await capture(editor, 'top')
  await btn('Fit room').click()
  for (const [name, width, height] of [
    ['Oscar', 1280, 800],
    ['June', 390, 844],
    ['Iris', 768, 1024],
  ] as const) {
    await editor.setViewportSize({ width, height })
    await btn(name).click()
    await btn('Face guide').click()
    await capture(editor, 'meet-' + name.toLowerCase())
    await btn('Ask guide').press('Enter')
    await expect(input).toBeFocused()
    await expect(input).toBeInViewport()
    await input.fill('What is the gap with the dishwasher open?')
    await input.press('Enter')
    const reply = editor.locator('.sg-design-reply')
    await expect(reply).toContainText(name + ' · What if')
    await expect(reply).toContainText('50 cm')
    await expect(reply).toBeInViewport()
    await capture(editor, 'answer-' + name.toLowerCase())
    await btn('Back to design').press('Enter')
    await expect(btn('Ask guide')).toBeFocused()
    await expect(btn('Ask guide')).toBeInViewport()
    await expect(btn(name)).toHaveAttribute('aria-pressed', 'true')
    await expect(editor.locator('.sg-design-compare')).toContainText('6 items')
  }
  await btn('Ask guide').click()
  await btn('Voice chat').click()
  await expect(editor.locator('.sg-setup')).toContainText('Keep design questions and replies in this tab')
  await capture(editor, 'voice')
  const calls = await page.evaluate(() => window.anchorReview.calls)
  expect(calls).not.toContain('design-save')
  expect(calls).not.toContain('append')
})

test('an imported room keeps all four views reachable on a small phone', async ({ page, baseURL }) => {
  const editor = await open(page, baseURL!)
  const btn = (name: string) => editor.getByRole('button', { name, exact: true })
  await btn('Scan plan').click()
  await editor.locator('input[type=file]').setInputFiles({
    name: 'kitchen.glb',
    mimeType: 'model/gltf-binary',
    buffer: Buffer.from(await roomFile()),
  })
  await expect(btn('3D room')).toHaveAttribute('aria-pressed', 'true')
  for (const [width, height] of [
    [1280, 800],
    [320, 568],
    [568, 320],
    [667, 375],
  ] as const) {
    await editor.setViewportSize({ width, height })
    for (const name of ['What if', '3D room', 'Reviewed points', 'Scan plan']) {
      await expect(btn(name)).toBeInViewport({ ratio: 1 })
    }
    await expect(editor.locator('#viewer-canvas')).toBeInViewport({ ratio: 0.95 })
    if (width === 1280) await capture(editor, 'import')
  }
  expect(await page.evaluate(() => window.anchorReview.calls)).not.toContain('room-save')
})

test('furnished proposals stay local and export only relative, editable furniture', async ({
  page,
  baseURL,
}) => {
  const editor = await open(page, baseURL!)
  const btn = (name: string) => editor.getByRole('button', { name, exact: true })
  const view = btn('Furnished view')
  await expect(view).toHaveAttribute('aria-pressed', 'false')
  await view.click()
  await expect(view).toHaveAttribute('aria-pressed', 'true')
  await expect(editor.locator('.sg-help')).toContainText('Illustrative finishes')
  await btn('Fit room').click()
  await capture(editor, 'furnished')
  const exportButton = btn('Export furniture')
  let count = 0
  editor.on('download', () => count++)
  editor.once('dialog', (dialog) => dialog.dismiss())
  await exportButton.click()
  await expect(exportButton).toBeEnabled()
  expect(count).toBe(0)
  editor.once('dialog', (dialog) => dialog.accept())
  const ready = editor.waitForEvent('download')
  await exportButton.click()
  const file = await ready
  expect(file.suggestedFilename()).toBe('proposed-furniture.glb')
  const data = await readFile(await file.path())
  expect(data.subarray(0, 4).toString()).toBe('glTF')
  expect(() => importRoom(new Uint8Array(data).buffer)).toThrow()
  const json = data.subarray(20, 20 + data.readUInt32LE(12)).toString()
  const model = JSON.parse(json)
  const scene = model.scenes[model.scene]
  expect(scene.extras).toMatchObject({ measured: false, units: 'metres' })
  expect(scene.nodes).toHaveLength(6)
  const pieces = scene.nodes.map((n: number) => model.nodes[n])
  expect(pieces[0].matrix?.slice(12, 15) ?? [0, 0, 0]).toEqual([0, 0, 0])
  expect(pieces[1].matrix[12]).toBeCloseTo(1)
  for (const piece of pieces) {
    expect(piece.extras.proposed).toBe(true)
    expect(piece.children.length).toBeGreaterThan(1)
  }
  expect(json).not.toMatch(
    /Island layout|registration|kitchen|marks|notes|scope|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i,
  )
  for (const key of ['textures', 'images', 'cameras']) expect(model[key]).toBeUndefined()
  expect(model.buffers[0].uri).toBeUndefined()
  await view.click()
  await expect(view).toHaveAttribute('aria-pressed', 'false')
  expect(await page.evaluate(() => window.anchorReview.calls)).not.toContain('design-save')
})

test('revocation cancels a pending editable export', async ({ page, baseURL }) => {
  const editor = await open(page, baseURL!)
  // Hold the binary writer, independent of Vite or release chunk names.
  await editor.evaluate(() => {
    FileReader.prototype.readAsArrayBuffer = function (blob: Blob) {
      document.body.dataset.writing = 'true'
      document.addEventListener(
        'finish-export',
        async () => {
          Object.defineProperty(this, 'result', { value: await blob.arrayBuffer() })
          this.dispatchEvent(new ProgressEvent('loadend'))
        },
        { once: true },
      )
    }
    URL.createObjectURL = () => {
      document.body.dataset.downloaded = 'true'
      return 'blob:disabled'
    }
  })
  editor.once('dialog', (dialog) => dialog.accept())
  await editor.getByRole('button', { name: 'Export furniture' }).click()
  await expect(editor.locator('body')).toHaveAttribute('data-writing', 'true')
  await page.evaluate(() => window.anchorReview.revoke())
  await expect(editor.getByText('This review has ended.')).toBeVisible()
  await editor.evaluate(() => document.dispatchEvent(new Event('finish-export')))
  await editor.waitForTimeout(250)
  expect(await editor.locator('body').getAttribute('data-downloaded')).toBeNull()
})
