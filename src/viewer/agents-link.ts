/**
 * The address of the assistant setup page (agents.html) for the place on screen, which Share > Ask an AI opens in a
 * browser.
 * Keep the Place name without copying a generated share credential into the link.
 * An editor already working via a link can keep their explicit credential.
 */
export function agentsPageHref(links: Partial<Record<string, string>> | null, search = ''): string {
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
