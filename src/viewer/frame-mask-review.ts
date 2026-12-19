import { offerLocalMask } from './local-mask.ts'
import { apiUrl } from '../shared/api-base.ts'
import { maskEngineName, type MaskEngineId } from '../shared/mask-engines.ts'
import { isServerSessionId } from '../shared/session-id.ts'
import { maskPngBytes, maskResource, tintMask } from './scene-mask-review.ts'

type Instance = { centroidPx?: number[]; label: string; detectorScore: number; review: string[]; maskPng: string }
type Frame = { file: string; sha256: string; width: number; height: number; instances: Instance[] }
type Scope = { sessionId: string; scanId: string; engine: MaskEngineId }

function maskName(item: Instance) {
  // COCO panoptic labels include training-category suffixes such as
  // "wall-other-merged". Keep the exact model vocabulary in the artifact.
  const label = item.review.includes('surface')
    ? item.label.replace(/-merged$/, '').replace(/-(other|stuff)$/, '').replace(/^floor-wood$/, 'wood floor').replaceAll('-', ' ')
    : item.label
  return label + ' · ' + Math.round(100 * item.detectorScore) + '% score'
}

/** This is the latest artifact for the scan, not a versioned copy owned by a
 * job. Never follow a URL from a job, artifact or photo name. */
function entries(data: unknown, scope: Scope) {
  const result = data as Scope & { schemaVersion: number; frames: Frame[] }
  if (result?.schemaVersion !== 1 || result.engine !== scope.engine || result.scanId !== scope.scanId ||
      result.sessionId !== scope.sessionId || !Array.isArray(result.frames) || result.frames.length > 16) throw new Error()
  const photos = new Set<string>()
  return result.frames.map((frame, photo) => {
    if (typeof frame?.file !== 'string' || !/^kf-\d{5}\.jpg$/.test(frame.file) || photos.has(frame.file) ||
        typeof frame.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(frame.sha256) ||
        ![frame.width, frame.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 8192) ||
        frame.width * frame.height > 24_000_000 || !Array.isArray(frame.instances) || frame.instances.length > 12) throw new Error()
    photos.add(frame.file)
    for (const item of frame.instances) {
      if (typeof item?.label !== 'string' || !item.label || item.label.length > 200 ||
          !Array.isArray(item.review) || !Number.isFinite(item.detectorScore) ||
          item.detectorScore < 0 || item.detectorScore > 1) throw new Error()
    }
    return { frame, name: `Photo ${photo + 1}` }
  }).filter(({ frame }) => frame.instances.length)
}

async function photoPixels(base: string, frame: Frame, ctx: CanvasRenderingContext2D, signal: AbortSignal) {
  const blob = await maskResource(apiUrl(base + 'keyframes/' + frame.file), signal)
  const bytes = await blob.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') !== frame.sha256) throw new Error()
  signal.throwIfAborted()
  const image = await createImageBitmap(blob)
  try {
    signal.throwIfAborted()
    if (image.width !== frame.width || image.height !== frame.height) throw new Error()
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height))
    ctx.canvas.width = Math.max(1, Math.round(image.width * scale))
    ctx.canvas.height = Math.max(1, Math.round(image.height * scale))
    ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height)
    return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height)
  } finally {
    image.close()
  }
}

/** Display 2D evidence, including surfaces and detections that were never
 * eligible for 3D placement. No sidecar or pixels are read before this click. */
