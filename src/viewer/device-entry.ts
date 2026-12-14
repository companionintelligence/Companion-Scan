/**
 * The Share menu's "Open on another device" entry: this Place's editor address with no key on it, as a QR code and a link
 * to copy, for a phone, a tablet or a headset. The link and what it gives are ./device-link.ts's rules.
 *
 * Built here rather than in viewer.html, so the entry and its panel come with the menu that wires them (share-menu.ts).
 * Styles: `.share-device` in public/styles/app.css.
 */
import { addressReach } from '../agents/agent-setup.ts'
import { apiBase } from '../shared/api-base.ts'
import { copyText } from '../ui/copy-text.ts'
import { icon } from '../ui/icons.ts'
import { deviceEditorLink, deviceNote, fetchDeviceAccess, type DeviceNote } from './device-link.ts'

export interface OtherDevice {
  /** The Place on screen (`onScreen`: the query that names it), with its share links when this page may read them. */
  show: (links: Partial<Record<'viewer' | 'commenter' | 'editor', string>> | null, onScreen: string) => void
  /** Closes the panel. */
  close: () => void
  /** A Place switch: closed and unusable until the next {@link OtherDevice.show}. */
  reset: () => void
}

/** Adds the entry and its panel to the Share menu's list, before `before`. */
export function mountOtherDevice(list: HTMLElement, before: Element | null): OtherDevice {
  const doc = list.ownerDocument
  const button = doc.createElement('button')
  button.type = 'button'
  button.id = 'share-entry-device'
  button.className = 'share-entry'
  button.disabled = true
  button.setAttribute('aria-expanded', 'false')
  button.setAttribute('aria-controls', 'share-device-panel')
  const label = doc.createElement('span')
  label.className = 'share-entry-label'
  label.innerHTML = icon('monitor')
  label.append(' Open on another device')
  const hint = doc.createElement('small')
  hint.className = 'share-entry-note'
  hint.textContent = 'Loading…'
  button.append(label, hint)

  const panel = doc.createElement('div')
  panel.id = 'share-device-panel'
  panel.className = 'share-device'
  panel.hidden = true
  list.insertBefore(button, before)
  list.insertBefore(panel, before)

  let link: string | undefined
  let place = ''
  let editLink = false
  /** Moves on each open and close, so an answer for a panel that has moved on is dropped. */
  let turn = 0

  const close = (): void => {
    turn += 1
    panel.hidden = true
    panel.replaceChildren()
    button.setAttribute('aria-expanded', 'false')
  }

  const say = (note: Pick<DeviceNote, 'tone' | 'text'>): HTMLParagraphElement => {
    const p = doc.createElement('p')
    p.className = 'share-device-note'
    p.dataset['tone'] = note.tone
    p.setAttribute('role', 'status')
    p.textContent = note.text
    return p
  }

  /** The code, what it gives, the address and its copy button; or only the note that says why there is none. */
  const render = async (url: string, note: DeviceNote, mine: number): Promise<void> => {
    if (!note.offer) {
      panel.replaceChildren(say(note))
      return
    }
    const plate = doc.createElement('div')
    plate.className = 'qr-plate'
    try {
      // Loaded when a code is first drawn: the encoder is TypeScript that Node cannot load, and tests import this menu.
      const { qrCodeSvg } = await import('../ui/qr-code.ts')
      plate.innerHTML = qrCodeSvg(url, { size: 240, label: 'The editor address for this place' })
    } catch {
      plate.textContent = 'No code could be drawn for this address. Copy the link instead.'
    }
    if (mine !== turn) return
    const address = doc.createElement('code')
    address.className = 'share-device-url'
    address.textContent = url
    const copy = doc.createElement('button')
    copy.type = 'button'
    copy.className = 'share-device-copy'
    const copyLabel = doc.createElement('span')
    copyLabel.textContent = 'Copy link'
    copy.innerHTML = icon('link')
    copy.append(copyLabel)
    copy.addEventListener('click', () => {
      void copyText(url, { after: copy }).then((outcome) => {
        copyLabel.textContent = outcome === 'copied' ? 'Link copied' : 'Copy it below'
        setTimeout(() => { copyLabel.textContent = 'Copy link' }, 1500)
      })
    })
    panel.replaceChildren(plate, say(note), address, copy)
    panel.scrollIntoView?.({ block: 'nearest' })
  }

  button.addEventListener('click', () => {
    const wasOpen = !panel.hidden
    close()
    if (wasOpen) return
    const page = doc.defaultView!.location
    const url = deviceEditorLink(link, place, apiBase() || page.origin)
    const query = new URL(url).searchParams
    const slug = query.get('world') ?? `project-${query.get('project')}`
    const mine = turn
    panel.hidden = false
    button.setAttribute('aria-expanded', 'true')
    panel.replaceChildren(say({ tone: 'info', text: 'Checking this server…' }))
    void fetchDeviceAccess(slug).then((access) => {
      if (mine === turn) return render(url, deviceNote(access, addressReach(url), editLink), mine)
    })
  })

  return {
    show(links, onScreen) {
      close()
      place = onScreen
      link = links?.editor ?? links?.commenter ?? links?.viewer
      editLink = Boolean(links?.editor)
      button.disabled = false
      hint.textContent = 'A phone, tablet or headset, by QR code.'
    },
    close,
    reset() {
      close()
      link = undefined
      editLink = false
      button.disabled = true
      hint.textContent = 'Loading…'
    },
  }
}
