/**
 * The setup an AI agent needs to reach this server's agent MCP endpoint (`/api/mcp`, server/agent_mcp/): one block of
 * config or one command per client, with the steps around it. Pure and browser-safe, so
 * tests/unit/node/agent_setup.test.ts checks every snippet parses and carries the address and key.
 *
 * The shapes follow what each client reads, as the fleet's own deployments write them (CI-Hermes
 * `configure-hub-mcp.py`, CI-OpenClaw `bootstrap-ci-hub-mcp.sh`, CI-Agent-Sync's MCP registry): a Streamable HTTP
 * `url` ending in `/api/mcp` and an `Authorization: Bearer` header.
 */

export type AgentClient = 'claude-code' | 'claude-desktop' | 'cursor' | 'vscode' | 'hermes' | 'openclaw' | 'opencode' | 'chatgpt' | 'other'

export const AGENT_CLIENTS: readonly AgentClient[] = ['claude-code', 'claude-desktop', 'cursor', 'vscode', 'hermes', 'openclaw', 'opencode', 'chatgpt', 'other']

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
  /** One named Place, required to run the ChatGPT bridge. */
  place?: string | undefined
}

export interface AgentSetup {
  client: AgentClient
  title: string
  /** Where the snippet goes, in a few words. */
  where: string
  steps: string[]
  snippet: string
  /** A line for the client's environment that the snippet reads its key from (OpenClaw). */
  env?: string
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
export function agentEndpoint(
  server: string, page: string,
  webOrigin = import.meta.env?.VITE_SCAN_WEB_ORIGIN as string | undefined,
  privateOrigin = import.meta.env?.VITE_SCAN_MCP_ORIGIN as string | undefined,
): string {
  const ordinary = new URL(server ? `${server}/api/mcp` : '/api/mcp', page)
  // A Hub may put browser sign-in in front of the public editor. Only its own
  // deployment can point the web setup at a separate private HTTPS listener.
  // A URL parameter, another host or a native app's selected server cannot.
  if (!server && ordinary.origin === webOrigin && ordinary.protocol === 'https:' &&
      privateOrigin && URL.canParse(privateOrigin)) {
    const target = new URL(privateOrigin)
    if (target.protocol === 'https:' && target.origin === privateOrigin && addressReach(target.href) === 'tailnet') {
      return new URL('/api/mcp', target).href
    }
  }
  return ordinary.href
}

/** Who can open a server address: what a person needs to know before an agent on another machine is given it. */
export type AddressReach = 'this-computer' | 'local-network' | 'tailnet' | 'public'

/**
 * Who can open `url`, read from its host. Only an http or https address is a server address: any other (`javascript:`,
 * `data:`, `file:`) throws, as one that does not parse does, however tailnet-like its host. Share's Open in Memory button
 * (src/ui/fp/share.ts) is offered only for an address this answers tailnet or public for.
 */
export function addressReach(url: string): AddressReach {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new TypeError(`Not an http or https address: ${parsed.protocol}`)
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host)) return 'this-computer'
  if (host.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || host.startsWith('fd7a:115c:a1e0:')) return 'tailnet'
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return 'local-network'
  if (host.endsWith('.local') || host.endsWith('.lan') || (!host.includes('.') && !host.includes(':'))) return 'local-network'
  return 'public'
}

export const REACH_TEXT: Readonly<Record<AddressReach, string>> = {
  'this-computer': 'Only this computer can reach this address. To connect an agent on another device, open this page at the server\'s network or tailnet address.',
  'local-network': 'Devices on the same network can reach this address. An agent elsewhere cannot.',
  'tailnet': 'Devices on your tailnet can reach this address.',
  'public': 'This looks like a public address: anyone with the key can reach it.',
}

/** `text` with the key hidden, for steps that carry it outside the masked snippet. */
export function maskKey(text: string, key: string): string {
  return key ? text.split(key).join('••••••••') : text
}

/** What stands for the key in a setup drawn before there is one. Never given to anyone: {@link maskKey} hides it. */
export const AGENT_KEY_PLACEHOLDER = 'no-key-yet'

