/**
 * Runs a worker that is not this repo's, and stops it when the server that started it has gone: what
 * scripts/_exit_with_parent.py does inside the repo's own Python workers, for programs this repo cannot change.
 *
 *   node server/exit_with_parent.ts <name> <command> [args...]
 *
 * The server starts this as it starts its own workers (`REPO_WORKER`, server/subprocess.ts): leading a process group
 * of its own, with a stdin pipe the server never writes to. This starts the command in the same group, with stdin from
 * /dev/null and this process's stdout and stderr, which are the server's pipes, and exits as the command exits: with
 * its code, or with 128 + the number of the signal that stopped it, as a shell reports one. The operating system
 * closes the server's end of the pipe when the server ends, however it ends (SIGKILL, the OOM killer, a crash of Node
 * itself), and a read of this end then returns end-of-file. This process then sends SIGTERM to its process group,
 * which is the command, whatever the command started, and itself. splat-detect's run_local.py and SenseNova's launcher
 * are run this way (`underExitWithParent`, server/subprocess.ts).
 *
 * It watches only when stdin is a pipe or a socket and this process leads a process group of its own, which is how the
 * server starts it. Run any other way, it only runs the command. POSIX only: the server starts no process groups on
 * Windows, and runs the command there as it is.
 *
 * Tests: tests/unit/server/process_groups.test.ts.
 */
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { constants } from 'node:os'

/** What this exits with when its stdin has closed and the SIGTERM to its group has not ended it: 130, as the Python helper. */
export const STOPPED = 130

/** Whether stdin is a pipe or a socket and this process leads a process group of its own, as the server starts it. */
export function startedByTheServer(): boolean {
  if (process.platform === 'win32') return false
  try {
    const stdin = fs.fstatSync(0)
    if (!stdin.isFIFO() && !stdin.isSocket()) return false
    // A group whose id is this process's pid exists only when this process leads it: a pid is not given to another
    // process while a group of that id is left.
    process.kill(-process.pid, 0)
    return true
  } catch {
    return false
  }
}

/** A line on stderr that cannot stop anything: the server's end of stderr may have gone with the server (EPIPE). */
function say(line: string): void {
  try {
    fs.writeSync(2, `${line}\n`)
  } catch {
    // Nobody is reading.
  }
}

/** The stop: SIGTERM to the whole group, this process included, then the exit, should this process outlive it. */
function stop(name: string): never {
  say(`${name}: stdin closed, so the server that started this worker has gone; stopping`)
  try {
    process.kill(-process.pid, 'SIGTERM')
  } catch {
    // The group has gone already.
  }
  process.exit(STOPPED)
}

/** Reads stdin, which the server never writes to, and stops the group when the read ends, however it ends. */
function watch(name: string): void {
  process.stdin.on('data', () => {})
  process.stdin.once('end', () => stop(name))
  process.stdin.once('error', () => stop(name))
  process.stdin.once('close', () => stop(name))
}

/** Runs `bin args` in this process's group, watching stdin when the server started this, and exits as it exits. */
export function runUnderExitWithParent(name: string, bin: string, args: readonly string[]): void {
  if (startedByTheServer()) watch(name)
  const child = spawn(bin, args, { stdio: ['ignore', 'inherit', 'inherit'] })
  child.once('error', (error: NodeJS.ErrnoException) => {
    say(`${name}: could not start ${bin}: ${error.message}`)
    // A shell's codes: 127 for a command that is not there, 126 for one that cannot be run.
    process.exit(error.code === 'ENOENT' ? 127 : 126)
  })
  child.once('exit', (code, signal) => {
    process.exit(code ?? 128 + (signal ? constants.signals[signal] ?? 0 : 0))
  })
}

if (import.meta.main) {
  const [name, bin, ...args] = process.argv.slice(2)
  if (!name || !bin) {
    say('usage: node server/exit_with_parent.ts <name> <command> [args...]')
    process.exit(2)
  }
  runUnderExitWithParent(name, bin, args)
}
