/**
 * Scan health: the capture verdict chip, the likely-duplicate rule, the per-object doubts, what the editor itself says
 * about a scan, and the checklist. Nothing here may read as better than its evidence: a missing source is Not known,
 * never a pass.
 *
 * The boxes are room-sized (metres, x east, y up, z south), as the reconstruction produces them.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scan_health.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  captureVerdict,
  canonicalName,
  editorScanFindings,
  findLikelyDuplicates,
  footprintOverlap,
  hasMeasuredBox,
  healthObject,
  heightOverlap,
  objectFindings,
  rowFor,
  scanHealth,
  type Aabb,
  type HealthObject,
} from '../../../src/viewer/scan-health.ts'
import { convexHull } from '../../../src/viewer/schematic-map.ts'
import type { CaptureReview, CaptureReviewFinding } from '../../../src/shared/capture-review.ts'
import type { EditPatch, ScanManifest, ScanQualitySummary, WorldJob } from '../../../src/world/types.ts'

function summary(over: Partial<ScanQualitySummary> = {}): ScanQualitySummary {
  return {
    coverageScore: 0.82, lowLightFrames: 0, driftEvents: 0, limitedMs: 0, reflectiveWarnings: 0, missingAreas: 0,
    trackingLost: false, status: 'ready', recommendations: [], guidanceCodes: [], ...over,
  } as ScanQualitySummary
}

function box(x: number, z: number, w = 0.6, d = 0.6, y = 0, h = 0.9): Aabb {
  return { min: { x: x - w / 2, y, z: z - d / 2 }, max: { x: x + w / 2, y: y + h, z: z + d / 2 } }
}

function thing(over: Partial<HealthObject> & { key: string }): HealthObject {
  return { label: 'chair', scanId: 's1', position: { x: 0, y: 0.45, z: 0 }, confidence: 0.9, inPlaceFrame: true, ...over }
}

test('a scan with no capture check reads Not checked, never good', () => {
  const chip = captureVerdict(undefined)
  assert.equal(chip.state, 'unknown')
  assert.equal(chip.label, 'Not checked')
})

test('the verdict keeps what the scanner said, and calls coverage point density', () => {
  assert.equal(captureVerdict(summary({ status: 'needs-rescan', coverageScore: 0.18 })).label, 'Scan again')
  assert.equal(captureVerdict(summary({ status: 'needs-rescan' })).state, 'problem')
  assert.equal(captureVerdict(summary({ status: 'needs-review' })).label, 'Check scan')
  const good = captureVerdict(summary())
  assert.equal(good.state, 'ok')
  assert.match(good.label, /looks good/)
  assert.doesNotMatch(good.label + good.detail, /complete|accurate|coverage/i)
  assert.match(captureVerdict(summary({ recommendations: [] })).detail, /nothing to fix/)
  assert.match(captureVerdict(summary({ coverageScore: 0.6, recommendations: ['Turn on a light.'] })).detail, /Turn on a light\. Point density 60%\./)
  // The scanner's reasons come without a full stop (src/shared/capture-guidance.ts).
  assert.match(captureVerdict(summary({ coverageScore: 0.6, recommendations: ['Turn on a light'] })).detail, /Turn on a light\. Point density 60%\./)
})

test('a jump in tracking turns a ready verdict into one to check', () => {
  const chip = captureVerdict(summary({ frameShifts: 2 }))
  assert.equal(chip.state, 'check')
  assert.match(chip.detail, /Tracking jumped/)
})

test('names fold the way the capture folds them', () => {
  assert.equal(canonicalName('Office Chair'), 'chair')
  assert.equal(canonicalName('couch'), canonicalName('sofa'))
  assert.equal(canonicalName('painting, picture'), 'painting')
  assert.equal(canonicalName(''), 'object')
})

test('overlap is measured against the smaller box, and boxes apart share nothing', () => {
  assert.equal(footprintOverlap(box(0, 0), box(0, 0)), 1)
  assert.equal(footprintOverlap(box(0, 0), box(3, 0)), 0)
  assert.equal(heightOverlap(box(0, 0, 0.6, 0.6, 0, 1), box(0, 0, 0.6, 0.6, 2, 1)), 0)
})

// A box of a room turned to the scene's axes: its outline on the floor, and the world-axis bounds that outline has.
// (x, z) is its middle in the room's own axes.
function turned(x: number, z: number, w: number, d: number, degrees: number): Aabb {
  const cos = Math.cos((degrees * Math.PI) / 180)
  const sin = Math.sin((degrees * Math.PI) / 180)
  const outline = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
    const u = x + (i! * w) / 2
    const v = z + (j! * d) / 2
    return { x: u * cos - v * sin, z: u * sin + v * cos }
  })
  const xs = outline.map((point) => point.x)
  const zs = outline.map((point) => point.z)
  return { min: { x: Math.min(...xs), y: 0, z: Math.min(...zs) }, max: { x: Math.max(...xs), y: 0.75, z: Math.max(...zs) }, outline }
}

test('turned furniture is compared by the floor it covers, not by its bounds in the scene axes', () => {
  const desk = turned(0, 0, 1.4, 0.7, 30)
  const beside = (other: Aabb) => findLikelyDuplicates([thing({ key: 'a', label: 'desk', box: desk }), thing({ key: 'b', label: 'desk', box: other })])
    .pairs.map((pair) => pair.why)
  assert.deepEqual(beside(turned(0, 0.7, 1.4, 0.7, 30)), [], 'two desks face to face share no floor')
  assert.deepEqual(beside(turned(0.1, 0, 1.4, 0.7, 30)), ['overlap'])
  // Half a desk along, whichever way round the corners are listed.
  const half = turned(0.7, 0, 1.4, 0.7, 30)
  assert.ok(Math.abs(footprintOverlap(desk, half) - 0.5) < 1e-9)
  assert.ok(Math.abs(footprintOverlap({ ...desk, outline: [...desk.outline!].reverse() }, half) - 0.5) < 1e-9)
})

test('two measured boxes of one kind sharing their space are a likely duplicate', () => {
  const report = findLikelyDuplicates([
    thing({ key: 'a', box: box(0, 0) }),
    thing({ key: 'b', box: box(0.2, 0) }),
  ])
  assert.deepEqual(report.pairs.map(p => [p.a, p.b, p.why]), [['a', 'b', 'overlap']])
})

test('two chairs side by side with boxes that do not touch are two chairs, however close', () => {
  const report = findLikelyDuplicates([
    thing({ key: 'a', position: { x: 0, y: 0.45, z: 0 }, box: box(0, 0, 0.45, 0.45) }),
    thing({ key: 'b', position: { x: 0.48, y: 0.45, z: 0 }, box: box(0.48, 0, 0.45, 0.45) }),
  ])
  assert.deepEqual(report.pairs, [])
})

test('without boxes, one kind close together is raised, and a guessed position never is', () => {
  const close = [
    thing({ key: 'a' }),
    thing({ key: 'b', position: { x: 0.3, y: 0.45, z: 0 } }),
  ]
  assert.equal(findLikelyDuplicates(close).pairs[0]?.why, 'near')
  assert.deepEqual(findLikelyDuplicates([close[0]!, { ...close[1]!, guessed: true }]).pairs, [])
  assert.deepEqual(findLikelyDuplicates([close[0]!, { ...close[1]!, position: { x: 1.4, y: 0.45, z: 0 } }]).pairs, [])
})

test('two names for one footprint are raised, two unrelated names are not', () => {
  const sofa = thing({ key: 'a', label: 'sofa', box: box(0, 0, 2, 0.9) })
  const table = thing({ key: 'b', label: 'table', box: box(0, 0, 1.8, 0.8) })
  const couch = thing({ key: 'c', label: 'couch', box: box(0.1, 0, 2, 0.9) })
  const desk = thing({ key: 'd', label: 'desk', box: box(0, 0, 1.8, 0.8) })
  assert.deepEqual(findLikelyDuplicates([sofa, table]).pairs, [])
  assert.equal(findLikelyDuplicates([table, desk]).pairs[0]?.why, 'two-names')
  // couch and sofa are one canonical name, so this is the same kind
  assert.equal(findLikelyDuplicates([sofa, couch]).pairs[0]?.why, 'overlap')
})

test('positions from a scan that is not placed say nothing about another scan', () => {
  const report = findLikelyDuplicates([
    thing({ key: 'a', scanId: 's1', inPlaceFrame: false }),
    thing({ key: 'b', scanId: 's2', inPlaceFrame: true }),
  ])
  assert.deepEqual(report.pairs, [])
  assert.deepEqual(report.unplacedScans, ['s1'])
})

test('a pair a person already named is left alone', () => {
  const report = findLikelyDuplicates([
    thing({ key: 'a', reviewed: true, box: box(0, 0) }),
    thing({ key: 'b', reviewed: true, box: box(0, 0) }),
  ])
  assert.deepEqual(report.pairs, [])
})

test('a person clears the doubts they answered, not the guessed position', () => {
  const unsure = thing({ key: 'a', confidence: 0.5, guessed: true })
  assert.deepEqual(objectFindings(unsure, { duplicate: true }).map(f => f.code),
    ['object-duplicate', 'object-position-guessed', 'object-unsure'])
  assert.deepEqual(objectFindings({ ...unsure, reviewed: true }, { duplicate: true }).map(f => f.code), ['object-position-guessed'])
  assert.deepEqual(objectFindings(thing({ key: 'b', confidence: null }), { unlinked: true }).map(f => [f.code, f.severity]),
    [['object-not-linked', 'info']])
})

const finding = (code: string, severity: CaptureReviewFinding['severity']): CaptureReviewFinding => ({ code, severity, evidence: {}, suggestion: '' })
const review = (findings: CaptureReviewFinding[]): CaptureReview => ({ schemaVersion: 1, scale: 'unknown', keyframeCount: null, keyframeConsent: 'unknown', findings })

test('finding codes are filed by their prefix', () => {
  assert.equal(rowFor('quality-needs-rescan'), 'capture')
  assert.equal(rowFor('keyframes-none'), 'photos')
  assert.equal(rowFor('splat-degenerate-poses'), 'reconstruction')
  assert.equal(rowFor('job-failed'), 'processing')
  assert.equal(rowFor('something-new'), 'other')
})

test('with no capture review the server rows are Not known, not passed', () => {
  const health = scanHealth(null, [])
  assert.equal(health.passed, 0)
  assert.equal(health.evaluated, 0)
  assert.equal(health.state, 'unknown')
  assert.ok(health.rows.every(row => row.state === 'unknown'))
})

test('the worst row decides the state, and unknown rows are never counted as passed', () => {
  const health = scanHealth(review([
    finding('scale-arbitrary', 'warning'),
    finding('keyframe-consent-not-given', 'unavailable'),
    finding('job-failed', 'error'),
  ]), [finding('object-duplicate', 'warning')])
  const byId = Object.fromEntries(health.rows.map(row => [row.id, row.state]))
  assert.deepEqual(byId, { capture: 'ok', objects: 'check', scale: 'check', photos: 'unknown', reconstruction: 'ok', processing: 'problem' })
  assert.equal(health.state, 'problem')
  assert.equal(health.passed, 2)
  assert.equal(health.evaluated, 5)
  assert.equal(health.unknown, 1)
  assert.equal(health.toFix, 3)
})

// ─── What the editor itself says about a scan ────────────────────────────────

const AT_ORIGIN = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1]

/** A scan lined up with its Place (two-point, verified) and where its calibration put it. */
function scan(over: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId: 's1', filename: 's1.glb', status: 'ready', localToWorld: AT_ORIGIN, calibratedLocalToWorld: AT_ORIGIN,
    calibrationMethod: 'two-point-ground', calibrationStatus: 'verified', ...over,
  } as ScanManifest
}

