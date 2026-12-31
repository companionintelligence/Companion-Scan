/**
 * Child processes for the server, on `node:child_process` (ADR 0016).
 *
 * Every runner reaches a child through here: `runWithDeadline` (run_with_deadline.ts) builds on
 * `spawnCommand`, and so does the capability report's `runCapture` through it (ADR 0001: one path,
 * not one per caller). The shape is the one the runners were written against, so their success and
 * failure handling reads the same:
 *
 * - A child inherits the server's environment with `env` laid over it. `clearEnv: true` gives it
 *   `env` alone. `child_process.spawn` on its own replaces the environment whenever `env` is
 *   passed, so a runner that set one variable would lose `PATH`, and with it every tool found by
 *   name.
 * - A child that a signal stopped reports `code` 128 + the signal's number beside the signal's
 *   name: 137 for SIGKILL, 143 for SIGTERM. `child_process` reports `code: null` instead, and the
 *   callers compare codes.
 * - `stdin`, `stdout` and `stderr` each take `'piped'`, `'inherit'` or `'null'`. `stdin` inherits
 *   unless told otherwise. `stdout` and `stderr` are piped for `runCommand` and inherited for
 *   `spawnCommand`.
 * - A binary that cannot start (missing, not executable, a missing `cwd`) makes `spawnCommand` and
 *   `runCommand` throw, with the `ENOENT` or `EACCES` error `child_process` reports.
 * - Output is a plain `Uint8Array` of exactly the bytes written, not a `Buffer`.
 * - `signal`, when it fires, sends the child SIGTERM. The run then ends as any SIGTERM does
 *   (code 143), rather than rejecting.
 * - `processGroup: true` starts the child as the leader of a process group of its own (POSIX), and
 *   every kill then goes to the whole group, so what the child started stops with it. The server
 *   stops each such group that is still running when it stops itself (`stopProcessGroupsOnExit`),
 *   and a server killed before it could do that leaves a record of each, which the next start
 *   reads to stop the ones still running before it requeues their jobs
 *   (`stopLeftoverProcessGroups`). The Python workers are started this way, PhysAg3D's aside
 *   (server/physag3d/physag3d.ts says why), with a stdin pipe whose end at the server closes when
 *   the server ends, however it ends, and which stops them then (`REPO_WORKER`,
 *   `underExitWithParent`). Windows has no process groups here: the option is ignored there, and
 *   the child is one process.
 */
import { spawn, spawnSync, type ChildProcess, type StdioOptions } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { Socket } from 'node:net'
import { constants } from 'node:os'
import { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'

export type Stdio = 'piped' | 'inherit' | 'null'

export interface CommandOptions {
  args?: string[]
  cwd?: string | URL
  /** Laid over the server's environment, unless `clearEnv` is set. An undefined value is left out. */
  env?: Record<string, string | undefined>
  /** Start the child with `env` alone, not the server's environment. */
  clearEnv?: boolean
  stdin?: Stdio
  stdout?: Stdio
  stderr?: Stdio
  /** Sends the child SIGTERM when it fires. */
  signal?: AbortSignal
  /**
   * Start the child as the leader of a process group of its own, so a kill reaches whatever it starts too, and stop
   * the group when the server stops. POSIX only; ignored on Windows.
   */
  processGroup?: boolean
}

export interface CommandStatus {
  success: boolean
  /** The exit code, or 128 + the signal's number when a signal stopped the child. */
  code: number
  signal: NodeJS.Signals | null
}

export interface CommandOutput extends CommandStatus {
  /** What the child wrote, when stdout was piped; empty otherwise. */
  stdout: Uint8Array<ArrayBuffer>
  /** What the child wrote, when stderr was piped; empty otherwise. */
  stderr: Uint8Array<ArrayBuffer>
}

/** A running child. */
export interface SpawnedCommand {
  readonly pid: number
  /** Settles when the child exits. Its pipes may still be open (a grandchild can hold them). */
  readonly status: Promise<CommandStatus>
  /** The child's stdin, when piped. Throws otherwise. */
  readonly stdin: WritableStream<Uint8Array>
  /** The child's stdout, when piped. Throws otherwise. Not to be read beside `output()`. */
  readonly stdout: ReadableStream<Uint8Array>
  /** The child's stderr, when piped. Throws otherwise. Not to be read beside `output()`. */
  readonly stderr: ReadableStream<Uint8Array>
  /** Waits for the child to exit and its pipes to close, and returns what it wrote. */
  output(): Promise<CommandOutput>
  /** Sends `signal` (SIGTERM by default). A child that has already exited is left alone. */
  kill(signal?: NodeJS.Signals | number): void
  /** Idle workers must also unref any open stdio pipes that hold the event loop open. */
  unref(withPipes?: boolean): void
  ref(withPipes?: boolean): void
}

/** The children started with `processGroup` whose leader is still running: what the server stops when it stops. */
const liveGroups = new Set<Spawned>()

function stdioOf(mode: Stdio | undefined, fallback: Stdio): 'pipe' | 'inherit' | 'ignore' {
  const chosen = mode ?? fallback
  return chosen === 'piped' ? 'pipe' : chosen === 'null' ? 'ignore' : 'inherit'
}

function environmentOf(opts: CommandOptions): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = opts.clearEnv ? {} : { ...process.env }
  for (const [name, value] of Object.entries(opts.env ?? {})) {
    if (value !== undefined) merged[name] = value
  }
  return merged
}

