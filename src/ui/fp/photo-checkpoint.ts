import type { DetectionStore } from '../../scene/store.ts'
import {
  appHasNoServer,
  capturePlaceRequest,
  staticScanSite,
  isCapacitorShell,
  SCAN_SERVER_CHANGE_EVENT,
} from '../../shared/api-base.ts'
import { MOST_SHARED_BYTES, saveFile } from '../../shared/save-file.ts'
import { roomArchive, roomBatches } from '../../capture/room-archive.ts'
import type { DetailMap } from '../../capture/photo-detail.ts'

const local = () => appHasNoServer() || staticScanSite()

/** One explicit escape from device-local storage. Recheck identity, deletion
 * and exact rows across all awaits. Never send photos to the server. */
export function photoDownload(doc: Document, store: DetectionStore, id: string) {
  if (!local() || !store.localRoomPhotos(id).length) return
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'ci-inline-btn history-action'
  button.textContent = 'Export private room photos'
  button.addEventListener('click', async (e) => {
    e.stopPropagation()
    const active = capturePlaceRequest()
    const rows = store.localRoomPhotos(id)
    const native = isCapacitorShell()
    if (
      !rows.length ||
      !local() ||
      !confirm(
        (native ? 'Open the share sheet with ' : 'Download ') +
          rows.length +
          ' private photos and camera positions from this walk? Keep the ZIP private.' +
          (native ? ' Long walks may need multiple files.' : ''),
      )
    )
      return
    const expected = rows.map((r) => r.blob)
    const valid = () =>
      active() &&
      local() &&
      button.isConnected &&
      rows.every(
        (r, i) => store.getCapture(r.captureId) === r && r.blob === expected[i] && r.sessionId === id,
      )
    const stop = new AbortController()
    const cancel = () => stop.abort()
    window.addEventListener(SCAN_SERVER_CHANGE_EVENT, cancel)
    window.addEventListener('pagehide', cancel)
    button.disabled = true
    try {
      if (!(await store.standaloneRoom(id)) || !valid()) throw Error()
      const batches = native ? roomBatches(rows, MOST_SHARED_BYTES - 1024 * 1024) : [rows]
      const runs = new Map<string, number>()
      for (const [i, batch] of batches.entries()) {
        const archive = await roomArchive(batch, valid, runs)
        if (!(await store.standaloneRoom(id)) || !valid() || stop.signal.aborted) throw Error()
        const suffix = batches.length > 1 ? '-' + (i + 1) + '-of-' + batches.length : ''
        const result = await saveFile(doc, 'private-room-photos' + suffix + '.zip', archive, stop.signal)
        if (result === 'left') break
      }
    } catch {
      button.textContent = 'Photos unavailable. Reopen to retry.'
    } finally {
      window.removeEventListener(SCAN_SERVER_CHANGE_EVENT, cancel)
      window.removeEventListener('pagehide', cancel)
      button.disabled = false
    }
  })
  return button
}

export function detailPanel(doc: Document) {
  const panel = doc.createElement('div')
  panel.className = 'fp-photo-detail'
  const grid = doc.createElement('div')
  grid.className = 'fp-photo-tiles'
  grid.setAttribute('role', 'img')
  const line = doc.createElement('span')
  panel.append(grid, line)
  panel.hidden = true
  function show(map?: DetailMap) {
    panel.hidden = !map
    if (!map) {
      grid.replaceChildren()
      line.textContent = ''
      grid.removeAttribute('aria-label')
      return
    }
    line.textContent = 'Last photo · ' + map.advice
    grid.setAttribute(
      'aria-label',
      map.pairs + ' patches with possible overlap. Rows from top left. ' + map.tiles.join(', '),
    )
    grid.replaceChildren(
      ...map.tiles.map((state) => {
        const tile = doc.createElement('i')
        tile.dataset.detail = state
        tile.textContent = state === 'overlap' ? '✓' : state === 'detail' ? '·' : '!'
        return tile
      }),
    )
  }
  return { panel, show }
}
