// Xenova/slimsam-77-uniform, Apache-2.0. Same revision for both halves of the graph.
export const SLIM_REV = '5850ab45f587c112167512ffef949107115e26a0'
export const SLIM_FILES = {
  vision_encoder: { bytes: 23276014, sha256: '9f8433273a6750b587779baa0cf5508111001bf7e7acfcf585d370139fd366d0' },
  prompt_encoder_mask_decoder: { bytes: 16557892, sha256: 'f4514391764fbd56e08e119060d874ecd7d52994bfb1968af159e12d4943b5bb' },
}
export const SLIM_ROOT = '/models/slimsam/'

export async function validGraph(name: keyof typeof SLIM_FILES, bytes: ArrayBuffer): Promise<boolean> {
  const expected = SLIM_FILES[name]
  if (bytes.byteLength !== expected.bytes) return false
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') === expected.sha256
}

/** SAM resize-longest-side, without stretching the photo. Padding is bottom/right. */
export function samShape(width: number, height: number) {
  const ratio = 1024 / Math.max(width, height)
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) }
}

export function samPixels(rgba: Uint8ClampedArray, width: number, height: number) {
  const tensor = new Float32Array(3 * 1024 * 1024)
  const mean = [0.485, 0.456, 0.406]
  const std = [0.229, 0.224, 0.225]
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < height; y++) {
      const row = (c * 1024 + y) * 1024
      for (let x = 0; x < width; x++) {
        tensor[row + x] = (rgba[(y * width + x) * 4 + c] / 255 - mean[c]) / std[c]
      }
    }
  }
  return tensor
}

/** Undo padding and bilinearly sample the best candidate's logits before applying the zero threshold. */
export function samMask(logits: Float32Array, scores: Float32Array, w: number, h: number) {
  if (scores.length !== 3 || logits.length !== 3 * 256 ** 2 || !scores.every(Number.isFinite)) {
    throw new Error('Invalid SlimSAM prediction')
  }
  const offset = scores.indexOf(Math.max(...scores)) * 256 ** 2
  const shape = samShape(w, h)
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const v = Math.max(0, (y + 0.5) * shape.height / (h * 4) - 0.5)
    const y0 = Math.floor(v), fy = v - y0
    const row0 = offset + 256 * y0, row1 = offset + 256 * Math.min(255, y0 + 1)
    for (let x = 0; x < w; x++) {
      const u = Math.max(0, (x + 0.5) * shape.width / (w * 4) - 0.5)
      const x0 = Math.floor(u), x1 = Math.min(255, x0 + 1), fx = u - x0
      const top = logits[row0 + x0] * (1 - fx) + logits[row0 + x1] * fx
      const bottom = logits[row1 + x0] * (1 - fx) + logits[row1 + x1] * fx
      mask[y * w + x] = Number(top * (1 - fy) + bottom * fy > 0)
    }
  }
  return mask
}
