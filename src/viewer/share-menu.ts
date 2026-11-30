/**
 * The Spatial Editor's SHARE menu: three entries, each copying one of the place's existing
 * share links (viewer, commenter, editor). A role with no link here is disabled and says
 * "Coming soon". Nothing is minted in this module. The links come from
 * GET /worlds/:slug/share, which the viewer fetches and passes in.
 *
 * The phone-scan link is not one of the three entries. The viewer renders it in the Navigate
 * menu, because its QR helpers live with the viewer.
 *
 * Below them, "Connect an AI agent" opens agents.html for this Place (agentsPageHref): the setup for the
 * agent MCP server (server/agent_mcp/).
 */

export type ShareRole = 'viewer' | 'commenter' | 'editor'

export const SHARE_ENTRIES: ReadonlyArray<{ id: string; role: ShareRole; note: string }> = [
  { id: 'share-entry-view', role: 'viewer', note: 'Look around without changing anything.' },
  { id: 'share-entry-comment', role: 'commenter', note: 'Leave review notes; the place stays unchanged.' },
  { id: 'share-entry-edit', role: 'editor', note: 'Change this place and its objects.' },
]

export interface ShareMenu {
  /** Shows the place's links. Pass a failure message instead when the links did not load. */
  apply: (links: Partial<Record<ShareRole, string>> | null, failure?: string) => void
  /** Drops every link and shows the entries loading. A Place switch calls this, so no last-Place link stays copyable. */
  clear: () => void
}

export function mountShareMenu(): ShareMenu {
  for (const entry of SHARE_ENTRIES) {
    document.getElementById(entry.id)?.addEventListener('click', (event) => {
      copyEntry(event.currentTarget as HTMLButtonElement)
    })
  }

  const apply = (links: Partial<Record<ShareRole, string>> | null, failure?: string): void => {
    for (const entry of SHARE_ENTRIES) {
      const url = failure ? undefined : links?.[entry.role]
      const status = failure ?? (url ? entry.note : 'Coming soon')
      setEntry(entry.id, url, status, entry.note)
    }
    setAgentsLink(failure ? null : links)
  }

  const clear = (): void => {
    for (const entry of SHARE_ENTRIES) setEntry(entry.id, undefined, 'Loading…', entry.note)
  }

  return { apply, clear }
}

/**
 * Points "Connect an AI agent" (agents.html) at this Place, with the best token the caller has: the edit link's, which
 * lets the page read the Place's view token for the agent, else the view link's, which the page then uses itself.
 */
export function agentsPageHref(links: Partial<Record<ShareRole, string>> | null): string {
  for (const role of ['editor', 'viewer'] as const) {
    const link = links?.[role]
    if (!link) continue
    try {
      const url = new URL(link, 'http://localhost')
      const world = url.searchParams.get('world')
      if (!world) continue
      const query = new URLSearchParams({ world })
      const token = url.searchParams.get('token')
      if (token) query.set('token', token)
      return `/agents.html?${query.toString()}`
    } catch { /* not a link */ }
  }
  return '/agents.html'
}

function setAgentsLink(links: Partial<Record<ShareRole, string>> | null): void {
  const anchor = document.getElementById('share-agents') as HTMLAnchorElement | null
  if (anchor) anchor.href = agentsPageHref(links)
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
  const flash = (text: string) => {
    noteEl.textContent = text
    // Not over an entry a Place switch reset or refilled in the meantime: its note is that Place's now.
    setTimeout(() => { if (button.dataset['url'] === url) noteEl.textContent = restore }, 1500)
  }
  navigator.clipboard.writeText(url).then(() => flash('Link copied'), () => flash('Copy failed'))
}
