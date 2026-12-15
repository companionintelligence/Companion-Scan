/**
 * Asking `/api/mcp` as an agent asks it (src/agents/agent-check.ts): what the page is told about access, and the three
 * answers Test the connection can give. Every call goes out without cookies, so a sign-in this page's own session would
 * pass is seen. Ticket: docs/factory/29-footprint-redesign/0015-share-and-ask-an-ai.md.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/agent_check.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { McpCallError, mcpCall, probeAgentAccess, testAgentKey } from '../../../src/agents/agent-check.ts'

const ENDPOINT = 'https://scan.example/api/mcp'
const KEY = 'tok-laptop'

interface Sent {
  method: string
  headers: Record<string, string>
  redirect: RequestRedirect | undefined
  credentials: RequestCredentials | undefined
  body: { id: number, method: string, params: Record<string, unknown> } | null
}

/** A server that answers each call in turn, and what it was sent. */
function server(...answers: Array<() => Response>): { fetchFn: typeof fetch, sent: Sent[] } {
  const sent: Sent[] = []
  const fetchFn = ((_url: string, init: RequestInit = {}) => {
    sent.push({
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      credentials: init.credentials,
      redirect: init.redirect,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    })
    const answer = answers[sent.length - 1]
    if (!answer) throw new TypeError('Failed to fetch')
    return Promise.resolve(answer())
  }) as typeof fetch
  return { fetchFn, sent }
}

const json = (body: unknown, status = 200) => (): Response => Response.json(body, { status })
const page = (status: number) => (): Response => new Response('<!doctype html><title>Sign in</title>', { status, headers: { 'Content-Type': 'text/html' } })
const ready = json({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } })

test('a server that doesn\'t answer is unreachable, and the question carries no cookies', async () => {
  const { fetchFn, sent } = server()
  assert.equal(await probeAgentAccess(ENDPOINT, fetchFn), 'unreachable')
  assert.equal(sent[0]?.credentials, 'omit')
  assert.equal(sent[0]?.method, 'GET')
})

test('agents let in, and a server without the setting', async () => {
  // The endpoint speaks POST alone, so a GET it answers with 405 is the endpoint there.
  assert.equal(await probeAgentAccess(ENDPOINT, server(json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }, 405)).fetchFn), 'on')
  assert.equal(await probeAgentAccess(ENDPOINT, server(json({ error: 'Not found' }, 404)).fetchFn), 'off')
})

test('a key that reads the place works, and the place is asked for by its world', async () => {
  const { fetchFn, sent } = server(ready, json({ jsonrpc: '2.0', id: 2, result: { structuredContent: { name: 'Home', place: 'project-home' } } }))
  assert.equal(await testAgentKey(ENDPOINT, KEY, 'project-home', fetchFn), 'works')
  assert.deepEqual(sent.map((call) => call.body?.method), ['initialize', 'tools/call'])
  assert.deepEqual(sent[1]?.body?.params, { name: 'describe_place', arguments: { place: 'project-home' } })
  for (const call of sent) {
    assert.equal(call.credentials, 'omit')
    assert.equal(call.redirect, 'error')
    assert.equal(call.headers['Authorization'], `Bearer ${KEY}`)
  }
  assert.equal(sent[0]?.headers['MCP-Protocol-Version'], undefined)
  assert.equal(sent[1]?.headers['MCP-Protocol-Version'], '2025-06-18')
})

test('a key the server turns down is refused, however it says so', async () => {
  const refusals: Array<Array<() => Response>> = [
    [json({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'No key.' } }, 401)],
    [page(401)],
    [page(403)],
    [ready, json({ jsonrpc: '2.0', id: 2, error: { code: -32602, message: 'No such place.' } })],
    [ready, json({ jsonrpc: '2.0', id: 2, result: { isError: true, content: [{ type: 'text', text: 'This key does not read that Place.' }] } })],
    [ready, json({ jsonrpc: '2.0', id: 2, result: { content: [] } })],
  ]
  for (const answers of refusals) assert.equal(await testAgentKey(ENDPOINT, KEY, 'project-home', server(...answers).fetchFn), 'refused')
})

test('a server that fails, or a page in front of it, says nothing about the key', async () => {
  const silences: Array<Array<() => Response>> = [
    [],
    [page(502)],
    [page(200)],
    [json({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Internal error' } }, 500)],
    [ready],
    [ready, page(504)],
  ]
  for (const answers of silences) assert.equal(await testAgentKey(ENDPOINT, KEY, 'project-home', server(...answers).fetchFn), 'no-answer')
})

test('one call: an answer that is not JSON-RPC is thrown with its status', async () => {
  await assert.rejects(mcpCall(ENDPOINT, KEY, 1, 'initialize', {}, undefined, server(page(502)).fetchFn), (error) => error instanceof McpCallError && error.status === 502)
})

test('a valid answer about another Place cannot verify this key', async () => {
  for (const structuredContent of [{ name: 'Home' }, { place: 'project-neighbour' }, []]) {
    const { fetchFn } = server(ready, json({ jsonrpc: '2.0', id: 2, result: { structuredContent } }))
    assert.equal(await testAgentKey(ENDPOINT, KEY, 'project-home', fetchFn), 'refused')
  }
})

test('an unrelated or malformed RPC reply cannot verify the connection', async () => {
  const result = { structuredContent: { place: 'project-home' } }
  const answer = json({ jsonrpc: '2.0', id: 2, result })
  for (const replies of [
    [json({ jsonrpc: '2.0', id: 1, result: {} }), answer],
    [ready, json({ jsonrpc: '2.0', id: 9, result })],
    [ready, json({ id: 2, result })],
    [ready, json(null)],
  ]) assert.equal(await testAgentKey(ENDPOINT, KEY, 'project-home', server(...replies).fetchFn), 'no-answer')
})
