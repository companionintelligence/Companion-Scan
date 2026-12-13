/**
 * The checklist a scan row opens (src/viewer/scan-health-panel.ts, with status-chip.ts): when the server's review is
 * read, what each row shows, and that nothing reads as passed on evidence that is not there.
 *
 * The reviews are built by the server's own `reviewCapture`, so the rows are the ones a server would send. The DOM is
 * a stand-in with real event propagation (./support/fake-event-dom.ts); layout and styling are a browser's.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scan_health_panel.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewCapture, type CaptureReview, type CaptureReviewFinding, type CaptureReviewInput } from '../../../src/shared/capture-review.ts'
import {
  createScanHealthPanel,
  healthSummaryText,
  sortedRows,
  toFixText,
  type HealthAction,
} from '../../../src/viewer/scan-health-panel.ts'
import { scanHealth } from '../../../src/viewer/scan-health.ts'
import type { ScanManifest, ScanQualitySummary } from '../../../src/world/types.ts'
import { FakeWindow, type FakeElement } from './support/fake-event-dom.ts'

// ─── Scans, reviews and a page ───────────────────────────────────────────────

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function quality(over: Partial<ScanQualitySummary> = {}): ScanQualitySummary {
  return {
    coverageScore: 0.82, lowLightFrames: 0, driftEvents: 0, limitedMs: 0, reflectiveWarnings: 0, missingAreas: 0,
    trackingLost: false, status: 'ready', recommendations: [], guidanceCodes: [], ...over,
  } as ScanQualitySummary
}

/** `summary` null: the scan came with no capture check. (`undefined` would take the default.) */
function scanOf(id: string, summary: ScanQualitySummary | null = quality()): ScanManifest {
  return { scanId: id, filename: `${id}.glb`, name: id, qualitySummary: summary ?? undefined } as unknown as ScanManifest
}

/** A healthy live scan in metres with its frames on the server and no reconstruction run yet. */
function serverReview(over: Partial<CaptureReviewInput> = {}): CaptureReview {
  return reviewCapture({
    qualitySummary: { state: 'read', value: quality() },
    colmap: { state: 'missing' },
    lingbot: { state: 'missing' },
    splat: { state: 'missing' },
    scale: { scaleKind: 'metric' },
    keyframes: { state: 'present', sessionId: 'session-1', count: 120 },
    jobs: { jobs: [], complete: true },
    ...over,
  })
}

const failedJob: CaptureReviewInput['jobs'] = {
  complete: true,
  jobs: [{ jobId: 'job-1', type: 'splat-train', status: 'failed', error: 'out of memory', createdAt: '2026-12-01T00:00:00.000Z', payload: {}, artifacts: [] }],
}

const finding = (code: string, severity: CaptureReviewFinding['severity'], suggestion = `${code} suggestion`): CaptureReviewFinding =>
  ({ code, severity, evidence: {}, suggestion })

const LIMITS = ['No check here measures accuracy.', 'A wall that was never seen is not listed.']

function page(options: { actionFor?: (row: { id: string }) => HealthAction | null, current?: (scanId: string) => ScanManifest | undefined } = {}) {
  const doc = new FakeWindow().document
  const reads: Array<{ scan: ScanManifest; answer(review: CaptureReview | null): Promise<void>; fail(): Promise<void> }> = []
  const local = new Map<string, CaptureReviewFinding[]>()
  const panel = createScanHealthPanel({
    readReview: (scan) => new Promise((resolve, reject) => {
      reads.push({
        scan,
        answer: async (review) => { resolve(review); await settle() },
        fail: async () => { reject(new Error('offline')); await settle() },
      })
    }),
    localFindings: (scan) => local.get(scan.scanId) ?? [],
    current: (scanId) => options.current?.(scanId),
    actionFor: (_scan, row) => options.actionFor?.(row) ?? null,
    limits: LIMITS,
  })

  /** A scan's row in the list, with its checklist, as the editor would place it. */
  function list(scan: ScanManifest) {
    const row = doc.createElement('div')
    doc.body.appendChild(row)
    const chosen = { times: 0 }
    row.addEventListener('click', () => { chosen.times++ })
    const details = panel.elementFor(doc as unknown as Document, scan) as unknown as FakeElement
    row.appendChild(details)
    const [summary, body] = details.children as [FakeElement, FakeElement]
    const [chip, count] = summary.children as [FakeElement, FakeElement]
    const rows = (): FakeElement[] => details.byClass('health-row')
    return {
      details, summary, body, chip, count, chosen, rows,
      /** Press the summary line: opens a closed list and closes an open one. */
      toggle: (): void => summary.click(),
      states: (): string[] => rows().map((item) => `${item.getAttribute('data-row')}:${item.getAttribute('data-state')}`),
      row: (id: string): FakeElement => rows().find((item) => item.getAttribute('data-row') === id)!,
      words: (id: string): string => rows().find((item) => item.getAttribute('data-row') === id)!.byClass('status-chip-label')[0]!.textContent,
      lines: (id: string): string[] => rows().find((item) => item.getAttribute('data-row') === id)!.byClass('health-row-text').map((line) => line.textContent),
      score: (): string => details.byClass('scan-health-score')[0]!.textContent,
    }
  }

  return { doc, panel, reads, local, list }
}