const codes = (findings: CaptureReviewFinding[]) => findings.map((f) => f.code)
const alone = () => ({ scans: [scan()], editPatches: [] as EditPatch[] })
const noObjects = () => []
const answered = (status: number) => `fetch for "x" responded with ${status}: said the server`

test('a 3D file that did not arrive is said, and one that was never made is not', () => {
  const failed = editorScanFindings(scan(), alone(), { loaded: false, error: answered(500) }, noObjects)
  assert.deepEqual(failed.map((f) => [f.code, f.severity]), [['job-load-failed', 'error'], ['object-loading', 'unavailable']])
  // A preview arrived and the full file did not: what is drawn is not all of it.
  assert.deepEqual(codes(editorScanFindings(scan(), alone(), { loaded: true, error: 'Failed to fetch' }, noObjects)), ['job-load-failed', 'object-none'])
  // Never reconstructed (404) or still being made: nothing failed.
  assert.deepEqual(codes(editorScanFindings(scan(), alone(), { loaded: false, error: answered(404) }, noObjects)), ['object-loading'])
  assert.deepEqual(codes(editorScanFindings(scan({ status: 'processing' }), alone(), { loaded: false, error: 'Failed to fetch' }, noObjects)), ['object-loading'])
  assert.deepEqual(codes(editorScanFindings(scan(), alone(), { loaded: true }, noObjects)), ['object-none'])
  // On the checklist it is a problem.
  const health = scanHealth(review([]), failed)
  assert.equal(health.rows.find((row) => row.id === 'processing')?.state, 'problem')
  assert.equal(health.state, 'problem')
})

