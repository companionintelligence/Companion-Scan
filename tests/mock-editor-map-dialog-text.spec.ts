/**
 * The text in the editor's two map dialogs, with a mouse and on a touch screen: Place on map for a scan and Place on map for
 * the Place (src/viewer/geo-placement-map.ts, src/viewer/place-georef-map.ts).
 *
 * The editor's text floor is 12px, and 14px on a touch screen (`--ci-text-min`, tests/unit/server/editor_text_targets.test.ts
 * reads its rules). The dialogs' own rules, the basemap's question on their map and Leaflet's scale and credit are read here
 * where they are drawn: with a mouse each keeps the size it had, and where `(pointer: coarse)` matches none is under 14px.
 * Chromium with touch emulation is the touch screen; tests/editor-map-dialog-text.spec.ts runs the same specs in the WebKit
 * projects, the iPhone 15 profile among them. The Place and its scans are mocked (tests/support/map-dialogs.ts).
 *
 * Run against a Vite server started from this checkout (no Scan server is needed):
 *   VITE_URL=https://localhost:5184 npx playwright test --project=chromium-mock mock-editor-map-dialog-text --workers=1
 */
import { test } from '@playwright/test'
import { registerMapDialogTextSpecs } from './support/map-dialogs'

test.describe('with a mouse', () => {
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  registerMapDialogTextSpecs(() => false)
})

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  registerMapDialogTextSpecs(() => true)
})
