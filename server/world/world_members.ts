/**
 * A world's member tokens after it is made: agent keys, and revoking a member. main.ts's member routes call these inside
 * `updateWorld`, so each change is one locked write of the world file; they live here because main.ts serves at import
 * and a test cannot import it (tests/unit/server/agent_mcp_keys.test.ts).
 *
 * No new kind of token (ADR 0001). A world has a share link per role and, with sign-in, per account (`createWorldMembers`,
 * server/main.ts), which never expire. An **agent key** is one more viewer member with an `expiresAt`, made for one
 * agent and labelled for it, so the owner can tell the keys apart and take one back without changing the view-only
 * link everyone else holds. `activeMemberForToken` (./world_access.ts) already refuses a revoked or expired member, so
 * every route, the agent MCP server and the scan assist reads among them, stops taking a key the moment it expires or is
 * revoked.
 *
 * - **Who.** An editor may make an agent key, as an editor may already copy the view-only link, which never expires
 *   (`GET /worlds/:slug/share`). Only the world's owner, by its owner token, revokes.
 * - **What can be revoked.** Any member but an owner, whose token is the only way to revoke the others. Revoking a share
 *   link's member replaces it with a new member of the same role in the same write, so the Place keeps one link per role
 *   and the old link stops working.
 * - **Share links** are each role's first member that never expires and is not revoked, nor made by an account that has
 *   left (`linkTokensByRole`): an agent key is never handed out as a share link.
 * - **Made through a link.** A key made by a request with a share link and no Companion account behind it records that
 *   link (`madeWith`): the link was all its maker held. Turning the link off turns those keys off in the same write.
 * - **Whose.** A token made by a request with a Companion account behind it records that account (`createdBy`). With
 *   sign-in on, main.ts asks the allowlist about it (`useCreatorCheck`). A token whose account has left the allowlist is
 *   refused as a revoked one is, wherever it is presented (`creatorLeft`). Putting the account back on the list lets
 *   its tokens in again unless retired. With sign-in on, unattributed credentials and pre-upgrade shared links are
 *   retired before serving. Every replacement link belongs to one issuer.
 */
import type { MemberRole, WorldMember, WorldProject } from '../../src/world/types.ts'

/** How long an agent key lasts when the request does not say, and at most. */
export const AGENT_KEY_DAYS_DEFAULT = 30
export const AGENT_KEY_DAYS_MAX = 365
/** Agent keys one world may have in force at once. */
export const AGENT_KEYS_ACTIVE_MAX = 20
/** Longest label kept on an agent key. */
export const MEMBER_LABEL_MAX = 60

const DAY_MS = 24 * 60 * 60 * 1000

/** Whether `member` is one of the world's share links: those never expire, and an agent key always does. */
export function isLinkMember(member: WorldMember): boolean {
  return !member.expiresAt
}

/** The account a token records it answers to (`WorldMember.createdBy`). */
export type TokenCreator = NonNullable<WorldMember['createdBy']>

/** Whether a token's account may still use it. Every account may until main.ts says otherwise (`useCreatorCheck`). */
let creatorAllowed: (creator: TokenCreator) => boolean = () => true

let accountLinks = false

/** Unmarked links were shared server-wide, even when the file named the original creator. */
function legacyLink(member: WorldMember): boolean {
  return isLinkMember(member) && (!member.accountLink || !member.createdBy)
}

export function linkForAccount(member: WorldMember, account: TokenCreator | null): boolean {
  if (!accountLinks) return !member.accountLink && (isLinkMember(member) || !member.createdBy)
  return !!account && !!member.accountLink && !!member.createdBy &&
    member.createdBy.sub === account.sub && member.createdBy.email.toLowerCase() === account.email.toLowerCase()
}

/** Called under the world lock, before serving. Preserve independent grants and revoked records. */
export function retireSharedLinks(world: Pick<WorldProject, 'members'>, now = Date.now()): boolean {
  const legacy = world.members.filter(legacyLink)
  const parents = new Set(legacy.map(m => m.memberId))
  // Before parent tracking, a key could inherit the creator of a shared editor or owner link.
  // A direct grant to the same account is indistinguishable. New direct grants record an explicit null.
  const possibleIssuers = new Set(legacy.filter(m => m.role === 'editor' || m.role === 'owner')
    .map(m => m.createdBy?.sub).filter(Boolean))
  const at = new Date(now).toISOString()
  let changed = false
  for (const member of world.members) {
    if (member.revokedAt) continue
    const ambiguous = !isLinkMember(member) && member.madeWith === undefined && possibleIssuers.has(member.createdBy?.sub)
    if (member.createdBy && !ambiguous && !parents.has(member.memberId) && !(member.madeWith && parents.has(member.madeWith))) continue
    member.revokedAt = at
    changed = true
  }
  return changed
}

/**
 * Sets the question asked of a token's account at every use: main.ts asks the allowlist, with sign-in on only. Null puts
 * back the default, under which every account may.
 */
export function useCreatorCheck(check: ((creator: TokenCreator) => boolean) | null, perAccount = false): void {
  accountLinks = !!check && perAccount
  creatorAllowed = check ?? (() => true)
}

/** A token whose account is no longer let in: refused as a revoked one is. A token that answers to nobody never is. */
export function creatorLeft(member: Pick<WorldMember, 'createdBy'>): boolean {
  return !!member.createdBy && !creatorAllowed(member.createdBy)
}

/** Neither revoked nor past its expiry nor made by an account that has left (`creatorLeft`). */
export function isActiveMember(member: WorldMember, now = Date.now()): boolean {
  if (member.revokedAt || creatorLeft(member) || (accountLinks && (!member.createdBy || legacyLink(member)))) return false
  return !member.expiresAt || Date.parse(member.expiresAt) > now
}

