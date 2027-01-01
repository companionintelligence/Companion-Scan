import { expect, test } from '@playwright/test'
import { trainedFixture } from './support/trained-room.ts'

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })

type ExitProbe = Window & {
  session?: XRSession
  resumeSort?: () => void
  stopped?: number
}

test('closing immediately on VR exit drains the pending sort and releases its worker', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/room-proposal.html')
  await page.evaluate(async () => {
    const path = '/src/test/webxr-emulation.ts'
    const { installWebXREmulation } = await import(/* @vite-ignore */ path)
    await installWebXREmulation()
    const state = window as ExitProbe
    const xr = navigator.xr!
    const request = xr.requestSession.bind(xr)
    xr.requestSession = async (...args) => {
      state.session = await request(...args)
      return state.session
    }
    // Hold the real Spark sort across exit. Depending on a particular device's
    // GPU speed to reproduce the race would miss it on small synthetic rooms.
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, options) {
      const deliver = () => send.call(this, message, Array.isArray(options) ? { transfer: options } : options)
      if (state.session && message?.name === 'sortSplats32' && !state.resumeSort) {
        const stop = this.terminate.bind(this)
        this.terminate = () => {
          state.stopped = (state.stopped ?? 0) + 1
          stop()
        }
        state.resumeSort = deliver
        return
      }
      deliver()
    }
  })
  await page.locator('#trained-files').setInputFiles(trainedFixture().pair())
  await page.locator('#trained-vr').click({ timeout: 45_000 })
  await page.waitForFunction(() => !!(window as ExitProbe).resumeSort)
  await page.evaluate(async () => {
    await (window as ExitProbe).session!.end()
    document.getElementById('trained-close')!.click()
  })
  await expect(page.locator('#trained-canvas canvas')).toHaveCount(0)
  await expect(page.locator('#intro')).toBeVisible()
  expect(await page.evaluate(() => (window as ExitProbe).stopped ?? 0)).toBe(0)
  await page.evaluate(() => (window as ExitProbe).resumeSort!())
  await page.waitForFunction(() => (window as ExitProbe).stopped === 1)
  expect(errors).toEqual([])
})
