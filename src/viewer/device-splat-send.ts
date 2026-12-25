/**
 * "Send to server": a splat made on this device, sent to the Scan server as a scan's splat layer (G18). The server turns
 * SplatKit's PLY into `<base>.splat.glb` beside the scan (POST /scans/:filename/splat-layer,
 * server/layers/device_splat_route.ts), and every editor of the scan then draws it as the scan's splat layer.
 *
 * Both panels send through here: the Mac's "Solve on this Mac" (./mac-splat-panel.ts) a splat solved from the scan's own
 * frames, and the iPhone's solved splat (viewer.ts showSolvedSplat) one made from a capture of its own. The PLY goes, not
 * the SPZ: the server cannot read SPZ. Only the scan's owner may send one.
 *
 * The header goes first, alone (`check=1`), so a splat the server would refuse is refused in words before the rest is
 * sent: a refusal sent while a large upload is still going can reach the page as a closed connection instead.
 *
 * DOM-free: no element is touched here, so the words each outcome gives can be tested in Node.
 */
import { SPLAT_BUDGETS } from './splat-budget.ts'

export type DeviceSplatTrained = 'scan-session' | 'own-session'

export interface SplatLayerUpload {
  /** The scan's file name, `<base>.glb`. */
  scanFile: string
  /** `scan-session`: solved from this scan's frames. `own-session`: made from a capture of its own. */
  trained: DeviceSplatTrained
  /** Rows at the end of the PLY that are the background shell, which the layer leaves out. */
  background: number
  /** The capture session the splat was solved from, kept in the layer's record. */
  sessionId?: string | null
}

/** The server path an upload goes to, as the route reads it. */
export function splatLayerPath(upload: SplatLayerUpload, check = false): string {
  const query = new URLSearchParams({ trained: upload.trained, background: String(Math.max(0, Math.floor(upload.background))) })
  if (upload.sessionId && /^sess-[a-z0-9-]+$/.test(upload.sessionId)) query.set('session', upload.sessionId)
  if (check) query.set('check', '1')
  return `/scans/${encodeURIComponent(upload.scanFile)}/splat-layer?${query}`
}

/** What a panel says while the splat goes to the server. */
export const SENDING_SPLAT_TEXT = 'Sending the splat to the server…'

export type SplatSendOutcome =
  | { ok: true, replaced: boolean, gaussians: number, text: string }
  | { ok: false, text: string }

/** The longest header the server reads (server/layers/device_splat.ts). */
const HEADER_MAX_BYTES = 64 * 1024

/** The bytes of a PLY up to and including its end_header line, or null when its first 64 KiB hold none. */
export function plyHeaderBytes(head: Uint8Array): Uint8Array | null {
  const text = Array.from(head.subarray(0, HEADER_MAX_BYTES), (byte) => String.fromCharCode(byte)).join('')
  const match = /end_header\r?\n/.exec(text)
  return match ? head.subarray(0, match.index + match[0].length) : null
}

