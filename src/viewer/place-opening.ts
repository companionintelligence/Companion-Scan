/**
 * A place opening in the editor (docs/factory/31-editor-opening/0001). The view says what is opening, in the phone app's words,
 * and ticks off each room as its first file is drawn. Until every room is in or has failed, nothing else speaks over it: the
 * page is `is-opening` (public/styles/app.css), search can't be used and the tools wait.
 *
 * A room is in when each of its scans has been drawn or has failed and one of them was drawn. It didn't open when every one
 * of its scans failed. The editor says when a scan is drawn (its preview, else its full file) and when one fails; this keeps
 * count and draws the words in `#loading-overlay`, which viewer.html holds with the spinner alone for the first paint.
 */
import { h, iconEl } from '../ui/fp/dom.ts'
import { openingNamed, openingPlace, roomsIn, STILL_OPENING } from '../ui/fp/view-copy.ts'

export interface OpeningRoom {
  id: string
  name: string
  scanIds: readonly string[]
}

/** Where a room has got to: on its way, drawn, or none of its scans arrived. */
export type RoomOpening = 'waiting' | 'in' | 'out'
/** Where a scan has got to: drawn, failed, or it has no file to draw yet (it is still being built). */
type ScanOpening = 'in' | 'out' | 'none'

/** Up to this many rooms the view names each one. A bigger place is counted in. */
export const MOST_CHIPS = 8
/** How long a place opens before the view says it is still opening, in ms. The phone app waits as long. */
export const STILL_AFTER_MS = 10_000

/** A room's state from its scans'. A scan with nothing built yet isn't opening: its row says what it waits for. */
export function roomOpening(room: OpeningRoom, scans: ReadonlyMap<string, ScanOpening>): RoomOpening {
  const states = room.scanIds.map((id) => scans.get(id)).filter((state) => state !== 'none')
  if (states.length === 0) return 'in'
  if (states.some((state) => state === undefined)) return 'waiting'
  return states.includes('in') ? 'in' : 'out'
}

export interface PlaceOpening {
  /** True from start() to end(). */
  readonly opening: boolean
  /** The view says the place is opening: the spinner alone until it is named, as before its record is in. */
  start(place: string | null): void
  /** The place's record is in: its name and its rooms that have scans. */
  rooms(place: string, rooms: readonly OpeningRoom[]): void
  /** A scan has been drawn. */
  scanIn(scanId: string): void
  /** A scan failed before anything of it was drawn, with what its file got back. */
  scanOut(scanId: string, why: string): void
  /** A scan has no file to draw yet: it is still being built. A room with nothing else isn't opening and isn't counted. */
  scanNone(scanId: string): void
  /** A scan that came after the place opened has been drawn: its room is in, one that didn't open as well. */
  joined(scanId: string, room: OpeningRoom): void
  /** These scans are asked for again: their rooms wait once more. */
  again(scanIds: readonly string[]): void
  /** Where a room has got to. A room not opening (no scan, or another place's) is in. */
  of(roomId: string): RoomOpening
  /** The rooms that didn't open, each with what its first scan's file got back. */
  out(): Array<{ room: OpeningRoom, why: string }>
  /** Every room opening in 3D: the record's rooms with a scan, but for those with nothing built yet. */
  all(): readonly OpeningRoom[]
  /** The view opens, or the place couldn't be read: the words go and search and the tools come on. */
  end(): void
}

type Timers = Pick<Window, 'setTimeout' | 'clearTimeout'>