/** The status a finished child reports, with a signal's stop folded into the code. */
export function statusOf(code: number | null, signal: NodeJS.Signals | null): CommandStatus {
  if (code !== null) return { success: code === 0, code, signal: null }
  const number = signal ? constants.signals[signal] : undefined
  return { success: false, code: typeof number === 'number' ? 128 + number : 1, signal }
}

/** Exactly the bytes in `chunks`, in one plain `Uint8Array` with a buffer of its own. */
function concatBytes(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let length = 0
  for (const chunk of chunks) length += chunk.byteLength
  const out = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function collect(stream: Readable | null): Promise<Uint8Array<ArrayBuffer>> {
  if (!stream) return Promise.resolve(new Uint8Array())
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    stream.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    stream.once('error', reject)
    stream.once('close', () => resolve(concatBytes(chunks)))
  })
}

class Spawned implements SpawnedCommand {
  readonly status: Promise<CommandStatus>
  /** Whether the child leads a process group of its own, which every kill goes to. */
  readonly group: boolean
  /** `Date.now()` when the child was started, which a record of its group holds. */
  readonly startedAt = Date.now()
  private readonly closed: Promise<CommandStatus>
  private webStdout: ReadableStream<Uint8Array> | null = null
  private webStderr: ReadableStream<Uint8Array> | null = null
  private webStdin: WritableStream<Uint8Array> | null = null
  private collected: Promise<[Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>]> | null = null
  private readonly child: ChildProcess

  constructor(child: ChildProcess, signal: AbortSignal | undefined, group: boolean) {
    this.child = child
    // A child that did not start has no pid, and so no group.
    this.group = group && typeof child.pid === 'number'
    const failed = new Promise<never>((_, reject) => child.once('error', reject))
    // A failure after the start (a kill that fails, say) must not go unhandled.
    failed.catch(() => {})
    this.status = Promise.race([
      new Promise<CommandStatus>((resolve) => child.once('exit', (code, sig) => resolve(statusOf(code, sig)))),
      failed,
    ])
    this.closed = Promise.race([
      new Promise<CommandStatus>((resolve) => child.once('close', (code, sig) => resolve(statusOf(code, sig)))),
      failed,
    ])
    // A caller may await only one of the two. The other must not turn a failed start into an
    // unhandled rejection, which would end the server.
    this.status.catch(() => {})
    this.closed.catch(() => {})
    if (signal) {
      const stop = () => this.kill('SIGTERM')
      signal.addEventListener('abort', stop, { once: true })
      void this.status.catch(() => {}).finally(() => signal.removeEventListener('abort', stop))
    }
    // Stopped with the server until its leader exits. After that the group is left alone: whatever is left in it is
    // no longer known to be the child's.
    if (this.group) {
      liveGroups.add(this)
      void this.status.catch(() => {}).finally(() => liveGroups.delete(this))
    }
  }

