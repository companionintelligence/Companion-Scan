import { apiCredentials, apiUrl, appHasNoServer, capturePlaceRequest } from '../shared/api-base.ts'

// Keep an operator-approved model choice in this conversation only. No worker
// addresses, shared links, scene data or tokens in the catalog request.
function approvedCatalog(value: unknown): value is { models: string[]; defaultModel: string } {
  const data = value as { models?: unknown; defaultModel?: unknown } | null
  return Array.isArray(data?.models) && data.models.length > 0 && data.models.length <= 64 &&
    data.models.every(id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:@+/-]{0,199}$/.test(id) &&
      !/(?:^|[.:@+/-])cloud(?:$|[.:@+/-])|^auto(?:$|[:@])|:\/\//i.test(id)) &&
    data.models.includes(data.defaultModel)
}

export function sceneModel(parent: HTMLElement, scopeKey: () => string | undefined) {
  const details = document.createElement('details')
  details.className = 'sc-models'
  const summary = document.createElement('summary')
  const current = document.createElement('strong')
  summary.append('AI model', current)
  const note = document.createElement('p')
  note.setAttribute('role', 'status')
  const select = document.createElement('select')
  select.setAttribute('aria-label', 'AI model for this conversation')
  details.append(summary, select, note)
  parent.prepend(details)
  let pending: AbortController | undefined
  let owner: string | undefined
  let choice: string | undefined
  let approved: string[] = []
  let rejected = false
  let busy = false
  let currentSession: (() => boolean) | undefined
  const valid = () => !!owner && owner === scopeKey() && !!currentSession?.()
  function cancel() {
    pending?.abort()
    pending = undefined
  }
  function reset() {
    cancel()
    details.open = false
    select.replaceChildren()
    select.hidden = true
    note.textContent = ''
    currentSession = undefined
    approved = []
    choice = undefined
    rejected = false
    current.textContent = 'Server default'
  }
  function update(disabled: boolean) {
    const next = scopeKey()
    if (next !== owner || (currentSession && !currentSession())) {
      reset()
      owner = next
    }
    details.hidden = !next
    busy = disabled
    select.disabled = busy
  }
  function choose(id: string) {
    if (!valid() || busy || (id && !approved.includes(id))) return false
    select.value = id
    choice = id || undefined
    rejected = false
    current.textContent = choice ?? 'Server default'
    return true
  }
  select.onchange = () => { choose(select.value) }
  function offerModels(label: string) {
    select.replaceChildren(new Option(label, ''),
      ...approved.map(id => new Option(id, id)))
    if (rejected) {
      const prompt = new Option('Choose a replacement', '?', true, true)
      prompt.disabled = true
      select.prepend(prompt)
      select.selectedIndex = 0
    }
    select.hidden = false
  }
  async function load() {
    cancel()
    if (!owner || scopeKey() !== owner || approved.length) return
    currentSession = capturePlaceRequest()
    select.hidden = true
    const request = pending = new AbortController()
    const timer = window.setTimeout(() => request.abort(), 8000)
    note.textContent = 'Checking Hub models…'
    try {
      if (appHasNoServer()) throw Error()
      const res = await fetch(apiUrl('/capture/ask/models'), {
        credentials: apiCredentials(), cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: request.signal,
      })
      const catalog: unknown = res.ok ? await res.json() : null
      if (pending !== request || !valid()) return
      if (res.status === 401 || res.status === 403) {
        note.textContent = 'Sign in to Scan to choose a Hub model.'
        return
      }
      if (!approvedCatalog(catalog)) throw Error()
      approved = [...new Set(catalog.models)]
      offerModels('Server default · ' + catalog.defaultModel)
      note.textContent = 'Applies to your next Hub question in this conversation.'
    } catch {
      if (pending === request && valid()) {
        // Keep the rejected turn blocked until the user explicitly chooses a
        // replacement. The server default needs no model ID or catalog entry.
        if (rejected) offerModels('Server default')
        note.textContent = 'Model list unavailable. Reopen to try again or use the server default.'
      }
    } finally {
      window.clearTimeout(timer)
      if (pending === request) pending = undefined
    }
  }
  details.ontoggle = () => details.open ? void load() : cancel()
  reset()
  return {
    async options() {
      if (currentSession && !currentSession()) reset()
      await load()
      if (!valid() || select.hidden) return { error: note.textContent || 'Reopen to check models.' }
      return { ids: [...approved], selected: choice }
    },
    choose, update, reset,
    // A rejected ID is no longer a valid choice. Drop the cached list, not
    // the conversation or the draft. Never retry under a different model.
    reject() {
      if (!valid() || !choice) return
      cancel()
      approved = []
      rejected = true
      choice = undefined
      select.replaceChildren()
      select.hidden = true
      current.textContent = 'Choose again'
      details.open = false
    },
    close: () => { cancel(); details.open = false },
    selected: () => !valid() ? undefined : rejected ? null : choice,
  }
}
