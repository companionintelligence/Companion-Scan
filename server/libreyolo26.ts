/**
 * The `libreyolo26` inference engine: LibreYOLO26 object detection on this server's CPU, with no model server and no GPU.
 *
 * LibreYOLO26 (https://github.com/LibreYOLO/libreyolo26, Apache-2.0) finds the 80 COCO classes. It is a different model
 * from Ultralytics' YOLO26. Scan ships no weights: `npm run setup:libreyolo26` downloads a pinned checkpoint, exports it
 * to ONNX and writes the graph and its manifest to the folder read here (scripts/libreyolo26_export.py).
 *
 * MODEL_DIR names another folder, the variable INFERENCE_MODE=onnx reads for its own model (ADR 0001).
 *
 * It gives boxes and no attributes, and never a person. It logs nothing of what it found.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeDetections } from './prompt.ts'
import type { RawDetection } from './prompt.ts'
import { REPO_ROOT } from './repo-root.ts'

/** The candidate floor and overlap LibreYOLO's own predict() uses. normalizeDetections applies Scan's higher floor. */
const MIN_SCORE = 0.25
const MAX_OVERLAP = 0.45
/** The grey LibreYOLO26 is trained with around a photo that is not square. */
const FILL = 114 / 255
const MAX_MANIFEST_BYTES = 131_072

export const LIBREYOLO26_SETUP = 'Run `npm run setup:libreyolo26`, or set MODEL_DIR to a folder it wrote.'

export interface LibreYolo26Manifest {
  engine: 'libreyolo26'
  size: string
  side: number
  labels: string[]
  sha256: string
}

/** The folder with `model.onnx` and `manifest.json`. */
export function libreYolo26Dir(env: (name: string) => string | undefined = (name) => process.env[name]): string {
  return fileURLToPath(new URL(env('MODEL_DIR')?.trim() || './.runtime/libreyolo26/', REPO_ROOT))
}

/** The manifest, or an error saying what is wrong with it. */
export function parseManifest(text: string): LibreYolo26Manifest {
  if (text.length > MAX_MANIFEST_BYTES) throw new Error('The LibreYOLO26 manifest is too large')
  const m = JSON.parse(text) as Partial<Record<keyof LibreYolo26Manifest, unknown>> | null
  const labels = m?.labels
  if (
    m?.engine !== 'libreyolo26' || typeof m.size !== 'string' || !/^(n|s|m|l|xl)$/.test(m.size) ||
    typeof m.side !== 'number' || !Number.isInteger(m.side) || m.side < 32 || m.side > 1536 ||
    typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256) ||
    !Array.isArray(labels) || labels.length < 1 || labels.length > 1024 ||
    !labels.every((l): l is string => typeof l === 'string' && l.trim() !== '' && l.length <= 100)
  ) {
    throw new Error('Not a LibreYOLO26 detection manifest')
  }
  return { engine: 'libreyolo26', size: m.size, side: m.side, labels, sha256: m.sha256 }
}

/** Where a photo sits in the square input: its scaled size, and the grey on its left and top. */
export function letterbox(width: number, height: number, side: number) {
  const scale = Math.min(side / width, side / height)
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  return { w, h, x: Math.floor((side - w) / 2), y: Math.floor((side - h) / 2) }
}

const clip = (v: number) => Math.max(0, Math.min(1, v))

function overlap(a: RawDetection['bbox'], b: RawDetection['bbox']): number {
  const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  const area = (r: RawDetection['bbox']) => (r[2] - r[0]) * (r[3] - r[1])
  return w * h / (area(a) + area(b) - w * h)
}

/**
 * The graph's outputs as detections, strongest first. `boxes` holds [x1, y1, x2, y2] in input pixels for each of N
 * candidates, `scores` their probability for each label. The graph does not suppress repeats, so that is done here.
 */