  get pid(): number {
    return this.child.pid ?? 0
  }

  get stdin(): WritableStream<Uint8Array> {
    if (!this.child.stdin) throw new TypeError('stdin is not piped')
    this.webStdin ??= Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>
    return this.webStdin
  }

  get stdout(): ReadableStream<Uint8Array> {
    if (!this.child.stdout) throw new TypeError('stdout is not piped')
    this.webStdout ??= Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>
    return this.webStdout
  }

  get stderr(): ReadableStream<Uint8Array> {
    if (!this.child.stderr) throw new TypeError('stderr is not piped')
    this.webStderr ??= Readable.toWeb(this.child.stderr) as ReadableStream<Uint8Array>
    return this.webStderr
  }

  /** Starts reading both pipes at once, so a child that fills one while the other is read never blocks. */
  startCollecting(): void {
    this.collected ??= Promise.all([collect(this.child.stdout), collect(this.child.stderr)])
  }

  async output(): Promise<CommandOutput> {
    this.startCollecting()
    const [status, [stdout, stderr]] = await Promise.all([this.closed, this.collected!])
    return { ...status, stdout, stderr }
  }

  kill(signal: NodeJS.Signals | number = 'SIGTERM'): void {
    // The group is signalled even when its leader has exited: a launcher that has exited can leave children in it,
    // holding its pipes open. A group with no process left falls through to the child alone.
    if (this.group && killGroup(this.pid, signal)) return
    if (this.child.exitCode !== null || this.child.signalCode !== null) return
    this.child.kill(signal)
  }

  unref(withPipes = false): void {
    this.child.unref()
    if (withPipes) for (const pipe of this.child.stdio) if (pipe instanceof Socket) pipe.unref()
  }

  ref(withPipes = false): void {
    this.child.ref()
    if (withPipes) for (const pipe of this.child.stdio) if (pipe instanceof Socket) pipe.ref()
  }
}

/** Whether `opts` asks for a process group, on a platform that has them. */
function wantsGroup(opts: CommandOptions): boolean {
  return opts.processGroup === true && process.platform !== 'win32'
}

function startChild(bin: string, opts: CommandOptions, fallbackOut: Stdio): ChildProcess {
  const stdio: StdioOptions = [
    stdioOf(opts.stdin, 'inherit'),
    stdioOf(opts.stdout, fallbackOut),
    stdioOf(opts.stderr, fallbackOut),
  ]
  // `detached` makes the child the leader of a new session, and so of a new process group whose id is its pid. It
  // also leaves the terminal's own SIGINT and SIGHUP to the server, which passes them on (stopProcessGroupsOnExit).
  return spawn(bin, opts.args ?? [], { cwd: opts.cwd, env: environmentOf(opts), stdio, detached: wantsGroup(opts) })
}

/**
 * Start `bin`, and resolve once it is running. Throws (rejects) when it cannot start.
 * stdout and stderr are inherited unless `opts` pipes them.
 *
 * It resolves before the child's exit or a byte of its output can be handled, so the caller can still read both: a
 * child can end within a millisecond, and a pipe first read after it has closed is never seen to end (`output()` then
 * waits forever, and `runWithDeadline` reports a timeout with no output). So the record of its group is written in the
 * background, not awaited here, as `runCommand` starts reading its pipes before it waits for that record.
 */
export async function spawnCommand(bin: string, opts: CommandOptions = {}): Promise<SpawnedCommand> {
  const child = startChild(bin, opts, 'inherit')
  await new Promise<void>((resolve, reject) => {
    const onSpawn = () => {
      child.off('error', onError)
      resolve()
    }
    const onError = (error: Error) => {
      child.off('spawn', onSpawn)
      reject(error)
    }
    child.once('spawn', onSpawn)
    child.once('error', onError)
  })
  const spawned = new Spawned(child, opts.signal, wantsGroup(opts))
  if (opts.signal?.aborted) spawned.kill('SIGTERM')
  void recordGroup(spawned, bin, opts.args ?? [])
  return spawned
}

