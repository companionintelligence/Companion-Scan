/**
 * The "Connect an AI agent" page (`/agents.html`): choose the Place, choose the assistant and Connect, which
 * makes its key and tests it, then copy the setup. The phone's Ask an AI goes the same way (src/ui/fp/ask-ai.ts).
 *
 * A user explicitly creates one expiring MCP-only grant per agent and Place.
 * The test asks `/api/mcp` itself (initialize, then describe_place for each Place), over the same Streamable HTTP
 * transport an agent uses, so a green result means an agent with this key gets these answers.
 *
 * In a browser the Scan server serves this page, so its paths are the server's. The app opens the page from its own
 * bundle instead, so every read goes through apiUrl() to the Scan server set in the app, carrying the app's sign-in as
 * the editor's requests do: importing src/shared/shell-sign-in.ts puts it on them. The endpoint (agentEndpoint) names
 * that same server.
 */
import { noQueueHeaders } from '../project/frame-sync.ts'
import { apiBase, apiCredentials, apiUrl, editorPath } from '../shared/api-base.ts'
import { forgetFramesFromBeforeLaunch } from '../capture/held-frames.ts'
import { sayFramesFromBeforeLaunch } from '../ui/queue-notice.ts'
import { serverSignInOn } from '../shared/sign-in-status.ts'
import '../shared/shell-sign-in.ts'
import { MEMORY_GOES } from '../shared/memory-keep.ts'
import { memoryAddress, memoryAskFoot, memoryAskTitle, memoryAskWhere, memoryKeepLine, readMemoryKeep, setMemoryKeep } from '../ui/fp/memory-keep.ts'
import { memoryNotConnected } from '../ui/fp/share-copy.ts'
import { clearCopyFallback, copyText } from '../ui/copy-text.ts'
import { followSystemBar } from '../ui/system-bar.ts'
import { mcpCall, probeAgentAccess, readsPlace } from './agent-check.ts'
import { addressReach, type AgentAccess, AGENT_CLIENTS, type AgentClient, agentEndpoint, agentSetup, CHATGPT_GRANT, CHATGPT_QUESTION, EXAMPLE_QUESTIONS, maskKey, REACH_TEXT } from './agent-setup.ts'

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
  /** A named Place's world, which a key can be made for (the members answer's `assigned`). */
  named: boolean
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
const privateKeysNote = document.getElementById('private-keys-note')
const copyButton = document.getElementById('copy-snippet') as HTMLButtonElement
const copyKeyButton = document.getElementById('copy-private-key') as HTMLButtonElement
const revealButton = document.getElementById('reveal-snippet') as HTMLButtonElement
const testButton = document.getElementById('test-connection') as HTMLButtonElement
const testResult = document.getElementById('test-result')!
const statusEl = document.getElementById('server-status')!
const agentPart = document.getElementById('agent-part')!
const setupPart = document.getElementById('setup-part')!
const askPart = document.getElementById('ask-part')!
const connectionsPart = document.getElementById('connections-part')!
const connectionsHint = document.getElementById('connections-hint')!
let accessOff = false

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

interface GrantRecord {
  memberId: string
  label: string
  agentScope: 'facts' | 'spatial'
  expiresAt: string
  lastUsedAt?: string
  /** The server no longer lets in the account that made it, so it opens nothing until that account is back. */
  stopped?: boolean
}
interface ScanPreview { scanId: string; name: string; capturedAt: string | null; taggedPhotos: number }
interface GrantList {
  inventory?: ScanPreview[]
  canFile?: boolean
  enabled: boolean
  /** Only private keys open `/api/mcp` (AGENT_MCP_PRIVATE=1). A server from before this field leaves it out. */
  agentPrivate?: boolean
  canRevoke: boolean
  assigned: boolean
  scans: number
  members: GrantRecord[]
}

