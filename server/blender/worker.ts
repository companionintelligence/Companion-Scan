import { spawn } from 'node:child_process'
import { constants, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { zipSync } from 'fflate'
import { prepareExchange, restoreExchange, MAX_BYTES } from './carrier.ts'
import { proposeDimension } from './refine.ts'

export async function limitedFile(path: string, limit = MAX_BYTES) {
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw Error('Unexpected file size or type')
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw Error('File changed while reading')
      offset += bytesRead
    }
    if ((await handle.stat()).size !== bytes.length) throw Error('File changed while reading')
    return bytes
  } finally {
    await handle.close()
  }
}

const script = fileURLToPath(new URL('../../scripts/scan-blender.py', import.meta.url))
async function launch(binary: string, dir: string, editable: boolean, signal?: AbortSignal) {
  if (!isAbsolute(binary)) throw Error('Configure an absolute path to Blender 5')
  await fs.access(binary, constants.X_OK)
  if (!(await fs.stat(binary)).isFile()) throw Error('Configure a Blender 5 executable')
  const profile = join(dir, 'profile'),
    tmp = join(dir, 'tmp')
  await Promise.all([profile, tmp].map((p) => fs.mkdir(p, { mode: 0o700 })))
  const env: NodeJS.ProcessEnv = {
    PATH: '/usr/bin:/bin',
    HOME: profile,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    BLENDER_USER_RESOURCES: profile,
    BLENDER_USER_CONFIG: join(profile, 'config'),
    BLENDER_USER_SCRIPTS: join(profile, 'scripts'),
    BLENDER_USER_DATAFILES: join(profile, 'data'),
    OPENBLAS_NUM_THREADS: '1',
    VECLIB_MAXIMUM_THREADS: '1',
  }
  if (process.platform === 'win32')
    Object.assign(env, {
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: profile,
      APPDATA: profile,
      LOCALAPPDATA: profile,
    })
  signal?.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      binary,
      [
        '--background',
        '--factory-startup',
        '--disable-autoexec',
        '--offline-mode',
        '-t',
        '2',
        '--python-exit-code',
        '3',
        '--python',
        script,
        '--',
        editable ? 'editable' : 'verify',
      ],
      {
        env,
        cwd: dir,
        shell: false,
        stdio: ['pipe', 'ignore', 'ignore'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      },
    )
    // Keep the private pipe open until the parent exits. The bundled Blender
    // script uses the shared worker watchdog on POSIX.
    const cancel = () => {
      child.kill('SIGKILL')
    }
    const clock = setTimeout(cancel, 300_000)
    signal?.addEventListener('abort', cancel, { once: true })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(clock)
      signal?.removeEventListener('abort', cancel)
      if (code === 0 && !signal?.aborted) resolve()
      else reject(Error('Blender failed, timed out or was cancelled'))
    })
  })
}

export type JobOptions = {
  binary?: string
  returned?: Uint8Array
  measurement?: unknown
  editable?: boolean
  signal?: AbortSignal
}
export async function blenderJob(source: Uint8Array, options: JobOptions) {
  const { measurement, signal, editable = true } = options
  signal?.throwIfAborted()
  const dir = await fs.mkdtemp(join(tmpdir(), 'scan-blender-'))
  try {
    const { working, revision } = await prepareExchange(source)
    let proposal
    if (measurement !== undefined) {
      const doc = await new NodeIO().readBinary(working)
      // A per-scan object ID is only sufficient for a measurement when
      // unambiguous across all scans in this particular export.
      const counts = new Map<string, number>()
      for (const n of doc.getRoot().listNodes()) {
        const id = n.getExtras().objectId
        if (typeof id === 'string') counts.set(id, (counts.get(id) ?? 0) + 1)
      }
      const objectIds = new Set([...counts].filter(([, n]) => n === 1).map(([id]) => id))
      proposal = proposeDimension(measurement, revision, objectIds)
    }
    let returned = options.returned,
      blend
    if (!returned) {
      if (!options.binary) throw Error('Opt in with --blender or SCAN_BLENDER_BIN')
      await fs.writeFile(join(dir, 'working.glb'), working, { mode: 0o600, flag: 'wx' })
      await launch(options.binary, dir, editable, signal)
      returned = await limitedFile(join(dir, 'return.glb'))
      if (editable) blend = await limitedFile(join(dir, 'scene.blend'), MAX_BYTES * 2)
    }
    signal?.throwIfAborted()
    const { bytes, report } = await restoreExchange(source, returned)
    signal?.throwIfAborted()
    return { report: { ...report, ...(proposal ? { proposal } : {}) }, bytes, blend, returned }
  } finally {
    await fs.rm(dir, { force: true, recursive: true })
  }
}

export function jobFiles(result: Awaited<ReturnType<typeof blenderJob>>): Record<string, Uint8Array> {
  return {
    'scan.glb': result.bytes,
    'report.json': Buffer.from(JSON.stringify(result.report, null, 2) + '\n'),
    'return.glb': result.returned,
    ...(result.blend ? { 'scene.blend': result.blend } : {}),
  }
}

let busy = false
export async function blenderArchive(source: Uint8Array, binary: string, signal?: AbortSignal) {
  if (busy) return null
  busy = true
  try {
    const result = await blenderJob(source, { binary, signal })
    return zipSync(jobFiles(result), { level: 0 })
  } finally {
    busy = false
  }
}
