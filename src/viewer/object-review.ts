import { inspectRoom, readRoomResponse } from '../explore/room-model.ts'
import { Scene, type Shading } from '../explore/scene.ts'
import { OBJECT_MESH_ENGINES, placementText, type ObjectMeshEngine } from '../shared/object-mesh.ts'

/** Keep generated geometry outside the calibrated scene and its edit history. */
export async function reviewObject(
  read: (init: RequestInit) => Promise<Response>,
  scanId: string,
  objectId: string,
  engine: ObjectMeshEngine,
) {
  if (document.querySelector('.object-review')) return
  const dialog = document.createElement('dialog')
  dialog.className = 'scan-results object-review'
  dialog.setAttribute('aria-label', 'Review object')
  const header = document.createElement('header')
  const title = document.createElement('h2')
  title.textContent = OBJECT_MESH_ENGINES[engine]
  const close = document.createElement('button')
  close.className = 'ed-btn is-line is-small'
  close.textContent = 'Close'
  close.onclick = () => dialog.close()
  const viewport = document.createElement('div')
  viewport.className = 'object-review-viewport'
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  status.textContent = 'Opening object…'
  const abort = new AbortController()
  let scene: Scene | undefined
  const dismiss = () => dialog.close()
  window.addEventListener('pagehide', dismiss)
  dialog.addEventListener('close', () => {
    abort.abort()
    window.removeEventListener('pagehide', dismiss)
    scene?.dispose()
    dialog.remove()
  }, { once: true })
  header.append(title, close)
  dialog.append(header, viewport, status)
  document.body.append(dialog)
  dialog.showModal()
  try {
    const bytes = await readRoomResponse(await read({ signal: abort.signal, redirect: 'error', cache: 'no-store' }))
    if (!dialog.open) return
    const bundle = inspectRoom(bytes)
    const size = new DataView(bytes).getUint32(12, true)
    const asset = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, size)))
    const evidence = asset.scenes[asset.scene ?? 0]?.extras?.companionScan
    const observed = engine === 'observed'
    if (bundle.scenes.room !== (asset.scene ?? 0) || evidence?.schemaVersion !== 1 ||
      evidence.scanId !== scanId || evidence.objectId !== objectId || evidence.engine !== engine ||
      evidence.basis !== (observed ? 'visible-depth' : 'generated')) throw Error('Mismatched review asset')
    scene = new Scene(viewport, {
      name: 'Object', key: 'object', slug: '', scanId, bundle,
      height: 0, area: 0, anchors: [], objects: 0, surfaces: 0, plan: { floorZ: 0, walls: [], rooms: [] },
    }, () => {}, () => {})
    await scene.load('room', false, false, false, bytes)
    if (!dialog.open) return
    scene.reset()
    const select = document.createElement('select')
    select.setAttribute('aria-label', 'Object style')
    select.add(new Option('Original', 'original'))
    select.add(new Option('Clay', 'clay'))
    select.add(new Option('Wireframe', 'wire'))
    select.onchange = () => scene?.shade(select.value as Shading)
    header.insertBefore(select, close)
    const label = String(evidence.label).slice(0, 80)
    title.textContent = label + ' · ' + OBJECT_MESH_ENGINES[engine]
    const observation = evidence.observation
    if (observation && /^kf-\d{5}\.jpg$/.test(observation.keyframe) &&
        Number.isSafeInteger(evidence.supportingViews) && evidence.supportingViews > 0) {
      const source = document.createElement('p')
      source.className = 'object-review-source'
      const count = evidence.supportingViews
      const frame = Number(observation.keyframe.slice(3, 8))
      source.textContent = 'Source frame ' + frame + ' · ' + count + ' supporting ' + (count === 1 ? 'view' : 'views')
      if (Number.isFinite(evidence.depthCoverage) && evidence.depthCoverage >= 0 && evidence.depthCoverage <= 1)
        source.textContent += ' · ' + Math.round(100 * evidence.depthCoverage) + '% depth coverage'
      dialog.append(source)
    }
    status.textContent = (observed ? 'Visible surface from one depth view. Hidden sides may be missing.'
      : 'Generated from one masked photo. Hidden sides are estimates. ' + placementText(evidence.placement)) +
      ' Drag to rotate. Scroll to zoom. The saved room stays unchanged.'
  } catch {
    if (dialog.open) {
      scene?.dispose()
      scene = undefined
      viewport.hidden = true
      status.textContent = 'Could not verify this object. Refresh the scan and check its source before using the file.'
    }
  }
}
