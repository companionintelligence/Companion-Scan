import { writeFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type { FieldObservation } from '../src/shared/field-observation.ts'
import { WALK_PERMISSIONS } from './support/walk-permissions.ts'

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
/** Quick capture is under More ways to scan. */
async function openQuick(page: Page) {
  await page.locator('#home-ways-more').click()
  await page.locator('#home-quick-capture').click()
}

test('Quick capture keeps an offline mark and review private until a matching owner sends', async ({ page, context }, info) => {
  test.setTimeout(95_000)
  let owner = 'observer-a'
  const uploads: FieldObservation[] = []
  let granted = false
  let deleted = false
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/projects', route => route.fulfill({ json: [] }))
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
  await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => route.fulfill({ json: { sub: owner, name: 'Observer' } }))
  await page.route('**/api/scan/observations**', route => {
    const req = route.request()
    expect(req.headers()['x-scan-owner']).toBe(owner)
    const suffix = new URL(req.url()).pathname.split('observations')[1]
    const latest = uploads.at(-1)
    if (suffix === '' && req.method() === 'POST') {
      const item: FieldObservation = req.postDataJSON()
      uploads.push(item)
      return route.fulfill({ json: { id: item.id, updatedAt: item.updatedAt, receivedAt: Date.now() } })
    }
    if (latest && suffix === '/' + latest.id + '/preview') return route.fulfill({
      json: { updatedAt: latest.updatedAt, evidence: { title: latest.title, photo: latest.media } },
    })
    if (latest && suffix === '/' + latest.id + '/share') {
      granted = req.method() === 'POST'
      return route.fulfill({ json: granted ? { path: '/api/scan/observation-view#' + 's'.repeat(43) } : { revoked: true } })
    }
    if (latest && suffix === '/' + latest.id && req.method() === 'DELETE') {
      expect(new URL(req.url()).searchParams.get('updatedAt')).toBe(String(latest.updatedAt))
      deleted = true
      return route.fulfill({ json: { deleted } })
    }
    if (latest && suffix === '/brief') {
      return route.fulfill({ json: {
        draft: 'Visit brief\n\n[A] Supply line\nVerify the supply line against photo A.',
        sources: [{ ...latest, reference: 'A', media: 'photo', counts: { open: 0, documented: 0, approved: 1 } }],
      } })
    }
    return route.fulfill({ json: { observations: [] } })
  })
  async function home() {
    await page.goto('/?mock=xr8')
    await expect(page.locator('#home-ways-more')).toBeVisible({ timeout: 30_000 })
    await openQuick(page)
    await expect(button(page, 'Inbox')).toBeVisible({ timeout: 15_000 })
  }
  await home()
  await page.screenshot({ path: info.outputPath('quick.png') })
  await context.setOffline(true)
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#23768a'
    ctx.fillRect(30, 30, 60, 60)
    return canvas.toDataURL('image/jpeg').split(',')[1]
  })
  await page.locator('[data-obs="photo"]').setInputFiles({ name: 'tap.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(photo, 'base64') })
  const image = page.locator('.obs-photo')
  await expect(image).toHaveJSProperty('width', 300)
  await button(page, 'Arrow').click()
  const box = (await image.boundingBox())!
  await page.mouse.move(box.x + 160, box.y + 90)
  await page.mouse.down()
  await page.mouse.move(box.x + 66, box.y + 66)
  await page.mouse.up()
  await expect(button(page, 'Undo mark')).toBeEnabled()
  await page.getByLabel('Title', { exact: true }).fill('Supply line')
  await page.getByLabel('Required detail').fill('Check fitting')
  await button(page, 'Add').click()
  await button(page, 'Attach').click()
  await button(page, 'Verify').click()
  await expect(page.getByText('1 of 1 verified')).toBeVisible()
  await expect(page.locator('.obs-state')).toHaveText('Saved on this device')
  expect(uploads).toHaveLength(0)
  owner = 'observer-b'
  await context.setOffline(false)
  await expect(page.locator('.fp-observation')).toHaveCount(0)
  await openQuick(page)
  await button(page, 'Inbox').click()
  await expect(page.getByText('No captures yet.')).toBeVisible()
  // The page of observer-b is gone before the answer changes, so it sends nothing more.
  await page.goto('about:blank')
  owner = 'observer-a'
  await home()
  await button(page, 'Inbox').click()
  await page.getByText('Supply line', { exact: true }).click()
  await expect(page.getByText('1 of 1 verified')).toBeVisible()
  await button(page, 'Send').click()
  await expect(page.locator('.obs-state')).toContainText('Received by server')
  expect(uploads).toHaveLength(1)
  expect(uploads[0].marks?.map(m => m.kind)).toEqual(['arrow'])
  expect(uploads[0].checklist[0].review).toBe('verified')
  await page.screenshot({ path: info.outputPath('receipt.png') })
  await button(page, 'Visit brief').click()
  await expect(page.getByText('Verify the supply line against photo A.')).toBeVisible()
  await button(page, 'Capture').click()
  await button(page, 'Preview & share').click()
  await expect(button(page, 'Create 1-hour link')).toBeVisible()
  expect(granted).toBe(false)
  await button(page, 'Create 1-hour link').click()
  await expect(button(page, 'Copy link')).toBeVisible()
  await button(page, 'Stop sharing').click()
  await expect(page.getByText(/Link turned off/)).toBeVisible()
  expect(granted).toBe(false)
  await button(page, 'Capture').click()
  await button(page, 'Delete from server and device').click()
  await button(page, 'Keep it').click()
  expect(deleted).toBe(false)
  await button(page, 'Delete from server and device').click()
  await button(page, 'Delete capture').click()
  await expect.poll(() => deleted).toBe(true)
  await expect(page.locator('.fp-observation')).toHaveCount(0)
  await page.locator('#home-quick-capture').click()
  await openQuick(page)
  await button(page, 'Inbox').click()
  await expect(page.getByText('No captures yet.')).toBeVisible()
})

