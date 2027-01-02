/**
 * How src/main.ts, src/ar/project-calibration.ts and server/main.ts are wired to the re-anchor flow (WP-09b), checked
 * against source.
 *
 * main.ts touches the DOM when it loads, the calibration modal is a hub several packages are editing, and server/main.ts
 * starts a server when it is imported, so, like frame_epoch_wiring.test.ts, this reads the source for the rules a
 * regression would break. The behaviour behind each line is tested where it lives: the flow in wp-09b-reanchor-flow.test.ts,
 * the sequence against the real store in wp-09b-reanchor-host.test.ts, the screen in wp-09b-banner.test.ts, the epoch in
 * wp-09b-calibration-epoch.test.ts. What only the hub can get wrong is the wiring, and these are the lines it gets wrong with.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-09b-wiring.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const main = read('src/main.ts')
const modal = read('src/ar/project-calibration.ts')
const server = read('server/main.ts')

/** The source of the function declared as `signature`, up to the first line that closes it at the same indent. */
function functionBody(source: string, signature: string): string {
  const start = source.indexOf(signature)
  assert.ok(start > 0, `${signature} is not in the source`)
  const indent = /^ */.exec(source.slice(source.lastIndexOf('\n', start) + 1))![0]
  const end = source.indexOf(`\n${indent}}\n`, start)
  assert.ok(end > start, `${signature} has no end at its indent`)
  return source.slice(start, end)
}

const at = (needle: string, from = 0): number => {
  const found = main.indexOf(needle, from)
  assert.ok(found >= 0, `main.ts has no \`${needle}\``)
  return found
}

// ── The flow exists before anything can ask whether recording is held ───────────────────────────────

test('the flow is built from the re-anchor modules, once, before the scanner, the capture and the keyframe stream can ask it', () => {
  assert.match(main, /import \{ ReanchorFlow, autosplitRequested \} from '\.\/ar\/reanchor-flow'/)
  assert.match(main, /import \{ createReanchorView \} from '\.\/ar\/reanchor-banner'/)
  assert.match(main, /import \{ carryCalibration, createScanHost \} from '\.\/ar\/reanchor-host'/)
  assert.match(main, /import \{ driftTapReader \} from '\.\/ar\/drift-tap'/)
  assert.equal(main.split('new ReanchorFlow(').length, 2, 'one flow per page')
  const built = at('const reanchor = new ReanchorFlow(')
  assert.ok(built < at('keyframes = new KeyframeStreamer('), 'before the keyframe stream is made')
  assert.ok(built < at('async function doCapture('), 'before the capture can run')
  assert.ok(built < at('scanner.start(provider, (frame) => {'), 'before the scanner ticks')
  assert.ok(built < at('function resetScanner('), 'before a Clear can reach it')
})

test('the flow listens to the provider before the AR session starts, beside the epoch log, so no discontinuity is missed', () => {
  const log = at('scanFrameEpochs.attach(provider)')
  const flow = at('reanchor.attach(provider)')
  assert.ok(flow > log && flow - log < 60, 'attached straight after the log')
  assert.ok(flow < at('await provider.start(canvas)'))
})

