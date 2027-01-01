/**
 * Who is calling a world route, and what they may do there. main.ts's `/worlds/:slug/...` handlers and
 * `GET /projects/:id/world` ask this; it lives apart from main.ts because main.ts serves at import and a test cannot
 * import it.
 *
 * ## Two credentials
 *
 * A world is opened by a **member token** of that world (owner, editor, commenter, viewer, scanner: the share links).
 * A member token can arrive as `?token=` (media and WebSocket URLs cannot carry a header) or as `Authorization: Bearer`.
 * A person signed in with a Companion Account carries a **Companion session** instead (server/portal_auth.ts), and only
 * as Bearer: a signed-in shell adds it to every request (src/shared/shell-sign-in.ts), and the `isSession` main.ts
 * passes in (`companionSessionIn`) asks about the Bearer value only. A session in a URL is not read as one, and is
 * refused like any other value that is not this world's token (A-03). Each value is asked whether it is a member token
 * of this world, then whether it is a valid session (F-05). A session sent as Bearer is never "an invalid world
 * token". Nor, on an open install, is the Portal token an app sends there with sign-in off: main.ts (`worldAccess`) leaves
 * it out before it asks.
 *
 * ## Accounts
 *
 * A signed-in account holds a role on every world of the server (`accountRole`, SSO-01): an editor, and an owner for the
 * first account on the allowlist. Before, a session held none, so with sign-in on a person who was signed in could read
 * a Place and not save to it, and the editor opened from the scanner or an app, which carries no world token, could do
 * nothing but look. The session is read from the cookie of a browser or the Bearer of an app, and never from a URL
 * (A-03). It is one more credential, so a caller holds the higher of its member token's role and its account's, and a
 * stale link beside a valid account is not a refusal. It does not make a member token of the owner's routes of a Place's
 * visual maps: those ask for the token itself (`requireToken`, ADR 0018). An account could already delete the Places of any
 * world through the Place routes. Through the scan routes it deletes any scan no other account made (main.ts
 * madeByAnotherAccount). This gives it the world's own routes too.
 *
 * ## Roles
 *
 * `ROLE_RANK` orders them. A route names the lowest role it accepts. With strict world auth off (the tailnet appliance
 * default) a request with no member token passes every gate, as it always has, and acts as an editor, which is the
 * role the editor opened without a token has always had. It is never an owner: `shareableRoles` gives it the links at
 * or below editor (F-02).
 */
import { createHash } from 'node:crypto'
import type { MemberRole, WorldMember, WorldProject } from '../../src/world/types.ts'
import { NEEDS_SESSION } from '../portal_auth.ts'
import { jobWithoutServerPaths } from '../wp-a-log.ts'
import type { ScanOwner } from '../scan_owner.ts'
import { creatorLeft, isActiveMember, isLinkMember, linkForAccount, mintAgentKey, type AgentKeyRequest } from './world_members.ts'

export const ROLE_RANK: Record<MemberRole, number> = {
  scanner: 0,
  viewer: 1,
  commenter: 2,
  editor: 3,
  owner: 4,
}

/** Every role, lowest first. The order share links are listed in is the caller's business. */
const ROLES_LOW_TO_HIGH = (Object.keys(ROLE_RANK) as MemberRole[]).sort((a, b) => ROLE_RANK[a] - ROLE_RANK[b])

/** The role a request with no member token acts as on an install without strict world auth. */
export const OPEN_INSTALL_ROLE: MemberRole = 'editor'

/**
 * The credentials a world request carries, `?token=` first, then the Bearer header. Empty values are dropped and a
 * value sent twice is asked once.
 */
export function worldRequestTokens(queryToken: string | undefined | null, authorization: string | undefined | null): string[] {
  const tokens: string[] = []
  if (queryToken) tokens.push(queryToken)
  const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (bearer && !tokens.includes(bearer)) tokens.push(bearer)
  return tokens
}

/**
 * The member a token names, if it is one of this world's and is neither revoked nor expired, nor made by an account that
 * has left the allowlist (`creatorLeft`, ./world_members.ts). An agent's key is never one, so it opens no world route and
 * no photo: a scoped key is found by its own grant (./agent_grants.ts) and a legacy agent key by `agentMemberForToken`,
 * on the agent surfaces alone.
 */
export function activeMemberForToken(world: Pick<WorldProject, 'members'>, token: string | null | undefined, now = Date.now()): WorldMember | null {
  const member = agentMemberForToken(world, token, now)
  return member && isLinkMember(member) ? member : null
}

