/** Prompted, possibly overlapping instances. Kept separate from panoptic-scan's wall/floor/thing labels. */
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { locateTool, runnerToolLookup } from './exec_probe.ts'
import { sessionKeyframes } from './panoptic/panoptic_scan.ts'
import { REPO_ROOT } from './repo-root.ts'
import { budgetFromEnv, KILL_GRACE_MS, runWithDeadline } from './run_with_deadline.ts'
import { REPO_WORKER } from './subprocess.ts'

export const GROUNDED_MASKS = 'grounded-sam2.json'
export const WILDLIFE_MASKS = 'megadetector-sam2.json'
export function maskEngineName(engine: unknown) {
  if (engine === 'megadetector-sam2') return 'MegaDetector + SAM 2'
  return engine === 'rf-detr-seg-nano' ? 'RF-DETR-Seg Nano' : 'Grounded SAM 2'
}
const WORKER = fileURLToPath(new URL('scripts/grounded_sam2_worker.py', REPO_ROOT))
// NanoDet's live COCO vocabulary omits storage and lighting. Include them on
// the offline mask pass without lowering the confidence floor of the live detector.
export const DEFAULT_PROMPT = 'chair, table, sofa, monitor, laptop, keyboard, bottle, cup, potted plant, lamp, cabinet, shelf, bed, dresser, painting'
const SETUP = 'Run npm run setup:grounded-sam2 on the Scan server to install the worker dependencies and both checkpoints.'

