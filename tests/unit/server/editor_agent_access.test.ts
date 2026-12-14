/**
 * How the "Connect an AI agent" page reads a keyless answer from /api/mcp (src/agents/agent-setup.ts), against the
 * answers the Scan server itself gives (server/agent_mcp/mcp_server.ts).
 *
 * Run: node --test tests/unit/server/editor_agent_access.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { agentMcpUnauthorized } from '../../../server/agent_mcp/mcp_server.ts'
import { readAgentAccess } from '../../../src/agents/agent-setup.ts'

test('the server turning a keyless request away means agent access is on, not a sign-in in front of it', async () => {
  assert.equal(await readAgentAccess(agentMcpUnauthorized('Companion Scan needs a key.')), 'on')
})

test('a 404 is agent access off; a sign-in wall, a login page and a server error are each told apart', async () => {
  assert.equal(await readAgentAccess(new Response('404 Not Found', { status: 404 })), 'off')
  assert.equal(await readAgentAccess(new Response('Unauthorized', { status: 401 })), 'sign-in')
  assert.equal(await readAgentAccess(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })), 'sign-in')
  assert.equal(await readAgentAccess(new Response('<!doctype html><title>Sign in</title>', { status: 200 })), 'sign-in')
  assert.equal(await readAgentAccess(new Response('Bad gateway', { status: 502 })), 'unreachable')
})
