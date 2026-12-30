import { fieldTeam } from './field-team.ts'
import type { FieldObservation } from '../../shared/field-observation.ts'
import { fpButton } from './button.ts'
import { h } from './dom.ts'
import { openPage } from './page.ts'
import { fpList, fpRow } from './row.ts'
import { bindObservationScope, listDrafts, privateRequest, readDraft, replaceDraft, type Draft, type DraftSummary, type ObservationScope } from './observation-store.ts'

type Remote = { id: string, title: string, updatedAt: number, receivedAt: number }

function validRemote(row: Remote) {
  return !!row && typeof row.id === 'string' && /^[a-f0-9-]{36}$/.test(row.id) && typeof row.title === 'string' &&
    Number.isSafeInteger(row.updatedAt) && Number.isSafeInteger(row.receivedAt)
}

function checkedData(data: FieldObservation, index: Remote) {
  return data?.id === index.id && data.updatedAt === index.updatedAt && typeof data.title === 'string'
    && (!data.media || /^data:(image\/jpeg|video\/(webm|mp4|quicktime));base64,/.test(data.media))
    && (!data.audio || /^data:audio\/(webm|ogg|mp4|mpeg|aac|wav);base64,/.test(data.audio))
    && Array.isArray(data.checklist)
}

export function openInbox(doc: Document, scope: ObservationScope, select: (draft?: Draft) => void) {
  const heading = h(doc, 'h1', 'fp-t-title', {}, ['Capture inbox'])
  const search = h(doc, 'input', 'fp-input-el', { type: 'search', placeholder: 'Title, room or Place', 'aria-label': 'Search captures' })
  const rows = h(doc, 'div', 'obs-items')
  const info = h(doc, 'p', 'fp-field-help', { role: 'status' }, ['Opening…'])
  const leave = () => page.close()
  const add = fpButton(doc, { label: 'New capture', kind: 'primary', icon: 'plus', block: true, onClick: () => pick() })
  const team = fpButton(doc, { label: 'Team tasks', block: true, onClick: () => { if (active()) fieldTeam(doc, scope) } })
  team.hidden = !scope.owner
  const page = openPage(doc, {
    back: { label: 'Home' }, heading, className: 'fp-observation',
    body: [heading, h(doc, 'div', 'fp-input', {}, [search]), info, team, rows], pinned: [add],
    onClose() {
      unbind()
    },
  })
  const unbind = bindObservationScope(doc, scope, leave)
  let local: DraftSummary[] = []
  let remote: Remote[] = []
  const active = () => page.open && scope.current()
  function pick(draft?: Draft) {
    if (!active()) return
    page.close()
    select(draft)
  }
  async function load(item: Remote | DraftSummary, fromDevice: boolean) {
    if (!active()) return
    try {
      if (fromDevice) {
        const draft = await readDraft(scope.key, item.id)
        if (!draft) throw Error('Missing')
        pick(draft)
      } else {
        const res = await privateRequest(scope, '/' + item.id, 'GET')
        const reply = res.ok && await res.json()
        if (!reply || !reply.receivedAt || reply.receivedAt !== item.receivedAt || !checkedData(reply.observation, item as Remote) || !active()) throw Error('Reopen')
        const draft: Draft = { data: reply.observation, receivedAt: reply.receivedAt }
        const saved = await replaceDraft(scope.key, item.id, undefined, draft)
        if (saved) pick(draft)
        else throw Error('Changed')
      }
    } catch { info.textContent = 'Could not open this copy. Reopen the inbox and check your connection.' }
  }
  function draw() {
    if (!active()) return
    const q = search.value.toLowerCase().trim()
    const filtered = local.filter(row => [row.title, row.room, row.project].some(s => s?.toLowerCase().includes(q)))
    const available = remote.filter(row => !local.some(r => r.id === row.id) && row.title.toLowerCase().includes(q))
    const show = filtered.map(row => {
      const state = row.conflict ? 'Conflict' : row.delivery ? 'Check Android delivery' : row.queued ? 'Waiting to send' : row.receivedAt ? 'Received' : 'Local only'
      const time = new Date(row.updatedAt).toLocaleDateString()
      const text = [state, row.room, row.project, row.total ? row.remaining + ' to verify' : '', time].filter(Boolean)
      return fpRow(doc, {
        title: row.title, icon: row.receivedAt ? 'circle-check' : 'notebook-pen', secondary: text.join(' · '),
        trailing: { kind: 'chevron' }, onClick: () => void load(row, true),
      })
    })
    for (const row of available) show.push(fpRow(doc, {
      title: row.title, secondary: 'Download copy · ' + new Date(row.updatedAt).toLocaleDateString(), icon: 'download',
      trailing: { kind: 'chevron' }, onClick: () => void load(row, false),
    }))
    rows.replaceChildren(show.length ? fpList(doc, show) : h(doc, 'p', 'fp-field-help', {}, [q ? 'No matches.' : 'No captures yet.']))
  }
  search.oninput = draw
  void (async () => {
    local = await listDrafts(scope.key)
    if (!active()) return
    info.textContent = scope.owner ? 'Checking your server…' : 'This device only'
    draw()
    if (!scope.owner) return
    const res = await privateRequest(scope, '', 'GET')
    const body = res.ok && await res.json()
    if (!active() || !Array.isArray(body.observations)) throw Error('Unavailable')
    remote = body.observations.filter(validRemote)
    info.textContent = 'On this device and ' + scope.owner.server
    draw()
  })().catch(() => { info.textContent = 'Showing local copies. Check your sign-in and connection.' })
}
