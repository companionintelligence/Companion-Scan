import { test, expect } from '@playwright/test'
import { ONBOARDING_KEY } from '../src/shared/storage-keys'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })

for (const [query, entry] of [['&firstrun=welcome', 'onboard'], ['&firstrun=1', 'first-room'], ['', 'start']] as const) {
  test(`Open a simulated room from ${entry} without carrying live parameters across`, async ({ page }) => {
    if (entry === 'start') await page.addInitScript(key => localStorage.setItem(key, '1'), ONBOARDING_KEY)
    await page.goto('/?mock=xr8' + query)
    const link = page.locator('#' + entry + '-simulation')
    await expect(link).toHaveAccessibleName('Try a simulated room')
    await link.click()
    await expect(page.locator('body')).toHaveAttribute('data-sim-ready', /.+/, { timeout: 30_000 })
    expect(new URL(page.url()).searchParams.has('mock')).toBe(false)
    await expect(page.locator('#sim-environment option')).toHaveCount(15)
    await expect(page.locator('#sim-export')).toBeEnabled()
    await expect(page.locator('#start-ar-btn, #camerafeed')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}

test('the phone shares a file URI for each simulated export and recovers from cancellation or failure', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = []
    Object.assign(window, {
      exportCalls: calls,
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'ios',
        Plugins: {
          ScanExport: {
            async prepare({ name, base64 }: { name: string, base64: string }) {
              const bytes = atob(base64)
              const valid = name.endsWith('.glb') ? bytes.startsWith('glTF') : JSON.parse(bytes).detectionCount === 5
              if (!valid || !/^simulation-[a-zA-Z0-9_-]+\.(glb|json)$/.test(name)) throw new Error('unexpected export')
              return { uri: 'file:///cache/' + name }
            },
          },
          Share: {
            async share({ files }: { files: string[] }) {
              calls.push(...files)
              if (calls.length === 1) throw new Error('Share canceled')
              if (calls.length === 2) throw new Error('No share target')
            },
          },
        },
      },
    })
  })
  await page.goto('/?simulation=1&scene=relax_inn_seaview_suite_4k')
  const glb = page.locator('#sim-export')
  const metadata = page.locator('#sim-metadata')
  const status = page.locator('#sim-actions [role=status]')
  await glb.click()
  await expect(glb).toBeEnabled()
  await expect(status).toBeEmpty()
  await metadata.click()
  await expect(status).toContainText('Could not share')
  await metadata.click()
  await expect(metadata).toBeEnabled()
  await expect(status).toBeEmpty()
  const calls = await page.evaluate(() => (window as unknown as { exportCalls: string[] }).exportCalls)
  expect(calls).toHaveLength(3)
  expect(calls[0]).toMatch(/^file:\/\/\/cache\/simulation-relax_inn_seaview_suite_4k-.*\.glb$/)
  expect(calls[1]).toEqual(calls[0].replace(/\.glb$/, '.json'))
  expect(calls[2]).toEqual(calls[1])
})