export function maskRequestProblem(payload: Record<string, unknown>): string | null {
  if (Object.keys(payload).some(k => !['prompt', 'maxFrames', 'threshold', 'source', 'requestedAt', 'engine', 'bioclip'].includes(k))) {
    return 'grounded-sam2 accepts prompt, maxFrames, threshold, engine and bioclip.'
  }
  const { prompt, maxFrames, threshold, engine, bioclip } = payload
  if (engine !== undefined && engine !== 'grounded-sam2' && engine !== 'rf-detr-seg-nano' && engine !== 'megadetector-sam2') return 'Unsupported mask engine.'
  if (engine === 'megadetector-sam2' && prompt !== undefined && prompt !== 'animal') return 'MegaDetector accepts animal sightings only. Omit the prompt.'
  if (bioclip !== undefined && typeof bioclip !== 'boolean') return 'bioclip must be a boolean.'
  if (prompt !== undefined) {
    if (typeof prompt !== 'string' || prompt.length > 200 || /[\u0000-\u001f\u007f]/.test(prompt)) {
      return 'prompt must be a single line of up to 200 characters.'
    }
    const phrases = prompt.split(/[.,;]+/).map(x => x.trim()).filter(Boolean)
    if (!phrases.length || phrases.length > 16 || phrases.some(x => !/[\p{L}\p{N}]/u.test(x))) {
      return 'Use 1 to 16 short object names separated by commas.'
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

type Result = { status: 'skipped'; remediation: string } |
  { status: 'ok'; frames: number; instances: number; nearFullFrame: number; objects: number; suggestions: number; engine: string; device: string; bytes: number }

/** The job pump serializes these runs. The session owns the last complete result, including an honest zero. */
export async function runGroundedSam2(sessionDir: string, payload: Record<string, unknown> = {}, signal?: AbortSignal, scanId?: string): Promise<Result> {
  const problem = maskRequestProblem(payload)
  if (problem) throw new Error(problem)
  const frames = await sessionKeyframes(sessionDir, Number(payload.maxFrames ?? 8))
  if (!frames.length) return { status: 'skipped', remediation: 'Capture with Camera frames enabled and run again.' }
  const engine = String(payload.engine ?? 'grounded-sam2')
  const rf = engine === 'rf-detr-seg-nano'
  const wildlife = engine === 'megadetector-sam2'
  const name = maskEngineName(engine)
  const setup = wildlife ? 'Run npm run setup:megadetector' + (payload.bioclip ? ' and npm run setup:scan-tags' : '') + ' on the Scan server.'
    : rf || payload.bioclip ? 'Run npm run setup:scan-tags on the Scan server.' : SETUP
  const python = await locateTool(runnerToolLookup(rf ? 'scan-tags-python' : 'grounded-sam2-python'))
  if (!python.found || !python.path) return { status: 'skipped', remediation: setup }
  const temp = sessionDir + '/.' + randomUUID() + '.tmp'
  try {
    const args = [
      WORKER, '--session-dir', sessionDir, '--out', temp,
      ...(scanId ? ['--scan-id=' + scanId] : []), ...(payload.bioclip ? ['--bioclip'] : []),
      '--engine', engine,
      '--prompt=' + String(payload.prompt ?? (wildlife ? 'animal' : rf ? '' : DEFAULT_PROMPT)), '--threshold', String(payload.threshold ?? 0.3),
      '--device', process.env.GROUNDED_SAM2_DEVICE || 'auto',
      ...frames.flatMap(name => ['--frame', name]),
    ]
    const out = await runWithDeadline(python.path, {
      ...REPO_WORKER, args, stdout: 'piped', stderr: 'piped',
      env: { HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' },
    }, budgetFromEnv('GROUNDED_SAM2_TIMEOUT_MS', 15 * 60_000), KILL_GRACE_MS, signal)
    if (out.timeoutReason) throw new Error(name + ' ' + out.timeoutReason)
    if (out.code === 78) return { status: 'skipped', remediation: setup }
    if (out.code !== 0) {
      const detail = new TextDecoder().decode(out.stderr).trim().split('\n').at(-1)?.slice(0, 300)
      throw new Error(name + ' failed. ' + (detail || 'Worker exited ' + out.code))
    }
    const stat = await fs.lstat(temp)
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('Invalid Grounded SAM 2 output size.')
    const data = JSON.parse(await fs.readFile(temp, 'utf8'))
    if (data?.schemaVersion !== 1 || data.engine !== engine || typeof data.device !== 'string' || !Array.isArray(data.frames) ||
        data.frames.length !== frames.length) throw new Error('Incomplete Grounded SAM 2 result.')
    if (!Array.isArray(data.objects) || data.objects.length > 192 || (scanId && data.scanId !== scanId)) {
      throw new Error('Invalid scan tag result.')
    }
    let suggestions = 0
    let instances = 0
    let nearFullFrame = 0
    for (const [i, frame] of data.frames.entries()) {
      if (frame?.file !== frames[i] || !/^[a-f0-9]{64}$/.test(frame.sha256) || !Array.isArray(frame.instances) ||
          frame.instances.length > 12 || !frame.instances.every((item: Record<string, unknown>) =>
            validInstance(item, rf) && (!wildlife || item.label === 'animal'))) throw new Error('Invalid frame or instance mask.')
      suggestions += frame.instances.filter((m: { biology?: unknown }) => m.biology).length
      instances += frame.instances.length
      for (const mask of frame.instances) if (mask.review?.includes('near-full-frame')) nearFullFrame++
    }
    signal?.throwIfAborted()
    await fs.rename(temp, sessionDir + '/' + (wildlife ? WILDLIFE_MASKS : GROUNDED_MASKS))
    return { status: 'ok', frames: frames.length, instances, nearFullFrame, objects: data.objects.length, suggestions, engine: data.engine, device: data.device, bytes: stat.size }
  } finally {
    await fs.rm(temp, { force: true })
  }
}

function validInstance(item: Record<string, unknown>, rf: boolean): boolean {
  return typeof item?.label === 'string' && typeof item.maskPng === 'string' && item.maskPng.startsWith('iVBORw0KGgo') &&
    typeof item.areaPx === 'number' && item.areaPx > 0 && Array.isArray(item.bboxPx) && item.bboxPx.length === 4 &&
    item.bboxPx.every(Number.isInteger) && Number.isFinite(item.detectorScore) && (rf ? item.predictedIoU === null : Number.isFinite(item.predictedIoU))
}