test('work still on the server is not a pass, and a rescan the server asks for is a problem with its reason', () => {
  const job = (over: Partial<WorldJob>): WorldJob => ({
    jobId: 'j1', worldId: 'w', type: 'colmap-poses', status: 'completed', scanId: 's1', capabilities: [],
    createdAt: '2026-12-12T10:00:00.000Z', updatedAt: '2026-12-12T10:00:00.000Z', ...over,
  })
  const own = (one: ScanManifest, jobs: WorldJob[]) => editorScanFindings(one, { ...alone(), jobs }, { loaded: true }, noObjects)
  const processing = (jobs: WorldJob[]) => scanHealth(review([]), own(scan(), jobs)).rows.find((row) => row.id === 'processing')!.state
  assert.equal(processing([job({})]), 'ok')
  assert.equal(processing([job({}), job({ jobId: 'j2', status: 'queued' })]), 'unknown')
  assert.equal(processing([job({ status: 'processing' })]), 'unknown')
  // An optimise job names the file and no scan, as the server makes it. None listed claims nothing either way.
  const optimise = (status: WorldJob['status'], filename = 's1.glb'): WorldJob => job({ type: 'optimize-scan', scanId: undefined, payload: { filename }, status })
  assert.equal(processing([optimise('processing')]), 'unknown')
  assert.equal(processing([optimise('completed')]), 'ok')
  assert.equal(processing([optimise('processing', 'other.glb'), job({ scanId: 's2', status: 'processing' })]), 'ok')
  assert.deepEqual(codes(own(scan(), [])).filter((code) => code.startsWith('job-')), [])

  const why = 'only 3 camera frame(s). Walk the room again.'
  const skipped = job({ outcome: 'skipped', artifacts: [{ type: 'colmap-poses-skip', label: 'x', metadata: { skippedReason: why } }] })
  const capture = scanHealth(review([]), own(scan({ status: 'needs-rescan' }), [skipped])).rows.find((row) => row.id === 'capture')!
  assert.equal(capture.state, 'problem')
  assert.equal(capture.findings[0]!.suggestion, `Your server asks for this to be scanned again: ${why}`)
  // A summary that already asks is not said twice.
  const asked = scan({ status: 'needs-rescan', qualitySummary: summary({ status: 'needs-rescan' }) })
  assert.ok(!codes(own(asked, [job({})])).includes('quality-server-rescan'))
  // The chip on the closed list says it too, whatever the scanner's own summary said.
  assert.equal(captureVerdict(undefined, 'needs-rescan').label, 'Scan again')
  assert.equal(captureVerdict(summary(), 'needs-rescan').state, 'problem')
  assert.equal(captureVerdict(undefined, 'ready').label, 'Not checked')
})

