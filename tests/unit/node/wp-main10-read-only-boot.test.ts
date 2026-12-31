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
import { stripTypeScriptTypes } from 'node:module'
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

/** Tripod's page (A27, src/ui/fp/tripod.ts): what it writes goes through its host's store, behind `host.readOnly`. */
const tripodSource = () => read('src/ui/fp/tripod.ts')

/** main.ts's Tripod host: the role goes in as `readOnly`. */
const openTripodSource = () => between(read('src/main.ts'), '  async function openTripod(): Promise<void> {', '\n  }\n')

// ── MAIN10-1: the write paths are wired with the role the page was given ─────────

test('source shape: MAIN10-1: Tripod, Video and Photos are wired once, through the check that knows the role', () => {
  const main = read('src/main.ts')
  assert.match(main, /^  homeWays\.upload = \(kind, room\) => openWay\(\(\) => openUpload\(kind, room\)\)$/m)
  assert.match(main, /^  homeWays\.tripod = \(\) => openWay\(headsetImportsOnly\(\) \? showWays : openTripod\)$/m)
  assert.equal(main.match(/homeWays\.(upload|tripod) = /g)?.length, 2, 'no other wiring')
  assert.match(openTripodSource(), /^      readOnly: readOnlyScanner,$/m, 'Tripod\'s page is opened with the role')
})

/** `openWay` as main.ts has it, with what it reads passed in. */
function openWayWith(state: { readOnly: boolean, coming: boolean, request: ((open: () => void) => void) | null }): { opened: number, owed: boolean } {
  const source = between(read('src/main.ts'), '  const openWay = (open: () => void): void => {', '\n  }\n')
  const body = stripTypeScriptTypes(source.slice(source.indexOf('{') + 1))
  const seen = { opened: 0, owed: false }
  new Function('open', 'readOnlyScanner', 'placeComing', 'requestPlaceSelection', 'owe', `let wayOwed = null\n${body}\nif (wayOwed) owe()`)(
    () => { seen.opened += 1 }, state.readOnly, state.coming, state.request, () => { seen.owed = true },
  )
  return seen
}

test('MAIN10-1: a read-only Tripod, Video or Photos opens no page, not even where the boot gave up before the places were read', () => {
  const refuse = (): void => {}
  assert.deepEqual(openWayWith({ readOnly: true, coming: false, request: refuse }), { opened: 0, owed: false }, 'refused with the notice')
  assert.deepEqual(openWayWith({ readOnly: true, coming: false, request: null }), { opened: 0, owed: false }, 'an insecure page')
  assert.match(read('src/main.ts'), /requestPlaceSelection = readOnlyScanner \? showReadOnlyNotice : /, 'which refuses a read-only page with its notice')
})

test('Tripod, Video and Photos open at once with the place read, wait for it while the page starts and open without one where it never will be', () => {
  const run = (open: () => void): void => open()
  assert.deepEqual(openWayWith({ readOnly: false, coming: true, request: run }), { opened: 1, owed: false })
  assert.deepEqual(openWayWith({ readOnly: false, coming: true, request: null }), { opened: 0, owed: true }, 'kept until section 1 has read the place')
  assert.deepEqual(openWayWith({ readOnly: false, coming: false, request: null }), { opened: 1, owed: false }, 'an insecure page, or a boot that failed')
})

test('source shape: what Tripod, Video and Photos are given reads nothing the boot sets late, so they open on an insecure page', () => {
  // `selectedProject` is a `let` after the insecure-page return: read there it throws. The place is read through homePlace.
  const main = read('src/main.ts')
  const host = between(main, '  function sendingHost() {', '\n  }\n')
  assert.match(host, /place: \(\) => homePlace\(\),/)
  for (const source of [host, openTripodSource(), between(main, '  function openUpload(kind: UploadKind, room: string | null = null): void {', '\n  }\n')]) {
    assert.doesNotMatch(source, /selectedProject/)
  }
  assert.match(between(main, '  async function saveTarget(', '\n  }\n'), /if \(!homeScreen\) return \{ place: null, areaId: null \}/)
})

// ── MAIN10-2: a read-only page reads the tripod capture and writes none of it ────

test('source shape: MAIN10-2: every tripod clear and spot delete is gated on the role', () => {
  const writes = codeLines(tripodSource()).filter((line) => /\bhost\.store\.(clear|deleteSpot)\(/.test(line))
  assert.equal(writes.length, 2, 'forget() clears the capture and Discard deletes a spot: the two places either is written')
  for (const line of writes) assert.match(line, /host\.readOnly/, 'gated: ' + line.trim())
})

test('source shape: MAIN10-2: the tripod save sits behind the role check in write, and is the only save', () => {
  const tripod = tripodSource()
  assert.equal(tripod.split('host.store.save(').length - 1, 1, 'the only save is in save()')
  const calls = (source: string) => codeLines(source).filter((line) => /(?<!\.)\bsave\(/.test(line)).length
  const write = between(tripod, '  const write = async (): Promise<boolean> => {', '\n  }\n')
  assert.ok(calls(write) > 0 && calls(write) === calls(tripod.slice(tripod.indexOf('export function openTripodPage('))), 'and only write() calls it')
  const role = write.search(/if \(host\.readOnly\) return missing\.length === 0\n/)
  assert.ok(role > 0 && calls(write.slice(0, role)) === 0, 'a read-only page returns before it saves')
})

test('source shape: MAIN10-2: restore reads and renders on a read-only page, and clears nothing for an unusable record', () => {
  const tripod = tripodSource()
  const restore = tripod.slice(tripod.indexOf('const restored = (async () => {'), tripod.indexOf('  })()\n'))
  assert.match(restore, /const kept = await host\.store\.load\(\)/, 'restore reads the stored capture')
  assert.match(restore, /if \(!back\) \{\n\s+forget\(\)\n\s+return\n\s+\}/, 'a record with no usable photos is forgotten')
  assert.match(between(tripod, 'const forget = (): void => {', '\n  }\n'), /\n    if \(!host\.readOnly\) void inTurn\(\(\) => host\.store\.clear\(\)\)$/, 'and forget is gated')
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
  assert.match(main, /const history = new SessionHistory\(store, resetScanner, backStack\(\)\)\n  if \(readOnlyScanner\) history\.setReadOnly\(\)\n  history\.mount\(\)/)
})
