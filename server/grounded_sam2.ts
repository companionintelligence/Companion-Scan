/** Prompted, possibly overlapping instances. Kept separate from panoptic-scan's wall/floor/thing labels. */
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { locateTool, runnerToolLookup } from './exec_probe.ts'
import { replaceFile } from './fs_util.ts'
import { sessionKeyframes } from './panoptic/panoptic_scan.ts'
import { sampleEvenly } from './sample_even.ts'
import { REPO_ROOT } from './repo-root.ts'
import { budgetFromEnv, KILL_GRACE_MS, runWithDeadline } from './run_with_deadline.ts'
import { isMaskEngine, isCocoEngine, isOnnxEngine, maskEngineName } from '../src/shared/mask-engines.ts'
import { MaskSetupNeeded, poolMasks, runMaskBatches } from './compute/masks.ts'
import { retainMaskSeeds } from './compute/mask_identity.ts'
import { REPO_WORKER } from './subprocess.ts'

export const GROUNDED_MASKS = 'grounded-sam2.json'
export const WILDLIFE_MASKS = 'megadetector-sam2.json'
export { maskEngineName }

/** Timings are measured by the worker after loading the model. Omit the median for legacy or partial runs. */
export function medianMaskFrameMs(frames: ReadonlyArray<{ elapsedMs?: unknown }>): number | undefined {
  const times = frames.map(f => f.elapsedMs).filter((v): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)
  if (!times.length || times.length !== frames.length) return
  times.sort((a, b) => a - b)
  return (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2
}

const WORKER = fileURLToPath(new URL('scripts/grounded_sam2_worker.py', REPO_ROOT))
// NanoDet's live COCO vocabulary omits storage and lighting. Include them on
// the offline mask pass without lowering the confidence floor of the live detector.
export const DEFAULT_PROMPT = 'chair, table, sofa, monitor, laptop, keyboard, bottle, cup, potted plant, lamp, cabinet, shelf, bed, dresser, painting, coat rack'
const SETUP = 'Run npm run setup:grounded-sam2 on the Scan server to install the worker dependencies and both checkpoints.'

function normalizedLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/gu, ' ')
}

export function maskRequestProblem(payload: Record<string, unknown>): string | null {
  if (Object.keys(payload).some(k => !['prompt', 'maxFrames', 'threshold', 'source', 'requestedAt', 'engine', 'bioclip', 'preferForward', 'focusLabels', 'species'].includes(k))) {
    return 'grounded-sam2 accepts prompt, maxFrames, threshold, engine, bioclip, species, focusLabels and preferForward.'
  }
  const { prompt, maxFrames, threshold, engine, bioclip, preferForward, species, focusLabels } = payload
  if (engine !== undefined && !isMaskEngine(engine)) return 'Unsupported mask engine.'
  if (engine === 'megadetector-sam2' && prompt !== undefined && prompt !== 'animal') return 'MegaDetector accepts animal sightings only. Omit the prompt.'
  if (engine === 'room-crosscheck' && prompt !== undefined) return 'Indoor cross-check uses common room labels. Omit the prompt.'
  if (bioclip !== undefined && typeof bioclip !== 'boolean') return 'bioclip must be a boolean.'
  if (species !== undefined && typeof species !== 'boolean') return 'species must be a boolean.'
  if (species && !bioclip) return 'Species comparisons require BioCLIP.'
  if (preferForward !== undefined && typeof preferForward !== 'boolean') return 'preferForward must be a boolean.'
  if (preferForward && engine !== undefined && engine !== 'grounded-sam2') return 'Only Grounded SAM 2 supports forward views.'
  if (prompt !== undefined) {
    if (typeof prompt !== 'string' || prompt.length > 200 || /[\u0000-\u001f\u007f]/.test(prompt)) {
      return 'prompt must be a single line of up to 200 characters.'
    }
    const phrases = prompt.split(/[.,;]+/).map(x => x.trim()).filter(Boolean)
    if (!phrases.length || phrases.length > 16 || phrases.some(x => !/[\p{L}\p{N}]/u.test(x))) {
      return 'Use 1 to 16 short object names separated by commas.'
    }
  }
  if (focusLabels !== undefined) {
    if ((engine ?? 'grounded-sam2') !== 'grounded-sam2' || typeof prompt !== 'string' ||
        typeof focusLabels !== 'string' || focusLabels.length > 201 || /[\u0000-\u001f\u007f]/.test(focusLabels)) {
      return 'Choose one or two focus labels for Grounded SAM 2.'
    }
    const allowed = new Set(prompt.split(/[.,;]+/).map(normalizedLabel).filter(Boolean))
    const selected = focusLabels.split(',').map(normalizedLabel)
    if (allowed.size < 2 || selected.length > 2 || new Set(selected).size !== selected.length || selected.some(label => !allowed.has(label))) {
      return 'Choose distinct focus labels from the current multi-label prompt.'
    }
  }
  if (maxFrames !== undefined && (typeof maxFrames !== 'number' || !Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 16)) {
    return 'maxFrames must be an integer from 1 to 16.'
  }
  if (threshold !== undefined && (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0.1 || threshold > 1)) {
    return 'threshold must be a number from 0.1 to 1.'
  }
  return null
}