/** The setup as it is pasted: the environment line first, where the snippet reads its key from one. */
export function setupToCopy(setup: AgentSetup): string {
  return setup.env ? `${setup.env}\n\n${setup.snippet}` : setup.snippet
}

/** The setup as it is sent to a computer: where it goes, what to do and the text to paste. */
export function setupToSend(setup: AgentSetup): string {
  return [`${setup.title}: ${setup.where}`, ...setup.steps.map((step, at) => `${at + 1}. ${step}`), '', setup.snippet].join('\n')
}

export const CHATGPT_GRANT = { scope: 'facts', days: 1 } as const
export const CHATGPT_QUESTION = 'Use the Scan inventory tool. Which object types did the scan find?'

/** The bridge receives its one-day key separately in a file. Never serialize a credential into its setup. */
function chatGptBridge(url: string, place?: string): AgentSetup {
  const target = new URL(url)
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname)
  const safe = (target.protocol === 'https:' || (local && target.protocol === 'http:')) &&
    target.pathname.endsWith('/api/mcp') && !/["`$\\]/.test(target.origin + target.pathname)
  const upstream = safe ? target.origin + target.pathname : 'https://scan.example.com/api/mcp'
  const slug = place && /^[\w-]{1,120}$/.test(place) ? place : '<place-slug>'
  return {
    client: 'chatgpt',
    title: 'ChatGPT',
    where: 'Your bridge computer, then ChatGPT Plugins',
    steps: [
      'Save only the key in the file named by SCAN_VIEWER_FILE (chmod 600). Never paste the key into a chat or URL.',
      'Replace bridge.example.com with a dedicated HTTPS host that forwards to the bridge. Run the setup from the Scan source folder with Node 26 or later.',
      'In ChatGPT Plugins, choose Add custom MCP server. Use your bridge URL and OAuth. Approve the matching code in your bridge terminal, then continue in ChatGPT.',
    ],
    snippet: [
      'export SCAN_MCP_URL=' + quoteArg(upstream),
      'export SCAN_VIEWER_FILE="$HOME/.companion-scan/chatgpt.viewer"',
      'export SCAN_PLACE=' + quoteArg(slug),
      'export SCAN_BRIDGE_ORIGIN="https://bridge.example.com"',
      'node scripts/scan-chatgpt.ts',
    ].join('\n'),
    language: 'shell',
    notes: [
      'ChatGPT uses https://bridge.example.com/mcp with your host. Keep Scan’s /api/mcp address private.',
      ...(!safe ? ['Replace scan.example.com with a secure Scan address reachable from the bridge.'] : []),
    ],
    worksOnTailnet: true,
  }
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
      // mcp-remote refuses a plain http address other than this computer's unless told to allow it.
      const plainHttp = new URL(url).protocol === 'http:' && addressReach(url) !== 'this-computer'
      const config = {
        mcpServers: {
          [name]: {
            command: 'npx',
            args: ['-y', MCP_REMOTE_PACKAGE, url, '--header', 'Authorization:${AUTH_HEADER}', ...(plainHttp ? ['--allow-http'] : [])],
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
          ...(plainHttp ? ['This address is plain http, so the key crosses your network unencrypted. Prefer the server\'s https (tailnet) address.'] : []),
        ],
        worksOnTailnet: true,
      }
    }
    case 'cursor': {
      const config = { mcpServers: { [name]: { url, headers: { Authorization: `Bearer ${key}` } } } }
      return {
        client,
        title: 'Cursor',
        where: '~/.cursor/mcp.json (all projects) or .cursor/mcp.json in one project',
        steps: [
          `Merge this into the file: add the "${name}" entry under "mcpServers".`,
          'In Cursor\'s MCP settings, "companion-scan" should show as connected.',
        ],
        snippet: JSON.stringify(config, null, 2),
        language: 'json',
        notes: ['Cursor connects from your computer, so a server only your tailnet can reach works as it is. Keep a project\'s mcp.json out of version control: it holds the key.'],
        worksOnTailnet: true,
      }
    }
    case 'vscode': {
      const config = { servers: { [name]: { type: 'http', url, headers: { Authorization: `Bearer ${key}` } } } }
      return {
        client,
        title: 'VS Code',
        where: 'mcp.json (run "MCP: Open User Configuration" from the Command Palette)',
        steps: [
          `Merge this into the file: add the "${name}" entry under "servers".`,
          'Start the server from the file\'s Start button, then ask in Copilot Chat with Agent mode.',
        ],
        snippet: JSON.stringify(config, null, 2),
        language: 'json',
        notes: ['VS Code connects from your computer, so a server only your tailnet can reach works as it is.'],
        worksOnTailnet: true,
      }
    }
    case 'other':
      return {
        client,
        title: 'Other',
        where: 'Any MCP client that takes a Streamable HTTP server',
        steps: ['Give it this URL, and send the key as the header below.'],
        snippet: `URL: ${url}\nHeader: Authorization: Bearer ${key}`,
        language: 'text',
        notes: ['The server speaks Streamable HTTP (MCP 2025-06-18) and only answers reads.'],
        worksOnTailnet: true,
      }
    case 'chatgpt':
      return chatGptBridge(url, input.place)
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
    case 'opencode': {
      const env = `COMPANION_SCAN_KEY=${key}`
      return {
        client,
        title: 'OpenCode',
        env,
        where: 'OpenCode v2 · opencode.json · mcp.servers',
        steps: [
          `Set ${env} in the environment that runs OpenCode.`,
          'Merge this entry into mcp.servers. Keep any other providers and servers in place.',
          'Open the project and run opencode mcp list. If the list is empty on first launch, wait for startup and check again.',
        ],
        snippet: JSON.stringify({ mcp: { servers: { [name]: {
          type: 'remote', url, oauth: false, headers: { Authorization: 'Bearer {env:COMPANION_SCAN_KEY}' },
        } } } }, null, 2),
        language: 'json',
        notes: ['Use a private configuration. On managed Hub installations, preserve the generated provider configuration.'],
        worksOnTailnet: true,
      }
    }
    case 'openclaw': {
      const env = `COMPANION_SCAN_KEY=${key}`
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
          `Set ${env} in OpenClaw's environment (its .env file or the container's environment).`,
          `Merge this into openclaw.json: add the "${name}" entry under mcp.servers.`,
          'Restart OpenClaw.',
        ],
        snippet: JSON.stringify(config, null, 2),
        env,
        language: 'json',
        notes: ['OpenClaw fills in ${COMPANION_SCAN_KEY} when it connects, so the key is never written into openclaw.json, the way CI-OpenClaw keeps its Hub key.'],
        worksOnTailnet: true,
      }
    }
  }
}

