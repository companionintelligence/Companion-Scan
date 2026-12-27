/**
 * Whose a world's member token is (server/world/world_members.ts, "Whose"): a token made by a request with a Companion
 * account behind it records that account (`WorldMember.createdBy`). With sign-in on, a token whose account has left the
 * allowlist opens nothing, wherever it is presented. main.ts installs the allowlist question at boot (`useCreatorCheck`) and
 * cannot be imported by a test, so the helpers every route resolves a token through are tested here: `activeMemberForToken`
 * (the world routes, the agent MCP server, the assist reads, the localize and reconstruction routes) and `isActiveMember`
 * (the scoped agent grants). The routes themselves are tested over HTTP in server_world_create_claims.test.ts.
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import { afterEach, test } from 'node:test'

import { agentKeyFor } from '../../../server/agent_mcp/mcp_server.ts'
import { findGrant, issueGrant } from '../../../server/world/agent_grants.ts'
import { activeMemberForToken, creatorFor, madeThroughLink, mintAgentKeyForCaller, redactWorldForCaller, type WorldCaller, worldCallerFor } from '../../../server/world/world_access.ts'
import { creatorLeft, isActiveMember, linkTokensByRole, mintAgentKey, revokeMember, useCreatorCheck } from '../../../server/world/world_members.ts'
import type { MemberRole, WorldMember, WorldProject } from '../../../src/world/types.ts'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const OWNER = { sub: 'sub-owner', email: 'owner@example.com' }
const LEFT = { sub: 'sub-left', email: 'left@example.com' }

let n = 0
const uuid = () => `0000000${++n}`.slice(-8) + '-1111-2222-3333-444455556666'

/** A world with one share link per role, each answering to `createdBy` (none: the server made them). */
function worldOf(slug: string, createdBy?: WorldMember['createdBy']): WorldProject {
  const roles: MemberRole[] = ['owner', 'editor', 'commenter', 'viewer', 'scanner']
  return {
    worldId: `world-${slug}`, name: slug, shareSlug: slug, projectId: 'proj-1', scans: [], things: [], thingObservations: [], jobs: [], editPatches: [],
    members: roles.map((role) => ({
      memberId: `${role}-${slug}`, role, token: `${role}-${uuid()}`, createdAt: '2026-11-01T00:00:00.000Z', expiresAt: null,
      ...(createdBy ? { createdBy } : {}),
    })),
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  } as unknown as WorldProject
}

const tokenOf = (world: WorldProject, role: MemberRole) => world.members.find((member) => member.role === role)!.token

/** The allowlist as main.ts asks it, with sign-in on. */
function allowlist(...emails: string[]): void {
  useCreatorCheck((creator) => emails.includes(creator.email))
}

afterEach(() => useCreatorCheck(null))

