import type { FieldObservation, ObservationBrief, ObservationReference } from '../../shared/field-observation.ts'
import { fpButton } from './button.ts'
import { h, iconEl, uid } from './dom.ts'
import { openPage } from './page.ts'
import { bindObservationScope, privateRequest, type ObservationScope } from './observation-store.ts'

/** The draft remains private. Sharing a pair is a separate action available
 * only after the account holder opens both reviewed photo renditions. */
export function openBrief(doc: Document, scope: ObservationScope, data: FieldObservation) {
  const win = doc.defaultView!
  const heading = h(doc, 'h1', 'fp-t-title', {}, ['Visit brief'])
  const notice = h(doc, 'p', 'fp-field-help', { role: 'status' })
  const output = h(doc, 'div', 'obs-items')
  const compare = h(doc, 'select', 'fp-input-el fp-select-el', { id: uid('compare-visit') }, [
    h(doc, 'option', '', { value: '' }, ['This capture only']),
  ])
  const field = h(doc, 'div', 'fp-field', {}, [
    h(doc, 'label', 'fp-field-label', { for: compare.id }, ['Compare with']),
    h(doc, 'div', 'fp-input is-select', {}, [compare, iconEl(doc, 'chevron-down')]),
  ])
  field.hidden = true
  const saved = new Map<string, ObservationReference>()
  const copy = fpButton(doc, { label: 'Copy draft', kind: 'primary', block: true, icon: 'copy' })
  copy.disabled = true
  const close = () => page.close()
  const page = openPage(doc, {
    back: { label: 'Capture' }, heading, className: 'fp-observation',
    body: [heading, field, notice, output], pinned: [copy],
    onClose() { unbind() },
  })
  const unbind = bindObservationScope(doc, scope, close)
  let revision = 0
  const current = () => page.open && scope.current()

  async function choices() {
    const result = await privateRequest(scope, '', 'GET')
    if (!result.ok) return
    const body = await result.json()
    if (!current() || !Array.isArray(body?.observations)) return
    for (const row of body.observations) {
      if (row.id === data.id || typeof row.id !== 'string' || !Number.isSafeInteger(row.updatedAt)) continue
      saved.set(row.id, { id: row.id, updatedAt: row.updatedAt, receivedAt: row.receivedAt })
      const label = row.title + ' · ' + new Date(row.capturedAt).toLocaleString()
      compare.append(h(doc, 'option', '', { value: row.id }, [label]))
    }
    field.hidden = saved.size === 0
  }

  function pairControls(sources: ObservationBrief['sources'], version: number) {
    const receipts = sources.map(({ id, updatedAt, receivedAt }) => ({ id, updatedAt, receivedAt }))
    const shown = new Set<string>()
    const status = h(doc, 'p', 'fp-field-help', { role: 'status' }, ['View both photos above to enable sharing.'])
    const result = h(doc, 'div', 'obs-stage')
    const grant = fpButton(doc, { label: 'Create 1-hour photo link', icon: 'share-2', block: true })
    const revoke = fpButton(doc, { label: 'Stop sharing this pair', block: true })
    grant.disabled = true
    const active = () => current() && version === revision
    async function handle(action: 'share' | 'revoke') {
      if (!active() || (action === 'share' && shown.size !== 2)) return
      compare.disabled = grant.disabled = revoke.disabled = true
      result.replaceChildren()
      status.textContent = action === 'share' ? 'Preparing both photos…' : 'Stopping the pair link…'
      try {
        const res = await privateRequest(scope, '/pair/' + action, 'POST', { receipts })
        if (!res.ok) throw Error()
        const body = await res.json()
        if (!active()) return
        if (action === 'revoke') {
          if (body.revoked !== true) throw Error()
          status.textContent = 'Pair link off. Individual links and previously saved copies are unchanged.'
          return
        }
        if (typeof body.path !== 'string' || !/^\/api\/scan\/observation-view#[a-zA-Z0-9_-]{43}$/.test(body.path)) throw Error()
        const link = h(doc, 'input', 'fp-input-el', { readonly: '', 'aria-label': 'Photo pair link' })
        link.value = scope.owner!.server + body.path
        const copyLink = fpButton(doc, { label: 'Copy photo link', icon: 'copy', block: true })
        copyLink.onclick = async () => {
          if (!active() || !link.isConnected) return
          link.select()
          try {
            await win.navigator.clipboard.writeText(link.value)
            if (active() && link.isConnected) status.textContent = 'Photo link copied.'
          } catch {
            if (active() && link.isConnected) status.textContent = 'Select and copy the link.'
          }
        }
        result.replaceChildren(h(doc, 'div', 'fp-input', {}, [link]), copyLink)
        status.textContent = 'Link ready. It expires in one hour.'
        link.scrollIntoView({ block: 'center' })
      } catch {
        status.textContent = 'Could not confirm the change. Check your connection and try again.'
      } finally {
        if (active()) {
          compare.disabled = revoke.disabled = false
          grant.disabled = shown.size !== 2
        }
      }
    }
    grant.onclick = () => void handle('share')
    revoke.onclick = () => void handle('revoke')
    const section = h(doc, 'section', 'obs-section', {}, [
      h(doc, 'h2', 'fp-t-heading', {}, ['Share only photos A and B']),
      h(doc, 'p', 'fp-field-help', {}, ['Anyone with the link can save both photos, including any marks. The draft, titles and notes stay private. A new link replaces the previous pair link.']),
      status, result, grant, revoke,
    ])
    return { section, seen(id: string) {
      if (!active()) return
      shown.add(id)
      if (shown.size === 2) {
        grant.disabled = false
        status.textContent = 'Check both photos for private details before sharing.'
      }
    } }
  }

  function showPhoto(source: ObservationBrief['sources'][number], version: number, seen?: (id: string) => void) {
    const panel = h(doc, 'div', 'obs-stage')
    const button = fpButton(doc, { label: 'View photo [' + source.reference + ']', icon: 'camera' })
    button.onclick = async () => {
      button.disabled = true
      try {
        const res = await privateRequest(scope, '/' + encodeURIComponent(source.id) + '/preview', 'GET')
        if (!res.ok) throw Error()
        const body = await res.json()
        const photo = body.evidence?.photo
        if (!current() || revision !== version) return
        if (body.updatedAt !== source.updatedAt || typeof photo !== 'string' || !photo.startsWith('data:image/jpeg;base64,')) throw Error()
        const image = h(doc, 'img', '', { alt: 'Photo ' + source.reference + ' · ' + source.title })
        image.src = photo
        await image.decode()
        if (!current() || revision !== version) return
        panel.replaceChildren(image)
        seen?.(source.id)
      } catch {
        if (current() && revision === version) {
          notice.textContent = 'Could not confirm this photo. Reopen the saved capture to check it.'
          button.disabled = false
        }
      }
    }
    panel.append(button)
    return panel
  }

  async function load() {
    const version = ++revision
    copy.disabled = true
    copy.onclick = null
    notice.textContent = 'Checking saved evidence…'
    output.replaceChildren()
    const selected = saved.get(compare.value)
    const receipts: ObservationReference[] = [{ id: data.id, updatedAt: data.updatedAt }]
    if (selected) receipts.push(selected)
    try {
      const response = await privateRequest(scope, '/brief', 'POST', { receipts })
      if (!response.ok) throw Error()
      const { draft, sources } = await response.json() as ObservationBrief
      if (!current() || version !== revision) return
      if (typeof draft !== 'string' || sources.length !== receipts.length ||
          !receipts.every(row => sources.some(s => s.id === row.id && s.updatedAt === row.updatedAt))) throw Error()
      notice.textContent = 'Private draft. Check the recorded evidence before sharing it.'
      const pair = sources.length === 2 && sources.every(source => source.media === 'photo') ? pairControls(sources, version) : null
      const sections = draft.split('\n\n').map((part, index) => {
        const [first, ...lines] = part.split('\n')
        const source = sources[index - 1]
        return h(doc, 'section', 'obs-section', {}, [
          index > 0 && h(doc, 'h2', 'fp-t-heading', {}, [first]),
          ...lines.map(line => h(doc, 'p', index === 0 ? 'fp-field-help' : 'fp-t-body', {}, [line])),
          source?.media === 'photo' && showPhoto(source, version, pair?.seen),
        ])
      })
      if (pair) sections.push(pair.section)
      output.replaceChildren(...sections)
      copy.disabled = false
      copy.onclick = async () => {
        if (!current() || version !== revision) return
        try {
          await win.navigator.clipboard.writeText(draft)
          if (current() && version === revision) notice.textContent = 'Draft copied. No images or links included.'
        } catch {
          if (current() && version === revision) notice.textContent = 'Clipboard unavailable. Select the text to copy it.'
        }
      }
    } catch {
      if (current() && version === revision) notice.textContent = 'Could not verify the saved versions. Reopen your inbox and try again.'
    }
  }
  compare.onchange = () => void load()
  void choices().catch(() => { /* A failed list must not prevent a single draft. */ })
  void load()
}