// The camera looks down local -Z. Its vertical component in world coordinates
// distinguishes a view across the room from a steep floor or ceiling shot.
function forwardView(pose: unknown): boolean | null {
  const { position: p, rotation: q } = (pose ?? {}) as { position?: Record<string, number>; rotation?: Record<string, number> }
  if (!p || !q || ![p.x, p.y, p.z, q.x, q.y, q.z, q.w].every(Number.isFinite)) return null
  const { x, y, z, w } = q
  const norm = Math.hypot(x, y, z, w)
  // Match the pose validity check in scripts/mask_geometry.py.
  if (norm < 0.99 || norm > 1.01) return null
  const vertical = 2 * (w * x - y * z) / (norm * norm)
  return vertical > -0.65 && vertical < 0.50
}

/** Read only pose evidence. Never take a worker path or capture order from the log. */
async function forwardFrames(sessionDir: string, files: string[]): Promise<Set<string> | null> {
  const path = sessionDir + '/keyframes.jsonl'
  try {
    const stat = await fs.lstat(path)
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null
    const unseen = new Set(files)
    const forward = new Set<string>()
    for (const line of (await fs.readFile(path, 'utf8')).split(/\r?\n/)) {
      if (!line.trim()) continue
      const row = JSON.parse(line)
      if (!unseen.delete(row.file)) return null
      const across = forwardView(row.pose)
      if (across === null) return null
      if (across) forward.add(row.file)
    }
    return unseen.size ? null : forward
  } catch {
    return null
  }
}

/** Only this offline mask job changes its picks. The session remains intact for geometry workers. */
export async function maskKeyframes(sessionDir: string, limit: number, preferForward: boolean) {
  const files = await sessionKeyframes(sessionDir, preferForward ? Infinity : limit)
  if (!preferForward || files.length <= limit) return { frames: files, sampling: 'even' }
  const forward = await forwardFrames(sessionDir, files)
  if (!forward?.size) return { frames: sampleEvenly(files, limit), sampling: 'even' }
  const across = files.filter(file => forward.has(file))
  if (across.length >= limit) return { frames: sampleEvenly(across, limit), sampling: 'forward' }
  const rest = sampleEvenly(files.filter(file => !forward.has(file)), limit - across.length)
  const chosen = new Set([...across, ...rest])
  return { frames: files.filter(file => chosen.has(file)), sampling: 'forward' }
}

type Result = { status: 'skipped'; remediation: string } |
  { status: 'ok'; frames: number; instances: number; nearFullFrame: number; objects: number; suggestions: number;
    focused?: number; speciesShortlists?: number; engine: string; device: string; bytes: number;
    attention?: import('./compute/view_priority.ts').Attention; sampling?: string; remoteFrames?: number; medianFrameMs?: number }

