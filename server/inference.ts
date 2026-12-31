/**
 * Inference engine — the server's object detector for /infer.
 *
 * Supports five modes (INFERENCE_MODE env, read by inferenceModeFrom in ./inference_mode.ts):
 * 1. "ollama" (default) — POSTs to an Ollama API (OLLAMA_HOST, OLLAMA_MODEL; DEFAULT_MODEL_TAG in
 *                         src/shared/model-catalog.ts). Ollama runs the model on whatever accelerator it has.
 *                         With OLLAMA_API_KEY, every call carries it (a Companion Hub's pool from outside that Hub),
 *                         no redirect is followed and no other model is put in place of the one named.
 * 2. "onnx"             — runs LFM2.5-VL-1.6B-ONNX in this process via onnxruntime-node, on the CPU only
 *                         (executionProviders: ['cpu'] in load()), loaded dynamically to avoid load errors
 * 3. "mock"             — deterministic colour-blob detector for tests/CI; recognises the
 *                         shared CV palette colours (test-data/cv images, xr8-mock feed)
 * 4. "grounding-dino"   — POSTs to the detection service (scripts/grounding_dino_server.py) at GDINO_URL, with
 *                         GDINO_TOKEN if set: open-vocabulary boxes for the scanner's own labels (./grounding_dino.ts)
 * 5. "libreyolo26"      — runs LibreYOLO26 in this process on the CPU: boxes for the 80 COCO classes (./libreyolo26.ts)
 *
 * The ollama path logs counts and timing, never the model's reply: a capture is the inside of someone's room, and the
 * reply describes it (F-07, the rule /infer in main.ts states for its own log line). The mock engine logs its palette
 * labels, which describe the synthetic test images it exists for. The ONNX driver's own log line is in
 * src/inference/lfm-driver.ts.
 *
 * Two kinds of request (`InferRequest.mode`):
 * - `detect` (the default): up to 8 objects in a capture frame, each with its box and, from the Ollama and mock engines,
 *   the `attributes` the prompt asks for (name, colours, materials, estimated dimensions and mass).
 * - `describe`: one object that fills the image (an object's thumbnail), as one detection with bbox [0, 0, 1, 1] and
 *   Memory's full ThingVisionListener attributes. `label` is what it is already called. Only the Ollama and mock
 *   engines can describe; the others throw DescribeUnsupportedError, which /infer answers with 501.
 * Grounding DINO, LibreYOLO26 and the ONNX driver give no attributes: their detections come back without the key.
 */
import { questTagPrompt, parseQuestTags } from './quest_detection.ts'
import { detectionReplies } from './stage_metrics.ts'
import { filteredOnly, detectionLabels, isDetectionProfile, spatialDetectionPrompt, copiesExampleBox, describePrompt, parseDescription, parseDetections, CORE_LABELS, DESCRIBE_PROMPT } from './prompt.ts'
import type { DetectionProfile, BoxOrder, RawDetection, RawObjectFacts } from './prompt.ts'
import { CV_PALETTE, classifyPixel, paletteColorNameFor } from '../src/shared/cv-palette.ts'
import { defaultCategoryForTag } from '../src/shared/scene-labels.ts'
import { DEFAULT_MODEL_TAG } from '../src/shared/model-catalog.ts'
import { normalizeOllamaHost } from '../src/shared/ollama-host.ts'
import { resolveOllamaModel } from '../src/shared/ollama-model.ts'
import { loadLfmDriver, runLfmDriver } from '../src/inference/lfm-driver.ts'
import type { LfmDriverHandle, LfmPort } from '../src/inference/lfm-driver.ts'
import { createNodeOnnxPort } from './lfm-driver-onnx.ts'
import { inferenceModeFrom } from './inference_mode.ts'
import type { InferenceMode } from './inference_mode.ts'
import { detectWithGroundingDino, groundingDinoConfigFromEnv, groundingDinoHealth } from './grounding_dino.ts'
import type { GroundingDinoConfig } from './grounding_dino.ts'
import { libreYolo26Dir, openLibreYolo26 } from './libreyolo26.ts'
import type { LibreYolo26Detector } from './libreyolo26.ts'

// Re-export shared types
export type { RawDetection }

// Dynamic import placeholder for the mock engine's Jimp use — the ONNX path's
// own Jimp/onnxruntime-node imports live behind the driver port (see load()).
let JimpClass: any = null

/** What one /infer request asks: objects in a frame (`detect`), or one object in full (`describe`). */
export type InferRequestMode = 'detect' | 'describe'

export interface InferRequest {
  /** Internal only. Public /infer never sets this flag. */
  questFrame?: boolean
  mode?: InferRequestMode
  /** For `describe`: what the object is already called, a hint the model may correct. Never logged. */
  label?: string
  /** Built-in detection vocabulary. Fixed-vocabulary engines and description requests ignore it. */
  profile?: DetectionProfile
  /**
   * Set by POST /infer/describe-local, which a headset sends a pinched object's picture to: it is refused a model that
   * runs elsewhere (usesCloudModel), and the model is asked only what the headset shows (headsetDescribePrompt) and is
   * told to say nothing of a person.
   */
  localOnly?: boolean
}

/** True for a model whose tag says Ollama runs it in its cloud (`name:cloud`, `name:tag-cloud`). */
export function isCloudModel(modelId: string): boolean {
  return /(?:^|[-:])cloud$/i.test(modelId)
}

/** True when `url` is Ollama's own service (ollama.com), where model names carry no cloud tag. */
function isOllamaService(url: string): boolean {
  try {
    return /(?:^|\.)ollama\.com\.?$/i.test(new URL(url).hostname)
  } catch {
    return false
  }
}

/** Ends the describe prompt for a headset's picture, on top of never sending one with a person in it. */
export const NO_PEOPLE_RULE = 'Never describe or identify a person or a face in the image.'

/**
 * The prompt for a headset's picture of one object. Its card shows a name and one fact, else the brand or materials
 * (ObjectDescriber.kt under meta/), so the rest of the editor's record is not asked for and the reply comes sooner.
 */
export const HEADSET_DESCRIBE_PROMPT = `This image shows one object. Name it and give one fact about it, as one JSON object. Output ONLY the JSON object, no other text.
Keys: "label", "name", "description", "brand", "materials".
EXAMPLE, for a different object (never copy its values): {"label": "chair", "name": "black office chair", "description": "Mesh back on five castors", "brand": null, "materials": ["mesh", "plastic"]}
"label" is a general category noun such as ${CORE_LABELS.slice(0, 8).join(', ')}. "name" is a short specific name of at most three words. "description" is one short sentence giving one fact you can see that the name does not say. Describe only what you can see in this image. Use null for anything you cannot tell, such as a brand you cannot read.`

/** HEADSET_DESCRIBE_PROMPT, then describePrompt's own line for a label hint, then NO_PEOPLE_RULE. */
export function headsetDescribePrompt(label?: string): string {
  return `${HEADSET_DESCRIBE_PROMPT}${describePrompt(label).slice(DESCRIBE_PROMPT.length)}\n${NO_PEOPLE_RULE}`
}

