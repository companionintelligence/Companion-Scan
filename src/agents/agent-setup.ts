/**
 * The setup an AI agent needs to reach this server's agent MCP endpoint (`/api/mcp`, server/agent_mcp/): one block of
 * config or one command per client, with the steps around it. Pure and browser-safe, so
 * tests/unit/node/agent_setup.test.ts checks every snippet parses and carries the address and key.
 *
 * The shapes follow what each client reads, as the fleet's own deployments write them (CI-Hermes
 * `configure-hub-mcp.py`, CI-OpenClaw `bootstrap-ci-hub-mcp.sh`, CI-Agent-Sync's MCP registry): a Streamable HTTP
 * `url` ending in `/api/mcp` and an `Authorization: Bearer` header.
 */

export type AgentClient = 'claude-code' | 'claude-desktop' | 'chatgpt' | 'hermes' | 'openclaw'

export const AGENT_CLIENTS: readonly AgentClient[] = ['claude-code', 'claude-desktop', 'chatgpt', 'hermes', 'openclaw']

/**
 * The stdio bridge Claude Desktop runs for a server on a private network. Pinned to the last release built from the
 * original geelen/mcp-remote repository (GitHub Actions trusted publishing, 2026-08-23); releases from 0.16 on come from
 * a different repository and maintainer, so moving to one is a decision to make on purpose, not by `latest`.
 */
export const MCP_REMOTE_PACKAGE = 'mcp-remote@0.1.49'

export interface AgentSetupInput {
  /** The MCP endpoint as agents reach it, e.g. `https://scan-host.example.ts.net:5173/api/mcp`. */
  url: string
  /** The key: one or more Place view tokens, comma-separated. */
  key: string
  /** The name the agent files the server under. */
  serverName?: string
}

export interface AgentSetup {
  client: AgentClient
  title: string
  /** Where the snippet goes, in a few words. */
  where: string
  steps: string[]
  snippet: string
  language: 'shell' | 'json' | 'yaml' | 'text'
  notes: string[]
  /** Whether a client on another network can use it as it is: false when the server has to be on the public internet. */
  worksOnTailnet: boolean
}

const DEFAULT_NAME = 'companion-scan'

/**
 * The agent MCP endpoint as an agent reaches it: `/api/mcp` on the Scan server the page talks to. `server` is that
 * server's origin (apiBase(), src/shared/api-base.ts), or '' when the server is the page's own origin, as in a browser.
 * `page` is the page's address. In the app the page comes from the app's own bundle (`https://localhost` on Android),
 * which no agent can reach, so the server set in the app is the one to name. The path goes after `server` as
 * resolveApiUrl() puts it there, so the endpoint and the page's reads always name the same server.
 */
export function agentEndpoint(server: string, page: string): string {
  return new URL(server ? `${server}/api/mcp` : '/api/mcp', page).href
}

/** The URL with the key as `?token=`, for a client that cannot send a header (ChatGPT's no-authentication mode). */
export function urlWithKey(url: string, key: string): string {
  const u = new URL(url)
  u.searchParams.set('token', key)
  return u.toString()
}