// ─── The summary line ────────────────────────────────────────────────────────

test('a closed list shows the capture verdict and what the editor itself found, without reading the review', () => {
  const view = page()
  view.local.set('a', [finding('object-duplicate', 'warning'), finding('placement-rejected', 'error'), finding('object-not-linked', 'info')])
  const a = view.list(scanOf('a', quality({ status: 'needs-review', recommendations: ['Light the room.'] })))
  assert.equal(a.details.className, 'scan-health')
  assert.equal(a.details.dataset['scanId'], 'a')
  // The worst of the two: an error the editor found outranks the capture check's "look again".
  assert.equal(a.chip.getAttribute('data-tone'), 'problem')
  assert.equal(a.chip.byClass('status-chip-label')[0]!.textContent, 'Has problems')
  assert.match(a.chip.getAttribute('title')!, /^Light the room\./)
  assert.equal(a.chip.byClass('status-chip-icon')[0]!.getAttribute('aria-hidden'), 'true')
  assert.equal(a.count.textContent, '2 to check', 'an info finding asks for nothing')
  assert.equal(a.count.hidden, false)

  const b = view.list(scanOf('b'))
  assert.equal(b.count.hidden, true)
  assert.equal(view.reads.length, 0, 'nothing is read until a list is opened')
})

test('a redraw reads the scan as the editor has it now, such as after a move is saved', () => {
  let now = scanOf('a', quality({ status: 'needs-review', recommendations: ['Light the room.'] }))
  const view = page({ current: () => now })
  const a = view.list(now)
  assert.equal(a.chip.getAttribute('data-tone'), 'check')
  // The editor's world holds a new scan after a save: the list built for the old one must not keep saying it.
  now = scanOf('a')
  view.panel.refresh()
  assert.equal(a.chip.getAttribute('data-tone'), 'ok')
})

// ─── The open list ───────────────────────────────────────────────────────────

test('opening reads the review once and lists the checks worst first, each with its words and next step', async () => {
  const view = page()
  view.local.set('a', [
    finding('object-duplicate', 'warning', 'Keep one.'),
    finding('object-unsure', 'warning', 'Keep it.'),
    finding('object-not-linked', 'info', 'Run Understand.'),
  ])
  const a = view.list(scanOf('a'))
  a.toggle()
  assert.equal(a.body.byClass('status-chip')[0]!.getAttribute('data-tone'), 'busy')
  assert.equal(a.body.textContent, 'Checking')
  await view.reads[0]!.answer(serverReview({ jobs: failedJob }))

  assert.deepEqual(a.states(), [
    'processing:problem', 'objects:check', 'reconstruction:unknown', 'capture:ok', 'scale:ok', 'photos:ok',
  ])
  assert.deepEqual(['processing', 'objects', 'photos', 'capture'].map((id) => a.words(id)), ['Problem', 'Check', 'Passed', 'Passed'])
  assert.equal(a.score(), '3 of 5 checks passed · 1 not known')
  assert.deepEqual(a.lines('objects'), [
    '1 entry looks listed twice. Keep one, or both.',
    'The model was unsure of 1 object. Keep it, rename it or hide it.',
    '1 object is not linked across scans yet.',
  ], 'each kind of doubt once, with its count')
  assert.match(a.lines('processing')[0]!, /splat-train job failed/)
  assert.deepEqual(a.lines('capture'), [])
  assert.equal(a.row('capture').findAll((element) => element.tagName === 'BUTTON').length, 0)
  assert.deepEqual(a.body.byClass('health-limits')[0]!.findAll((element) => element.tagName === 'LI').map((item) => item.textContent), LIMITS)
  assert.equal(a.count.textContent, '3 to check', 'the failed job and the two object findings')

  a.toggle()
  a.toggle()
  await settle()
  assert.equal(view.reads.length, 1)
  assert.equal(a.rows().length, 6)
})