/**
 * The member a token names on the agent surfaces, the agent MCP server (server/agent_mcp/mcp_server.ts `agentKeyFor`) and
 * the scan assist reads (server/assist/assist_routes.ts). These take what `activeMemberForToken` takes plus a legacy agent
 * key, a viewer member that expires (./world_members.ts). A scoped key is not one here either: its grant is found by its
 * own hash. With AGENT_MCP_PRIVATE=1 both surfaces refuse a legacy key with `PRIVATE_KEYS_ONLY`.
 */
export function agentMemberForToken(world: Pick<WorldProject, 'members'>, token: string | null | undefined, now = Date.now()): WorldMember | null {
  if (!token) return null
  return world.members.find(member => !member.agentScope && member.token === token && isActiveMember(member, now)) ?? null
}

/** What the agent surfaces answer a key that is not a private one while AGENT_MCP_PRIVATE=1 is set. */
export const PRIVATE_KEYS_ONLY = 'Use a private key from the Place owner or editor.'

/** Who is calling one world. */
export interface WorldCaller {
  /** The member a token named, or null. */
  member: WorldMember | null
  /** A credential was a valid Companion session (signed in, allowlisted). */
  session: boolean
  /** A credential was presented that is neither a member token of this world nor a valid session. */
  invalid: boolean
  /** The role the caller's Companion account holds here (`accountRole`), where the request carried one the route takes. */
  account?: MemberRole | null
  /** Who that account is, for the author of a patch or a comment (`accountId`). */
  accountId?: string
  /** That account as a token it makes records it (`WorldMember.createdBy`, `creatorFor`). */
  accountOwner?: ScanOwner
}

/**
 * Who an account is in the patches and comments it writes: a short digest of its subject. Whoever holds one of a world's
 * links reads its patches and comments, so this is not its email or its name; it tells one account's edits from
 * another's and from the links'.
 */
export function accountId(subject: string): string {
  return `account-${createHash('sha256').update(subject).digest('hex').slice(0, 12)}`
}

/** The role a Companion account holds on every world: an owner for the server's first account, an editor for the rest. */
export function accountRole(isOwner: boolean): MemberRole {
  return isOwner ? 'owner' : 'editor'
}

/**
 * The account a token this caller makes answers to (`WorldMember.createdBy`): its own Companion account, else the account
 * the member token it came with answers to, so a token made with a token never outlives the account behind the first one.
 * Null when there is neither: no account and either a token the server made or none at all.
 */
export function creatorFor(caller: WorldCaller): ScanOwner | null {
  return caller.accountOwner ?? caller.member?.createdBy ?? null
}

/**
 * The share link a key this caller makes is made through (`WorldMember.madeWith`): the member token it came with, when no
 * Companion account is behind the request. That link is then all the caller holds here, so the key is turned off with it.
 * Null for a signed-in account, whose own role makes the key. Null too for a caller with no member token.
 */
export function madeThroughLink(caller: WorldCaller): string | null {
  return caller.accountOwner ? null : caller.member?.memberId ?? null
}

/** Called inside updateWorld after the route has checked editor access. */
export function mintAgentKeyForCaller(world: Pick<WorldProject, 'members'>, caller: WorldCaller, request: AgentKeyRequest) {
  const link = madeThroughLink(caller)
  let creator = creatorFor(caller)
  if (link !== null) {
    // The owner may have turned this link off while the request waited for the
    // lock. Check this exact parent before adding any key to the live world.
    const parent = activeMemberForToken(world, caller.member?.token)
    if (!parent || parent.memberId !== link || ROLE_RANK[parent.role] < ROLE_RANK.editor) return null
    creator = parent.createdBy ?? null
  }
  const result = mintAgentKey(world, request)
  if ('member' in result) {
    if (creator) result.member.createdBy = creator
    if (link || caller.accountOwner) result.member.madeWith = link
  }
  return result
}

/** The higher of the caller's member role and its account's: what it may do, or null when it holds neither. */
export function heldRole(caller: WorldCaller): MemberRole | null {
  const roles = [caller.member?.role, caller.account].filter((role): role is MemberRole => !!role)
  return roles.sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])[0] ?? null
}

/**
 * Asks each credential, in order, whether it is a member token of `world`; the first that is wins. A credential that is
 * not one is asked `isSession`. The answer is `invalid` only when something was presented and none of it was either.
 */
