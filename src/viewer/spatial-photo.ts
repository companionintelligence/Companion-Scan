import { saveFile } from '../shared/save-file.ts'

/** Only the displayed pixels, never a signed URL, other frames, tags, pose, GPS or scan metadata. */
export function framePixels(image: HTMLImageElement): Promise<Blob> {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) throw new Error('Photo not ready')
  const canvas = image.ownerDocument.createElement('canvas')
  // Bound the temporary RGBA buffer on a phone or a headset.
  const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight))
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not export photo')), 'image/png')
  })
}

export function frameHandoff(image: HTMLImageElement, note: HTMLElement): HTMLButtonElement {
  const doc = image.ownerDocument
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'ed-btn is-small'
  const canCopy = typeof navigator.clipboard?.write === 'function' && typeof ClipboardItem !== 'undefined'
  let copy = canCopy
  const label = () => { button.textContent = copy ? 'Copy for Photo Time Machine' : 'Save for Photo Time Machine' }
  label()
  button.addEventListener('click', async () => {
    if (button.disabled) return
    button.disabled = true
    try {
      const pixels = framePixels(image)
      if (copy) {
        // Supplying a promise preserves the initial user gesture on WebKit.
        await Promise.all([pixels, navigator.clipboard.write([new ClipboardItem({ 'image/png': pixels })])])
        note.textContent = 'Photo copied. In Photo Time Machine, choose Create, then Paste photo.'
      } else {
        const result = await saveFile(doc, 'scan-frame.png', await pixels)
        note.textContent = result === 'left' ? 'Save cancelled.' : 'In Photo Time Machine, choose Create and select the saved photo.'
      }
    } catch {
      note.textContent = copy ? 'Could not copy. Try saving this photo instead.' : 'Could not save this photo. Check that it has loaded.'
      copy = false
      label()
    } finally {
      button.disabled = false
    }
  })
  return button
}
