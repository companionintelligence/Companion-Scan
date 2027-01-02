import { saveFile } from '../shared/save-file.ts'
import { failureText } from '../ui/fp/failure-text.ts'
import { DOWNLOAD_COPY } from '../ui/fp/share-copy.ts'
import type { WorldJob, WorldProject } from '../world/types.ts'

type Place = Pick<WorldProject, 'shareSlug' | 'worldId' | 'scans'>
type Send = (path: string, options: RequestInit) => Promise<Response>

class ExportProblem extends Error {}

async function requireReply(response: Response): Promise<Response> {
  if (response.ok) return response
  if (response.status === 401 || response.status === 403) throw new ExportProblem(await failureText(response.status, 'Check your sign-in or ask for access to this Place.'))
  if (response.status === 409 || response.status === 404) throw new ExportProblem('This file changed or is no longer available. Ask an editor to rebuild it.')
  throw new ExportProblem('The server could not prepare this Place. Try again.')
}

const isExport = (value: WorldJob, place: Place): boolean =>
  value?.type === 'export-world' && value.worldId === place.worldId && !!value.jobId

/** A place's single GLB may be overwritten by another build. Always ask for the exact completed job. */
export async function placeGlb(place: Place, edit: boolean, send: Send, wait: () => Promise<void>, update: (message: string) => void) {
  const base = '/worlds/' + encodeURIComponent(place.shareSlug)
  const jobs = async (): Promise<WorldJob[]> => {
    const list = await (await requireReply(await send(base + '/jobs', {}))).json()
    if (!Array.isArray(list)) throw new ExportProblem('Could not read the list of exports. Try again.')
    return list.filter(job => isExport(job, place))
  }

  let job: WorldJob | undefined
  if (edit) {
    update('Preparing all saved scans…')
    const queued = await requireReply(await send(base + '/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'export-world' }),
    }))
    job = await queued.json() as WorldJob
    if (!isExport(job, place)) throw new ExportProblem('The server did not confirm the export. Try again.')
    const id = job.jobId
    while (job?.status === 'queued' || job?.status === 'processing') {
      update(job.status === 'queued' ? 'Waiting for the server…' : 'Building the Place file…')
      await wait()
      job = (await jobs()).find(item => item.jobId === id)
    }
  } else {
    update('Checking for a saved file…')
    job = (await jobs()).filter(item => item.status === 'completed')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    if (!job) throw new ExportProblem('Ask an editor to export this Place first.')
  }
  if (job?.status !== 'completed' || job.outcome === 'skipped') throw new ExportProblem('Export did not finish. Check the job list and try again.')
  // The standard action never asks for the opt-in per-scan and object Earth poses. An older
  // plain job is not a fallback because all builds share the same file.
  if (job.payload?.['includeGeoPose'] === true) {
    throw new ExportProblem('This export includes GeoPose locations. Ask an editor to export the Place again without GeoPose.')
  }
  const details = job.artifacts?.find(item => item.type === 'world-glb')?.metadata
  if (!details?.['sourceRevision'] || !details['sha256']) throw new ExportProblem('This file needs a newer Scan server. Update the server and export again.')
  if (details['scanCount'] !== place.scans.length || !Array.isArray(details['missingScans']) || details['missingScans'].length) {
    throw new ExportProblem('Some scans are missing. Check the scans in this Place and export again.')
  }
  update('Downloading the Place file…')
  const response = await requireReply(await send(base + '/export.glb?jobId=' + encodeURIComponent(job.jobId), {}))
  const file = await response.blob()
  if (file.type.split(';')[0] !== 'model/gltf-binary' || file.size !== details['bytes'] || file.size < 12) {
    throw new ExportProblem('The file was incomplete. Try the download again.')
  }
  const warnings = Array.isArray(details['warnings']) && details['warnings'].length > 0
  return { file, warnings }
}