/** Run `bin` to its end and return what it wrote. stdout and stderr are piped unless `opts` says otherwise. */
export async function runCommand(bin: string, opts: CommandOptions = {}): Promise<CommandOutput> {
  const piped: CommandOptions = { ...opts, stdout: opts.stdout ?? 'piped', stderr: opts.stderr ?? 'piped' }
  const child = startChild(bin, piped, 'piped')
  const spawned = new Spawned(child, opts.signal, wantsGroup(opts))
  // Read the pipes from the first byte: a child that fills a pipe nobody reads stops writing.
  spawned.startCollecting()
  if (opts.signal?.aborted) spawned.kill('SIGTERM')
  await recordGroup(spawned, bin, opts.args ?? [])
  return await spawned.output()
}

/**
 * `runCommand`, blocking. For scripts and tests; the server itself never blocks on a child. A child still running after
 * `deadlineMs` is killed, and the run then throws `ETIMEDOUT`: what the child wrote may be cut off.
 */
export function runCommandSync(bin: string, opts: CommandOptions = {}, deadlineMs?: number): CommandOutput {
  const result = spawnSync(bin, opts.args ?? [], {
    cwd: opts.cwd,
    env: environmentOf(opts),
    stdio: [stdioOf(opts.stdin, 'inherit'), stdioOf(opts.stdout, 'piped'), stdioOf(opts.stderr, 'piped')],
    maxBuffer: Number.MAX_SAFE_INTEGER,
    timeout: deadlineMs,
    killSignal: 'SIGKILL',
  })
  if (result.error) throw result.error
  const bytes = (b: Uint8Array | null | undefined) => (b ? concatBytes([b]) : new Uint8Array())
  return { ...statusOf(result.status, result.signal), stdout: bytes(result.stdout), stderr: bytes(result.stderr) }
}

// ── Process groups ──────────────────────────────────────────────────────────
//
// A worker started with `processGroup` is stopped with the server: by `stopProcessGroupsOnExit` when the server is
// stopped, and when it was killed outright (SIGKILL, a crash), by `stopLeftoverProcessGroups` on its next start, from
// the record `recordGroup` left. The Python workers also stop when the server goes, at once: the repo's own by
// themselves (scripts/_exit_with_parent.py), and the two that are not this repo's under server/exit_with_parent.ts
// (`underExitWithParent`).

/**
 * How the server starts a Python worker this repo ships (`scripts/*_worker.py`): in a process group of its own, which is
 * stopped with the server, and with a stdin pipe the server never writes to. The server's end of that pipe closes when
 * the server ends, however it ends, and the worker then stops itself (scripts/_exit_with_parent.py).
 */
export const REPO_WORKER = { processGroup: true, stdin: 'piped' } as const satisfies CommandOptions

/** server/exit_with_parent.ts, beside this module: in the image too, which copies server/ whole. */
const EXIT_WITH_PARENT = fileURLToPath(new URL('./exit_with_parent.ts', import.meta.url))

/**
 * How the server starts a worker that is not this repo's, and so cannot watch its stdin as the repo's own workers do
 * (splat-detect's run_local.py, SenseNova's launcher): `bin args` under server/exit_with_parent.ts, run by this Node,
 * with REPO_WORKER's options. It leads the group, watches the stdin pipe for the worker, and stops the group when the
 * server has gone. Lay a run's other options over the ones returned. On Windows, which has no process groups here,
 * `bin args` as they are, with no options.
 */
export function underExitWithParent(name: string, bin: string, args: readonly string[]): { bin: string; options: CommandOptions } {
  if (process.platform === 'win32') return { bin, options: { args: [...args] } }
  return { bin: process.execPath, options: { ...REPO_WORKER, args: [EXIT_WITH_PARENT, name, bin, ...args] } }
}

/** Where the records of running groups are kept, once `stopProcessGroupsOnExit` has named it. */
let recordDir: string | null = null

