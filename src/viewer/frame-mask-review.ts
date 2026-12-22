import { offerLocalMask } from './local-mask.ts'
import { apiUrl } from '../shared/api-base.ts'
import { maskEngineName, type MaskEngineId } from '../shared/mask-engines.ts'
import { isServerSessionId } from '../shared/session-id.ts'
import { maskPngBytes, maskResource, tintMask } from './scene-mask-review.ts'

type Instance = {
  centroidPx?: number[]; label: string; detectorScore: number; review: string[]; maskPng: string
  biology?: { status?: unknown; candidates?: unknown }
  biologySkipped?: unknown
  focusLabel?: unknown
  recoveredAtScale?: unknown
  species?: { status?: unknown; catalog?: unknown; group?: unknown; compared?: unknown; candidates?: unknown }
  speciesSkipped?: unknown
}
type Frame = { file: string; sha256: string; width: number; height: number; instances: Instance[] }
type Scope = { sessionId: string; scanId: string; engine: MaskEngineId }

const reviewReasons = [
  ['conflicting-label', 'Labels disagree'],
  ['spans-multiple-instances', 'One mask may cover several objects'],
  ['overlapping-same-frame', 'Possible duplicate in this photo'],
  ['near-full-frame', 'Mask covers almost the whole photo'],
  ['needs-another-view', 'Move at least 5 cm and capture the same object again'],
  ['weak-evidence', 'Low confidence across views'],
  ['overlapping-object', 'Overlaps a stronger 3D tag'],
  ['sparse-depth', 'Too few depth samples. Try a closer view'],
  ['discontinuous-depth', 'Depth jumps across the mask. Try a side view'],
] as const

function reviewReason(item: Instance) {
  return reviewReasons.find(([key]) => item.review.includes(key))?.[1]
}

function maskName(item: Instance) {
  // COCO panoptic labels include training-category suffixes such as
  // "wall-other-merged". Keep the exact model vocabulary in the artifact.
  const label = item.review.includes('surface')
    ? item.label.replace(/-merged$/, '').replace(/-(other|stuff)$/, '').replace(/^floor-wood$/, 'wood floor').replaceAll('-', ' ')
    : item.label
  return label + ' · ' + Math.round(100 * item.detectorScore) + '% score'
}

// Keep candidate rankings separate from the detector label and its score.
// BioCLIP cosine similarity is uncalibrated. Never render it as a probability.
function biologyNote(item: Instance): string {
  if (item.biologySkipped === 'small-crop') return 'BioCLIP needs a closer photo of this object.'
  if (item.biologySkipped === 'ambiguous') return 'BioCLIP found no clear match. Try another angle.'
  const candidates = item.biology?.candidates
  if (item.biology?.status !== 'unconfirmed' || !Array.isArray(candidates) ||
      !candidates.length || candidates.length > 3) return ''
  const names: string[] = []
  for (const candidate of candidates) {
    const label = candidate?.label
    if (typeof label !== 'string' || label.length > 80 || !label.trim() ||
        /[<>\u202a-\u202e\u2066-\u2069]/.test(label)) return ''
    names.push(label.trim())
  }
  return 'Unconfirmed BioCLIP suggestions · ' + names.join(', ') + '.'
}

