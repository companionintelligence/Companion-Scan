import { defineConfig, devices } from '@playwright/test'

// A separate allowlist prevents the hardware projects in playwright.config.ts from running.
const baseURL = process.env.VITE_URL
if (!baseURL || !/^https:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) throw new Error('Use npm run test:companion:sim')
const camera = /mock-(companion-rehearsal|rescan-guide|rescan-patches|phone-guide-dock)\.spec\.ts$/
export default defineConfig({
  testDir: './tests', workers: 2, retries: 0, timeout: 90_000, reporter: 'list',
  outputDir: './test-results/companion-sim',
  use: { baseURL, ignoreHTTPSErrors: true, serviceWorkers: 'block', screenshot: 'only-on-failure' },
  projects: [
    { name: 'scanner-chromium', testMatch: [camera, /mock-(scene-companion|companion-edit|editor-scan-pick|pair-entry|account-chip|start-tap-race)\.spec\.ts$/],
      use: { ...devices['Desktop Chrome'], launchOptions: {
        args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
      } } },
    { name: 'phone-webkit', testMatch: camera, use: { ...devices['iPhone 15'] } },
  ],
})
