/**
 * The Spatial Editor's SHARE menu: three entries, each copying one of the place's existing
 * share links (viewer, commenter, editor). A role with no link here is disabled and says
 * "Coming soon". Nothing is minted in this module. The links come from
 * GET /worlds/:slug/share, which the viewer fetches and passes in.
 *
 * The phone-scan link is not one of the three entries. The viewer renders it in the Navigate
 * menu, because its QR helpers live with the viewer.
 *
 * After those three, "Open on another device" (./device-entry.ts) gives this Place's editor address with no key on it,
 * as a QR code. Then "Connect an AI agent" opens agents.html for this Place (agentsPageHref): the setup for the agent
 * MCP server (server/agent_mcp/).
 */
import { clearCopyFallback, copyText } from '../ui/copy-text.ts'
import { mountOtherDevice } from './device-entry.ts'

export type ShareRole = 'viewer' | 'commenter' | 'editor'

export const SHARE_ENTRIES: ReadonlyArray<{ id: string; role: ShareRole; note: string }> = [
  { id: 'share-entry-view', role: 'viewer', note: 'Look around without changing anything.' },
  { id: 'share-entry-comment', role: 'commenter', note: 'Leave review notes; the place stays unchanged.' },
  { id: 'share-entry-edit', role: 'editor', note: 'Change this place and its objects.' },
]

export interface ShareMenu {
  /**
   * Shows the place's links. Pass a failure message instead when the links did not load. `onScreen` is the query that
   * names the Place shown, which is not always in the page's address (./device-link.ts).
   */
  apply: (links: Partial<Record<ShareRole, string>> | null, onScreen: string, failure?: string) => void
  /** Drops every link and shows the entries loading. A Place switch calls this, so no last-Place link stays copyable. */
  clear: () => void
}

export function mountShareMenu(): ShareMenu {
  for (const entry of SHARE_ENTRIES) {
    document.getElementById(entry.id)?.addEventListener('click', (event) => {
      copyEntry(event.currentTarget as HTMLButtonElement)
    })
  }
  const list = document.getElementById('share-links')
  const device = list ? mountOtherDevice(list, document.getElementById('share-agents')) : null
  // A link shown for a copy by hand, and the code, do not stay up once the menu is shut.
  document.getElementById('share-menu')?.addEventListener('toggle', (event) => {
    if ((event.currentTarget as HTMLDetailsElement).open) return
    clearCopyFallback()
    device?.close()
  })

  const apply = (links: Partial<Record<ShareRole, string>> | null, onScreen: string, failure?: string): void => {
    for (const entry of SHARE_ENTRIES) {
      const url = failure ? undefined : links?.[entry.role]
      const status = failure ?? (url ? entry.note : 'Coming soon')
      setEntry(entry.id, url, status, entry.note)
    }
    setAgentsLink(failure ? null : links)
    device?.show(failure ? null : links, onScreen)
  }

  const clear = (): void => {
    clearCopyFallback()
    device?.reset()
    for (const entry of SHARE_ENTRIES) setEntry(entry.id, undefined, 'Loading…', entry.note)
  }

  return { apply, clear }
}

/**
 * Keep the Place name without copying a generated share credential into the link.
 * An editor already working via a link can keep their explicit credential.
 */
export function agentsPageHref(links: Partial<Record<ShareRole, string>> | null, search = ''): string {
  for (const role of ['editor', 'viewer'] as const) {
    const link = links?.[role]
    if (!link) continue
    try {
      const url = new URL(link, 'http://localhost')
      const world = url.searchParams.get('world')
      if (!world) continue
      const query = new URLSearchParams({ world })
      const page = new URLSearchParams(search)
      const token = page.get('token')
      if (token && page.get('world') === world && token === url.searchParams.get('token') && role === 'editor') query.set('token', token)
      return `/agents.html?${query.toString()}`
    } catch { /* not a link */ }
  }
  return '/agents.html'
}

function setAgentsLink(links: Partial<Record<ShareRole, string>> | null): void {
  const anchor = document.getElementById('share-agents') as HTMLAnchorElement | null
  if (anchor) anchor.href = agentsPageHref(links, globalThis.location?.search)
}

function setEntry(id: string, url: string | undefined, status: string, note: string): void {
  const button = document.getElementById(id) as HTMLButtonElement | null
  const noteEl = button?.querySelector<HTMLElement>('.share-entry-note')
  if (!button || !noteEl) return
  button.dataset['url'] = url ?? ''
  button.dataset['note'] = note
  button.disabled = !url
  noteEl.textContent = status
}

/** Copies an entry's link and says so in the entry's note for a moment. */
function copyEntry(button: HTMLButtonElement): void {
  const url = button.dataset['url']
  const noteEl = button.querySelector<HTMLElement>('.share-entry-note')
  if (!url || !noteEl) return
  const restore = button.dataset['note'] ?? ''
  // The link carries its role's key, so a field for a copy by hand is drawn blurred.
  void copyText(url, { after: button, secret: true }).then((outcome) => {
    // Not for an entry a Place switch reset or refilled in the meantime: that link and note are the last Place's.
    if (button.dataset['url'] !== url) {
      clearCopyFallback()
      return
    }
    noteEl.textContent = outcome === 'copied' ? 'Link copied' : 'Copy it below'
    setTimeout(() => { if (button.dataset['url'] === url) noteEl.textContent = restore }, 1500)
  })
}