/** A string as one double-quoted shell argument, for PowerShell and POSIX shells alike (no $, `, \ or " in it). */
function quoteArg(value: string): string {
  if (/["`$\\]/.test(value)) throw new Error('This value cannot be put in a shell command safely.')
  return `"${value}"`
}

export function agentSetup(client: AgentClient, input: AgentSetupInput): AgentSetup {
  const name = input.serverName ?? DEFAULT_NAME
  const { url, key } = input
  switch (client) {
    case 'claude-code':
      return {
        client,
        title: 'Claude Code',
        where: 'A terminal on a computer on your tailnet',
        steps: [
          'Run this once. --scope user makes the server available in every project.',
          'Start Claude Code and run /mcp: "companion-scan" should be connected.',
        ],
        snippet: `claude mcp add --transport http --scope user ${name} ${quoteArg(url)} --header ${quoteArg(`Authorization: Bearer ${key}`)}`,
        language: 'shell',
        notes: ['Claude Code connects from your computer, so a server only your tailnet can reach works as it is.'],
        worksOnTailnet: true,
      }
    case 'claude-desktop': {
      const config = {
        mcpServers: {
          [name]: {
            command: 'npx',
            args: ['-y', MCP_REMOTE_PACKAGE, url, '--header', 'Authorization:${AUTH_HEADER}'],
            env: { AUTH_HEADER: `Bearer ${key}` },
          },
        },
      }
      return {
        client,
        title: 'Claude Desktop',
        where: 'claude_desktop_config.json (Settings > Developer > Edit Config)',
        steps: [
          'Open Claude Desktop, then Settings > Developer > Edit Config.',
          `Merge this into the file: add the "${name}" entry under "mcpServers" next to any you already have.`,
          'Quit Claude Desktop fully and reopen it. Node.js must be installed, because the entry runs npx.',
        ],
        snippet: JSON.stringify(config, null, 2),
        language: 'json',
        notes: [
          `Claude Desktop reaches a private server through ${MCP_REMOTE_PACKAGE}, a small local bridge it starts with npx. The header is written as "Authorization:\${AUTH_HEADER}" with no space, because Claude Desktop on Windows splits arguments at spaces.`,
          'Custom connectors added in Claude\'s Settings > Connectors connect from Anthropic\'s servers and cannot reach a tailnet, so use this file instead.',
        ],
        worksOnTailnet: true,
      }
    }
    case 'chatgpt':
      return {
        client,
        title: 'ChatGPT',
        where: 'ChatGPT on the web: Settings > Apps & Connectors',
        steps: [
          'Turn on Developer mode: Settings > Apps & Connectors > Advanced settings > Developer mode (Plus, Pro, Business, Enterprise or Edu).',
          'Create a connector: name it Companion Scan, paste this URL, and choose "No authentication": the key is in the URL.',
          'In a new chat, choose Developer mode and turn the Companion Scan connector on.',
        ],
        snippet: urlWithKey(url, key),
        language: 'text',
        notes: [
          'ChatGPT connects from OpenAI\'s servers, so this server must be reachable on the public internet over HTTPS (for example with Tailscale Funnel). It does not work while the server is only on your tailnet.',
          'ChatGPT takes OAuth or no authentication for a custom connector, not a key header, so the key rides in the URL. The server refuses a key in a URL unless it runs with AGENT_MCP_URL_KEYS=1, because a URL ends up in logs and histories.',
          'Anyone who has this URL can read the Places it opens: keep it as private as a password. Not yet tried against ChatGPT itself.',
        ],
        worksOnTailnet: false,
      }
    case 'hermes': {
      const yaml = [
        'mcp_servers:',
        `  ${name.replace(/-/g, '_')}:`,
        `    url: "${url}"`,
        '    headers:',
        `      Authorization: "Bearer ${key}"`,
        '    timeout: 180',
        '    connect_timeout: 60',
      ].join('\n')
      return {
        client,
        title: 'Hermes',
        where: '~/.hermes/config.yaml (or /opt/data/config.yaml in the CI-Hermes container)',
        steps: [
          'Add this under mcp_servers in Hermes\' config.yaml, next to any servers already there.',
          'Restart the Hermes gateway so it loads the new server.',
        ],
        snippet: yaml,
        language: 'yaml',
        notes: ['The same shape CI-Hermes writes for the Hub: a url ending in /api/mcp, an Authorization header, and no transport line (Streamable HTTP is the default).'],
        worksOnTailnet: true,
      }
    }
    case 'openclaw': {
      const config = {
        mcp: {
          servers: {
            [name]: {
              url,
              transport: 'streamable-http',
              headers: { Authorization: 'Bearer ${COMPANION_SCAN_KEY}' },
              connectionTimeoutMs: 60_000,
              requestTimeoutMs: 180_000,
            },
          },
        },
      }
      return {
        client,
        title: 'OpenClaw',
        where: '~/.openclaw/openclaw.json (or /data/.openclaw/openclaw.json in the CI-OpenClaw container), and its environment',
        steps: [
          `Set COMPANION_SCAN_KEY=${key} in OpenClaw's environment (its .env file or the container's environment).`,
          `Merge this into openclaw.json: add the "${name}" entry under mcp.servers.`,
          'Restart OpenClaw.',
        ],
        snippet: JSON.stringify(config, null, 2),
        language: 'json',
        notes: ['OpenClaw fills in ${COMPANION_SCAN_KEY} when it connects, so the key is never written into openclaw.json, the way CI-OpenClaw keeps its Hub key.'],
        worksOnTailnet: true,
      }
    }
  }
}

/** The questions the setup page suggests trying first. */
export const EXAMPLE_QUESTIONS: readonly string[] = [
  'Approximately how many square feet is my home?',
  'I\'m throwing a party for 30. Do I have enough seating?',
  'What in here is flammable?',
  'What are the main colours of the furniture and walls in the room?',
]
