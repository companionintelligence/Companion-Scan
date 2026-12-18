/**
 * The checklist a scan row opens: what the server's capture review and the editor's own checks found, one row per
 * question, worst first, each with its next step. The review is read when the list is first opened
 * (GET /scans/:filename/capture-review) and kept until the scan's jobs change.
 *
 * Every suggestion may carry data a device, a tool or a person wrote, so it is only ever set as text.
 */
import type { CaptureReview, CaptureReviewFinding } from '../shared/capture-review.ts'
import type { ScanManifest } from '../world/types.ts'
import { icon, type IconName } from '../ui/icons.ts'
import { captureVerdict, objectLines, scanHealth, summaryFindings, type HealthRow, type HealthState, type ScanHealth } from './scan-health.ts'
import { setStatusChip, statusChip } from './status-chip.ts'

export interface HealthAction {
  label: string
  icon: IconName
  run(): void
}

export interface HealthPanelDeps {
  /** The editor's scan with this id as it is now: a save or a revert puts a new one in the world. */
  current(scanId: string): ScanManifest | undefined
  /** The server's capture review of one scan, or null when it cannot be read. */
  readReview(scan: ScanManifest): Promise<CaptureReview | null>
  /** The editor's own findings for this scan: its placement and its objects. */
  localFindings(scan: ScanManifest): CaptureReviewFinding[]
  /** The button a row carries, or null. */
  actionFor(scan: ScanManifest, row: HealthRow): HealthAction | null
  /** What no check here can tell, one sentence each. */
  limits: readonly string[]
}

export const ROW_STATE_WORDS: Readonly<Record<HealthState, string>> = {
  ok: 'Passed',
  check: 'Check',
  problem: 'Problem',
  unknown: 'Not known',
}

const ROW_RANK: Readonly<Record<HealthState, number>> = { problem: 0, check: 1, unknown: 2, ok: 3 }

/** "4 of 5 checks passed · 2 not known": what was judged, and what could not be. Never a percentage. */
export function healthSummaryText(health: ScanHealth): string {
  if (health.evaluated === 0) return 'Nothing could be checked'
  const passed = `${health.passed} of ${health.evaluated} ${health.evaluated === 1 ? 'check' : 'checks'} passed`
  return health.unknown ? `${passed} · ${health.unknown} not known` : passed
}

export function toFixText(count: number): string {
  return count === 0 ? '' : `${count} to check`
}

/** What a row says under its title, each sentence once. A row that passed says only what it looked at. */
export function rowLines(row: HealthRow): string[] {
  if (row.id === 'objects') return objectLines(row.findings)
  const wanted = row.state === 'ok' ? row.findings.filter((finding) => finding.severity === 'info')
    : row.findings.filter((finding) => finding.severity !== 'info')
  return [...new Set(wanted.map((finding) => finding.suggestion).filter(Boolean))]
}

/**
 * The chip on the closed list: the worst of the capture check and the checklist, so "Not checked" never sits beside
 * things to check.
 */
export function summaryChip(
  verdict: ReturnType<typeof captureVerdict>,
  findings: readonly CaptureReviewFinding[],
): { state: HealthState; label: string; detail: string } {
  if (verdict.state === 'problem') return verdict
  // Under a worse label than the capture check's own, its "nothing to fix" would contradict it.
  const detail = verdict.state === 'ok' ? 'Open this to see what needs doing.' : verdict.detail
  if (findings.some((finding) => finding.severity === 'error')) return { state: 'problem', label: 'Has problems', detail }
  if (verdict.state !== 'check' && findings.some((finding) => finding.severity === 'warning')) {
    return { state: 'check', label: 'Needs a look', detail }
  }
  return verdict
}

/** The rows worst first, keeping their own order within a state. */
export function sortedRows(health: ScanHealth): HealthRow[] {
  return [...health.rows].sort((a, b) => ROW_RANK[a.state] - ROW_RANK[b.state])
}

interface Entry {
  scan: ScanManifest
  details: HTMLDetailsElement
  verdict: HTMLElement
  count: HTMLElement
  body: HTMLElement
  /** What the open list last showed, as text, so an unchanged one is not rebuilt. */
  drawn: string
}

