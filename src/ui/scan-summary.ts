/**
 * What a walk holds, in words and what its save has to say once the page has reloaded: the room to open and the toast
 * over it (A17c and A17d). It crosses the reload in sessionStorage, with no photo in it and is read once.
 */
import { LAST_SAVED_SCAN_KEY } from '../shared/storage-keys.ts'
import { heldPhotosLine, NOT_KEPT_LINE, savedToast } from './fp/finish-copy.ts'

export interface ScanTally {
  photos: number
  objects: number
  /** Photos taken and not yet identified: their objects are not counted yet. */
  unread?: number
}

export interface SavedScan {
  /** 'uploaded': on the server. 'queued': on this phone, which sends it when it can. */
  where: 'uploaded' | 'queued'
  /** The place and the room it was saved into. The room's page opens; with none, Home alone. */
  projectId: string | null
  areaId: string | null
  /** The room (or thing) Finish named it. */
  name: string
  /** Photos for 3D this phone still holds (../capture/held-frames.ts). */
  held: number
  /** The server had not closed the walk's photo session yet when the page went back to Home. */
  stillClosing?: boolean
  /** Object recognition exhausted its attempts on these photos. */
  unlabelled?: number
  syncPointStatus?: 'saved' | 'rejected' | 'unconfirmed'
  /** Finish explicitly saved this native walk without a sync point. */
  standalone?: boolean
  /** The phone had no room to keep a copy before it sent the scan (the outbox's 'offline-queue-failed'). */
  notKept?: boolean
}

const count = (n: number, word: string): string => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

/** One short line: while photos wait to be identified, how many; else what was found. */
export function tallyLine(tally: ScanTally): string {
  return tally.unread
    ? `${count(tally.photos, 'photo')} · ${tally.unread} being read`
    : `${count(tally.photos, 'photo')} · ${count(tally.objects, 'object')}`
}

/** A previously queued room was uploaded while another screen was open. */
export function syncNews(syncPointStatus: NonNullable<SavedScan['syncPointStatus']>) {
  return savedNews({ where: 'uploaded', name: 'Room', projectId: null, areaId: null, held: 0, syncPointStatus })!
}

/** The toast over the page a save goes back to; null when the Finish sheet has said it all. */
export function savedNews(saved: SavedScan): { message: string, kind: 'ok' | 'warn' } | null {
  const uploaded = saved.where === 'uploaded'
  const suffix = saved.syncPointStatus === 'saved' ? ' with sync point' : saved.standalone ? ' without a sync point' : ''
  const said = uploaded ? savedToast(saved.name) + suffix : ''
  const warnings: string[] = []
  if (uploaded && saved.syncPointStatus === 'rejected') warnings.push('The server could not use the sync point. This walk needs alignment.')
  if (uploaded && saved.syncPointStatus === 'unconfirmed') warnings.push('The server did not confirm the sync point.')
  // Said here, on the page the save goes to. The outbox said it as the save began and the reload took that away.
  if (uploaded && saved.notKept) warnings.push(NOT_KEPT_LINE)
  if (saved.held > 0) warnings.push(heldPhotosLine(saved.held))
  if (typeof saved.unlabelled === 'number' && saved.unlabelled > 0) {
    warnings.push(`Couldn’t identify objects in ${count(saved.unlabelled, 'photo')}.`)
  }
  if (warnings.length) return { message: `${said ? `${said}. ` : ''}${warnings.join(' ')}`, kind: 'warn' }
  return said ? { message: said, kind: 'ok' } : null
}

/**
 * When Home reads the Place again after a save, in ms. The server plans a walk's 3D once its photo session is closed, and
 * a first read before that can't say that the 3D starts by itself. Kept photos are tried every minute.
 */
export function readAgainAfter(saved: Pick<SavedScan, 'held' | 'stillClosing'>): readonly number[] {
  return saved.stillClosing || saved.held > 0 ? [15_000, 75_000, 195_000] : []
}

export function rememberSavedScan(saved: SavedScan): void {
  try {
    sessionStorage.setItem(LAST_SAVED_SCAN_KEY, JSON.stringify(saved))
  } catch (error) {
    console.warn('[scan summary] could not keep the summary', error)
  }
}

/** What was kept, once: reading it removes it. */
export function takeSavedScan(): SavedScan | null {
  try {
    const raw = sessionStorage.getItem(LAST_SAVED_SCAN_KEY)
    if (!raw) return null
    sessionStorage.removeItem(LAST_SAVED_SCAN_KEY)
    const saved = JSON.parse(raw) as SavedScan
    return typeof saved.name === 'string' && typeof saved.held === 'number' ? saved : null
  } catch {
    return null
  }
}
