/**
 * The splats a person adds to a Place in Splat tools → External splat, and how a Place keeps them across a reload.
 *
 * A Place keeps what a person does to it in its patch log (`EditPatch`, src/world/types.ts): POST /worlds/:slug/patches,
 * replayed by every reader on load. The log already has a scope for this, 'layer', which nothing wrote before. A splat
 * loaded from an address is kept as one: its `targetId` is {@link PLACE_SPLAT_PREFIX} and the address, its `label` the
 * name shown in the list, and its `visible` says whether it is in the Place (true when added, false when taken out). The
 * last patch of an address decides, so adding one again after taking it out brings it back.
 *
 * The editor lists a Place's kept splats when the Place loads and draws one when a person asks for it (Show), as it does
 * the trained splat: opening a Place never fetches, on its own, an address someone else typed.
 *
 * A splat loaded from a file on this computer is not kept: the server has no route that stores a file for a Place, and
 * the editor says so on its row.
 *
 * Pure, so the rules are tested without a page (tests/unit/server/editor_scan_layers.test.ts).
 */
import type { EditPatch } from '../world/types.ts'
import { MAX_LABEL_CHARS, squeezeText } from '../shared/tag-limits.ts'

/** The start of the targetId of every splat a Place keeps, so its patches are told from any other 'layer' patch. */
export const PLACE_SPLAT_PREFIX = 'place-splat:'

/** A splat the Place keeps: its address and the name its row shows. */
export interface PlaceSplatLayer {
  targetId: string
  url: string
  label: string
}

/** The targetId the Place keeps the splat at `url` under. */
export function placeSplatTargetId(url: string): string {
  return `${PLACE_SPLAT_PREFIX}${url}`
}

/**
 * The longest label a kept splat's patch carries. The tag-crud work's patch route refuses a tag's label (scope 'object'
 * or 'thing') past MAX_LABEL_CHARS, 80 (TAM-11, src/shared/tag-limits.ts), and takes a 'layer' patch's label at any
 * length. Cut to 80, the patch is valid under either rule: that one, or a cap on every scope's label. A splat's label is
 * its file name, which can be longer.
 */
export const PLACE_SPLAT_LABEL_MAX = MAX_LABEL_CHARS

/**
 * A splat's label as a patch stores it: white space squeezed and trimmed, then cut to {@link PLACE_SPLAT_LABEL_MAX}, the
 * limit and squeeze a tag's label gets (src/shared/tag-limits.ts). Unlike cleanLabel there, the cut does not split a
 * character made of two UTF-16 units, which would leave half of it.
 */
export function placeSplatLabel(raw: string): string {
  const squeezed = squeezeText(raw)
  if (squeezed.length <= PLACE_SPLAT_LABEL_MAX) return squeezed
  const last = squeezed.charCodeAt(PLACE_SPLAT_LABEL_MAX - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? PLACE_SPLAT_LABEL_MAX - 1 : PLACE_SPLAT_LABEL_MAX
  return squeezed.slice(0, end).trim()
}

/**
 * The body of the patch that adds the splat at `url` to the Place (`visible: true`) or takes it out (`false`). The label
 * is cut to the patch route's limit here, so a splat with a long file name can be kept, and one kept before the limit
 * can still be taken out.
 */
export function placeSplatPatch(url: string, label: string, visible: boolean): { scope: 'layer'; targetId: string; label: string; visible: boolean } {
  return { scope: 'layer', targetId: placeSplatTargetId(url), label: placeSplatLabel(label), visible }
}

/**
 * The splats a Place keeps, from its patch log: each address whose last patch with a `visible` says true, in the order
 * they were first added. The label is the last one given.
 */
export function placeSplatLayers(patches: readonly EditPatch[] | null | undefined): PlaceSplatLayer[] {
  const latest = new Map<string, PlaceSplatLayer & { visible: boolean }>()
  for (const patch of patches ?? []) {
    if (!patch || patch.scope !== 'layer' || typeof patch.targetId !== 'string') continue
    if (!patch.targetId.startsWith(PLACE_SPLAT_PREFIX)) continue
    const url = patch.targetId.slice(PLACE_SPLAT_PREFIX.length)
    if (!url) continue
    const seen = latest.get(patch.targetId)
    const label = typeof patch.label === 'string' && patch.label !== '' ? patch.label : seen?.label ?? splatLabelOf(url)
    const visible = typeof patch.visible === 'boolean' ? patch.visible : seen?.visible ?? false
    if (seen) {
      seen.label = label
      seen.visible = visible
    } else {
      latest.set(patch.targetId, { targetId: patch.targetId, url, label, visible })
    }
  }
  return [...latest.values()].filter((layer) => layer.visible).map(({ targetId, url, label }) => ({ targetId, url, label }))
}

/** The access token's query parameter (src/shared/access-token.ts): a credential, never written into a Place. */
const TOKEN_PARAMETERS = ['token']

/**
 * The address a typed splat URL is kept under, or why it cannot be kept. A path on the Scan server (`/scans/...`) and a
 * web address (http or https) can be kept. The access token is taken out of either, since the patch log is readable by
 * everyone the Place is shared with; an address with a user name or password in it is not kept at all.
 */
export function keptSplatUrl(typed: string): { ok: true; url: string } | { ok: false; reason: string } {
  const value = typed.trim()
  if (!value) return { ok: false, reason: 'There is no address.' }
  const serverPath = value.startsWith('/') && !value.startsWith('//')
  let parsed: URL
  try {
    parsed = new URL(value, 'https://server.invalid')
  } catch {
    return { ok: false, reason: 'It is not an address.' }
  }
  if (!serverPath && parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only a web address or a path on the Scan server can be kept in the Place.' }
  }
  if (!serverPath && !/^https?:\/\//i.test(value)) {
    return { ok: false, reason: 'Only a web address or a path on the Scan server can be kept in the Place.' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'The address has a user name or password in it, which the Place would show to everyone it is shared with.' }
  }
  for (const name of TOKEN_PARAMETERS) parsed.searchParams.delete(name)
  const url = serverPath ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.href
  return { ok: true, url }
}

/**
 * The name a splat's row shows for an address or a file: its last path segment, without the query, cut as the Place
 * keeps it ({@link placeSplatLabel}), so the row says what the patch will. A segment with no text gives the address.
 */
export function splatLabelOf(source: string): string {
  const path = source.split(/[?#]/)[0] ?? source
  const last = path.split('/').filter(Boolean).pop()
  let name: string
  try {
    name = last ? decodeURIComponent(last) : source
  } catch {
    name = last ?? source
  }
  return placeSplatLabel(name) || placeSplatLabel(source)
}

/**
 * What ✕ asks before it takes a kept splat out of the Place. The patch takes it out for everyone the Place is shared
 * with, not only this window; a drawn one can be taken off this screen alone with Hide, which the question names.
 */
export function takeOutOfPlaceQuestion(label: string, drawn: boolean): string {
  const hide = drawn ? ' To take it off this screen only, choose Hide.' : ''
  return `Take ${label} out of this Place? It is no longer listed for anyone who opens the Place.${hide}`
}

/** Where a kept address is fetched from, for its row: the web address's host, or "this server" for a Scan server path. */
export function splatAddressSource(url: string): string {
  if (url.startsWith('/') && !url.startsWith('//')) return 'this server'
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/** True when a file name or an address names a binary glTF (`.glb`), which goes through the KHR_gaussian_splatting reader. */
export function isGlbSource(source: string): boolean {
  const path = source.split(/[?#]/)[0] ?? source
  return /\.glb$/i.test(path)
}
