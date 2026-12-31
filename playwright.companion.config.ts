import { defineConfig, devices } from '@playwright/test'
import { WALK_PERMISSIONS } from './tests/support/walk-permissions.ts'

// A separate allowlist prevents the hardware projects in playwright.config.ts from running.
const baseURL = process.env.VITE_URL
if (!baseURL || !/^https:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) throw new Error('Use npm run test:companion:sim')
const camera = /mock-(companion-rehearsal|capture-storage|rescan-guide|rescan-patches|phone-guide-dock)\.spec\.ts$/
// Headless Chromium otherwise rasterizes the 3D editor on the CPU here.
// Set SCAN_SIM_METAL=0 to compare with the browser default or run without a GPU.
const useMetal = process.platform === 'darwin' && process.arch === 'arm64' && process.env.SCAN_SIM_METAL !== '0'
export default defineConfig({
  testDir: './tests', workers: 2, retries: 0, timeout: 90_000, reporter: 'list',
  outputDir: './test-results/companion-sim',
  use: { baseURL, ignoreHTTPSErrors: true, serviceWorkers: 'block', screenshot: 'only-on-failure' },
  projects: [
    { name: 'scanner-chromium', testMatch: [camera, /mock-(scene-companion|companion-edit|walk-evidence|editor-scan-pick|pair-entry|account-chip|start-tap-race)\.spec\.ts$/],
      use: { ...devices['Desktop Chrome'], permissions: WALK_PERMISSIONS, launchOptions: {
        args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...(useMetal ? ['--use-angle=metal'] : [])],
      } } },
    { name: 'phone-webkit', testMatch: camera, use: { ...devices['iPhone 15'] } },
  ],
})