/**
 * The token of each role's share link: the first member of that role that never expires, is not revoked and was not made
 * by an account that has left (`creatorLeft`). A link that would be refused is never handed out. Revoking it makes a new
 * one (`revokeMember`).
 */
export function linkTokensByRole(world: Pick<WorldProject, 'members'>, account: TokenCreator | null = null): Map<MemberRole, string> {
  const byRole = new Map<MemberRole, string>()
  for (const member of world.members) {
    if (!isLinkMember(member) || !isActiveMember(member) || !linkForAccount(member, account) || byRole.has(member.role)) continue
    byRole.set(member.role, member.token)
  }
  return byRole
}

/** A member as a route may show it: everything but the token. */
export function memberRecord(member: WorldMember): Omit<WorldMember, 'token'> & { kind: 'link' | 'agent-key' } {
  return {
    memberId: member.memberId,
    role: member.role,
    createdAt: member.createdAt,
    expiresAt: member.expiresAt ?? null,
    revokedAt: member.revokedAt ?? null,
    ...(member.label ? { label: member.label } : {}),
    ...(member.agentScope ? { agentScope: member.agentScope } : {}),
    kind: isLinkMember(member) ? 'link' : 'agent-key',
  }
}

export interface AgentKeyRequest {
  days: number
  label: string | null
}

/** A request to make an agent key: `{ days?, label? }`. Only a viewer key can be made, so a role, if sent, must be viewer. */
export function parseAgentKeyRequest(body: unknown): { ok: true; value: AgentKeyRequest } | { ok: false; error: string } {
  const record = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  if (record['role'] !== undefined && record['role'] !== 'viewer') {
    return { ok: false, error: 'Only a viewer key can be made: an agent key reads and never writes.' }
  }
  const rawDays = record['days'] ?? AGENT_KEY_DAYS_DEFAULT
  if (typeof rawDays !== 'number' || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > AGENT_KEY_DAYS_MAX) {
    return { ok: false, error: `days must be a whole number from 1 to ${AGENT_KEY_DAYS_MAX}.` }
  }
  const rawLabel = record['label']
  if (rawLabel !== undefined && rawLabel !== null && typeof rawLabel !== 'string') return { ok: false, error: 'label must be text.' }
  const label = typeof rawLabel === 'string' ? rawLabel.replace(/\s+/g, ' ').trim().slice(0, MEMBER_LABEL_MAX) : ''
  return { ok: true, value: { days: rawDays, label: label || null } }
}

/** Makes an agent key in `world` (mutating it), or says why not. */
export function mintAgentKey(
  world: Pick<WorldProject, 'members'>,
  request: AgentKeyRequest,
  now = Date.now(),
  uuid: () => string = () => crypto.randomUUID(),
): { member: WorldMember } | { error: string } {
  const active = world.members.filter((member) => !isLinkMember(member) && isActiveMember(member, now)).length
  if (active >= AGENT_KEYS_ACTIVE_MAX) {
    return { error: `This Place already has ${AGENT_KEYS_ACTIVE_MAX} agent keys in force: the owner can revoke one first.` }
  }
  const member: WorldMember = {
    memberId: `viewer-${uuid()}`,
    role: 'viewer',
    // The shape every member token has, which the scan assist redaction cuts wherever it appears.
    token: `viewer-${uuid()}`,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + request.days * DAY_MS).toISOString(),
    ...(request.label ? { label: request.label } : {}),
  }
  world.members.push(member)
  return { member }
}

export type RevokeResult =
  | { status: 'revoked'; member: WorldMember; replacement?: WorldMember; keys: WorldMember[] }
  | { status: 'already-revoked'; member: WorldMember; replacement?: undefined }
  | { status: 'not-found' }
  | { status: 'owner' }

/**
 * Revokes the member `memberId` of `world` (mutating it). An owner cannot be revoked. A share link's member is replaced
 * by a new one of its role. The keys made through it (`madeWith`) are revoked with it and come back as `keys`. Revoking
 * a member twice changes nothing.
 */
export function revokeMember(
  world: Pick<WorldProject, 'members'>,
  memberId: string,
  now = Date.now(),
  uuid: () => string = () => crypto.randomUUID(),
): RevokeResult {
  const member = world.members.find((m) => m.memberId === memberId)
  if (!member) return { status: 'not-found' }
  if (member.role === 'owner') return { status: 'owner' }
  if (member.revokedAt) return { status: 'already-revoked', member }
  const at = new Date(now).toISOString()
  member.revokedAt = at
  if (!isLinkMember(member)) return { status: 'revoked', member, keys: [] }
  // The owner turns off a role, including every copy other accounts could have issued.
  const parents = new Set([memberId])
  if (accountLinks) for (const other of world.members) {
    if (other.role !== member.role || !isLinkMember(other)) continue
    other.revokedAt ??= at
    parents.add(other.memberId)
  }
  const keys = world.members.filter((key) => key.madeWith && parents.has(key.madeWith) && !key.revokedAt)
  for (const key of keys) key.revokedAt = at
  // Still a link of this role in force (an older world may hold two): nothing to replace.
  if (!accountLinks && linkTokensByRole(world).has(member.role)) return { status: 'revoked', member, keys }
  const replacement: WorldMember = {
    memberId: `${member.role}-${uuid()}`,
    role: member.role,
    token: `${member.role}-${uuid()}`,
    createdAt: at,
    expiresAt: null,
  }
  world.members.push(replacement)
  return { status: 'revoked', member, replacement, keys }
}
