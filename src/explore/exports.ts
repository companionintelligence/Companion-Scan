import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import type { RoomDownload } from './room-job.ts'

const trigger = document.getElementById('formats') as HTMLButtonElement
const dialog = document.getElementById('exports') as HTMLDialogElement
const choices = document.getElementById('choices')!
const status = document.getElementById('exportStatus')!
let active: AbortController | undefined

function cancel() {
  active?.abort()
  active = undefined
  status.textContent = ''
  for (const button of choices.querySelectorAll('button')) button.disabled = false
}
dialog.onclose = cancel
trigger.onclick = () => dialog.showModal()

export function formats(items: RoomDownload[] = []) {
  cancel()
  dialog.close()
  trigger.hidden = !items.length
  choices.replaceChildren()
  for (const item of items) {
    const button = document.createElement('button')
    const description = document.createElement('small')
    description.textContent = item.description
    button.textContent = item.label
    button.append(description)
    button.onclick = async () => {
      if (active) return
      if (
        item.type === 'room-capture' &&
        !confirm('Save private photos, camera poses and calibration from this scan to this device?')
      )
        return
      const request = (active = new AbortController())
      for (const entry of choices.querySelectorAll('button')) entry.disabled = true
      status.textContent = 'Preparing download…'
      try {
        const response = await fetch(apiUrl(item.url), {
          credentials: apiCredentials(),
          cache: 'no-store',
          redirect: 'error',
          signal: request.signal,
        })
        if (!response.ok || /text\/html|application\/json/i.test(response.headers.get('Content-Type') ?? ''))
          throw Error()
        const data = await response.blob()
        if (active !== request || !data.size) throw Error()
        const link = document.createElement('a')
        link.href = URL.createObjectURL(data)
        link.download = decodeURIComponent(item.url.slice('/scans/'.length))
          .replace('/', '-')
          .replace('.glb-', '-')
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 60000)
        status.textContent = 'Download requested.'
      } catch {
        if (active === request) {
          status.textContent = item.type === 'room-capture' || item.type === 'room-estimate'
            ? 'File unavailable. Sign in with the account that recorded this walk and check the original photos.'
            : 'File unavailable. Check your session and try again.'
        }
      } finally {
        if (active === request) {
          active = undefined
          for (const entry of choices.querySelectorAll('button')) entry.disabled = false
        }
      }
    }
    choices.append(button)
  }
}
