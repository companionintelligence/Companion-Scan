/**
 * What a walk says of a photo whose pixels hardly vary (src/capture/quality-monitor.ts, `uniformFrameStatus`, read by
 * the capture path in src/main.ts). A hand over the lens or a dark room gives such a photo while the camera works, so
 * it must not say "Camera unavailable". A flat placeholder with light enough, which a stale tab or web view hands over in
 * place of the camera's picture, still does.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/uniform_frame_status.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isFrameUnusable, uniformFrameStatus, type FrameQuality } from '../../../src/capture/quality-monitor.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const MAIN = readFileSync(join(root, 'src/main.ts'), 'utf8')

/** A covered lens: almost black and almost the same everywhere. */
const COVERED: FrameQuality = { lowLight: true, lighting: 'too-dark', reflective: false, uniformFrame: true, meanLuminance: 0.01, luminanceStddev: 0.002 }
/** A flat grey frame with light enough: the placeholder a stale tab or web view hands over. */
const FLAT: FrameQuality = { lowLight: false, lighting: 'ok', reflective: false, uniformFrame: true, meanLuminance: 0.5, luminanceStddev: 0.004 }
/** A flat frame at the 'dim' tier: lowLight is set, but the coach's "It's a bit dark" line is a low one, not a block. */
const DIM: FrameQuality = { lowLight: true, lighting: 'dim', reflective: false, uniformFrame: true, meanLuminance: 0.15, luminanceStddev: 0.004 }

test('a covered lens says it is too dark without a toast and never that the camera is unavailable', () => {
  const said = uniformFrameStatus(COVERED)
  assert.equal(said.text, '⚠ Low light\n• Add lighting')
  assert.equal(said.toast, false, 'the coach already says "Too dark to scan"')
  assert.doesNotMatch(said.text, /Camera unavailable|Reopen the app/)
})

test('a flat frame with light enough still says the camera is unavailable, with its toast', () => {
  const said = uniformFrameStatus(FLAT)
  assert.equal(said.text, '✕ Camera unavailable\n• Reopen the app, then retry')
  assert.equal(said.toast, true)
})

test('a flat frame that is only dim says low light with its toast and never that the camera is unavailable', () => {
  const said = uniformFrameStatus(DIM)
  assert.equal(said.text, '⚠ Low light\n• Add lighting')
  assert.equal(said.toast, true, 'the coach does not block on "dim", so without a toast the dropped photo goes unexplained')
  assert.doesNotMatch(said.text, /Camera unavailable|Reopen the app/)
})

test('a uniform photo is still not sent to be named and its image is not kept', () => {
  assert.equal(isFrameUnusable(COVERED), true)
  assert.equal(isFrameUnusable(FLAT), true)
  assert.equal(isFrameUnusable(DIM), true)
})

test('the walk says what a uniform photo is only through uniformFrameStatus as it is taken and again as it fails; a stopped camera says it is frozen', () => {
  assert.doesNotMatch(MAIN, /Camera unavailable/)
  assert.match(MAIN, /if \(quality\.uniformFrame\) \{\n\s+const said = uniformFrameStatus\(quality\)\n\s+overlay\.setStatus\(said\.text, 'sticky', \{ toast: said\.toast \}\)\n\s+throw new Error\('Camera frame is uniform/)
  assert.match(MAIN, /message\.includes\('Camera frame is uniform'\)\) \{[\s\S]{0,400}const uniform = frameQuality \? await frameQuality\.catch\(\(\) => null\) : null\n\s+if \(uniform\) \{\n\s+const said = uniformFrameStatus\(uniform\)\n\s+overlay\.setStatus\(said\.text, 'sticky', \{ toast: said\.toast \}\)/)
  assert.match(MAIN, /message\.includes\('Camera stream stalled'\)[\s\S]{0,700}overlay\.setStatus\('✕ Camera frozen\\n• Restart the scan', 'sticky'\)/)
})