/**
 * Sends `signal` to every process in group `pgid`. False when no process is left in it, or none could be signalled,
 * so the caller can fall back to the one process it started.
 */
function killGroup(pgid: number, signal: NodeJS.Signals | number): boolean {
  try {
    process.kill(-pgid, signal)
    return true
  } catch {
    return false
  }
}

/** What `stopLeftoverProcessGroups` reads back: one group, as the server that started it saw it. */
interface GroupRecord {
  /** The leader's pid, which is the group's id. */
  pid: number
  /** The server process that started it. */
  serverPid: number
  /** `Date.now()` when it was started, to tell it from a later process given the same pid. */
  startedAt: number
  command: string[]
}

/** Writes the record of a group just started, and removes it once the leader has exited. Best effort. */
async function recordGroup(spawned: Spawned, bin: string, args: readonly string[]): Promise<void> {
  const dir = recordDir
  if (!dir || !spawned.group) return
  const file = `${dir}/${spawned.pid}.json`
  const record: GroupRecord = { pid: spawned.pid, serverPid: process.pid, startedAt: spawned.startedAt, command: [bin, ...args] }
  try {
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(file, JSON.stringify(record))
  } catch (error) {
    console.warn(`[process-groups] could not record process group ${spawned.pid} in ${dir}:`, error)
    return
  }
  void spawned.status.catch(() => {}).finally(() => fs.rm(file, { force: true }).catch(() => {}))
}

/**
 * Sends `signal` to every process group this server started whose leader is still running, and returns their ids.
 * Synchronous, so that an 'exit' listener can call it.
 */
export function stopProcessGroups(signal: NodeJS.Signals = 'SIGTERM'): number[] {
  const stopped: number[] = []
  for (const group of liveGroups) {
    if (killGroup(group.pid, signal)) stopped.push(group.pid)
  }
  return stopped
}

let stopsOnExit = false

/**
 * Stops the server's process groups when the server stops, and keeps a record of each running one in `dir`, for
 * `stopLeftoverProcessGroups` to read if the server is killed before it can stop them.
 *
 * On SIGINT, SIGTERM and SIGHUP every group gets SIGTERM, and the server then ends by that signal, as it would with no
 * listener: a listener for a signal replaces Node's own ending, so it removes itself and sends the signal again. An exit
 * with 128 + the signal's number would not do: a shell shows the same 130, 143 or 129, but a supervisor tells the two
 * apart, and systemd counts a death by SIGINT, SIGTERM or SIGHUP as a clean stop and exit status 143 as a failure, which
 * Restart=on-failure (deploy/systemd/cscan-server.service) would restart after a stray SIGTERM. Any other exit sends the
 * groups SIGTERM from an 'exit' listener. A group started with `detached` is outside the terminal's process group, so a
 * Ctrl-C reaches it only this way; `node --watch` restarts the server with SIGTERM. Called once, by server/main.ts: a
 * module that did this on import would change how a test process ends. Nothing on Windows, which has no process groups
 * here: a Ctrl-C ends the server there as it always has.
 */
export function stopProcessGroupsOnExit(dir: string): void {
  if (process.platform === 'win32') return
  recordDir = dir
  if (stopsOnExit) return
  stopsOnExit = true
  process.on('exit', () => {
    stopProcessGroups('SIGTERM')
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, function onSignal() {
      stopProcessGroups('SIGTERM')
      process.removeListener(signal, onSignal)
      process.kill(process.pid, signal)
    })
  }
}

/** One group a stopped server left a record of, and what `stopLeftoverProcessGroups` found and did. */
export interface LeftoverGroup {
  pid: number
  serverPid: number
  command: string[]
  /**
   * `stopped`: it was still running, and was stopped. `gone`: it had already ended. `not-ours`: a running process has
   * that pid but did not start when the record says, so it was left alone. `running`: it outlived SIGKILL.
   */
  outcome: 'stopped' | 'gone' | 'not-ours' | 'running'
}

/** How long a leftover group gets to end after SIGTERM before it is sent SIGKILL, and then to end after that. */
export const LEFTOVER_GRACE_MS = 5_000