const createButton = document.getElementById('grant-create') as HTMLButtonElement
const scopeField = document.getElementById('grant-scope') as HTMLSelectElement
const daysField = document.getElementById('grant-days') as HTMLSelectElement
const grantMessage = document.getElementById('grant-result')!
const grantHint = document.getElementById('grant-hint')!
const testHint = document.getElementById('test-hint')!
const defaultGrantHint = grantHint.textContent
const defaultTestHint = testHint.textContent
const grantList = document.getElementById('grant-list')!
const preview = document.getElementById('place-preview')!
let grantState: GrantList | undefined
let issued: { token: string; member: GrantRecord } | null = null
let busy = false
let generation = 0
let regularOptions = { scope: scopeField.value, days: daysField.value }

/**
 * What a members answer last said of AGENT_MCP_PRIVATE=1. It is the server's setting, not the Place's, so it stays when
 * another Place is chosen, while its answer loads or when it is refused.
 */
let agentPrivate: boolean | undefined

/**
 * The note on AGENT_MCP_PRIVATE=1 goes once a Place's members answer says the server runs with it. With AGENT_MCP=1
 * alone a view-only link still opens `/api/mcp`, so the note still applies. Until a Place answers, or when its server
 * doesn't say, the note stays. The access check can't tell: it asks with no key and no cookie.
 */
function renderPrivateKeysNote(): void {
  if (privateKeysNote) privateKeysNote.hidden = agentPrivate === true
}

function selectedPlace() { return places.find(p => chosen.has(p.slug)) }
function memberPath(place: PlaceRow) { return '/worlds/' + encodeURIComponent(place.slug) + '/members' }
function resetGrant() {
  generation++
  issued = null
  revealed = false
  snippetEl.classList.add('masked')
  revealButton.setAttribute('aria-pressed', 'false')
  revealButton.textContent = 'Show key'
  grantMessage.textContent = ''
  testResult.replaceChildren()
}

async function postGrant<T>(path: string, data: unknown): Promise<T> {
  const response = await fetch(apiUrl(withToken(path)), {
    credentials: apiCredentials(), method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders() }, body: JSON.stringify(data),
  })
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return await response.json() as T
}

function describeScan(scan: ScanPreview) {
  const date = scan.capturedAt && new Date(scan.capturedAt)
  const when = date && Number.isFinite(date.valueOf()) ? ' · ' + date.toLocaleString() : ''
  return scan.name + when + (scan.taggedPhotos ? ' · ' + scan.taggedPhotos + ' tagged photos' : '')
}

const previewBody = document.getElementById('scan-preview')!

function renderInventory(state: GrantList) {
  const inventory = state.inventory ?? []
  if (!inventory.length) return
  if (state.assigned || !state.canFile) {
    const list = document.createElement('ul')
    for (const scan of inventory) list.append(Object.assign(document.createElement('li'), { textContent: describeScan(scan) }))
    previewBody.append(list)
    if (!state.assigned) previewBody.append('Sign in with a Companion editor account to move a scan.')
    return
  }
  const form = document.createElement('form')
  form.className = 'row'
  const scanPicker = document.createElement('select')
  scanPicker.setAttribute('aria-label', 'Unassigned scan')
  for (const scan of inventory) scanPicker.add(new Option(describeScan(scan), scan.scanId))
  const name = document.createElement('input')
  name.type = 'text'
  name.placeholder = 'New Place name'
  name.setAttribute('aria-label', 'New Place name')
  name.maxLength = 80
  name.required = true
  const submit = document.createElement('button')
  submit.className = 'btn secondary'
  submit.textContent = 'Create Place and move scan'
  const note = document.createElement('p')
  note.setAttribute('role', 'status')
  note.textContent = 'Move one scan to a new Place. You choose whether to create a key afterwards.'
  form.append(scanPicker, name, submit)
  previewBody.append(form, note)
  // Never queue a move or pass a world link to another Place. Keep the
  // new project on a failed move so a retry cannot make a second copy.
  let target = ''
  form.onsubmit = async event => {
    event.preventDefault()
    const label = name.value.trim()
    if (submit.disabled || !label || !scanPicker.value || !form.isConnected) return
    const scanId = scanPicker.value
    submit.disabled = name.disabled = scanPicker.disabled = true
    note.textContent = 'Filing scan…'
    const send = (path: string, method: string, data: unknown) => fetch(apiUrl(path), {
      method, credentials: apiCredentials(), redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...noQueueHeaders() }, body: JSON.stringify(data),
    })
    try {
      if (!target) {
        const made = await send('/projects', 'POST', { name: label })
        if (made.status !== 201) throw new Error()
        const place = await made.json() as { projectId: string }
        if (!/^proj-[0-9]+$/.test(place.projectId)) throw new Error()
        target = place.projectId
      }
      const moved = await send('/projects/' + target + '/scans/' + encodeURIComponent(scanId), 'PATCH', {})
      if (!moved.ok || !(await moved.json() as { ok?: boolean }).ok) throw new Error()
      if (form.isConnected) location.assign('agents.html?world=' + encodeURIComponent('project-' + target))
    } catch {
      note.textContent = target ? 'Place created. Check scan processing and access before retrying the move.' : 'Could not confirm creation. Check your Places and connection.'
      submit.textContent = target ? 'Retry move' : 'Try again'
      submit.disabled = false
      name.disabled = scanPicker.disabled = !!target
    }
  }
}

