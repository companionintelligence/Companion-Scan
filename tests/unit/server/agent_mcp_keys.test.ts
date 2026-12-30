/**
 * Agent keys (server/world/world_members.ts): a viewer member made for one agent, which expires, and revoking a member,
 * which only the owner does. main.ts's routes `POST /worlds/:slug/members` and `POST /worlds/:slug/members/:id/revoke`
 * call these inside one locked world write each; main.ts cannot be imported by a test, so they are tested here, and the
 * agent MCP server's use of them through the SDK client over the real transport.
 */
import { assert, assertEquals } from './assert.ts'
import { after, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { redactForAssist } from '../../../server/assist/assist_redaction.ts'
import { agentCanRead, agentKeyFor, handleAgentMcpRequest, type PlaceSource } from '../../../server/agent_mcp/mcp_server.ts'
import { activeMemberForToken, agentMemberForToken } from '../../../server/world/world_access.ts'
import {
  AGENT_KEY_DAYS_DEFAULT,
  AGENT_KEY_DAYS_MAX,
  AGENT_KEYS_ACTIVE_MAX,
  isActiveMember,
  linkTokensByRole,
  memberRecord,
  MEMBER_LABEL_MAX,
  mintAgentKey,
  parseAgentKeyRequest,
  revokeMember,
} from '../../../server/world/world_members.ts'
import type { MemberRole, WorldMember, WorldProject } from '../../../src/world/types.ts'

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000

let n = 0
const uuid = () => `0000000${++n}`.slice(-8) + '-1111-2222-3333-444455556666'

/** A world as `createWorldMembers` (server/main.ts) makes it: one share link per role. */
function freshWorld(): WorldProject {
  const roles: MemberRole[] = ['owner', 'editor', 'commenter', 'viewer', 'scanner']
  return {
    worldId: 'world-home', name: 'Home', shareSlug: 'home', scans: [], things: [], thingObservations: [], jobs: [], editPatches: [],
    members: roles.map((role) => ({ memberId: `${role}-link`, role, token: `${role}-${uuid()}`, createdAt: '2026-11-01T00:00:00.000Z', expiresAt: null })),
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  } as unknown as WorldProject
}

function mint(world: WorldProject, days = 30, label: string | null = 'Claude Desktop', now = NOW): WorldMember {
  const made = mintAgentKey(world, { days, label }, now, uuid)
  assert('member' in made, JSON.stringify(made))
  return made.member
}

test('an agent key is one more viewer member, which expires, and opens the Place until then', () => {
  const world = freshWorld()
  const key = mint(world, 30)
  assertEquals([key.role, key.label, key.expiresAt], ['viewer', 'Claude Desktop', new Date(NOW + 30 * DAY).toISOString()])
  assert(/^viewer-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key.token), 'the shape every member token has')
  assertEquals(world.members.length, 6)
  assertEquals(agentMemberForToken(world, key.token, NOW)?.memberId, key.memberId)
  assertEquals(activeMemberForToken(world, key.token, NOW), null, 'an agent surface opens with it, no world route does')
  assertEquals(agentCanRead(world, [key.token], NOW + 30 * DAY - 1), true)
  assertEquals(agentCanRead(world, [key.token], NOW + 30 * DAY), false, 'expired at its expiry')
  assertEquals(agentMemberForToken(world, key.token, NOW + 31 * DAY), null, 'the scan assist reads refuse it too, not just the agent endpoint')
})

test("an agent key is never handed out as the Place's view-only link", () => {
  const world = freshWorld()
  const link = linkTokensByRole(world).get('viewer')
  mint(world)
  mint(world)
  assertEquals(linkTokensByRole(world).get('viewer'), link)
  assertEquals([...linkTokensByRole(world).keys()].sort(), ['commenter', 'editor', 'owner', 'scanner', 'viewer'])
})