test('what a device or a tool wrote is only ever set as text', async () => {
  const written = '<img src=x onerror=alert(1)>'
  const view = page()
  const a = view.list(scanOf('a', quality({ status: 'needs-review', recommendations: [written] })))
  a.toggle()
  await view.reads[0]!.answer(serverReview({ colmap: { state: 'read', value: { status: 'error', remediation: written } } }))
  assert.deepEqual(a.lines('reconstruction').filter((line) => line === written), [written])
  assert.ok(view.doc.markupWritten.length > 0, 'the icons are markup')
  assert.deepEqual(view.doc.markupWritten.filter((markup) => markup.includes('onerror')), [])
})

test('when the review cannot be read the server checks are Not known, and none is called passed', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(null)
  assert.deepEqual(a.states(), ['capture:unknown', 'scale:unknown', 'photos:unknown', 'reconstruction:unknown', 'processing:unknown'])
  assert.equal(a.score(), 'Nothing could be checked')
  assert.equal(a.count.hidden, true)
})

test('a row\'s button runs its step, and neither it nor opening the list chooses the scan', async () => {
  const runs: string[] = []
  const view = page({ actionFor: (row) => (row.id === 'objects' ? { label: 'Link objects', icon: 'link', run: () => runs.push(row.id) } : null) })
  view.local.set('a', [finding('object-duplicate', 'warning')])
  const a = view.list(scanOf('a'))
  a.toggle()
  assert.equal(a.details.open, true)
  await view.reads[0]!.answer(serverReview())
  const button = a.row('objects').byClass('health-action')[0]!
  assert.equal(button.type, 'button')
  assert.equal(button.textContent, 'Link objects')
  button.click()
  assert.deepEqual(runs, ['objects'])
  assert.equal(a.chosen.times, 0)
})

// ─── Reading again ───────────────────────────────────────────────────────────

test('refresh reads a changed scan again and redraws its open list, leaving the others', async () => {
  const view = page()
  const scanA = scanOf('a')
  const a = view.list(scanA)
  const b = view.list(scanOf('b'))
  a.toggle()
  b.toggle()
  await view.reads[0]!.answer(serverReview())
  await view.reads[1]!.answer(serverReview())
  view.panel.refresh(scanA)
  assert.equal(view.reads.length, 3)
  assert.equal(view.reads[2]!.scan.scanId, 'a')
  await view.reads[2]!.answer(serverReview({ jobs: failedJob }))
  assert.equal(a.states()[0], 'processing:problem')
  assert.equal(a.count.textContent, '1 to check')
  assert.ok(!b.states().includes('processing:problem'))
})

test('after a Place switch every review is read again', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(serverReview())
  view.panel.reset()
  view.list(scanOf('a')).toggle()
  assert.equal(view.reads.length, 2)
})

// ─── The Place summary and the words ─────────────────────────────────────────

test('the Place summary takes the worst of the capture verdict and the findings', async () => {
  const view = page()
  assert.equal(view.panel.stateOf(scanOf('a', quality({ status: 'needs-rescan' }))), 'problem')
  assert.equal(view.panel.stateOf(scanOf('b', quality({ status: 'needs-review' }))), 'check')
  view.local.set('c', [finding('placement-rejected', 'error')])
  assert.equal(view.panel.stateOf(scanOf('c')), 'problem')
  assert.equal(view.panel.stateOf(scanOf('d', null)), 'unknown')

  const e = view.list(scanOf('e'))
  e.toggle()
  await view.reads[0]!.answer(serverReview())
  assert.equal(view.panel.stateOf(scanOf('e')), 'ok')
  view.panel.refresh(scanOf('e'))
  await view.reads[1]!.answer(serverReview({ jobs: failedJob }))
  assert.equal(view.panel.stateOf(scanOf('e')), 'problem')
})

