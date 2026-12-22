/**
 * A private Scan accelerator. Run in a dedicated directory under a user service,
 * with mutual TLS, a local Tailscale IPv4 address, and the configured tools.
 * No Hub, OIDC or storage credentials are needed. One job owns the device.
 */
import { TLSSocket } from 'node:tls'
import { createServer } from 'node:https'
import { join, resolve } from 'node:path'
import * as fs from 'node:fs/promises'
import { X509Certificate } from 'node:crypto'
import { runColmapPoses } from '../colmap/colmap_poses.ts'
import { brushEvaluation, SPLAT_HOLDOUT_EVERY } from '../splat/splat_holdout.ts'
import { checkBrushDetail } from '../splat/splat_detail.ts'
import { buildBrushArgs } from '../splat/splat_train.ts'
import { runWithDeadline, KILL_GRACE_MS } from '../run_with_deadline.ts'
import { preparePacket, receivePacket, type Packet } from './transfer.ts'
import { isCocoEngine } from '../../src/shared/mask-engines.ts'
import { REPO_WORKER } from '../subprocess.ts'
import { isIP } from 'node:net'
import { maskEnv, WarmMask } from './warm_mask.ts'

const warm = new WarmMask()

async function compute(root: string, packet: Packet, signal: AbortSignal) {
  const options = packet.options
  function integer(k: string, lo: number, hi: number) {
    const n = options[k]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < lo || n > hi) throw Error('Invalid setting')
    return n
  }
  if (packet.stage === 'masks') {
    const { engine, threshold } = options
    if (typeof engine !== 'string' || !isCocoEngine(engine) || typeof threshold !== 'number' ||
        !Number.isFinite(threshold) || threshold < 0.1 || threshold > 1 ||
        Object.keys(options).some(k => !['engine', 'threshold'].includes(k))) throw Error('Invalid mask settings')
    const path = join(root, 'masks.json')
    if (process.env.SCAN_WORKER_MASK_WARM === '1') {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
      const done = await warm.run(root, engine, packet.files.map(f => f.name), threshold, deadline)
      if (done) return preparePacket('masks', 'outputs', {}, [{ name: 'masks.json', path }])
      signal = deadline
      await fs.rm(path, { force: true })
      console.warn('[scan-worker] falling back to one-shot masks')
    }
    const result = await runWithDeadline(resolve('bin/mask-python'), {
      ...REPO_WORKER, stdout: 'piped', stderr: 'piped',
      env: maskEnv,
      args: [resolve('scripts/grounded_sam2_worker.py'), '--engine', engine, '--session-dir', root,
        '--out', path, '--prompt=', '--threshold', String(threshold), '--raw-masks',
        '--device', process.env.SCAN_TAGS_DEVICE || 'auto', ...packet.files.flatMap(f => ['--frame', f.name])],
    }, 90_000, KILL_GRACE_MS, signal)
    if (result.code !== 0 || result.timeoutReason) throw Error('Mask worker failed')
    return preparePacket('masks', 'outputs', {}, [{ name: 'masks.json', path }])
  }
  await warm.stop()
  signal.throwIfAborted()
  if (packet.stage === 'colmap') {
    const result = await runColmapPoses({
      sessionDir: root, colmapBin: resolve('bin/colmap'), signal, maxImageSize: integer('maxImageSize', 128, 8192),
      featureType: 'SIFT', matcherType: 'SIFT',
    })
    if (result.status !== 'ok' || !result.modelDir || !result.manifest.matching) throw Error('Solve failed')
    const dir = result.modelDir
    return preparePacket('colmap', 'outputs', { matching: result.manifest.matching },
      ['cameras.bin', 'images.bin', 'points3D.bin'].map((name) => ({ name, path: join(dir, name) })))
  }

  const names = new Set(packet.files.map((f) => f.name))
  const transforms = JSON.parse(await fs.readFile(join(root, 'transforms.json'), 'utf8'))
  // Brush must read only the exact frames and optional seed that arrived with this request.
  if (transforms.camera_model !== 'PERSPECTIVE' || !Array.isArray(transforms.frames) || !transforms.frames.length ||
      transforms.frames.length > 2000 || (transforms.ply_file_path !== undefined &&
        (transforms.ply_file_path !== 'sparse_pc.ply' || !names.has('sparse_pc.ply')))) throw Error('Invalid dataset')
  const frames = transforms.frames.map((f: Record<string, unknown>) => {
    const { file_path, transform_matrix, fl_x, fl_y, cx, cy, w, h } = f
    if (typeof file_path !== 'string' || !file_path.startsWith('images/') || !names.has(file_path) ||
        ![fl_x, fl_y, cx, cy, w, h].every(Number.isFinite) || !Array.isArray(transform_matrix) ||
        transform_matrix.length !== 4 || !transform_matrix.every((row) =>
          Array.isArray(row) && row.length === 4 && row.every(Number.isFinite))) throw Error('Invalid frame')
    return { file_path, transform_matrix, fl_x, fl_y, cx, cy, w, h }
  })
  await fs.writeFile(join(root, 'transforms.json'), JSON.stringify({
    frames, camera_model: 'PERSPECTIVE', ply_file_path: transforms.ply_file_path,
  }))
  const out = join(root, 'exports')
  await fs.mkdir(out)
  const brushBin = resolve('bin/brush-cli')
  const trainIters = integer('trainIters', 1, 100000)
  const evalHoldout = options.evalHoldout === true && frames.length >= SPLAT_HOLDOUT_EVERY
  const maxResolution = integer('maxResolution', 64, 4096)
  const args = buildBrushArgs(root, out, {
    evalHoldout, evalFrames: frames.length,
    brushBin, device: '', trainIters, shDegree: integer('shDegree', 0, 4),
    maxResolution, maxSplats: integer('maxSplats', 1, 5000000),
    evalEvery: evalHoldout ? trainIters : integer('evalEvery', 1, 100000),
  })
  const result = await runWithDeadline(brushBin, {
    args, stdout: evalHoldout ? 'piped' : 'null', stderr: 'null',
    ...(evalHoldout ? { env: { RUST_LOG: 'brush_cli=info' } } : {}),
  },
    3 * 3600_000, KILL_GRACE_MS, signal)
  if (result.code !== 0 || result.timeoutReason) throw Error('Trainer failed')
  const name = 'splat_' + trainIters + '.ply'
  const scores = evalHoldout ? brushEvaluation(new TextDecoder().decode(result.stdout), trainIters) : null
  const detail = scores ? await checkBrushDetail(root, out, trainIters, frames.length, maxResolution, signal) : undefined
  return preparePacket('brush', 'outputs', scores ? { evaluation: { ...scores, detail } } : {}, [{ name, path: join(out, name) }])
}

