/**
 * CPU preview for a single capture. Same NanoDet-Plus 416 model, class order, letterboxing
 * and decoding as Quest's vision/NanoDet.kt. Only the caller decides which frames to send here.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { NANODET_MIN_SCORE, NANODET_OBJECT_LABELS } from '../src/shared/quest-frame-tags.ts'
import type { RawDetection } from './prompt.ts'

const SIDE = 416
// NanoDet trains on OpenCV images, so the model's planes are blue, green, red, and so are these statistics.
const MEAN = [103.53, 116.28, 123.675]
const STD = [57.375, 57.12, 58.395]
const MAX_OBJECTS = 8
// The class indices and distance bins below apply only to this model. See NANODET-LICENSE.txt.
const MODEL_HASH = '4b82da9944b88577175ee23a459dce2e26e6e4be573def65b1055dc2d9720186'

async function openDetector() {
  const path = process.env.SCAN_NANODET_PATH?.trim() || new URL('../meta/app/src/main/assets/nanodet.onnx', import.meta.url)
  const model = await readFile(path)
  if (createHash('sha256').update(model).digest('hex') !== MODEL_HASH) {
    throw new Error('Expected the bundled NanoDet-Plus 416 model')
  }
  const [ort, { default: sharp }] = await Promise.all([import('onnxruntime-node'), import('sharp')])
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1, logSeverityLevel: 3,
  })
  return { session, Tensor: ort.Tensor, sharp }
}

let loading: ReturnType<typeof openDetector> | undefined

function detector() {
  // Share initialization across concurrent requests. A missing model can be restored and retried.
  return loading ??= openDetector().catch((err: unknown) => {
    loading = undefined
    throw err
  })
}

export async function loadPreviewDetector(): Promise<void> {
  await detector()
}

function grid(width: number, height: number) {
  // Integer division matches Quest, including the extra right/bottom pixel with odd padding.
  const longest = Math.max(width, height)
  const w = Math.max(1, Math.floor(width * SIDE / longest))
  const h = Math.max(1, Math.floor(height * SIDE / longest))
  return { w, h, x: Math.floor((SIDE - w) / 2), y: Math.floor((SIDE - h) / 2) }
}

export async function previewDetections(imageBytes: Uint8Array): Promise<RawDetection[]> {
  const { session, Tensor, sharp } = await detector()
  const image = sharp(imageBytes, { limitInputPixels: 32_000_000 })
  const { width, height } = await image.metadata()
  const { w, h, x, y } = grid(width, height)
  const rgb = await image.resize(w, h, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer()
  const input = new Float32Array(3 * SIDE * SIDE)
  for (let c = 0; c < 3; c++) {
    const start = c * SIDE * SIDE
    input.fill(-MEAN[c] / STD[c], start, start + SIDE * SIDE)
    for (let row = 0; row < h; row++) {
      let i = 3 * row * w + 2 - c // Sharp gives red first; plane c is blue first.
      const output = start + (row + y) * SIDE + x
      for (let col = 0; col < w; col++, i += 3) input[output + col] = (rgb[i] - MEAN[c]) / STD[c]
    }
  }
  const outputs = await session.run({ [session.inputNames[0]]: new Tensor('float32', input, [1, 3, SIDE, SIDE]) })
  const layers = new Map<number, Float32Array>()
  for (const tensor of Object.values(outputs)) {
    if (tensor.data instanceof Float32Array) layers.set(tensor.data.length, tensor.data)
  }
  return decodeNanoDet(width, height, layers)
}

// Each edge is a distribution over eight distances in stride units. Subtracting the
// maximum logit keeps exp finite even when the model strongly prefers a single bin.
function edge(values: Float32Array, offset: number, stride: number): number {
  let high = values[offset]
  for (let i = 1; i < 8; i++) high = Math.max(high, values[offset + i])
  let sum = 0
  let total = 0
  for (let i = 0; i < 8; i++) {
    const weight = Math.exp(values[offset + i] - high)
    sum += weight
    total += i * weight
  }
  return stride * total / sum
}

const clip = (x: number) => Math.max(0, Math.min(1, x))
const area = (box: RawDetection['bbox']) => (box[2] - box[0]) * (box[3] - box[1])

function overlaps(a: RawDetection['bbox'], b: RawDetection['bbox']): boolean {
  const width = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const height = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  const intersection = width * height
  return intersection > 0.5 * (area(a) + area(b) - intersection)
}

/** @internal Exported for the same deterministic decoder tests as the headset. */
export function decodeNanoDet(width: number, height: number, layers: ReadonlyMap<number, Float32Array>): RawDetection[] {
  const { w, h, x, y } = grid(width, height)
  const candidates: RawDetection[] = []
  for (const stride of [8, 16, 32]) {
    const side = SIDE / stride
    const count = side * side
    const scores = layers.get(count * 80)
    const distances = layers.get(count * 32)
    if (!scores || !distances) throw new Error('Unexpected NanoDet output layout')
    for (let i = 0; i < count; i++) {
      let confidence = NANODET_MIN_SCORE
      let best = -1
      for (let k = 0; k < 80; k++) {
        const score = scores[i * 80 + k]
        if (score > confidence && score <= 1) {
          confidence = score
          best = k
        }
      }
      // A bystander must not acquire the runner-up label.
      if (best <= 0) continue
      const cx = (i % side) * stride + (stride - 1) / 2 - x
      const cy = Math.floor(i / side) * stride + (stride - 1) / 2 - y
      const left = clip((cx - edge(distances, 32 * i, stride)) / w)
      const top = clip((cy - edge(distances, 32 * i + 8, stride)) / h)
      const right = clip((cx + edge(distances, 32 * i + 16, stride)) / w)
      const bottom = clip((cy + edge(distances, 32 * i + 24, stride)) / h)
      if (left < right && top < bottom) {
        const label = NANODET_OBJECT_LABELS[best - 1]
        candidates.push({ label, confidence, bbox: [left, top, right, bottom], description: `A ${label}` })
      }
    }
  }
  const kept: RawDetection[] = []
  for (const candidate of candidates.sort((a, b) => b.confidence - a.confidence)) {
    if (kept.some(other => candidate.label === other.label && overlaps(candidate.bbox, other.bbox))) continue
    kept.push(candidate)
    if (kept.length === MAX_OBJECTS) break
  }
  return kept
}