/** How far apart the record's start time and the one `ps` gives may be: `ps` gives whole seconds. */
const START_TOLERANCE_MS = 3_000

/**
 * Stops the process groups that a server which has stopped left running, from the records in `dir`, and removes the
 * records. A server that is still running keeps its own, and this one keeps the records of the groups it runs. A record
 * that names this server's pid and none of its groups was left by an earlier server given the same pid: in the
 * container the server is pid 1 at every start. A group is stopped only when its leader is still the process the
 * record names: the pid leads its own group, and `ps` says it started when the record says. Anything else holding the
 * pid is left alone. SIGTERM first, then SIGKILL after `graceMs`.
 *
 * server/main.ts calls this before it requeues the jobs the last server left unfinished, so that a requeued job does
 * not start beside a worker still running it.
 */
export async function stopLeftoverProcessGroups(dir: string, graceMs: number = LEFTOVER_GRACE_MS): Promise<LeftoverGroup[]> {
  if (process.platform === 'win32') return []
  let names: string[]
  try {
    names = (await fs.readdir(dir)).filter((name) => name.endsWith('.json'))
  } catch {
    return []
  }
  const own = new Set([...liveGroups].map((group) => group.pid))
  const found: LeftoverGroup[] = []
  for (const name of names) {
    const file = `${dir}/${name}`
    const record = await readGroupRecord(file)
    if (record && (own.has(record.pid) || (record.serverPid !== process.pid && isRunning(record.serverPid)))) continue
    if (record) found.push({ pid: record.pid, serverPid: record.serverPid, command: record.command, outcome: await stopLeftover(record, graceMs) })
    await fs.rm(file, { force: true }).catch(() => {})
  }
  return found
}

async function readGroupRecord(file: string): Promise<GroupRecord | null> {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<GroupRecord>
    const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0
    if (!whole(raw.pid) || !whole(raw.serverPid) || !whole(raw.startedAt)) return null
    const command = Array.isArray(raw.command) ? raw.command.filter((part) => typeof part === 'string') : []
    return { pid: raw.pid, serverPid: raw.serverPid, startedAt: raw.startedAt, command }
  } catch {
    return null
  }
}

async function stopLeftover(record: GroupRecord, graceMs: number): Promise<LeftoverGroup['outcome']> {
  if (!groupRunning(record.pid)) return 'gone'
  const leader = await leaderOf(record.pid)
  if (!leader || leader.pgid !== record.pid || Math.abs(leader.startedAt - record.startedAt) > START_TOLERANCE_MS) {
    return 'not-ours'
  }
  killGroup(record.pid, 'SIGTERM')
  if (await groupEnds(record.pid, graceMs)) return 'stopped'
  killGroup(record.pid, 'SIGKILL')
  return (await groupEnds(record.pid, graceMs)) ? 'stopped' : 'running'
}

/** Whether a process with this pid exists, ours or not. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Whether any process is left in group `pgid`. */
function groupRunning(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Waits up to `ms` for group `pgid` to have no process left. */
async function groupEnds(pgid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (groupRunning(pgid)) {
    if (Date.now() >= until) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return true
}

/** The group and the start time `ps` gives for `pid`, or null when it has none to give. */
async function leaderOf(pid: number): Promise<{ pgid: number; startedAt: number } | null> {
  try {
    const out = await runCommand('ps', { args: ['-o', 'pgid=,etime=', '-p', String(pid)], stdin: 'null' })
    const match = /^\s*(\d+)\s+(\S+)\s*$/.exec(new TextDecoder().decode(out.stdout))
    const elapsedMs = match ? elapsedOf(match[2]!) : null
    return match && elapsedMs !== null ? { pgid: Number(match[1]), startedAt: Date.now() - elapsedMs } : null
  } catch {
    return null
  }
}

/** `ps`'s elapsed time, `[[dd-]hh:]mm:ss`, in milliseconds. */
export function elapsedOf(etime: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime)
  if (!match) return null
  const [, days = '0', hours = '0', minutes, seconds] = match
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000
}
