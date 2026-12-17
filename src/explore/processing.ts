import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import type { Space } from './model.ts'
import { roomDownloads, roomArtifact, roomPending, roomStatus, type RoomJob } from './room-job.ts'

/** Only one polling loop, tied to the selected scan. Jobs themselves survive navigation. */
export function processingPanel(onReady: (room: Space) => void) {
  const row = document.getElementById('processing')!
  const build = document.getElementById('build') as HTMLButtonElement
  const message = document.getElementById('progress')!
  const submitting = new WeakSet<Space>()
  let timer = 0,
    revision = 0
  function show(s?: Space) {
    window.clearTimeout(timer)
    const current = ++revision
    row.hidden = !s?.source
    if (!s?.source) return
    const source = s.source
    function accept(update: RoomJob) {
      source.latest = update
      const ready = !!roomArtifact(update, source.model)
      if (ready) {
        source.built = true
        source.downloads = [
          ...roomDownloads(source.primary, update.scanId!, [update]),
          ...source.downloads.filter((x) => x.type.startsWith('splat-')),
        ]
      }
      if (activeRoom !== s) return
      show(s)
      if (ready) onReady(s!)
    }
    const job = source.latest
    const active = roomPending(job)
    build.textContent = active ? 'Building…' : source.built ? 'Rebuild room' : 'Build room'
    build.disabled = active || submitting.has(s)
    message.textContent =
      roomStatus(job, source.model) ||
      (source.built ? 'Saved room model.' : 'Combine saved photos and geometry on your Scan server.')
    if (active && job) {
      timer = window.setTimeout(async () => {
        try {
          const response = await fetch(apiUrl(source.jobs), {
            credentials: apiCredentials(),
            redirect: 'error',
            cache: 'no-store',
          })
          if (!response.ok) throw Error()
          const jobs = (await response.json()) as RoomJob[]
          if (revision !== current) return
          const update = jobs.find(
            (j) => j.jobId === job.jobId && j.scanId === s.scanId && j.type === job.type,
          )
          if (!update) throw Error()
          accept(update)
        } catch {
          if (current !== revision) return
          message.textContent = 'Lost contact with the server. Check the build again.'
          build.textContent = 'Check status'
          build.disabled = false
          build.onclick = () => show(s)
        }
      }, 2500)
    }
    build.onclick = async () => {
      if (build.disabled || submitting.has(s)) return
      submitting.add(s)
      build.disabled = true
      message.textContent = 'Requesting a room model…'
      let error = ''
      let update: RoomJob | undefined
      try {
        const response = await fetch(apiUrl(source.jobs), {
          method: 'POST',
          body: JSON.stringify({ type: 'room-reconstruct', scanId: s.scanId }),
          headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
          credentials: apiCredentials(),
          redirect: 'error',
        })
        if (!response.ok) {
          error =
            response.status === 401 || response.status === 403
              ? 'Sign in with editor access to build this room.'
              : 'Could not queue a room build. Check that your Scan server supports room models.'
          return
        }
        const queued = (await response.json()) as RoomJob
        if (!queued.jobId || queued.type !== 'room-reconstruct' || queued.scanId !== s.scanId) throw Error()
        update = queued
      } catch {
        error = 'The server did not confirm the build. Check processing in the editor before retrying.'
      } finally {
        submitting.delete(s)
        if (update) accept(update)
        else if (activeRoom === s) {
          show(s)
          message.textContent = error
        }
      }
    }
  }
  let activeRoom: Space | undefined
  return (s?: Space) => {
    activeRoom = s
    show(s)
  }
}