test('a token whose account left the allowlist opens nothing, by every resolver; one the server made, or a staying account\'s, still does', async () => {
  const place = worldOf('project-proj-1')
  const left = worldOf('left-world', LEFT)
  const owners = worldOf('owners-world', OWNER)
  const leftKey = mintAgentKey(place, { days: 30, label: null }, NOW, uuid)
  assert('member' in leftKey)
  leftKey.member.createdBy = LEFT
  const grantMember = mintAgentKey(place, { days: 30, label: null }, NOW, uuid)
  assert('member' in grantMember)
  grantMember.member.createdBy = LEFT
  const grant = issueGrant(grantMember.member, 'facts')

  allowlist(OWNER.email, LEFT.email)
  for (const role of ['owner', 'viewer'] as const) assertEquals(activeMemberForToken(left, tokenOf(left, role), NOW)?.role, role, 'on the list, its tokens work')
  assertEquals(agentKeyFor(place, [leftKey.member.token], NOW)?.memberId, leftKey.member.memberId)
  assertEquals(findGrant(place, [grant], NOW)?.memberId, grantMember.member.memberId)

  allowlist(OWNER.email)
  for (const role of ['owner', 'editor', 'commenter', 'viewer', 'scanner'] as const) {
    assertEquals(activeMemberForToken(left, tokenOf(left, role), NOW), null, `the ${role} token of a world the account made`)
    assert(creatorLeft(left.members.find((member) => member.role === role)!))
  }
  const caller = await worldCallerFor(left, [tokenOf(left, 'owner')], async () => false, NOW)
  assertEquals([caller.member, caller.invalid], [null, true], 'presented to a world route: an invalid token, as a revoked one is')
  assertEquals(agentKeyFor(place, [leftKey.member.token], NOW), null, 'an agent key it made, on the agent MCP server')
  assertEquals(findGrant(place, [grant], NOW), null, 'a scoped grant it made')
  assertFalse(isActiveMember(leftKey.member, NOW))

  // The record is not changed: the refusal is made where the token is read.
  assertEquals(left.members.every((member) => !member.revokedAt), true)
  for (const role of ['owner', 'editor', 'viewer', 'scanner'] as const) {
    assertEquals(activeMemberForToken(place, tokenOf(place, role), NOW)?.role, role, `the server's own ${role} link`)
    assertEquals(activeMemberForToken(owners, tokenOf(owners, role), NOW)?.role, role, `the ${role} token of an account still on the list`)
  }
  assertEquals(agentKeyFor(place, [tokenOf(place, 'viewer')], NOW)?.role, 'viewer', 'a view-only link handed to someone with no account')

  allowlist(OWNER.email, LEFT.email)
  assertEquals(activeMemberForToken(left, tokenOf(left, 'owner'), NOW)?.role, 'owner', 'back on the list, its tokens work again')
})

test('a share link whose account left is never handed out; revoking it makes one that works', () => {
  const left = worldOf('left-world', LEFT)
  const place = worldOf('project-proj-1')
  allowlist(OWNER.email)
  assertEquals(linkTokensByRole(left).size, 0, 'GET /worlds/:slug/share hands out no link that would be refused')
  assertEquals(linkTokensByRole(place).get('viewer'), tokenOf(place, 'viewer'), 'the server\'s own links are still handed out')

  const editor = left.members.find((member) => member.role === 'editor')!
  const result = revokeMember(left, editor.memberId, NOW, uuid)
  assert(result.status === 'revoked' && result.replacement, 'revoking the refused link makes a new one of its role')
  assertEquals(linkTokensByRole(left).get('editor'), result.replacement.token)

  allowlist(OWNER.email, LEFT.email)
  assertEquals(linkTokensByRole(left).get('viewer'), tokenOf(left, 'viewer'), 'back on the list, its links are handed out again')
})

test('with no allowlist question (sign-in off), every token works, whoever made it', () => {
  const left = worldOf('left-world', LEFT)
  useCreatorCheck(null)
  assertEquals(activeMemberForToken(left, tokenOf(left, 'owner'), NOW)?.role, 'owner')
  assertFalse(creatorLeft(left.members[0]!))
})

test('a token made by a caller answers to its account, else to the account its own token answers to, else to nobody', () => {
  const left = worldOf('left-world', LEFT)
  const place = worldOf('project-proj-1')
  const leftEditor = left.members.find((member) => member.role === 'editor')!
  const placeEditor = place.members.find((member) => member.role === 'editor')!
  const as = (caller: Partial<WorldCaller>): WorldCaller => ({ member: null, session: false, invalid: false, ...caller })
  assertEquals(creatorFor(as({ accountOwner: OWNER, member: leftEditor })), OWNER, 'a signed-in account first')
  assertEquals(creatorFor(as({ member: leftEditor })), LEFT, 'a token made with a token never outlives the account behind the first one')
  assertEquals(creatorFor(as({ member: placeEditor })), null, 'a token of the server\'s answers to nobody')
  assertEquals(creatorFor(as({})), null, 'nor does a caller with nothing')
})

test('a key made with a link and no account is made through that link; one an account makes is not', () => {
  const place = worldOf('project-proj-1')
  const placeEditor = place.members.find((member) => member.role === 'editor')!
  const as = (caller: Partial<WorldCaller>): WorldCaller => ({ member: null, session: false, invalid: false, ...caller })
  assertEquals(madeThroughLink(as({ member: placeEditor })), placeEditor.memberId, 'the link was all its maker held')
  assertEquals(madeThroughLink(as({ accountOwner: OWNER, member: placeEditor })), null, 'a signed-in account makes it with its own role')
  assertEquals(madeThroughLink(as({})), null, 'a caller with no token holds no link')
})

