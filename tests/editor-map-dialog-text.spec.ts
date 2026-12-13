/**
 * The text in the editor's two map dialogs in the WebKit projects: the iPhone 15 profile is a touch screen, where no text is
 * under 14px, and desktop Safari keeps the 12px the editor has with a mouse. The same specs, with Chromium's touch emulation,
 * run in tests/mock-editor-map-dialog-text.spec.ts. Its name has no `mock-` in it, so the WebKit projects match it and the
 * Chromium one does not.
 *
 * Run against a Vite server started from this checkout (no Scan server is needed):
 *   VITE_URL=https://localhost:5184 npx playwright test --project=webkit-iphone15 --project=webkit-desktop editor-map-dialog-text --workers=1
 */
import { test } from '@playwright/test'
import { registerMapDialogTextSpecs } from './support/map-dialogs'

test.use({ serviceWorkers: 'block' })

registerMapDialogTextSpecs((project) => project === 'webkit-iphone15' || project === 'iphone-usb')
