/**
 * Back and Forward between the places and the rooms opened in the editor. Switching places used to replace the address, so
 * Back left the editor, and to leave `?world=` beside the new `?project=`, so the address named two places.
 *
 * Each place or room gone to is one entry of the browser's history. An entry keeps its place in `history.state`, because
 * the address the editor was opened with may name none (`/editor`) or a world (`?world=`). The room is in the address
 * (`?room=`, an area's id), so a reload or a link opens it.
 */

/** The address's parameters about what was open in the place left behind. */
const PLACE_PARAMS = ['world', 'scan', 'frame', 'edit', 'room']

/** The address of a place in this editor: what the link carried (its token among them), with the place alone named. */
export function placeAddress(href: string, projectId: string): string {
  const url = new URL(href)
  for (const name of PLACE_PARAMS) url.searchParams.delete(name)
  url.searchParams.set('project', projectId)
  return url.toString()
}

/** The address with a room of its place, or with none for the whole place. */
export function roomAddress(href: string, roomId: string | null): string {
  const url = new URL(href)
  if (roomId === null) url.searchParams.delete('room')
  else url.searchParams.set('room', roomId)
  return url.toString()
}

interface Entry {
  place: string | null
  room: string | null
  /** Its position among the editor's entries, so a refused Back can be undone in the right direction. */
  step: number
}

function entryOf(state: unknown): Entry | null {
  const entry = state as Partial<Entry> | null
  return typeof entry?.step === 'number' ? { place: entry.place ?? null, room: entry.room ?? null, step: entry.step } : null
}

export interface PlaceHistoryHost {
  current(): string | null
  currentRoom(): string | null
  /** Asks about unsaved changes. False keeps the place that is open. */
  mayLeave(): boolean
  /** Opens a place, on one of its rooms or whole. */
  open(projectId: string, roomId: string | null): void
  /** Goes to a room of the open place, or back to the whole of it. */
  openRoom(roomId: string | null): void
}

type HistoryWindow = Pick<Window, 'addEventListener'> & { history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'go'>; location: { href: string } }

export interface PlaceHistory {
  /** Adds the place about to be opened. */
  visit(projectId: string): void
  /** Adds the room about to be gone to, or the whole place. */
  visitRoom(roomId: string | null): void
  /** Puts the place about to be opened in the open one's entry, for a place that is gone: Back doesn't return to it. */
  replace(projectId: string): void
}

export function createPlaceHistory(host: PlaceHistoryHost, win: HistoryWindow = window): PlaceHistory {
  let step = entryOf(win.history.state)?.step ?? 0
  /** Going back to the entry a refused Back left: the event it fires asks nothing. */
  let returning = false
  win.addEventListener('popstate', (event) => {
    if (returning) { returning = false; return }
    const to = entryOf((event as PopStateEvent).state)
    if (!to) return
    if (to.place === null || to.place === host.current()) {
      step = to.step
      if (to.room !== host.currentRoom()) host.openRoom(to.room)
      return
    }
    if (!host.mayLeave()) {
      returning = true
      win.history.go(step - to.step)
      return
    }
    step = to.step
    host.open(to.place, to.room)
  })
  const add = (place: string | null, room: string | null, address: string): void => {
    win.history.replaceState({ place: host.current(), room: host.currentRoom(), step } satisfies Entry, '')
    step += 1
    win.history.pushState({ place, room, step } satisfies Entry, '', address)
  }
  return {
    visit: (projectId) => add(projectId, null, placeAddress(win.location.href, projectId)),
    visitRoom: (roomId) => add(host.current(), roomId, roomAddress(win.location.href, roomId)),
    replace: (projectId) => win.history.replaceState({ place: projectId, room: null, step } satisfies Entry, '', placeAddress(win.location.href, projectId)),
  }
}
