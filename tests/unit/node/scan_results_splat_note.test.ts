/**
 * Scan results said "Open Splat tools for PLY and the Unsplat Blender package." under a trained splat. Splat tools trains,
 * shows and detects: it has no downloads. The two links are in the scan's Download fold (viewer.html `#scan-download`), so
 * the line names that.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { splatNote } from '../../../src/viewer/scan-results.ts'

const html = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')

/** The markup of the scan's Download fold, from its `<details>` to its own `</details>` (it holds no other fold). */
function downloadFold(): string {
  const start = html.indexOf('<details class="ed-fold" id="scan-download">')
  assert.ok(start >= 0, 'viewer.html has the scan\'s Download fold')
  const end = html.indexOf('</details>', start)
  assert.ok(end > start)
  return html.slice(start, end)
}

test('a ready splat points at Download, where its PLY and Unsplat links are', () => {
  const note = splatNote(true, true)
  assert.match(note, /^The PLY and the Unsplat Blender package are under Download on the scan's page\./)
  assert.match(note, /The package contains private scene imagery\.$/)
  assert.doesNotMatch(note, /Splat tools/)
  const fold = downloadFold()
  assert.match(fold, /<span class="ed-row-title">Download<\/span>/)
  assert.match(fold, /id="splat-download-link"[^>]*>Download \.ply</)
  assert.match(fold, /id="splat-download-unsplat"/)
})

test('a splat not ready, or a page that cannot read the scan\'s files, keeps the line about scale', () => {
  for (const [ready, privateView] of [[false, true], [true, false], [false, false]] as const) {
    assert.equal(splatNote(ready, privateView), 'A photoreal view alone cannot verify scale.')
  }
})
