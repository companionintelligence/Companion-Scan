import type { Space } from './model.ts'
import type { Scene } from './scene.ts'
import { inspectRoom, readRoomResponse } from './room-model.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'

/** Isolate the inferred cloud from floor plans, anchors, measurements and room exports. */
export function estimatePreview() {
  const open = document.querySelector<HTMLButtonElement>('#estimate-open')!
  const dialog = document.querySelector<HTMLDialogElement>('#estimate-dialog')!
  const stage = document.getElementById('estimate-stage')!
  const status = document.getElementById('estimate-status')!
  let scene: Scene | undefined
  let request: AbortController | undefined
  let current: Space | undefined
  let revision: import('./room-job.ts').RoomDownload | undefined
  function clear() {
    request?.abort()
    scene?.dispose()
    scene = undefined
    stage.replaceChildren()
    status.textContent = ''
  }
  dialog.addEventListener('close', () => {
    if (!dialog.open) clear()
  })
  return (space?: Space) => {
    const source = space?.source
    const estimate = source?.downloads.find(
      (a) => a.type === 'room-estimate' && a.url === source.primary + '/estimate.glb',
    )
    // The original room may finish loading while the estimate is opening.
    if (space === current && revision === estimate && dialog.open && estimate) return
    revision = estimate
    current = space
    if (dialog.open) dialog.close()
    clear()
    open.hidden = !estimate
    open.onclick = null
    if (!estimate || !space) return
    open.onclick = async () => {
      clear()
      dialog.showModal()
      status.textContent = 'Opening the estimate…'
      const { signal } = (request = new AbortController())
      try {
        const bytes = await readRoomResponse(
          await fetch(apiUrl(estimate.url), {
            redirect: 'error',
            cache: 'no-store',
            credentials: apiCredentials(),
            signal,
          }),
        )
        const bundle = inspectRoom(bytes)
        if (!bundle.pointCount) throw Error()
        const { Scene } = await import('./scene.ts')
        if (signal.aborted) return
        const isolated = {
          ...space,
          anchors: [],
          height: 0,
          bundle,
          plan: { floorZ: 0, rooms: [], walls: [] },
        }
        const renderer = (scene = new Scene(
          stage,
          isolated,
          () => {},
          () => {},
        ))
        await renderer.load('points', false, false, false, bytes)
        if (signal.aborted) return
        renderer.size(4)
        renderer.section('full')
        renderer.reset()
        stage
          .querySelector('canvas')
          ?.setAttribute('aria-label', 'Photo estimate. Drag to orbit or scroll to zoom.')
        status.textContent =
          bundle.pointCount.toLocaleString() + ' estimated points · Drag to orbit, pinch or scroll to zoom.'
      } catch {
        if (signal.aborted) return
        clear()
        status.textContent =
          'Estimate unavailable. Sign in with the recording account or rebuild with the original photos.'
      }
    }
  }
}
