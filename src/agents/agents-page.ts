/**
 * The "Connect an AI agent" page (`/agents.html`): pick Places, pick an agent, copy its setup, test it.
 *
 * The key is each chosen Place's view token, read from GET /worlds/:slug/share as the Share menu reads it. The page is
 * opened from the editor's Share menu with that world and the editor's token (`?world=…&token=…`); a page opened with
 * a view-only link's token cannot read the share links, and uses its own token for that one Place instead.
 *
 * The test asks `/api/mcp` itself (initialize, then describe_place for each Place), over the same Streamable HTTP
 * transport an agent uses, so a green result means an agent with this key gets these answers.
 *
 * In a browser the Scan server serves this page, so its paths are the server's. The app opens the page from its own
 * bundle instead, so every read goes through apiUrl() to the Scan server set in the app, carrying the app's sign-in as
 * the editor's requests do: importing src/shared/shell-sign-in.ts puts it on them. The endpoint (agentEndpoint) names
 * that same server.
 */
import { apiBase, apiCredentials, apiUrl, editorPath } from '../shared/api-base.ts'
import { forgetFramesFromBeforeLaunch } from '../capture/held-frames.ts'
import { sayFramesFromBeforeLaunch } from '../ui/queue-notice.ts'
import '../shared/shell-sign-in.ts'
import { clearCopyFallback, copyText } from '../ui/copy-text.ts'
import { addressReach, type AgentAccess, AGENT_CLIENTS, type AgentClient, agentEndpoint, agentSetup, EXAMPLE_QUESTIONS, maskKey, REACH_TEXT, readAgentAccess } from './agent-setup.ts'

// A page of the app: it holds the run open, and deletes the camera frames an earlier run kept (../capture/held-frames.ts).
void forgetFramesFromBeforeLaunch().then(sayFramesFromBeforeLaunch)

/** A figure of the agent MCP answer contract (server/agent_mcp/answer_contract.ts), as far as the test prints it. */
interface Figure {
  value: number
  basis: string
  method: string
  confidence: string
  converted?: { value: number; unit: string }
}

/** The part of describe_place's answer the test prints (server/agent_mcp/tool_schemas.ts). */
interface DescribePlaceAnswer {
  objectCount?: Figure
  floorArea?: { area: Figure | null }
  seating?: { seats: Figure }
}

interface PlaceRow {
  slug: string
  name: string
  scans: number
  key: string | null
  /** Why no key could be read, when none could. */
  problem?: string
}

const params = new URLSearchParams(location.search)
const pageWorld = params.get('world')
const pageToken = params.get('token')
const endpoint = agentEndpoint(apiBase(), location.href)

const placesEl = document.getElementById('places')!
const tabsEl = document.getElementById('client-tabs')!
const whereEl = document.getElementById('client-where')!
const stepsEl = document.getElementById('client-steps')!
const snippetEl = document.getElementById('client-snippet')!
const notesEl = document.getElementById('client-notes')!
const copyButton = document.getElementById('copy-snippet') as HTMLButtonElement
const revealButton = document.getElementById('reveal-snippet') as HTMLButtonElement
const testButton = document.getElementById('test-connection') as HTMLButtonElement
const testResult = document.getElementById('test-result')!
const statusEl = document.getElementById('server-status')!

let places: PlaceRow[] = []
const chosen = new Set<string>()
let client: AgentClient = 'claude-code'
/** Whether the key is shown, in the snippet and in any step that carries it. */
let revealed = false

function withToken(path: string): string {
  if (!pageToken) return path
  return `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(pageToken)}`
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(apiUrl(withToken(path)), { credentials: apiCredentials() })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json() as T
}

/** The view token inside a Place's view-only link. */
function tokenOfLink(link: string | undefined): string | null {
  if (!link) return null
  try {
    return new URL(link, location.origin).searchParams.get('token') || null
  } catch {
    return null
  }
}