test('the objects are asked for only once the scan has loaded, and their doubts follow the count', () => {
  const tooEarly = () => { throw new Error('asked before the scan loaded') }
  assert.deepEqual(codes(editorScanFindings(scan(), alone(), undefined, tooEarly)), ['object-loading'])
  assert.deepEqual(codes(editorScanFindings(scan(), alone(), { loaded: false }, tooEarly)), ['object-loading'])
  const doubts = () => [{ findings: [finding('object-unsure', 'warning')] }, { findings: [] }]
  const listed = editorScanFindings(scan(), alone(), { loaded: true }, doubts)
  assert.deepEqual(codes(listed), ['object-listed', 'object-unsure'])
  assert.equal(listed[0]!.suggestion, '2 listed.')
})

test('where a scan sits is said only beside another scan: lined up, placed by hand, or not lined up', () => {
  const sits = (one: ScanManifest, editPatches: EditPatch[] = []) =>
    codes(editorScanFindings(one, { scans: [one, scan({ scanId: 's2' })], editPatches }, { loaded: true }, noObjects))
      .filter((code) => code.startsWith('placement'))
  assert.deepEqual(sits(scan()), ['placement-in-frame'])
  assert.deepEqual(sits(scan({ calibrationMethod: 'known-distance' })), ['placement-not-in-frame'])
  const move = { patchId: 'p1', worldId: 'w', scope: 'scan', scanId: 's1', targetId: 's1.glb', transform: { matrix: MOVED }, createdAt: '' } as EditPatch
  assert.deepEqual(sits(scan({ calibrationMethod: 'known-distance', localToWorld: MOVED }), [move]), ['placement-by-hand'])
  assert.deepEqual(sits(scan({ placementStale: true })), ['placement-in-frame', 'placement-stale'])
  // A scan with no model file has nothing to sit anywhere: no note, and no Move button with it.
  const unplaced = scan({ calibrationMethod: 'known-distance', status: 'needs-rescan' })
  assert.ok(!codes(editorScanFindings(unplaced, { scans: [unplaced, scan({ scanId: 's2' })], editPatches: [] }, { loaded: false, error: answered(404) }, noObjects))
    .some((code) => code.startsWith('placement')))
  // The only scan of its Place has nothing to line up with.
  assert.deepEqual(codes(editorScanFindings(scan({ calibrationMethod: 'known-distance' }), alone(), { loaded: true }, noObjects)), ['object-none'])
})