export function decodeLibreYolo26(
  boxes: Float32Array,
  scores: Float32Array,
  photo: { width: number; height: number },
  { side, labels }: Pick<LibreYolo26Manifest, 'side' | 'labels'>,
): RawDetection[] {
  const count = boxes.length / 4
  if (!Number.isInteger(count) || count === 0 || scores.length !== count * labels.length) {
    throw new Error('Unexpected LibreYOLO26 output layout')
  }
  const { w, h, x, y } = letterbox(photo.width, photo.height, side)
  const found: Array<{ label: string; confidence: number; bbox: RawDetection['bbox'] }> = []
  for (let i = 0; i < count; i++) {
    let best = -1
    let confidence = MIN_SCORE
    for (let k = 0; k < labels.length; k++) {
      const score = scores[i * labels.length + k]!
      if (score > confidence && score <= 1) {
        confidence = score
        best = k
      }
    }
    // A bystander is left out, and must not take the runner-up label either.
    if (best < 0 || labels[best] === 'person') continue
    const [x1, y1, x2, y2] = boxes.subarray(4 * i, 4 * i + 4) as unknown as [number, number, number, number]
    // Clipped to the photo, so a box in the grey border has no area and goes. So does one that is not a number.
    const bbox: RawDetection['bbox'] = [clip((x1 - x) / w), clip((y1 - y) / h), clip((x2 - x) / w), clip((y2 - y) / h)]
    if (bbox[0] < bbox[2] && bbox[1] < bbox[3]) found.push({ label: labels[best]!, confidence, bbox })
  }
  found.sort((a, b) => b.confidence - a.confidence)
  const kept: typeof found = []
  for (const one of found) {
    if (!kept.some((other) => other.label === one.label && overlap(other.bbox, one.bbox) > MAX_OVERLAP)) kept.push(one)
  }
  // The label folding, confidence floor and cap every engine's answer takes.
  return normalizeDetections(kept)
}

export interface LibreYolo26Detector {
  size: string
  detect(imageBytes: Uint8Array): Promise<RawDetection[]>
}

/** Reads and checks the model, then opens it. Throws with what to do when there is none. */
export async function openLibreYolo26(dir: string): Promise<LibreYolo26Detector> {
  let manifest: LibreYolo26Manifest
  let model: Uint8Array
  try {
    manifest = parseManifest(await readFile(join(dir, 'manifest.json'), 'utf8'))
    model = await readFile(join(dir, 'model.onnx'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`LibreYOLO26 is not set up. ${LIBREYOLO26_SETUP}`)
    throw err
  }
  if (createHash('sha256').update(model).digest('hex') !== manifest.sha256) {
    throw new Error('The LibreYOLO26 model is not the file its manifest describes. Set it up again.')
  }
  const [ort, { default: sharp }] = await Promise.all([import('onnxruntime-node'), import('sharp')])
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['cpu'], intraOpNumThreads: 4, interOpNumThreads: 1, logSeverityLevel: 3,
  })
  if (!['boxes', 'scores'].every((name) => session.outputNames.includes(name)) || session.inputNames.length !== 1) {
    throw new Error('Unexpected LibreYOLO26 graph: it needs one image input and the outputs boxes and scores')
  }
  const { side } = manifest

  const detect = async (imageBytes: Uint8Array) => {
    const image = sharp(imageBytes, { limitInputPixels: 32_000_000 })
    const { width, height } = await image.metadata()
    const { w, h, x, y } = letterbox(width, height, side)
    const rgb = await image.resize(w, h, { fit: 'fill', kernel: 'linear' }).removeAlpha().toColourspace('srgb').raw().toBuffer()
    const input = new Float32Array(3 * side * side).fill(FILL)
    for (let c = 0; c < 3; c++) {
      for (let row = 0; row < h; row++) {
        const to = (c * side + row + y) * side + x
        const from = row * w * 3 + c
        for (let col = 0; col < w; col++) input[to + col] = rgb[from + 3 * col]! / 255
      }
    }
    const out = await session.run(
      { [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, side, side]) },
      ['boxes', 'scores'],
    )
    return decodeLibreYolo26(out['boxes']!.data as Float32Array, out['scores']!.data as Float32Array, { width, height }, manifest)
  }

  // One photo at a time: the runtime already spreads a single one over the cores.
  let queue: Promise<unknown> = Promise.resolve()
  return {
    size: manifest.size,
    detect(imageBytes) {
      const result = queue.then(() => detect(imageBytes))
      queue = result.catch(() => {})
      return result
    },
  }
}
