/**
 * Boots the real Scan server with the made-up Example Flat (./scene.ts) and the agent MCP endpoint on, mints one agent
 * key per agent, writes where each agent should connect, and stays up until stopped.
 *
 *   node scripts/agent-mcp-check/serve.ts [outDir]
 *
 * Everything is local and made up: the harness runs the server with a cleared environment, temp data folders, the mock
 * inference engine and a fake host name (tests/unit/server/server_core_harness.ts), so no real scan is read and no
 * other host is contacted.
 *
 * Settings, all optional:
 *   SCENE_PORT          a fixed port (default: a free one)
 *   SCENE_LISTEN_HOST   the address to listen on (default 127.0.0.1; 0.0.0.0 for an agent in a container)
 *   SCENE_AGENT_HOST    the host name an agent reaches the server by, in the config it writes (default 127.0.0.1;
 *                       host.docker.internal for an agent in Docker Desktop)
 *   SCENE_VALUES=1      AGENT_MCP_VALUES=1 on the server, to test that path too
 */
import * as fs from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { agentSetup } from '../../src/agents/agent-setup.ts'
import { startServer, worldTokens } from '../../tests/unit/server/server_core_harness.ts'
import { PLACE_SLUG, writeScene } from './scene.ts'

const outDir = process.argv[2] ?? `${tmpdir()}/agent-mcp-scene`
const AGENTS = [
  { id: 'ask', label: 'Scene check script' },
  { id: 'hermes', label: 'Hermes test' },
  { id: 'openclaw', label: 'OpenClaw test' },
] as const

const env: Record<string, string> = { AGENT_MCP: '1' }
if (process.env['SCENE_PORT']) env['PORT'] = process.env['SCENE_PORT']
if (process.env['SCENE_LISTEN_HOST']) env['LISTEN_HOST'] = process.env['SCENE_LISTEN_HOST']
if (process.env['SCENE_VALUES'] === '1') env['AGENT_MCP_VALUES'] = '1'
// The server answers a request only when its Host is an IP address, localhost, a one-label name or a name it is configured with
// (server/host_check.ts, a guard against DNS rebinding). An agent that reaches it by another name, host.docker.internal from a
// container, gets 421 until ALLOWED_ORIGIN_PREFIX names that origin, which needs the port to be fixed.
const agentHost = process.env['SCENE_AGENT_HOST']
if (agentHost && !isIP(agentHost) && agentHost !== 'localhost') {
  if (!process.env['SCENE_PORT']) throw new Error(`SCENE_AGENT_HOST=${agentHost} is answered only when the server is told that origin: set SCENE_PORT as well`)
  env['ALLOWED_ORIGIN_PREFIX'] = `http://${agentHost}:${process.env['SCENE_PORT']}`
}

const server = await startServer(env, async (dirs) => {
  await writeScene(dirs)
})

let stopping = false
async function stop(): Promise<void> {
  if (stopping) return
  stopping = true
  await server.stop()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

try {
  // The Place's world is built on its first read.
  const built = await server.get(`/worlds/${PLACE_SLUG}`)
  if (built.status !== 200) throw new Error(`GET /worlds/${PLACE_SLUG} answered ${built.status}: ${built.text}\n${server.log()}`)
  const owner = (await worldTokens(server, PLACE_SLUG))['owner']
  if (!owner) throw new Error('the Place has no owner token')

  const host = process.env['SCENE_AGENT_HOST'] ?? '127.0.0.1'
  const url = `http://${host}:${server.port}/api/mcp`
  const keys: Record<string, string> = {}
  for (const agent of AGENTS) {
    const made = await server.post(`/worlds/${PLACE_SLUG}/members`, { days: 7, label: agent.label }, { bearer: owner })
    if (made.status !== 200 && made.status !== 201) throw new Error(`making the ${agent.id} key answered ${made.status}: ${made.text}`)
    keys[agent.id] = made.json<{ token: string }>().token
  }
  // A key the owner has taken back, for the check that a revoked key is refused.
  const doomed = await server.post(`/worlds/${PLACE_SLUG}/members`, { days: 7, label: 'Revoked test' }, { bearer: owner })
  const { token: revokedKey, member } = doomed.json<{ token: string; member: { memberId: string } }>()
  const revoked = await server.post(`/worlds/${PLACE_SLUG}/members/${member.memberId}/revoke`, {}, { bearer: owner })
  if (revoked.status !== 200) throw new Error(`revoking the test key answered ${revoked.status}: ${revoked.text}`)
  keys['revoked'] = revokedKey

  await fs.mkdir(outDir, { recursive: true })
  await fs.writeFile(`${outDir}/connection.json`, JSON.stringify({
    url,
    localUrl: `http://127.0.0.1:${server.port}/api/mcp`,
    port: server.port,
    place: PLACE_SLUG,
    keys,
    startedAt: new Date().toISOString(),
    pid: process.pid,
  }, null, 2), { mode: 0o600 })
  for (const client of ['hermes', 'openclaw'] as const) {
    const setup = agentSetup(client, { url, key: keys[client]!, serverName: 'companion-scan' })
    const ext = setup.language === 'yaml' ? 'yaml' : setup.language === 'json' ? 'json' : 'txt'
    await fs.writeFile(`${outDir}/${client}-setup.${ext}`, setup.snippet + '\n', { mode: 0o600 })
  }
  console.log(`[scene] ready: ${url} (Place ${PLACE_SLUG}); connection details in ${outDir}/connection.json`)
} catch (error) {
  console.error(String(error))
  await server.stop()
  process.exit(1)
}

// Stay up: the server is a child of this process.
setInterval(() => {}, 1 << 30)