test('the words count what was judged and what could not be, never a percentage', () => {
  const health = scanHealth(serverReview({ jobs: failedJob }), [])
  assert.equal(healthSummaryText(health), '3 of 4 checks passed · 1 not known')
  assert.equal(healthSummaryText({ ...health, passed: 1, evaluated: 1, unknown: 0 }), '1 of 1 check passed')
  assert.equal(healthSummaryText(scanHealth(null, [])), 'Nothing could be checked')
  assert.equal(toFixText(0), '')
  assert.equal(toFixText(3), '3 to check')
  assert.deepEqual(sortedRows(health).map((row) => row.id), ['processing', 'reconstruction', 'capture', 'scale', 'photos'])
  assert.equal(health.rows[0]!.id, 'capture', 'sorting leaves the checklist as it was')
})

// ─── Faults found and fixed ──────────────────────────────────────────────────

test('an answer asked for before the jobs changed does not replace the newer one', async () => {
  const view = page()
  const scan = scanOf('a')
  const a = view.list(scan)
  a.toggle()
  view.panel.refresh(scan)
  await view.reads[1]!.answer(serverReview({ jobs: failedJob }))
  assert.ok(a.states().includes('processing:problem'))
  await view.reads[0]!.answer(serverReview())
  assert.ok(a.states().includes('processing:problem'), 'the slow earlier answer put the failed job back to Passed')
})

test('an answer that arrives after the jobs changed is not kept for the next open', async () => {
  const view = page()
  const scan = scanOf('a')
  const a = view.list(scan)
  a.toggle()
  a.toggle()
  view.panel.refresh(scan)
  await view.reads[0]!.answer(serverReview())
  a.toggle()
  assert.equal(view.reads.length, 2, 'the answer from before the change is shown as current')
})

test('a review that could not be read is asked for again on the next open', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.fail()
  a.toggle()
  a.toggle()
  await settle()
  assert.equal(view.reads.length, 2)
})

test('a scan whose review was never read is not ok in the Place summary', () => {
  const view = page()
  assert.equal(view.panel.stateOf(scanOf('a')), 'unknown', 'a failed job would be in the review that was not read')
})

test('a closed list keeps its count when the scan\'s jobs change', async () => {
  const view = page()
  const scan = scanOf('a')
  const a = view.list(scan)
  a.toggle()
  await view.reads[0]!.answer(serverReview({ jobs: failedJob }))
  assert.equal(a.count.textContent, '1 to check')
  a.toggle()
  view.panel.refresh(scan)
  for (const read of view.reads.slice(1)) await read.answer(serverReview({ jobs: failedJob }))
  assert.equal(a.count.textContent, '1 to check', 'the count went, though the failed job is still there')
  assert.equal(a.count.hidden, false)
})

test('the Capture row agrees with the verdict above it when tracking jumped', async () => {
  const view = page()
  const summary = quality({ frameShifts: 2 })
  const a = view.list(scanOf('a', summary))
  assert.equal(a.chip.getAttribute('data-tone'), 'check')
  a.toggle()
  await view.reads[0]!.answer(serverReview({ qualitySummary: { state: 'read', value: summary } }))
  assert.equal(a.words('capture'), 'Check', 'the row says Passed, and only a hover title says why the scan needs checking')
})

/** Presses the first element of one kind inside `within`. */
const press = (within: FakeElement, tagName: string): void => within.findAll((element) => element.tagName === tagName)[0]!.click()

test('a failed read is not asked again on every redraw', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.fail()
  view.panel.refresh()
  view.panel.refresh()
  await settle()
  assert.equal(view.reads.length, 1, 'only opening the list asks again: the editor redraws after every selection')
  assert.equal(a.states()[0], 'capture:unknown')
})