test('an object of a scan that is not lined up is not compared with another scan\'s', () => {
  const chair = (scanId: string) => ({ id: 'chair_001', scanId, label: 'chair', userLabel: null, position: { x: 0, y: 0.45, z: 0 }, confidence: 0.9 })
  const lined = scan()
  const loose = scan({ scanId: 's2', calibrationMethod: undefined, calibrationStatus: 'uncalibrated' })
  assert.equal(healthObject(chair('s1'), lined, undefined).inPlaceFrame, true)
  assert.equal(healthObject(chair('s2'), loose, undefined).inPlaceFrame, false)
  assert.equal(healthObject(chair('s2'), undefined, undefined).inPlaceFrame, false, 'a scan the world no longer lists')
  // One chair at the same numbers in two scans is listed twice only where both sets of numbers mean the same place.
  const listedTwice = (other: ScanManifest) =>
    findLikelyDuplicates([healthObject(chair('s1'), lined, undefined), healthObject(chair('s2'), other, undefined)]).pairs.length
  assert.equal(listedTwice(scan({ scanId: 's2' })), 1)
  assert.equal(listedTwice(loose), 0)
})

test('what a person named or made is not doubted again, and a guessed place is carried through', () => {
  const item = { id: 'a', scanId: 's1', label: 'chair', userLabel: null, position: { x: 0, y: 0, z: 0 }, confidence: 0.5 }
  const read = healthObject(item, scan(), 'depth')
  assert.deepEqual([read.key, read.label, read.confidence, read.guessed, read.reviewed], ['s1:a', 'chair', 0.5, false, false])
  assert.equal(healthObject(item, scan(), 'fallback').guessed, true)
  const renamed = healthObject({ ...item, userLabel: 'stool' }, scan(), undefined)
  assert.deepEqual([renamed.label, renamed.reviewed], ['stool', true])
  assert.equal(healthObject({ ...item, origin: 'user' }, scan(), undefined).reviewed, true)
})

test('a guessed place a person moved it from is theirs, so it is no longer a thing to check', () => {
  const item = { id: 'a', scanId: 's1', label: 'chair', userLabel: null, position: { x: 0, y: 0, z: 0 }, confidence: 0.9 }
  const moved = healthObject({ ...item, moved: true }, scan(), 'fallback')
  assert.equal(moved.guessed, false)
  assert.deepEqual(objectFindings(moved, {}), [])
  assert.deepEqual(objectFindings(healthObject(item, scan(), 'fallback'), {}).map((f) => f.code), ['object-position-guessed'])
})

test('the lines a thing\'s page shows say remove, the word on its own button', () => {
  const lines = objectFindings({ key: 'a', label: 'chair', scanId: 's1', position: { x: 0, y: 0, z: 0 }, confidence: 0.5 }, { duplicate: true })
    .map((f) => f.suggestion)
  assert.deepEqual(lines, ['It looks like another entry. If both are the same thing, remove one.', 'The model was unsure. Keep it, rename it or remove it.'])
})

test('only a box the runtime measured is compared, and two that share their space are one object', () => {
  const item = (id: string, x: number) => ({ id, scanId: 's1', label: 'table', userLabel: null, position: { x, y: 0.4, z: 0 }, confidence: 0.9 })
  // A table two metres long, listed twice with middles one metre apart: too far for the distance rule.
  const box = (x: number) => ({ min: { x: x - 1, y: 0, z: -0.5 }, max: { x: x + 1, y: 0.8, z: 0.5 } })
  const listed = (first: Parameters<typeof healthObject>[3], second: Parameters<typeof healthObject>[3]) =>
    findLikelyDuplicates([healthObject(item('a', 0), scan(), undefined, first), healthObject(item('b', 1), scan(), undefined, second)]).pairs.map((pair) => pair.why)
  assert.deepEqual(listed(box(0), box(1)), ['overlap'])
  assert.deepEqual(listed(undefined, undefined), [], 'without boxes, a metre apart is two tables')
  assert.deepEqual(['scene-volume', 'scene-mesh', 'bbox-at-distance', 'manual', 'marker', 'placeholder', undefined]
    .map((basis) => hasMeasuredBox({ dimensionsBasis: basis })), [true, true, false, false, false, false, false])
})