async function loadPlaces(): Promise<void> {
  let listed: Array<{ shareSlug: string; name: string; scanCount: number }> = []
  try {
    listed = await getJson('/worlds')
  } catch {
    // A signed-in install guards the list; the page still serves the Place it was opened for.
  }
  if (pageWorld && !listed.some((w) => w.shareSlug === pageWorld)) {
    try {
      const world = await getJson<{ shareSlug: string; name: string; scans: unknown[] }>(`/worlds/${encodeURIComponent(pageWorld)}`)
      listed.unshift({ shareSlug: world.shareSlug, name: world.name, scanCount: world.scans.length })
    } catch { /* not readable */ }
  }
  places = await Promise.all(listed.map(async (w): Promise<PlaceRow> => {
    const row: PlaceRow = { slug: w.shareSlug, name: w.name, scans: w.scanCount, key: null }
    try {
      const share = await getJson<{ links: Record<string, string> }>(`/worlds/${encodeURIComponent(w.shareSlug)}/share`)
      row.key = tokenOfLink(share.links['viewer'])
      if (!row.key) row.problem = 'This Place has no view-only link.'
    } catch {
      if (w.shareSlug === pageWorld && pageToken) row.key = pageToken
      else row.problem = 'Open this page from that Place\'s editor (Share > Connect an AI agent) to include it.'
    }
    return row
  }))
  for (const place of places) if (place.key && (!pageWorld || place.slug === pageWorld)) chosen.add(place.slug)
  if (chosen.size === 0) for (const place of places) if (place.key) chosen.add(place.slug)
  renderPlaces()
  render()
}

function renderPlaces(): void {
  placesEl.replaceChildren()
  if (places.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'warn'
    empty.textContent = 'No Place could be read. Open this page from the Spatial Editor: Share > Connect an AI agent.'
    placesEl.append(empty)
    return
  }
  for (const place of places) {
    const label = document.createElement('label')
    label.className = 'place'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = chosen.has(place.slug)
    box.disabled = !place.key
    box.addEventListener('change', () => {
      if (box.checked) chosen.add(place.slug)
      else chosen.delete(place.slug)
      render()
    })
    const name = document.createElement('span')
    name.textContent = place.name
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = place.problem ?? `${place.scans} scan${place.scans === 1 ? '' : 's'}`
    label.append(box, name, meta)
    placesEl.append(label)
  }
  // Opened from one Place, only that one is ticked: one press takes the others too.
  const includable = places.filter((p) => p.key)
  if (includable.some((p) => !chosen.has(p.slug)) && includable.length > 1) {
    const all = document.createElement('button')
    all.type = 'button'
    all.className = 'btn secondary'
    all.textContent = `Tick all ${includable.length} Places`
    all.addEventListener('click', () => {
      for (const p of includable) chosen.add(p.slug)
      renderPlaces()
      render()
    })
    placesEl.append(all)
  }
}

function currentKey(): string {
  return places.filter((p) => chosen.has(p.slug) && p.key).map((p) => p.key!).join(',')
}

function renderTabs(): void {
  tabsEl.replaceChildren()
  for (const id of AGENT_CLIENTS) {
    const setup = agentSetup(id, { url: endpoint, key: 'x' })
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-selected', String(id === client))
    button.textContent = setup.title
    if (!setup.worksOnTailnet) {
      const net = document.createElement('span')
      net.className = 'net'
      net.textContent = 'public'
      net.title = 'Needs this server on the public internet'
      button.append(net)
    }
    button.addEventListener('click', () => {
      client = id
      renderTabs()
      render()
    })
    tabsEl.append(button)
  }
}