const memoryWay = document.getElementById('memory-way')!
const memoryTurnOn = document.getElementById('memory-turn-on') as HTMLButtonElement
/** The Place the card names, which its button is for. */
let memoryPlace: PlaceRow | undefined
const memoryText = (id: string, text: string): void => { document.getElementById(id)!.textContent = text }
const memoryHost = (place: PlaceRow) => ({
  projectId: '', world: place.slug, placeName: place.name, serverName: 'this server',
  request: (method: 'GET' | 'POST', path: string, body?: unknown) => fetch(apiUrl(path), {
    method,
    credentials: apiCredentials(),
    headers: { ...noQueueHeaders(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => null),
})

/** The easy way, first on the page: the chosen Place's scans go to the server's Memory. It asks as the phone does (../ui/fp/memory-keep.ts). */
async function renderMemory(): Promise<void> {
  const place = selectedPlace()
  const memory = await getJson<{ enabled: boolean; hub?: boolean; baseUrl?: string }>('/memory/status').catch(() => null)
  const keep = memory?.enabled && place ? await readMemoryKeep(memoryHost(place), pageToken ?? '') : null
  if (place !== selectedPlace()) return
  memoryPlace = place
  memoryWay.style.visibility = ''
  // Hidden from someone who can't change the Place, and with a server too old to do it.
  memoryWay.hidden = !memory || (memory.enabled && !keep)
  if (memoryWay.hidden) return
  memoryTurnOn.hidden = !keep || keep.on
  const asks = keep && !keep.on
  document.getElementById('memory-goes')!.replaceChildren(...(asks ? MEMORY_GOES : []).map((part) => Object.assign(document.createElement('li'), { textContent: part })))
  memoryText('memory-stop', asks ? memoryAskFoot({ keep }) : '')
  if (!keep || !place) {
    memoryText('memory-heading', 'Companion Memory is not connected')
    memoryText('memory-line', memoryNotConnected('this server', memory!.hub ?? null))
  } else if (keep.on) {
    memoryText('memory-heading', `${place.name} goes to Companion Memory`)
    memoryText('memory-line', `${memoryKeepLine(place.name, keep)} Open Companion Memory and ask where something is.`)
  } else {
    memoryText('memory-heading', memoryAskTitle(place.name))
    memoryText('memory-line', memoryAskWhere(place.name, 'this server', { at: memoryAddress(memory!.baseUrl), keep }))
  }
}

memoryTurnOn.addEventListener('click', async () => {
  const place = memoryPlace
  if (!place) return
  memoryTurnOn.disabled = true
  const on = await setMemoryKeep(memoryHost(place), pageToken ?? '', true)
  memoryTurnOn.disabled = false
  if (place !== selectedPlace()) return
  memoryText('memory-result', on ? '' : 'Could not turn this on. Open this page from Share in the editor, with a link that can edit.')
  await renderMemory()
})

async function refreshGrants() {
  void renderMemory()
  const place = selectedPlace()
  grantState = undefined
  grantList.replaceChildren()
  preview.textContent = ''
  previewBody.replaceChildren()
  render()
  if (!place) return
  try {
    // With sign-in off nothing hands out a Place's owner link: unless this page holds it (canRevoke), revoking needs
    // sign-in (src/shared/sign-in-status.ts).
    const [state, signIn] = await Promise.all([getJson<GrantList>(memberPath(place)), serverSignInOn()])
    if (selectedPlace() !== place) return
    if (!Array.isArray(state.members)) throw new Error('Unsupported')
    grantState = state
    if (typeof state.agentPrivate === 'boolean') agentPrivate = state.agentPrivate
    renderInventory(state)
    const revoking = state.canRevoke ? 'You can revoke connections below.'
      : signIn === false ? 'Revoking a connection needs sign-in, which is off on this server. Each one ends on its date.'
      : 'The Place owner can revoke connections.'
    preview.textContent = !state.enabled ? 'Enable agent access on the Scan server first.'
      : !state.assigned ? 'Choose one scan to file in a named Place first.'
      : place.name + ' · ' + state.scans + ' scans · ' + revoking
    connectionsHint.textContent = !state.members.length ? '' : 'These keys open nothing while other assistants are off. Once assistants are on again, each works until it ends. ' + revoking
    for (const member of state.members) {
      const row = document.createElement('div')
      row.className = 'row'
      const expired = Date.parse(member.expiresAt) <= Date.now()
      const used = member.lastUsedAt ? ' · Used ' + new Date(member.lastUsedAt).toLocaleString() : ''
      const status = member.stopped ? 'Stopped: the server no longer lets in the account that made it'
        : expired ? 'Expired' : 'Expires ' + new Date(member.expiresAt).toLocaleDateString()
      row.textContent = member.label + ' · ' + member.agentScope + ' · ' + status + used
      if (state.canRevoke && !expired && !member.stopped) {
        const revoke = document.createElement('button')
        revoke.className = 'btn secondary'
        revoke.textContent = 'Revoke'
        revoke.onclick = async () => {
          if (!confirm('Disconnect ' + member.label + ' from ' + place.name + '?')) return
          revoke.disabled = true
          try {
            await postGrant(memberPath(place) + '/' + encodeURIComponent(member.memberId) + '/revoke', {})
            if (selectedPlace() !== place) return
            if (issued?.member.memberId === member.memberId) resetGrant()
            grantMessage.textContent = 'Connection revoked.'
            await refreshGrants()
          } catch { revoke.disabled = false; grantMessage.textContent = 'Revocation failed. Check your owner access.' }
        }
        row.append(revoke)
      }
      grantList.append(row)
    }
    if (!state.members.length) grantList.textContent = 'No connections yet.'
  } catch {
    if (selectedPlace() !== place) return
    preview.textContent = 'Open this Place as its owner or editor and check that the server supports private agent keys.'
  }
  render()
}

createButton.addEventListener('click', async () => {
  const place = selectedPlace()
  if (!place || busy || !grantState?.assigned || !grantState.enabled) return
  const version = generation
  const setup = agentSetup(client, { url: endpoint, key: 'x' })
  const { scope, days } = client === 'chatgpt' ? CHATGPT_GRANT : { scope: scopeField.value, days: Number(daysField.value) }
  busy = true
  render()
  try {
    const grant = await postGrant<{ token: string; member: GrantRecord }>(memberPath(place), {
      label: setup.title, days, scope,
    })
    if (version === generation) {
      if (grant.member?.agentScope !== scope || !grant.token.startsWith('viewer-' + scope + '-') || !(Date.parse(grant.member.expiresAt) > Date.now())) throw new Error('Unexpected grant')
      issued = grant
      grantMessage.textContent = setup.title + ' has a key. It ends ' + new Date(grant.member.expiresAt).toLocaleDateString() + '.'
    }
  } catch {
    if (version === generation) grantMessage.textContent = 'Could not connect. Look at the connections under Options before trying again.'
  } finally {
    busy = false
    await refreshGrants()
    // Connect tests the key at once: a person should not have to ask whether it worked.
    if (version === generation) void testConnection()
  }
})

for (const field of [scopeField, daysField]) field.addEventListener('change', () => { resetGrant(); render() })

async function loadPlaces(): Promise<void> {
  let listed: Array<{ shareSlug: string; name: string; projectId?: string | null; scanCount: number; scanCountTotal?: number }> = []
  try { listed = await getJson('/worlds') } catch { /* An editor link can still name its own Place. */ }
  if (pageWorld && !listed.some(w => w.shareSlug === pageWorld)) {
    try {
      const w = await getJson<{ shareSlug: string; name: string; projectId?: string | null; scans: unknown[] }>('/worlds/' + encodeURIComponent(pageWorld))
      listed.unshift({ shareSlug: w.shareSlug, name: w.name, projectId: w.projectId, scanCount: w.scans.length })
    } catch { /* an inaccessible Place grants nothing */ }
  }
  const named = (projectId: string | null | undefined) => !!projectId && projectId !== 'proj-default'
  // GET /worlds reads each world as it is stored. A scan the world takes in on its next read (`refreshWorldScans`) is
  // counted in `scanCountTotal` only, so a world stored with no scans can still hold scans to file.
  const counted = (w: (typeof listed)[number]) => Math.max(w.scanCount || 0, w.scanCountTotal || 0)
  // A world that is no named Place's and holds no scan offers neither a key nor a scan to file in a Place. GET /worlds
  // answers one on a server with no world saved yet: the legacy default world (server/main.ts, `listWorlds`).
  places = listed.map(w => ({ slug: w.shareSlug, name: w.name, scans: counted(w), named: named(w.projectId) }))
    .filter(p => p.slug === pageWorld || p.named || p.scans > 0)
  if (pageWorld) {
    const unassigned = pageWorld === 'default' && !places.some(p => p.slug === 'default' && p.scans) &&
      places.some(p => p.slug === 'project-proj-default' && p.scans)
    chosen.add(unassigned ? 'project-proj-default' : pageWorld)
  }
  renderPlaces()
  await refreshGrants()
}

function renderPlaces() {
  placesEl.replaceChildren()
  // A Place's world is made when the editor first opens it, so until then only scans to file are listed here, if any.
  // Opened from the editor's Share > Ask an AI on a world with scans to file, the user has done that already: the next
  // step is the move below. That is the Place chosen from the address (loadPlaces), not any other listed one.
  const openedHere = (selectedPlace()?.scans ?? 0) > 0
  if (!places.some(place => place.named) && !openedHere) {
    const hint = document.createElement('p')
    hint.className = 'hint'
    hint.textContent = 'Open a Place in the editor and choose Share > Ask an AI.'
    placesEl.append(hint)
  }
  for (const place of places) {
    const label = document.createElement('label')
    label.className = 'place'
    const box = document.createElement('input')
    box.type = 'radio'
    box.name = 'place'
    box.checked = chosen.has(place.slug)
    box.addEventListener('change', () => {
      if (!box.checked) return
      chosen.clear()
      chosen.add(place.slug)
      // The card names the Place chosen before until the server has answered, which can take seconds. It keeps its room.
      memoryWay.style.visibility = 'hidden'
      memoryText('memory-result', '')
      resetGrant()
      void refreshGrants()
    })
    const name = document.createElement('span')
    name.textContent = place.name
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = place.scans + (place.scans === 1 ? ' scan' : ' scans')
    label.append(box, name, meta)
    placesEl.append(label)
  }
}

function currentKey(): string {
  return issued && Date.parse(issued.member.expiresAt) > Date.now() ? issued.token : ''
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
      if (id !== client) resetGrant()
      if (id === 'chatgpt' && client !== 'chatgpt') {
        regularOptions = { scope: scopeField.value, days: daysField.value }
        scopeField.value = CHATGPT_GRANT.scope
        daysField.value = String(CHATGPT_GRANT.days)
      } else if (client === 'chatgpt' && id !== 'chatgpt') {
        scopeField.value = regularOptions.scope
        daysField.value = regularOptions.days
      }
      client = id
      renderTabs()
      renderQuestions()
      render()
    })
    tabsEl.append(button)
  }
}

