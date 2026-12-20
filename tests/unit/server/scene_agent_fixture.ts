/** Loopback Scan + a disposable chat endpoint. Only use synthetic prompts and scenes. */
import { once } from 'node:events'
import { createServer } from 'node:http'
import { companionSession, SIGN_IN_ON, startServer } from './server_core_harness.ts'

export const poolKey = 'synthetic-private-pool-key'
export type HubBody = {
  model: string
  messages: Array<{ role: string; content: string }>
  tools?: unknown[]
}
export type HubAdapter = (body: HubBody) => unknown | Promise<unknown>
type HubRequest = { url?: string; authorization?: string; body: HubBody }
type Reply = { status?: number; data: unknown }
export function completion(content: string, tool_calls?: unknown[]) {
  return { choices: [{ message: { role: 'assistant', content, tool_calls }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }] }
}

/** Read via the server's real tool dispatcher before returning a predictable answer. */
function syntheticAnswer(body: HubBody) {
  if (body.tools?.length) return completion('', [
    { id: 'inventory', type: 'function', function: { name: 'scene_inventory', arguments: '{}' } },
  ])
  const message = body.messages.slice().reverse().find(row => row.role === 'user')!.content
  const context = JSON.parse(message.slice('Scene data (JSON)\n'.length).split('\n\nQuestion\n')[0]!)
  const kinds = (context.inventory.observations ?? context.inventory.kinds)
    .slice(0, 3).map((row: { kind: string }) => row.kind).join(', ')
  return completion('Simulated ' + context.task + ' response. ' +
    (kinds ? 'Possible labels to check: ' + kinds + '.' : 'No labels in the current summary.'))
}

/** An explicit reply queue lets route tests simulate failures or change permissions mid-turn. */
export async function startQueuedSceneFixture(
  options: Record<string, string>, prepare?: Parameters<typeof startServer>[1], adapter?: HubAdapter,
) {
  const requests: HubRequest[] = []
  const replies: Array<() => Promise<Reply>> = []
  const hub = createServer(async (req, res) => {
    try {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw) as HubBody
      requests.push({ url: req.url, authorization: req.headers.authorization, body })
      const next = replies.shift()
      const reply: Reply = next ? await next() : adapter ? { data: await adapter(body) }
        : { status: 500, data: { error: 'unexpected request' } }
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.data))
    } catch {
      res.writeHead(500).end()
    }
  })
  hub.listen(0, '127.0.0.1')
  await once(hub, 'listening')
  const close = () => { hub.closeAllConnections(); hub.close() }
  try {
    const address = hub.address()
    if (!address || typeof address === 'string') throw new Error('No loopback listener')
    const server = await startServer({
      OLLAMA_HOST: 'http://127.0.0.1:' + address.port + '/api/inference/pool',
      OLLAMA_API_KEY: poolKey, OLLAMA_MODEL: 'vision:4b', SCAN_AGENT_MODEL: 'chat:4b', ...options,
    }, prepare)
    async function stop() {
      close()
      await server.stop()
    }
    return { server, requests, replies, stop }
  } catch (error) {
    close()
    throw error
  }
}

export async function startSceneFixture(adapter: HubAdapter = syntheticAnswer) {
  const bearer = await companionSession()
  const { server, requests, stop } = await startQueuedSceneFixture(SIGN_IN_ON, undefined, adapter)
  return { server, bearer, requests, stop }
}