function render(): void {
  // A snippet held out for a copy by hand is not this one once the agent, the Places or the key's visibility change.
  clearCopyFallback()
  const key = currentKey()
  const setup = agentSetup(client, { url: endpoint, key: key || '<choose a Place above>' })
  whereEl.replaceChildren()
  const strong = document.createElement('strong')
  strong.textContent = 'Where: '
  whereEl.append(strong, document.createTextNode(setup.where))
  stepsEl.replaceChildren(...setup.steps.map((text) => Object.assign(document.createElement('li'), { textContent: revealed ? text : maskKey(text, key) })))
  snippetEl.textContent = setup.snippet
  notesEl.replaceChildren(...setup.notes.map((text) => Object.assign(document.createElement('li'), { textContent: text })))
  copyButton.disabled = !key
  testButton.disabled = !key
}

/** Asked without cookies, as an agent asks: a sign-in a browser would pass with its own session shows up here. */
async function probeAccess(): Promise<AgentAccess> {
  try {
    return await readAgentAccess(await fetch(endpoint, { method: 'GET', headers: { Accept: 'text/event-stream' }, credentials: 'omit' }))
  } catch {
    return 'unreachable'
  }
}

const ACCESS_TEXT: Readonly<Record<AgentAccess, { tone: 'ok' | 'check' | 'problem'; title: string; detail: string }>> = {
  on: { tone: 'ok', title: 'Agent access is on', detail: 'This server answers agents that send a Place\'s key.' },
  off: { tone: 'problem', title: 'Agent access is off', detail: 'Set AGENT_MCP=1 in the server\'s settings and restart it. A service install reads ~/.config/cscan/env; a run from source (npm start) reads .env in the checkout. A Companion Hub store install has no switch for it in the app\'s settings yet. AGENT_MCP_URL_KEYS=1 is needed only for ChatGPT, and AGENT_MCP_PHOTOS=1 only to let agents see camera frames.' },
  'sign-in': { tone: 'check', title: 'A sign-in stands in front of this address', detail: 'An agent has no browser sign-in, so it is turned away before its key is read. On a Companion Hub, let /api/mcp through without the Hub login, or use the app\'s Private VPN address that ends in a port number, which has no Hub login.' },
  unreachable: { tone: 'problem', title: 'This address does not answer', detail: 'Check that the Scan server is running and that this device can reach it.' },
}

function renderAccess(access: AgentAccess): void {
  const view = ACCESS_TEXT[access]
  statusEl.dataset['tone'] = view.tone
  const title = document.createElement('strong')
  title.textContent = view.title
  const detail = document.createElement('p')
  detail.textContent = view.detail
  const reach = document.createElement('p')
  reach.className = 'hint'
  reach.textContent = REACH_TEXT[addressReach(endpoint)]
  statusEl.replaceChildren(title, detail, reach)
}

