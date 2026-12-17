/**
 * Back and Forward between the places opened in the editor. Switching used to replace the address, so Back left the
 * editor, and to leave `?world=` beside the new `?project=`, so the address named two places.
 *
 * Each switch is one entry of the browser's history. An entry keeps its place in `history.state`, because the address the
 * editor was opened with may name none (`/editor`) or a world (`?world=`).
 */

/** The address's parameters about what was open in the place left behind. */
const PLACE_PARAMS = ['world', 'scan', 'frame', 'edit']

/** The address of a place in this editor: what the link carried (its token among them), with the place alone named. */
export function placeAddress(href: string, projectId: string): string {
  const url = new URL(href)
  for (const name of PLACE_PARAMS) url.searchParams.delete(name)
  url.searchParams.set('project', projectId)
  return url.toString()
}

interface Entry {
  place: string | null
  /** Its position among the editor's entries, so a refused Back can be undone in the right direction. */
  step: number
}

function entryOf(state: unknown): Entry | null {
  const entry = state as Partial<Entry> | null
  return typeof entry?.step === 'number' ? { place: entry.place ?? null, step: entry.step } : null
}

export interface PlaceHistoryHost {
  current(): string | null
  /** Asks about unsaved changes. False keeps the place that is open. */
  mayLeave(): boolean
  open(projectId: string): void
}

type HistoryWindow = Pick<Window, 'addEventListener'> & { history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'go'>; location: { href: string } }

export interface PlaceHistory {
  /** Adds the place about to be opened. */
  visit(projectId: string): void
}

export function createPlaceHistory(host: PlaceHistoryHost, win: HistoryWindow = window): PlaceHistory {
  let step = entryOf(win.history.state)?.step ?? 0
  /** Going back to the entry a refused Back left: the event it fires asks nothing. */
  let returning = false
  win.addEventListener('popstate', (event) => {
    if (returning) { returning = false; return }
    const to = entryOf((event as PopStateEvent).state)
    if (!to) return
    if (to.place === null || to.place === host.current()) { step = to.step; return }
    if (!host.mayLeave()) {
      returning = true
      win.history.go(step - to.step)
      return
    }
    step = to.step
    host.open(to.place)
  })
  return {
    visit(projectId) {
      win.history.replaceState({ place: host.current(), step } satisfies Entry, '')
      step += 1
      win.history.pushState({ place: projectId, step } satisfies Entry, '', placeAddress(win.location.href, projectId))
    },
  }
}