test('a request for a key: days 1 to the most, a short label, and viewer only', () => {
  assertEquals(parseAgentKeyRequest({}), { ok: true, value: { days: AGENT_KEY_DAYS_DEFAULT, label: null } })
  assertEquals(parseAgentKeyRequest({ days: 7, label: '  Hermes   on the hub  ' }), { ok: true, value: { days: 7, label: 'Hermes on the hub' } })
  assertEquals(parseAgentKeyRequest({ label: 'x'.repeat(200) }).ok && (parseAgentKeyRequest({ label: 'x'.repeat(200) }) as { value: { label: string } }).value.label.length, MEMBER_LABEL_MAX)
  for (const bad of [{ days: 0 }, { days: AGENT_KEY_DAYS_MAX + 1 }, { days: 1.5 }, { days: '30' }, { label: 7 }, { role: 'editor' }, { role: 'owner' }]) {
    assertEquals(parseAgentKeyRequest(bad).ok, false, JSON.stringify(bad))
  }
  assertEquals(parseAgentKeyRequest({ role: 'viewer', days: AGENT_KEY_DAYS_MAX }).ok, true)
  assertEquals(parseAgentKeyRequest(null).ok, true, 'no body is the default key')
})

test('a Place holds a bounded number of agent keys in force; an expired or revoked one makes room', () => {
  const world = freshWorld()
  const keys = Array.from({ length: AGENT_KEYS_ACTIVE_MAX }, () => mint(world, 1))
  const refused = mintAgentKey(world, { days: 30, label: null }, NOW, uuid)
  assert('error' in refused && refused.error.includes('revoke one first'), JSON.stringify(refused))
  assertEquals(revokeMember(world, keys[0]!.memberId, NOW, uuid).status, 'revoked')
  assert('member' in mintAgentKey(world, { days: 30, label: null }, NOW, uuid))
  // A day later the rest have expired.
  assert('member' in mintAgentKey(world, { days: 30, label: null }, NOW + DAY, uuid))
})

test('revoking an agent key: it stops working at once, twice changes nothing, and the record stays', () => {
  const world = freshWorld()
  const key = mint(world)
  const revoked = revokeMember(world, key.memberId, NOW + 1000, uuid)
  assertEquals(revoked.status, 'revoked')
  assert(revoked.status === 'revoked' && revoked.replacement === undefined, 'an agent key is not replaced')
  assertEquals(agentCanRead(world, [key.token], NOW + 2000), false)
  assertEquals(world.members.find((m) => m.memberId === key.memberId)?.revokedAt, new Date(NOW + 1000).toISOString())
  assertEquals(revokeMember(world, key.memberId, NOW + 5000, uuid).status, 'already-revoked')
  assertEquals(world.members.find((m) => m.memberId === key.memberId)?.revokedAt, new Date(NOW + 1000).toISOString())
  assertEquals(world.members.length, 6)
})

test("revoking a share link's member replaces it, so the old link stops working and the role keeps a link", () => {
  const world = freshWorld()
  const oldLink = linkTokensByRole(world).get('viewer')!
  const agent = mint(world)
  const result = revokeMember(world, 'viewer-link', NOW, uuid)
  assert(result.status === 'revoked' && result.replacement !== undefined, JSON.stringify(result))
  const newLink = linkTokensByRole(world).get('viewer')!
  assert(newLink !== oldLink && newLink === result.replacement.token)
  assertEquals([result.replacement.role, result.replacement.expiresAt], ['viewer', null])
  assertEquals(agentCanRead(world, [oldLink], NOW), false)
  assertEquals(agentCanRead(world, [newLink], NOW), true)
  assertEquals(agentCanRead(world, [agent.token], NOW), true, 'the agent keys are untouched')
})

test('revoking a share link turns off the keys made through it and no other key', () => {
  const world = freshWorld()
  const through = mint(world, 30, 'Made with the edit link')
  through.madeWith = 'editor-link'
  const other = mint(world, 30, 'Made by an account')
  const viaView = mint(world, 30, 'Made with the view link')
  viaView.madeWith = 'viewer-link'
  const result = revokeMember(world, 'editor-link', NOW, uuid)
  assert(result.status === 'revoked' && result.replacement !== undefined, JSON.stringify(result))
  assertEquals(result.keys.map((key) => key.memberId), [through.memberId])
  assertEquals(world.members.find((m) => m.memberId === through.memberId)?.revokedAt, new Date(NOW).toISOString())
  assertEquals(agentCanRead(world, [through.token], NOW + 1000), false, 'the key made through the link stops with it')
  assertEquals(agentCanRead(world, [other.token], NOW + 1000), true, 'a key made another way does not')
  assertEquals(agentCanRead(world, [viaView.token], NOW + 1000), true, 'nor one made through another link')
  assertEquals(revokeMember(world, through.memberId, NOW + 2000, uuid).status, 'already-revoked')

  // Revoking a key leaves the link it was made through alone.
  const fresh = mint(world, 30, 'Made with the new edit link')
  fresh.madeWith = result.replacement.memberId
  const alone = revokeMember(world, fresh.memberId, NOW + 3000, uuid)
  assert(alone.status === 'revoked' && alone.keys.length === 0 && alone.replacement === undefined, JSON.stringify(alone))
  assertEquals(isActiveMember(result.replacement, NOW + 3000), true)
})