test('viewer.ts fills the checklist from these rules, with each scan\'s own load and each node\'s placement', () => {
  // viewer.ts cannot be imported here, so its wiring is read.
  const source = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assert.match(source, /localFindings: scanFindings,/)
  assert.match(source, /function scanFindings\(scan: ScanManifest\): CaptureReviewFinding\[\] \{\n\s*return editorScanFindings\(scan, world, loadedScans\.get\(scan\.scanId\), \(\) => objectDoubts\(scan\.scanId\)\)\n\}/)
  // The object's own box, placed where the node stands. Not the node's bounds: the editor hangs stand-in models under it.
  assert.match(source, /lod\.userData\['boxExtent'\] = \{ min: \{ \.\.\.bounds\.min \}, max: \{ \.\.\.bounds\.max \} \}/)
  assert.match(source, /if \(node && extent && hasMeasuredBox\(node\.userData\)\) \{\n\s*node\.updateWorldMatrix\(true, false\)/)
  // The box's eight corners through the node's matrix, and the floor they cover: a turned object is not its axis bounds.
  assert.match(source, /new THREE\.Vector3\(i & 1 \? max\.x : min\.x, i & 2 \? max\.y : min\.y, i & 4 \? max\.z : min\.z\)\.applyMatrix4\(node\.matrixWorld\)/)
  assert.match(source, /box = \{ min: bounds\.min, max: bounds\.max, outline \}/)
  // A Thing moved in one scan moves its boxes in the others after the list is redrawn, so the checklist is redone.
  assert.match(source, /standMovedThings\(loaded\.root, loaded\.manifest, edits, thing\.thingId\)\n.*\n\s*scheduleScanHealth\(\)/)
  // A person's move of it makes its place theirs (editor_thing_doubts.test.ts reads movedByHand).
  assert.match(source, /return healthObject\(\{ \.\.\.item, moved: movedByHand\(item, edits\) \}, scans\.get\(item\.scanId\), node\?\.userData\['placement'\], box\)/)
  // A unit problem cannot be mended by Fix size, so it offers the same new scan as a capture problem.
  assert.match(source, /\(row\.id === 'capture' \|\| row\.id === 'photos' \|\| row\.id === 'scale'\) && row\.state !== 'unknown'\) \{\n\s*return \{ label: 'Scan again'/)
  // A loading Place asks for a redraw hundreds of times, and each one works through every scan and object.
  assert.match(source, /Math\.max\(0, healthRefreshedAt \+ HEALTH_REDRAW_MS - performance\.now\(\)\)/)
})

test('a box whose corners differ by a rounding error keeps its four-cornered outline', () => {
  // The corners of a box 0.6 by 0.5 m, turned half a turn and tilted by 1e-16: top and bottom differ by one step.
  const corners = [
    [3.3, -1.75], [2.6999999999999997, -1.75], [3.3, -1.75], [2.7, -1.75],
    [3.3, -2.25], [2.7, -2.25], [3.3000000000000003, -2.25], [2.7, -2.25],
  ].map(([u, v]) => ({ u: u!, v: v! }))
  const outline = convexHull(corners).map(({ u, v }) => ({ x: u, z: v }))
  assert.equal(outline.length, 4)
  const box = { min: { x: 2.7, y: 0, z: -2.25 }, max: { x: 3.3, y: 0.75, z: -1.75 }, outline }
  assert.ok(Math.abs(footprintOverlap(box, box) - 1) < 1e-9)
})

test('the consent note every server review carries does not leave Photos unknown; missing frames still do', () => {
  const consent = finding('keyframe-consent-unavailable', 'unavailable')
  const photos = (findings: CaptureReviewFinding[]): string => scanHealth(review(findings), []).rows.find((row) => row.id === 'photos')!.state
  assert.equal(photos([consent]), 'ok')
  assert.equal(photos([consent, finding('keyframes-unavailable', 'unavailable')]), 'unknown')
  assert.equal(photos([consent, finding('keyframes-missing', 'warning')]), 'check')
})
