/**
 * Asks `/api/mcp` as an agent asks it: whether agents are let in, and whether a key reads a Place. `/agents.html`
 * (./agents-page.ts) and the phone's Ask an AI (src/ui/fp/ask-ai.ts) both ask here.
 *
 * Every call leaves out cookies, so a sign-in that this page's own session would pass shows up, and goes over the same
 * Streamable HTTP transport an agent uses.
 */
import { answersWithRedirect } from '../ui/server-setting.ts'
import { type AgentAccess, readAgentAccess } from './agent-setup.ts'
import { type McpAnswer, McpCallError, mcpCall } from './mcp-call.ts'
export { type McpAnswer, McpCallError, mcpCall } from './mcp-call.ts'

/**
 * Asked without cookies, as an agent asks: a sign-in a browser would pass with its own session shows up here. A Companion
 * Hub's login redirects such a request (docs/operations/COMPANION_HUB.md), which is not followed. A phone app's page gets no
 * answer from it, so the app's own HTTP asks once more.
 */
export async function probeAgentAccess(endpoint: string, fetchFn: typeof fetch = fetch): Promise<AgentAccess> {
  try {
    return await readAgentAccess(await fetchFn(endpoint, { method: 'GET', headers: { Accept: 'text/event-stream' }, credentials: 'omit', redirect: 'manual' }))
  } catch {
    return await answersWithRedirect(endpoint) ? 'sign-in' : 'unreachable'
  }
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
