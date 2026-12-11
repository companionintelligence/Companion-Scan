/**
 * What a scan holds, in words: for the question Stop asks, and for the card the start screen shows once the page has
 * reloaded. The card's numbers are kept in sessionStorage (counts only, no place and no photo) until it is shown.
 */
import { LAST_SAVED_SCAN_KEY } from '../shared/storage-keys.ts'
import { iconLabel } from './icons.ts'
import { MODEL_LOCATION_NOTE } from './kept-models.ts'

export interface ScanTally {
  photos: number
  objects: number
  /** Camera frames sent to the Scan server for 3D, or 0. */
  frames: number
  /** Photos taken and not yet identified: their objects are not counted yet. */
  unread?: number
}

export interface SavedScan extends ScanTally {
  /**
   * 'uploaded': on the server. 'queued': on this phone, sends when the server is reachable. 'kept': on this phone with no
   * Scan server, its 3D model in the app's files.
   */
  where: 'uploaded' | 'queued' | 'kept'
  /** The kept model's file name, when `where` is 'kept'. */
  model?: string
}

const count = (n: number, word: string): string => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/** One short line: while photos wait to be identified, how many; else what was found. */
export function tallyLine(tally: ScanTally): string {
  return tally.unread
    ? `${count(tally.photos, 'photo')} · ${tally.unread} being read`
    : `${count(tally.photos, 'photo')} · ${count(tally.objects, 'object')}`
}

export function unreadLine(unread: number): string {
  return `${count(unread, 'photo')} still being identified.`
}

export function framesLine(tally: ScanTally): string {
  return tally.frames > 0
    ? `${count(tally.frames, 'camera frame')} sent to your server.`
    : 'No camera frames sent. If your server can build 3D, turn on Stream under More before you walk.'
}

export function rememberSavedScan(saved: SavedScan): void {
  try {
    sessionStorage.setItem(LAST_SAVED_SCAN_KEY, JSON.stringify(saved))
  } catch (error) {
    console.warn('[scan summary] could not keep the summary', error)
  }
}

/** The kept summary, once: reading it removes it. */
function takeSavedScan(): SavedScan | null {
  try {
    const raw = sessionStorage.getItem(LAST_SAVED_SCAN_KEY)
    if (!raw) return null
    sessionStorage.removeItem(LAST_SAVED_SCAN_KEY)
    const saved = JSON.parse(raw) as SavedScan
    return typeof saved.photos === 'number' && typeof saved.objects === 'number' ? saved : null
  } catch {
    return null
  }
}

/**
 * After a Stop, put the saved card at the head of the start screen's cards. A model kept on the phone is offered to
 * `onShare`; an uploaded or queued scan to the 3D view.
 */
export function showSavedScanCard(onHistory: () => void, onShare: (model: string) => void, doc: Document = document): void {
  const saved = takeSavedScan()
  const paths = doc.getElementById('start-paths')
  if (!saved || !paths?.parentElement) return

  const card = doc.createElement('section')
  card.id = 'saved-scan-card'
  card.setAttribute('aria-label', 'Last scan')
  const title = doc.createElement('strong')
  title.textContent = saved.where === 'uploaded' ? '✓ Scan saved to your server' : '✓ Scan saved on this phone'
  const detail = doc.createElement('p')
  const found = tallyLine({ ...saved, unread: 0 })
  const left = saved.unread ? ` ${count(saved.unread, 'photo')} not identified.` : ''
  detail.textContent = saved.where === 'uploaded'
    ? `${found}.${left} ${framesLine(saved)}`
    : saved.where === 'queued'
      ? `${found}.${left} It sends when your server is reachable.`
      : `${found}.${left} The 3D model is on this phone. ${MODEL_LOCATION_NOTE}`
  const actions = doc.createElement('div')
  actions.className = 'saved-scan-actions'
  const history = doc.createElement('button')
  history.type = 'button'
  history.className = 'ci-inline-btn'
  history.innerHTML = iconLabel('clock', 'Past scans', { size: '16px' })
  history.addEventListener('click', onHistory)
  let next: HTMLElement
  const { model } = saved
  if (saved.where === 'kept' && model) {
    const share = doc.createElement('button')
    share.type = 'button'
    share.innerHTML = iconLabel('box', 'Share 3D model', { size: '16px' })
    share.addEventListener('click', () => onShare(model))
    next = share
  } else {
    const view = doc.createElement('a')
    view.href = '/viewer.html'
    view.innerHTML = iconLabel('monitor', 'View in 3D', { size: '16px' })
    next = view
  }
  next.className = 'ci-inline-btn ci-inline-btn--primary'
  const dismiss = doc.createElement('button')
  dismiss.type = 'button'
  dismiss.className = 'saved-scan-dismiss'
  dismiss.setAttribute('aria-label', 'Dismiss')
  dismiss.textContent = '✕'
  dismiss.addEventListener('click', () => card.remove())
  actions.append(history, next)
  card.append(dismiss, title, detail, actions)
  paths.parentElement.insertBefore(card, paths)
}
