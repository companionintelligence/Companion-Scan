import { fpButton, setButtonBusy } from './button.ts'
import { h } from './dom.ts'
import { openPage } from './page.ts'
import { bindObservationScope, privateRequest, type ObservationScope } from './observation-store.ts'
import type { FieldObservation } from '../../shared/field-observation.ts'

/** Public links use the server's sanitized preview. Never fall back to original local media. */
export function openShare(doc: Document, scope: ObservationScope, data: FieldObservation) {
  const win = doc.defaultView!
  const url = '/' + data.id
  const heading = h(doc, 'h1', 'fp-t-title', {}, ['Share a copy'])
  const preview = h(doc, 'div', 'obs-section')
  const notice = h(doc, 'p', 'fp-field-help', { role: 'status' }, ['Loading preview…'])
  const output = h(doc, 'div', 'obs-section')
  const grant = fpButton(doc, { label: 'Create 1-hour link', kind: 'primary', block: true, icon: 'share-2' })
  const revoke = fpButton(doc, { label: 'Stop sharing', block: true })
  grant.hidden = true
  const close = () => page.close()
  const page = openPage(doc, {
    back: { label: 'Capture' }, className: 'fp-observation', heading,
    body: [heading, preview, notice, output], pinned: [grant, revoke],
    onClose() {
      unbind()
    },
  })
  const unbind = bindObservationScope(doc, scope, close)
  function active() { return page.open && scope.current() }
  async function handle(which: 'preview' | 'grant' | 'revoke') {
    const button = which === 'grant' ? grant : revoke
    if (which !== 'preview') {
      setButtonBusy(doc, button, which === 'grant' ? 'Creating' : 'Stopping')
      output.replaceChildren()
      grant.disabled = revoke.disabled = true
    }
    try {
      const res = which === 'preview' ? await privateRequest(scope, url + '/preview', 'GET')
        : which === 'grant' ? await privateRequest(scope, url + '/share', 'POST', { updatedAt: data.updatedAt, minutes: 60 })
        : await privateRequest(scope, url + '/share', 'DELETE')
      if (!res.ok) throw Error('Refused')
      if (which === 'revoke') {
        if (active()) notice.textContent = 'Link turned off. Copies already saved by others remain.'
        return
      }
      const body = await res.json()
      if (!active()) return
      if (which === 'preview') {
        if (body.updatedAt !== data.updatedAt || !body.evidence || typeof body.evidence.title !== 'string') throw Error('Changed')
        const { title, note, photo } = body.evidence
        preview.replaceChildren(h(doc, 'h2', 'fp-t-heading', {}, [title]),
          ...(typeof photo === 'string' && photo.startsWith('data:image/jpeg;base64,') ? [h(doc, 'img', '', { src: photo, alt: 'Photo as others will see it' })] : []),
          h(doc, 'p', '', {}, [String(note || '')]))
        notice.textContent = 'Anyone with the link can see and save this preview. Room, checklist, audio and video stay private. A new link replaces the old one.'
        grant.hidden = false
      } else {
        if (!/^\/api\/scan\/observation-view#[a-zA-Z0-9_-]+$/.test(body.path)) throw Error('Bad link')
        const link = h(doc, 'input', 'fp-input-el', { readonly: '', 'aria-label': 'One-hour link' })
        link.value = scope.owner!.server + body.path
        const copy = fpButton(doc, { label: 'Copy link', icon: 'copy', onClick: () => {
          if (!active()) return
          link.select()
          void win.navigator.clipboard?.writeText(link.value).then(() => { notice.textContent = 'Link copied. Expires in one hour.' }).catch(() => {
            notice.textContent = 'Select and copy the link.'
          })
        } })
        output.replaceChildren(h(doc, 'div', 'fp-input', {}, [link]), copy)
        notice.textContent = 'Link ready. Expires in one hour.'
        link.scrollIntoView({ block: 'center' })
      }
    } catch {
      notice.textContent = 'Could not confirm this change. Check your connection and the saved version before trying again.'
    } finally {
      if (which !== 'preview') {
        setButtonBusy(doc, button, null)
        grant.disabled = revoke.disabled = false
      }
    }
  }
  grant.onclick = () => void handle('grant')
  revoke.onclick = () => void handle('revoke')
  void handle('preview')
}
