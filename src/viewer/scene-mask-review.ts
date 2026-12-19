import type { SceneObservation } from '../world/scene-graph.ts'

type Source = NonNullable<SceneObservation['sourceView']>

/** Match the worker's 32 MiB cap, including compressed or chunked responses. */
export async function maskResource(url: string, signal: AbortSignal) {
  const limit = 32 << 20
  const response = await fetch(url, { signal, referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('Mask evidence unavailable')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return new Blob(chunks)
    if ((size += value.byteLength) > limit) {
      await reader.cancel()
      throw new Error('Mask evidence too large')
    }
    chunks.push(value)
  }
}

export function maskPngBytes(png: unknown, width: number, height: number) {
  if (typeof png !== 'string' || png.length > 8 << 20 || !png.startsWith('iVBORw0KGgo')) return
  const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
  if (bytes.length < 24) return
  const header = new DataView(bytes.buffer)
  if (header.getUint32(16) === width && header.getUint32(20) === height) return bytes
}

export function tintMask(ctx: CanvasRenderingContext2D, original: ImageData, mask: ImageBitmap) {
  ctx.drawImage(mask, 0, 0, original.width, original.height)
  const tinted = ctx.getImageData(0, 0, original.width, original.height)
  const pixels = tinted.data
  const mint = [77, 244, 197]
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = 0.48 * pixels[i]! / 255
    for (let c = 0; c < 3; ++c) pixels[i + c] = original.data[i + c]! * (1 - alpha) + mint[c]! * alpha
  }
  return tinted
}

/** Match all provenance fields before using a mask. A later job can reuse the
 * same frame and object label, but place a different mask at this index. */
export async function selectedMask(data: unknown, session: string, scanId: string, view: Source) {
  if (!view.support || !data || typeof data !== 'object') return
  const { maskSha256, index } = view.support
  const artifact = data as Record<string, unknown>
  if (artifact.sessionId !== session || artifact.scanId !== scanId ||
    !Number.isSafeInteger(index) || index < 0 || index >= 12 ||
    !Array.isArray(artifact.frames) || artifact.frames.length > 16) return
  const matches = artifact.frames.filter(f => f?.file === view.file && f.sha256 === view.imageSha256)
  if (matches.length !== 1) return
  const frame = matches[0]
  const { width, height } = frame
  if (![width, height].every(size => Number.isSafeInteger(size) && size > 0 && size <= 8192) ||
      !Array.isArray(frame.instances)) return
  const item = frame.instances[index]
  if (item?.review?.length !== 0 || JSON.stringify(item.bboxPx) !== JSON.stringify(view.bboxPx)) return
  const bytes = maskPngBytes(item.maskPng, width, height)
  if (!bytes) return
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== maskSha256) return
  return new Blob([bytes], { type: 'image/png' })
}

/** The rejected mask must point to this exact group in a supporting frame, not just share the label. */
export function joinedMask(data: unknown, view: Source) {
  if (!view.support || !data || typeof data !== 'object') return
  const { objects, frames } = data as Record<string, unknown>
  if (!Array.isArray(objects) || objects.length > 192 || !Array.isArray(frames) || frames.length > 16) return
  const owners = objects.filter(o => o?.views?.[view.file] === view.support!.index)
  if (owners.length !== 1) return
  const owner = owners[0]
  for (const frame of frames) {
    if (!Array.isArray(frame?.instances) || frame.instances.length > 12 ||
        !/^kf-\d{5}\.jpg$/.test(frame.file) || !/^[0-9a-f]{64}$/.test(frame.sha256)) continue
    for (const item of frame.instances) {
      const split = item?.splitEvidence
      if (item?.label !== owner.label || !Array.isArray(item?.review) || !item.review.includes('spans-multiple-instances') ||
          !split || !Array.isArray(split.indices) || split.indices.length !== 2 ||
          !split.indices.includes(owner.views[split.file]) || !Array.isArray(item.bboxPx) ||
          !Number.isSafeInteger(item.depthSamples) || item.depthSamples < 24) continue
      return { file: String(frame.file), imageSha256: String(frame.sha256),
        bboxPx: item.bboxPx as number[], samples: Number(item.depthSamples) }
    }
  }
}

/** An explicit, on-demand overlay. Keep the verified photo visible when mask access is denied. */
export function offerMask(container: HTMLElement, canvas: HTMLCanvasElement, url: string, session: string,
  scanId: string, view: Source, signal: AbortSignal, compare: (view: Source) => Promise<HTMLCanvasElement | null>) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Show mask'
  const ctx = canvas.getContext('2d')!
  let original: ImageData | undefined
  let tinted: ImageData | undefined
  const show = (visible: boolean) => {
    ctx.putImageData(visible ? tinted! : original!, 0, 0)
    button.textContent = visible ? 'Hide mask' : 'Show mask'
    button.setAttribute('aria-pressed', String(visible))
  }
  button.onclick = async () => {
    if (tinted) return show(button.getAttribute('aria-pressed') !== 'true')
    button.disabled = true
    button.textContent = 'Checking mask…'
    try {
      const response = await maskResource(url, signal)
      const data: unknown = JSON.parse(await response.text())
      const blob = await selectedMask(data, session, scanId, view)
      if (!blob || signal.aborted) throw new Error()
      const mask = await createImageBitmap(blob)
      try {
        if (signal.aborted) return
        original = ctx.getImageData(0, 0, canvas.width, canvas.height)
        tinted = tintMask(ctx, original, mask)
        show(true)
        button.disabled = false
        const joined = joinedMask(data, view)
        if (joined) {
          const note = document.createElement('p')
          note.textContent = 'Another photo joined two objects. Its ' + joined.samples.toLocaleString() +
            ' depth samples were excluded from the 3D tag.'
          const check = document.createElement('button')
          check.type = 'button'
          check.textContent = 'Review joined box'
          check.onclick = async () => {
            check.disabled = true
            const rejected = await compare(joined).catch(() => null)
            if (signal.aborted) return
            if (rejected) {
              rejected.setAttribute('aria-label', 'Excluded photo with a box spanning two objects')
              check.replaceWith(rejected)
              rejected.scrollIntoView({ block: 'nearest' })
            } else check.textContent = 'Joined photo unavailable or changed'
          }
          container.append(note, check)
        }
      } finally {
        mask.close()
      }
    } catch {
      if (original && !signal.aborted) ctx.putImageData(original, 0, 0)
      button.textContent = 'Mask unavailable or changed'
    }
  }
  container.append(button)
}