test('a second device editing a saved capture keeps both sides of a receipt conflict', async ({ page }) => {
  test.setTimeout(90_000)
  const attempts: (string | null)[] = []
  let latest: FieldObservation | undefined
  let original: FieldObservation | undefined
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/projects', route => route.fulfill({ json: [] }))
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
  await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => route.fulfill({ json: { sub: 'reviewer' } }))
  await page.route('**/api/scan/observations**', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'POST') {
      const item: FieldObservation = req.postDataJSON()
      attempts.push(url.searchParams.get('baseUpdatedAt'))
      if (latest) return route.fulfill({ status: 409, json: { error: 'Changed' } })
      original = item
      latest = { ...item, title: 'Newer copy', updatedAt: item.updatedAt + 1 }
      return route.fulfill({ json: { id: item.id, updatedAt: item.updatedAt, receivedAt: 20 } })
    }
    const body = latest && url.pathname.endsWith('/' + latest.id)
      ? { observation: latest, receivedAt: 21 }
      : { observations: latest ? [{ ...latest, receivedAt: 21 }] : [] }
    return route.fulfill({ json: body })
  })
  await page.goto('/?mock=xr8')
  await openQuick(page)
  const title = page.getByLabel('Title', { exact: true })
  await title.fill('First visit')
  await button(page, 'Send').click()
  await expect(page.locator('.obs-state')).toContainText('Received by server')
  await title.fill('Local revision')
  await page.getByLabel('Note', { exact: true }).fill('Keep my note')
  await expect(page.locator('.obs-state')).toHaveText('Saved on this device')
  await button(page, 'Inbox').click()
  await page.getByText('Local revision', { exact: true }).click()
  await button(page, 'Send').click()
  await button(page, 'Keep my copy').click()
  expect(attempts).toEqual([null, String(original!.updatedAt)])
  await expect(page.getByText('Newer copy', { exact: true })).toBeVisible()
  await page.getByText('Local revision · local copy', { exact: true }).click()
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('Keep my note')
  await expect(page.locator('.obs-state')).toHaveText('Saved on this device')
})