/** What `/api/mcp` says to an agent with no key: whether agent access is on, and whether anything stands in front of it. */
export type AgentAccess = 'on' | 'off' | 'sign-in' | 'unreachable'

/**
 * Reads the answer to a keyless GET of `/api/mcp`. A Scan server with agent access on turns that request away with a
 * JSON-RPC error and status 401 (server/agent_mcp/mcp_server.ts), so the status alone does not mean a sign-in stands in
 * front. The body tells: a page on another origin cannot read the WWW-Authenticate header.
 */
export async function readAgentAccess(response: Response): Promise<AgentAccess> {
  if (response.status === 404) return 'off'
  const body = await response.json().catch(() => null) as { jsonrpc?: unknown } | null
  if (body?.jsonrpc === '2.0') return 'on'
  return response.status >= 500 ? 'unreachable' : 'sign-in'
}

/** The questions the setup page suggests trying first. */
export const EXAMPLE_QUESTIONS: readonly string[] = [
  'Approximately how many square feet is my home?',
  'I\'m throwing a party for 30. Do I have enough seating?',
  'What did the last scan see? Count sightings separately from objects and link to the clearest photo.',
  'Where did you last see my chair? Give the scan date and explain what is uncertain.',
  'What should I capture next to improve this room scan?',
  'What are the main colours of the furniture and walls in the room?',
]
