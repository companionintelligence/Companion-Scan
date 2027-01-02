/** One private, disposable worker per review. No images or reports are written to the scan. */
import { fileURLToPath } from 'node:url'
import { spawnCommand } from './subprocess.ts'
import { parseJsonObject } from './world/patch_validate.ts'
import { readTextCapped } from './wp-a-body.ts'

const script = fileURLToPath(new URL('../scripts/photo_review/review.py', import.meta.url))
const MAX_INPUT = 20 * 1024 * 1024
const MAX_OUTPUT = 7 * 1024 * 1024

type ReviewResult =
  | { report: Record<string, unknown> }
  | { status: 400 | 413 | 503 | 504; error: string }

async function readReport(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > MAX_OUTPUT) throw Error('Oversized report')
    chunks.push(chunk)
  }
  return parseJsonObject(Buffer.concat(chunks).toString('utf8'))
}

export async function reviewPhotos(request: Request): Promise<ReviewResult> {
  const invalid = { status: 400, error: 'Send one to four valid photo and render pairs with camera intrinsics.' } as const
  const unavailable = { status: 503, error: 'Photo review unavailable. Check Python, NumPy and OpenCV on the scan server.' } as const
  const text = await readTextCapped(request, MAX_INPUT)
  if (text === null) return { status: 413, error: 'Choose fewer or smaller photos. The request limit is 20 MiB.' }
  const body = parseJsonObject(text)
  if (!body || Object.keys(body).length !== 1 || !Array.isArray(body.views) || body.views.length < 1 || body.views.length > 4) return invalid
  const timeout = AbortSignal.timeout(35_000)
  const signal = AbortSignal.any([request.signal, timeout])
  try {
    signal.throwIfAborted()
    const child = await spawnCommand(process.env.SCAN_PHOTO_REVIEW_PYTHON || 'python3', {
      args: ['-B', script],
      processGroup: true,
      clearEnv: true,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PYTHONNOUSERSITE: '1',
        OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1',
      },
      stdin: 'piped', stdout: 'piped', stderr: 'null',
    })
    const stop = () => child.kill('SIGKILL')
    signal.addEventListener('abort', stop, { once: true })
    try {
      signal.throwIfAborted()
      const writer = child.stdin.getWriter()
      const [status, report] = await Promise.all([
        child.status, readReport(child.stdout), writer.write(Buffer.from(text)).then(() => writer.close()),
      ])
      signal.throwIfAborted()
      if (status.code === 2) return invalid
      if (!status.success || !report || typeof report.revision !== 'string' || !/^[a-f0-9]{64}$/.test(report.revision) ||
          !Array.isArray(report.views) || report.views.length !== body.views.length || !Array.isArray(report.issues)) {
        return unavailable
      }
      return { report }
    } catch (error) {
      stop()
      await child.status.catch(() => {})
      throw error
    } finally {
      signal.removeEventListener('abort', stop)
    }
  } catch {
    if (timeout.aborted) return { status: 504, error: 'Photo review timed out. Try fewer photos.' }
    return unavailable
  }
}