function render(): void {
  // A snippet held out for a copy by hand is not this one once the agent, the Places or the key's visibility change.
  clearCopyFallback()
  const key = currentKey()
  const bridge = client === 'chatgpt'
  const setup = agentSetup(client, { url: endpoint, key: key || '<choose a Place above>', place: selectedPlace()?.slug })
  scopeField.disabled = daysField.disabled = busy || bridge
  grantHint.textContent = bridge ? 'A one-day facts key lets your bridge read this Place. ChatGPT gets object types only. Photos, positions and edits stay private.' : defaultGrantHint
  testHint.textContent = bridge ? 'In a new ChatGPT conversation, select Companion Scan and ask the question below. Check the inventory against this Place.' : defaultTestHint
  whereEl.replaceChildren()
  const strong = document.createElement('strong')
  strong.textContent = 'Where: '
  whereEl.append(strong, document.createTextNode(setup.where))
  stepsEl.replaceChildren(...setup.steps.map((text) => Object.assign(document.createElement('li'), { textContent: revealed ? text : maskKey(text, key) })))
  snippetEl.textContent = revealed ? setup.snippet : maskKey(setup.snippet, key)
  snippetEl.classList.toggle('masked', !bridge && !revealed)
  // A bridge command contains several long environment names. Wrap them on narrow screens without changing copy.
  snippetEl.style.whiteSpace = bridge ? 'pre-wrap' : ''
  snippetEl.style.overflowWrap = bridge ? 'anywhere' : ''
  notesEl.replaceChildren(...setup.notes.map((text) => Object.assign(document.createElement('li'), { textContent: text })))
  renderParts()
  createButton.disabled = busy || !grantState?.enabled || !grantState.assigned || !!issued
  revealButton.disabled = !key
  revealButton.hidden = bridge
  const envKey = bridge || client === 'openclaw' || client === 'opencode'
  copyKeyButton.hidden = !envKey
  copyKeyButton.disabled = !key || !envKey
  copyButton.textContent = envKey ? 'Copy configuration' : 'Copy'
  copyButton.disabled = !key
  testButton.hidden = bridge || !key
  testButton.disabled = bridge || !key
  renderPrivateKeysNote()
}