export async function reviewFrameMasks(scope: Scope) {
  if (!isServerSessionId(scope.sessionId)) return
  const dialog = document.createElement('dialog')
  dialog.className = 'scan-results mask-review'
  dialog.setAttribute('aria-labelledby', 'mask-review-title')
  dialog.innerHTML = `
    <header><h2 id="mask-review-title"></h2><button class="ed-btn is-line" type="button" autofocus>Close</button></header>
    <section class="ed-stack">
      <div class="ed-join" hidden>
        <select class="ci-select" aria-label="Source photo"></select>
        <select class="ci-select" aria-label="Mask in this photo"></select>
      </div>
      <canvas role="img" hidden></canvas>
      <button class="ed-btn is-line" type="button" hidden></button>
      <small role="status">Checking the latest masks…</small>
    </section>`
  dialog.querySelector('h2')!.textContent = maskEngineName(scope.engine) + ' · Photo masks'
  const status = dialog.querySelector('small')!
  const controls = dialog.querySelector<HTMLElement>('.ed-join')!
  const photos = controls.querySelector('select')!
  const select = controls.querySelector('select:last-child') as HTMLSelectElement
  const canvas = dialog.querySelector('canvas')!
  const toggle = dialog.querySelector<HTMLButtonElement>('section button')!
  const local = document.createElement('div')
  dialog.querySelector('section')!.append(local)
  const ctx = canvas.getContext('2d')!
  let request = new AbortController()
  let photo: { frame: Frame; pixels: ImageData } | undefined
  dialog.querySelector('header button')!.addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => {
    request.abort()
    canvas.width = 0
    dialog.remove()
  })
  document.body.append(dialog)
  dialog.showModal()
  const base = '/sessions/' + encodeURIComponent(scope.sessionId) + '/'
  const filename = scope.engine === 'megadetector-sam2' ? 'megadetector-sam2.json' : 'grounded-sam2.json'
  try {
    const artifact = await maskResource(apiUrl(base + filename), request.signal)
    const frames = entries(JSON.parse(await artifact.text()), scope)
    if (request.signal.aborted) return
    if (!frames.length) {
      status.textContent = 'No masks found in these photos.'
      return
    }
    for (const { name } of frames) photos.add(new Option(name))
    controls.hidden = false
    function selectPhoto() {
      const { frame } = frames[photos.selectedIndex]!
      select.replaceChildren(...frame.instances.map((item, i) => new Option(`${i + 1}. ${maskName(item)}`)))
      return choose()
    }
    async function choose() {
      request.abort()
      request = new AbortController()
      const { signal } = request
      const { frame, name } = frames[photos.selectedIndex]!
      const item = frame.instances[select.selectedIndex]!
      const text = name + ' · ' + maskName(item)
      canvas.hidden = toggle.hidden = true
      toggle.onclick = null
      local.replaceChildren()
      status.textContent = 'Verifying photo…'
      try {
        const png = maskPngBytes(item.maskPng, frame.width, frame.height)
        if (!png) throw new Error()
        if (photo?.frame !== frame) photo = { frame, pixels: await photoPixels(base, frame, ctx, signal) }
        const original = photo.pixels
        const mask = await createImageBitmap(new Blob([png], { type: 'image/png' }))
        try {
          signal.throwIfAborted()
          if (mask.width !== frame.width || mask.height !== frame.height) throw new Error()
          const tinted = tintMask(ctx, original, mask)
          const show = (visible: boolean) => {
            ctx.putImageData(visible ? tinted : original, 0, 0)
            canvas.setAttribute('aria-label', text + (visible ? ' highlighted' : ' original'))
            toggle.textContent = visible ? 'Hide mask' : 'Show mask'
            toggle.onclick = () => show(!visible)
          }
          show(true)
        } finally {
          mask.close()
        }
        canvas.hidden = toggle.hidden = false
        const point = item.centroidPx
        if (Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) &&
          point[0] >= 0 && point[0] < frame.width && point[1] >= 0 && point[1] < frame.height) {
          void offerLocalMask(local, original, { x: point[0] / frame.width, y: point[1] / frame.height }, signal)
        }
        status.textContent = item.review.includes('surface') ? 'Surface mask · Photo only'
          : item.review.includes('no-depth') ? 'Photo only · No depth data for this view'
          : item.review.includes('needs-another-view') ? 'Photo only · Move at least 5 cm and capture the same object again'
          : item.review.includes('conflicting-label') ? 'Photo only · Labels disagree'
          : item.review.includes('weak-evidence') ? 'Photo only · Low confidence across views'
          : item.review.includes('overlapping-object') ? 'Photo only · Overlaps a stronger 3D tag'
          : item.review.length ? 'Photo only · Excluded from 3D placement'
          : 'Photo detection · Check 3D tags for placement'
      } catch {
        if (!signal.aborted) status.textContent = 'This photo or mask changed or could not be verified.'
      }
    }
    photos.onchange = selectPhoto
    select.onchange = choose
    await selectPhoto()
  } catch {
    if (!request.signal.aborted) status.textContent = 'No matching masks available. Check access or open the latest model run.'
  }
}
