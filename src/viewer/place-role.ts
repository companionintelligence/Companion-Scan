/**
 * What the person on this page may do in the place: change it, add notes to it or only look at it.
 *
 * The server decides it for each request (server/world/world_access.ts) and says it in two answers the page reads
 * anyway. `GET /worlds/:slug` leaves the caller's own token in the world's members and blanks the rest, so the member
 * with this link's token has its role. `GET /worlds/:slug/share` counts the account as well: it answers an editor with
 * `role` and refuses the rest with the role they hold.
 *
 * This only leaves controls out. The server refuses what a link that can only look or comment sends to the place's own
 * routes, `/worlds/:slug/...`: a thing's changes and their undo, jobs, a note from a link that can only look, the scene
 * graph and the share links. The place's name, type, address, rooms, structure and location, deleting it, a scan's room
 * and deleting a scan go to `/projects/...` and `DELETE /scans/:filename`, which ask for no role. Where sign-in is on they
 * want a signed-in account, which a link alone hasn't got. Deleting the place wants the server's owner account there.
 * Where it is off they take the request from anybody, so only this page leaves those controls out. A server that doesn't
 * answer leaves them all in.
 */
import { canEditPlace } from '../project/place-list.ts'
import type { MemberRole, WorldMember } from '../world/types.ts'

export type PlaceMay = 'edit' | 'comment' | 'look'

/**
 * What `role` may do. Who may change the place is the phone's rule (`canEditPlace`). A link made for scanning with a phone
 * only looks here.
 */
export function mayWith(role: MemberRole): PlaceMay {
  return canEditPlace({ access: { owned: false, role } }) ? 'edit' : role === 'commenter' ? 'comment' : 'look'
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

/** What Publish to Memory says beside it to anyone but the Place's owner: the publish route's own words (server/main.ts). */
export const PUBLISH_NEEDS_OWNER_TEXT = "Only the Place's owner can publish it to Memory."
/** The same where sign-in is off, which hands nobody a Place's owner link: the route's words for that case. */
export const PUBLISH_NEEDS_SIGN_IN_TEXT = 'Publishing needs sign-in, which is off on this server.'

/**
 * Why Publish to Memory is not this page's to press, or null when it is. Only the Place's owner may publish (the publish
 * route asks for the owner role), so anyone else is told why beside the button instead of being asked to confirm what the
 * server will refuse. `role` is what the share route answered for this Place (`mayFromShare` folds an owner and an editor
 * into `edit`). Before it answers, or when it said no role, the server decides as it always has. `signInOff`: the server
 * has no sign-in, where the route says that publishing needs it.
 */
export function publishRefusal(role: unknown, signInOff: boolean): string | null {
  if (role !== 'editor' && role !== 'commenter' && role !== 'viewer' && role !== 'scanner') return null
  return signInOff ? PUBLISH_NEEDS_SIGN_IN_TEXT : PUBLISH_NEEDS_OWNER_TEXT
}
