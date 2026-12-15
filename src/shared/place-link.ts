/**
 * How an address names a Place: `?project=<id>` for a Place, `?world=<slug>` for a world that is not a Place's.
 *
 * A name read from one address and written into another goes through here first. Only the characters of a Place id and
 * of a world slug (server/scan_id.ts `safeSlug`, and the ids the server mints) pass, and none of them is `.`, `/` or `%`,
 * so what is built from a name cannot reach another path or carry a second parameter.
 */
const PLACE_NAME = /^[A-Za-z0-9_-]{1,96}$/

/** `value` as a Place id or world slug, or null when it is not one. */
export function placeName(value: string | null | undefined): string | null {
  return typeof value === 'string' && PLACE_NAME.test(value) ? value : null
}

/** The mark on a scanner address that asks this phone to scan into the Place it names and shows nothing of it (A29b1). */
export const HELPER_PARAM = 'helper'

/** The Place such an address names, or null for any other address. */
export function helperPlace(search: string): string | null {
  const query = new URLSearchParams(search)
  return query.get(HELPER_PARAM) === '1' ? placeName(query.get('project')) : null
}

export interface PlaceNames {
  project: string | null
  world: string | null
}

/** The Place and the world a query string names, each only when it is a well-formed name. */
export function placeNamesIn(search: string): PlaceNames {
  const query = new URLSearchParams(search)
  return { project: placeName(query.get('project')), world: placeName(query.get('world')) }
}

/** `names` as a query string: `?world=…&project=…`, or '' when they name nothing. */
export function placeSearchOf(names: PlaceNames): string {
  const query = new URLSearchParams()
  if (names.world) query.set('world', names.world)
  if (names.project) query.set('project', names.project)
  const text = query.toString()
  return text ? `?${text}` : ''
}

/**
 * What a page's query string names of the Place, and that it is a helper's, as a query string of its own (and nothing else
 * the page was opened with).
 */
export function placeSearch(search: string): string {
  const place = placeSearchOf(placeNamesIn(search))
  return helperPlace(search) ? `${place}&${HELPER_PARAM}=1` : place
}
