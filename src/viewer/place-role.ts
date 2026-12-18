/**
 * What the person on this page may do in the place: change it, add notes to it or only look at it.
 *
 * The server decides it for each request (server/world/world_access.ts) and says it in two answers the page reads
 * anyway. `GET /worlds/:slug` leaves the caller's own token in the world's members and blanks the rest, so the member
 * with this link's token has its role. `GET /worlds/:slug/share` counts the account as well: it answers an editor with
 * `role` and refuses the rest with the role they hold.
 *
 * This only leaves controls out. A server that doesn't answer leaves them in and it still refuses what isn't allowed.
 */
import type { MemberRole, WorldMember } from '../world/types.ts'

export type PlaceMay = 'edit' | 'comment' | 'look'

/** What `role` may do. A link made for scanning with a phone only looks here. */
export function mayWith(role: MemberRole): PlaceMay {
  return role === 'owner' || role === 'editor' ? 'edit' : role === 'commenter' ? 'comment' : 'look'
}

/**
 * What a link's token says before the server answers. The server makes every member's token `<role>-<uuid>`
 * (`createWorldMembers` in server/main.ts, server/world/world_members.ts), so the page can tell from its address. Any other
 * token, or none, says nothing and leaves everything in until the world's answer.
 */
export function mayFromToken(token: string | null): PlaceMay {
  const role = /^(owner|editor|commenter|viewer|scanner)-/.exec(token ?? '')?.[1] as MemberRole | undefined
  return role ? mayWith(role) : 'edit'
}

/** What this page's link may do, from the world it opened: everything for a page opened with no link of its own. */
export function mayFromLink(members: ReadonlyArray<Pick<WorldMember, 'role' | 'token'>>, token: string | null): PlaceMay {
  const own = token ? members.find((member) => member.token === token) : undefined
  return own ? mayWith(own.role) : 'edit'
}

/**
 * What the share route's answer says the caller may do. `known` is what the link said, kept where the answer says
 * nothing: no connection, or a server that failed.
 */
export function mayFromShare(status: number, role: unknown, known: PlaceMay): PlaceMay {
  if (status === 200) return 'edit'
  if (status === 403 && (role === 'viewer' || role === 'commenter' || role === 'scanner')) return mayWith(role)
  // Nobody is signed in and there is no link, on a server that asks for one or the other.
  return status === 401 ? 'look' : known
}