/** The job pump serializes these runs. The session owns the last complete result, including an honest zero. */
export async function runGroundedSam2(sessionDir: string, payload: Record<string, unknown> = {}, signal?: AbortSignal, scanId?: string, strictAuth = false): Promise<Result> {
  const problem = maskRequestProblem(payload)
  if (problem) throw new Error(problem)
  let { frames, sampling } = await maskKeyframes(sessionDir, Number(payload.maxFrames ?? 8), payload.preferForward === true)
  if (!frames.length) return { status: 'skipped', remediation: 'Capture with Camera frames enabled and run again.' }
  const engine = String(payload.engine ?? 'grounded-sam2')
  const focus = typeof payload.focusLabels === 'string' ? payload.focusLabels.split(',').map(normalizedLabel) : []
  // The durable world job still owns every selected frame. The worker only
  // alters execution order and restores capture order before the single lift.
  const prioritize = !!scanId && !!focus.length && process.env.SCAN_MASK_FOCUS_PRIORITY !== '0'
  const recover = !!scanId && !!focus.length && !payload.bioclip && process.env.SCAN_MASK_FOCUS_RECOVERY === '1'
  const coco = isCocoEngine(engine)
  const onnx = isOnnxEngine(engine)
  const cross = engine === 'room-crosscheck'
  const wildlife = engine === 'megadetector-sam2'
  const name = maskEngineName(engine)
  const setup = wildlife ? 'Run npm run setup:megadetector' + (payload.bioclip ? ' and npm run setup:scan-tags' : '') + ' on the Scan server.'
    : onnx && engine !== 'libreyolo26-seg' ? 'Install ONNX Runtime in the scan-tags environment and stage a licensed ' + name +
      ' export with scripts/yolo_masks.py on the Scan server.' + (payload.bioclip ? ' Install BioCLIP with setup:scan-tags.' : '')
    : coco || cross || onnx ? 'Run npm run setup:mask-engine -- ' + engine + (payload.bioclip ? ' and npm run setup:scan-tags' : '') + ' on the Scan server.'
    : payload.bioclip ? 'Run npm run setup:scan-tags on the Scan server.' : SETUP
  const python = await locateTool(runnerToolLookup(coco || onnx ? 'scan-tags-python' : 'grounded-sam2-python'))
  if (!python.found || !python.path) return { status: 'skipped', remediation: setup }
  const rf = cross ? await locateTool(runnerToolLookup('scan-tags-python')) : null
  if (cross && (!rf?.found || !rf.path)) return { status: 'skipped', remediation: setup }
  const temp = sessionDir + '/.' + randomUUID() + '.tmp'
  const evidence = temp + '.rf'
  const budget = budgetFromEnv('GROUNDED_SAM2_TIMEOUT_MS', 15 * 60_000)
  const deadline = performance.now() + budget
  const pool = poolMasks(strictAuth, engine, payload)
  let remoteFrames = 0
  let attention: import('./compute/view_priority.ts').Attention | undefined
  try {
    if (pool || (cross && !payload.bioclip)) {
      const timeout = AbortSignal.timeout(budget)
      const stop = signal ? AbortSignal.any([timeout, signal]) : timeout
      try {
        const batch = await runMaskBatches({
          dir: sessionDir, engine, scanId, frames, limit: Number(payload.maxFrames ?? 8),
          threshold: Number(payload.threshold ?? 0.3), python: python.path, fixedPython: rf?.path || python.path,
          prompt: DEFAULT_PROMPT, signal: stop, dest: temp, pool,
        })
        frames = batch.frames
        sampling = batch.sampling
        remoteFrames = batch.remoteFrames
        attention = batch.attention
      } catch (error) {
        if (error instanceof MaskSetupNeeded) return { status: 'skipped', remediation: setup }
        throw error
      }
    } else {
      // Separate Transformers runtimes. Both passes share the same frame list, cancellation and deadline.
      const stages = rf?.path ? [{ path: rf.path, first: true }] : []
      stages.push({ path: python.path, first: false })
      for (const { path, first } of stages) {
        const args = [
          WORKER, '--session-dir', sessionDir, '--out', first ? evidence : temp,
          ...(scanId ? ['--scan-id=' + scanId] : []), ...(payload.bioclip && !first ? ['--bioclip'] : []),
          ...(payload.species && !first ? ['--species'] : []), ...focus.map(name => '--focus=' + name),
          ...(prioritize ? ['--prioritize-focus'] : []),
          ...(recover ? ['--recover-focus'] : []),
          ...(first ? ['--evidence-only'] : cross ? ['--rf-evidence', evidence] : []),
          '--engine', first ? 'rf-detr-seg-small' : engine,
          '--prompt=' + (first ? '' : String(payload.prompt ?? (wildlife ? 'animal' : coco || onnx ? '' : DEFAULT_PROMPT))),
          '--threshold', String(payload.threshold ?? 0.3),
          '--device', onnx ? process.env.SCAN_YOLO_DEVICE || 'auto' : ((first || coco) && process.env.SCAN_TAGS_DEVICE) || process.env.GROUNDED_SAM2_DEVICE || 'auto',
          ...frames.flatMap(name => ['--frame', name]),
        ]
        signal?.throwIfAborted()
        const remaining = Math.ceil(deadline - performance.now())
        if (remaining <= 0) throw new Error(name + ' timed out between mask passes')
        const out = await runWithDeadline(path, {
          ...REPO_WORKER, args, stdout: 'piped', stderr: 'piped',
          env: { HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' },
        }, remaining, KILL_GRACE_MS, signal)
        if (out.timeoutReason) throw new Error(name + ' ' + out.timeoutReason)
        if (out.code === 78) return { status: 'skipped', remediation: setup }
        if (out.code !== 0) {
          const detail = new TextDecoder().decode(out.stderr).trim().split('\n').at(-1)?.slice(0, 300)
          throw new Error(name + ' failed. ' + (detail || 'Worker exited ' + out.code))
        }
      }
    }
    const stat = await fs.lstat(temp)
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('Invalid Grounded SAM 2 output size.')
    const data = JSON.parse(await fs.readFile(temp, 'utf8'))
    if (data?.schemaVersion !== 1 || data.engine !== engine || typeof data.device !== 'string' || !Array.isArray(data.frames) ||
        data.frames.length !== frames.length) throw new Error('Incomplete Grounded SAM 2 result.')
    if (!Array.isArray(data.objects) || data.objects.length > 192 || (scanId && data.scanId !== scanId)) {
      throw new Error('Invalid scan tag result.')
    }
    if (focus.length && JSON.stringify(data.focusLabels) !== JSON.stringify(focus)) throw new Error('Missing focused pass.')
    let focused = 0
    let ranked = 0
    let suggestions = 0
    let instances = 0
    let nearFullFrame = 0
    for (const [i, frame] of data.frames.entries()) {
      if (frame?.file !== frames[i] || !/^[a-f0-9]{64}$/.test(frame.sha256) || !Array.isArray(frame.instances) ||
          frame.instances.length > 12 || !frame.instances.every((item: Record<string, unknown>) =>
            (!cross || item?.maskSource === 'grounded-sam2' || item?.maskSource === 'rf-detr-seg-small') &&
            validInstance(item, onnx || coco || (cross && item.maskSource === 'rf-detr-seg-small')) && (!wildlife || item.label === 'animal'))) throw new Error('Invalid frame or instance mask.')
      suggestions += frame.instances.filter((m: { biology?: unknown }) => m.biology).length
      for (const item of frame.instances) {
        if (item.focusLabel !== undefined) {
          if (!focus.includes(item.focusLabel) || item.label !== item.focusLabel) throw new Error('Unexpected focused label.')
          focused++
        }
        if (item.species !== undefined) {
          if (!payload.species || item.species?.status !== 'unconfirmed') throw new Error('Unexpected species result.')
          ranked++
        }
      }
      instances += frame.instances.length
      for (const mask of frame.instances) if (mask.review?.includes('near-full-frame')) nearFullFrame++
    }
    let bytes = stat.size
    if (scanId && !wildlife && process.env.SCAN_MASK_SURFACE_ASSOCIATION === '1' &&
        await retainMaskSeeds(sessionDir + '/' + GROUNDED_MASKS, data)) {
      const encoded = JSON.stringify(data)
      bytes = Buffer.byteLength(encoded)
      if (bytes > 32 << 20) throw new Error('Invalid Grounded SAM 2 output size.')
      await fs.writeFile(temp, encoded)
    }
    signal?.throwIfAborted()
    await replaceFile(temp, sessionDir + '/' + (wildlife ? WILDLIFE_MASKS : GROUNDED_MASKS))
    return { status: 'ok', frames: frames.length, instances, nearFullFrame, objects: data.objects.length, suggestions, engine: data.engine, device: data.device, bytes,
      ...(focus.length ? { focused } : {}), ...(payload.species ? { speciesShortlists: ranked } : {}),
      medianFrameMs: medianMaskFrameMs(data.frames), ...(payload.preferForward || cross || attention ? { sampling } : {}), ...(pool ? { remoteFrames } : {}), ...(attention ? { attention } : {}) }
  } finally {
    await Promise.all([fs.rm(temp, { force: true }), cross && fs.rm(evidence, { force: true })])
  }
}

function validInstance(item: Record<string, unknown>, fixedMasks: boolean): boolean {
  return typeof item?.label === 'string' && typeof item.maskPng === 'string' && item.maskPng.startsWith('iVBORw0KGgo') &&
    typeof item.areaPx === 'number' && item.areaPx > 0 && Array.isArray(item.bboxPx) && item.bboxPx.length === 4 &&
    item.bboxPx.every(Number.isInteger) && Number.isFinite(item.detectorScore) && (fixedMasks ? item.predictedIoU === null : Number.isFinite(item.predictedIoU))
}