/** Longest `label` field /infer takes. describePrompt() uses at most 60 characters of it. */
export const MAX_INFER_LABEL_CHARS = 200

/**
 * The request a POST /infer form carries besides its image: `mode` (`detect`, the default, or `describe`) and, for
 * describe, `label`. A field that is a file, an unknown mode or an overlong label is refused with the reason.
 */
export function inferRequestFrom(mode: unknown, label: unknown, profile?: unknown): { ok: true; request: InferRequest } | { ok: false; error: string } {
  if (mode !== null && mode !== undefined && typeof mode !== 'string') return { ok: false, error: 'mode must be text: detect or describe' }
  const wanted = typeof mode === 'string' ? mode.trim().toLowerCase() : ''
  if (wanted !== '' && wanted !== 'detect' && wanted !== 'describe') {
    return { ok: false, error: 'mode must be detect or describe' }
  }
  if (label !== null && label !== undefined && typeof label !== 'string') return { ok: false, error: 'label must be text' }
  if (typeof label === 'string' && label.length > MAX_INFER_LABEL_CHARS) {
    return { ok: false, error: `label must be at most ${MAX_INFER_LABEL_CHARS} characters` }
  }
  const request: InferRequest = { mode: wanted === 'describe' ? 'describe' : 'detect' }
  if (typeof label === 'string' && label.trim() !== '') request.label = label
  if (request.mode === 'detect' && profile !== undefined && profile !== null && profile !== '') {
    if (!isDetectionProfile(profile)) return { ok: false, error: 'Unknown detection profile' }
    request.profile = profile
  }
  return { ok: true, request }
}

/** What a describe request to an engine that can only find boxes is told: a fixed sentence naming the engine mode. */
export function describeUnsupportedText(engineMode: InferenceMode): string {
  return `This server's detector (${engineMode}) finds objects but cannot describe one. Describing needs INFERENCE_MODE=ollama.`
}

/**
 * A model server that was sent a key (a Companion Hub's pool) answered a call with an error. The message carries the
 * status only; the server's own text is kept in `detail`, for the log.
 */
export class ModelServerError extends Error {
  readonly status: number
  readonly detail: string

  constructor(status: number, detail: string) {
    super(`Ollama API error: ${status}`)
    this.name = 'ModelServerError'
    this.status = status
    this.detail = detail
  }

  /** The key was turned away (401, 403), or the answer was a redirect, which is not followed with a key. */
  get refused(): boolean {
    return this.status === 401 || this.status === 403 || (this.status >= 300 && this.status < 400)
  }
}

/** Thrown for a `describe` request to an engine that can only find boxes. /infer answers 501 with describeUnsupportedText. */
export class DescribeUnsupportedError extends Error {
  readonly engineMode: InferenceMode

  constructor(engineMode: InferenceMode) {
    super(describeUnsupportedText(engineMode))
    this.name = 'DescribeUnsupportedError'
    this.engineMode = engineMode
  }
}

// Qwen3.5 is a thinking model, and Ollama turns reasoning on by default. The reasoning
// tokens used the output budget: 1,200+ of them before the 55 s timeout, or an empty
// answer under a cap. `think: false` returns the JSON directly, in about 3 s, where the
// build honours it; a Qwen3 build that does not is asked with its reasoning closed
// (QWEN3_NO_THINK_PREFILL below). The cap stays as a backstop. It was 640 when a reply
// was ~200 tokens for 8 objects; with each object's attributes a full 8-object reply is
// several times that (qwen3-vl writes every digit of a box as its own token; 326 tokens
// for the 3-object test frame), and a reply that hits the cap loses the objects past it.
// OLLAMA_NUM_PREDICT overrides it.
export const DEFAULT_NUM_PREDICT = 2048
const MAX_NUM_PREDICT = 16384

/**
 * OLLAMA_NUM_PREDICT, read the way OLLAMA_NUM_CTX is: unset or blank is the default, anything that is not a whole
 * number above 0 is ignored with a warning, and a value past MAX_NUM_PREDICT is clamped to it.
 */
export function numPredictFrom(raw: string | undefined): number {
  if (raw == null || raw.trim() === '') return DEFAULT_NUM_PREDICT
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) {
    console.warn(`[engine] Ignoring invalid OLLAMA_NUM_PREDICT "${raw}" — using ${DEFAULT_NUM_PREDICT}`)
    return DEFAULT_NUM_PREDICT
  }
  if (n > MAX_NUM_PREDICT) {
    console.warn(`[engine] OLLAMA_NUM_PREDICT ${n} exceeds the ${MAX_NUM_PREDICT} cap — clamping.`)
    return MAX_NUM_PREDICT
  }
  return n
}

/** How long one Ollama call may take before it is abandoned. Below /infer's own 60 s cap (INFER_TIMEOUT_MS in main.ts). */
export const OLLAMA_TIMEOUT_MS = 55_000

/**
 * The start of a Qwen3 answer with its reasoning already closed: what Qwen3's own chat template writes when thinking is
 * off. Ollama 0.40 runs qwen3-vl:4b as a thinking build that ignores `think: false` (measured on the test PC, 2026-11-28:
 * 2,700 to 3,900 tokens of reasoning before the JSON, so every reply under the old 640-token cap came back empty). With
 * this prefilled as the assistant's turn the same request answers at once: 326 tokens and about 3 s for the test frame.
 */