// A drain marker lets an operator retire a peer without cancelling an active fit.
// On Linux with AMD GPUs, also defer training while the GPU is already saturated.
async function available(stage: string | string[] | undefined) {
  if (await fs.stat('DRAIN').then(() => true, () => false)) return false
  const disk = await fs.statfs('jobs')
  if (disk.bavail * disk.bsize < 16 * 1024 ** 3) return false
  if (stage === 'masks' && process.env.SCAN_WORKER_MASKS !== '1') return false
  if (stage === 'brush' || stage === 'masks') {
    for (const name of await fs.readdir('/sys/class/drm').catch(() => [])) {
      if (!/^card[0-9]+$/.test(name)) continue
      const busy = await fs.readFile('/sys/class/drm/' + name + '/device/gpu_busy_percent', 'utf8').catch(() => '')
      if (Number(busy) >= 85) return false
    }
  }
  return true
}

async function run() {
  const ip = process.env.SCAN_WORKER_IP ?? ''
  const port = Number(process.env.SCAN_WORKER_PORT ?? 18761)
  const block = Number(ip.split('.')[1])
  if (isIP(ip) !== 4 || !ip.startsWith('100.') || block < 64 || block > 127) throw Error('Set a Tailscale IPv4 address')
  if (process.env.SCAN_COMPUTE_DIR) throw Error('Worker cannot delegate jobs')
  const coordinator = await fs.readFile('coordinator.crt')
  const expected = new X509Certificate(coordinator).raw
  const jobs = resolve('jobs')
  await fs.mkdir(jobs, { recursive: true, mode: 0o700 })
  let busy = false
  const server = createServer({
    ca: coordinator, key: await fs.readFile('tls/peer.key'), cert: await fs.readFile('tls/peer.crt'),
    requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3',
  }, async (req, res) => {
    if (!(req.socket instanceof TLSSocket) || !req.socket.authorized || !req.socket.getPeerCertificate().raw?.equals(expected)) {
      res.writeHead(403).end()
      return
    }
    if (busy) { res.writeHead(503).end(); return }
    if (req.method === 'GET' && req.url === '/ready') {
      const capacity = await available(req.headers['x-scan-stage']).catch(() => false)
      res.writeHead(!busy && capacity ? 204 : 503).end()
      return
    }
    if (req.method !== 'POST' || (req.url !== '/colmap' && req.url !== '/brush' && req.url !== '/masks')) { res.writeHead(404).end(); return }
    const stage = req.url === '/masks' ? 'masks' : req.url === '/colmap' ? 'colmap' : 'brush'
    busy = true
    const started = Date.now()
    const control = new AbortController()
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(stage === 'masks' ? 120_000 : 3 * 3600_000)])
    res.once('close', () => { if (!res.writableFinished) control.abort() })
    let root: string | undefined
    let phase = 'receive'
    try {
      if (!await available(stage)) { res.writeHead(503).end(); return }
      root = await fs.mkdtemp(join(jobs, 'sess-'))
      // The Scan runner accepts lower-case session IDs only.
      const work = join(root, 'sess-worker')
      await fs.mkdir(work, { mode: 0o700 })
      const input = await receivePacket(req, work, stage, 'inputs', signal)
      phase = 'run'
      const answer = await compute(work, input, signal)
      phase = 'return'
      signal.throwIfAborted()
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': answer.length })
      await answer.send(res, signal)
      console.log('[scan-worker]', stage, 'ok', input.files.length, 'files', Date.now() - started, 'ms')
    } catch {
      console.warn('[scan-worker]', stage, 'failed during', phase, signal.aborted ? 'cancelled' : '')
      if (!res.headersSent) res.writeHead(500).end()
      else res.destroy()
    } finally {
      try { if (root) await fs.rm(root, { recursive: true, force: true }) }
      catch { console.error('[scan-worker] temporary data cleanup failed'); process.exitCode = 1; server.close() }
      busy = false
    }
  })
  server.requestTimeout = 10 * 60_000
  server.maxConnections = 8
  server.listen(port, ip, async () => {
    // Only the process that successfully bound the configured socket reclaims interrupted jobs.
    busy = true
    for (const name of await fs.readdir(jobs)) {
      if (/^sess-[a-zA-Z0-9]{6}$/.test(name)) await fs.rm(join(jobs, name), { recursive: true, force: true })
    }
    busy = false
    console.log('[scan-worker] ready')
  })
}
void run()