export function createScanHealthPanel(deps: HealthPanelDeps) {
  const reviews = new Map<string, Promise<CaptureReview | null>>()
  const read = new Map<string, CaptureReview | null>()
  const entries = new Map<string, Entry>()
  /** Counts the times a scan's jobs changed, so an answer asked for before the last one is not kept. */
  const changes = new Map<string, number>()
  /** Reviews that could not be read: asked for again when the list is next opened, not on every redraw. */
  const failed = new Set<string>()
  /** Counts Place switches: an answer asked for before one belongs to no list here. */
  let places = 0

  function review(scan: ScanManifest): Promise<CaptureReview | null> {
    let pending = reviews.get(scan.filename)
    if (!pending) {
      const asked = changes.get(scan.filename) ?? 0
      const place = places
      const current = (): boolean => place === places && (changes.get(scan.filename) ?? 0) === asked
      pending = deps.readReview(scan).catch(() => null).then((value) => {
        if (!current()) return place === places ? review(scan) : null
        if (value) {
          read.set(scan.filename, value)
        } else {
          // Nothing older may stand in for checks that could not be read.
          read.delete(scan.filename)
          reviews.delete(scan.filename)
          failed.add(scan.filename)
        }
        return value
      })
      reviews.set(scan.filename, pending)
    }
    return pending
  }

  /** The editor's findings and the scanner's own, which the server's review does not carry. */
  const own = (scan: ScanManifest): CaptureReviewFinding[] => [...summaryFindings(scan.qualitySummary), ...deps.localFindings(scan)]

  /** The summary line: the capture verdict, and how many findings ask for something. */
  function paintSummary(entry: Entry): void {
    const local = own(entry.scan)
    const reviewed = read.get(entry.scan.filename)
    // Before the review is read, only the editor's own findings are counted.
    const findings = [...(reviewed?.findings ?? []), ...local]
    const chip = summaryChip(captureVerdict(entry.scan.qualitySummary, entry.scan.status), findings)
    setStatusChip(entry.verdict, chip.state, chip.label, chip.detail)
    const toFix = findings.filter((finding) => finding.severity === 'error' || finding.severity === 'warning').length
    // The list is redrawn often and usually reads the same: nothing is written then.
    const text = toFixText(toFix)
    if (entry.count.textContent !== text) entry.count.textContent = text
    if (entry.count.hidden !== (toFix === 0)) entry.count.hidden = toFix === 0
  }

  function rowElement(doc: Document, scan: ScanManifest, row: HealthRow): HTMLLIElement {
    const item = doc.createElement('li')
    item.className = 'health-row'
    item.setAttribute('data-state', row.state)
    item.setAttribute('data-row', row.id)
    const head = doc.createElement('div')
    head.className = 'health-row-head'
    head.appendChild(statusChip(doc, row.state, ROW_STATE_WORDS[row.state]))
    const title = doc.createElement('span')
    title.className = 'health-row-title'
    title.textContent = row.title
    head.appendChild(title)
    item.appendChild(head)
    const lines = rowLines(row).map((text) => {
      const line = doc.createElement('p')
      line.className = 'health-row-text'
      line.textContent = text
      return line
    })
    // Why something is not known is there to open, not in the way of what needs doing.
    if (row.state === 'unknown' && lines.length > 0) {
      const why = doc.createElement('details')
      why.className = 'health-why'
      const summary = doc.createElement('summary')
      summary.textContent = 'Why'
      why.append(summary, ...lines)
      item.appendChild(why)
    } else {
      item.append(...lines)
    }
    if (row.state === 'ok') return item
    const action = deps.actionFor(scan, row)
    if (action) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.className = 'ed-btn is-line is-small'
      button.innerHTML = icon(action.icon)
      const label = doc.createElement('span')
      label.textContent = action.label
      button.appendChild(label)
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        action.run()
      })
      item.appendChild(button)
    }
    return item
  }

  async function paintBody(entry: Entry): Promise<void> {
    const doc = entry.body.ownerDocument
    if (!read.has(entry.scan.filename) && !failed.has(entry.scan.filename)) {
      entry.drawn = ''
      entry.body.replaceChildren(statusChip(doc, 'busy', 'Checking'))
      await review(entry.scan)
    }
    const health = scanHealth(read.get(entry.scan.filename) ?? null, own(entry.scan))
    // The editor redraws after many things. A list that would read the same is left alone, so what the person
    // opened stays open and their focus stays put.
    const drawn = JSON.stringify([healthSummaryText(health), sortedRows(health).map((row) =>
      [row.id, row.state, rowLines(row), deps.actionFor(entry.scan, row)?.label])])
    if (entry.drawn === drawn) return paintSummary(entry)
    entry.drawn = drawn
    const score = doc.createElement('p')
    score.className = 'scan-health-score'
    score.textContent = healthSummaryText(health)
    const list = doc.createElement('ul')
    list.className = 'health-list'
    for (const row of sortedRows(health)) list.appendChild(rowElement(doc, entry.scan, row))
    const limits = doc.createElement('details')
    limits.className = 'health-limits'
    const summary = doc.createElement('summary')
    summary.textContent = 'What this cannot tell you'
    const notes = doc.createElement('ul')
    for (const text of deps.limits) {
      const note = doc.createElement('li')
      note.textContent = text
      notes.appendChild(note)
    }
    limits.append(summary, notes)
    entry.body.replaceChildren(score, list, limits)
    paintSummary(entry)
  }

  return {
    /** The element for a scan's row. A second call for one scan replaces the first (the list was rebuilt). */
    elementFor(doc: Document, scan: ScanManifest): HTMLDetailsElement {
      const details = doc.createElement('details')
      details.className = 'scan-health'
      details.dataset['scanId'] = scan.scanId
      const summary = doc.createElement('summary')
      const verdict = doc.createElement('span')
      const count = doc.createElement('span')
      count.className = 'scan-health-count'
      summary.append(verdict, count)
      const body = doc.createElement('div')
      body.className = 'scan-health-body'
      details.append(summary, body)
      const entry: Entry = { scan, details, verdict, count, body, drawn: '' }
      entries.set(scan.scanId, entry)
      // Opening the checklist is not choosing the scan.
      details.addEventListener('click', (event) => event.stopPropagation())
      details.addEventListener('toggle', () => {
        if (!details.open) return
        failed.delete(entry.scan.filename)
        void paintBody(entry)
      })
      paintSummary(entry)
      return details
    },

    /** Re-reads the reviews of the scans that changed (a job finished), and redraws what is open. */
    refresh(scan?: ScanManifest): void {
      if (scan) {
        const asked = reviews.has(scan.filename) || read.has(scan.filename) || failed.has(scan.filename)
        changes.set(scan.filename, (changes.get(scan.filename) ?? 0) + 1)
        reviews.delete(scan.filename)
        failed.delete(scan.filename)
        // The old answer stays on screen, counted, until the new one arrives.
        if (asked) void review(scan).then(() => this.refresh())
      }
      for (const entry of entries.values()) {
        if (scan && entry.scan.scanId !== scan.scanId) continue
        entry.scan = scan ?? deps.current(entry.scan.scanId) ?? entry.scan
        paintSummary(entry)
        if (entry.details.open) void paintBody(entry)
      }
    },

    /** Forget every scan: a Place was switched. */
    reset(): void {
      reviews.clear()
      read.clear()
      entries.clear()
      changes.clear()
      failed.clear()
      places++
    },

    /** The worst state each listed scan's capture verdict or findings reach, for the Place summary. */
    stateOf(scan: ScanManifest): HealthState {
      const verdict = captureVerdict(scan.qualitySummary, scan.status).state
      const health = scanHealth(read.get(scan.filename) ?? null, own(scan))
      const states = [verdict, health.state]
      if (states.includes('problem')) return 'problem'
      if (states.includes('check')) return 'check'
      // Without the server's checks nothing is known to have passed: a failed job would be among them.
      if (!read.get(scan.filename)) return 'unknown'
      return states.includes('ok') ? 'ok' : 'unknown'
    },
  }
}

export type ScanHealthPanel = ReturnType<typeof createScanHealthPanel>