function speciesNote(item: Instance): string {
  switch (item.speciesSkipped) {
    case 'small-crop': return 'Move closer for a species suggestion.'
    case 'ambiguous': return 'No clear species match. Try another angle.'
    case 'unsupported': return 'The local species list does not cover this label.'
    case 'review': return 'Check this mask before comparing species.'
  }
  const data = item.species
  if (data?.status !== 'unconfirmed' || data.catalog !== 'inat-field-v1' ||
      typeof data.group !== 'string' || !data.group.trim() ||
      !Array.isArray(data.candidates) || !data.candidates.length || data.candidates.length > 3 ||
      typeof data.compared !== 'number' || !Number.isSafeInteger(data.compared) ||
      data.compared < data.candidates.length) return ''
  const names: string[] = []
  for (const candidate of data.candidates) {
    if (!Number.isSafeInteger(candidate?.taxonId) || candidate.taxonId <= 0 ||
        !Number.isFinite(candidate.cosine) || Math.abs(candidate.cosine) > 1 ||
        typeof candidate.name !== 'string' || candidate.name.length > 80 ||
        !/^[A-Z][a-z]+ [a-z-]+$/.test(candidate.name)) return ''
    names.push(candidate.name)
  }
  return 'Unconfirmed species · ' + names.join(', ') + '. Compared ' + data.compared + ' names from a limited local iNaturalist list.'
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
      <nav class="mask-checks" aria-label="Flagged masks" hidden>
        <button class="ed-btn is-line" type="button" aria-label="Previous flagged mask">Previous</button>
        <span aria-live="polite"></span>
        <button class="ed-btn is-line" type="button" aria-label="Next flagged mask">Next</button>
      </nav>
      <canvas role="img" hidden></canvas>
      <div class="mask-compare" hidden>
        <label>Original<input type="range" min="0" max="100" aria-label="Mask reveal">Mask</label>
        <button class="ed-btn is-line" type="button"></button>
      </div>
      <small role="status">Checking the latest masks…</small>
      <small class="mask-biology" aria-live="polite" hidden></small>
    </section>`
  dialog.querySelector('h2')!.textContent = maskEngineName(scope.engine) + ' · Photo masks'
  const status = dialog.querySelector('small')!
  const biology = dialog.querySelector<HTMLElement>('.mask-biology')!
  const controls = dialog.querySelector<HTMLElement>('.ed-join')!
  const photos = controls.querySelector('select')!
  const select = controls.querySelector('select:last-child') as HTMLSelectElement
  const canvas = dialog.querySelector('canvas')!
  const checks = dialog.querySelector('nav')!
  const compare = dialog.querySelector<HTMLElement>('.mask-compare')!
  const toggle = compare.querySelector('button')!
  const reveal = compare.querySelector('input')!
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
    // Preserve photo order. A surface or absent depth alone is normal 2D evidence.
    const flags = frames.flatMap(({ frame }, p) => frame.instances.flatMap((item, m) =>
      reviewReason(item)
        ? [{ p, m }] : []))
    checks.hidden = !flags.length
    function jump(direction: number) {
      const ordered = direction > 0 ? flags : flags.slice().reverse()
      const target = ordered.find(({ p, m }) =>
        (p - photos.selectedIndex || m - select.selectedIndex) * direction > 0) ?? ordered[0]!
      photos.selectedIndex = target.p
      void selectPhoto(target.m)
    }
    checks.querySelector('button')!.onclick = () => jump(-1)
    checks.querySelector<HTMLButtonElement>('button:last-child')!.onclick = () => jump(1)
    function selectPhoto(index = 0) {
      const { frame } = frames[photos.selectedIndex]!
      select.replaceChildren(...frame.instances.map((item, i) => new Option(`${i + 1}. ${maskName(item)}`)))
      select.selectedIndex = index
      return choose()
    }
    async function choose() {
      request.abort()
      request = new AbortController()
      const { signal } = request
      const { frame, name } = frames[photos.selectedIndex]!
      const item = frame.instances[select.selectedIndex]!
      const text = name + ' · ' + maskName(item)
      const position = flags.findIndex(({ p, m }) => p === photos.selectedIndex && m === select.selectedIndex)
      checks.querySelector('span')!.textContent = position < 0 ? flags.length + ' flagged'
        : 'Flag ' + (position + 1) + ' of ' + flags.length
      checks.querySelectorAll('button').forEach(b => { b.disabled = flags.length === 1 && position === 0 })
      canvas.hidden = compare.hidden = true
      reveal.oninput = null
      biology.hidden = true
      biology.textContent = ''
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
          // Reuse both decoded buffers. Sliding never fetches or changes the artifact.
          const show = (amount: number) => {
            reveal.valueAsNumber = amount
            const split = Math.round(canvas.width * amount / 100)
            ctx.putImageData(amount === 100 ? tinted : original, 0, 0)
            if (amount > 0 && amount < 100) {
              ctx.putImageData(tinted, 0, 0, 0, 0, split, canvas.height)
              ctx.fillStyle = '#ffffff'
              ctx.fillRect(split, 0, 1, canvas.height)
            }
            const state = amount === 100 ? 'highlighted' : amount === 0 ? 'original' : 'mask revealed on left ' + amount + '%'
            canvas.setAttribute('aria-label', text + ' ' + state)
            toggle.textContent = amount ? 'Hide mask' : 'Show mask'
          }
          toggle.onclick = () => show(reveal.valueAsNumber ? 0 : 100)
          reveal.oninput = () => show(reveal.valueAsNumber)
          show(100)
        } finally {
          mask.close()
        }
        canvas.hidden = compare.hidden = false
        const note = [biologyNote(item), speciesNote(item)].filter(Boolean).join(' ')
        biology.hidden = !note
        biology.textContent = note && (item.biology || item.species) ? note + ' Never use these suggestions to decide what to eat.' : note
        const point = item.centroidPx
        if (Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) &&
          point[0] >= 0 && point[0] < frame.width && point[1] >= 0 && point[1] < frame.height) {
          void offerLocalMask(local, original, { x: point[0] / frame.width, y: point[1] / frame.height }, signal)
        }
        const reason = reviewReason(item)
        status.textContent = reason ? 'Photo only · ' + reason
          : item.review.includes('surface') ? 'Surface mask · Photo only'
          : item.review.includes('no-depth') ? 'Photo only · No depth data for this view'
          : item.review.length ? 'Photo only · Excluded from 3D placement'
          : 'Photo detection · Check 3D tags for placement'
        if (scope.engine === 'grounded-sam2' && item.focusLabel === item.label) {
          status.textContent += ' · Focused pass for ' + item.focusLabel
        } else if (scope.engine === 'grounded-sam2' && item.recoveredAtScale === 448) {
          status.textContent += ' · Detected on a second pass of the same photo'
        }
      } catch {
        if (!signal.aborted) status.textContent = 'This photo or mask changed or could not be verified.'
      }
    }
    photos.onchange = () => selectPhoto()
    select.onchange = choose
    await selectPhoto()
  } catch {
    if (!request.signal.aborted) status.textContent = 'No matching masks available. Check access or open the latest model run.'
  }
}
