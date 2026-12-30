/** Advisory only. A small or low-contrast image can still document the requested detail. */
export function detailHint(width: number, height: number, sample?: Uint8ClampedArray): string {
  if (width < 1 || height < 1) return ''
  if (Math.min(width, height) < 320) return 'Small photo. Check that the detail is visible, or move closer and retake it.'
  if (!sample?.length || sample.length % 4) return ''
  // Global luminance variation from a tiny thumbnail. Never infer readability,
  // diagnose blur, or approve an individual object from this statistic.
  let sum = 0, squares = 0
  for (let i = 0; i < sample.length; i += 4) {
    const level = (54 * sample[i] + 183 * sample[i + 1] + 19 * sample[i + 2]) / 256
    sum += level
    squares += level * level
  }
  const count = sample.length / 4
  return squares / count - (sum / count) ** 2 < 10 ** 2
    ? 'Low contrast. Check focus and lighting before verifying this photo.' : ''
}

/** Read only our local JPEG. A failed decode or unavailable canvas never blocks review. */
export async function photoHint(doc: Document, media: string): Promise<string> {
  if (!media.startsWith('data:image/jpeg;base64,')) return ''
  try {
    const image = doc.createElement('img')
    image.src = media
    await image.decode()
    const { naturalWidth: w, naturalHeight: h } = image
    const sizeHint = detailHint(w, h)
    if (sizeHint || !w || !h) return sizeHint
    const canvas = doc.createElement('canvas')
    canvas.width = canvas.height = 80
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    ctx.drawImage(image, 0, 0, 80, 80)
    return detailHint(w, h, ctx.getImageData(0, 0, 80, 80).data)
  } catch { return '' }
}