test('the flow is given the page\'s own run, log, Place frame, calibration, pose trail and status line, and the page\'s query for ?autosplit=1', () => {
  const body = main.slice(at('const reanchor = new ReanchorFlow('), at('Point the capture counter at the live session'))
  assert.match(body, /view: createReanchorView\(\{\n\s+canvas,\n\s+loadPhoto: async \(mark\) => \{/, 'on the camera canvas the calibration taps')
  assert.match(body, /epochs: scanFrameEpochs,/)
  assert.match(body, /arRunId: \(\) => store\.arRunId,/)
  assert.match(body, /autosplit: autosplitRequested\(location\.search\),/)
  assert.match(body, /storedFrame: \(\) => selectedProject\?\.spatialFrame \?\? null,/)
  assert.match(body, /calibration: \(\) => sessionCalibration,/)
  assert.match(body, /poses: \(\) => poseHistory,/)
  assert.match(body, /say: \(text\) => overlay\.setStatus\(text, 'sticky'\),/)
  assert.match(body, /\.\.\.scanHost,/, 'the scan half of the host')
})

test('a check shows the selected Place\'s stored photo of the mark it asks for, loaded as the calibration loads it', () => {
  const body = main.slice(at('const reanchor = new ReanchorFlow('), at('Point the capture counter at the live session'))
  const loader = body.slice(body.indexOf('loadPhoto: async (mark) => {'), body.indexOf('epochs: scanFrameEpochs,'))
  assert.match(loader, /const frame = selectedProject\?\.spatialFrame\n/, 'the Place selected when the prompt asks, not the one the page began with')
  assert.match(loader, /frame\?\.method === 'two-point-ground'\n\s+\? frame\.referencePhotos\?\.\[mark === 'landmark' \? 'landmark' : 'headingMarker'\]\n\s+: undefined/, 'mark 1 is the landmark\'s photo and mark 2 the heading marker\'s')
  assert.match(loader, /return photo \? loadReferencePhoto\(photo\) : null/, 'no photo, no image')
  // One loader for the check and the calibration card: the local blob first, the server copy second.
  assert.equal(main.split('async function loadReferencePhoto(').length, 2)
  assert.match(functionBody(main, '  async function calibrateScan('), /\n      loadReferencePhoto,\n/)
  const load = functionBody(main, '  async function loadReferencePhoto(photo: CalibrationReferencePhoto): Promise<string | null> {')
  const local = load.indexOf('projectStore.getReferencePhoto(photo.localKey)')
  const verify = load.indexOf('await verifyDestination(owner)')
  const request = load.indexOf('fetch(url.href,')
  assert.ok(local >= 0 && local < verify && verify < request, 'the phone\'s own copy before the server\'s')
})

test('a drift check reads its taps through sampleTap, with the host\'s own hit test for WebXR, and the floor as it is when the tap is made', () => {
  const body = main.slice(at('const reanchor = new ReanchorFlow('), at('Point the capture counter at the live session'))
  assert.match(body, /readTap: \(x, y\) => driftTapReader\(\{/)
  assert.match(body, /hitTest: async \(hx, hy\) => \(asyncHitTest \? await asyncHitTest\(hx, hy\) : provider\.hitTest\(hx, hy\)\),/)
  assert.match(body, /ground: \(\) => pointCloud\.groundEstimate\(\),/)
  // The reader is the calibration's own sampler (wave 14, FN-034), which runs sampleTap and reads the floor at each tap.
  const reader = read('src/ar/drift-tap.ts')
  assert.match(reader, /calibrationTapSampler\(\{/)
  assert.match(reader, /singleHit: sources\.hitTest,/)
  assert.match(reader, /ground: sources\.ground,/, 'read by the sampler at each tap, not once')
  assert.match(reader, /search: sources\.search \?\? '',/, 'no ?tap= arm unless the host passes its query string')
  const sampler = read('src/ar/calibration-taps.ts')
  assert.match(sampler, /floor: extra\.floor !== undefined \? extra\.floor : deps\.ground\(\),/, 'read at each tap, not once')
  assert.match(sampler, /const floorRay: FloorRayUse = mode === 'floor' \? 'prefer' : 'cross-check'/, 'the floor reports and does not move the point until DX5')
})

// ── The scan half of the host ───────────────────────────────────────────────────────────────────────

const ports = (): string => main.slice(at('const makeScanHost = (review?: SaveReview, partialAtReview = false, hold = false): ReturnType<typeof createScanHost> => createScanHost({'), at('const reanchor = new ReanchorFlow('))

test('a scan is ended through the export the autosave uses, uploaded (kept on the phone with no server) and not downloaded, with its frame epochs and its calibration', () => {
  const body = ports()
  assert.match(body, /exclusive: withoutAutosave,/)
  assert.match(body, /exportScan: async \(\) => \{[\s\S]*?await exportToGLB\(/)
  assert.match(body, /const scanEntry = await ensureSessionScanEntry\(\)[\s\S]*?if \(review && !review\.current\(\)\)[\s\S]*?poseHistory, scanEntry, reviewedSync: review\?\.sync,/, 'the old scan\'s entry, with the calibration the old scan was made with')
  assert.match(body, /qualitySummary: currentQualitySummary\(\)/)
  assert.match(body, /frameEpochs: scanFrameEpochs\.snapshot\(pointCloud\)/, 'its sidecar says which stretches of tracking it was recorded in')
  assert.match(body, /const noServer = appHasNoServer\(\)/)
  assert.match(body, /const partial = noServer && localRoomIsPartial\(partialAtReview\)/, 'server uploads keep their original names')
  assert.match(body, /\{ download: false, upload: !noServer, filenamePrefix: noServer \? keptModelPrefix\(partial\) : 'room-scan', autoSaved: false, hold \}/)
  // A phone app with no Scan server keeps the model, and the room RoomPlan took, instead of losing them.
  assert.match(body, /await keepModel\(result\.glb, result\.filename, roomForUpload, keptTitle\)\n\s+savedPartialRoom = partial\n[\s\S]*?\n\s+return \{ upload: 'kept' \}/)
  assert.match(body, /hasContent: \(\) => pointCloud\.count > 0 \|\| store\.currentRunDetections\(\)\.size > 0 \|\| poseHistory\.length > 0,/, 'the same emptiness the autosave tests')
})

test('what an uploaded scan leaves behind is recorded where the keyframe session and the Place entry read it', () => {
  const body = ports()
  const recorded = body.slice(body.indexOf('recordUploaded: async (filename) => {'), body.indexOf('resetScan:'))
  assert.match(recorded, /await updateSessionScanFilename\(filename\)/, 'the entry, which becomes ready')
  assert.match(recorded, /lastUploadedFilename = filename/)
  assert.match(recorded, /currentSessionGlbFilename = filename/, 'which resetScanner links the keyframe session to when it stops it')
  assert.match(recorded, /revealDownloadLink\(filename\)/)
})

test('the next scan is begun with the page\'s own reset, and does not carry the calibration of the one before', () => {
  const body = ports()
  assert.match(body, /resetScan: resetScanner,/, 'the reset a Clear does: the cloud, the trail, the entry, the keyframe stream, the epoch log')
  const cleared = body.slice(body.indexOf('clearCalibration: () => {'), body.indexOf('get keyframes()'))
  assert.match(cleared, /sessionCalibration = undefined/, 'a Clear keeps the calibration; a re-anchor must not')
  assert.match(cleared, /scanFrameEpochs\.forgetCalibration\(\)/, 'nor may the log keep counting shifts from the old one\'s epoch')
  assert.match(body, /get keyframes\(\) \{ return keyframes \},/, 'read when it is needed: the stream is made after this')
  assert.match(body, /calibrate: \(\) => calibrateScan\(\{ afterTrackingLoss: true \}\),/, 'a re-anchor\'s calibration comes after the phone lost its place and its card says so')
  assert.match(body, /ensureEntry: ensureSessionScanEntry,/)
})

test('the save waits for a capture that is being analysed: the page says whether one is', () => {
  assert.match(ports(), /capturing: \(\) => captureInFlight,/)
  const flag = main.match(/\blet captureInFlight\b/)
  assert.ok(flag, 'the flag the capture handler sets is the one the host reads')
  const capture = functionBody(main, '  async function doCapture() {')
  assert.match(capture, /captureInFlight = true/)
  assert.match(capture, /captureInFlight = false/)
})

test('an entry that an export made before the calibration finished is given the calibration when the entry is asked for again', () => {
  const body = functionBody(main, '  async function ensureSessionScanEntry(): Promise<ScanEntry> {')
  const carry = body.indexOf('if (carryCalibration(sessionScanEntry, sessionCalibration)) {')
  assert.ok(carry > 0, 'an existing entry is offered the page\'s calibration')
  assert.ok(carry < body.indexOf('return sessionScanEntry'), 'before it is handed back, so the export that asked reads it')
  assert.ok(carry < body.indexOf('sessionScanEntry = await projectStore.addScan('), 'in the branch for an entry that exists')
  assert.match(body, /await projectStore\.updateScan\(sessionScanEntry\)\.catch\(\(error: unknown\) => \{\n\s+console\.warn\(/, 'saved, and a failure to save is said and does not stop the export')
  assert.match(body, /calibration: sessionCalibration,\n\s+\}\)/, 'a new entry still takes the calibration it is made with')
})

test('an autosave does not export a scan whose calibration is still running, and asks again', () => {
  const body = functionBody(main, '  async function runAutoSave(): Promise<void> {')
  assert.match(body, /^\s*async function runAutoSave\(\): Promise<void> \{\n\s+\/\/ [^\n]*\n\s+if \(reanchor\.phase === 'calibrating'\) \{\n\s+queueAutoSave\(\)\n\s+return\n\s+\}\n/, 'first, before it takes the lock')
  assert.ok(body.indexOf("reanchor.phase === 'calibrating'") < body.indexOf('autoSaveInFlight = true'))
})

test('the Place calibration is one function the first scan and a re-anchored one both run, and each run reads its own start', () => {
  const calibrate = functionBody(main, '  async function calibrateScan(options: { afterTrackingLoss?: boolean } = {}): Promise<boolean> {')
  assert.match(calibrate, /^\s*async function calibrateScan\(options: \{ afterTrackingLoss\?: boolean \} = \{\}\): Promise<boolean> \{\n    if \(!selectedProject\) return false\n/, 'no Place, no calibration')
  assert.equal(main.split('const calibrationStartedAt = performance.now()').length, 2, 'the start is read in one place')
  assert.ok(calibrate.includes('const calibrationStartedAt = performance.now()'), 'and it is inside the flow, so a re-anchor reads its own, not the first scan\'s')
  assert.match(calibrate, /const calibration = await runProjectCalibration\(\{/)
  assert.match(calibrate, /scanFrameEpochs\.noteCalibrated\(calibrationEpoch\)/, 'the epoch the flow began in is noted for each calibration')
  assert.match(calibrate, /\n    return !!calibration$/, 'it says whether it made one')
  // A walk asks before it leaves marks (A16). Only a re-anchor's run says the phone lost its place (A25c1's leg).
  assert.match(calibrate, /\n      offerMarks: true,\n/)
  assert.match(calibrate, /\n      afterTrackingLoss: options\.afterTrackingLoss === true,\n/)
})

test('the first calibration arms the flow, and so does each one a re-anchor makes', () => {
  const first = at('await calibrateScan()')
  assert.match(main.slice(first, first + 80), /^await calibrateScan\(\)\n  reanchor\.arm\(\)\n/, 'with no options: the walk\'s own run did not follow a tracking loss')
  assert.ok(first < at('installProbeLog({'), 'before the probe is armed')
  assert.ok(first > at('async function calibrateScan('))
  assert.equal(main.split('await calibrateScan(').length, 2, 'the page runs it once itself; the flow runs it for a re-anchor through the host')
  assert.equal(main.split('calibrateScan(').length, 4, 'declared once, run once by the page and once by the re-anchor host')
})

test('an autosave and a re-anchor never export the same scan at once', () => {
  const body = functionBody(main, '  async function withoutAutosave<T>(fn: () => Promise<T>): Promise<T> {')
  assert.match(body, /if \(autoSaveTimer\) clearTimeout\(autoSaveTimer\)/, 'a timer that has not fired is cancelled')
  assert.match(body, /while \(autoSaveInFlight\) await new Promise\(\(resolve\) => setTimeout\(resolve, 100\)\)/, 'one that is running is waited for')
  assert.ok(body.indexOf('autoSaveInFlight = true') > body.indexOf('while (autoSaveInFlight)'), 'then the lock is taken')
  assert.match(body, /finally \{\n\s+autoSaveInFlight = false\n\s+if \(autoSaveQueued\) queueAutoSave\(\)/, 'and let go, with a queued autosave run after')
})

// ── Nothing is recorded while the choice is open ────────────────────────────────────────────────────

test('points and poses are not added to the scan while recording is held, and the "Not recording" hint is not the reason shown for it', () => {
  const tick = main.slice(at('scanner.start(provider, (frame) => {'), at("console.log('[main] Room scanner started')"))
  assert.match(tick, /const held = reanchor\.recordingHeld \|\| endingScan\n/)
  assert.match(tick, /const inserted = trackingUsable && !held \? pointCloud\.add\(frame\.points, frame\.epoch\) : \[\]/)
  assert.equal(tick.match(/poseHistory\.push\(/g)?.length, 1, 'no other pose path can bypass the hold')
  assert.match(tick, /if \(trackingUsable && provider\.isTracking\(\) && poseIsFinite\(frame\.pose\) && !held\) \{\s+poseHistory\.push\(\{ \.\.\.frame\.pose, epoch: frame\.epoch \}\)\s+\}/,
    'only a usable, finite, unheld pose enters history with its own epoch')
  assert.match(main, /poseAgeMs: tracking \? poseAge\(\) : null/)
  assert.match(main, /const poseAge = \(\) => .*scanFrameEpochs\.currentEpoch\s+\? provider\.getPoseAgeMs\?\.\(\) \?\? null : null/,
    'rescan freshness uses runtime frames, never a poll of a cached pose')
  assert.match(tick, /if \(recordingPaused !== !trackingUsable\) \{/, 'the "Not recording" state still follows the runtime\'s tracking and nothing else: the hold has its own hint, below')
})

test('the camera says that recording is paused while it is held, and a held scan is not shown as ready', () => {
  const body = functionBody(main, '  function updateCamera(snap: QualitySnapshot, coverage?: RoomCoverage, photos = photoGuide(), recordingEpoch?: number): void {')
  const tick = main.slice(at('scanner.start(provider, (frame) => {'), at("console.log('[main] Room scanner started')"))
  assert.match(tick, /const photos = photoGuide\(planes\)\s+updateCamera\(snap,[\s\S]*?framingHint: recordingPose \? photos\?\.framingHint : undefined,\s+\}\), photos, recordingPose && !headsetPreview\(provider\) && !readOnlyScanner \? frame\.epoch : undefined\)/,
    'the camera verdict and surface hint share the same photo guide for the current planes')
  assert.match(tick, /const recordingPose = !photosPaused && trackingUsable && !recordingPaused && provider\.isTracking\(\) && !held && poseIsFinite\(frame\.pose\)/,
    'a paused or held walk cannot acknowledge new surfaces')
  assert.match(body, /cameraHud\.update\(\{\s+\.\.\.\(coverage \? \{ coverage \} : \{\}\),\s+recordingEpoch, sweep, photos,/,
    'the HUD receives the eligible epoch alongside the matching coverage and photo guide')
  assert.match(body, /const heldHint = reanchor\.heldHint\n/)
  // `cameraHeld` is the camera spec's hook (tests/mock-footprint-camera.spec.ts), null on every real page.
  assert.match(body, /const verdict = cameraHeld\?\.verdict \?\? displayedStatus\(base\.status, heldHint !== null\)/, 'the verdict')
  assert.match(body, /hint: heldHint,/, 'the hold is said under the coach\'s sentence')
  assert.match(main, /import \{ CAPTURE_HELD_TEXT, displayedStatus \} from '\.\/ar\/reanchor-copy'/)
  // Drawn from the status that has been through displayedStatus, not the base one: the coach's words and Finish both.
  assert.match(body, /const guidedVerdict = verdict === 'ready' && \(photos\?\.next \|\| sweep\) \? 'needs-review' : verdict/)
  assert.match(body, /\n\s+verdict: guidedVerdict,\n\s+posed:/)
  assert.match(body, /verdictShown = trackingOnly \|\| timeoutAtLastFrame \? 'needs-rescan' : guidedVerdict/)
  assert.match(body, /\n\s+verdict: verdictShown,\n\s+points:/)
  assert.doesNotMatch(body.slice(body.indexOf('const now')), /base\.status/)
})

test('auto-capture does not ask for a capture while recording is held, so none is counted that was never taken', () => {
  // More's Pause photos (wave 29's A14) holds it too.
  assert.match(main, /const autoCapture = new AutoCapture\(provider, doCapture, \{ hold: \(\) => reanchor\.recordingHeld \|\| photosPaused \|\| cameraTimedOut\(\) \}\)/)
})

test('a capture asked for while the choice is open is refused in words, before it takes a frame', () => {
  const capture = main.slice(at('async function doCapture() {'), at('captureInFlight = true', at('async function doCapture() {')))
  assert.match(capture, /if \(reanchor\.recordingHeld\) \{\n\s+overlay\.setStatus\(CAPTURE_HELD_TEXT, 'sticky'\)\n\s+return\n\s+\}/)
  assert.match(main, /import \{ CAPTURE_HELD_TEXT, displayedStatus \} from '\.\/ar\/reanchor-copy'/)
})

test('keyframes are not taken while it is held, and each carries the run the store is in', () => {
  const made = main.slice(main.indexOf('keyframes = new KeyframeStreamer(provider, {'))
  const options = made.slice(0, made.indexOf('\n  })'))
  // More's Pause photos (wave 29's A14) holds them too. So does the Finish sheet: on a real walk 14 of 92 photos were
  // taken after the tap on Finish, with the phone already pointing at the floor. Discard this scan? holds them while it
  // asks, so what it says stays on the server is still all there is when the person taps.
  assert.match(options, /hold: \(\) => appHasNoServer\(\) \|\| localHomeWalk\(\) \|\| reanchor\.recordingHeld \|\| photosPaused \|\| endingScan \|\| finishSheet !== null \|\| discardAsks !== null \|\|\n\s+cameraTimedOut\(\),/)
  assert.match(options, /runId: \(\) => store\.arRunId,/)
})

// ── The verdict ─────────────────────────────────────────────────────────────────────────────────────

test('the quality verdict does not count the interruptions after which nothing was recorded, and counts a drift check that found a gap', () => {
  const summary = functionBody(main, '  function currentQualitySummary(')
  assert.match(summary, /frameShifts: scanFrameEpochs\.frameShifts - reanchor\.heldShifts,/)
  assert.match(summary, /closureExceeded: scanFrameEpochs\.closureExceeded,/)
})

test('a Clear closes whatever the flow had open', () => {
  const reset = functionBody(main, '  function resetScanner(detectionCount: number): void {')
  assert.match(reset, /scanFrameEpochs\.reset\(\)\n\s+reanchor\.noteScanReset\(\)/, 'after the log is emptied, so the flow sees what the next scan is in')
})

// ── The calibration modal ───────────────────────────────────────────────────────────────────────────

test('the calibration result carries the epoch the flow began in, on both tiers, and the shell took it as hook lines', () => {
  assert.match(modal, /import \{ calibrationEpochField, measuredTapEpoch \} from '\.\/calibration-epoch'/)
  assert.match(modal, /const epochField = calibrationEpochField\(options\.provider\)/)
  const begins = modal.indexOf('const epochField = ')
  assert.ok(begins > 0 && begins < modal.indexOf('const trackingWaitStartedAt'), 'read as the flow begins, before any tap')
  // The origin's compass bearing (the decal's heading, wave 12) rides in the same result, between the photos and the epoch.
  const pairResult = [
    'close({ calibration, spatialFrame,',
    '...(options.floorAim && !bypassed && !verdict.outsidePlaceFrame ? {',
    'floorPair: { landmark: { ...landmark }, headingMarker: { ...(tappedAt.heading ?? headingMarker) } },',
    'floorPairEpoch: measuredTapEpoch(tapEpochs.landmark, tapEpochs.heading),',
    '} : {}),',
    '...(verdict.frameChanged ? { referencePhotos } : {}),',
    '...(originBearingDeg !== null ? { originBearingDeg } : {}),',
    '...epochField, })',
  ].join(' ')
  assert.ok(modal.replace(/\s+/g, ' ').includes(pairResult), 'only measured floor taps accompany the calibration epoch')
  assert.match(modal, /close\(\{ calibration: outcome\.calibration, spatialFrame: outcome\.spatialFrame, \.\.\.epochField \}\)/)
  assert.equal(modal.split('epochField').length, 4, 'declared once and spread into the two results')
})

// ── The server ──────────────────────────────────────────────────────────────────────────────────────

test('the server hands the editor the frame-epoch fields of a stored scan from both ways it builds its quality summary', () => {
  assert.match(server, /import \{ frameEpochFieldsFromMeta \} from '\.\/frame_epoch_fields\.ts'/)
  const summary = functionBody(server, 'function qualitySummaryFromMeta(meta: Record<string, unknown>): ScanQualitySummary | null {')
  assert.equal(summary.split('...frameEpochFieldsFromMeta(meta)').length, 3, 'the summary the phone wrote, and the one rebuilt from the flat keys')
})
