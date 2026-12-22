/**
 * The top bar's place menu: the places this account has, the open one ticked, so switching is one press on the place's
 * name.
 *
 * ADR 0001: a place is a `Project` (`GET /projects`); where it is and how many scans it holds come from
 * `GET /project-locations`. The words are the phone app's place switcher's (src/ui/fp/home-copy.ts).
 */
import { distanceM } from '../world/geo.ts'
import { UNASSIGNED_PLACE_ID } from '../project/place-list.ts'
import type { MemberRole, Project } from '../world/types.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { olderScans, placeMeta, PLACES_COPY, SHARED_ROLE_WORDS } from '../ui/fp/home-copy.ts'
import type { ProjectLocationEntry } from './geomap.ts'
import { textOf } from './html.ts'

/** Places this close to the open one are listed first, with how far they are. */
export const NEAR_PLACE_M = 50

/** Under the open place when the list of places couldn't be read, as on a link without a session. */
export const PLACES_UNREAD = 'Other places couldn\'t be listed.'

export interface PlaceMenuRow {
  projectId: string
  name: string
  /** 5 rooms. / No rooms yet / 2 rooms. Same address. / No rooms yet. 11 m away. */
  meta: string
  current: boolean
}

export interface PlaceMenuView {
  own: PlaceMenuRow[]
  shared: Array<PlaceMenuRow & { role: string }>
  /** The scans no place holds, which the editor opens like a place. Null when there are none and it isn't open. */
  older: PlaceMenuRow | null
  /** The list of places couldn't be read: the open place is there alone. */
  unread: boolean
}

type Located = Pick<ProjectLocationEntry, 'projectId' | 'name' | 'lat' | 'lng' | 'address' | 'scanCount'>

function metresBetween(a: Located, b: Located): number | null {
  if (a.lat === null || a.lng === null || b.lat === null || b.lng === null) return null
  return distanceM(
    { lat: a.lat, lng: a.lng, altitudeM: null, bearing: null, accuracyM: null },
    { lat: b.lat, lng: b.lng, altitudeM: null, bearing: null, accuracyM: null },
  )
}

/** The address two places are compared by. Read as text: a Place's pin saved before the server took only text can hold a number. */
const addressKey = (place: Located): string => textOf(place.address).trim().toLocaleLowerCase()

/**
 * What the menu lists, from the server's two answers about places. The open place is first, then those near it. `places`
 * is null when its list couldn't be read. `open` is the open place as its world names it, listed when the list has no
 * row for it, as the phone's place switcher lists the place Home shows (src/ui/fp/home-screen.ts).
 */
export function placeMenuView(places: readonly Located[] | null, projects: readonly Project[], activeId: string | null, open: Located | null = null): PlaceMenuView {
  const read = places ?? []
  const listed = open && open.projectId === activeId && !read.some((place) => place.projectId === open.projectId) ? [open, ...read] : read
  const active = listed.find((place) => place.projectId === activeId) ?? null
  const view: PlaceMenuView = { own: [], shared: [], older: null, unread: places === null }
  const rows = listed.map((place) => {
    const project = projects.find((candidate) => candidate.projectId === place.projectId)
    const current = place.projectId === activeId
    const metres = active && !current ? metresBetween(active, place) : null
    const sameAddress = !current && active !== null && addressKey(active) !== '' && addressKey(active) === addressKey(place)
    const near = sameAddress ? 'Same address.' : metres !== null && metres <= NEAR_PLACE_M ? `${Math.round(metres)} m away.` : ''
    const rooms = project?.areas?.filter((area) => area.kind === 'room').length ?? 0
    const meta = project ? placeMeta(rooms, null) : ''
    const role: MemberRole | undefined = project?.access && !project.access.owned ? project.access.role : undefined
    // The place's own name: a rename saved here updates the projects the editor holds, not its list of locations.
    const name = project?.name ?? place.name
    // Two sentences: the phone's No rooms yet stands alone, with no full stop.
    const both = meta && near ? `${meta.endsWith('.') ? meta : `${meta}.`} ${near}` : meta || near
    return { place, current, order: current ? 0 : sameAddress ? 1 : near ? 2 : 3, metres, role, row: { projectId: place.projectId, name, meta: both, current } }
  }).sort((a, b) => a.order - b.order || (a.order === 2 ? (a.metres ?? 0) - (b.metres ?? 0) : 0) || a.row.name.localeCompare(b.row.name))
  for (const { place, current, role, row } of rows) {
    if (place.projectId === UNASSIGNED_PLACE_ID) {
      if (place.scanCount > 0 || current) view.older = { ...row, name: place.scanCount > 0 ? `${olderScans(place.scanCount)} not in a place` : 'Scans not in a place', meta: '' }
      continue
    }
    const words = role ? SHARED_ROLE_WORDS[role] : undefined
    if (words) view.shared.push({ ...row, role: words })
    else view.own.push(row)
  }
  return view
}

function rowButton(doc: Document, row: PlaceMenuRow & { role?: string }, onOpen: (projectId: string) => void): HTMLLIElement {
  const button = h(doc, 'button', `ed-row is-link${row.current ? ' is-on' : ''}`, { type: 'button' }, [
    h(doc, 'span', 'ed-row-words', {}, [
      h(doc, 'span', 'ed-row-title', {}, [row.name]),
      row.meta ? h(doc, 'span', 'ed-row-sub', {}, [row.meta]) : null,
    ]),
    row.current
      ? h(doc, 'span', 'ed-now', {}, [iconEl(doc, 'check', 16), PLACES_COPY.open])
      : row.role ? h(doc, 'span', 'ed-pill', {}, [row.role]) : null,
  ])
  button.dataset.place = row.projectId
  if (row.current) button.setAttribute('aria-current', 'true')
  button.addEventListener('click', () => onOpen(row.projectId))
  return h(doc, 'li', '', {}, [button])
}

/** Draws the menu's list. `onOpen` is given the open place's own id too: pressing it closes the menu and nothing else. */
export function drawPlaceMenu(list: HTMLElement, view: PlaceMenuView, onOpen: (projectId: string) => void): void {
  const doc = list.ownerDocument
  list.replaceChildren(
    ...view.own.map((row) => rowButton(doc, row, onOpen)),
    ...(view.shared.length ? [h(doc, 'li', 'ed-group', {}, [PLACES_COPY.shared]), ...view.shared.map((row) => rowButton(doc, row, onOpen))] : []),
    ...(view.older ? [rowButton(doc, view.older, onOpen)] : []),
    ...(view.unread ? [h(doc, 'li', 'ed-say', {}, [PLACES_UNREAD])] : []),
  )
}