function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`
}

/** A server's message, kept to a sentence's length: it is not trusted to keep it short. */
function short(value: unknown): string {
  const text = typeof value === 'string' ? value : ''
  return text.length > 300 ? `${text.slice(0, 300)}…` : text
}

/**
 * Where sign-in is off: the owner token of the scan's world would let the send in, but nothing there gives anyone the
 * owner's link. Share gives a caller only the links at or below its own role, which on an open install is an editor's
 * (server/world/world_access.ts). With sign-in on, any allowlisted account may send a scan that records no owner its
 * splat.
 */
const SPLAT_NEEDS_SIGN_IN = 'Sending a scan its splat needs sign-in, which is off on this server. Once it is on, sign in with your Companion Account, then send it again.'

/**
 * What a 401 says, by the credential the server says is missing (server/main.ts deviceSplatOwnerGate, and the session
 * guard in front of it), so that what it asks for can work in the mode the server is in. With sign-in on, the session:
 * an owner's link cannot help there, as a URL token never counts for a POST. With sign-in off, the owner token of the
 * scan's world, which nothing there hands out: {@link SPLAT_NEEDS_SIGN_IN}.
 */
function missingCredentialText(code: unknown): string {
  if (code === 'needs-session') return 'Only the scan\'s owner can send it a splat. Sign in with your Companion Account, then send it again.'
  if (code === 'needs-owner-token') return SPLAT_NEEDS_SIGN_IN
  return 'Only the scan\'s owner can send it a splat, and the server did not take this send as the owner\'s.'
}

/**
 * What a 408 says, by the limit on the upload that stopped it (server/layers/device_splat_route.ts): a pause too long
 * (`timeout`), which another try may get past, or a rate too low for the server to wait for (`too-slow`, `too-long`),
 * which the same connection would meet again.
 */
function stoppedUploadText(code: unknown): string {
  if (code === 'too-slow' || code === 'too-long') {
    return 'The upload was too slow for the server, which makes one splat at a time. Send it again over a faster connection.'
  }
  return 'The upload stopped before it ended. Try again.'
}

/** What a refusal says to the person who sent the splat. */
export function sendRefusalText(status: number, body: unknown): string {
  const said = short((body as { error?: unknown } | null)?.error)
  if (status === 401) return missingCredentialText((body as { code?: unknown } | null)?.code)
  // `not-owner` is sign-in on: the scan records the account that made it, and this is another. Else it is sign-in off.
  if (status === 403 && (body as { code?: unknown } | null)?.code === 'not-owner') {
    return 'Only the Companion Account that made this scan can send it a splat. Sign in with that account, then send it again.'
  }
  // A `role` comes with the world's refusal of a lower link (server/world/world_access.ts worldRoleDenial). The owner
  // gate asks the world only with sign-in off.
  if (status === 403 && typeof (body as { role?: unknown } | null)?.role === 'string') return `This link isn't the scan owner's. ${SPLAT_NEEDS_SIGN_IN}`
  if (status === 403) return 'Only the scan\'s owner can send it a splat, and this link is not the owner\'s.'
  if (status === 404) return 'The server no longer has this scan.'
  if (status === 408) return stoppedUploadText((body as { code?: unknown } | null)?.code)
  if (status === 503) return 'The server is making another splat into a layer. Try again in a moment.'
  if (said && (status === 400 || status === 413 || status === 415 || status === 422)) return `The server did not take this splat. ${said}`
  return `The server could not make this splat into a layer (HTTP ${status}).`
}

/** What the person sees once the server has the layer. */
export function sentText(gaussians: number, replaced: boolean): string {
  return `Sent: the scan's splat layer now holds ${gaussians.toLocaleString('en-US')} Gaussians`
    + (replaced ? ', in place of the one it had.' : '.')
}

export interface SendDeviceSplatOptions {
  upload: SplatLayerUpload
  /** The splat's PLY, as SplatKit wrote it. */
  ply: Blob
  /** The URL to request for a server path, with the page's credentials: apiUrl, and the editor's token where it has one. */
  url: (path: string) => string
  /** What is said of a request that failed, from its status (0 for no answer) and the words here: ../ui/fp/failure-text.ts. */
  failed: (status: number, words: string) => Promise<string>
  fetcher?: typeof fetch
  signal?: AbortSignal
  onPhase?: (phase: 'checking' | 'sending') => void
}

async function answer(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

const CONNECTION_ENDED = 'The connection to the server ended before it answered. Try again.'

/** Sends the splat: its header to be checked, then all of it. Never throws but for an abort. */
export async function sendDeviceSplat(options: SendDeviceSplatOptions): Promise<SplatSendOutcome> {
  const { upload, ply, url, failed, signal } = options
  const fetcher = options.fetcher ?? ((input, init) => fetch(input, init))
  const budget = SPLAT_BUDGETS.desktop
  if (ply.size > budget.maxBytes) {
    return { ok: false, text: `This splat is ${megabytes(ply.size)}, more than the ${megabytes(budget.maxBytes)} the server takes for one splat.` }
  }
  const header = plyHeaderBytes(new Uint8Array(await ply.slice(0, HEADER_MAX_BYTES).arrayBuffer()))
  if (!header) return { ok: false, text: 'This splat\'s file is not a PLY the server can read.' }
  const post = (path: string, body: Blob | Uint8Array<ArrayBuffer>) =>
    fetcher(url(path), { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' }, signal })
  const refused = async ({ status }: Response, body: unknown): Promise<SplatSendOutcome> =>
    ({ ok: false, text: await failed(status, sendRefusalText(status, body)) })
  try {
    options.onPhase?.('checking')
    const checked = await post(splatLayerPath(upload, true), new Uint8Array(header))
    if (!checked.ok) return await refused(checked, await answer(checked))
    await checked.body?.cancel()
    options.onPhase?.('sending')
    const sent = await post(splatLayerPath(upload), ply)
    const body = await answer(sent)
    if (!sent.ok) return await refused(sent, body)
    const layer = (body as { layer?: { count?: unknown }, replaced?: unknown } | null)
    const gaussians = typeof layer?.layer?.count === 'number' ? layer.layer.count : 0
    const replaced = layer?.replaced === true
    return { ok: true, replaced, gaussians, text: sentText(gaussians, replaced) }
  } catch (error) {
    if (signal?.aborted) throw error
    return { ok: false, text: await failed(0, CONNECTION_ENDED) }
  }
}
