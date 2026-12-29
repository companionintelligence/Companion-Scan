/**
 * Clear location, and the History of a Place's location with a way back to an earlier one (G29), for the
 * Place location panel (./georeference-panel.ts) and the Place on map dialog (./place-georef-map.ts).
 *
 * The routes were there and had no caller (G6, server/world/georef_routes.ts); this is the UI over the client's
 * `clearGeoreference` and `fetchGeoreferenceHistory` (src/world/georef-client.ts):
 *
 *  - **Clear location** asks first, and sends nothing unless the person says yes. The clear names the version the panel or the
 *    dialog read, as a save does (`DELETE /projects/:id/georeference?expectedVersion=`): another person's newer location is never
 *    cleared unseen, it comes back as a conflict and is shown. The record is kept in the Place's history, and the world keeps
 *    its placements and stops saying its scans are on the map (`applyPlaceGeoreference`, server/world/world_origin.ts).
 *  - **History** lists the records the Place held, newest first, with when each was saved, what it said (latitude, longitude, the
 *    TRUE heading, the accuracies) and how it ended. "Go back to this" asks first, then saves that record again as it was, through
 *    the same compare-and-swap PUT a save uses, naming the version the list was read at. Both questions say so when the panel or
 *    the dialog holds numbers that are not saved: after either the Place is read again, which puts them away. A record made for
 *    an earlier alignment of the Place is listed and cannot be restored: the server refuses a record whose `anchorRef` names
 *    another frame, and the list says so before anyone tries. Nothing here can claim more than the record did: it is sent
 *    unchanged, its `registeredAt`, `confirmedAt` and source included.
 *
 * Every request goes through the georeference client, so through the session guard every `/projects` route is behind
 * (server/main.ts, SESSION_GUARDED_PATHS) and the client's no-queue header: offline, a clear or a revert fails at once, loudly.
 * The decisions and words are the pure functions here (tests/unit/node/wp-geo-map-place-georef.test.ts); the DOM code writes
 * text with `textContent` only.
 */
import {
  clearGeoreference,
  fetchGeoreferenceHistory,
  saveGeoreference,
  savedVersionOf,
  type GeoreferenceClearOutcome,
  type GeoreferenceClientEnv,
  type GeoreferenceHistoryReply,
  type GeoreferenceSaveOutcome,
} from '../world/georef-client.ts'
import { georeferenceFrameState, isConfirmedGeoreference, sameGeoreference } from '../world/georef.ts'
import type { GeoreferenceHistoryEntry, Project, ProjectGeoreference } from '../world/types.ts'

/** The Place copy a clear reads: the record it shows and the version it names. */
export type PlaceLocationCopy = Pick<Project, 'georeference' | 'georefVersion'>

// ─── The words ───────────────────────────────────────────────────────────────

export const CLEAR_LOCATION_LABEL = 'Clear location'
export const HISTORY_LABEL = 'History'
export const REVERT_LABEL = 'Go back to this'
export const NOTHING_TO_CLEAR_TEXT = 'This Place has no location to clear.'
export const NO_PLACE_CHOSEN_TEXT = 'Choose a Place first.'
export const CLEARED_MESSAGE = 'Location cleared. The scans stay where they are in the Place and are no longer on the map. History keeps the location.'
export const CLEAR_CONFLICT_TEXT = 'Someone else changed this Place\'s location first, so nothing was cleared. Theirs is shown.'
export const NO_HISTORY_TEXT = 'No earlier locations.'
export const HISTORY_UNREADABLE_TEXT = 'The history could not be read. Check the connection and try again.'
export const EARLIER_ALIGNMENT_ROW_TEXT = 'Made for an earlier alignment of this Place, so it cannot be restored.'
export const CURRENT_ROW_TEXT = 'This is the location the Place has now.'
export const REVERT_CONFLICT_TEXT = 'Someone else changed this Place\'s location first, so nothing was changed. The list shows it now.'

/** What the question before a clear or a revert adds when the panel or the dialog holds numbers that are not saved. */
export const DRAFT_PUT_AWAY_TEXT = 'The numbers you have not saved are put away.'

/** The question before a clear. `draftDiscarded`: the panel holds numbers that are not saved, and the clear puts them away. */
export function clearConfirmText(draftDiscarded = false): string {
  return 'Clear this Place\'s location? Its scans stay where they are in the Place but are no longer on the map. '
    + 'History keeps the location, so it can be restored.'
    + (draftDiscarded ? ` ${DRAFT_PUT_AWAY_TEXT}` : '')
}