export async function worldCallerFor(
  world: Pick<WorldProject, 'members'>,
  tokens: readonly string[],
  isSession: (token: string) => Promise<boolean>,
  now = Date.now(),
): Promise<WorldCaller> {
  for (const token of tokens) {
    const member = activeMemberForToken(world, token, now)
    if (member) return { member, session: false, invalid: false }
  }
  let session = false
  for (const token of tokens) {
    if (await isSession(token).catch(() => false)) {
      session = true
      break
    }
  }
  return { member: null, session, invalid: tokens.length > 0 && !session }
}

/** What a world route answers a token that is none of the world's members and no Companion session. */
export const INVALID_WORLD_TOKEN = { error: 'Invalid or expired world token' } as const

/** A refusal a route sends as it is. */
export interface WorldDenial {
  status: 401 | 403
  body: Record<string, unknown>
}

/**
 * Whether `caller` may use a route that accepts `minimumRole` and up. `strict` is whether world writes need the world's
 * token (server/wp-a-auth.ts). `allowAnonymous` is the open read some routes offer a caller with no credential.
 * `signIn` is whether sign-in is on, which closes it: such a caller then gets the session guard's 401 (`NEEDS_SESSION`),
 * because a Place's location, notes and comments are what sign-in is there to keep in. A token of the world or a
 * signed-in account reads as before.
 */
export function worldRoleDenial(
  caller: WorldCaller,
  minimumRole: MemberRole,
  opts: { allowAnonymous?: boolean; strict: boolean; signIn?: boolean },
): WorldDenial | null {
  if (caller.invalid) return { status: 403, body: { ...INVALID_WORLD_TOKEN } }
  const role = heldRole(caller)
  if (!role) {
    if (opts.allowAnonymous && opts.signIn) return { status: 401, body: { ...NEEDS_SESSION } }
    if (opts.allowAnonymous || !opts.strict) return null
    return { status: 401, body: { error: `A ${minimumRole} token is required` } }
  }
  if (ROLE_RANK[role] < ROLE_RANK[minimumRole]) {
    return { status: 403, body: { error: `${minimumRole} capability required`, role } }
  }
  return null
}

/**
 * The role a caller acts as: the higher of its member's and its account's, or, with neither, the open install's editor
 * (and nothing on a strict install, where such a caller is not let in to anything that needs a role).
 */
export function effectiveRole(caller: WorldCaller, strict: boolean): MemberRole | null {
  return heldRole(caller) ?? (strict ? null : OPEN_INSTALL_ROLE)
}

/** The roles whose share links a caller may be given: its own and every one below it. Only an owner gets the owner link. */
export function shareableRoles(caller: WorldCaller, strict: boolean): MemberRole[] {
  const role = effectiveRole(caller, strict)
  if (!role) return []
  return ROLES_LOW_TO_HIGH.filter((candidate) => ROLE_RANK[candidate] <= ROLE_RANK[role])
}

/**
 * A copy of the world for this caller: an owner with sign-in sees only their own active links. The
 * caller's own token stays, so the editor can keep using it. No member's account (`createdBy`) is sent to anyone: a world
 * reads with no token and the account names a person. A member whose account has left is marked `stopped` instead, which
 * names nobody, so the key lists can tell it from one in force. The link a key was made through (`madeWith`) is the
 * server's to keep too. A job's words lose their server paths (`jobWithoutServerPaths`, FN-118).
 */
export function redactWorldForCaller(world: WorldProject, caller: WorldCaller): WorldProject {
  const member = caller.member
  const canSeeTokens = heldRole(caller) === 'owner'
  const { sceneGraph, memorySpace: _receipt, memoryKeep: _keep, visitVersions: _versions, visitSource: _source, homeLinks: _home, ...visible } = world
  return {
    ...visible,
    ...(sceneGraph ? { sceneGraphSummary: { revision: sceneGraph.revision, annotations: sceneGraph.annotations.length } } : {}),
    // A job stored before the server cut every job's server paths where it writes one (commitWorldJob) still has them.
    ...(Array.isArray(world.jobs) ? { jobs: world.jobs.map(jobWithoutServerPaths) } : {}),
    members: world.members.map(({ createdBy, accountLink, madeWith: _link, stopped: _stored, ...item }) => ({
      ...item,
      token: !item.agentScope && (item.memberId === member?.memberId ||
        (canSeeTokens && !item.revokedAt && linkForAccount({ ...item, createdBy, accountLink }, creatorFor(caller)))) ? item.token : '',
      ...(creatorLeft({ createdBy }) ? { stopped: true as const } : {}),
    })),
  }
}
