/**
 * A read-only scanner tab writes nothing at boot (publish-readiness wave 10, package MAIN10, items
 * MAIN10-1, MAIN10-2 and MAIN10-5).
 *
 * main.ts and the two scanner components are DOM modules, so these checks read their source the way
 * the other scanner tests do. Those names start "source shape:". The pure lock decision and its bound
 * are in wp-main9-scanner-lock.test.ts and wp-main10-lock-timeout.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-main10-read-only-boot.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** The text from `header` up to the first `next` marker after it. */
function between(source: string, header: string, next: string): string {
  const start = source.indexOf(header)
  assert.ok(start >= 0, header + ' is in the source')
  const end = source.indexOf(next, start + header.length)
  assert.ok(end > start, next + ' comes after it')
  return source.slice(start, end)
}

/** The lines of a block that are code, not comments. */
function codeLines(block: string): string[] {
  return block.split('\n').filter((line) => {
    const text = line.trim()
    return text.length > 0 && !text.startsWith('//') && !text.startsWith('*') && !text.startsWith('/*')
  })
}

const uploadSource = () => between(
  read('src/main.ts'),
  'function wireContentUpload(readOnly: boolean): void {',
  '\n/** Whether this phone can scan as you walk',
)

/** Tripod's page (A27, src/ui/fp/tripod.ts): what it writes goes through its host's store, behind `host.readOnly`. */
const tripodSource = () => read('src/ui/fp/tripod.ts')

/** main.ts's Tripod host: the role goes in as `readOnly`. */
const openTripodSource = () => between(read('src/main.ts'), '  function openTripod(): void {', '\n  }\n')

// ── MAIN10-1: the write paths are wired with the role the page was given ─────────

test('source shape: MAIN10-1: main passes the role into both write paths, and calls neither without it', () => {
  const main = read('src/main.ts')
  assert.match(main, /^  wireContentUpload\(readOnlyScanner\)$/m)
  assert.doesNotMatch(main, /^  wireContentUpload\(\)$/m, 'no call without the role')
  assert.match(openTripodSource(), /^      readOnly: readOnlyScanner,$/m, 'Tripod\'s page is opened with the role')
})

test('source shape: MAIN10-1: a read-only Video or Photos row opens no picker, even before requestPlaceSelection is set', () => {
  const wire = uploadSource()
  const guard = wire.indexOf('if (readOnly && !requestPlaceSelection) return')
  const run = wire.indexOf("if (requestPlaceSelection) requestPlaceSelection(choose, 'upload')")
  const fallback = wire.indexOf('else choose()')
  assert.ok(guard > 0, 'the role is checked before anything opens')
  assert.ok(run > guard, 'then the place check, which refuses a read-only page with its notice (MAIN9-2)')
  assert.ok(fallback > run, 'and the picker opens directly only for a writer, before requestPlaceSelection is set')
})