async function mcpCall(key: string, id: number, method: string, body: Record<string, unknown>, protocol?: string): Promise<{ result?: Record<string, unknown>; error?: { message: string }; protocol?: string }> {
  const response = await fetch(endpoint, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
      ...(protocol ? { 'MCP-Protocol-Version': protocol } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: body }),
  })
  const text = await response.text()
  let parsed: { result?: Record<string, unknown>; error?: { message: string } }
  try {
    parsed = JSON.parse(text) as typeof parsed
  } catch {
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 160)}`)
  }
  if (!response.ok && !parsed.error) throw new Error(`HTTP ${response.status}`)
  return { ...parsed, ...(typeof parsed.result?.['protocolVersion'] === 'string' ? { protocol: parsed.result['protocolVersion'] as string } : {}) }
}

function line(text: string, tone?: 'ok' | 'bad'): HTMLElement {
  const p = document.createElement('p')
  if (tone) {
    const mark = document.createElement('span')
    mark.className = tone
    mark.textContent = tone === 'ok' ? '✓ ' : '✗ '
    p.append(mark)
  }
  p.append(document.createTextNode(text))
  return p
}

async function testConnection(): Promise<void> {
  const key = currentKey()
  if (!key) return
  testButton.disabled = true
  testResult.replaceChildren(line('Asking the server…'))
  try {
    const access = await probeAccess()
    renderAccess(access)
    if (access !== 'on') {
      testResult.replaceChildren(line(`${ACCESS_TEXT[access].title}.`, 'bad'), line(ACCESS_TEXT[access].detail))
      return
    }
    const init = await mcpCall(key, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'companion-scan-setup-page', version: '1' } })
    if (init.error) throw new Error(init.error.message)
    const tools = await mcpCall(key, 2, 'tools/list', {}, init.protocol)
    const toolNames = ((tools.result?.['tools'] as Array<{ name: string }> | undefined) ?? []).map((t) => t.name)
    const out: HTMLElement[] = [line(`Connected: ${toolNames.length} tools (${toolNames.join(', ')}).`, 'ok')]
    for (const place of places.filter((p) => chosen.has(p.slug))) {
      const call = await mcpCall(key, 3, 'tools/call', { name: 'describe_place', arguments: { place: place.slug } }, init.protocol)
      const data = call.result?.['structuredContent'] as DescribePlaceAnswer | undefined
      if (!data) {
        out.push(line(`${place.name}: ${call.error?.message ?? 'no answer'}`, 'bad'))
        continue
      }
      const area = data.floorArea?.area
      const areaText = area?.converted
        ? `about ${area.converted.value.toLocaleString()} ft² (${area.value} m², ${area.basis}, ${area.method}, ${area.confidence} confidence)`
        : 'no floor area yet'
      out.push(line(`${place.name}: ${areaText}; ${data.objectCount?.value ?? 0} objects; seats ${data.seating?.seats.value ?? 0}.`, 'ok'))
    }
    testResult.replaceChildren(...out)
  } catch (error) {
    testResult.replaceChildren(line(`The server did not answer as an agent would see it: ${error instanceof Error ? error.message : String(error)}`, 'bad'))
  } finally {
    testButton.disabled = !currentKey()
  }
}

copyButton.addEventListener('click', () => {
  // The snippet holds the key: while it is hidden here, a field for a copy by hand is drawn blurred too.
  void copyText(snippetEl.textContent ?? '', { after: copyButton.parentElement ?? copyButton, secret: !revealed }).then((outcome) => {
    copyButton.textContent = outcome === 'copied' ? 'Copied' : 'Copy it below'
    setTimeout(() => { copyButton.textContent = 'Copy' }, 1500)
  })
})

revealButton.addEventListener('click', () => {
  revealed = snippetEl.classList.toggle('masked') === false
  revealButton.setAttribute('aria-pressed', String(revealed))
  revealButton.textContent = revealed ? 'Hide key' : 'Show key'
  render()
})

testButton.addEventListener('click', () => { void testConnection() })

document.getElementById('endpoint')!.textContent = endpoint
const back = document.getElementById('back-to-editor') as HTMLAnchorElement
// Set with no Place too: agents.html's own href is /editor, which the app's bundle answers with the scanner.
back.href = pageWorld ? withToken(editorPath(`?world=${encodeURIComponent(pageWorld)}`)) : editorPath()
document.getElementById('questions')!.replaceChildren(...EXAMPLE_QUESTIONS.map(questionItem))

renderTabs()
render()
void loadPlaces()
void probeAccess().then(renderAccess)

/** An example question with a button that copies it. */
function questionItem(question: string): HTMLLIElement {
  const item = document.createElement('li')
  const text = document.createElement('span')
  text.textContent = `“${question}”`
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.className = 'btn secondary copy-question'
  copy.textContent = 'Copy'
  copy.setAttribute('aria-label', `Copy the question: ${question}`)
  copy.addEventListener('click', () => {
    void copyText(question, { after: copy }).then((outcome) => {
      copy.textContent = outcome === 'copied' ? 'Copied' : 'Copy it below'
      setTimeout(() => { copy.textContent = 'Copy' }, 1500)
    })
  })
  item.append(text, copy)
  return item
}
