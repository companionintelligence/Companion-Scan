import { noQueueHeaders } from '../project/frame-sync.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { saveFile } from '../shared/save-file.ts'

let selected: string | null = null
let lifetime: AbortController | undefined

/** Only expose this expensive operation for an authenticated, authorized scan.
 * It is local to this selection and must never replay from an offline queue. */
export function showBlenderDownload(slug: string | null, id: string | null) {
  const button = document.querySelector<HTMLButtonElement>('#scan-blender-download')
  const message = document.getElementById('scan-blender-status')
  if (!button || !message) return
  const path = slug && id ? '/worlds/' + encodeURIComponent(slug) + '/scans/' + encodeURIComponent(id) : null
  if (selected === path) return
  selected = path
  lifetime?.abort()
  button.hidden = true
  button.disabled = false
  button.onclick = null
  message.textContent = ''
  if (!path) return
  lifetime = new AbortController()
  const signal = lifetime.signal
  const request: RequestInit = { signal, cache: 'no-store', credentials: apiCredentials(), redirect: 'error' }
  void fetch(apiUrl(path + '/blender-status'), request)
    .then(async (response) => {
      if (!response.ok || (await response.json()).enabled !== true || signal.aborted) return
      button.hidden = false
      button.onclick = async () => {
        if (signal.aborted || button.disabled) return
        button.disabled = true
        message.textContent = 'Building the editable scene and checking object positions…'
        try {
          const response = await fetch(apiUrl(path + '/blender.zip'), {
            ...request,
            method: 'POST',
            headers: { ...noQueueHeaders(), 'Content-Type': 'application/json' },
            body: '{}',
          })
          if (!response.ok)
            throw Error(
              response.status === 503
                ? 'The Blender worker is busy. Try again shortly.'
                : response.status === 409
                  ? 'The scan changed. Reopen it and try again.'
                  : 'Could not verify the scene. Your scan is unchanged.',
            )
          if (response.headers.get('Content-Type') !== 'application/zip')
            throw Error('Check your sign-in and reopen this scan.')
          const blob = await response.blob()
          if (signal.aborted) return
          const saved = await saveFile(document, 'scan-blender.zip', blob, signal)
          if (!signal.aborted)
            message.textContent =
              saved === 'left'
                ? 'Sharing cancelled.'
                : 'Your file includes a Blender scene, tagged GLB and verification report.'
        } catch (error) {
          if (!signal.aborted)
            message.textContent =
              error instanceof RangeError
                ? 'This file exceeds the phone’s 32 MiB share limit. Download it from a computer.'
                : error instanceof Error && !(error instanceof TypeError)
                  ? error.message
                  : 'Could not reach Scan. Try again.'
        } finally {
          if (!signal.aborted) button.disabled = false
        }
      }
    })
    .catch(() => {
      /* Older servers, offline viewers and shared links have no worker. */
    })
}
