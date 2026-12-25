/**
 * Stand-in workers, for tests/unit/server/process_groups.test.ts and for the tests of the runners that start Python in
 * a process group of its own (panoptic_scan, lingbot_map, floor_plan, splat_detect, wp-a2-sensenova). POSIX only, as
 * process groups are. They use `sh` and `ps`.
 *
 * Not a test file: `npm run test:server` runs only `*.test.ts`.
 */
import * as fs from 'node:fs/promises'

/** A `node -e` worker that runs until it is stopped. */
export const HANG = 'setInterval(() => {}, 1000)'

/**
 * A `node -e` worker that starts a child of its own, which runs until it is stopped and shares the worker's stdout and
 * stderr, as a launcher's children do. It prints the child's pid on a line of its own, then runs until it is stopped.
 */
export const WORKER_WITH_CHILD = [
  "const { spawn } = require('node:child_process')",
  `const child = spawn(process.execPath, ['-e', ${JSON.stringify(HANG)}], { stdio: ['ignore', 'inherit', 'inherit'] })`,
  "process.stdout.write(child.pid + '\\n')",
  HANG,
].join('\n')

/** The first line `stream` carries, without its newline. */
export async function firstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true })
    const end = text.indexOf('\n')
    if (end >= 0) return text.slice(0, end)
  }
  return text
}

/** Whether a process with this pid exists. A zombie still does, until it is reaped. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Waits up to `ms` for `pid` to be gone. */
export async function gone(pid: number, ms = 5_000): Promise<boolean> {
  const until = Date.now() + ms
  while (isRunning(pid)) {
    if (Date.now() >= until) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return true
}

/** Whether any process is left in group `pgid`. */
export function groupRunning(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Waits up to `ms` for group `pgid` to have no process left. */
export async function groupGone(pgid: number, ms = 5_000): Promise<boolean> {
  const until = Date.now() + ms
  while (groupRunning(pgid)) {
    if (Date.now() >= until) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return true
}

/**
 * Waits up to ten seconds for the server's record of group `pid` in `dir`. The server writes it in the background
 * (server/subprocess.ts `spawnCommand`), so on a busy machine a sign that the worker runs can get here first. Read, not
 * listed: the file is there before its contents are, and a server killed in between leaves a record that names nothing.
 * The caller asserts what is there.
 */
export async function recordWritten(dir: string, pid: number): Promise<void> {
  const until = Date.now() + 10_000
  while (Date.now() < until) {
    try {
      JSON.parse(await fs.readFile(`${dir}/${pid}.json`, 'utf8'))
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

/** SIGKILL to whatever is left of group `pgid`, for a test's clean-up. */
export function killGroupQuietly(pgid: number): void {
  try {
    process.kill(-pgid, 'SIGKILL')
  } catch {
    // Nothing left.
  }
}

/**
 * A stand-in for a worker that is not this repo's (splat-detect's interpreter, SenseNova's launcher): a shell script
 * that starts a child, writes `<its pid> <the child's pid> <its process group>` to `started` once it runs, and waits
 * for the child, which runs for a minute unless it is stopped.
 */
export function hangingWorkerScript(started: string): string {
  return [
    '#!/bin/sh',
    'sleep 60 &',
    `echo "$$ $! $(ps -o pgid= -p $$ | tr -d ' ')" > '${started}.tmp' && mv '${started}.tmp' '${started}'`,
    'wait',
    '',
  ].join('\n')
}

/** How a stand-in interpreter found itself started. */
export interface StartReport {
  pid: number
  /** Its process group: its own pid when it leads a group of its own. */
  pgid: number
  /** `pipe` when its stdin is a pipe or a socket, as the server gives the repo's workers; `other` otherwise. */
  stdin: 'pipe' | 'other'
  /** Its parent: the server, or what the server ran it under. */
  ppid: number
  /** The parent's command line, as `ps` gives it. */
  parent: string
}

/**
 * A stand-in interpreter: a shell script that writes down its pid, its process group, what its stdin is and its parent,
 * and exits 1. A runner given it as its `python` starts it the way it starts its worker, and `report()` then says how.
 */
export async function reportingInterpreter(dir: string): Promise<{ bin: string; report: () => Promise<StartReport> }> {
  const bin = `${dir}/reporting-python`
  const out = `${dir}/reporting-python.started`
  await fs.writeFile(bin, [
    '#!/bin/sh',
    'pgid=$(ps -o pgid= -p $$ | tr -d " ")',
    'if [ -p /dev/stdin ] || [ -S /dev/stdin ]; then stdin=pipe; else stdin=other; fi',
    `echo "$$ $pgid $stdin $PPID" > '${out}'`,
    // -ww: the whole command line, however long, from BSD's ps and procps' alike.
    `ps -ww -o command= -p $PPID >> '${out}'`,
    'exit 1',
    '',
  ].join('\n'), { mode: 0o755 })
  return {
    bin,
    report: async () => {
      const [first = '', parent = ''] = (await fs.readFile(out, 'utf8')).split('\n')
      const [pid, pgid, stdin, ppid] = first.trim().split(' ')
      return { pid: Number(pid), pgid: Number(pgid), stdin: stdin === 'pipe' ? 'pipe' : 'other', ppid: Number(ppid), parent: parent.trim() }
    },
  }
}