const ACCESS_TEXT: Readonly<Record<AgentAccess, { tone: 'ok' | 'check' | 'problem'; title: string; detail: string }>> = {
  on: { tone: 'ok', title: 'Agent access is on', detail: 'This server answers agents that send a Place\'s key.' },
  off: { tone: 'check', title: 'Other assistants are off on this server', detail: 'Whoever runs it can turn on private agent access in the Scan server settings and restart Scan. For a manual install, set AGENT_MCP_PRIVATE=1.' },
  'sign-in': { tone: 'check', title: 'A sign-in stands in front of this address', detail: 'An agent has no browser sign-in, so it is turned away before its key is read. Use the Scan server’s private VPN address from a device that can reach it. A working endpoint returns an MCP authentication challenge before you send a key.' },
  unreachable: { tone: 'problem', title: 'This address does not answer', detail: 'Check that the Scan server is running and that this device can reach it.' },
}

/** What is on the page follows the access check and the Place's connections, whichever answers last. */
function renderParts(): void {
  // With nothing to connect to, the steps for a key would only be controls that do nothing.
  agentPart.hidden = askPart.hidden = accessOff
  // The setup holds the key, so there is none to show before Connect.
  setupPart.hidden = accessOff || !currentKey()
  // The keys made before open nothing then and work again once access is on, so they can be revoked meanwhile.
  connectionsPart.hidden = !accessOff || !(grantState?.members.length || grantMessage.textContent)
}