/** `changed` hears that a room came in, failed or is asked for again, after start() and after end() alike. */
export function createPlaceOpening(changed: () => void, doc: Document = document, timers: Timers = window): PlaceOpening {
  const at = <T extends HTMLElement = HTMLElement>(id: string): T | null => doc.getElementById(id) as T | null
  let place: string | null = null
  let rooms: readonly OpeningRoom[] = []
  const scans = new Map<string, ScanOpening>()
  /** The rooms the view counts: one whose every scan has nothing built yet has nothing to open. */
  const opens = (): OpeningRoom[] => rooms.filter((room) => !room.scanIds.every((id) => scans.get(id) === 'none'))
  const why = new Map<string, string>()
  let opening = false
  let still = false
  let timer: ReturnType<Window['setTimeout']> | null = null

  const stopTimer = (): void => {
    if (timer !== null) timers.clearTimeout(timer)
    timer = null
  }
  /** Search and the tools are there, dimmed, while the place opens (app.css). */
  const controls = (waiting: boolean): void => {
    doc.body.classList.toggle('is-opening', waiting)
    const field = at<HTMLInputElement>('find-thing')
    if (field) field.disabled = waiting
    // The list of rooms can be read while they come in, so the button that brings it up on a phone stays on.
    for (const tool of Array.from(at('tool-dock')?.children ?? [])) if (tool.id !== 'sidebar-reopen-tab') tool.toggleAttribute('inert', waiting)
  }
  const draw = (): void => {
    if (!opening) return
    const line = at('loading-text')
    // Its rooms are counted once its record has listed them.
    const counted = opens()
    const words = place === null ? '' : counted.length > 0 ? openingPlace(place, counted.length, null) : openingNamed(place)
    // A live region: the same words written again would be said again.
    if (line && line.textContent !== words) line.textContent = words
    const list = at('opening-rooms')
    if (list) {
      const states = counted.map((room) => roomOpening(room, scans))
      list.hidden = counted.length === 0
      if (counted.length > MOST_CHIPS) {
        list.replaceChildren(h(doc, 'li', 'ed-room-chip is-count', {}, [roomsIn(states.filter((state) => state !== 'waiting').length, counted.length)]))
      } else {
        list.replaceChildren(...counted.map((room, index) => {
          const state = states[index]
          const mark = state === 'in' ? iconEl(doc, 'check', 14) : state === 'out' ? iconEl(doc, 'circle-alert', 14) : null
          return h(doc, 'li', `ed-room-chip${state === 'waiting' ? '' : ` is-${state}`}`, { 'data-room': room.id }, [mark, room.name])
        }))
      }
    }
    const stillLine = at('opening-still')
    if (stillLine) {
      stillLine.hidden = !still
      stillLine.textContent = still ? STILL_OPENING : ''
    }
  }
  const settled = (): void => {
    draw()
    changed()
  }

  return {
    get opening() { return opening },
    start(named) {
      place = named
      rooms = []
      scans.clear()
      why.clear()
      opening = true
      still = false
      stopTimer()
      timer = timers.setTimeout(() => {
        timer = null
        still = true
        draw()
      }, STILL_AFTER_MS)
      controls(true)
      at('loading-overlay')?.classList.add('visible')
      draw()
    },
    rooms(named, list) {
      place = named
      rooms = list
      draw()
    },
    scanIn(scanId) {
      scans.set(scanId, 'in')
      why.delete(scanId)
      settled()
    },
    scanOut(scanId, words) {
      // A scan already drawn stays drawn: its full file failing leaves its preview in the view.
      if (scans.get(scanId) === 'in') return
      scans.set(scanId, 'out')
      why.set(scanId, words)
      settled()
    },
    scanNone(scanId) {
      if (scans.get(scanId) === 'in') return
      scans.set(scanId, 'none')
      why.delete(scanId)
      settled()
    },
    joined(scanId, room) {
      const known = rooms.find((one) => one.id === room.id)
      if (!known) rooms = [...rooms, { ...room, scanIds: [scanId] }]
      else if (!known.scanIds.includes(scanId)) rooms = rooms.map((one) => (one === known ? { ...one, scanIds: [...one.scanIds, scanId] } : one))
      scans.set(scanId, 'in')
      why.delete(scanId)
      settled()
    },
    again(scanIds) {
      for (const id of scanIds) {
        scans.delete(id)
        why.delete(id)
      }
      settled()
    },
    of(roomId) {
      const room = rooms.find((one) => one.id === roomId)
      return room ? roomOpening(room, scans) : 'in'
    },
    out() {
      return opens()
        .filter((room) => roomOpening(room, scans) === 'out')
        .map((room) => ({ room, why: room.scanIds.map((id) => why.get(id)).find((words) => words !== undefined) ?? '' }))
    },
    all: opens,
    end() {
      stopTimer()
      still = false
      opening = false
      controls(false)
      at('loading-overlay')?.classList.remove('visible')
      const stillLine = at('opening-still')
      if (stillLine) stillLine.hidden = true
    },
  }
}