test('key creation rechecks a link against the locked world after the earlier role check', async () => {
  const place = worldOf('read', LEFT)
  const editor = place.members.find(member => member.role === 'editor')!
  const caller = await worldCallerFor(place, [editor.token], async () => false, NOW)
  const request = { days: 1, label: null }
  const issue = (world: WorldProject) => mintAgentKeyForCaller(world, caller, request)
  const active = structuredClone(place)
  const ok = issue(active)
  assert(ok && 'member' in ok)
  assertEquals([ok.member.madeWith, ok.member.createdBy], [editor.memberId, LEFT])

  const rotated = structuredClone(place)
  assertEquals(revokeMember(rotated, editor.memberId, NOW, uuid).status, 'revoked')
  const replaced = structuredClone(place)
  replaced.members.find(m => m.memberId === editor.memberId)!.token = 'replacement'
  const downgraded = structuredClone(place)
  downgraded.members.find(m => m.memberId === editor.memberId)!.role = 'viewer'
  for (const world of [rotated, replaced, downgraded]) {
    const before = world.members.length
    assertEquals(issue(world) === null, true)
    assertEquals(world.members.length, before)
  }
  allowlist(OWNER.email)
  assertEquals(issue(place) === null, true, 'the creator left')
  const byAccount = mintAgentKeyForCaller(rotated, { ...caller, account: 'editor', accountOwner: OWNER }, request)
  assert(byAccount && 'member' in byAccount)
  assertEquals([byAccount.member.createdBy, byAccount.member.madeWith], [OWNER, undefined])
})

test('a world read marks a token whose account left as stopped, names no account and leaves out the link a key was made through', () => {
  const left = worldOf('left-world', LEFT)
  const key: WorldMember = {
    memberId: 'viewer-key', role: 'viewer', token: 'viewer-key-token', createdAt: '2026-11-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z', label: 'Their agent', createdBy: OWNER, madeWith: 'editor-left-world',
  }
  left.members.push(key)
  const owner = left.members.find((member) => member.role === 'owner')!
  const caller: WorldCaller = { member: owner, session: false, invalid: false }
  const stopped = () => redactWorldForCaller(left, caller).members.filter((member) => member.stopped).map((member) => member.memberId)

  allowlist(OWNER.email)
  assertEquals(stopped(), ['owner-left-world', 'editor-left-world', 'commenter-left-world', 'viewer-left-world', 'scanner-left-world'])
  const text = JSON.stringify(redactWorldForCaller(left, caller))
  assertFalse(text.includes('createdBy') || text.includes('madeWith') || text.includes(LEFT.email) || text.includes(OWNER.email), text)
  allowlist(OWNER.email, LEFT.email)
  assertEquals(stopped(), [], 'back on the list, nothing is stopped')
  useCreatorCheck(null)
  assertEquals(stopped(), [], 'with sign-in off, nothing is')

  allowlist(LEFT.email)
  assertEquals(stopped(), ['viewer-key'], 'a key is marked as its links are')
  assertEquals(left.members.find((member) => member.memberId === 'viewer-key')?.stopped, undefined, 'the world itself is not')
})

test('no world read carries a member\'s account, the owner\'s neither', () => {
  const left = worldOf('left-world', LEFT)
  const owner = left.members.find((member) => member.role === 'owner')!
  for (const caller of [
    { member: owner, session: false, invalid: false },
    { member: null, session: true, invalid: false, account: 'owner' as const, accountOwner: OWNER },
    { member: null, session: false, invalid: false },
  ]) {
    const text = JSON.stringify(redactWorldForCaller(left, caller))
    assertFalse(text.includes('createdBy') || text.includes(LEFT.email) || text.includes(LEFT.sub), text)
  }
  assertEquals(left.members[0]!.createdBy, LEFT, 'the world itself keeps it')
})