/** An ISO time as the panel shows times: "2026-12-01 10:22 UTC". */
export function shownTime(iso: string | null | undefined): string {
  const when = typeof iso === 'string' ? new Date(iso) : null
  return when && !Number.isNaN(when.getTime()) ? `${when.toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'at a time not recorded'
}

/** One record in a line: "51.500700, -0.124600 · heading 75.0° true · ±3.5 m, ±1°". The heading is always said to be true (G31). */
export function recordLine(record: ProjectGeoreference): string {
  const acc = (n: number) => String(Number(n.toPrecision(3)))
  return `${record.origin.lat.toFixed(6)}, ${record.origin.lng.toFixed(6)} · heading ${record.bearingDeg.toFixed(1)}° true`
    + ` · ±${acc(record.origin.accuracyM)} m, ±${acc(record.bearingAccuracyDeg)}°`
}

// ─── Clear ───────────────────────────────────────────────────────────────────

/** What a clear or a revert did, with the words to show. `declined`: the person said no, and nothing was sent. */
export type PlaceLocationActionResult =
  | { status: 'declined' }
  | { status: 'refused'; text: string }
  | { status: 'done'; georefVersion: number; text: string }
  | { status: 'conflict'; current: { georeference: ProjectGeoreference | null; georefVersion: number }; text: string }
  | { status: 'failed'; text: string }

/**
 * Clears the Place's location, after asking. Nothing is sent when there is no Place, no location, or the person says no. The
 * clear names the version of the copy the person is looking at.
 */
export async function clearPlaceLocation(input: {
  projectId: string | null
  place: PlaceLocationCopy | null
  confirm: (text: string) => boolean
  clear: (projectId: string, expectedVersion: number) => Promise<GeoreferenceClearOutcome>
  draftDiscarded?: boolean
}): Promise<PlaceLocationActionResult> {
  const { projectId, place } = input
  if (!projectId || !place) return { status: 'refused', text: NO_PLACE_CHOSEN_TEXT }
  if (!place.georeference) return { status: 'refused', text: NOTHING_TO_CLEAR_TEXT }
  // The question comes before the request: a location is cleared only when a person said yes to it.
  if (!input.confirm(clearConfirmText(input.draftDiscarded === true))) return { status: 'declined' }
  const outcome = await input.clear(projectId, savedVersionOf(place))
  switch (outcome.status) {
    case 'cleared':
      return { status: 'done', georefVersion: outcome.georefVersion, text: outcome.unchanged ? NOTHING_TO_CLEAR_TEXT : CLEARED_MESSAGE }
    case 'conflict':
      return { status: 'conflict', current: outcome.current, text: CLEAR_CONFLICT_TEXT }
    case 'failed':
      return { status: 'failed', text: outcome.reason }
  }
}

// ─── History ─────────────────────────────────────────────────────────────────

export interface PlaceLocationHistoryRow {
  /** The version the record was stored at. */
  georefVersion: number
  georeference: ProjectGeoreference
  /** "Confirmed location, saved 2026-12-01 10:22 UTC" or "Approximate location, saved …". */
  title: string
  /** The record's numbers: {@link recordLine}. */
  line: string
  /** "Replaced 2026-12-03 09:00 UTC" or "Cleared …". */
  ended: string
  restorable: boolean
  /** Why it cannot be restored, or null. */
  note: string | null
}

/** The rows of the History list, newest first, from what `GET /projects/:id/georeference/history` answered. */
export function historyRows(reply: GeoreferenceHistoryReply, frame: { frameId?: unknown } | null | undefined): PlaceLocationHistoryRow[] {
  return [...reply.history].reverse().map((entry: GeoreferenceHistoryEntry) => {
    const record = entry.georeference
    const otherFrame = georeferenceFrameState(record, frame) === 'other-frame'
    const current = reply.georeference !== null && sameGeoreference(record, reply.georeference)
    const note = otherFrame ? EARLIER_ALIGNMENT_ROW_TEXT : current ? CURRENT_ROW_TEXT : null
    return {
      georefVersion: entry.georefVersion,
      georeference: record,
      title: `${isConfirmedGeoreference(record) ? 'Confirmed' : 'Approximate'} location, saved ${shownTime(record.registeredAt)}`,
      line: recordLine(record),
      ended: `${entry.reason === 'cleared' ? 'Cleared' : 'Replaced'} ${shownTime(entry.supersededAt)}`,
      restorable: note === null,
      note,
    }
  })
}

/**
 * The question before going back to a row. `hasLocation`: the Place has a location now, which the list keeps. `draftDiscarded`:
 * the panel or the dialog holds numbers that are not saved, which going back puts away, as a clear does (both read the Place
 * again after it).
 */
export function revertConfirmText(row: Pick<PlaceLocationHistoryRow, 'georeference'>, hasLocation: boolean, draftDiscarded = false): string {
  return `Go back to the location saved ${shownTime(row.georeference.registeredAt)} (${recordLine(row.georeference)})? `
    + 'Scans you have not moved by hand follow it.'
    + (hasLocation ? ' The location the Place has now is kept in History.' : '')
    + (draftDiscarded ? ` ${DRAFT_PUT_AWAY_TEXT}` : '')
}

/**
 * Saves a row's record again, unchanged, after asking: the PUT a save uses, naming `expectedVersion`, the version the list was
 * read at. Nothing is sent for a row that cannot be restored or when the person says no.
 */
export async function revertPlaceLocation(input: {
  projectId: string | null
  row: PlaceLocationHistoryRow
  expectedVersion: number
  hasLocation: boolean
  confirm: (text: string) => boolean
  save: (projectId: string, georeference: ProjectGeoreference, expectedVersion: number) => Promise<GeoreferenceSaveOutcome>
  draftDiscarded?: boolean
}): Promise<PlaceLocationActionResult> {
  const { projectId, row } = input
  if (!projectId) return { status: 'refused', text: NO_PLACE_CHOSEN_TEXT }
  if (!row.restorable) return { status: 'refused', text: row.note ?? 'This location cannot be restored.' }
  if (!input.confirm(revertConfirmText(row, input.hasLocation, input.draftDiscarded === true))) return { status: 'declined' }
  const outcome = await input.save(projectId, row.georeference, input.expectedVersion)
  switch (outcome.status) {
    case 'saved':
      return {
        status: 'done',
        georefVersion: outcome.georefVersion,
        text: outcome.unchanged
          ? 'This is already the Place\'s location.'
          : `Back to the location saved ${shownTime(row.georeference.registeredAt)}. Scans you have not moved by hand follow it.`,
      }
    case 'conflict':
      return { status: 'conflict', current: outcome.current, text: REVERT_CONFLICT_TEXT }
    case 'invalid':
      return { status: 'failed', text: `The server did not take this location back. ${outcome.reasons.join(' ')}` }
    case 'failed':
      return { status: 'failed', text: outcome.reason }
  }
}

// ─── On the page ─────────────────────────────────────────────────────────────

export interface PlaceLocationHistoryHost {
  projectId: () => string | null
  /** The Place copy the panel or the dialog shows: its record decides whether there is anything to clear, and its version is named. */
  place: () => (PlaceLocationCopy & Pick<Project, 'spatialFrame'>) | null
  /** Something else of the panel or the dialog is on its way (a save, a read): the buttons wait for it. */
  busy: () => boolean
  /** Whether the panel holds numbers that are not saved: the question before a clear or a revert says they are put away. */
  hasDraft?: () => boolean
  /** A clear or a revert reached the server (done, or lost to another change): read the Place and the world again. */
  changed: () => void
  say: (text: string, tone: 'plain' | 'error') => void
  /** The question. The browser's `confirm` when absent. */
  confirm?: (text: string) => boolean
  env?: GeoreferenceClientEnv
}

export interface PlaceLocationHistoryElements {
  clear: HTMLButtonElement
  history: HTMLDetailsElement
  list: HTMLElement
  note: HTMLElement
  /**
   * History's own line for what a Go back did, where History is a section of its own (Place settings): the host's line is in
   * another section, which may be closed. Without it, as in the Place on map dialog, that goes to the host's `say` too.
   */
  message?: HTMLElement
}

export interface PlaceLocationHistory {
  /** Brings the buttons up to date with the Place copy and what is on its way. */
  render: () => void
  /** Reads the history again when the list is open. */
  reload: () => Promise<void>
  /** A clear or a revert is on its way. */
  working: () => boolean
}

/** Wires Clear location and History on elements that are already on the page. */
export function mountPlaceLocationHistory(host: PlaceLocationHistoryHost, elements: PlaceLocationHistoryElements): PlaceLocationHistory {
  const { clear, history, list, note, message } = elements
  const doc = list.ownerDocument
  const ask = (text: string) => (host.confirm ?? ((question: string) => globalThis.confirm?.(question) ?? false))(text)
  let working = false
  let reads = 0
  let reply: GeoreferenceHistoryReply | null = null
  /**
   * The Place History's line speaks of and the version the Go back left it at. The line goes when another Place is read, or this
   * one at another version: a save, a clear or a Go back since, here, in the Place on map dialog or by another person.
   */
  let saidFor: { projectId: string | null; georefVersion: number } | null = null
  /** Says what a Go back did under History, where it was pressed, when History has a line of its own. `about`: what it speaks of. */
  const sayHere = (text: string, tone: 'plain' | 'error', about: { projectId: string | null; georefVersion: number } | null = null) => {
    if (!message) return host.say(text, tone)
    message.textContent = text
    message.dataset['tone'] = tone
    message.hidden = text === ''
    saidFor = text === '' ? null : about
    // The line is above the list, which holds up to 20 records: from a row far down it is out of sight until brought up.
    if (text !== '') message.scrollIntoView?.({ block: 'nearest' })
  }

  const render = () => {
    const place = host.place()
    clear.disabled = working || host.busy() || !host.projectId() || !place?.georeference
    for (const button of list.querySelectorAll<HTMLButtonElement>('button[data-version]')) {
      button.disabled = working || host.busy() || button.dataset['restorable'] !== 'true'
    }
  }

  const drawRows = () => {
    const rows = reply ? historyRows(reply, host.place()?.spatialFrame as { frameId?: unknown } | undefined) : []
    list.replaceChildren(...rows.map((row) => {
      const item = doc.createElement('li')
      item.className = 'georef-history-row'
      const title = doc.createElement('div')
      title.className = 'georef-history-title'
      title.textContent = row.title
      const line = doc.createElement('div')
      line.textContent = row.line
      const ended = doc.createElement('div')
      ended.className = 'georef-history-ended'
      ended.textContent = row.note ? `${row.ended}. ${row.note}` : row.ended
      const button = doc.createElement('button')
      button.type = 'button'
      button.textContent = REVERT_LABEL
      button.dataset['version'] = String(row.georefVersion)
      button.dataset['restorable'] = String(row.restorable)
      // It saves: the editor leaves it out for a link that can't change the Place (setMay, ./viewer.ts).
      button.dataset['edit'] = ''
      button.addEventListener('click', () => void revert(row))
      item.append(title, line, ended, button)
      return item
    }))
    note.textContent = reply === null ? '' : rows.length === 0 ? NO_HISTORY_TEXT : ''
    note.hidden = note.textContent === ''
    render()
  }

  const reload = async () => {
    const projectId = host.projectId()
    if (!history.open || !projectId) return
    const mine = ++reads
    if (saidFor !== null && saidFor.projectId !== projectId) sayHere('', 'plain')
    note.textContent = 'Reading…'
    note.hidden = false
    const read = await fetchGeoreferenceHistory(projectId, host.env)
    if (mine !== reads) return
    reply = read
    // The Place moved on after the Go back the line speaks of, so what it says is out of date.
    if (read && saidFor !== null && read.georefVersion !== saidFor.georefVersion) sayHere('', 'plain')
    if (!read) {
      list.replaceChildren()
      note.textContent = HISTORY_UNREADABLE_TEXT
      note.hidden = false
      render()
      return
    }
    drawRows()
  }

  const finish = (result: PlaceLocationActionResult, say: (text: string, tone: 'plain' | 'error') => void = host.say) => {
    working = false
    if (result.status === 'declined') {
      render()
      return
    }
    say(result.text, result.status === 'done' ? 'plain' : 'error')
    if (result.status === 'done' || result.status === 'conflict') host.changed()
    render()
    void reload()
  }

  const revert = async (row: PlaceLocationHistoryRow) => {
    if (working || host.busy() || !reply) return
    working = true
    if (message) sayHere('', 'plain')
    render()
    // The Place this Go back is for and the version it names. The line said when the answer comes speaks of them, even when
    // another Place is open by then.
    const forPlace = host.projectId()
    const readAt = reply.georefVersion
    const result = await revertPlaceLocation({
      projectId: forPlace,
      row,
      expectedVersion: readAt,
      hasLocation: reply.georeference !== null,
      confirm: ask,
      save: (projectId, georeference, expectedVersion) => saveGeoreference(projectId, georeference, expectedVersion, host.env),
      draftDiscarded: host.hasDraft?.() === true,
    })
    // The host's line said what an earlier save or clear did. Once the Place has moved, or been read again, it is out of date.
    if (message && (result.status === 'done' || result.status === 'conflict')) host.say('', 'plain')
    finish(result, (text, tone) => sayHere(text, tone, {
      projectId: forPlace,
      georefVersion: result.status === 'done' ? result.georefVersion : result.status === 'conflict' ? result.current.georefVersion : readAt,
    }))
  }

  clear.textContent = CLEAR_LOCATION_LABEL
  clear.addEventListener('click', async () => {
    if (working || host.busy()) return
    working = true
    // Clear says what it did beside it, above: a line under History about an earlier Go back is out of date.
    if (message) sayHere('', 'plain')
    render()
    finish(await clearPlaceLocation({
      projectId: host.projectId(),
      place: host.place(),
      confirm: ask,
      clear: (projectId, expectedVersion) => clearGeoreference(projectId, expectedVersion, host.env),
      draftDiscarded: host.hasDraft?.() === true,
    }))
  })
  history.addEventListener('toggle', () => {
    if (history.open) void reload()
  })
  render()
  return { render, reload, working: () => working }
}