interface ExportHost {
  cadground?(): import('./cadground-mesh.ts').RoomSource[]
  place(): Place | null
  canEdit(): boolean
  unsaved(): boolean
  send: Send
  notify(message: string, error: boolean): void
}

export function mountPlaceExport(host: ExportHost, doc: Document = document) {
  const button = doc.querySelector<HTMLButtonElement>('#place-export')!
  const note = doc.getElementById('place-export-note')!
  const menu = doc.getElementById('place-menu')!
  let active: AbortController | null = null
  const cad = doc.querySelector<HTMLButtonElement>('#cadground-export')
  let review: AbortController | null = null
  cad?.addEventListener('click', async () => {
    const place = host.place()
    if (!place || !host.canEdit() || !host.cadground || review) return
    if (host.unsaved()) {
      note.textContent = 'Save your changes before exporting.'
      return
    }
    const run = review = new AbortController()
    try {
      const { reviewCadground } = await import('./cadground-review.ts')
      const current = () => !run.signal.aborted && host.place() === place && host.canEdit() && !host.unsaved()
      if (!current()) return
      await reviewCadground(doc, () => current() ? host.cadground!() : [], run.signal)
    } catch {
      if (!run.signal.aborted) host.notify('Could not open CADground review. Reload the editor and try again.', true)
    } finally {
      if (review === run) review = null
    }
  })
  function refresh() {
    if (cad) {
      cad.hidden = !host.cadground || !host.place()?.scans.length || !host.canEdit()
      if (cad.hidden) review?.abort()
    }
    if (active) return
    const place = host.place()
    button.hidden = note.hidden = !place?.scans.length
    button.querySelector('span')!.textContent = host.canEdit() ? 'Export whole Place (GLB)' : 'Download Place (GLB)'
    note.textContent = 'All saved floors, including tags and photo crops.'
  }
  menu.addEventListener('toggle', refresh)
  button.addEventListener('click', async () => {
    const place = host.place()
    if (!place?.scans.length || active) return
    if (host.unsaved()) {
      note.textContent = 'Save your changes before exporting.'
      return
    }
    const edit = host.canEdit()
    const run = active = new AbortController()
    const current = () => active === run && host.place()?.shareSlug === place.shareSlug && (!edit || host.canEdit())
    const timer = setTimeout(() => run.abort(), 120_000)
    button.disabled = true
    try {
      const { file, warnings } = await placeGlb(place, edit, (url, options) => {
        if (!current()) throw new ExportProblem('Place or access changed. Try again.')
        return host.send(url, { ...options, cache: 'no-store', signal: run.signal })
      }, () => new Promise(resolve => setTimeout(resolve, 1200)), message => { if (current()) note.textContent = message })
      if (!current() || run.signal.aborted) return
      if (host.unsaved()) throw new ExportProblem('Save your changes and export again.')
      const saved = await saveFile(doc, place.shareSlug + '.world.glb', file, run.signal).catch((error: unknown) => {
        throw new ExportProblem(error instanceof RangeError ? 'This file is too large to share here. Export the Place in a browser.' : DOWNLOAD_COPY.notShared)
      })
      // A phone app's share sheet says itself what became of the file.
      note.textContent = [saved === 'saving' ? DOWNLOAD_COPY.started : '', warnings ? 'Check the export warnings under Advanced.' : ''].join(' ').trim()
      if (note.textContent) host.notify(note.textContent, false)
    } catch (error) {
      if (!current()) return
      const message = run.signal.aborted ? 'Still waiting. Check the job list before retrying.'
        : error instanceof ExportProblem ? error.message : await failureText(0, 'Could not reach the server. Check the connection and retry.')
      if (!current()) return
      note.textContent = message
      host.notify(message, true)
    } finally {
      clearTimeout(timer)
      if (active === run) {
        active = null
        button.disabled = false
      }
    }
  })
  return {
    refresh,
    reset() {
      review?.abort()
      review = null
      if (cad) cad.hidden = true
      active?.abort()
      active = null
      button.disabled = false
      button.hidden = note.hidden = true
    },
  }
}
