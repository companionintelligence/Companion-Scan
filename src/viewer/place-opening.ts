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

/** Up to this many rooms the view names each one. A bigger place is counted in. */
export const MOST_CHIPS = 8
/** How long a place opens before the view says it is still opening, in ms. The phone app waits as long. */
export const STILL_AFTER_MS = 10_000

/** A room's state from its scans'. */
export function roomOpening(room: OpeningRoom, scans: ReadonlyMap<string, 'in' | 'out'>): RoomOpening {
  const states = room.scanIds.map((id) => scans.get(id))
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
  /** These scans are asked for again: their rooms wait once more. */
  again(scanIds: readonly string[]): void
  /** Where a room has got to. A room not opening (no scan, or another place's) is in. */
  of(roomId: string): RoomOpening
  /** The rooms that didn't open, each with what its first scan's file got back. */
  out(): Array<{ room: OpeningRoom, why: string }>
  /** Every room with a scan, as the record listed them. */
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
  const scans = new Map<string, 'in' | 'out'>()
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
    at('tool-dock')?.toggleAttribute('inert', waiting)
  }
  const draw = (): void => {
    if (!opening) return
    const line = at('loading-text')
    // Its rooms are counted once its record has listed them.
    const words = place === null ? '' : rooms.length > 0 ? openingPlace(place, rooms.length, null) : openingNamed(place)
    // A live region: the same words written again would be said again.
    if (line && line.textContent !== words) line.textContent = words
    const list = at('opening-rooms')
    if (list) {
      const states = rooms.map((room) => roomOpening(room, scans))
      list.hidden = rooms.length === 0
      if (rooms.length > MOST_CHIPS) {
        list.replaceChildren(h(doc, 'li', 'ed-room-chip is-count', {}, [roomsIn(states.filter((state) => state !== 'waiting').length, rooms.length)]))
      } else {
        list.replaceChildren(...rooms.map((room, index) => {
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
      return rooms
        .filter((room) => roomOpening(room, scans) === 'out')
        .map((room) => ({ room, why: room.scanIds.map((id) => why.get(id)).find((words) => words !== undefined) ?? '' }))
    },
    all: () => rooms,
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
