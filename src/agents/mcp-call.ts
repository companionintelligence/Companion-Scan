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