export const QWEN3_NO_THINK_PREFILL = '<think>\n\n</think>\n\n'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** True when a key sent to this address would cross a network unencrypted. */
export function sendsKeyInClear(address: string): boolean {
  try {
    const url = new URL(address)
    return url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

/** Whether a model is of the family `prefix` names, by its tag or by the family Ollama reports for it. */
function isModelOfFamily(prefix: string, name: string, family: string | null | undefined): boolean {
  const base = name.trim().toLowerCase().split('/').pop() ?? ''
  return base.startsWith(prefix) || (typeof family === 'string' && family.trim().toLowerCase().startsWith(prefix))
}

/**
 * Whether a model is of the Qwen3 family (qwen3-vl, qwen3.5, qwen3.8 and their builds), by its tag or by the family
 * Ollama reports for it ("qwen3vl", "qwen35"). Their builds differ in how they can be kept from reasoning, so the
 * engine probes them once at load (chooseNoThinkMethod); every other model is asked through /api/generate with
 * `think: false`, as before.
 */
export function isQwen3Model(name: string, family?: string | null): boolean {
  return isModelOfFamily('qwen3', name, family)
}

/**
 * Whether a model is a Qwen4 build (`qwen4:35b-a3b-q4_K_M` and its other builds; Ollama reports the family "qwen4exp").
 * Its thinking has four levels, one of them `off`. Ollama lists such an `off` level as `false` among a model's `think`
 * values (qwen3.8's are false, low, medium, xhigh), and does not know the string "off" there, so it is asked as any model
 * is, with `think: false`. It is probed at load like a Qwen3 one, to be sure the build honours that, and when the probe
 * cannot be made it keeps `think: false` instead of the Qwen3 prefill.
 */
export function isQwen4Model(name: string, family?: string | null): boolean {
  return isModelOfFamily('qwen4', name, family)
}

/**
 * The order a model writes its own boxes in (BoxOrder in ./prompt.ts). Gemma's grounding format is
 * `"box_2d": [y1, x1, y2, x2]` on a 0–1000 grid and gemma4 often answers in it although the prompt asks for x first in
 * fractions. Read x first, left and right traded places with top and bottom: things landed in the wrong place on the plan
 * with a photo of something else. Every other model is read x first, as Qwen-VL writes.
 */
export function boxOrderFor(name: string, family?: string | null): BoxOrder {
  return isModelOfFamily('gemma', name, family) ? 'y-first' : 'x-first'
}

/**
 * How a thinking model is kept from reasoning before its answer:
 * - `think-false`: /api/generate with `think: false`, for a build that honours it. qwen3.5:4b on Ollama 0.40.19
 *   (measured 2026-11-29) answers in about 4 s this way, but ran past the 55 s timeout when asked with the prefill.
 * - `prefill`: /api/chat with the reasoning already closed (QWEN3_NO_THINK_PREFILL), for a build that ignores
 *   `think: false`: qwen3-vl:4b on Ollama 0.40 (see QWEN3_NO_THINK_PREFILL).
 */
export type NoThinkMethod = 'think-false' | 'prefill'

/**
 * OLLAMA_NO_THINK: `auto` (the default: a Qwen3 or Qwen4 model is probed once at load, any other is asked with
 * `think: false`), or `think-false` / `prefill` to skip the probe. Anything else is ignored with a warning.
 */
export function noThinkSettingFrom(raw: string | undefined): NoThinkMethod | 'auto' {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === '' || value === 'auto') return 'auto'
  if (value === 'think-false' || value === 'prefill') return value
  console.warn(`[engine] Ignoring invalid OLLAMA_NO_THINK "${raw}" — using auto (expected auto, think-false or prefill)`)
  return 'auto'
}

/** The load-time probe's prompt: a build that honours `think: false` answers it in a token or two. */
export const NO_THINK_PROBE_PROMPT = 'Reply with the single word OK.'
/**
 * Room for the cold load the probe also does: a 6–7 GB model read from a cold disk, or split with the CPU, can take a
 * minute or more, and a probe cut short would leave a build that honours `think: false` on the prefill. The server
 * reports itself loading meanwhile (load() runs in the background), so a long wait costs only that.
 */
export const NO_THINK_PROBE_TIMEOUT_MS = 120_000
/** Enough for the one-word answer, too few for a reasoning build to reach it. */
const NO_THINK_PROBE_PREDICT = 64

/**
 * Whether the probe's reply shows `think: false` was honoured: an answer, no reasoning, and stopped by the model. A
 * build that ignores it reasons first, in the `thinking` field or inline (with or without its `<think>` tags), and a
 * one-word answer never runs into the probe's token cap.
 */
export function honoursThinkFalse(reply: { response?: unknown; thinking?: unknown; done_reason?: unknown }): boolean {
  const text = typeof reply.response === 'string' ? reply.response : ''
  const thinking = typeof reply.thinking === 'string' ? reply.thinking : ''
  if (thinking.trim() !== '') return false
  if (/<\/?think>/i.test(text)) return false
  if (reply.done_reason === 'length') return false
  return text.trim() !== ''
}

// Ollama otherwise uses the model's full context window (262144 for qwen3-vl:4b),
// which reserves ~44 GB of KV cache, overflows a 24 GB GPU and forces a 50/50
// CPU split — 100+ s per capture instead of ~20 s. Captures reach us downscaled
// to a 1280 px long edge (~1.2k vision tokens), so this is ample headroom.
const DEFAULT_NUM_CTX = 8192
// Upper bound, because the low end was never the danger: this constant exists
// to stop a 262144-token window reserving ~44 GB of KV cache, and 262144 is the
// most natural wrong value to supply — it is what `ollama show` prints.
const MAX_NUM_CTX = 131072
export const OLLAMA_NUM_CTX = (() => {
  const raw = process.env.OLLAMA_NUM_CTX
  if (raw == null || raw.trim() === '') return DEFAULT_NUM_CTX
  const n = Number(raw)
  // Number('') is 0 and Number('abc') is NaN; JSON.stringify turns NaN into
  // null, so an unvalidated value reaches Ollama as num_ctx: null or 0.
  if (!Number.isInteger(n) || n <= 0) {
    console.warn(`[engine] Ignoring invalid OLLAMA_NUM_CTX "${raw}" — using ${DEFAULT_NUM_CTX}`)
    return DEFAULT_NUM_CTX
  }
  if (n > MAX_NUM_CTX) {
    console.warn(
      `[engine] OLLAMA_NUM_CTX ${n} exceeds the ${MAX_NUM_CTX} cap — clamping. ` +
        'A window this large reserves tens of GB of KV cache and spills onto CPU.',
    )
    return MAX_NUM_CTX
  }
  return n
})()

const NUM_THREADS = (() => { try { return Math.max(1, navigator?.hardwareConcurrency ?? 4) } catch { return 4 } })()

// Helper to safely convert array buffer to base64 without stack overflows
function arrayBufferToBase64(bytes: Uint8Array): string {
  let binary = ''
  const len = bytes.byteLength
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

/**
 * Short natural-language description for one mock detection.
 *
 * The real engines fill `description` with a human phrase under 7 words
 * (prompt.ts SPATIAL_DETECTION_PROMPT — e.g. "small fern, white pot"), and the
 * UI renders that string verbatim into the Latest-scan readout (src/main.ts
 * ~1060) and the review panel (src/ui/panel.ts:314). The mock used to emit
 * `mock colour-blob detection (N samples)` there, so any screenshot of the mock
 * stage — including the product-video captures — showed engine debug output
 * where the product shows a description.
 *
 * Everything in the phrase is measured, not invented: `colorName` is the palette
 * entry the blob's pixels actually matched, and the size and position words come
 * from the blob's own bbox. Deterministic for a given bbox, which the committed
 * captures rely on.
 */
/**
 * Confidence for one mock blob: how solidly it fills its own bounding box.
 *
 * `count` sampled grid cells matched the palette colour; the box spans
 * `(maxX-minX+1) x (maxY-minY+1)` cells. The ratio is mapped into 0.61–0.96 —
 * a colour-blob detector has no business claiming better than that, and a
 * floor keeps a ragged silhouette from reading as a failed detection when it
 * is in fact the object. Rounded to two places so the UI's `Math.round(c*100)`
 * is stable.
 */
export function blobConfidence(
  count: number,
  minX: number, minY: number, maxX: number, maxY: number,
): number {
  const cells = (maxX - minX + 1) * (maxY - minY + 1)
  const fill = cells > 0 ? Math.min(1, count / cells) : 0
  return Math.round((0.61 + 0.35 * fill) * 100) / 100
}

export function describeMockBlob(
  label: string,
  bbox: [number, number, number, number],
): string {
  const [x0, y0, x1, y1] = bbox
  // Thresholds are fractions of frame AREA, calibrated against furniture seen
  // across a room: a sofa filling a quarter of the width and a sixth of the
  // height is ~4%, a side table ~1.5%, a pot plant well under 1%.
  const area = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
  const size = area >= 0.03 ? 'large' : area >= 0.012 ? 'mid-sized' : 'small'

  const centreX = (x0 + x1) / 2
  const place = centreX < 0.34 ? 'left of frame' : centreX > 0.66 ? 'right of frame' : 'centre of frame'

  const colour = paletteColorNameFor(label)
  // "large orange sofa, left of frame" — 6 words, inside the 7-word contract.
  return colour ? `${size} ${colour} ${label}, ${place}` : `${size} ${label}, ${place}`
}

/**
 * The mock engine's facts for each palette label: typical materials, sizes, weights and prices of the furniture the
 * synthetic rooms paint. Not measurements, and not read from the image: the mock exists so that the tests and the
 * mock stage carry attributes through the whole facts path (normalised, merged, exported, pushed) with values that are
 * the same on every run. A label with no entry gets only what the blob itself shows: its name and colour.
 */
const MOCK_FACTS: Readonly<Record<string, { materials: string[]; dimensions: string; mass: string; value: string }>> = {
  chair: { materials: ['fabric', 'metal'], dimensions: '55 x 55 x 90 cm', mass: '7 kg', value: '80 USD' },
  sofa: { materials: ['fabric', 'wood'], dimensions: '200 x 90 x 85 cm', mass: '45 kg', value: '600 USD' },
  bed: { materials: ['wood', 'fabric'], dimensions: '200 x 160 x 50 cm', mass: '60 kg', value: '500 USD' },
  table: { materials: ['wood'], dimensions: '120 x 80 x 75 cm', mass: '25 kg', value: '200 USD' },
  lamp: { materials: ['metal'], dimensions: '30 x 30 x 150 cm', mass: '4 kg', value: '60 USD' },
  plant: { materials: ['ceramic', 'soil'], dimensions: '40 x 40 x 80 cm', mass: '6 kg', value: '40 USD' },
  tv: { materials: ['plastic', 'glass'], dimensions: '120 x 8 x 70 cm', mass: '15 kg', value: '400 USD' },
  shelf: { materials: ['wood'], dimensions: '80 x 30 x 180 cm', mass: '30 kg', value: '120 USD' },
}

/**
 * Attributes for one mock detection, in the shape the vision prompt asks for: a name and colour from the palette
 * entry the blob matched, and the label's fixed MOCK_FACTS. `full` (a describe request) adds what the describe prompt
 * asks for beyond those: the colour as hex, a category, a condition and a value.
 */
export function mockAttributes(label: string, full = false): RawObjectFacts {
  const colour = paletteColorNameFor(label)
  const facts = MOCK_FACTS[label]
  const out: RawObjectFacts = { name: colour ? `${colour} ${label}` : label }
  if (colour) out.colors = [colour]
  if (facts) {
    out.materials = [...facts.materials]
    out.dimensions = facts.dimensions
    out.mass = facts.mass
  }
  if (full) {
    const rgb = CV_PALETTE.find((p) => p.label === label)?.rgb
    if (rgb) out.colorHex = `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`
    const category = defaultCategoryForTag(label)
    if (category) out.category = category
    out.condition = 'good'
    if (facts) out.estimatedValue = facts.value
  }
  return out
}

export class InferenceBusyError extends Error {}
export class InferenceTimeoutError extends Error {}
export class InvalidDetectionReply extends Error {}

const COMPACT_PROMPT = "Return a JSON array of up to three prominent objects. Use this format for each object: {\"label\":\"chair\",\"bbox\":[0.25,0.1,0.8,0.9],\"confidence\":0.8}. Use simple nouns and [left,top,right,bottom] in fractions of image width and height from 0 to 1. If none return []. No prose."

/** Preserve the compact detector's short response contract when adding a vocabulary hint. */
export function ollamaDetectionPrompt(compact: boolean, profile?: DetectionProfile): string {
  if (!compact) return spatialDetectionPrompt(profile)
  if (!profile || profile === 'home' || profile === 'indoor') return COMPACT_PROMPT
  return COMPACT_PROMPT + ' Prefer these nouns: ' + detectionLabels(profile).join(', ') + '.'
}


export class InferenceEngine {
  readonly compact: boolean
  private active = 0
  get inFlight(): number { return this.active }
  /**
   * Which model is actually in use, for /health and logs.
   *
   * A getter, not a constructor-assigned field: in ollama mode init() may
   * substitute a different tag when the requested one is not pulled, and a
   * field captured before init() would leave /health naming a model nothing
   * is running. Reporting the requested name as though it were the live one
   * is the same defect the presence check above had.
   */
  get modelId(): string {
    return this._mode === 'onnx'
      ? 'LiquidAI/LFM2.5-VL-1.6B-ONNX'
      : this._mode === 'mock'
      ? 'mock/color-blob-v1'
      : this._mode === 'grounding-dino'
      // The model the service said it runs, once load() has asked it.
      ? `GroundingDINO/${this.gdinoModel ?? 'not yet asked'}`
      : this._mode === 'libreyolo26'
      ? `LibreYOLO26/${this.libreYolo26?.size ?? 'not loaded'}`
      : `Ollama/${this.ollamaModel}`
  }
  private _mode: InferenceMode
  private _lastInferMs: number | null = null
  private _lastInferAt: number | null = null

  // Ollama configuration
  private ollamaUrl: string
  /** Why OLLAMA_HOST names no address to call, for load() to say as it says an Ollama that is not there; or null. */
  private ollamaProblem: string | null = null
  private ollamaModel: string
  /** OLLAMA_API_KEY: sent with every call, for a server that asks for one (a Companion Hub's pool, from outside it). */
  private readonly ollamaKey: string | null
  /** The model is the one named or none: nothing is substituted for it. */
  private readonly exactModel: boolean
  /** The family Ollama reported for the model in use, from /api/tags at load. */
  private ollamaFamily: string | null = null
  /** Whether /api/tags said at load that the model in use runs on another Ollama host (`remote_model`, `remote_host`). */
  private ollamaRemote = false
  /** OLLAMA_NO_THINK as read: a fixed method, or `auto` to decide at load. */
  private readonly noThinkSetting: NoThinkMethod | 'auto'
  /** Until load() decides: OLLAMA_NO_THINK, else the prefill for a model named as a Qwen3 one, as before the probe. */
  private _noThinkMethod: NoThinkMethod
  /** How the model in use is asked not to reason: decided at load (OLLAMA_NO_THINK, or a probe for a Qwen3 model). */
  get noThinkMethod(): NoThinkMethod {
    return this._noThinkMethod
  }

  // ONNX sessions
  private driverPort: LfmPort | null = null
  private driverHandle: LfmDriverHandle | null = null
  private _onnxQueue: Promise<unknown> = Promise.resolve()

  // Grounding DINO: the detection service's address and token, or why there are none
  private gdinoConfig: GroundingDinoConfig | null = null
  private gdinoProblem: string | null = null
  private gdinoModel: string | null = null

  // LibreYOLO26: the folder its model is in, and the model once load() has opened it
  private readonly libreYolo26Dir: string
  private libreYolo26: LibreYolo26Detector | null = null
  private readonly fetchImpl: typeof fetch
  /** Most tokens one Ollama reply may take (OLLAMA_NUM_PREDICT). */
  readonly numPredict: number

  /**
   * `env` is the server's own environment unless a Hub link stands over it (server/hub_link.ts) or a test gives one;
   * `fetch` is for tests. `exactModel` defaults to true when there is a key: a pool lists models of every kind, so a
   * substitute may well be one that cannot see.
   */
  constructor(options: { env?: (name: string) => string | undefined; fetch?: typeof fetch; exactModel?: boolean } = {}) {
    const env = options.env ?? ((name: string) => process.env[name])
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init))
    this._mode = inferenceModeFrom(env('INFERENCE_MODE'))
    this.compact = this._mode === 'ollama' && env('OLLAMA_DETECTION_PROFILE') === 'compact'
    // Not thrown here: the server is started with the engine, and starts without it as without Ollama.
    try {
      this.ollamaUrl = normalizeOllamaHost(env('OLLAMA_HOST'))
    } catch (error) {
      this.ollamaUrl = ''
      this.ollamaProblem = error instanceof Error ? error.message : String(error)
    }
    this.ollamaModel = env('OLLAMA_MODEL') ?? DEFAULT_MODEL_TAG
    this.ollamaKey = env('OLLAMA_API_KEY')?.trim() || null
    this.exactModel = options.exactModel ?? this.ollamaKey !== null
    this.numPredict = numPredictFrom(env('OLLAMA_NUM_PREDICT'))
    this.noThinkSetting = noThinkSettingFrom(env('OLLAMA_NO_THINK'))
    this._noThinkMethod = this.noThinkSetting !== 'auto'
      ? this.noThinkSetting
      : isQwen3Model(this.ollamaModel) ? 'prefill' : 'think-false'
    this.libreYolo26Dir = libreYolo26Dir(env)
    if (this._mode === 'grounding-dino') {
      const { config, problem } = groundingDinoConfigFromEnv(env)
      this.gdinoConfig = config
      this.gdinoProblem = problem
    }
  }

  /** Resolved inference mode (INFERENCE_MODE env). */
  get mode(): InferenceMode {
    return this._mode
  }

  /**
   * Whether the model in use runs on someone else's machines, as far as this server can tell: its tag says cloud,
   * Ollama marks it in /api/tags (`remote_model`, `remote_host`), or OLLAMA_HOST is ollama.com. Read after load().
   */
  get usesCloudModel(): boolean {
    return this._mode === 'ollama' &&
      (this.ollamaRemote || isCloudModel(this.ollamaModel) || isOllamaService(this.ollamaUrl))
  }

  /** Wall time of the most recent successful infer() in ms, or null. */
  get lastInferMs(): number | null {
    return this._lastInferMs
  }

  /** Epoch ms timestamp of the most recent successful infer(), or null. */
  get lastInferAt(): number | null {
    return this._lastInferAt
  }

  /** One call to the Ollama-shaped server, carrying its key when there is one. The key goes nowhere else. */
  private ollamaFetch(route: string, init?: RequestInit): Promise<Response> {
    if (this.ollamaProblem) return Promise.reject(new Error(this.ollamaProblem))
    const url = `${this.ollamaUrl}${route}`
    if (!this.ollamaKey) return this.fetchImpl(url, init)
    const headers = { ...(init?.headers as Record<string, string> | undefined), Authorization: `Bearer ${this.ollamaKey}` }
    // Not followed with a key: a redirect would send the frame on to an address nobody configured.
    return this.fetchImpl(url, { ...init, headers, redirect: 'manual' })
  }

  /** Text bound for the log, without the key: fetch quotes a header it cannot send, and a server may repeat one. */
  private withoutKey(text: string): string {
    return this.ollamaKey ? text.replaceAll(this.ollamaKey, '<OLLAMA_API_KEY>') : text
  }

  async load(): Promise<void> {
    if (this._mode === 'mock') {
      const jimpMod = await import('jimp')
      JimpClass = jimpMod.Jimp
      console.log('[engine] Mock colour-blob engine ready (INFERENCE_MODE=mock)')
      return
    }

    if (this._mode === 'ollama') {
      if (this.ollamaProblem) throw new Error(this.ollamaProblem)
      console.log(`[engine] Initializing Ollama engine (model: "${this.ollamaModel}" at ${this.ollamaUrl})…`)
      // Only the reachability check belongs in this try. Anything thrown here
      // is reported as "Ollama is unreachable", so a model-selection failure
      // inside it would be misattributed to the network — the same defect this
      // pass fixed in the AR start handler.
      if (this.ollamaKey && sendsKeyInClear(this.ollamaUrl)) {
        console.warn(`[engine] OLLAMA_API_KEY travels over plain HTTP to ${this.ollamaUrl}. Use https where there is an https address.`)
      }
      let installed: string[] = []
      let refused: number | null = null
      const families = new Map<string, string | null>()
      const remote = new Set<string>()
      try {
        const res = await this.ollamaFetch('/api/tags')
        if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
          refused = res.status
        } else {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const data = await res.json() as {
            models: Array<{ name: string; details?: { family?: unknown }; remote_model?: unknown; remote_host?: unknown }>
          }
          installed = data.models.map(m => m.name)
          for (const m of data.models) families.set(m.name, typeof m.details?.family === 'string' ? m.details.family : null)
          for (const m of data.models) if (m.remote_model || m.remote_host) remote.add(m.name)
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[engine] Failed to connect to Ollama:`, this.withoutKey(message))
        throw new Error(`Ollama is unreachable. Ensure Ollama is running at ${this.ollamaUrl}.`)
      }
      if (refused !== null && refused < 400) {
        throw new Error(
          `The model server at ${this.ollamaUrl} answers with a redirect (HTTP ${refused}), which is not followed with a key. ` +
            'Set OLLAMA_HOST to the address it points to.',
        )
      }
      if (refused !== null) {
        throw new Error(
          `The model server at ${this.ollamaUrl} refused the request (HTTP ${refused}). ` +
            (this.ollamaKey ? 'It does not accept OLLAMA_API_KEY.' : 'Set OLLAMA_API_KEY to a key it accepts.') +
            " For a Companion Hub's pool: `npm run hub -- connect` gets a key, or use an API key with the inference scope.",
        )
      }

      // Which model will actually run? resolveOllamaModel() is a pure function
      // in src/shared/ollama-model.ts so this decision is covered by
      // ollama_model.test.ts — the loose base-name check it replaced was a
      // one-line predicate no test could reach, and it made /health report
      // ready for a model that 404'd on every capture.
      const choice = resolveOllamaModel(this.ollamaModel, installed)
      if (this.exactModel && choice?.reason !== 'exact') {
        throw new Error(
          `The model server at ${this.ollamaUrl} does not list the model "${this.ollamaModel}". Set OLLAMA_MODEL to one it ` +
            'lists, or run `npm run hub -- connect` again for a Companion Hub link.',
        )
      }
      if (!choice) {
        // Reachable but empty is a real, distinct state, and naming the pull
        // command is the whole of the fix.
        throw new Error(`Ollama is running but has no models pulled. Run: ollama pull ${this.ollamaModel}`)
      }
      if (choice.reason !== 'exact') {
        console.warn(
          `[engine] Model "${this.ollamaModel}" is not pulled. Using "${choice.model}" instead ` +
          `(${choice.reason}) — run \`ollama pull ${this.ollamaModel}\` to use the requested one.`,
        )
      }
      this.ollamaModel = choice.model
      this.ollamaFamily = families.get(choice.model) ?? null
      this.ollamaRemote = remote.has(choice.model)
      const noThink = await this.chooseNoThinkMethod()
      this._noThinkMethod = noThink.method
      console.log(
        `[engine] Ollama connected. Target model: ${this.ollamaModel} — asked ` +
          (noThink.method === 'prefill' ? 'with its reasoning closed (/api/chat)' : 'with think: false (/api/generate)') +
          ` (${noThink.why})`,
      )
      return
    }

    if (this._mode === 'grounding-dino') {
      if (!this.gdinoConfig) throw new Error(this.gdinoProblem ?? 'GDINO_URL is not set')
      const where = new URL(this.gdinoConfig.url).origin
      console.log(`[engine] Initializing the Grounding DINO engine (detection service at ${where})…`)
      // Only the reachability check belongs in this try, as for Ollama above.
      let health
      try {
        health = await groundingDinoHealth(this.gdinoConfig, this.fetchImpl)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        throw new Error(
          `The detection service is unreachable at ${where} (${message}). Check GDINO_URL, and that the service runs ` +
          '(cscan-gdino; docs/operations/GPU_BACKENDS.md).',
        )
      }
      this.gdinoModel = health.model
      if (health.ready) {
        console.log(`[engine] Detection service ready: ${health.model ?? 'model not named'}`)
      } else {
        // The service loads its model in the background and retries a failed load every minute, so a server that starts
        // with it does not wait: until the model is in, /infer passes on the service's 503 and its reason.
        console.warn(`[engine] The detection service answers, but its model is not ready (${health.state}): /infer fails until it is`)
      }
      return
    }

    if (this._mode === 'libreyolo26') {
      this.libreYolo26 = await openLibreYolo26(this.libreYolo26Dir)
      console.log(`[engine] LibreYOLO26 ready (size ${this.libreYolo26.size}, CPU)`)
      return
    }

    // ONNX mode
    console.log(`[engine] Loading local ONNX model sessions (${NUM_THREADS} threads)…`)

    // Dynamic imports — kept dynamic (not moved into lfm-driver-onnx.ts) so a
    // load error in either package is only ever hit when INFERENCE_MODE=onnx,
    // exactly as before the extraction.
    const ort = await import('onnxruntime-node')
    const jimpMod = await import('jimp')
    JimpClass = jimpMod.Jimp

    const opts: any = {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'all',
      intraOpNumThreads: NUM_THREADS,
      interOpNumThreads: Math.max(1, Math.floor(NUM_THREADS / 2)),
      executionMode: 'parallel',
      logSeverityLevel: 3,
    }

    this.driverPort = createNodeOnnxPort(ort, JimpClass)
    this.driverHandle = await loadLfmDriver(this.driverPort, opts)

    console.log('[engine] Local ONNX sessions loaded successfully')
  }

  /**
   * Detections for one image. `request.mode` `describe` answers one detection covering the whole image, with its full
   * attributes, or for a headset the few its card shows (or none when the reply held nothing usable), and throws
   * DescribeUnsupportedError on an engine that cannot describe.
   */
  async infer(imageBytes: Uint8Array, request: InferRequest = {}): Promise<RawDetection[]> {
    if (this.compact && this.active) throw new InferenceBusyError('Recognition is busy')
    this.active++
    const started = Date.now()
    try {
      const detections = request.mode === 'describe'
        ? await this._describeDispatch(imageBytes, request.label, request.localOnly === true)
        : await this._inferDispatch(imageBytes, request.profile, request.questFrame)
      this._lastInferMs = Date.now() - started
      this._lastInferAt = Date.now()
      return detections
    } finally {
      this.active--
    }
  }

  private _describeDispatch(imageBytes: Uint8Array, label: string | undefined, headset: boolean): Promise<RawDetection[]> {
    if (this._mode === 'mock') return this._describeMock(imageBytes, label)
    if (this._mode === 'ollama') return this._describeOllama(imageBytes, label, headset)
    return Promise.reject(new DescribeUnsupportedError(this._mode))
  }

  private _inferDispatch(imageBytes: Uint8Array, profile?: DetectionProfile, questFrame = false): Promise<RawDetection[]> {
    if (this._mode === 'mock') {
      return this._inferMock(imageBytes)
    }
    if (this._mode === 'ollama') {
      return this._inferOllama(imageBytes, profile, questFrame)
    }
    if (this._mode === 'grounding-dino') {
      if (!this.gdinoConfig) return Promise.reject(new Error(this.gdinoProblem ?? 'GDINO_URL is not set'))
      return detectWithGroundingDino(imageBytes, this.gdinoConfig, this.fetchImpl, profile)
    }

    if (this._mode === 'libreyolo26') {
      return this.libreYolo26?.detect(imageBytes) ?? Promise.reject(new Error('LibreYOLO26 is not loaded'))
    }

    // ONNX serialisation queue
    const result = this._onnxQueue.then(() => this._inferOnnx(imageBytes))
    this._onnxQueue = result.catch(() => {})
    return result
  }

  /**
   * Mock engine: detects solid CV-palette colour blobs via grid sampling +
   * union-find connected components.  Deterministic and model-free, so the
   * full capture → infer → resolve pipeline is testable in CI.  Pairs with
   * scripts/generate-cv-images.mjs and the xr8-mock camera feed.
   */
  private async _inferMock(imageBytes: Uint8Array): Promise<RawDetection[]> {
    const detections = await this._mockBlobDetections(imageBytes)
    // The five attributes the vision prompt asks for, from the blob's palette entry (mockAttributes).
    return detections.map((det) => ({ ...det, attributes: mockAttributes(det.label) }))
  }

  /**
   * Mock describe: the blob whose label the hint names, else the largest one, as one detection covering the whole
   * image with the attributes the describe prompt asks for. No blob: nothing to describe, an empty answer.
   */
  private async _describeMock(imageBytes: Uint8Array, label: string | undefined): Promise<RawDetection[]> {
    const blobs = await this._mockBlobDetections(imageBytes)
    if (blobs.length === 0) return []
    const words = new Set((label ?? '').toLowerCase().split(/[^a-z]+/).filter(Boolean))
    const blob = blobs.find((det) => words.has(det.label)) ?? blobs[0]!
    return [{
      label: blob.label,
      bbox: [0, 0, 1, 1],
      confidence: blob.confidence,
      description: describeMockBlob(blob.label, blob.bbox),
      attributes: mockAttributes(blob.label, true),
    }]
  }

  /** The colour blobs of a frame as detections, largest first, without attributes. */
  private async _mockBlobDetections(imageBytes: Uint8Array): Promise<RawDetection[]> {
    // Jimp dispatches on input type — a raw Uint8Array is treated as a URL
    const { Buffer } = await import('node:buffer')
    const image = await JimpClass.read(Buffer.from(imageBytes))
    const { width, height, data } = image.bitmap as { width: number; height: number; data: Uint8Array }

    const step = Math.max(2, Math.floor(Math.min(width, height) / 160))
    const cols = Math.floor(width / step)
    const rows = Math.floor(height / step)

    // Classify a sampled grid against the palette
    const labels = new Array<string | null>(cols * rows).fill(null)
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const i = ((gy * step) * width + gx * step) * 4
        labels[gy * cols + gx] = classifyPixel(data[i], data[i + 1], data[i + 2])
      }
    }

    // Union-find over the 4-neighbourhood of same-label cells
    const parent = new Int32Array(cols * rows).fill(-1)
    const find = (a: number): number => {
      let r = a
      while (parent[r] !== r) r = parent[r]
      while (parent[a] !== r) { const next = parent[a]; parent[a] = r; a = next }
      return r
    }
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const idx = gy * cols + gx
        if (!labels[idx]) continue
        if (parent[idx] === -1) parent[idx] = idx
        if (gx > 0 && labels[idx - 1] === labels[idx]) {
          const a = find(idx), b = find(idx - 1)
          if (a !== b) parent[a] = b
        }
        if (gy > 0 && labels[idx - cols] === labels[idx]) {
          const a = find(idx), b = find(idx - cols)
          if (a !== b) parent[a] = b
        }
      }
    }

    // Cluster bounds → detections
    interface MockBlob { label: string; minX: number; minY: number; maxX: number; maxY: number; count: number }
    const blobs = new Map<number, MockBlob>()
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const idx = gy * cols + gx
        const label = labels[idx]
        if (!label) continue
        const r = find(idx)
        let blob = blobs.get(r)
        if (!blob) {
          blob = { label, minX: gx, minY: gy, maxX: gx, maxY: gy, count: 0 }
          blobs.set(r, blob)
        }
        blob.count++
        if (gx < blob.minX) blob.minX = gx
        if (gx > blob.maxX) blob.maxX = gx
        if (gy < blob.minY) blob.minY = gy
        if (gy > blob.maxY) blob.maxY = gy
      }
    }

    const minSamples = 20
    const detections: RawDetection[] = []
    for (const blob of blobs.values()) {
      if (blob.count < minSamples) continue
      const bbox: [number, number, number, number] = [
        (blob.minX * step) / width,
        (blob.minY * step) / height,
        ((blob.maxX + 1) * step) / width,
        ((blob.maxY + 1) * step) / height,
      ]
      detections.push({
        label: blob.label,
        // A measurement, not a constant. Every mock detection used to report
        // exactly 0.95, so the review panel showed "sofa 95% / tv 95% / table
        // 95%" — three identical numbers, which is the tell that a confidence
        // column is decorative. Fill ratio is the honest signal this detector
        // has: how solidly the blob's own bounding box is filled by cells that
        // matched its palette colour. A clean rectangular object approaches 1;
        // an L-shaped or partly-occluded one falls away. Deterministic for a
        // given frame, which the committed captures rely on.
        confidence: blobConfidence(blob.count, blob.minX, blob.minY, blob.maxX, blob.maxY),
        // A description, not a sample count — see describeMockBlob. The blob's
        // sample count stays available on the console line below for debugging.
        description: describeMockBlob(blob.label, bbox),
        bbox,
      })
    }
    detections.sort((a, b) =>
      (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]) - (a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1]))
    console.log(
      `[engine] mock detections: ${
        detections.map(d => d.label).join(', ') || '(none)'
      }${blobs.size ? ` (blob samples: ${[...blobs.values()].filter(b => b.count >= minSamples).map(b => `${b.label}=${b.count}`).join(' ')})` : ''}`,
    )
    return detections
  }

  private async _inferOllama(imageBytes: Uint8Array, profile?: DetectionProfile, questFrame = false): Promise<RawDetection[]> {
    // Resize the inference copy only. The aspect ratio and normalized boxes stay in the capture frame.
    if (this.compact) {
      const { default: sharp } = await import('sharp')
      imageBytes = await sharp(imageBytes, { limitInputPixels: 32_000_000 })
        .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 }).toBuffer()
    }
    const order = boxOrderFor(this.ollamaModel, this.ollamaFamily)
    const prompt = questFrame ? questTagPrompt(order, this.compact) : ollamaDetectionPrompt(this.compact, profile)
    const reply = await this._ollamaGenerate(prompt, imageBytes, 'inference')
    const detections = questFrame ? parseQuestTags(reply.text, order) : parseDetections(reply.text, order)
    if (!detections || (questFrame && reply.incomplete)) {
      detectionReplies[reply.incomplete ? 'incomplete' : 'malformed']++
      throw new InvalidDetectionReply('Quest detector response was incomplete or malformed')
    }
    // Asked about the same photo again, a model that copied the prompt's box copies it again, so that isn't a failed reply.
    const nothingFound = questFrame || /^(?:```(?:json)?\s*)?\[\s*\](?:\s*```)?$/i.test(reply.text.trim()) || copiesExampleBox(reply.text)
    if (!detections.length && !nothingFound) {
      if (!reply.incomplete && filteredOnly(reply.text, order)) {
        detectionReplies.filtered++
        return []
      }
      detectionReplies[reply.incomplete ? 'incomplete' : 'malformed']++
      throw new InvalidDetectionReply('The detector did not return valid objects or an empty array')
    }
    const withAttributes = detections.filter((det) => det.attributes !== undefined).length
    // Counts and timing only. The reply describes what is in a private room (F-07).
    console.log(
      `[engine] Ollama inference finished in ${reply.seconds}s: ${detections.length} detection(s), ${withAttributes} with attributes, ` +
        `from a ${reply.text.length}-character reply (${reply.tokens ?? '?'} tokens)`,
    )
    return detections
  }

  private async _describeOllama(imageBytes: Uint8Array, label: string | undefined, headset: boolean): Promise<RawDetection[]> {
    const prompt = headset ? headsetDescribePrompt(label) : describePrompt(label)
    const reply = await this._ollamaGenerate(prompt, imageBytes, 'describe', this.numPredict)
    const described = parseDescription(reply.text, label)
    // Counts and timing only, as for a capture: neither the reply nor the label hint is logged (F-07).
    const attributeCount = described?.attributes ? Object.keys(described.attributes).length : 0
    console.log(
      `[engine] Ollama describe finished in ${reply.seconds}s: ${described ? `${attributeCount} attribute(s)` : 'no JSON object'} ` +
        `from a ${reply.text.length}-character reply (${reply.tokens ?? '?'} tokens)`,
    )
    return described ? [described] : []
  }

  /**
   * How to keep the model in use from reasoning: OLLAMA_NO_THINK when set; else, for a Qwen3 or Qwen4 model, one short
   * text request with `think: false` (it also loads the model, so the first capture runs warm). A build that answers
   * it without reasoning is asked that way; one that reasons anyway gets the prefill. If the probe fails, a Qwen3 model
   * keeps the prefill, as before this choice existed, and a Qwen4 model keeps `think: false`, the way Ollama names its
   * `off` level. Any other model is asked with `think: false`.
   */
  private async chooseNoThinkMethod(): Promise<{ method: NoThinkMethod; why: string }> {
    if (this.noThinkSetting !== 'auto') return { method: this.noThinkSetting, why: 'OLLAMA_NO_THINK' }
    const qwen4 = isQwen4Model(this.ollamaModel, this.ollamaFamily)
    if (!qwen4 && !isQwen3Model(this.ollamaModel, this.ollamaFamily)) return { method: 'think-false', why: 'not a Qwen3 or Qwen4 model' }
    try {
      const res = await this.ollamaFetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.ollamaModel,
          prompt: NO_THINK_PROBE_PROMPT,
          stream: false,
          think: false,
          options: { temperature: 0, num_ctx: OLLAMA_NUM_CTX, num_predict: NO_THINK_PROBE_PREDICT },
        }),
        signal: AbortSignal.timeout(NO_THINK_PROBE_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const reply = await res.json() as { response?: unknown; thinking?: unknown; done_reason?: unknown }
      return honoursThinkFalse(reply)
        ? { method: 'think-false', why: 'probed: it honours think: false' }
        : { method: 'prefill', why: 'probed: it reasons despite think: false' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.warn(
        `[engine] Could not probe whether ${this.ollamaModel} honours think: false (${message}); asking it ` +
          (qwen4 ? 'with think: false' : 'with its reasoning closed, as before') + '. Set OLLAMA_NO_THINK to choose.',
      )
      return { method: qwen4 ? 'think-false' : 'prefill', why: 'probe failed' }
    }
  }

  /**
   * One Ollama call with one image, bounded by OLLAMA_TIMEOUT_MS. Asked through /api/chat with the reasoning closed
   * (QWEN3_NO_THINK_PREFILL as the start of its turn) when the load chose `prefill` for the model, else through
   * /api/generate with `think: false`. Returns the reply text, the seconds it took and the tokens it used (Ollama's
   * eval_count). Logged, as counts: a reply that stopped at the num_predict cap (the parser keeps every object that was
   * complete before the cut, and the ones after it are lost), and a reply that spent its tokens reasoning and gave no
   * answer (a thinking build that ignores `think: false`).
   */
  private async _ollamaGenerate(
    prompt: string,
    imageBytes: Uint8Array,
    what: 'inference' | 'describe',
    cap = this.numPredict,
  ): Promise<{ text: string; seconds: string; tokens: number | null; incomplete: boolean }> {
    const image = arrayBufferToBase64(imageBytes)
    const budget = this.compact && what === 'inference' ? Math.min(cap, 256) : cap
    const options = { temperature: 0.1, num_ctx: OLLAMA_NUM_CTX, num_predict: budget }
    const closeReasoning = this._noThinkMethod === 'prefill'
    const route = closeReasoning ? '/api/chat' : '/api/generate'
    const payload = closeReasoning
      ? {
        model: this.ollamaModel,
        messages: [
          { role: 'user', content: prompt, images: [image] },
          { role: 'assistant', content: QWEN3_NO_THINK_PREFILL },
        ],
        stream: false,
        think: false,
        options,
      }
      : { model: this.ollamaModel, prompt, images: [image], stream: false, think: false, options }

    console.log(`[engine] Running Ollama ${what} (${this.ollamaModel})…`)
    const start = Date.now()
    let res: Response
    try {
      res = await this.ollamaFetch(route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
      })
    } catch (err) {
      if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new InferenceTimeoutError(`Ollama ${what} timed out after ${OLLAMA_TIMEOUT_MS / 1000}s (model: ${this.ollamaModel})`)
      }
      throw err
    }

    if (!res.ok) {
      const detail = await res.text()
      if (this.ollamaKey) throw new ModelServerError(res.status, this.withoutKey(detail))
      throw new Error(`Ollama API error: ${res.status} ${detail}`)
    }

    const data = await res.json() as {
      response?: unknown
      thinking?: unknown
      message?: { content?: unknown; thinking?: unknown }
      eval_count?: unknown
      done_reason?: unknown
      done?: unknown
    }
    const reply = closeReasoning ? data.message?.content : data.response
    const reasoning = closeReasoning ? data.message?.thinking : data.thinking
    const text = typeof reply === 'string' ? reply : ''
    const tokens = typeof data.eval_count === 'number' ? data.eval_count : null
    if (data.done_reason === 'length') {
      console.warn(
        `[engine] Ollama ${what} stopped at the ${budget}-token cap (OLLAMA_NUM_PREDICT): objects after the cut are lost`,
      )
    }
    if (!text.trim() && typeof reasoning === 'string' && reasoning.length > 0) {
      console.warn(
        `[engine] Ollama ${what}: ${this.ollamaModel} spent ${tokens ?? '?'} tokens reasoning and gave no answer. It is a ` +
          'thinking build that ignores think: false; for a Qwen3 or Qwen4 build set OLLAMA_NO_THINK=prefill, else use a non-thinking ' +
          'build, or raise OLLAMA_NUM_PREDICT so the answer fits after the reasoning.',
      )
    }
    return {
      text, seconds: ((Date.now() - start) / 1000).toFixed(2), tokens,
      incomplete: data.done_reason === 'length' || data.done === false,
    }
  }

  private async _inferOnnx(imageBytes: Uint8Array): Promise<RawDetection[]> {
    if (!this.driverPort || !this.driverHandle) {
      throw new Error('Engine not loaded — call load() first')
    }
    return await runLfmDriver(this.driverPort, this.driverHandle, imageBytes)
  }
}
