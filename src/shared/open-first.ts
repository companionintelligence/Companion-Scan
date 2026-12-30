/**
 * What the scanner opens as it loads, named on its own address: `/?open=walk` starts a walk and `/?open=tripod` opens
 * Tripod. A walk that could not start uses it (src/main.ts, A32): an AR runtime can't be started twice on one page, so
 * Try again loads the page again and the walk begins there, in the place Home showed.
 *
 * `kind` and `name` are the walk's own: the way on Home it was started from and the room a Room page's Scan again named.
 * Video and Photos opened in place of that walk keep its `name`, so what they send goes into the room. All three are taken
 * off the address as they are read, so a reload shows Home.
 */

/** What can be opened: a walk, the three ways that need no live scanning, or Home at its Ways to scan. */
export const OPEN_FIRST = ['walk', 'tripod', 'video', 'photos', 'ways'] as const
export type OpenFirst = (typeof OPEN_FIRST)[number]

export interface OpenFirstRequest {
  open: OpenFirst
  kind?: string
  name?: string
}

/** The page's own address with a request on it: everything else on the address stays. */
export function openFirstHref(href: string, request: OpenFirstRequest): string {
  const url = new URL(href)
  for (const key of ['open', 'kind', 'name']) url.searchParams.delete(key)
  url.searchParams.set('open', request.open)
  if (request.kind) url.searchParams.set('kind', request.kind)
  if (request.name) url.searchParams.set('name', request.name)
  return url.href
}

/** The request on an address and the address without it; null when there is none. */
export function readOpenFirst(href: string): { request: OpenFirstRequest, rest: string } | null {
  const url = new URL(href)
  const open = OPEN_FIRST.find((each) => each === url.searchParams.get('open'))
  if (!open) return null
  const kind = url.searchParams.get('kind')
  const name = url.searchParams.get('name')
  for (const key of ['open', 'kind', 'name']) url.searchParams.delete(key)
  return { request: { open, ...(kind ? { kind } : {}), ...(name ? { name } : {}) }, rest: url.href }
}