test('Quick capture is available on a static site and the local inbox sends nothing', async ({ page }) => {
  const requests: string[] = []
  await page.routeWebSocket('**/*', () => {})
  await page.route(/\/(?:health|capabilities|api\/scan|projects|project-locations|authenticate)(?:[?\/]|$)/, r => {
    requests.push(new URL(r.request().url()).pathname)
    return r.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html><title>Not found</title>' })
  })
  await page.goto('/?ar=webxr&onboarding=0')
  await page.locator('#home-place-meta').waitFor()
  await openQuick(page)
  await page.getByLabel('Title', { exact: true }).fill('Local sink')
  await expect(page.locator('.obs-state')).toHaveText('Saved on this device')
  await expect(button(page, 'Send')).toBeHidden()
  await button(page, 'Done').click()
  await openQuick(page)
  await button(page, 'Inbox').click()
  await expect(page.getByText('Local sink', { exact: true })).toBeVisible()
  expect(requests.some(path => path.includes('/observations'))).toBe(false)
})

test.describe('Voice', () => {
  // The project does not grant the microphone. Chromium's fake microphone beeps.
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, permissions: [...WALK_PERMISSIONS, 'microphone'] })

  /** Quick capture on a server without sign-in. The answer says how often the page has asked for the microphone. */
  async function openCapture(page: Page, macApp: boolean) {
    await page.routeWebSocket('**/*', () => {})
    await page.route('**/projects', route => route.fulfill({ json: [] }))
    await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: false } }))
    await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => route.fulfill({ status: 204 }))
    await page.addInitScript(macApp => {
      const w = window as unknown as { micAsks: number, __TAURI_INTERNALS__?: object }
      const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      w.micAsks = 0
      navigator.mediaDevices.getUserMedia = constraints => { w.micAsks++; return ask(constraints) }
      if (!macApp) return
      w.__TAURI_INTERNALS__ = {}
      Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' })
    }, macApp)
    await page.goto('/?mock=xr8')
    await page.locator('#home-quick-capture').click({ timeout: 30_000 })
    await expect(button(page, 'Voice')).toBeVisible({ timeout: 15_000 })
    return () => page.evaluate(() => (window as unknown as { micAsks: number }).micAsks)
  }
  const note = (page: Page) => page.locator('.fp-observation audio')

  test('records a note in a browser and keeps it on this device', async ({ page }) => {
    const asked = await openCapture(page, false)
    await button(page, 'Voice').click()
    await expect(button(page, 'Stop voice')).toBeVisible()
    // Done waits for the recording, and can still be read.
    await expect(button(page, 'Done')).toBeDisabled()
    await expect(button(page, 'Done')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await page.waitForTimeout(1_000)
    await button(page, 'Stop voice').click()
    await expect(note(page)).toHaveAttribute('src', /^data:audio\/webm;base64,/)
    await expect(page.locator('.obs-state')).toHaveText('Saved on this device')
    expect(await asked()).toBe(1)
  })

  test('a refused microphone names the way back: Open Settings in the phone app, an audio file in a browser', async ({ page }) => {
    const refuse = () => page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError') }
    })
    await openCapture(page, false)
    await refuse()
    await button(page, 'Voice').click()
    const alert = page.locator('.obs-error')
    await expect(alert).toHaveText('Microphone unavailable. Choose an audio file instead.')
    await page.evaluate(() => {
      const w = window as unknown as { opened: number, Capacitor: object }
      w.opened = 0
      w.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { ScanAR: { openSettings: async () => { w.opened++ } } } }
    })
    await button(page, 'Voice').click()
    await expect(alert).toContainText('Companion Scan can\'t use the microphone. Allow it in Settings, or choose an audio file instead.')
    await button(page, 'Open Settings').click()
    expect(await page.evaluate(() => (window as unknown as { opened: number }).opened)).toBe(1)
  })

  test('opens the file chooser in the Mac app, takes a voice memo and never asks for the microphone', async ({ page }, info) => {
    const asked = await openCapture(page, true)
    const memo = info.outputPath('memo.m4a') // The browser names its type, as it does for a real file.
    writeFileSync(memo, 'sound')
    const chooser = page.waitForEvent('filechooser')
    await button(page, 'Voice').click()
    expect(await asked()).toBe(0)
    await (await chooser).setFiles(memo)
    await expect(note(page)).toHaveAttribute('src', /^data:audio\/mp4;base64,/)
    await expect(page.locator('.obs-state')).toHaveText('Saved on this device')
  })
})
