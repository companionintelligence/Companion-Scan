import { test, type Page } from '@playwright/test'
import { join } from 'node:path'

/**
 * Keep ordinary captures in Playwright's per-test output, including when --output is set.
 * Set SCAN_SCREENSHOT_DIR=docs/pipelines to refresh the referenced images deliberately,
 * or SCAN_SCREENSHOT_DIR=docs/ui-flow for the desktop, phone and tablet galleries.
 * Use a scratch directory to review the same tree before updating the docs.
 */
function outputPath(filename: string, ...folders: string[]): string {
  const root = process.env['SCAN_SCREENSHOT_DIR']?.trim()
  return root ? join(root, ...folders, filename) : test.info().outputPath(filename)
}

export function uiFlowPath(platform: 'desktop' | 'mobile' | 'tablet', filename: string): string {
  return outputPath(filename, platform)
}

export async function pipelineScreenshot(page: Page, pipeline: 'lingbot-map' | 'splat-train', filename: string): Promise<void> {
  await page.screenshot({ path: outputPath(filename, pipeline, 'screenshots'), fullPage: false })
}