function renderAccess(access: AgentAccess): void {
  const view = ACCESS_TEXT[access]
  accessOff = access === 'off'
  // The list is among the steps that go, so it moves to a part of its own.
  if (accessOff) connectionsPart.append(grantMessage, grantList)
  renderParts()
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
  if (!key || client === 'chatgpt') return
  testButton.disabled = true
  testResult.replaceChildren(line('Asking the server…'))
  try {
    const access = await probeAgentAccess(endpoint)
    if (key !== currentKey()) return
    renderAccess(access)
    if (access !== 'on') {
      testResult.replaceChildren(line(`${ACCESS_TEXT[access].title}.`, 'bad'), line(ACCESS_TEXT[access].detail))
      return
    }
    const init = await mcpCall(endpoint, key, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'companion-scan-setup-page', version: '1' } })
    if (init.error || !init.protocol) throw new Error('Could not initialize MCP.')
    if (key !== currentKey()) return
    const tools = await mcpCall(endpoint, key, 2, 'tools/list', {}, init.protocol)
    if (tools.error) throw new Error('Could not list MCP tools.')
    const toolNames = ((tools.result?.['tools'] as Array<{ name: string }> | undefined) ?? []).map((t) => t.name)
    const out: HTMLElement[] = [line(`Connected: ${toolNames.length} tools (${toolNames.join(', ')}).`, 'ok')]
    if (key !== currentKey()) return
    for (const place of places.filter((p) => chosen.has(p.slug))) {
      const call = await mcpCall(endpoint, key, 3, 'tools/call', { name: 'describe_place', arguments: { place: place.slug } }, init.protocol)
      const data = call.result?.['structuredContent'] as DescribePlaceAnswer | undefined
      if (!data || !readsPlace(call, place.slug)) throw new Error(`Could not verify access to ${place.name}.`)
      const area = data.floorArea?.area
      const areaText = area?.converted
        ? `about ${area.converted.value.toLocaleString()} ft² (${area.value} m², ${area.basis}, ${area.method}, ${area.confidence} confidence)`
        : 'no floor area yet'
      const count = data.objectCount?.value
      const seating = count && data.seating?.seats.value != null ? 'seats ' + data.seating.seats.value : 'seating unknown'
      out.push(line(place.name + ' · ' + areaText + ' · ' + (count ?? 'Unknown') + ' positioned objects · ' + seating, 'ok'))
    }
    if (key !== currentKey()) return
    if (toolNames.includes('search_sightings') && selectedPlace()) {
      const evidence = await mcpCall(endpoint, key, 4, 'tools/call', { name: 'search_sightings', arguments: { place: selectedPlace()!.slug, limit: 1 } }, init.protocol)
      if (key !== currentKey()) return
      const data = evidence.result?.['structuredContent'] as { sightings: number; taggedPhotos: number } | undefined
      out.push(data && readsPlace(evidence, selectedPlace()!.slug) ? line(data.sightings + ' sightings on ' + data.taggedPhotos + ' photos. Repeated sightings may show the same object.', 'ok')
        : line('Saved sightings could not be read.', 'bad'))
    }
    if (key === currentKey()) testResult.replaceChildren(...out)
  } catch (error) {
    if (key === currentKey()) testResult.replaceChildren(line(`The server did not answer as an agent would see it: ${error instanceof Error ? error.message : String(error)}`, 'bad'))
  } finally {
    testButton.disabled = Boolean(testButton.hidden) || !currentKey()
  }
}

