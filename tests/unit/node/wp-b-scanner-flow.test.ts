/**
 * Scanner wiring and ordering (publish-readiness WP-B), checked against source.
 *
 * main.ts is one large DOM module, so these tests read it rather than run it.
 * Each rule is one a regression would break: the untracked capture is kept and
 * placed nowhere, the 8th Wall wait follows xr.js, the reset is wired to all three
 * paths, a second tap cannot start a second camera, the shell links open the
 * viewer, and the HUD links can be tapped through the pass-through HUD.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-b-scanner-flow.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

test('an untracked capture keeps its photo, records that it was not placed, and skips inference', () => {
  const main = read('src/main.ts')
  // The first `if (!poseValid) {` is the wait for tracking, before the capture. The
  // untracked branch is the next one, after the frame has been stored under its index.
  const stored = main.indexOf('const captureIndex = ++captureCount')
  const gate = main.indexOf('if (!poseValid) {', stored)
  const analysing = main.indexOf("overlay.setStatus('Analysing…', 'sticky')")
  const placement = main.indexOf('await resolveDetections(')
  assert.ok(stored > 0, 'the frame is stored under its capture index')
  assert.ok(gate > stored, 'the untracked branch exists, after the frame is stored')
  assert.ok(analysing > gate, 'the branch sits before inference')
  assert.ok(placement > analysing, 'placement stays after inference, so it never runs for an untracked frame')
  const branch = main.slice(gate, analysing)
  assert.match(branch, /await store\.markCaptureFailed\(pendingCaptureId,/, 'the record says the photo was not placed')
  assert.ok(branch.includes('return'), 'the branch returns before any detection work')
  assert.match(branch, /overlay\.setStatus\(UNPLACED_STATUS, 'sticky'\)/)
})

test('before the capture the status is neutral, and "saved, not placed" appears only after it succeeds', () => {
  const main = read('src/main.ts')
  assert.doesNotMatch(main, /Capturing anyway/)
  assert.doesNotMatch(main, /Unstable tracking/)
  const docStart = main.indexOf('async function doCapture()')
  const taken = main.indexOf('await capture.capture(CAPTURE_FRAME_TIMEOUT_MS)', docStart)
  const neutral = main.indexOf("overlay.setStatus('Capturing…', autoCapture.enabled ? 'normal' : 'sticky', { toast: !autoCapture.enabled })", docStart)
  assert.ok(docStart > 0 && taken > docStart, 'the capture call sits in doCapture')
  assert.ok(neutral > docStart && neutral < taken, 'a neutral line is shown before the capture runs')
  assert.doesNotMatch(main.slice(docStart, taken), /UNPLACED_STATUS/, 'the saved-not-placed line is not shown before the capture')
  assert.ok(main.indexOf("overlay.setStatus(UNPLACED_STATUS, 'sticky')", taken) > taken, 'the saved-not-placed line comes after the capture succeeds')
})

// On a walk that takes its own photos these came up again with every photo, over the coach line that says the same.
test('a photo auto-capture took puts no toast over the camera, for being taken or for its light', () => {
  const main = read('src/main.ts')
  for (const line of ['⚠ Low light\\n• Add lighting', '⚠ Reflective surface\\n• Shift the angle']) {
    assert.ok(main.includes(`overlay.setStatus('${line}', 'sticky', { toast: false })`), line)
  }
  assert.match(main, /if \(priority === 'sticky' && wanted && cameraHud\) \{/)
})

test('the AR-runtime failure reason reaches the start screen, not only the overlay beneath it', () => {
  const main = read('src/main.ts')
  assert.match(main, /overlay\.setStatus\(reason\)[\s\S]*?showArHelp\(reason(?:, buildRuntime)?\)/, 'the reason is passed to the start screen')
  assert.match(main, /function showArHelp\(reason: string(?:, buildRuntime: string \| null = null)?\): void \{\n[\s\S]*?setStartButtonState\('unavailable', headline\)/, 'its headline becomes the Start button label')
})

test('a pending verdict leaves the page that says a walk didn\'t start as it is and only a ready one takes it back', () => {
  const main = read('src/main.ts')
  const start = main.indexOf('function applyPreflightVerdict(')
  const body = main.slice(start, main.indexOf('function shortName(', start))
  const pending = body.indexOf("if (verdict.outcome === 'warming-up') return")
  const close = body.indexOf('page?.close()')
  assert.ok(start > 0 && pending > 0, 'the pending outcome returns before the page is touched')
  assert.ok(close > pending, 'the page is closed only after the pending return')
  assert.match(body.slice(pending, close), /if \(verdict\.outcome === 'ready'\)/, 'only a ready verdict reaches the close')
  assert.match(body.slice(pending, close), /const page = cantStart\n\s+cantStart = null\n/, 'and it is let go of first, so closing it does not leave the walk for Home')
  assert.match(body.slice(close), /if \(verdict\.problem\) showCantStart\(verdict\.problem\)/, 'a verdict with a problem opens it')
})

test('source shape: a stream tap is ignored while the streamer is transitioning, and a throw on the way in still clears the busy flag', () => {
  const main = read('src/main.ts')
  // More's Photos for 3D switch (#stream-btn) and the Sending sheet both go through toggleStream.
  const start = main.indexOf('function toggleStream(): void {')
  const handler = main.slice(start, main.indexOf('\n  }\n', start))
  assert.match(handler, /if \(streamToggleBusy \|\| kfStreamer\.isTransitioning \|\| \(appHasNoServer\(\) && !kfStreamer\.active\)\) return/, 'a transition started from anywhere else also ignores the tap')
  assert.match(read('src/capture/keyframes.ts'), /get isTransitioning\(\): boolean/, 'the streamer exposes the getter the handler reads')
  assert.match(handler, /let transitionStarted = false\n\s+try \{/)
  assert.match(handler, /\} finally \{\n\s+if \(!transitionStarted\) settleStreamToggle\(\)\n\s+\}/, 'the flag is cleared on a throw, and left to the transition otherwise')
})

test('a failed Clear still resets the live scan, and says the erase did not finish', () => {
  const panel = read('src/ui/panel.ts')
  assert.match(panel, /console\.error\('\[panel\] clear failed', err\)/)
  assert.match(panel, /this\.render\(this\.store\.currentRunDetections\(\), this\.store\.selected\)/, 'the list is redrawn from the emptied store')
  assert.match(panel, /note\.setAttribute\('role', 'alert'\)/)
  assert.match(panel, /Could not erase this scan from this phone\. Try again\./)
  // The reset runs before the erase is awaited, so it still happens if the erase fails or hangs.
  assert.match(
    panel,
    /const erasing = this\.store\.clear\(\)[\s\S]*?this\.onScanReset\?\.\(erased\)[\s\S]*?try \{\s+await erasing\s+\} catch \(err\) \{/,
    'the reset runs before the erase is awaited, so it still happens if the erase fails or hangs',
  )
})

test('the 8th Wall wait follows xr.js, falls back at once on a load error, and says why it gave up', () => {
  const main = read('src/main.ts')
  assert.match(main, /const XR8_LOAD_TIMEOUT_MS = 90_000/)
  assert.doesNotMatch(main, /XR8_LOAD_TIMEOUT_MS = 20_000/)
  assert.match(main, /script\?\.dataset\['state'\] === 'loading' \? null : Date\.now\(\)/)
  assert.match(main, /if \(state === 'error'\) \{/)
  assert.match(main, /overlay\.setStatus\('Loading AR engine…'\)/)
  assert.match(main, /xr8Load === 'timeout'[\s\S]*?did not load in time/)
  assert.match(read('index.html'), /xrScript\.dataset\.state = 'error'/)
})

test('after the router reads its saved mode, the panel shows that mode', () => {
  const main = read('src/main.ts')
  const init = main.indexOf('await router.init(')
  const update = main.indexOf('panel.updateInferMode(router.path)')
  assert.ok(init > 0, 'router.init is awaited in main')
  assert.ok(update > init, 'the panel is told the resolved mode after init, not only when the callback fires')
})

test('Clear, deleting the active session and loading another session each reset the live scan', () => {
  const main = read('src/main.ts')
  const panel = read('src/ui/panel.ts')
  const history = read('src/ui/history.ts')
  assert.match(main, /function resetScanner\(detectionCount: number\): void \{/)
  assert.match(main, /pointCloud\.clear\(\)/)
  assert.match(main, /poseHistory\.length = 0/)
  assert.match(main, /sessionScanEntry = null/)
  assert.match(main, /latestKeyframeCount = 0/)
  assert.match(main, /qualityMonitor\.reset\(\)/)
  assert.match(main, /resetScanner,\n\s*\)\n\s*panel\.mount\(\)/, 'the side panel gets the reset')
  assert.match(main, /new SessionHistory\(store, resetScanner, backStack\(\)\)/, 'the history drawer gets the reset')
  // Each caller counts the scan it is leaving before it changes the store.
  assert.match(panel, /const erased = this\.store\.currentRunDetections\(\)\.size[\s\S]*?const erasing = this\.store\.clear\(\)[\s\S]*?this\.onScanReset\?\.\(erased\)/, 'the reset runs before the erase is awaited, so it still happens if the erase fails or hangs')
  assert.ok(panel.indexOf('this.onScanReset?.(erased)') < panel.indexOf('await erasing'), 'the reset is called before the erase is awaited')
  assert.equal((history.match(/this\.onScanReset\(leavingCount\)/g) ?? []).length, 2, 'the delete and the load both reset')
  assert.match(history, /const leavingCount = this\.store\.currentRunDetections\(\)\.size/)
  assert.match(history, /if \(this\.store\.sessionId !== before\) this\.onScanReset\(leavingCount\)/, 'loading the session already open does not wipe it')
})

test('a second tap while the person recorder is opening asks for a stop, never a second recorder', () => {
  const main = read('src/main.ts')
  // More's Record a person here row runs togglePersonCapture.
  const handler = main.slice(main.indexOf('function togglePersonCapture(): void {'))
  assert.ok(handler.indexOf('if (clipStarting)') >= 0, 'the in-flight guard exists')
  assert.ok(
    handler.indexOf('if (clipStarting)') < handler.indexOf('if (clipRecorder)'),
    'the in-flight guard is checked before the stop branch',
  )
  assert.match(handler, /clipStopAsked = true/)
  assert.match(handler, /clipRecorder = recorder\n\s+started = await recorder\.start\(\)/, 'the recorder is assigned before the await')
  assert.match(handler, /finally \{\n\s+if \(!started\) clipRecorder = null\n\s+clipStarting = false/)
  assert.match(handler, /if \(status\.state === 'starting'\)/, 'the opening camera is shown')
})

test('the shell editor links open the viewer with the same project suffix the scanner builds', () => {
  const index = read('index.html')
  const main = read('src/main.ts')
  assert.doesNotMatch(index, /href="\/editor"/)
  // Home's ways into the editor (Look around in 3D, a room, Line up) go through editorPath(): /editor on a server and the
  // public site, which rewrite it, and /viewer.html in a native shell, which has no rewrite (src/shared/api-base.ts).
  // main.ts never spells '/editor' itself. The More sheet's 3D link went with the rail (wave 29's 0008).
  assert.match(main, /location\.assign\(editorPath\(`\?\$\{query\.toString\(\)\}`\)\)/)
  assert.doesNotMatch(main, /getElementById\('viewer-link'\)/)
  assert.match(main, /import \{[^}]*\beditorPath\b[^}]*\} from '\.\/shared\/api-base\.ts'/)
  assert.doesNotMatch(main, /'\/editor'/)
})

test('a phone app with no server hides what needs one, even before or without the app module', () => {
  const index = read('index.html')
  // .needs-server is hidden while <html> has scan-no-server (public/styles/app.css, src/ui/no-server.ts).
  assert.match(read('public/styles/app.css'), /\.scan-no-server \.page-scan \.needs-server \{ display: none !important; \}/)
  // The inline script that runs as the page is parsed sets that class, in the iOS app with no saved server only.
  const early = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!)
    .filter((body) => body.includes('companion-scan-server'))
  assert.equal(early.length, 1)
  const run = (protocol: string, saved: string | null, simulation = false) => {
    const classes: string[] = []
    new Function('location', 'localStorage', 'document', early[0]!)(
      { protocol },
      { getItem: (key: string) => {
        assert.equal(simulation, false, 'simulation must not read the saved server')
        return key === 'companion-scan-server' ? saved : null
      } },
      { documentElement: { classList: {
        add: (name: string) => classes.push(name),
        contains: (name: string) => simulation && name === 'scan-simulation',
      } }, getElementById: () => null },
    )
    return classes
  }
  assert.deepEqual(run('capacitor:', null, true), [])
  assert.deepEqual(run('capacitor:', null), ['scan-no-server'])
  assert.deepEqual(run('capacitor:', 'https://scan.example.test'), [])
  assert.deepEqual(run('https:', null), [])
})

test('View in 3D after an export opens the Place the scan went into, and is revealed after its link is set', () => {
  const main = read('src/main.ts')
  assert.match(
    main,
    /link\.href = scanEntry\.projectId\n\s*\? `\/viewer\.html\?project=\$\{encodeURIComponent\(scanEntry\.projectId\)\}`\n\s*: '\/viewer\.html\?world=default'/,
  )
  const set = main.indexOf('link.href = scanEntry.projectId')
  const reveal = main.indexOf("link.classList.remove('is-hidden')", set)
  assert.ok(set > 0 && reveal > set, 'the link is revealed only once its href is set')
})

test('the export links sit in the drawer\'s footer, where taps reach them, and no longer on the camera', () => {
  // The camera's HUD takes no taps outside its buttons (src/ui/fp/camera.ts); the result of an export is the drawer's
  // since wave 29 (docs/factory/29-footprint-redesign/0007).
  const page = read('index.html')
  const footer = page.slice(page.indexOf('<div id="panel-footer">'))
  assert.match(footer, /^<div id="panel-footer"><div id="export-result" data-tab="save"><div id="autosave-status">[^<]*<\/div><a id="export-view-link"[^>]*>[^<]*<\/a><a id="export-download-link"/)
  const styles = read('public/styles/app.css')
  assert.doesNotMatch(styles, /#export-result[^{]*\{[^}]*pointer-events: none/)
})

test('an edit in progress survives a re-render of the side panel, and only within its own session', () => {
  const panel = read('src/ui/panel.ts')
  assert.match(panel, /private _editing: \{ startedAt: number; key: string; label: string; description: string; facts\?: DetectionFactsText \} \| null = null/)
  // A draft is dropped when its session changed (a load), or its object is gone.
  assert.match(panel, /this\._editing\.startedAt !== this\.store\.startedAt \|\| !dets\.has\(this\._editing\.key\)/)
  assert.match(panel, /const draft = this\._editing\?\.key === key \? this\._editing : null/)
  assert.match(panel, /card\.dataset\['editing'\] = 'true'/)
  // Everything typed, the facts fields too, is kept in the draft as it is typed (the form's onChange).
  assert.match(panel, /onChange: \(values\) => \{\s*if \(this\._editing\?\.key !== key\) return\s*this\._editing\.label = values\.label\s*this\._editing\.description = values\.description\s*this\._editing\.facts = values\.facts/)
  assert.match(panel, /\[data-focus-id\]/, 'focus goes back to the control that had it, not always the label')
})
