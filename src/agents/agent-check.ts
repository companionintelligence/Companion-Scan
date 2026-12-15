/**
 * Asks `/api/mcp` as an agent asks it: whether agents are let in, and whether a key reads a Place. `/agents.html`
 * (./agents-page.ts) and the phone's Ask an AI (src/ui/fp/ask-ai.ts) both ask here.
 *
 * Every call leaves out cookies, so a sign-in that this page's own session would pass shows up, and goes over the same
 * Streamable HTTP transport an agent uses.
 */
import { type AgentAccess, readAgentAccess } from './agent-setup.ts'

/** A JSON-RPC answer of the MCP endpoint, as far as the checks read it. */
export interface McpAnswer {
  result?: Record<string, unknown>
  error?: { message: string }
  /** The protocol version `initialize` settled on, for the calls after it. */
  protocol?: string
}

/** An answer that is no MCP answer. `status` is 0 when the server didn't answer at all. */
export class McpCallError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Asked without cookies, as an agent asks: a sign-in a browser would pass with its own session shows up here. */
export async function probeAgentAccess(endpoint: string, fetchFn: typeof fetch = fetch): Promise<AgentAccess> {
  try {
    return await readAgentAccess(await fetchFn(endpoint, { method: 'GET', headers: { Accept: 'text/event-stream' }, credentials: 'omit' }))
  } catch {
    return 'unreachable'
  }
}

/** One JSON-RPC call with `key`. Throws {@link McpCallError} when the answer is not JSON-RPC or the server failed. */
export async function mcpCall(
  endpoint: string,
  key: string,
  id: number,
  method: string,
  params: Record<string, unknown>,
  protocol?: string,
  fetchFn: typeof fetch = fetch,
): Promise<McpAnswer> {
  const response = await fetchFn(endpoint, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
      ...(protocol ? { 'MCP-Protocol-Version': protocol } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  })
  const text = await response.text()
  let parsed: McpAnswer & { jsonrpc?: string, id?: number }
  try {
    parsed = JSON.parse(text) as McpAnswer
  } catch {
    throw new McpCallError(response.status, `Invalid MCP reply (HTTP ${response.status})`)
  }
  if (parsed?.jsonrpc !== '2.0' || parsed.id !== id || ('result' in parsed) === ('error' in parsed)) {
    throw new McpCallError(response.status, `Unexpected MCP reply (HTTP ${response.status})`)
  }
  // A server that failed has said nothing about the key, whatever its answer holds.
  if (!response.ok && (!parsed.error || response.status >= 500)) throw new McpCallError(response.status, parsed.error?.message ?? `HTTP ${response.status}`)
  return { ...parsed, ...(typeof parsed.result?.['protocolVersion'] === 'string' ? { protocol: parsed.result['protocolVersion'] as string } : {}) }
}

/** `works`: the key read the Place. `refused`: the server answered and the key didn't. `no-answer`: it didn't answer. */
export type KeyTest = 'works' | 'refused' | 'no-answer'

export function readsPlace(answer: McpAnswer, slug: string): boolean {
  const content = answer.result?.['structuredContent']
  return !answer.error && answer.result?.['isError'] !== true && content !== null && typeof content === 'object'
    && 'place' in content && content.place === slug
}

/** What an agent does first with a key: initialize, then read the Place `slug`. */
export async function testAgentKey(endpoint: string, key: string, slug: string, fetchFn: typeof fetch = fetch): Promise<KeyTest> {
  try {
    const init = await mcpCall(endpoint, key, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'companion-scan-phone', version: '1' } }, undefined, fetchFn)
    if (init.error) return 'refused'
    if (!init.protocol) return 'no-answer'
    const place = await mcpCall(endpoint, key, 2, 'tools/call', { name: 'describe_place', arguments: { place: slug } }, init.protocol, fetchFn)
    return readsPlace(place, slug) ? 'works' : 'refused'
  } catch (error) {
    // A page in front of the server (a proxy's 502, a sign-in) is not the key's doing, except a plain 401 or 403.
    return error instanceof McpCallError && (error.status === 401 || error.status === 403) ? 'refused' : 'no-answer'
  }
}
