/**
 * PRE8-5 and PRE8-6: the claims the budget and the copy checks make about the
 * screen before the camera are pinned against the markup and the source they describe.
 *
 *   - Scan a room's `.start-path-status` line is not counted. Home never writes
 *     it; setStartButtonState() does; it is for a screen reader only while the
 *     button can't be pressed, and CSS takes it away once it can. So it is absent
 *     from the static chrome the budget reads.
 *   - The insecure page returns before the boot probe, so the insecure line is
 *     never written at boot. It is still checked, because probeVerdict() can
 *     return it.
 *
 * Source-level checks, in the same style as showArHelpLinesMissingFrom(): they
 * read the files the claims are about, and fail when those files stop saying what
 * the comments say.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-pre8-budget-claims.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readStaticCopy } from '../../support/startup-budget.ts'

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const mainSource = readFileSync(REPO_ROOT + 'src/main.ts', 'utf8')
const indexSource = readFileSync(REPO_ROOT + 'index.html', 'utf8')

/** The body of a top-level function in main.ts: from its opening brace to the closing brace at column 0. */
function functionBody(source: string, header: RegExp): string {
  const m = header.exec(source)
  assert.ok(m, 'main.ts no longer has ' + header.source + ': update this check')
  const start = (m.index ?? 0) + m[0].length
  const end = source.indexOf('\n}\n', start)
  assert.ok(end > start, 'the function body for ' + header.source + ' has no closing brace at column 0')
  return source.slice(start, end)
}

test('the status line is not in the static copy the budget counts', () => {
  // Scan a room ships "Preparing…" in a screen-reader-only line; the budget skips that class (HOME_SKIPPED_CLASSES).
  const copy = readStaticCopy(indexSource)
  assert.doesNotMatch(copy.chromeText, /Preparing/)
  assert.match(indexSource, /<span class="start-path-status fp-sr-only" aria-live="polite">Preparing…<\/span>/)
})

test('Home never writes the start-path-status line: it takes Scan a room from index.html as it is', () => {
  for (const file of ['src/ui/fp/home.ts', 'src/ui/fp/home-screen.ts', 'src/ui/fp/home-copy.ts']) {
    assert.doesNotMatch(readFileSync(REPO_ROOT + file, 'utf8'), /start-path-status/, file)
  }
  const mount = functionBody(mainSource, /function mountHomePage\(\): void \{/)
  assert.match(mount, /const startButton = document\.getElementById\('start-ar-btn'\)/)
  assert.match(mount, /mountHome\(document, container, startButton,/)
})

test('setStartButtonState() is the writer of the start-path-status line', () => {
  const body = functionBody(mainSource, /function setStartButtonState\([^)]*\): void \{/)
  assert.match(body, /start-path-status/)
})

test('the status line is for a screen reader only, and only while the start button is disabled', () => {
  // Visually hidden (.fp-sr-only), so a reader of the screen never reads it. Once the button can be pressed it is
  // taken away altogether: otherwise "Preparing…" stays in the button's name after the boot, and a browser's
  // innerText (what the Playwright spec counts) still has it.
  const styles = readFileSync(REPO_ROOT + 'public/styles/app.css', 'utf8')
  assert.match(styles, /\.page-scan \.fp-sr-only \{[^}]*clip-path: inset\(50%\)/)
  assert.match(styles, /\.page-scan #start-ar-btn:not\(:disabled\) \.start-path-status \{ display: none; \}/)
})

test('the insecure branch returns before the boot probe, so its line is never written at boot', () => {
  const at = mainSource.indexOf('if (!window.isSecureContext) {')
  const probeAt = mainSource.indexOf('const probe = probeVerdict(probeEnv)')
  assert.ok(at >= 0, 'main.ts has no insecure-context branch: update this check')
  assert.ok(probeAt > at, 'the boot probe must come after the insecure branch')
  const end = mainSource.indexOf('\n  }\n', at)
  assert.ok(end > at && end < probeAt, 'the insecure branch must close before the boot probe')
  assert.match(mainSource.slice(at, end), /\n {4}return\s*$/, 'the insecure branch must end in a bare return')
})
