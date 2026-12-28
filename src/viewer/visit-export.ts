import { noQueueHeaders } from '../project/frame-sync.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { h } from '../ui/fp/dom.ts'
import { visitReceipt, type Receipt } from './visit-receipt.ts'
import type { WorldJob } from '../world/types.ts'

interface Selection { earlierScan: string; laterScan: string; revision: string }
interface Preview {
  roomReview: string
  room: string
  simulated: boolean
  earlier: number
  later: number
  shared: number
  originAccuracyM?: number
}

export function visitExport(doc: Document, scene: {slug: string; token: string | null}, selection: Selection) {
  const url = '/worlds/' + encodeURIComponent(scene.slug)
  const controller = new AbortController()
  const { signal } = controller
  const headers = { ...noQueueHeaders(), ...(scene.token ? {Authorization: 'Bearer ' + scene.token} : {}) }
  const options: RequestInit = { credentials:apiCredentials(), cache:'no-store', referrerPolicy:'no-referrer', redirect:'error', signal }
  const status = h(doc, 'p', 'ed-say', {role: 'status'})
  const button = h(doc, 'button', 'ed-btn is-line', {type:'button'}, ['Review full scan upload'])
  const includeOrigin = h(doc, 'input', '', {type:'checkbox'})
  const permission = h(doc, 'label', 'visits-location', {hidden:''}, [
    includeOrigin, 'Also include the confirmed map coordinates in this replay for Worldscale.',
  ])
  const container = h(doc, 'div', 'visits-export', {}, [status, permission, button])
  let preview: Preview | undefined
  includeOrigin.onchange = () => {
    // A different permission needs its own review. An older grant cannot be upgraded in place.
    preview = undefined
    button.textContent = 'Review sharing again'
    status.textContent = 'Location permission changed. Review before sending.'
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const interrupted = 'Delivery unconfirmed. Check both Memory jobs before trying again.'
  const poll = async (receipts: Receipt[], left: number) => {
    try {
      const response = await fetch(apiUrl(url + '/jobs'), { ...options, headers })
      if (!response.ok) throw new Error()
      const jobs: WorldJob[] = await response.json()
      if (signal.aborted) return
      const states = receipts.map(receipt => visitReceipt(receipt, jobs))
      const waiting = states.includes('waiting')
      status.textContent = 'Earlier visit ' + states[0] + '. Later visit ' + states[1] + '.'
      if (waiting && left > 0) timer = setTimeout(() => void poll(receipts, left - 1), 2500)
      else if (waiting || states.includes('unconfirmed')) status.textContent += ' Check Jobs for details.'
    } catch {
      if (!signal.aborted) status.textContent = interrupted
    }
  }
  button.onclick = async () => {
    button.disabled = true
    includeOrigin.disabled = true
    status.textContent = preview ? 'Requesting both transfers…' : 'Checking access and alignment…'
    try {
      const response = await fetch(apiUrl(url + '/visit-comparison/memory'), {
        ...options, method: 'POST', headers: { ...headers, 'Content-Type':'application/json' },
        body: JSON.stringify({...selection, includeOrigin:includeOrigin.checked, roomReview:preview?.roomReview}),
      })
      if (signal.aborted) return
      if (!response.ok) {
        status.textContent = response.status === 409 ? 'Use your own aligned walks in one room. Run Understand, check the matches and compare again.'
          : response.status === 503 ? 'Connect Companion Memory in the Hub, then compare again.'
          : response.status === 403 || response.status === 401 ? 'Sign in as the editor who captured both visits.'
          : preview ? interrupted : 'Could not review both visits. Compare again.'
        return
      }
      if (preview) {
        const { receipts } = await response.json() as {receipts:Receipt[]}
        if (response.status !== 202 || receipts.length !== 2 || receipts[0]?.scanId !== selection.earlierScan ||
            receipts[1]?.scanId !== selection.laterScan || receipts.some(r => !r.jobId || !r.revision)) throw new Error()
        permission.hidden = true
        button.hidden = true
        await poll(receipts, 120)
        return
      }
      const data = await response.json() as Preview
      if (signal.aborted || !/^[a-f0-9]{64}$/.test(data.roomReview) || !data.shared) throw new Error()
      preview = data
      permission.hidden = !Number.isFinite(data.originAccuracyM)
      includeOrigin.disabled = false
      status.textContent = (data.simulated ? 'Simulation · ' : '') + data.room + ' · ' +
        data.earlier + ' earlier and ' + data.later + ' later sightings. ' + data.shared + ' matched across visits. ' +
        'The replay uses measured sightings only. Both full scans share 3D files, tags, notes, dates and any location data with your connected Companion Memory. Deleting a scan here leaves that copy in Memory. ' +
        (includeOrigin.checked ? 'The replay also shares the map origin with a reported accuracy of ' + data.originAccuracyM + ' m.'
          : 'The replay uses local coordinates only.')
      button.textContent = 'Send both full scans'
      button.disabled = false
    } catch {
      if (!signal.aborted) status.textContent = preview ? interrupted : 'Review unavailable. Check Scan and compare again.'
    }
  }
  return { container, dispose: () => { controller.abort(); clearTimeout(timer) } }
}