test('why a check is not known is there to open, without redrawing the list or choosing the scan', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(serverReview())
  const why = a.row('reconstruction').byClass('health-why')[0]!
  assert.equal(why.open, false)
  assert.equal(why.byClass('health-row-text').length, 3, 'one for each reconstruction that was not run')
  press(why, 'SUMMARY')
  await settle()
  assert.equal(why.open, true)
  assert.equal(a.row('reconstruction').byClass('health-why')[0], why)
  assert.equal(a.chosen.times, 0)
})

// ─── Regressions ─────────────────────────────────────────────────────────────

test('a re-read that fails does not leave the old checks standing', async () => {
  const view = page()
  const scan = scanOf('a')
  const a = view.list(scan)
  a.toggle()
  await view.reads[0]!.answer(serverReview())
  view.panel.refresh(scan) // a job finished, perhaps badly
  await view.reads[1]!.fail()
  assert.equal(a.words('processing'), 'Not known', 'a check from before the job ended is still shown as passed')
  assert.equal(view.panel.stateOf(scan), 'unknown')
  a.toggle()
  a.toggle()
  await settle()
  assert.equal(view.reads.length, 3, 'and opening the list again does not ask')
})

test('an answer of null, "cannot be read", is asked for again on the next open', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(null)
  a.toggle()
  a.toggle()
  await settle()
  assert.equal(view.reads.length, 2)
})

test('an answer asked for before a Place switch is not kept', async () => {
  const view = page()
  view.list(scanOf('a')).toggle()
  view.panel.reset()
  await view.reads[0]!.answer(serverReview())
  view.list(scanOf('a')).toggle()
  await settle()
  assert.equal(view.reads.length, 2, 'reset() forgets every scan, yet the old answer is used')
})

test('a redraw leaves what was opened open', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(serverReview())
  const why = (): FakeElement => a.row('reconstruction').byClass('health-why')[0]!
  const limits = (): FakeElement => a.details.byClass('health-limits')[0]!
  press(why(), 'SUMMARY')
  press(limits(), 'SUMMARY')
  view.panel.refresh() // the editor does this after a selection, an edit or a load status
  await settle()
  assert.deepEqual([why().open, limits().open], [true, true], 'both shut while they were being read')
})

test('a redraw leaves the keyboard focus on the button that had it', async () => {
  const view = page({ actionFor: (row) => (row.id === 'objects' ? { label: 'Check next', icon: 'target', run: () => {} } : null) })
  view.local.set('a', [finding('object-duplicate', 'warning')])
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(serverReview())
  const button = (): FakeElement => a.row('objects').byClass('health-action')[0]!
  button().click() // "Check next" selects an object, and a selection redraws
  view.panel.refresh()
  await settle()
  assert.ok(view.doc.activeElement === button(), 'focus fell to the page, so the next Enter goes nowhere')
})

test('a chip that says Has problems does not give "nothing to fix" as its reason', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(serverReview({ jobs: failedJob }))
  assert.equal(a.chip.getAttribute('data-tone'), 'problem')
  assert.doesNotMatch(a.chip.getAttribute('title')!, /nothing to fix/)
})

// Not reached through the server's route today: it records no consent, so it never sends this note.
test('a note beside missing evidence does not make a row Passed', async () => {
  const view = page()
  const a = view.list(scanOf('a'))
  a.toggle()
  await view.reads[0]!.answer(serverReview({ keyframes: { state: 'no-session' }, keyframeConsent: 'unset' }))
  assert.equal(a.words('photos'), 'Not known', 'there are no frames to count, and the reason is hidden too')
})

test('a redraw that changes nothing leaves the closed list as it is, so a Place loading hundreds of things costs no repaints', () => {
  const view = page()
  view.local.set('a', [finding('object-duplicate', 'warning')])
  const scan = scanOf('a', quality())
  const a = view.list(scan)
  const painted = a.chip.byClass('status-chip-label')[0]!
  view.panel.refresh()
  assert.equal(a.chip.byClass('status-chip-label')[0], painted, 'the same element: nothing was written')
  view.local.set('a', [finding('placement-rejected', 'error')])
  view.panel.refresh()
  assert.notEqual(a.chip.byClass('status-chip-label')[0], painted)
  assert.equal(a.chip.byClass('status-chip-label')[0]!.textContent, 'Has problems')
})
