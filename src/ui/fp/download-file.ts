/**
 * Saves a file of the Scan server.
 *
 * A browser follows a link to it, with the credential its route reads. An app reads the file with the page's own fetch, whose
 * header carries the sign-in (src/shared/shell-sign-in.ts). A link sends no header, the app hands its address to the person's
 * browser, which holds no session, and a Companion Hub's login reads the sign-in from the header alone
 * (docs/operations/COMPANION_HUB.md). The desktop app then saves what it read, and a phone app opens the share sheet with it
 * (src/shared/save-file.ts).
 *
 * A file too large for that still goes to the person's browser, by a link with a URL token (src/shared/url-token.ts). A Hub's
 * login asks for a sign-in there and then sends the browser on to the file.
 */
import { addAccessToken } from '../../shared/access-token.ts'
import { apiBase, apiCredentials, isCapacitorShell, isNativeShell, needsShellFetch } from '../../shared/api-base.ts'
import { MOST_SHARED_BYTES, saveFile } from '../../shared/save-file.ts'
import { signedMediaUrl } from '../../shared/url-token.ts'
import { failureText, signInAsked } from './failure-text.ts'
import { cantReach, DOWNLOAD_COPY, fileFailed, SHARE_COPY } from './share-copy.ts'
import { serverName } from './sign-in-page.ts'
import { showToast, type ToastHandle, type ToastOptions } from './toast.ts'

export interface DownloadOptions {
  /** What the file is called. Without one the server names it, and an app, which can't read that, names it by its address. */
  name?: string
  /** A world's member token, which only `/worlds/...` paths are given. */
  token?: string
  /** Shows an app's toasts. The editor has a place of its own for them. */
  say?: (options: ToastOptions) => ToastHandle
  /** What an app says when the server has no such file (404), in place of a file it couldn't make. */
  missing?: string
}

/** The most the desktop app reads: the whole file is in memory before it is saved, and a trained splat can take gigabytes. */
const MOST_SAVED_BYTES = 512 * 1024 * 1024

const memberToken = (path: string, token = ''): string => path.startsWith('/worlds/') ? token : ''

/** A link that is not on the page, so no tap handler sees it. */
async function followLink(doc: Document, path: string, { name, token }: DownloadOptions): Promise<void> {
  const link = doc.createElement('a')
  link.href = await signedMediaUrl(path, memberToken(path, token))
  link.download = name ?? ''
  link.click()
}

/** A name for a file that no link names: the last part of its address, after the scan or the Place it is of. */
export function nameFromPath(path: string): string {
  const [of = '', file = ''] = path.split(/[?#]/, 1)[0]!.split('/').slice(-2).map(decodeURIComponent)
  return of === 'scans' || of === 'sessions' ? file : `${of.replace(/\.glb$/i, '')}-${file}`
}

/** The file, null for one over `most` bytes, or the server's status when it didn't give it. */
async function readFile(url: string, most: number, signal: AbortSignal): Promise<Blob | null | number> {
  const response = await fetch(url, { credentials: apiCredentials(), redirect: 'error', signal })
  const tooLarge = Number(response.headers.get('Content-Length')) > most
  if (!response.ok || tooLarge) {
    void response.body?.cancel()
    return response.ok ? null : response.status
  }
  const file = await response.blob()
  return file.size > most ? null : file
}

/** The files being read, so a second tap doesn't read one twice. */
const reading = new Set<string>()

export async function downloadFile(doc: Document, path: string, options: DownloadOptions = {}): Promise<void> {
  if (!isNativeShell()) return await followLink(doc, path, options)
  if (reading.has(path)) return
  reading.add(path)
  const say = options.say ?? ((toast: ToastOptions) => showToast(doc, toast))
  const server = serverName(apiBase())
  const stop = new AbortController()
  const waiting = say({ message: DOWNLOAD_COPY.preparing, stays: true, action: { label: SHARE_COPY.cancel, run: () => stop.abort() } })
  const most = isCapacitorShell() ? MOST_SHARED_BYTES : MOST_SAVED_BYTES
  const failed = async (status: number): Promise<void> => {
    // A 401 is said as it is, with no check of the server first.
    const said = status === 401 ? signInAsked()
      : status === 404 && options.missing ? options.missing
      : await failureText(status, status ? fileFailed(server) : cantReach(server))
    say({ message: said, kind: 'err' })
  }
  try {
    const file = await readFile(addAccessToken(path, memberToken(path, options.token)), most, stop.signal)
    if (file === null) {
      say({ message: DOWNLOAD_COPY.inBrowser })
      await followLink(doc, path, options)
    } else if (typeof file === 'number') await failed(file)
    else {
      const saved = await saveFile(doc, options.name || nameFromPath(path), file, stop.signal).catch(() => null)
      if (saved === null) say({ message: DOWNLOAD_COPY.notShared, kind: 'err' })
      else if (saved === 'saving') say({ message: DOWNLOAD_COPY.started, kind: 'ok' })
    }
  } catch {
    if (!stop.signal.aborted) await failed(0)
  } finally {
    waiting.dismiss()
    reading.delete(path)
  }
}

/**
 * In an app, saves the server's file itself when a link to one is pressed. Heard on the window, so before anything on the
 * page: the signing of links (src/shared/url-token.ts) leaves a press that is spent alone.
 */
export function installDownloadLinks(doc: Document, say?: DownloadOptions['say']): void {
  if (!isNativeShell()) return
  doc.defaultView?.addEventListener('click', (event) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href][download]')
    if (!link || !needsShellFetch(link.href)) return
    event.preventDefault()
    const address = new URL(link.href)
    const token = address.searchParams.get('token') ?? ''
    address.searchParams.delete('token')
    void downloadFile(doc, address.pathname + address.search, { name: link.download, token, ...(say ? { say } : {}) })
  }, true)
}
