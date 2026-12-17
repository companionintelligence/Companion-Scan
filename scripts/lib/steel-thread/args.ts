/**
 * The command line of the steel thread (scripts/steel-thread.mjs): what each option takes, and a clear message when it is
 * wrong. Nothing here touches the network or the disk.
 */
import { NOISE_PRESET_NAMES, SYNTHETIC_ROOM_IDS } from '../eval-rooms/synthetic.ts'

export interface Options {
  help: boolean
  server: string
  seeds: number[]
  noise: string
  keyframes: number
  timeoutMs: number
  intervalMs: number
  rooms: string[]
  out: string | null
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

export const USAGE = `Steel thread: one synthetic room at a time, through the Scan server as a client sends it (docs/testing/STEEL_THREAD.md).

  node scripts/steel-thread.mjs [options]

Options:
  --server URL        loopback mock API (default http://127.0.0.1:19100)
  --seeds LIST        seeds of the synthetic rooms, comma-separated whole numbers (default 1,2)
  --noise NAME        noise preset of the synthetic scans: ${NOISE_PRESET_NAMES.join(', ')} (default medium; none is the control)
  --rooms LIST        rooms to run: ${SYNTHETIC_ROOM_IDS.join(', ')} (default all three)
  --keyframes N       keyframes per scan, 1 to 2000 (default 6)
  --timeout-ms N      longest wait for one job or one settled state, milliseconds (default 240000)
  --interval-ms N     pause between two checks of a waiting job, milliseconds (default 1000)
  --out FILE          where the JSON report goes (default test-data/steel-thread/report-<time>.json)
  --help              print this and exit
`

const FLAGS = new Set(['server', 'seeds', 'noise', 'rooms', 'keyframes', 'timeout-ms', 'interval-ms', 'out'])

function wholeNumber(flag: string, text: string, min: number, max: number): number {
  const value = Number(text)
  if (text.trim() === '' || !Number.isInteger(value) || value < min || value > max) {
    throw new UsageError(`--${flag} must be a whole number from ${min} to ${max}, not "${text}"`)
  }
  return value
}

/** The options a command line gives, with the defaults for the rest. Throws UsageError on a wrong one. */
export function parseArgs(argv: readonly string[]): Options {
  const given = new Map<string, string>()
  let help = false
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === '--help') {
      help = true
      continue
    }
    if (!token.startsWith('--')) throw new UsageError(`unexpected argument "${token}"`)
    const [name, inline] = token.slice(2).split(/=(.*)/s, 2) as [string, string | undefined]
    if (!FLAGS.has(name)) throw new UsageError(`unknown option --${name}`)
    const value = inline ?? argv[++i]
    if (value === undefined) throw new UsageError(`--${name} needs a value`)
    given.set(name, value)
  }
  if (help) {
    return { help, server: 'http://127.0.0.1:19100', seeds: [1, 2], noise: 'medium', keyframes: 6, timeoutMs: 240000, intervalMs: 1000, rooms: [...SYNTHETIC_ROOM_IDS], out: null }
  }
  const server = given.get('server') ?? 'http://127.0.0.1:19100'
  let url: URL
  try {
    url = new URL(server)
  } catch {
    throw new UsageError(`--server must be an http or https address, not "${server}"`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UsageError(`--server must be an http or https address, not "${server}"`)
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new UsageError('--server must be a loopback origin for an isolated mock Scan service')
  }
  const seeds = (given.get('seeds') ?? '1,2').split(',').map((text) => wholeNumber('seeds', text.trim(), 0, Number.MAX_SAFE_INTEGER))
  const noise = given.get('noise') ?? 'medium'
  if (!NOISE_PRESET_NAMES.includes(noise as (typeof NOISE_PRESET_NAMES)[number])) throw new UsageError(`--noise must be ${NOISE_PRESET_NAMES.join(', ')}, not "${noise}"`)
  const rooms = (given.get('rooms') ?? SYNTHETIC_ROOM_IDS.join(',')).split(',').map((text) => text.trim())
  for (const room of rooms) {
    if (!(SYNTHETIC_ROOM_IDS as readonly string[]).includes(room)) throw new UsageError(`--rooms names ${SYNTHETIC_ROOM_IDS.join(', ')}, not "${room}"`)
  }
  return {
    help: false,
    server: url.origin,
    seeds,
    noise,
    keyframes: wholeNumber('keyframes', given.get('keyframes') ?? '6', 1, 2000),
    timeoutMs: wholeNumber('timeout-ms', given.get('timeout-ms') ?? '240000', 1, 3_600_000),
    intervalMs: wholeNumber('interval-ms', given.get('interval-ms') ?? '1000', 1, 60_000),
    rooms,
    out: given.get('out') ?? null,
  }
}
