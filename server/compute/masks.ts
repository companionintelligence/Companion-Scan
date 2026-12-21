/** The private peer sees selected JPEGs and a fixed model ID. The coordinator
 * owns both sampling passes, depth, validation and the one final 3D lift. */
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dispatch } from './pool.ts'
import { REPO_ROOT } from '../repo-root.ts'
import { indoorSamples, pooledMaskSample } from '../indoor_sampling.ts'
import { REPO_WORKER } from '../subprocess.ts'
import { KILL_GRACE_MS, runWithDeadline } from '../run_with_deadline.ts'
import { isCocoEngine } from '../../src/shared/mask-engines.ts'

export function poolMasks(strict: boolean, engine: string, payload: Record<string, unknown>) {
  return strict && process.env.SCAN_MASK_POOL === '1' && !!process.env.SCAN_COMPUTE_DIR &&
    (isCocoEngine(engine) || engine === 'room-crosscheck') && !payload.prompt && !payload.bioclip
}

const segment = fileURLToPath(new URL('scripts/grounded_sam2_worker.py', REPO_ROOT))
const fuse = fileURLToPath(new URL('scripts/fuse_masks.py', REPO_ROOT))
export class MaskSetupNeeded extends Error {}

interface Job {
  dir: string; engine: string; threshold: number; scanId?: string; limit: number
  fixedPython: string; python: string; prompt: string; dest: string
  signal: AbortSignal; pool: boolean; frames: string[]
}

export async function runMaskBatches(job: Job) {
  const { dir, engine, threshold, scanId, python, fixedPython, signal } = job
  const cross = engine === 'room-crosscheck'
  const fixed = cross ? 'rf-detr-seg-small' : engine
  const scratch = await fs.mkdtemp(join(tmpdir(), 'scan-masks-'))
  let anchors: string[] = []
  const preview = join(scratch, 'anchors.json')
  let remoteFrames = 0
  const common = ['--session-dir', dir, '--threshold', String(threshold)]
  const files = (names: string[]) => names.flatMap(name => ['--frame', name])

  async function run(bin: string, args: string[]) {
    signal.throwIfAborted()
    const out = await runWithDeadline(bin, {
      ...REPO_WORKER, args, stdout: 'piped', stderr: 'piped',
      env: { HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' },
    }, 15 * 60_000, KILL_GRACE_MS, signal)
    signal.throwIfAborted()
    if (out.code === 78) throw new MaskSetupNeeded()
    if (out.timeoutReason || out.code !== 0) {
      console.warn('[masks]', new TextDecoder().decode(out.stderr).trim().split('\n').at(-1)?.slice(0, 200))
      throw Error('Mask inference or evidence verification failed.')
    }
  }

  async function batch(names: string[], first: boolean) {
    const next = names.filter(f => !anchors.includes(f))
    const work = await fs.mkdtemp(join(scratch, 'batch-'))
    const sam = join(work, 'sam.json')
    const local = join(work, 'local.json')
    const dest = first ? preview : job.dest
    const model = (id: string, out: string, device: string, prompt = '') =>
      [segment, ...common, '--engine', id, '--raw-masks', '--prompt=' + prompt,
        '--device', device, '--out', out, ...files(next)]
    const stop = new AbortController()
    const request = AbortSignal.any([signal, stop.signal])
    async function remote() {
      if (!job.pool) return null
      try {
        return await dispatch('masks', { engine: fixed, threshold },
          next.map(name => ({ name, path: join(dir, name) })), work, request)
      } catch {
        // SAM may still be running on abort. Join both branches before throwing.
        if (!request.aborted) console.warn('[compute] mask pool unavailable')
        return null
      }
    }
    // Never launch a second local model while SAM is resident on the same GPU.
    const peer = remote()
    try {
      if (cross) await run(python, model('grounded-sam2', sam, process.env.GROUNDED_SAM2_DEVICE || 'auto', job.prompt))
    } catch (error) {
      stop.abort()
      await peer
      throw error
    }
    const reply = await peer
    signal.throwIfAborted()
    const verify = (path: string) => run(python, [fuse, ...common, '--engine', engine, '--fixed', path,
      '--out', dest, ...(cross ? ['--sam', sam] : []), ...(scanId ? ['--scan-id=' + scanId] : []),
      ...(first ? ['--preview'] : anchors.length ? ['--anchors', preview] : []), ...files(names)])
    if (reply) {
      try {
        await verify(join(work, 'masks.json'))
        reply.accepted()
        remoteFrames += next.length
        return dest
      } catch {
        signal.throwIfAborted()
        console.warn('[compute] mask evidence rejected, retrying locally')
      }
    }
    await run(fixedPython, model(fixed, local, process.env.SCAN_TAGS_DEVICE || process.env.GROUNDED_SAM2_DEVICE || 'auto'))
    await verify(local)
    return dest
  }

  try {
    const selection = cross ? await indoorSamples(dir, job.limit, python, signal, async names => {
      const path = await batch(names, true)
      anchors = names
      return path
    }, job.pool) : await pooledMaskSample(dir, job.limit, job.frames, signal)
    await batch(selection.frames, false)
    return { ...selection, remoteFrames }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true })
  }
}
