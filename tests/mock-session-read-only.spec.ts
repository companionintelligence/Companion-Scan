/**
 * A second scanner tab is read-only, and says so where the person is looking (wave 14, ticket 0003, F-17).
 *
 * The first scanner page on an origin takes the writer lock (src/shared/scanner-lock.ts), and a later one opens
 * the store read-only and refuses every capture. Its notice used to go only to #status-text, which is painted
 * under #start-screen, so a tap on Walk the room, Film a walkthrough or Sweep from a tripod showed nothing. The
 * start screen (Home since docs/factory/29-footprint-redesign/0004) carries the notice from the start, and every
 * refused tap says it again.
 *
 * What the second tab deletes, the first one still holds: the scans that wait to be sent.
 *
 * Run: npx playwright test --project=chromium-mock mock-session-read-only
 */
import { test, expect } from '@playwright/test'
import { KEYFRAME_SESSIONS_KEY } from '../src/shared/storage-keys'

const READ_ONLY = /Scanner is open in another tab/

test.describe('a second scanner tab', () => {
  test.setTimeout(90_000)

  test('says on its start screen why it refuses, and the first tab does not', async ({ context }) => {
    const writer = await context.newPage()
    await writer.goto('/?mock=xr8')
    // The writer takes its role first thing in main(), before the Start button is enabled.
    await expect(writer.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })

    const reader = await context.newPage()
    await reader.goto('/?mock=xr8')
    const line = reader.locator('#upload-video-progress')
    await expect(line).toHaveText(READ_ONLY, { timeout: 30_000 })
    await expect(line).toBeVisible()

    // A refused tap says it again, on the screen that was tapped. The notice is cleared first, so the
    // tap is what writes it.
    await reader.evaluate(() => { document.getElementById('upload-video-progress')!.textContent = '' })
    await reader.locator('#start-ar-btn').click()
    await expect(line).toHaveText(READ_ONLY)
    // Nothing started: Home is still up.
    await expect(reader.locator('#start-screen')).toBeVisible()
    await expect(reader.locator('#status-text')).not.toContainText(/Starting AR/)

    await expect(writer.locator('#upload-video-progress')).not.toHaveText(READ_ONLY)
  })

  test('deletes the scans that wait in the first tab with the photos of their walks', async ({ context }) => {
    await context.route('**/upload-scan', (route) => route.fulfill({ status: 503, json: { error: 'busy' } }))
    await context.route(/\/sessions\/sess-[a-z0-9-]+/, (route) => route.fulfill({ json: { ok: true, scans: [] } }))
    await context.route('**/authenticate/status', (route) => route.fulfill({ json: { enabled: false } }))
    await context.route(/\/authenticate\/whoami/, (route) => route.fulfill({ status: 404, json: {} }))
    const writer = await context.newPage()
    await writer.goto('/?mock=xr8')
    await expect(writer.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    const waiting = () => writer.evaluate(async () => {
      const module = '/src/capture/scan-outbox-page.ts'
      const { indexedDbOutboxStore } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
      return (await indexedDbOutboxStore(indexedDB).list()).map((row) => row.filename)
    })
    await writer.evaluate(async (key) => {
      const module = '/src/capture/scan-outbox-page.ts'
      const { openScanOutbox } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
      const outbox = await openScanOutbox({ fetch: window.fetch.bind(window), notify: () => {}, synced: () => {} })
      const body = { glb: new Uint8Array(600), metadata: '{}', roomPlan: null, crops: [] }
      const scan = { destination: { server: location.origin, subject: null }, scanKey: 'entry-1', autoSaved: false, objectIds: [], body }
      await outbox!.capture({ ...scan, filename: 'deleted.glb', sessionId: 'sess-one' })
      await outbox!.capture({ ...scan, filename: 'other.glb', sessionId: 'sess-two' })
      localStorage.setItem(key, JSON.stringify({ v: 2, entries: [{ id: 'sess-one', server: location.origin }], forgotten: 0 }))
    }, KEYFRAME_SESSIONS_KEY)
    expect((await waiting()).sort()).toEqual(['deleted.glb', 'other.glb'])

    const reader = await context.newPage()
    await reader.goto('/?mock=xr8')
    await expect(reader.locator('#upload-video-progress')).toHaveText(READ_ONLY, { timeout: 30_000 })
    await reader.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
    await reader.getByRole('button', { name: 'Delete photos this phone sent' }).click()
    await reader.getByRole('alertdialog').getByRole('button', { name: 'Delete photos and scans' }).click()
    await expect.poll(waiting).toEqual(['other.glb'])
  })
})
