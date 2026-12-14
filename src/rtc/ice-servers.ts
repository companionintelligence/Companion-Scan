/**
 * The ICE servers a live-preview peer connection may use: none, unless the build names them.
 *
 * A STUN server is told the public address a device reaches the internet from, and a TURN server relays the
 * connection's packets, so it learns both ends' addresses and when and how much they send. Either is a third
 * party, and a build contacts none of its own choosing. With an empty list the browser gathers the device's local
 * addresses only: enough for two devices that can reach each other's local addresses (one network, one tailnet),
 * and not, in general, for two devices behind different networks.
 *
 * Naming a server is the operator's choice, made at build time as the other VITE_ settings are (src/rtc/feature.ts):
 * VITE_WEBRTC_ICE_SERVERS holds a JSON array of RTCIceServer objects, `[{"urls": "stun:HOST:PORT"}]`. Each address
 * starts with stun:, stuns:, turn: or turns:, in any case. A TURN server needs a username and a credential and a STUN
 * server takes none. Anything else refuses the whole setting, with every reason, and the build uses no servers at
 * all: a list that is half applied would contact hosts the operator did not mean to.
 *
 * Every peer connection in the app is made with peerConnectionConfig(), so this file is the one place a server can
 * come from (tests/unit/node/wp-ice-servers.test.ts holds the source to that). Anything that makes a peer connection
 * later takes its servers from here too.
 */

/** The build-time variable that names the servers. */
export const ICE_SERVERS_VARIABLE = 'VITE_WEBRTC_ICE_SERVERS'

export interface IceServersSetting {
  /** What to give RTCPeerConnection: empty when nothing is set, and when anything set was refused. */
  servers: RTCIceServer[]
  /** Why the setting was refused, one entry per reason; empty when it was accepted or not set. */
  problems: string[]
}

type IceScheme = 'stun' | 'stuns' | 'turn' | 'turns'

interface IceUrl {
  scheme: IceScheme
  /** The host as written: a name, an IPv4 address, or an IPv6 address in brackets. */
  host: string
  port: number | null
}

const SCHEME_NAMES: Record<IceScheme, string> = {
  stun: 'STUN',
  stuns: 'STUN over TLS',
  turn: 'TURN',
  turns: 'TURN over TLS',
}

const FIELDS = new Set(['urls', 'username', 'credential'])

/** Nothing set: no servers, and nothing to say. A new object each time, so that no caller shares an array with another. */
const none = (): IceServersSetting => ({ servers: [], problems: [] })