test('source shape: MAIN10-1: a read-only page attaches no change handler to the upload input, so a file handed to it is not sent', () => {
  const wire = uploadSource()
  assert.match(
    wire,
    /\/\/ A read-only page sends nothing, so the input gets no change handler \(MAIN10-1\)\.\n  if \(readOnly\) return\n  input\.addEventListener\('change', \(\) => \{/,
    'the check is the last thing before the change handler is attached',
  )
  assert.equal(wire.split("addEventListener('change'").length - 1, 1, 'one change handler, behind the check')
})

test('source shape: MAIN10-1: a read-only Tripod row opens no page, not even before requestPlaceSelection is set', () => {
  const main = read('src/main.ts')
  assert.match(main, /homeWays\.tripod = \(\) => \{\n    if \(requestPlaceSelection\) requestPlaceSelection\(openTripod, 'tripod'\)\n    else if \(!readOnlyScanner\) openTripod\(\)\n  \}/)
  assert.match(main, /requestPlaceSelection = readOnlyScanner \? showReadOnlyNotice : /, 'which refuses a read-only page with its notice')
})

// ── MAIN10-2: a read-only page reads the tripod capture and writes none of it ────

test('source shape: MAIN10-2: every tripod clear and spot delete is gated on the role', () => {
  const writes = codeLines(tripodSource()).filter((line) => /\bhost\.store\.(clear|deleteSpot)\(/.test(line))
  assert.equal(writes.length, 2, 'forget() clears the capture and Discard deletes a spot: the two places either is written')
  for (const line of writes) assert.match(line, /host\.readOnly/, 'gated: ' + line.trim())
})

test('source shape: MAIN10-2: the tripod save sits behind the role check in persist, and is the only save', () => {
  const tripod = tripodSource()
  const at = tripod.indexOf('const persist = (spot?')
  const save = tripod.indexOf('host.store.save(meta, spot)')
  assert.ok(at > 0 && save > at, 'persist saves the capture')
  assert.match(tripod.slice(at, save), /if \(host\.readOnly \|\| state\.spots\.length === 0\) return\n/, 'a read-only page returns before it saves')
  assert.equal(tripod.split('host.store.save(').length - 1, 1, 'the only save is in persist')
})

test('source shape: MAIN10-2: restore reads and renders on a read-only page, and clears nothing for an unusable record', () => {
  const tripod = tripodSource()
  const restore = tripod.slice(tripod.indexOf('const restored = (async () => {'), tripod.indexOf('  })()\n'))
  assert.match(restore, /const kept = await host\.store\.load\(\)/, 'restore reads the stored capture')
  assert.match(restore, /if \(!back\) \{\n\s+forget\(\)\n\s+return\n\s+\}/, 'a record with no usable photos is forgotten')
  assert.match(tripod, /const forget = \(\): void => \{\n    if \(!host\.readOnly\) void host\.store\.clear\(\)\n  \}/, 'and forget is gated')
  assert.doesNotMatch(restore, /host\.store\.(save|deleteSpot)/, 'restore writes no record and no spot')
})

// ── MAIN10-5: the erase controls are disabled on a read-only page ────────────────

test('source shape: MAIN10-5: a read-only panel disables Clear, with a title that says the scan is open in another tab', () => {
  const panel = read('src/ui/panel.ts')
  assert.match(panel, /const READ_ONLY_CLEAR_TITLE = 'The scan is open in another tab\. Erase it there\.'/)
  const setter = between(panel, '  setReadOnly(): void {', '\n  }\n')
  assert.match(setter, /this\.readOnly = true/)
  assert.match(setter, /clearBtn\.disabled = true/)
  assert.match(setter, /clearBtn\.title = READ_ONLY_CLEAR_TITLE/)
})

test('source shape: MAIN10-5: the Clear handler returns before the confirm, the erase and the scan reset on a read-only page', () => {
  const panel = read('src/ui/panel.ts')
  const handler = panel.slice(panel.indexOf("clearBtn.addEventListener('click', async () => {"))
  const guard = handler.indexOf('if (this.readOnly) return')
  assert.ok(guard > 0, 'the handler checks the role first')
  assert.ok(guard < handler.indexOf('confirm('), 'before the confirm')
  assert.ok(guard < handler.indexOf('this.store.clear()'), 'before the erase')
  assert.ok(guard < handler.indexOf('this.onScanReset?.(erased)'), 'before the scan reset')
})

test('source shape: MAIN10-5: a read-only history drawer disables each delete, with a title that says the scan is open in another tab', () => {
  const history = read('src/ui/history.ts')
  assert.match(history, /const READ_ONLY_DELETE_TITLE = 'The scan is open in another tab, so sessions can be deleted only from there\.'/)
  const build = between(history, 'const delBtn = document.createElement(', 'actions.append(loadBtn, delBtn)')
  assert.match(build, /if \(this\.readOnly\) \{\n\s+delBtn\.disabled = true\n\s+delBtn\.title = READ_ONLY_DELETE_TITLE\n\s+\}/)
  const handler = build.slice(build.indexOf("delBtn.addEventListener('click', async (e) => {"))
  const guard = handler.indexOf('if (this.readOnly) return')
  assert.ok(guard > 0, 'the delete handler checks the role first')
  assert.ok(guard < handler.indexOf('this.store.deleteSession'), 'before the delete')
  assert.ok(guard < handler.indexOf('this.onScanReset(leavingCount)'), 'before the scan reset')
})

test('source shape: MAIN10-5: main sets the erase controls read-only only on a read-only page, after each component is built', () => {
  const main = read('src/main.ts')
  const history = read('src/ui/history.ts')
  assert.match(history, /setReadOnly\(\): void \{\n\s+this\.readOnly = true\n\s+\}/)
  assert.ok(main.indexOf('panel.mount()') < main.indexOf('if (readOnlyScanner) panel.setReadOnly()'), 'after the panel is mounted, which builds Clear')
  assert.match(main, /const history = new SessionHistory\(store, resetScanner\)\n  if \(readOnlyScanner\) history\.setReadOnly\(\)\n  history\.mount\(\)/)
})