copyKeyButton.addEventListener('click', () => {
  const key = currentKey()
  if (!key || copyKeyButton.hidden) return
  void copyText(key, { after: copyKeyButton.parentElement ?? copyKeyButton, secret: true }).then(result => {
    if (key !== currentKey()) return
    copyKeyButton.textContent = result === 'copied' ? 'Key copied' : 'Copy it below'
    setTimeout(() => { copyKeyButton.textContent = 'Copy private key' }, 1500)
  })
})

copyButton.addEventListener('click', () => {
  // Bridge settings are key-free. A fallback field for a secret stays blurred until explicitly revealed.
  const key = currentKey()
  if (!key) return
  void copyText(agentSetup(client, { url: endpoint, key, place: selectedPlace()?.slug }).snippet, { after: copyButton.parentElement ?? copyButton, secret: client !== 'chatgpt' && !revealed }).then((outcome) => {
    if (key !== currentKey()) return
    copyButton.textContent = outcome === 'copied' ? 'Copied' : 'Copy it below'
    setTimeout(() => { copyButton.textContent = copyKeyButton.hidden ? 'Copy' : 'Copy configuration' }, 1500)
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
function renderQuestions() {
  document.getElementById('questions')!.replaceChildren(...(client === 'chatgpt' ? [CHATGPT_QUESTION] : EXAMPLE_QUESTIONS).map(questionItem))
}

renderTabs()
renderQuestions()
render()
followSystemBar()
void loadPlaces()
void probeAgentAccess(endpoint).then(renderAccess)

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

globalThis.addEventListener?.('pagehide', () => { resetGrant(); render() })