test('an owner cannot be revoked, and an unknown member is not found', () => {
  const world = freshWorld()
  assertEquals(revokeMember(world, 'owner-link', NOW, uuid).status, 'owner')
  assertEquals(isActiveMember(world.members[0]!, NOW), true)
  assertEquals(revokeMember(world, 'nobody', NOW, uuid).status, 'not-found')
  assertEquals(world.members.length, 5)
})

test('a member as a route shows it carries no token', () => {
  const world = freshWorld()
  const key = mint(world)
  const record = memberRecord(key)
  assertEquals(Object.keys(record).sort(), ['createdAt', 'expiresAt', 'kind', 'label', 'memberId', 'revokedAt', 'role'])
  assertEquals([record.kind, memberRecord(world.members[0]!).kind], ['agent-key', 'link'])
  assert(!JSON.stringify(record).includes(key.token))
})

test("an agent key is cut from every answer like any member token, whichever world's it is", () => {
  const world = freshWorld()
  const key = mint(world)
  assertEquals(redactForAssist(`a scan named ${key.token}`, []), 'a scan named [redacted]')
})

// ── Through the agent endpoint ─────────────────────────────────────────────────────────────────────────────────────

const open: Client[] = []
after(async () => {
  for (const client of open) await client.close().catch(() => {})
})

/** The agent endpoint for a caller holding `tokens`, deciding what they open as main.ts does. */
async function connectWith(world: WorldProject, tokens: string[], now: number): Promise<Client> {
  const source: PlaceSource = {
    places: async () => (agentCanRead(world, tokens, now) ? [world] : []),
    keyExpiresAt: (w) => agentKeyFor(w, tokens, now)?.expiresAt ?? null,
    scans: async () => [],
    areas: async () => [],
    palette: async () => null,
    photo: async () => null,
    modelLinks: async () => [],
    scanModels: async () => [],
    redact: async (value) => redactForAssist(value, [...tokens, ...world.members.map((m) => m.token)]),
  }
  const transport = new StreamableHTTPClientTransport(new URL('https://scan.example.ts.net:5173/api/mcp'), {
    fetch: (url, init) => handleAgentMcpRequest(new Request(url, init), { source, photos: false, version: '9.9.9' }),
  })
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  await client.connect(transport)
  open.push(client)
  await client.listTools()
  return client
}

/** What list_places says about when each Place's key expires. */
async function keyExpiries(client: Client): Promise<Array<{ keyExpiresAt: string | null }>> {
  const result = await client.callTool({ name: 'list_places', arguments: {} }) as unknown as { structuredContent: { places: Array<{ keyExpiresAt: string | null }> } }
  return result.structuredContent.places
}

test("an agent sees when its key expires, and a revoked key's next request reads nothing", async () => {
  const world = freshWorld()
  const key = mint(world, 14)
  const client = await connectWith(world, [key.token], NOW)
  const places = await keyExpiries(client)
  assertEquals(places.map((p) => p.keyExpiresAt), [new Date(NOW + 14 * DAY).toISOString()])
  const text = JSON.stringify(await client.callTool({ name: 'list_places', arguments: {} }))
  assert(!text.includes(key.token), 'the key itself is never in an answer')
  await client.close()

  revokeMember(world, key.memberId, NOW + 1000, uuid)
  const after = await connectWith(world, [key.token], NOW + 2000)
  const refused = await after.callTool({ name: 'describe_place', arguments: {} }) as { isError?: boolean; content: Array<{ text: string }> }
  assertEquals(refused.isError, true)
  assert(refused.content[0]!.text.startsWith('No Place is shared'), refused.content[0]!.text)
  await after.close()
})

test("a view-only link's key never expires, and says so", async () => {
  const world = freshWorld()
  const client = await connectWith(world, [linkTokensByRole(world).get('viewer')!], NOW)
  const places = await keyExpiries(client)
  assertEquals(places.map((p) => p.keyExpiresAt), [null])
  await client.close()
})