/** An address as RFC 7064 and 7065 write it: scheme, host, optional port, and for TURN an optional transport. */
function parseIceUrl(url: unknown): IceUrl | string {
  if (typeof url !== 'string') return 'is not a string'
  const match = /^(stuns?|turns?):([^?]*)(?:\?(.*))?$/is.exec(url)
  if (!match) return 'does not start with stun:, stuns:, turn: or turns:'
  const scheme = match[1]!.toLowerCase() as IceScheme
  const hostAndPort = match[2]!
  const query = match[3]
  // Nothing of the address is repeated in these reasons: one that held a user name and password must not reach a log.
  if (/[\s@#/\\]/.test(hostAndPort)) {
    return `must be ${scheme}:host or ${scheme}:host:port, with no //, space, user name or password in it`
  }
  const parts = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?)(?::([0-9]{1,5}))?$/.exec(hostAndPort)
  if (!parts) return `has no usable host: write ${scheme}:host or ${scheme}:host:port`
  const port = parts[2] === undefined ? null : Number(parts[2])
  if (port !== null && (port < 1 || port > 65535)) return 'has a port outside 1 to 65535'
  if (query !== undefined) {
    if (!scheme.startsWith('turn')) return 'has a ? in it: only turn: and turns: addresses take ?transport=udp or ?transport=tcp'
    if (query !== 'transport=udp' && query !== 'transport=tcp') return 'has a query other than ?transport=udp or ?transport=tcp'
  }
  return { scheme, host: parts[1]!, port }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One entry of the setting: the server it describes, or the reasons it was refused, which it adds to `problems`. */
function parseEntry(entry: unknown, number: number, problems: string[]): RTCIceServer | null {
  const where = `entry ${number}`
  if (!isObject(entry)) {
    problems.push(`${where} is not an object: write {"urls": "stun:host:3478"}`)
    return null
  }
  const before = problems.length

  const unknown = Object.keys(entry).filter((key) => !FIELDS.has(key))
  if (unknown.length > 0) {
    const named = unknown.slice(0, 3).map((key) => JSON.stringify(key.slice(0, 30))).join(', ')
    problems.push(`${where} has ${named}: an ICE server has urls, username and credential, and nothing else`)
  }

  const urls = typeof entry['urls'] === 'string' ? [entry['urls']] : entry['urls']
  if (!Array.isArray(urls) || urls.length === 0) {
    problems.push(`${where} has no urls: give one address as a string, or a list of them`)
  } else {
    urls.forEach((url, index) => {
      const parsed = parseIceUrl(url)
      if (typeof parsed === 'string') problems.push(`${where}, url ${index + 1} ${parsed}`)
    })
    // By the scheme as written, so that an address refused for its host or port still gets the right rule for its credentials.
    const kinds = urls.map((url) => (typeof url !== 'string' ? null : /^turns?:/i.test(url) ? 'turn' : /^stuns?:/i.test(url) ? 'stun' : null))
    const given = (field: string) => typeof entry[field] === 'string' && entry[field] !== ''
    if (kinds.includes('turn')) {
      if (!(given('username') && given('credential'))) {
        problems.push(`${where} is a TURN server, which needs both a username and a credential, and neither may be empty`)
      }
    } else if (kinds.every((kind) => kind === 'stun') && ('username' in entry || 'credential' in entry)) {
      problems.push(`${where} has a username or a credential, which only turn: and turns: servers take`)
    }
  }

  if (problems.length > before) return null
  const written = entry['urls'] as string | string[]
  return copyServer({
    urls: typeof written === 'string' ? lowerScheme(written) : written.map(lowerScheme),
    username: entry['username'] as string | undefined,
    credential: entry['credential'] as string | undefined,
  })
}

/** A scheme is read without regard to case (RFC 3986), and a browser is handed it in lower case. */
function lowerScheme(url: string): string {
  return url.replace(/^[A-Za-z]+(?=:)/, (scheme) => scheme.toLowerCase())
}

/** A copy that holds only what RTCPeerConnection reads, with `urls` in the shape it was written in. */
function copyServer(server: RTCIceServer): RTCIceServer {
  const copy: RTCIceServer = { urls: typeof server.urls === 'string' ? server.urls : [...server.urls] }
  if (server.username !== undefined) copy.username = server.username
  if (server.credential !== undefined) copy.credential = server.credential
  return copy
}

/**
 * The servers a setting names. `raw` is the variable's text: unset, or empty, is the default, no servers, and says
 * nothing. A setting that is not valid gives no servers and says why in `problems`.
 */
export function parseIceServers(raw: unknown): IceServersSetting {
  if (raw === undefined || raw === null) return none()
  if (typeof raw !== 'string') return { servers: [], problems: ['it is not text'] }
  const text = raw.trim()
  if (text === '') return none()

  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    // The parser's own message is left out: it quotes part of the text, which may hold a credential.
    return { servers: [], problems: ['it is not valid JSON: write it on one line, with double quotes, and wrap it in single quotes in a shell'] }
  }
  if (!Array.isArray(value)) {
    return { servers: [], problems: ['it must be a JSON array of ICE servers: [{"urls": "stun:host:3478"}]'] }
  }

  const problems: string[] = []
  const servers: RTCIceServer[] = []
  value.forEach((entry, index) => {
    const server = parseEntry(entry, index + 1, problems)
    if (server) servers.push(server)
  })
  return problems.length > 0 ? { servers: [], problems } : { servers, problems }
}

/** The hosts a list will contact, each once, as `host:port (STUN)`: no credential and no other part of an address. */
export function iceServerHosts(servers: readonly RTCIceServer[]): string[] {
  const hosts = new Set<string>()
  for (const server of servers) {
    for (const url of ([] as string[]).concat(server.urls)) {
      const parsed = parseIceUrl(url)
      if (typeof parsed === 'string') continue
      hosts.add(`${parsed.host}${parsed.port === null ? '' : `:${parsed.port}`} (${SCHEME_NAMES[parsed.scheme]})`)
    }
  }
  return [...hosts]
}

/**
 * The peer connection configuration for a setting, as a function to call where a peer connection is made. The first
 * call says once what the setting means for the network: the hosts a non-empty list will contact, or why a setting
 * was refused. The default, no servers, says nothing. Each call returns a new object.
 */
export function createPeerConnectionConfig(
  raw: unknown,
  log: Pick<Console, 'info' | 'warn'> = console,
): () => RTCConfiguration {
  const setting = parseIceServers(raw)
  let said = false
  return () => {
    if (!said) {
      said = true
      if (setting.problems.length > 0) {
        log.warn(
          `[rtc] ${ICE_SERVERS_VARIABLE} is not used, so the live preview uses no ICE servers: ${setting.problems.join('; ')}. `
          + 'Only devices that can reach each other\'s local addresses will connect.',
        )
      } else if (setting.servers.length > 0) {
        log.info(
          `[rtc] ${ICE_SERVERS_VARIABLE} names ICE servers. The live preview will contact ${iceServerHosts(setting.servers).join(', ')}; `
          + 'each is told the public address this device connects from.',
        )
      }
    }
    return { iceServers: setting.servers.map(copyServer) }
  }
}

/** The configuration of this build. Every RTCPeerConnection in the app is made with it. */
export const peerConnectionConfig = createPeerConnectionConfig(import.meta.env?.VITE_WEBRTC_ICE_SERVERS)
